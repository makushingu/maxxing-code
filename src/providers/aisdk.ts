// Adapter: the AI SDK provider packages (Apache-2.0) behind our Provider
// interface. Only the low-level language model spec is used (doStream), so a
// protocol can later be replaced by our own client without touching the core.
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Message } from "@ai-sdk/provider";
import { APICallError } from "@ai-sdk/provider";
import {
  type Effort,
  type FinishReason,
  type Message,
  type Protocol,
  type Provider,
  type ProviderEvent,
  ProviderError,
  type ProviderRequest,
} from "./types.ts";

export type ProviderConfig = {
  id: string;
  protocol: Protocol;
  apiKey: string;
  baseURL?: string;
  headers?: Record<string, string>;
};

const OVERFLOW = /context (length|window)|too many tokens|maximum context|prompt is too long|exceeds? the (model'?s? )?(max|context)|input is too long|reduce the length/i;

export function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (APICallError.isInstance(error)) {
    const body = typeof error.responseBody === "string" ? error.responseBody : "";
    const raw = /"raw":"((?:[^"\\]|\\.)*)"/.exec(body)?.[1];
    const message = [error.message || "provider error", raw].filter(Boolean).join(": ").slice(0, 500);
    const overflow = OVERFLOW.test(message) || OVERFLOW.test(body) || error.statusCode === 413;
    const after = Number(error.responseHeaders?.["retry-after"]);
    const status = error.statusCode;
    const retryable = !overflow && (error.isRetryable || status === 429 || (status !== undefined && status >= 500));
    return new ProviderError(message, status, retryable, overflow, Number.isFinite(after) ? after * 1000 : undefined);
  }
  const e = error as { name?: string; message?: string; code?: string };
  if (e?.name === "AbortError") throw error;
  const message = e?.message ?? String(error);
  const network = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket|network|terminated|overloaded/i.test(message + (e?.code ?? ""));
  return new ProviderError(message, undefined, network, OVERFLOW.test(message));
}

function toPrompt(system: string, messages: Message[], protocol: Protocol): LanguageModelV4Message[] {
  const cache = protocol === "anthropic" ? { anthropic: { cacheControl: { type: "ephemeral" } } } : undefined;
  const out: LanguageModelV4Message[] = [];
  if (system) out.push({ role: "system", content: system, providerOptions: cache });
  for (const m of messages) {
    if (m.role === "user") {
      out.push({
        role: "user",
        content: m.content.map((b) =>
          b.type === "text"
            ? { type: "text" as const, text: b.text }
            : { type: "file" as const, mediaType: b.mediaType, data: { type: "data" as const, data: b.data } },
        ),
      });
    } else if (m.role === "assistant") {
      const content = m.content
        .filter((b) => b.type !== "text" || b.text !== "")
        .map((b) => {
          if (b.type === "text") return { type: "text" as const, text: b.text };
          if (b.type === "thinking") return { type: "reasoning" as const, text: b.text, providerOptions: b.meta as never };
          return { type: "tool-call" as const, toolCallId: b.id, toolName: b.name, input: b.input, providerOptions: b.meta as never };
        });
      if (content.length) out.push({ role: "assistant", content });
    } else {
      out.push({
        role: "tool",
        content: m.content.map((b) => ({
          type: "tool-result" as const,
          toolCallId: b.id,
          toolName: b.name,
          output: b.images?.length
            ? {
                type: "content" as const,
                value: [
                  { type: "text" as const, text: b.output },
                  ...b.images.map((i) => ({ type: "file" as const, mediaType: i.mediaType, data: { type: "data" as const, data: i.data } })),
                ],
              }
            : b.isError
              ? { type: "error-text" as const, value: b.output }
              : { type: "text" as const, value: b.output },
        })),
      });
    }
  }
  // Cache breakpoint on the last message: the whole prefix is reused next call.
  const last = out[out.length - 1];
  if (cache && last && last.role !== "system") last.providerOptions = cache;
  return out;
}

const REASONING: Record<Effort, LanguageModelV4CallOptions["reasoning"]> = {
  none: "none",
  low: "low",
  medium: "medium",
  high: "high",
  max: "max",
};

