// Custom tools: one JSON file per tool in a `tools/` folder, which names a command. The model's arguments reach the
// command as JSON on stdin (and in $TOOL_INPUT); what it prints is the result, a non-zero exit code an error.
// Yours live in ~/.maxxing-code/tools; a project's in .maxxing/tools, read only once you trust the folder.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Settings, ancestors, home, isTrusted, readJson } from "../core/config.ts";
import { runShell } from "./bash.ts";
import { type Tool, schema } from "./types.ts";

type ToolFile = { description?: string; command?: string; parameters?: Record<string, string | Record<string, unknown>>; required?: string[]; timeout?: number; readOnly?: boolean };

export const customToolDirs = (cwd: string, settings: Settings): string[] =>
  [join(home(), "tools"), ...(isTrusted(settings, cwd) ? ancestors(cwd).map((dir) => join(dir, ".maxxing", "tools")) : [])].filter((d) => existsSync(d));

/** Later folders win (a project's tool replaces yours of the same name); a file that is not a usable tool is skipped. */
export function loadCustomTools(cwd: string, settings: Settings): Tool[] {
  const byName = new Map<string, Tool>();
  for (const dir of customToolDirs(cwd, settings))
    for (const entry of readdirSync(dir).sort()) {
      const name = basename(entry, ".json");
      const file = entry.endsWith(".json") ? readJson<ToolFile>(join(dir, entry)) : undefined;
      if (!file || typeof file.command !== "string" || typeof file.description !== "string" || !/^[a-z][a-z0-9_]{0,47}$/.test(name)) continue;
      const parameters = Object.entries(file.parameters ?? {}).map(([key, value]) => [key, typeof value === "string" ? { type: "string", description: value } : value]);
      const access = { kind: file.readOnly ? ("read" as const) : ("other" as const), rule: name, title: `${name}: ${file.command}` };
      byName.set(name, {
        name,
        description: file.description,
        inputSchema: schema(Object.fromEntries(parameters), file.required ?? parameters.map(([key]) => key as string)),
        parallel: !!file.readOnly,
        access: () => access,
        run: (input, ctx) => runShell(file.command!, { timeout: file.timeout, stdin: JSON.stringify(input), env: { TOOL_INPUT: JSON.stringify(input), TOOL_DIR: dir } }, ctx),
      });
    }
  return [...byName.values()];
}
