import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { createTwoFilesPatch } from "diff";
import { home } from "../core/config.ts";
import type { Display } from "./types.ts";

export const MAX_LINES = 2000;
export const MAX_BYTES = 50_000;

export const resolvePath = (cwd: string, path: string): string =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : resolve(cwd, path);

/**
 * Keeps a tool output within 2,000 lines and 50 KB. What is cut goes to a file
 * the model can read; a shell keeps its end (where errors are), the rest keeps
 * its start.
 */
export function bound(text: string, keep: "head" | "tail", where: { sessionId: string; callId: string }): string {
  const lines = text.split("\n");
  if (lines.length <= MAX_LINES && Buffer.byteLength(text) <= MAX_BYTES) return text;
  const dir = join(home(), "tmp", where.sessionId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${where.callId.replace(/[^\w-]/g, "_")}.txt`);
  writeFileSync(file, text);
  let kept = keep === "head" ? lines.slice(0, MAX_LINES) : lines.slice(-MAX_LINES);
  let size = 0;
  const out: string[] = [];
  for (const line of keep === "head" ? kept : kept.reverse()) {
    size += Buffer.byteLength(line) + 1;
    if (size > MAX_BYTES) break;
    out.push(line);
  }
  kept = keep === "head" ? out : out.reverse();
  const note = `[Output truncated: ${kept.length} of ${lines.length} lines shown (${keep === "head" ? "start" : "end"}). Full output: ${file}]`;
  return keep === "head" ? `${kept.join("\n")}\n${note}` : `${note}\n${kept.join("\n")}`;
}

export function diffDisplay(path: string, before: string, after: string): Display {
  const patch = createTwoFilesPatch(path, path, before, after, "", "", { context: 3 });
  const body = patch.split("\n").slice(4).join("\n");
  let added = 0;
  let removed = 0;
  for (const line of body.split("\n")) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { type: "diff", path, diff: body, added, removed };
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
