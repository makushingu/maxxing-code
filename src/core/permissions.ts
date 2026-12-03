// Permission modes and allow / deny / ask rules. Rules use the syntax Harness
// already uses: `Bash(git push:*)`, `Read(.env)`, `Edit(src/**)`,
// `WebFetch(domain:example.com)`, `mcp__server__tool`. Deny rules apply in
// every mode, bypass included.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type PermissionMode, type Settings, isTrusted } from "./config.ts";

/** What a tool call is about to do, as declared by the tool itself. */
export type Access = {
  kind: "none" | "read" | "edit" | "execute" | "network" | "other";
  /** Rule family: Read, Edit, Bash, WebFetch, WebSearch, Task, or the tool name itself (MCP). */
  rule: string;
  /** Path, command or URL the rule patterns are matched against. */
  target?: string;
  /** One line shown to the user when asking. */
  title: string;
};
export type Decision = { behavior: "allow" | "ask" | "deny"; reason: string; suggestion?: string };

type Rule = { name: string; spec?: string; raw: string };

const ALIASES: Record<string, string> = { Write: "Edit", MultiEdit: "Edit", NotebookEdit: "Edit", Grep: "Read", Glob: "Read", LS: "Read" };

export function parseRule(raw: string): Rule {
  const match = /^([\w-]+)(?:\((.*)\))?$/s.exec(raw.trim());
  if (!match) return { name: raw.trim(), raw };
  return { name: ALIASES[match[1]!] ?? match[1]!, spec: match[2] || undefined, raw };
}

/** Splits a shell command line into its simple commands; `complex` when it holds something we cannot see through. */
export function splitCommand(command: string): { parts: string[]; complex: boolean } {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  let complex = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') current += ch + (command[++i] ?? "");
      else {
        if (ch === quote) quote = "";
        else if (quote === '"' && (ch === "`" || (ch === "$" && command[i + 1] === "("))) complex = true;
        current += ch;
      }
      continue;
    }
    if (ch === "\\") current += ch + (command[++i] ?? "");
    else if (ch === "'" || ch === '"') current += quote = ch;
    else if (ch === "`" || (ch === "$" && command[i + 1] === "(") || ((ch === "<" || ch === ">") && command[i + 1] === "(")) {
      complex = true;
      current += ch;
    } else if (ch === ";" || ch === "\n" || ch === "|" || (ch === "&" && command[i - 1] !== ">" && command[i + 1] !== ">")) {
      if (command[i + 1] === ch && (ch === "|" || ch === "&")) i++;
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return { parts: parts.map((p) => p.trim()).filter(Boolean), complex: complex || quote !== "" };
}

const stripEnv = (command: string) => command.replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "");

function matchBash(spec: string, command: string): boolean {
  const cmd = stripEnv(command);
  if (spec.endsWith(":*")) {
    const prefix = spec.slice(0, -2);
    return cmd === prefix || cmd.startsWith(`${prefix} `);
  }
  if (spec.includes("*")) {
    const pattern = spec.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
    return new RegExp(`^${pattern}$`, "s").test(cmd);
  }
  return cmd === spec;
}

/** A path as the tools read it: `~/` is the home folder, a relative path starts at cwd. */
export const absolutePath = (cwd: string, path: string): string => (path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(cwd, path));

/** The real place of a path, through symbolic links, even when the file does not exist yet. */
export function realPath(path: string): string {
  let rest = "";
  for (let dir = path; ; dir = dirname(dir)) {
    try {
      return join(realpathSync(dir), rest);
    } catch {
      if (dirname(dir) === dir) return path;
      rest = rest ? join(basename(dir), rest) : basename(dir);
    }
  }
}

function matchPath(spec: string, target: string, cwd: string): boolean {
  const abs = absolutePath(cwd, target);
  const real = realPath(abs);
  return matchOnePath(spec, abs, cwd) || (real !== abs && matchOnePath(spec, real, cwd));
}

