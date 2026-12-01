// End to end through the real provider adapters, against local servers that
// speak each wire format. No network, no key.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { home, writeJson } from "../src/core/config.ts";
import { runPrint } from "../src/facades/print.ts";
import { createProvider } from "../src/providers/aisdk.ts";
import type { ProviderEvent, ProviderRequest } from "../src/providers/types.ts";
import { tempDir } from "./helpers.ts";
import { startMock } from "./mock-server.ts";

let mock: ReturnType<typeof startMock>;
beforeAll(() => {
  mock = startMock();
  writeJson(join(home(), "settings.json"), { providers: { mock: { protocol: "openai-chat", baseURL: mock.url } } });
});
afterAll(() => mock.stop());

test("-p: a tool call through the OpenAI-compatible adapter", async () => {
  const cwd = tempDir();
  let out = "";
  const code = await runPrint({ cwd, prompt: "write out.txt", model: "mock/test", mode: "bypass" }, {}, (line) => (out += line));
  expect(code).toBe(0);
  expect(readFileSync(join(cwd, "out.txt"), "utf8")).toBe("hello from the mock\n");
  expect(out).toContain("Done. The tool said: Created");
});

test("--json: one event per line, a result at the end; without permission the run says so", async () => {
  const cwd = tempDir();
  const lines: any[] = [];
  const code = await runPrint({ cwd, prompt: "write out.txt", model: "mock/test", json: true }, {}, (line) => void lines.push(JSON.parse(line)));
  expect(code).toBe(0);
  expect(existsSync(join(cwd, "out.txt"))).toBe(false);
  expect(lines[0]).toMatchObject({ type: "session", model: "mock/test", mode: "default" });
  expect(lines.find((l) => l.type === "tool_end")).toMatchObject({ isError: true });
  expect(lines.at(-1)).toMatchObject({ type: "result", reason: "done", usage: { input: 240, output: 60 } });
});

const sse = (events: unknown[], named = false) =>
  new Response(events.map((e: any) => `${named ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const request: ProviderRequest = { model: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [{ name: "bash", description: "run", inputSchema: { type: "object", properties: { command: { type: "string" } } } }] };
const collect = async (events: AsyncIterable<ProviderEvent>) => {
  const out: ProviderEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
};

test("Gemini wire format: text, a function call, usage", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      sse([
        { candidates: [{ content: { role: "model", parts: [{ text: "Let me look. " }] } }] },
        { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "bash", args: { command: "ls" } } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 9, totalTokenCount: 59, cachedContentTokenCount: 20 } },
      ]),
  });
  const events = await collect(createProvider({ id: "google", protocol: "gemini", apiKey: "k", baseURL: `http://localhost:${server.port}` }).stream(request));
  server.stop(true);
  expect(events.find((e) => e.type === "text")).toMatchObject({ delta: "Let me look. " });
  expect(events.find((e) => e.type === "tool_call")).toMatchObject({ name: "bash", input: { command: "ls" } });
  expect(events.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls", usage: { input: 30, cacheRead: 20, output: 9 } });
});

test("Anthropic wire format: thinking, a tool call, cache tokens, cache markers sent", async () => {
  let body: any;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      body = await req.json();
      return sse(
        [
          { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 1 } } },
          { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } },
          { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "bash", input: {} } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"command":"ls"}' } },
          { type: "content_block_stop", index: 1 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 20 } },
          { type: "message_stop" },
        ],
        true,
      );
    },
  });
  const events = await collect(createProvider({ id: "anthropic", protocol: "anthropic", apiKey: "k", baseURL: `http://localhost:${server.port}` }).stream(request));
  server.stop(true);
  expect(events.find((e) => e.type === "thinking")).toMatchObject({ delta: "hmm" });
  expect((events.find((e) => e.type === "thinking_end") as any).meta.anthropic.signature).toBe("sig");
  expect(events.find((e) => e.type === "tool_call")).toMatchObject({ id: "t1", name: "bash", input: { command: "ls" } });
  expect(events.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls", usage: { input: 10, cacheRead: 100, cacheWrite: 5, output: 20 } });
  expect(JSON.stringify(body.system)).toContain("ephemeral");
  expect(JSON.stringify(body.messages.at(-1))).toContain("ephemeral");
});

test("provider errors: overflow and rate limit are told apart", async () => {
  const replies = [new Response(JSON.stringify({ error: { message: "This model's maximum context length is 8192 tokens" } }), { status: 400 }), new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "retry-after": "7" } })];
  const server = Bun.serve({ port: 0, fetch: () => replies.shift()! });
  const provider = createProvider({ id: "x", protocol: "openai-chat", apiKey: "k", baseURL: `http://localhost:${server.port}` });
  const overflow = await collect(provider.stream(request)).catch((e) => e);
  expect(overflow).toMatchObject({ contextOverflow: true, retryable: false });
  const limited = await collect(provider.stream(request)).catch((e) => e);
  expect(limited).toMatchObject({ status: 429, retryable: true, retryAfterMs: 7000 });
  server.stop(true);
});