function finishReason(unified: string): FinishReason {
  if (unified === "tool-calls") return "tool_calls";
  if (unified === "content-filter") return "content_filter";
  if (unified === "stop" || unified === "length" || unified === "error") return unified;
  return "other";
}

function parseInput(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : { value };
  } catch {
    return { __invalid_json: raw };
  }
}

export function createProvider(config: ProviderConfig): Provider {
  const { id, protocol, apiKey, baseURL, headers } = config;
  const model = (name: string): LanguageModelV4 => {
    switch (protocol) {
      case "anthropic":
        return createAnthropic({ apiKey, baseURL, headers })(name);
      case "gemini":
        return createGoogleGenerativeAI({ apiKey, baseURL, headers })(name);
      case "openai-responses":
        return createOpenAI({ apiKey, baseURL, headers }).responses(name);
      case "openai-chat":
        return createOpenAICompatible({ name: id, apiKey, baseURL: baseURL ?? "https://api.openai.com/v1", headers, includeUsage: true })(name);
    }
  };

  async function* stream(request: ProviderRequest): AsyncGenerator<ProviderEvent> {
    const options: LanguageModelV4CallOptions = {
      prompt: toPrompt(request.system, request.messages, protocol),
      tools: request.tools.length
        ? request.tools.map((t) => ({ type: "function" as const, name: t.name, description: t.description, inputSchema: t.inputSchema }))
        : undefined,
      maxOutputTokens: request.maxOutputTokens,
      abortSignal: request.signal,
      reasoning: request.effort ? REASONING[request.effort] : undefined,
      // OpenRouter caches most models by itself; Claude models need to be asked, with one field for the whole request
      providerOptions: baseURL?.includes("openrouter.ai") && request.model.startsWith("anthropic/") ? { [id]: { cache_control: { type: "ephemeral" } } } : undefined,
    };
    const reader = await Promise.resolve(model(request.model).doStream(options)).then(
      (result) => result.stream.getReader(),
      (error: unknown) => {
        throw toProviderError(error);
      },
    );
    const reasoningMeta = new Map<string, unknown>();
    try {
      while (true) {
        const { done, value: part } = await reader.read();
        if (done) break;
        switch (part.type) {
          case "text-delta":
            if (part.delta) yield { type: "text", delta: part.delta };
            break;
          case "reasoning-start":
            if (part.providerMetadata) reasoningMeta.set(part.id, part.providerMetadata);
            break;
          case "reasoning-delta":
            if (part.providerMetadata) reasoningMeta.set(part.id, part.providerMetadata);
            if (part.delta) yield { type: "thinking", delta: part.delta };
            break;
          case "reasoning-end":
            yield { type: "thinking_end", meta: part.providerMetadata ?? reasoningMeta.get(part.id) };
            break;
          case "tool-input-start":
            if (!part.providerExecuted) yield { type: "tool_call_start", id: part.id, name: part.toolName };
            break;
          case "tool-call":
            if (!part.providerExecuted)
              yield { type: "tool_call", id: part.toolCallId, name: part.toolName, input: parseInput(part.input), meta: part.providerMetadata };
            break;
          case "finish": {
            const u = part.usage;
            const cacheRead = u.inputTokens.cacheRead ?? 0;
            const cacheWrite = u.inputTokens.cacheWrite ?? 0;
            const total = u.inputTokens.total ?? 0;
            const raw = (part.providerMetadata ?? {}) as Record<string, { usage?: { cost?: number } } | undefined>;
            const cost = raw[id]?.usage?.cost ?? raw.openrouter?.usage?.cost;
            yield {
              type: "finish",
              reason: finishReason(part.finishReason.unified),
              usage: {
                input: u.inputTokens.noCache ?? Math.max(0, total - cacheRead - cacheWrite),
                output: u.outputTokens.total ?? 0,
                cacheRead,
                cacheWrite,
                reasoning: u.outputTokens.reasoning ?? 0,
              },
              cost: typeof cost === "number" ? cost : undefined,
            };
            break;
          }
          case "error":
            throw toProviderError(part.error);
        }
      }
    } catch (error) {
      throw toProviderError(error);
    } finally {
      reader.releaseLock();
    }
  }

  return { id, protocol, stream };
}
