import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { listProviders } from "../src/catalog/index.ts";
import { writtenToolCalls } from "../src/core/repair.ts";
import { createProvider } from "../src/providers/aisdk.ts";
import { call, calls, makeAgent, say, tempDir } from "./helpers.ts";

test("a tool call written as text is read back as a call", async () => {
  const names = ["read", "write"];
  expect(writtenToolCalls('{"name": "read", "arguments": {"file_path": "a.txt"}}', names)).toMatchObject([{ name: "read", input: { file_path: "a.txt" } }]);
  expect(writtenToolCalls('```json\n{"name":"write","parameters":{"file_path":"b","content":"x"}}\n```', names)).toHaveLength(1);
  expect(writtenToolCalls('<tool_call>{"name":"read","arguments":"{\\"file_path\\":\\"a\\"}"}</tool_call>\n<tool_call>{"name":"read","arguments":{"file_path":"b"}}</tool_call>', names)).toHaveLength(2);
  // not a call: prose around it, an unknown tool, plain JSON
  expect(writtenToolCalls('I will call {"name": "read", "arguments": {}}', names)).toEqual([]);
  expect(writtenToolCalls('{"name": "rm_rf", "arguments": {}}', names)).toEqual([]);
  expect(writtenToolCalls('{"name": "read"}', names)).toEqual([]);

  const cwd = tempDir();
  writeFileSync(join(cwd, "a.txt"), "hello");
  const { agent, provider } = makeAgent([say('{"name": "read", "arguments": {"file_path": "a.txt"}}'), say("done")], { cwd });
  expect((await agent.prompt({ text: "read it" })).text).toBe("done");
  expect((provider.requests[1]!.messages.at(-1)!.content[0] as { output: string }).output).toContain("hello");
});

test("the same call again and again gets a note, then stops the turn", async () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, "a.txt"), "hello");
  const same = () => calls(call("read", { file_path: "a.txt" }));
  const { agent, provider } = makeAgent(Array.from({ length: 12 }, same), { cwd });
  const result = await agent.prompt({ text: "loop" });
  expect(result).toMatchObject({ reason: "error" });
  expect(result.error).toContain("same tool call 10 times");
  const outputs = provider.requests.map((r) => (r.messages.at(-1)!.content[0] as { output?: string }).output ?? "");
  expect(outputs[2]).not.toContain("exact call"); // after the second
  expect(outputs[3]).toContain("exact call 3 times"); // after the third
});

test("a small context gets the first sentence of each tool description", async () => {
  const settings = { providers: { local: { protocol: "openai-chat" as const, context: 8192 } } };
  listProviders(settings); // what resolving the provider does in a real run
  const { agent, provider } = makeAgent([say("ok"), say("ok")], { model: "local/tiny", settings });
  await agent.prompt({ text: "hi" });
  const short = provider.requests[0]!.tools.reduce((n, t) => n + t.description.length, 0);
  const full = agent.tools.reduce((n, t) => n + t.description.length, 0);
  expect(short).toBeLessThan(full * 0.7);
  expect(provider.requests[0]!.tools.every((t) => t.description.length > 10)).toBe(true);
});

test("Claude through OpenRouter is asked to cache, other models are not", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      bodies.push((await request.json()) as Record<string, unknown>);
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const provider = createProvider({ id: "openrouter", protocol: "openai-chat", apiKey: "k", baseURL: `http://127.0.0.1:${server.port}/openrouter.ai/v1` });
    for (const model of ["anthropic/claude-sonnet-5", "openai/gpt-5"]) for await (const _ of provider.stream({ model, system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], maxOutputTokens: 10 })) void _;
    expect(bodies[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(bodies[1]!.cache_control).toBeUndefined();
  } finally {
    server.stop(true);
  }
});
