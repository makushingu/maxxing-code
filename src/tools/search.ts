import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { type Tool, schema } from "./types.ts";
import { bound, resolvePath } from "./util.ts";

let rgPath: string | null | undefined;
/** ripgrep when it is installed; otherwise a slower built-in search does the same job. */
export function ripgrep(): string | null {
  if (rgPath === undefined) rgPath = process.env.MAXXING_CODE_NO_RG ? null : Bun.which("rg");
  return rgPath;
}

const SKIP = /(^|\/)(\.git|node_modules|\.venv|dist|build|target|\.next|__pycache__)(\/|$)/;

function walk(root: string, pattern: string): string[] {
  const out: string[] = [];
  for (const file of new Bun.Glob(pattern).scanSync({ cwd: root, dot: true, onlyFiles: true, followSymlinks: false })) if (!SKIP.test(file)) out.push(file);
  return out;
}

type GrepInput = { pattern: string; path?: string; glob?: string; output_mode?: "content" | "files_with_matches" | "count"; "-i"?: boolean; "-C"?: number; head_limit?: number; multiline?: boolean };

export const grep: Tool<GrepInput> = {
  name: "grep",
  description:
    "Search file contents with a regular expression (ripgrep syntax). output_mode: files_with_matches (default, paths only), content (matching lines with line numbers) or count. Narrow with path and glob (for example \"*.ts\"). Respects .gitignore.",
  inputSchema: schema(
    {
      pattern: { type: "string", description: "Regular expression" },
      path: { type: "string", description: "File or folder to search (default: working directory)" },
      glob: { type: "string", description: "Only files matching this glob" },
      output_mode: { type: "string", enum: ["content", "files_with_matches", "count"] },
      "-i": { type: "boolean", description: "Ignore case" },
      "-C": { type: "number", description: "Lines of context around each match (content mode)" },
      head_limit: { type: "number", description: "Keep only the first N lines of the result" },
      multiline: { type: "boolean", description: "Let the pattern span lines" },
    },
    ["pattern"],
  ),
  parallel: true,
  access: (input, { cwd }) => ({ kind: "read", rule: "Read", target: input.path ?? cwd, title: `Search ${input.pattern}` }),
  async run(input, ctx) {
    const root = resolvePath(ctx.cwd, input.path ?? ".");
    if (!existsSync(root)) return { output: `Path not found: ${root}`, isError: true };
    const mode = input.output_mode ?? "files_with_matches";
    let lines: string[];
    const rg = ripgrep();
    if (rg) {
      const args = ["--no-heading", "--color=never", "--max-columns=500", "--max-columns-preview"];
      if (mode === "files_with_matches") args.push("-l");
      else if (mode === "count") args.push("-c");
      else args.push("-n", ...(input["-C"] ? ["-C", String(input["-C"])] : []));
      if (input["-i"]) args.push("-i");
      if (input.multiline) args.push("-U", "--multiline-dotall");
      if (input.glob) args.push("-g", input.glob);
      args.push("-e", input.pattern, "--", root);
      const result = spawnSync(rg, args, { cwd: ctx.cwd, encoding: "utf8", maxBuffer: 50_000_000 });
      if (result.status !== 0 && result.status !== 1) return { output: (result.stderr || "ripgrep failed").trim(), isError: true };
      lines = result.stdout.split("\n").filter(Boolean);
    } else {
      let regex: RegExp;
      try {
        regex = new RegExp(input.pattern, `${input["-i"] ? "i" : ""}${input.multiline ? "s" : ""}`);
      } catch (error) {
        return { output: `Invalid regular expression: ${(error as Error).message}`, isError: true };
      }
      const single = statSync(root).isFile();
      const files = single ? [root] : walk(root, input.glob ? (input.glob.includes("/") ? input.glob : `**/${input.glob}`) : "**/*").map((f) => join(root, f));
      lines = [];
      for (const file of files) {
        let text: string;
        try {
          if (statSync(file).size > 2_000_000) continue;
          text = readFileSync(file, "utf8");
        } catch {
          continue;
        }
        if (text.includes("\0")) continue;
        const rows = text.split("\n");
        const hits = input.multiline ? (regex.test(text) ? [0] : []) : rows.flatMap((row, i) => (regex.test(row) ? [i] : []));
        if (!hits.length) continue;
        if (mode === "files_with_matches") lines.push(file);
        else if (mode === "count") lines.push(`${file}:${hits.length}`);
        else for (const i of hits) lines.push(`${file}:${i + 1}:${rows[i]!.slice(0, 500)}`);
      }
    }
    lines = lines.map((line) => (line.startsWith(`${ctx.cwd}/`) ? line.slice(ctx.cwd.length + 1) : line));
    if (!lines.length) return { output: "No matches found." };
    const limit = input.head_limit && input.head_limit > 0 ? input.head_limit : mode === "content" ? 500 : 1000;
    const more = lines.length > limit ? `\n[${lines.length - limit} more lines not shown: narrow the search or raise head_limit]` : "";
    return { output: bound(lines.slice(0, limit).join("\n") + more, "head", { sessionId: ctx.sessionId, callId: ctx.callId }) };
  },
};

export const glob: Tool<{ pattern: string; path?: string }> = {
  name: "glob",
  description: "Find files by name pattern (for example \"**/*.ts\" or \"src/**/test_*.py\"). Returns paths, most recently modified first. Respects .gitignore.",
  inputSchema: schema({ pattern: { type: "string", description: "Glob pattern" }, path: { type: "string", description: "Folder to search (default: working directory)" } }, ["pattern"]),
  parallel: true,
  access: (input, { cwd }) => ({ kind: "read", rule: "Read", target: input.path ?? cwd, title: `Find ${input.pattern}` }),
  async run(input, ctx) {
    const root = resolvePath(ctx.cwd, input.path ?? ".");
    if (!existsSync(root)) return { output: `Path not found: ${root}`, isError: true };
    let files: string[];
    const rg = ripgrep();
    if (rg) {
      const result = spawnSync(rg, ["--files", "--hidden", "-g", "!.git", "-g", input.pattern], { cwd: root, encoding: "utf8", maxBuffer: 50_000_000 });
      files = result.stdout.split("\n").filter(Boolean);
    } else files = walk(root, input.pattern);
    if (!files.length) return { output: "No files found." };
    const timed = files.map((f) => {
      const abs = join(root, f);
      let time = 0;
      try {
        time = statSync(abs).mtimeMs;
      } catch {}
      return { path: relative(ctx.cwd, abs).startsWith("..") ? abs : relative(ctx.cwd, abs), time };
    });
    timed.sort((a, b) => b.time - a.time);
    const shown = timed.slice(0, 500).map((f) => f.path);
    return { output: shown.join("\n") + (timed.length > shown.length ? `\n[${timed.length - shown.length} more files not shown: use a narrower pattern]` : "") };
  },
};
