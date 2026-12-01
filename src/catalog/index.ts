// Model catalog: which providers exist, how to reach them, context sizes and
// prices. An embedded copy of models.dev, optionally refreshed into the user's
// folder by `maxxing-code models --refresh` (never refreshed silently).
import { join } from "node:path";
import { type Settings, getKey, home, readJson, writeJson } from "../core/config.ts";
import type { Protocol, Usage } from "../providers/types.ts";
import embedded from "./catalog.json" with { type: "json" };

type RawModel = [context: number, output: number, input$: number, output$: number, cacheRead$: number, cacheWrite$: number, flags: string];
type RawProvider = { name: string; protocol: Protocol; env: string[]; baseURL?: string; models: Record<string, RawModel> };
type Catalog = { source: string; updated: string; providers: Record<string, RawProvider> };

export type ModelInfo = {
  provider: string;
  id: string;
  context: number;
  maxOutput: number;
  price: { input: number; output: number; cacheRead: number; cacheWrite: number };
  reasoning: boolean;
  images: boolean;
  known: boolean;
};
export type ProviderInfo = { id: string; name: string; protocol: Protocol; env: string[]; baseURL?: string; custom?: boolean };

const cachePath = () => join(home(), "catalog.json");
let cached: Catalog | undefined;

export function catalog(): Catalog {
  if (cached) return cached;
  const local = readJson<Catalog>(cachePath());
  cached = local && local.updated > (embedded as unknown as Catalog).updated ? local : (embedded as unknown as Catalog);
  return cached;
}

export async function refreshCatalog(): Promise<string> {
  const { buildCatalog } = await import("./build.ts");
  const fresh = buildCatalog(await (await fetch("https://models.dev/api.json")).json());
  writeJson(cachePath(), fresh);
  cached = fresh as Catalog;
  return `${Object.keys(fresh.providers).length} providers (${fresh.updated})`;
}

/** Endpoints of the user's settings, remembered so that model lookups know their models and context size. */
let own: NonNullable<Settings["providers"]> = {};

export function listProviders(settings: Settings): ProviderInfo[] {
  own = settings.providers ?? own;
  const out: ProviderInfo[] = Object.entries(catalog().providers).map(([id, p]) => ({ id, name: p.name, protocol: p.protocol, env: p.env, baseURL: p.baseURL }));
  for (const [id, p] of Object.entries(settings.providers ?? {})) {
    const known = out.find((o) => o.id === id);
    const info = { id, name: p.name ?? id, protocol: p.protocol, env: p.apiKeyEnv ? [p.apiKeyEnv] : (known?.env ?? []), baseURL: p.baseURL ?? known?.baseURL, custom: true };
    if (known) Object.assign(known, info);
    else out.push(info);
  }
  return out;
}

export const getProvider = (settings: Settings, id: string): ProviderInfo | undefined => listProviders(settings).find((p) => p.id === id);
export const providerKey = (p: ProviderInfo): string | undefined => p.env.map(getKey).find(Boolean);
export const configuredProviders = (settings: Settings): ProviderInfo[] => listProviders(settings).filter((p) => providerKey(p) || (p.custom && !p.env.length));

/** "provider/model" (the model part may itself contain slashes). */
export function splitModel(ref: string): { provider: string; model: string } {
  const i = ref.indexOf("/");
  return i < 0 ? { provider: "", model: ref } : { provider: ref.slice(0, i), model: ref.slice(i + 1) };
}

export function modelInfo(ref: string): ModelInfo {
  const { provider, model } = splitModel(ref);
  const mine = own[provider];
  const raw = catalog().providers[provider]?.models[model] ?? (mine?.models?.includes(model) || mine?.context ? ([mine.context ?? 128_000, 8_192, 0, 0, 0, 0, "i"] as RawModel) : undefined);
  const [context, maxOutput, input, output, cacheRead, cacheWrite, flags] = raw ?? [128_000, 8_192, 0, 0, 0, 0, ""];
  return {
    provider,
    id: model,
    context: context || 128_000,
    maxOutput: maxOutput || 8_192,
    price: { input, output, cacheRead: cacheRead || input, cacheWrite: cacheWrite || input },
    reasoning: flags.includes("r"),
    images: flags.includes("i"),
    known: !!raw,
  };
}

export const listModels = (provider: string): string[] => [...new Set([...(own[provider]?.models ?? []), ...Object.keys(catalog().providers[provider]?.models ?? {})])];

/** Asks an endpoint which models it serves; tries the address as given, then with /v1. */
export async function probeEndpoint(url: string, key?: string): Promise<{ baseURL: string; models: string[]; context?: number } | undefined> {
  const base = url.trim().replace(/\/+$/, "");
  for (const baseURL of [base, `${base}/v1`]) {
    try {
      const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}`, "x-api-key": key, "anthropic-version": "2023-06-01" } : {};
      const response = await fetch(`${baseURL}/models`, { headers, signal: AbortSignal.timeout(8000) });
      if (!response.ok) continue;
      const body = (await response.json()) as { data?: Record<string, unknown>[]; models?: Record<string, unknown>[] };
      const list = body.data ?? body.models;
      if (!Array.isArray(list)) continue;
      const sizes = list.map((m) => Number(m.context_length ?? m.context_window ?? m.max_context_length ?? m.inputTokenLimit)).filter((n) => n > 0);
      return { baseURL, models: list.map((m) => String(m.id ?? m.name ?? "").replace(/^models\//, "")).filter(Boolean), context: sizes.length ? Math.min(...sizes) : undefined };
    } catch {}
  }
  return undefined;
}

/** Cost in dollars of one call, from the catalog prices (per million tokens). */
export function costOf(ref: string, usage: Usage): number {
  const { price } = modelInfo(ref);
  return (usage.input * price.input + usage.output * price.output + usage.cacheRead * price.cacheRead + usage.cacheWrite * price.cacheWrite) / 1_000_000;
}

/** Ollama serves a model with a context of its own (often 4,096 tokens), far below what the model allows: load it and read both. */
export async function ollamaContext(baseURL: string, model: string): Promise<{ served: number; max?: number } | undefined> {
  const origin = baseURL.replace(/\/v1$/, "");
  const post = (path: string) => fetch(`${origin}${path}`, { method: "POST", body: JSON.stringify({ model, stream: false }), signal: AbortSignal.timeout(120_000) });
  try {
    if (!(await post("/api/generate")).ok) return undefined; // an empty request loads the model
    const running = (await (await fetch(`${origin}/api/ps`)).json()) as { models?: { name: string; context_length?: number }[] };
    const served = running.models?.find((m) => m.name === model)?.context_length;
    const details = (await (await post("/api/show")).json()) as { model_info?: Record<string, unknown> };
    const max = Object.entries(details.model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    return served ? { served, max: typeof max === "number" ? max : undefined } : undefined;
  } catch {
    return undefined;
  }
}
