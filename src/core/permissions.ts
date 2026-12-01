// Permission modes and allow / deny / ask rules. Rules use the syntax Harness
// already uses: `Bash(git push:*)`, `Read(.env)`, `Edit(src/**)`,
// `WebFetch(domain:example.com)`, `mcp__server__tool`. Deny rules apply in
// every mode, bypass included.
import { homedir } from "node:os";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { PermissionMode, Settings } from "./config.ts";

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

function matchPath(spec: string, target: string, cwd: string): boolean {
  const abs = resolve(cwd, target);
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

// Commands that only read, when written without redirection. Kept short on purpose.
const READ_ONLY = /^(ls|pwd|cat|head|tail|wc|grep|rg|which|date|stat|file|du|df|tree|sort|uniq|cut|echo|true|whoami|uname|basename|dirname|realpath|git (status|diff|log|show|branch|rev-parse|remote -v|ls-files|blame|describe|tag -l|stash list))( |$)/;
export const isReadOnlyCommand = (command: string): boolean => {
  const { parts, complex } = splitCommand(command);
  return !complex && parts.length > 0 && parts.every((p) => READ_ONLY.test(p) && !/[<>]/.test(p.replace(/(["'])(?:\\.|(?!\1).)*\1/g, "")));
};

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
    this.allow = (settings.permissions?.allow ?? []).map(parseRule);
    this.deny = (settings.permissions?.deny ?? []).map(parseRule);
    this.ask = (settings.permissions?.ask ?? []).map(parseRule);
  }

  /** "Always allow" for the rest of the session. */
  allowForSession(rule: string): void {
    this.session.push(parseRule(rule));
  }

  private find(rules: Rule[], access: Access, toolName: string): Rule | undefined {
    if (access.rule === "Bash" && access.target) {
      // a compound command matches a rule when one of its parts does
      const { parts } = splitCommand(access.target);
      return rules.find((r) => matches(r, access, this.cwd, toolName) || parts.some((p) => matches(r, { ...access, target: p }, this.cwd, toolName)));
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

  inside(path: string): boolean {
    const rel = relative(this.cwd, resolve(this.cwd, path));
    return !rel.startsWith("..") && !isAbsolute(rel);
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
    return toolName.startsWith("mcp__") ? toolName : undefined;
  }
}