function matchOnePath(spec: string, abs: string, cwd: string): boolean {
  let pattern = spec;
  if (pattern.startsWith("//")) pattern = pattern.slice(1);
  else if (pattern.startsWith("~/")) pattern = resolve(homedir(), pattern.slice(2));
  else if (pattern.startsWith("/")) pattern = resolve(cwd, pattern.slice(1));
  else if (pattern.startsWith("./")) pattern = resolve(cwd, pattern.slice(2));
  if (isAbsolute(pattern)) return abs === pattern || abs.startsWith(`${pattern}/`) || new Bun.Glob(pattern).match(abs);
  const rel = relative(cwd, abs);
  // gitignore-like: a pattern without a slash matches at any depth
  const globs = pattern.includes("/") ? [pattern, `${pattern}/**`] : [pattern, `**/${pattern}`, `**/${pattern}/**`, `${pattern}/**`];
  return globs.some((g) => new Bun.Glob(g).match(rel) || new Bun.Glob(g).match(abs)) || basename(abs) === pattern;
}

function matchDomain(spec: string, url: string): boolean {
  const domain = spec.replace(/^domain:/, "");
  try {
    const host = new URL(url).hostname;
    return host === domain || host.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

function matches(rule: Rule, access: Access, cwd: string, toolName: string): boolean {
  if (rule.name !== access.rule && rule.name !== toolName) {
    // `mcp__server` covers every tool of that server
    if (!(rule.name.startsWith("mcp__") && toolName.startsWith(`${rule.name}__`))) return false;
  }
  if (rule.spec === undefined || rule.spec === "*") return true;
  if (access.target === undefined) return false;
  if (access.rule === "Bash") return matchBash(rule.spec, access.target);
  if (access.rule === "WebFetch") return matchDomain(rule.spec, access.target);
  if (access.rule === "Read" || access.rule === "Edit") return matchPath(rule.spec, access.target, cwd);
  return rule.spec === access.target;
}

/** The words of a simple command, quotes removed (enough to look at its options). */
function words(command: string): string[] {
  return [...command.matchAll(/"((?:\\.|[^"\\])*)"|'([^']*)'|((?:\\.|[^\s"'\\])+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!.replace(/\\(.)/g, "$1"));
}

const opt = (args: string[], ...names: string[]) => args.some((a) => names.some((n) => (n.startsWith("--") ? a === n || a.startsWith(`${n}=`) : a === n || (n.length === 2 && /^-[a-zA-Z]+$/.test(a) && !a.startsWith("--") && a.includes(n[1]!)))));
const positional = (args: string[]) => args.filter((a) => !a.startsWith("-"));
const GIT_BRANCH_LIST = new Set(["-a", "-r", "-v", "-vv", "--all", "--remotes", "--verbose", "--list", "-l", "--show-current", "--no-color"]);

/**
 * Commands that only read, when written without redirection. Kept short on purpose; each entry says which
 * of its uses would write or run something else (`sort -o`, `git branch -D`, `rg --pre`…).
 */
const READ_ONLY: Record<string, (args: string[]) => boolean> = {
  ls: () => true,
  pwd: () => true,
  cat: () => true,
  head: () => true,
  tail: () => true,
  wc: () => true,
  grep: () => true,
  rg: (a) => !opt(a, "--pre", "--pre-glob"),
  which: () => true,
  date: (a) => !opt(a, "-s", "--set") && !positional(a).some((w) => /^\d/.test(w)),
  stat: () => true,
  file: (a) => !opt(a, "-C", "--compile"),
  du: () => true,
  df: () => true,
  tree: (a) => !opt(a, "-o", "-R"),
  sort: (a) => !opt(a, "-o", "--output", "--compress-program"),
  uniq: (a) => positional(a).length <= 1,
  cut: () => true,
  echo: () => true,
  true: () => true,
  whoami: () => true,
  uname: () => true,
  basename: () => true,
  dirname: () => true,
  realpath: () => true,
};
const READ_ONLY_GIT: Record<string, (args: string[]) => boolean> = {
  status: () => true,
  diff: (a) => !opt(a, "--output", "--ext-diff"),
  log: (a) => !opt(a, "--output", "--ext-diff"),
  show: (a) => !opt(a, "--output", "--ext-diff"),
  branch: (a) => a.every((w) => GIT_BRANCH_LIST.has(w)),
  "rev-parse": () => true,
  remote: (a) => a.length === 0 || (a.length === 1 && a[0] === "-v"),
  "ls-files": () => true,
  blame: () => true,
  describe: () => true,
  tag: (a) => a.length > 0 && (a[0] === "-l" || a[0] === "--list") && !opt(a.slice(1), "-d", "--delete", "-f", "--force", "-a", "-s", "-m", "-F"),
  stash: (a) => a.length === 1 && a[0] === "list",
};

function readOnlyPart(part: string): boolean {
  if (/[<>]/.test(part.replace(/(["'])(?:\\.|(?!\1).)*\1/g, ""))) return false;
  const [name, ...args] = words(part);
  if (!name) return false;
  if (name === "git") {
    const [sub, ...rest] = args;
    return !!sub && Object.hasOwn(READ_ONLY_GIT, sub) && READ_ONLY_GIT[sub]!(rest);
  }
  return Object.hasOwn(READ_ONLY, name) && READ_ONLY[name]!(args);
}

export const isReadOnlyCommand = (command: string): boolean => {
  const { parts, complex } = splitCommand(command);
  return !complex && parts.length > 0 && parts.every(readOnlyPart);
};

/** Programs that run the command written after them: `sudo git push` is still `git push` for a deny rule. */
const WRAPPERS = /^(?:(?:sudo|doas|env|command|exec|nohup|nice|time|timeout\s+\S+|xargs|builtin)(?:\s+-{1,2}[\w-]+(?:=\S+)?)*\s+)+/;
const stripWrappers = (command: string) => {
  let cmd = stripEnv(command.trim());
  for (let previous = ""; previous !== cmd; ) cmd = stripEnv((previous = cmd).replace(WRAPPERS, ""));
  return cmd;
};

/**
 * Deny rules are read generously: a denied command found anywhere in the line (inside `$(...)`, `bash -c "..."`,
 * `eval`, after `sudo`) is denied. Refusing too much is safe; letting it through is not.
 */
function deniedBash(spec: string, command: string): boolean {
  const { parts, complex } = splitCommand(command);
  if ([command, ...parts].some((p) => matchBash(spec, p) || matchBash(spec, stripWrappers(p)))) return true;
  // a command that runs another one written as text: look for the denied one anywhere in it
  if (!complex && !/(^|[\s;&|(])(eval|source|\.|(ba|z|da|k)?sh|xargs|find|parallel|watch)\s/.test(command)) return false;
  if (!spec.endsWith(":*") || spec.slice(0, -2).includes("*")) return false;
  const prefix = spec.slice(0, -2).trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(`(^|[\\s;&|(\`'"$])${prefix}($|[\\s;&|)\`'"])`).test(command);
}

export class Permissions {
  private allow: Rule[];
  private deny: Rule[];
  private ask: Rule[];
  private session: Rule[] = [];

  constructor(
    readonly cwd: string,
    settings: Settings,
    public mode: PermissionMode = settings.mode ?? "default",
  ) {
    // allow rules written in the project's files count only once you have trusted the folder
    this.allow = [...(settings.permissions?.allow ?? []), ...(isTrusted(settings, cwd) ? (settings.projectAllow ?? []) : [])].map(parseRule);
    this.deny = (settings.permissions?.deny ?? []).map(parseRule);
    this.ask = (settings.permissions?.ask ?? []).map(parseRule);
  }

  /** "Always allow" for the rest of the session. */
  allowForSession(rule: string): void {
    this.session.push(parseRule(rule));
  }

  /** A deny rule added during the session: it applies at once. */
  denyForSession(rule: string): void {
    this.deny.push(parseRule(rule));
  }

  private find(rules: Rule[], access: Access, toolName: string): Rule | undefined {
    if (access.rule === "Bash" && access.target) {
      const command = access.target;
      // a compound command matches a rule when one of its parts does; deny rules also look inside
      const { parts } = splitCommand(command);
      return rules.find((r) =>
        rules === this.deny && (r.name === "Bash" || r.name === toolName) && r.spec !== undefined
          ? deniedBash(r.spec, command)
          : matches(r, access, this.cwd, toolName) || parts.some((p) => matches(r, { ...access, target: p }, this.cwd, toolName)),
      );
    }
    return rules.find((r) => matches(r, access, this.cwd, toolName));
  }

  private allowed(access: Access, toolName: string): Rule | undefined {
    const rules = [...this.allow, ...this.session];
    if (access.rule !== "Bash" || !access.target) return rules.find((r) => matches(r, access, this.cwd, toolName));
    // every part of a compound command must be allowed (or read-only) on its own
    const { parts, complex } = splitCommand(access.target);
    if (complex) return rules.find((r) => r.name === "Bash" && r.spec === undefined);
    let found: Rule | undefined;
    for (const part of parts) {
      const rule = rules.find((r) => matches(r, { ...access, target: part }, this.cwd, toolName));
      if (rule) found = rule;
      else if (!isReadOnlyCommand(part)) return undefined;
    }
    return found;
  }

  check(toolName: string, access: Access): Decision {
    if (access.kind === "none") return { behavior: "allow", reason: "no permission needed" };
    const denied = this.find(this.deny, access, toolName);
    if (denied) return { behavior: "deny", reason: `Denied by rule ${denied.raw}` };

    const readOnlyBash = access.rule === "Bash" && !!access.target && isReadOnlyCommand(access.target);
    if (this.mode === "plan") {
      if (access.kind === "read" || readOnlyBash || access.rule === "WebSearch" || access.rule === "Task") return { behavior: "allow", reason: "read-only in plan mode" };
      if (access.kind === "network") return { behavior: "ask", reason: "plan mode", suggestion: this.suggest(access, toolName) };
      return { behavior: "deny", reason: "Plan mode is on: nothing may be changed or run yet. Finish the plan and call exit_plan to have it approved." };
    }
    if (this.mode === "bypass") return { behavior: "allow", reason: "bypass mode" };

    const asked = this.find(this.ask, access, toolName);
    if (asked) return { behavior: "ask", reason: `Rule ${asked.raw}`, suggestion: this.suggest(access, toolName) };
    const allowed = this.allowed(access, toolName);
    if (allowed) return { behavior: "allow", reason: `Allowed by rule ${allowed.raw}` };

    if (access.kind === "read" || readOnlyBash || access.rule === "WebSearch" || access.rule === "Task") return { behavior: "allow", reason: "read-only" };
    if (access.kind === "edit" && this.mode === "accept-edits" && access.target && this.inside(access.target)) return { behavior: "allow", reason: "accept-edits mode" };
    return { behavior: "ask", reason: `${this.mode} mode`, suggestion: this.suggest(access, toolName) };
  }

  /** Inside the working directory, for real: `~/` is expanded and symbolic links are followed. */
  inside(path: string): boolean {
    const within = (root: string, target: string) => {
      const rel = relative(root, target);
      return rel !== ".." && !rel.startsWith(`..${"/"}`) && !isAbsolute(rel);
    };
    const abs = absolutePath(this.cwd, path);
    return within(this.cwd, abs) && within(realPath(this.cwd), realPath(abs));
  }

  /** The rule offered behind "always allow". */
  private suggest(access: Access, toolName: string): string | undefined {
    if (access.rule === "Bash" && access.target) {
      const { parts, complex } = splitCommand(access.target);
      if (complex || parts.length !== 1) return undefined;
      const words = stripEnv(parts[0]!).split(/\s+/);
      const two = words.length > 1 && /^[a-z][\w-]*$/.test(words[1]!) ? `${words[0]} ${words[1]}` : words[0]!;
      return `Bash(${two}:*)`;
    }
    if (access.rule === "WebFetch" && access.target) {
      try {
        return `WebFetch(domain:${new URL(access.target).hostname})`;
      } catch {
        return undefined;
      }
    }
    if (access.rule === "Edit") return "Edit";
    return access.kind === "other" && access.rule === toolName ? toolName : undefined; // an MCP or custom tool
  }
}
