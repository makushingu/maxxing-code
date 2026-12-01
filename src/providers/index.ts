import { getProvider, providerKey, splitModel } from "../catalog/index.ts";
import type { Settings } from "../core/config.ts";
import { createProvider } from "./aisdk.ts";
import { type Provider, ProviderError } from "./types.ts";

const cache = new Map<string, Provider>();

/** The provider of a "provider/model" reference, with its key from the environment or the key file. */
export function resolveProvider(settings: Settings, ref: string): Provider {
  const { provider: id } = splitModel(ref);
  const info = getProvider(settings, id);
  if (!info) throw new ProviderError(`Unknown provider "${id}" in model "${ref}". Use provider/model, for example anthropic/claude-sonnet-4-5 or openrouter/google/gemma-4-31b-it:free.`);
  const apiKey = providerKey(info);
  if (!apiKey && info.env.length) throw new ProviderError(`No API key for ${info.name}: set ${info.env[0]} or run \`maxxing-code keys set ${info.env[0]}\`.`);
  const cacheKey = `${id}:${info.protocol}:${info.baseURL}:${apiKey}`;
  let provider = cache.get(cacheKey);
  if (!provider) cache.set(cacheKey, (provider = createProvider({ id, protocol: info.protocol, apiKey: apiKey ?? "none", baseURL: info.baseURL })));
  return provider;
}
