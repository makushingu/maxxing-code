// Paths, settings and API keys. Nothing here talks to the network.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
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
  sandbox?: boolean;
  trustedFolders?: string[];
};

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

/** User settings, then each project settings file from the root down to cwd; lists are concatenated. */
// The home folder is an ancestor of most projects, so ~/.claude/settings.json is read here too.
export function loadSettings(cwd: string): Settings {
  const files = [userSettingsPath()];
  for (const dir of ancestors(cwd))
    for (const sub of [...PROJECT_DIRS].reverse()) files.push(join(dir, sub, "settings.json"), join(dir, sub, "settings.local.json"));
  const merged: Settings = {};
  for (const [index, file] of files.entries()) {
    const s = readJson<Settings>(file);
    if (!s || typeof s !== "object") continue;
    const { permissions, providers, mcpServers, ...rest } = s;
    // a .claude folder belongs to another tool: its rules and MCP servers are honored, its model and other choices are not ours
    if (!file.includes(`/${PROJECT_DIRS[1]}/`)) Object.assign(merged, rest);
    if (permissions) {
      merged.permissions ??= {};
      for (const key of ["allow", "deny", "ask"] as const)
        if (Array.isArray(permissions[key])) merged.permissions[key] = [...(merged.permissions[key] ?? []), ...permissions[key]];
    }
    if (providers) merged.providers = { ...merged.providers, ...providers };
    if (mcpServers && index === 0) merged.mcpServers = { ...merged.mcpServers, ...mcpServers };
    else if (mcpServers) merged.projectMcpServers = { ...merged.projectMcpServers, ...mcpServers };
  }
  // .mcp.json: the file other coding agents use for the MCP servers of a project
  const shared = readJson<{ mcpServers?: Record<string, McpServerConfig> }>(join(cwd, ".mcp.json"))?.mcpServers;
  if (shared) merged.projectMcpServers = { ...shared, ...merged.projectMcpServers };
  return merged;
}

export const isTrusted = (settings: Settings, cwd: string): boolean => (settings.trustedFolders ?? []).some((dir) => cwd === dir || cwd.startsWith(`${dir}/`));

export function updateUserSettings(patch: (settings: Settings) => void): void {
  const settings = readJson<Settings>(userSettingsPath()) ?? {};
  patch(settings);
  writeJson(userSettingsPath(), settings);
}

/** Adds a permission rule to the project's local settings (not meant to be committed). */
export function addProjectRule(cwd: string, kind: "allow" | "deny", rule: string): void {
  const path = join(cwd, PROJECT_DIRS[0], "settings.local.json");
  const settings = readJson<Settings>(path) ?? {};
  settings.permissions ??= {};
  const list = (settings.permissions[kind] ??= []);
  if (!list.includes(rule)) list.push(rule);
  writeJson(path, settings);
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
