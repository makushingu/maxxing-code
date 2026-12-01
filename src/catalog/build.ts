// Turns the models.dev (MIT) database into our slim catalog: only the providers
// we can talk to, only the fields we use.
const PROTOCOLS: Record<string, string> = {
  "@ai-sdk/anthropic": "anthropic",
  "@ai-sdk/openai": "openai-responses",
  "@ai-sdk/google": "gemini",
  "@ai-sdk/openai-compatible": "openai-chat",
  "@openrouter/ai-sdk-provider": "openai-chat",
};
// Providers with an OpenAI-compatible endpoint that models.dev lists under their own SDK.
const BASE: Record<string, string> = {
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  mistral: "https://api.mistral.ai/v1",
  xai: "https://api.x.ai/v1",
  cerebras: "https://api.cerebras.ai/v1",
  togetherai: "https://api.together.xyz/v1",
  deepinfra: "https://api.deepinfra.com/v1/openai",
  "fireworks-ai": "https://api.fireworks.ai/inference/v1",
};
export function buildCatalog(source: unknown) {
  const providers: Record<string, { name: string; protocol: string; env: string[]; baseURL?: string; models: Record<string, unknown> }> = {};
  for (const [id, p] of Object.entries<any>(source as object).sort(([a], [b]) => a.localeCompare(b))) {
    const protocol = PROTOCOLS[p.npm] ?? (BASE[id] ? "openai-chat" : undefined);
    const baseURL = p.api ?? BASE[id];
    if (!protocol || (protocol === "openai-chat" && !baseURL) || !p.env?.length) continue;
    const models: Record<string, unknown> = {};
    for (const [mid, m] of Object.entries<any>(p.models).sort(([a], [b]) => a.localeCompare(b))) {
      if (!m.tool_call || !m.modalities?.output?.includes("text")) continue;
      // [context, maxOutput, $in, $out, $cacheRead, $cacheWrite, flags] ; prices per million tokens
      const flags = (m.reasoning ? "r" : "") + (m.modalities?.input?.includes("image") ? "i" : "");
      models[mid] = [m.limit?.context ?? 0, m.limit?.output ?? 0, m.cost?.input ?? 0, m.cost?.output ?? 0, m.cost?.cache_read ?? 0, m.cost?.cache_write ?? 0, flags];
    }
    if (Object.keys(models).length) providers[id] = { name: p.name, protocol, env: p.env, ...(baseURL ? { baseURL } : {}), models };
  }
  return { source: "models.dev", updated: new Date().toISOString().slice(0, 10), providers };
}
