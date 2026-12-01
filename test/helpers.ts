import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type AgentOptions, silentHost } from "../src/core/agent.ts";
import type { AgentEvent } from "../src/core/events.ts";
import { Session } from "../src/core/session.ts";
import { type Provider, type ProviderEvent, type ProviderRequest, emptyUsage } from "../src/providers/types.ts";

export const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "mxc-")));
export const usage = (input = 10, output = 5) => ({ ...emptyUsage(), input, output });
export const say = (text: string): ProviderEvent[] => [{ type: "text", delta: text }, { type: "finish", reason: "stop", usage: usage() }];
export const call = (name: string, input: Record<string, unknown>, id = `c${Math.random().toString(36).slice(2, 8)}`): ProviderEvent => ({ type: "tool_call", id, name, input });
export const calls = (...list: ProviderEvent[]): ProviderEvent[] => [...list, { type: "finish", reason: "tool_calls", usage: usage() }];

type Step = ProviderEvent[] | Error | ((request: ProviderRequest) => AsyncIterable<ProviderEvent> | ProviderEvent[]);

/** A provider that plays a script: one step per model call. */
export function scripted(steps: Step[]): Provider & { requests: ProviderRequest[] } {
  const requests: ProviderRequest[] = [];
  return {
    id: "test",
    protocol: "openai-chat",
    requests,
    async *stream(request) {
      requests.push({ ...structuredClone({ ...request, signal: undefined }), signal: request.signal });
      const step = steps.shift();
      if (!step) throw new Error("script exhausted");
      if (step instanceof Error) throw step;
      const events = typeof step === "function" ? step(request) : step;
      await Bun.sleep(0);
      for await (const event of events as AsyncIterable<ProviderEvent>) {
        if (request.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        yield event;
      }
    },
  };
}

export function makeAgent(steps: Step[], options: Partial<AgentOptions> = {}) {
  const cwd = options.cwd ?? tempDir();
  const provider = scripted(steps);
  const events: AgentEvent[] = [];
  const agent = new Agent({
    cwd,
    settings: {},
    session: options.session ?? Session.create(cwd),
    model: "test/model",
    host: silentHost,
    mode: "bypass",
    provider: () => provider,
    retryDelayMs: 1,
    ...options,
    onEvent: (event) => (events.push(event), options.onEvent?.(event)),
  });
  return { agent, provider, events, cwd };
}
