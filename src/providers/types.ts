// The provider interface of Maxxing Code. Everything above this file is
// provider-agnostic; everything below it may be replaced protocol by protocol.

export type Effort = "none" | "low" | "medium" | "high" | "max";

export type TextBlock = { type: "text"; text: string };
export type ThinkingBlock = { type: "thinking"; text: string; meta?: unknown };
export type ImageBlock = { type: "image"; mediaType: string; data: string };
export type ToolCallBlock = { type: "tool_call"; id: string; name: string; input: Record<string, unknown>; meta?: unknown };
export type ToolResultBlock = {
  type: "tool_result";
  id: string;
  name: string;
  output: string;
  isError?: boolean;
  images?: ImageBlock[];
};
export type ContentBlock = TextBlock | ThinkingBlock | ImageBlock | ToolCallBlock | ToolResultBlock;

export type Message =
  | { role: "user"; content: (TextBlock | ImageBlock)[] }
  | { role: "assistant"; content: (TextBlock | ThinkingBlock | ToolCallBlock)[] }
  | { role: "tool"; content: ToolResultBlock[] };

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> };

export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number };
export const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });

export type FinishReason = "stop" | "tool_calls" | "length" | "content_filter" | "error" | "other";

export type ProviderRequest = {
  model: string;
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxOutputTokens?: number;
  effort?: Effort;
  signal?: AbortSignal;
};

export type ProviderEvent =
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "thinking_end"; meta?: unknown }
  | { type: "tool_call_start"; id: string; name: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown>; meta?: unknown }
  | { type: "finish"; reason: FinishReason; usage: Usage; cost?: number };

export type Protocol = "anthropic" | "openai-chat" | "openai-responses" | "gemini";

export interface Provider {
  readonly id: string;
  readonly protocol: Protocol;
  stream(request: ProviderRequest): AsyncIterable<ProviderEvent>;
}

/** An error from a provider, with what the loop needs to decide on a retry. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
    readonly contextOverflow = false,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
