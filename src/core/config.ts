// Paths, settings and API keys. Nothing here talks to the network.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import manifest from "../../package.json" with { type: "json" };
import type { Effort, Protocol } from "../providers/types.ts";

/** Version and repository are written once, in package.json. */
export const VERSION: string = manifest.version;
export const REPO: string = manifest.repository.replace("github:", "");
export const home = () => process.env.MAXXING_CODE_HOME ?? join(homedir(), ".maxxing-code");
export const PROJECT_DIRS = [".maxxing", ".claude"] as const; // native first, then the compatible one

export type PermissionMode = "default" | "accept-edits" | "plan" | "bypass";
export const MODES: PermissionMode[] = ["default", "accept-edits", "plan", "bypass"];

/** An endpoint of your own: `models` lists what it serves, `context` is the context size of those models. */
export type CustomProvider = { protocol: Protocol; baseURL?: string; apiKeyEnv?: string; name?: string; models?: string[]; context?: number };
export type McpServerConfig = { command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string> };

export type Settings = {
  model?: string;
  smallModel?: string;
  effort?: Effort;
  mode?: PermissionMode;
  theme?: string;
  permissions?: { allow?: string[]; deny?: string[]; ask?: string[] };
  providers?: Record<string, CustomProvider>;
  /** MCP servers of the user's own settings. */
  mcpServers?: Record<string, McpServerConfig>;
  /** MCP servers declared by the project folder: started only once the folder is trusted. */
  projectMcpServers?: Record<string, McpServerConfig>;
  /** Allow rules written in the project's own files: they apply only once the folder is trusted. */
  projectAllow?: string[];
  sandbox?: boolean;
  trustedFolders?: string[];
};

/**
 * What a settings file inside a project may set. A repository is not trusted by being opened: it may make
 * things stricter (deny and ask rules, the sandbox, plan mode) but not looser, and never choose where your
 * keys go (`providers`) or what is trusted (`trustedFolders`).
 */
function fromProject(s: Settings, merged: Settings, foreign: boolean, mine: boolean): void {
  if (!foreign) {
    for (const key of ["model", "smallModel", "effort", "theme"] as const) if (s[key] !== undefined) (merged as Record<string, unknown>)[key] = s[key];
    if (s.mode && s.mode !== "bypass") merged.mode = s.mode;
    if (s.sandbox === true) merged.sandbox = true;
  }
  const p = s.permissions;
  if (p && typeof p === "object") {
    merged.permissions ??= {};
    for (const key of ["deny", "ask"] as const) if (Array.isArray(p[key])) merged.permissions[key] = [...(merged.permissions[key] ?? []), ...p[key]];
    // in your home folder itself (~/.claude/settings.json…) the allow rules are yours
    if (Array.isArray(p.allow) && mine) merged.permissions.allow = [...(merged.permissions.allow ?? []), ...p.allow];
    else if (Array.isArray(p.allow)) merged.projectAllow = [...(merged.projectAllow ?? []), ...p.allow];
  }
  if (s.mcpServers && typeof s.mcpServers === "object") merged.projectMcpServers = { ...merged.projectMcpServers, ...s.mcpServers };
}

export function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function writeJson(path: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, mode ? { mode } : undefined);
  if (mode) chmodSync(path, mode);
}

/** Directories from the file system root down to `cwd`. */
export function ancestors(cwd: string): string[] {
  const out: string[] = [];
  for (let dir = cwd; ; dir = dirname(dir)) {
    out.unshift(dir);
    if (dirname(dir) === dir) break;
  }
  return out;
}

const userSettingsPath = () => join(home(), "settings.json");
/** Rules you accepted for a folder ("always allow", /permissions): kept in your own folder, not in the project. */
const rulesPath = (dir: string) => join(home(), "rules", `${new Bun.CryptoHasher("sha256").update(dir).digest("hex").slice(0, 32)}.json`);

/**
 * Your settings, then each project settings file from the root down to cwd; lists are concatenated.
 * Project files are filtered (see `fromProject`); the rules you accepted for a folder are yours and always apply.
 */
// The home folder is an ancestor of most projects, so ~/.claude/settings.json is read here too.
export function loadSettings(cwd: string): Settings {
  const merged: Settings = {};
  const user = readJson<Settings>(userSettingsPath());
  if (user && typeof user === "object") {
    Object.assign(merged, user);
    if (user.permissions) merged.permissions = { allow: [...(user.permissions.allow ?? [])], deny: [...(user.permissions.deny ?? [])], ask: [...(user.permissions.ask ?? [])] };
  }
  for (const dir of ancestors(cwd)) {
    for (const sub of [...PROJECT_DIRS].reverse())
      for (const name of ["settings.json", "settings.local.json"]) {
        const s = readJson<Settings>(join(dir, sub, name));
        // a .claude folder belongs to another tool: its rules and MCP servers are honored, its model and other choices are not ours
        if (s && typeof s === "object") fromProject(s, merged, sub === PROJECT_DIRS[1], dir === homedir());
      }
    const accepted = readJson<{ permissions?: Settings["permissions"] }>(rulesPath(dir))?.permissions;
    if (accepted) {
      merged.permissions ??= {};
      for (const key of ["allow", "deny", "ask"] as const) if (Array.isArray(accepted[key])) merged.permissions[key] = [...(merged.permissions[key] ?? []), ...accepted[key]];
    }
  }
  // .mcp.json: the file other coding agents use for the MCP servers of a project
  const shared = readJson<{ mcpServers?: Record<string, McpServerConfig> }>(join(cwd, ".mcp.json"))?.mcpServers;
  if (shared) merged.projectMcpServers = { ...shared, ...merged.projectMcpServers };
  return merged;
}

/** Trusted folders come from your own settings only (see `loadSettings`); an entry must be an absolute path. */
export const isTrusted = (settings: Settings, cwd: string): boolean =>
  (settings.trustedFolders ?? []).some((entry) => {
    if (typeof entry !== "string" || !isAbsolute(entry)) return false;
    const dir = resolve(entry);
    return cwd === dir || cwd.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
  });

export function updateUserSettings(patch: (settings: Settings) => void): void {
  const settings = readJson<Settings>(userSettingsPath()) ?? {};
  patch(settings);
  writeJson(userSettingsPath(), settings);
}

/** Saves a permission rule for this folder (and the folders below it), in your own folder. */
export function addProjectRule(cwd: string, kind: "allow" | "deny", rule: string): string {
  const path = rulesPath(cwd);
  const saved = readJson<{ path?: string; permissions?: Settings["permissions"] }>(path) ?? {};
  saved.path = cwd;
  saved.permissions ??= {};
  const list = (saved.permissions[kind] ??= []);
  if (!list.includes(rule)) list.push(rule);
  writeJson(path, saved, 0o600);
  return path;
}

const keysPath = () => join(home(), "keys.json");
export const loadKeys = (): Record<string, string> => readJson<Record<string, string>>(keysPath()) ?? {};

export function saveKey(name: string, value: string | undefined): void {
  const keys = loadKeys();
  if (value) keys[name] = value;
  else delete keys[name];
  writeJson(keysPath(), keys, 0o600);
}

/** An API key by variable name: the environment wins, then the user's key file (0600). */
export const getKey = (name: string): string | undefined => process.env[name] || loadKeys()[name] || undefined;

export const ensureDir = (path: string): string => {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
  return path;
};
