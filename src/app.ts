// What every front end needs to start: settings, a session, a model, an agent.
import { configuredProviders, getProvider, listModels, providerKey, splitModel } from "./catalog/index.ts";
import { Agent, type AgentOptions } from "./core/agent.ts";
import { type PermissionMode, type Settings, loadSettings } from "./core/config.ts";
import { Session, findSession, listSessions } from "./core/session.ts";
import type { Effort } from "./providers/types.ts";
import type { Host } from "./tools/types.ts";

export type StartOptions = {
  cwd: string;
  model?: string;
  mode?: PermissionMode;
  effort?: Effort;
  continue?: boolean;
  resume?: string;
  allow?: string[];
  deny?: string[];
  persist?: boolean;
};

// Preferred model families when nothing was chosen, per provider.
const PREFERRED: [provider: string, pattern: RegExp][] = [
  ["anthropic", /^claude-sonnet/],
  ["openai", /^gpt-[\d.]+(-codex)?$/],
  ["google", /^gemini-[\d.]+-pro/],
  ["openrouter", /^anthropic\/claude-sonnet/],
];

/** The model to use when none was given: the setting, the environment, then a sensible pick among providers that have a key. */
export function defaultModel(settings: Settings): string | undefined {
  if (process.env.MAXXING_CODE_MODEL) return process.env.MAXXING_CODE_MODEL;
  if (settings.model) return settings.model;
  const ready = new Set(configuredProviders(settings).map((p) => p.id));
  for (const [provider, pattern] of PREFERRED) {
    if (!ready.has(provider)) continue;
    const match = listModels(provider).filter((m) => pattern.test(m)).sort().at(-1);
    if (match) return `${provider}/${match}`;
  }
  return undefined;
}

/** Explains what is wrong with a model reference, or returns undefined when it can be used. */
export function modelProblem(settings: Settings, ref: string | undefined): string | undefined {
  if (!ref) return "No model chosen. Pick one with --model provider/model (or /model), for example anthropic/claude-sonnet-4-5 or openrouter/google/gemma-4-31b-it:free. `maxxing-code models` lists them.";
  const { provider, model } = splitModel(ref);
  const info = getProvider(settings, provider);
  if (!info || !model) return `Unknown provider in "${ref}". Write it as provider/model. \`maxxing-code models\` lists the providers.`;
  if (!providerKey(info) && info.env.length) return `No API key for ${info.name}. Set ${info.env[0]} in the environment, or run: maxxing-code keys set ${info.env[0]}`;
  return undefined;
}

export function openSession(options: StartOptions): Session {
  if (options.resume) {
    const found = findSession(options.resume, options.cwd);
    if (!found) throw new Error(`No session matches "${options.resume}".`);
    return Session.open(found.path);
  }
  if (options.continue) {
    const last = listSessions(options.cwd)[0];
    if (last) return Session.open(last.path);
  }
  return Session.create(options.cwd, { persist: options.persist });
}

export function startSettings(options: StartOptions): Settings {
  const settings = loadSettings(options.cwd);
  if (options.allow?.length || options.deny?.length) {
    settings.permissions ??= {};
    settings.permissions.allow = [...(settings.permissions.allow ?? []), ...(options.allow ?? [])];
    settings.permissions.deny = [...(settings.permissions.deny ?? []), ...(options.deny ?? [])];
  }
  return settings;
}

export function createAgent(options: StartOptions, host: Host, extra: Partial<AgentOptions> = {}): Agent {
  const settings = extra.settings ?? startSettings(options);
  const session = extra.session ?? openSession(options);
  const model = options.model ?? session.meta<string>("model") ?? extra.model ?? defaultModel(settings);
  const problem = extra.provider ? undefined : modelProblem(settings, model);
  if (problem) throw new Error(problem);
  return new Agent({ ...extra, cwd: options.cwd, settings, session, model: model!, host, mode: options.mode ?? extra.mode, effort: options.effort ?? extra.effort });
}
