// What a project folder brings: instruction files (MAXXING.md, compatible with
// CLAUDE.md and AGENTS.md), @imports, skills, custom commands and agent types.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { PROJECT_DIRS, ancestors, home } from "./config.ts";

/** Instruction file names, in reading order. MAXXING.md is the native one. */
export const INSTRUCTION_FILES = ["MAXXING.md", "CLAUDE.md", "AGENTS.md"] as const;
const MAX_IMPORT_DEPTH = 5;
const MAX_FILE_CHARS = 100_000;

export type InstructionFile = { path: string; content: string; importedBy?: string };

const read = (path: string): string | undefined => {
  try {
    return statSync(path).isFile() ? readFileSync(path, "utf8").slice(0, MAX_FILE_CHARS) : undefined;
  } catch {
    return undefined;
  }
};

/** Paths written as @path in a file, outside code spans and fences. */
export function findImports(content: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of content.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const text = line.replace(/`[^`]*`/g, "");
    for (const match of text.matchAll(/(?:^|[\s(])@((?:~\/|\.{0,2}\/)?[\w.-][\w./-]*)/g)) {
      const path = match[1]!.replace(/[.,;:]+$/, "");
      if (/[./]/.test(path)) out.push(path);
    }
  }
  return out;
}

function candidates(cwd: string): string[] {
  const out: string[] = [join(home(), "MAXXING.md"), join(homedir(), ".claude", "CLAUDE.md")];
  for (const dir of ancestors(cwd))
    for (const name of INSTRUCTION_FILES) {
      out.push(join(dir, name));
      for (const sub of PROJECT_DIRS) out.push(join(dir, sub, name));
      out.push(join(dir, name.replace(".md", ".local.md")));
    }
  return out;
}

/**
 * Every instruction file that applies to `cwd`, from the most general to the
 * most specific, with its imports right after it. A file is read once, even
 * when it is reachable twice (symlink, import, identical copy).
 */
export function loadInstructions(cwd: string): InstructionFile[] {
  const files: InstructionFile[] = [];
  const seenPaths = new Set<string>();
  const seenContent = new Set<string>();
  const add = (path: string, depth: number, importedBy?: string) => {
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      return;
    }
    if (seenPaths.has(real)) return;
    const content = read(real);
    if (content === undefined) return;
    seenPaths.add(real);
    if (!content.trim() || seenContent.has(content)) return;
    seenContent.add(content);
    files.push({ path, content, importedBy });
    if (depth >= MAX_IMPORT_DEPTH) return;
    for (const ref of findImports(content)) {
      const target = ref.startsWith("~/") ? join(homedir(), ref.slice(2)) : isAbsolute(ref) ? ref : resolve(dirname(real), ref);
      add(target, depth + 1, path);
    }
  };
  for (const path of candidates(cwd)) add(path, 0);
  return files;
}

export function instructionsText(files: InstructionFile[]): string {
  return files.map((f) => `<instructions path="${f.path}"${f.importedBy ? ` imported-by="${f.importedBy}"` : ""}>\n${f.content.trim()}\n</instructions>`).join("\n\n");
}

/** `---` front matter with simple `key: value` lines. */
export function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  let key = "";
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = /^([\w-]+):\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1]!;
      meta[key] = pair[2]!.replace(/^[>|][+-]?\s*$/, "").replace(/^["'](.*)["']$/, "$1");
    } else if (key && /^\s+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.trim();
  }
  return { meta, body: text.slice(match[0].length) };
}

/** User folders then project folders (root to cwd, compatible before native): later entries win. */
function resourceDirs(cwd: string, kind: string): string[] {
  const out = [join(homedir(), ".claude", kind), join(home(), kind)];
  for (const dir of ancestors(cwd)) for (const sub of [...PROJECT_DIRS].reverse()) out.push(join(dir, sub, kind));
  return out.filter((d) => existsSync(d));
}

export type Skill = { name: string; description: string; path: string; dir: string };

export function loadSkills(cwd: string): Skill[] {
  const byName = new Map<string, Skill>();
  for (const dir of resourceDirs(cwd, "skills"))
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry, "SKILL.md");
      const text = read(path);
      if (text === undefined) continue;
      const { meta } = frontMatter(text);
      const name = meta.name || entry;
      byName.set(name, { name, description: meta.description ?? "", path, dir: join(dir, entry) });
    }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type MarkdownResource = { name: string; description: string; body: string; path: string; meta: Record<string, string> };

function loadMarkdownResources(cwd: string, kind: string): MarkdownResource[] {
  const byName = new Map<string, MarkdownResource>();
  for (const dir of resourceDirs(cwd, kind))
    for (const entry of readdirSync(dir).sort()) {
      if (!entry.endsWith(".md")) continue;
      const path = join(dir, entry);
      const text = read(path);
      if (text === undefined) continue;
      const { meta, body } = frontMatter(text);
      const name = meta.name || basename(entry, ".md");
      byName.set(name, { name, description: meta.description ?? "", body: body.trim(), path, meta });
    }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Custom slash commands: `commands/<name>.md`, `$ARGUMENTS` is replaced by what follows the command. */
export const loadCommands = (cwd: string): MarkdownResource[] => loadMarkdownResources(cwd, "commands");
/** Sub-agent types: `agents/<name>.md` with `description`, optional `tools` and `model`. */
export const loadAgentTypes = (cwd: string): MarkdownResource[] => loadMarkdownResources(cwd, "agents");

export const expandCommand = (command: MarkdownResource, args: string): string =>
  command.body.includes("$ARGUMENTS") ? command.body.replaceAll("$ARGUMENTS", args) : args ? `${command.body}\n\n${args}` : command.body;
