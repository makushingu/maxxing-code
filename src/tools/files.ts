import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { type Tool, type ToolContext, type ToolResult, schema } from "./types.ts";
import { MAX_LINES, diffDisplay, resolvePath } from "./util.ts";

const IMAGES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const MAX_LINE_CHARS = 2000;
const MAX_IMAGE_BYTES = 5_000_000;

export const read: Tool<{ file_path: string; offset?: number; limit?: number }> = {
  name: "read",
  description:
    "Read a file. Returns up to 2000 lines with line numbers; use offset (1-based first line) and limit for larger files. Reads images (png, jpg, gif, webp) as images. Read a file before editing it.",
  inputSchema: schema(
    { file_path: { type: "string", description: "Absolute path, or relative to the working directory" }, offset: { type: "number", description: "First line to read (1-based)" }, limit: { type: "number", description: "Number of lines to read" } },
    ["file_path"],
  ),
  parallel: true,
  access: (input) => ({ kind: "read", rule: "Read", target: input.file_path, title: `Read ${input.file_path}` }),
  async run(input, ctx) {
    const path = resolvePath(ctx.cwd, input.file_path);
    if (!existsSync(path)) return { output: `File not found: ${path}`, isError: true };
    const stat = statSync(path);
    if (stat.isDirectory()) return { output: `${path} is a directory. Use glob or bash ls to list it.`, isError: true };
    const mediaType = IMAGES[extname(path).toLowerCase()];
    if (mediaType) {
      if (stat.size > MAX_IMAGE_BYTES) return { output: `Image too large (${stat.size} bytes, limit ${MAX_IMAGE_BYTES}).`, isError: true };
      return { output: `Image ${path} (${mediaType}, ${stat.size} bytes)`, images: [{ type: "image", mediaType, data: readFileSync(path).toString("base64") }] };
    }
    const buffer = readFileSync(path);
    if (buffer.subarray(0, 8000).includes(0)) return { output: `${path} is a binary file (${stat.size} bytes).`, isError: true };
    ctx.fileTimes.set(path, stat.mtimeMs);
    const lines = buffer.toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    const start = Math.max(1, Math.floor(input.offset ?? 1));
    const limit = Math.max(1, Math.floor(input.limit ?? MAX_LINES));
    if (lines.length === 0) return { output: "(empty file)" };
    if (start > lines.length) return { output: `The file has ${lines.length} lines; offset ${start} is past the end.`, isError: true };
    const slice = lines.slice(start - 1, start - 1 + limit);
    let size = 0;
    const out: string[] = [];
    for (const [i, line] of slice.entries()) {
      const text = `${String(start + i).padStart(6)}\t${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… [line truncated]` : line}`;
      size += text.length + 1;
      if (size > 200_000) break;
      out.push(text);
    }
    const end = start + out.length - 1;
    const more = end < lines.length ? `\n[Lines ${start}-${end} of ${lines.length}. Read more with offset=${end + 1}.]` : "";
    return { output: out.join("\n") + more };
  },
};

function stale(path: string, ctx: ToolContext): string | undefined {
  const seen = ctx.fileTimes.get(path);
  if (seen !== undefined && existsSync(path) && statSync(path).mtimeMs > seen + 1) return `${path} changed on disk since it was read. Read it again before changing it.`;
  return undefined;
}

function commit(path: string, before: string | undefined, after: string, ctx: ToolContext, verb: string): ToolResult {
  ctx.beforeChange(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after);
  ctx.fileTimes.set(path, statSync(path).mtimeMs);
  const display = diffDisplay(path, before ?? "", after);
  const counts = display.type === "diff" ? ` (+${display.added} -${display.removed})` : "";
  return { output: `${verb} ${path}${counts}`, display };
}

export const write: Tool<{ file_path: string; content: string }> = {
  name: "write",
  description: "Write a whole file, creating it and its folders if needed, replacing it if it exists. Prefer edit to change part of an existing file.",
  inputSchema: schema({ file_path: { type: "string" }, content: { type: "string", description: "The full content of the file" } }, ["file_path", "content"]),
  access: (input) => ({ kind: "edit", rule: "Edit", target: input.file_path, title: `Write ${input.file_path}` }),
  async run(input, ctx) {
    if (typeof input.content !== "string") return { output: "content must be a string", isError: true };
    const path = resolvePath(ctx.cwd, input.file_path);
    const exists = existsSync(path);
    if (exists && statSync(path).isDirectory()) return { output: `${path} is a directory.`, isError: true };
    const problem = stale(path, ctx);
    if (problem) return { output: problem, isError: true };
    return commit(path, exists ? readFileSync(path, "utf8") : undefined, input.content, ctx, exists ? "Wrote" : "Created");
  },
};

type Replacement = { old_string: string; new_string: string; replace_all?: boolean };

/** Exact replacement first; if the text is not found, a second try that ignores indentation and trailing spaces. */
export function replaceOnce(content: string, edit: Replacement): { content: string } | { error: string } {
  // a file written with CRLF line ends is edited as LF and written back with CRLF: models write "\n"
  if (content.includes("\r\n") && !/(^|[^\r])\n/.test(content)) {
    const lf = (text: string) => text.replace(/\r\n/g, "\n");
    const result = replaceLf(lf(content), { ...edit, old_string: lf(edit.old_string), new_string: lf(edit.new_string) });
    return "content" in result ? { content: result.content.replace(/\n/g, "\r\n") } : result;
  }
  return replaceLf(content, edit);
}

function replaceLf(content: string, edit: Replacement): { content: string } | { error: string } {
  const { old_string: from, new_string: to } = edit;
  if (from === to) return { error: "old_string and new_string are identical." };
  if (from === "") return { error: "old_string is empty. Use write to create a file." };
  const count = content.split(from).length - 1;
  if (count === 1 || (count > 1 && edit.replace_all)) return { content: content.split(from).join(to) };
  if (count > 1) return { error: `old_string appears ${count} times. Add surrounding lines to make it unique, or set replace_all.` };
  // tolerant pass: same lines once indentation and trailing whitespace are ignored
  const lines = content.split("\n");
  const wanted = from.replace(/\n$/, "").split("\n").map((l) => l.trim());
  const hits: number[] = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) if (wanted.every((w, j) => lines[i + j]!.trim() === w)) hits.push(i);
  if (hits.length === 1) {
    const at = hits[0]!;
    // keep the file's indentation when the replacement was written with another one
    const firstLine = wanted.findIndex((w) => w !== "");
    const fileIndent = /^[ \t]*/.exec(lines[at + Math.max(0, firstLine)]!)![0];
    const givenIndent = /^[ \t]*/.exec(from.replace(/^(?:[ \t]*\r?\n)+/, ""))![0];
    const cr = lines[at]!.endsWith("\r") ? "\r" : "";
    const body = to
      .replace(/\n$/, "")
      .split("\n")
      .map((l) => (l.startsWith(givenIndent) ? fileIndent + l.slice(givenIndent.length) : l))
      .map((l) => (cr && !l.endsWith("\r") ? l + cr : l));
    lines.splice(at, wanted.length, ...body);
    return { content: lines.join("\n") };
  }
  if (hits.length > 1) return { error: `old_string matches ${hits.length} places (ignoring whitespace). Add surrounding lines to make it unique.` };
  return { error: "old_string was not found in the file. Read the file again and copy the exact text." };
}

export const edit: Tool<{ file_path: string; old_string?: string; new_string?: string; replace_all?: boolean; edits?: Replacement[] }> = {
  name: "edit",
  description:
    "Change part of a file by replacing an exact string. old_string must match the file exactly and be unique (add surrounding lines if needed), unless replace_all is set. For several changes to the same file, pass `edits`: a list applied in order, all or nothing.",
  inputSchema: schema(
    {
      file_path: { type: "string" },
      old_string: { type: "string", description: "Exact text to replace" },
      new_string: { type: "string", description: "Replacement text" },
      replace_all: { type: "boolean", description: "Replace every occurrence" },
      edits: {
        type: "array",
        description: "Several replacements, applied in order",
        items: { type: "object", properties: { old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["old_string", "new_string"] },
      },
    },
    ["file_path"],
  ),
  access: (input) => ({ kind: "edit", rule: "Edit", target: input.file_path, title: `Edit ${input.file_path}` }),
  async run(input, ctx) {
    const path = resolvePath(ctx.cwd, input.file_path);
    if (!existsSync(path)) return { output: `File not found: ${path}. Use write to create it.`, isError: true };
    const problem = stale(path, ctx);
    if (problem) return { output: problem, isError: true };
    const edits: Replacement[] = Array.isArray(input.edits) && input.edits.length ? input.edits : [{ old_string: input.old_string ?? "", new_string: input.new_string ?? "", replace_all: input.replace_all }];
    const before = readFileSync(path, "utf8");
    let content = before;
    for (const [i, replacement] of edits.entries()) {
      const result = replaceOnce(content, { ...replacement, old_string: String(replacement.old_string ?? ""), new_string: String(replacement.new_string ?? "") });
      if ("error" in result) return { output: `${edits.length > 1 ? `Edit ${i + 1} of ${edits.length}: ` : ""}${result.error} Nothing was changed.`, isError: true };
      content = result.content;
    }
    return commit(path, before, content, ctx, "Edited");
  },
};
