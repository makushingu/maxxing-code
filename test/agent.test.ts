import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Session } from "../src/core/session.ts";
import { ProviderError, type ProviderEvent } from "../src/providers/types.ts";
import { call, calls, makeAgent, say, tempDir, usage } from "./helpers.ts";

test("a plain answer", async () => {
  const { agent, events } = makeAgent([say("hello")]);
  const result = await agent.prompt({ text: "hi" });
  expect(result).toMatchObject({ reason: "done", text: "hello" });
  expect(events.map((e) => e.type)).toEqual(["turn_start", "user_message", "text", "assistant_message", "turn_end"]);
});

test("tool calls run and their results go back to the model", async () => {
  const { agent, provider, cwd } = makeAgent([calls(call("write", { file_path: "a.txt", content: "one\n" })), calls(call("edit", { file_path: "a.txt", old_string: "one", new_string: "two" })), say("done")]);
  const result = await agent.prompt({ text: "go" });
  expect(result.reason).toBe("done");
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("two\n");
  const last = provider.requests[2]!.messages;
  expect(last.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "tool"]);
  expect(agent.undo()).toEqual([join(cwd, "a.txt")]);
  expect(existsSync(join(cwd, "a.txt"))).toBe(false);
  expect(agent.session.context().messages).toHaveLength(0);
});

test("independent tools run in parallel, others in order", async () => {
  const { agent, cwd, events } = makeAgent([calls(call("bash", { command: "sleep 0.3; echo a" }), call("read", { file_path: "f" }, "r1"), call("read", { file_path: "f" }, "r2"), call("glob", { pattern: "*" }, "g1")), say("ok")]);
  writeFileSync(join(cwd, "f"), "x\n");
  await agent.prompt({ text: "go" });
  const order = events.filter((e) => e.type === "tool_start" || e.type === "tool_end").map((e) => `${e.type}:${(e as any).id}`);
  expect(order.slice(0, 2).every((o) => o.includes("tool_"))).toBe(true);
  // the three read-only calls all start before any of them ends
  const firstEnd = order.findIndex((o) => o === "tool_end:r1" || o === "tool_end:r2" || o === "tool_end:g1");
  expect(order.slice(0, firstEnd).filter((o) => o.startsWith("tool_start:") && /r1|r2|g1/.test(o))).toHaveLength(3);
});

test("unknown tools and bad arguments come back as errors, not crashes", async () => {
  const { agent, provider } = makeAgent([calls(call("nope", {}), call("read", {}), call("read", { __invalid_json: "{" })), say("ok")]);
  await agent.prompt({ text: "go" });
  const results = provider.requests[1]!.messages.at(-1)!.content as any[];
  expect(results.map((r) => r.isError)).toEqual([true, true, true]);
  expect(results[0].output).toContain("Unknown tool");
});

test("permissions: ask, deny with a message, deny without, always", async () => {
  const asked: string[] = [];
  const answers = [{ behavior: "deny" as const, message: "use b.txt" }, { behavior: "always" as const }, { behavior: "deny" as const }];
  const host = { requestPermission: async (r: any) => (asked.push(r.access.title), answers.shift()!), askUser: async () => "x", approvePlan: async () => ({ approved: true }) };
  const { agent, provider } = makeAgent(
    [calls(call("write", { file_path: "a.txt", content: "" })), calls(call("bash", { command: "touch b.txt" })), calls(call("bash", { command: "touch c.txt" })), calls(call("bash", { command: "rm b.txt" })), say("never")],
    { mode: "default", host },
  );
  const result = await agent.prompt({ text: "go" });
  expect(result.reason).toBe("denied");
  expect(asked).toEqual(["Write a.txt", "touch b.txt", "rm b.txt"]); // the second touch is covered by the rule accepted
  expect((provider.requests[1]!.messages.at(-1)!.content[0] as any).output).toContain("use b.txt");
  expect(agent.session.context().messages.at(-1)!.role).toBe("tool");
});

test("plan mode refuses changes until the plan is approved", async () => {
  const host = { requestPermission: async () => ({ behavior: "allow" as const }), askUser: async () => "x", approvePlan: async () => ({ approved: true, mode: "accept-edits" as const }) };
  const { agent, provider, cwd } = makeAgent([calls(call("write", { file_path: "a", content: "x" })), calls(call("exit_plan", { plan: "# plan" })), calls(call("write", { file_path: "a", content: "x" })), say("ok")], { mode: "plan", host });
  await agent.prompt({ text: "go" });
  expect((provider.requests[1]!.messages.at(-1)!.content[0] as any).output).toContain("Plan mode");
  expect(agent.mode).toBe("accept-edits");
  expect(existsSync(join(cwd, "a"))).toBe(true);
  expect(provider.requests[0]!.system).toContain("PLAN");
});

test("passing errors are retried three times at most", async () => {
  const flaky = new ProviderError("overloaded", 529, true);
  const { agent, events } = makeAgent([flaky, flaky, say("ok")]);
  expect((await agent.prompt({ text: "go" })).text).toBe("ok");
  expect(events.filter((e) => e.type === "retry")).toHaveLength(2);
  const failing = makeAgent([flaky, flaky, flaky, say("unreached")]);
  expect(await failing.agent.prompt({ text: "go" })).toMatchObject({ reason: "error", error: "overloaded" });
  const fatal = makeAgent([new ProviderError("bad key", 401), say("unreached")]);
  expect(await fatal.agent.prompt({ text: "go" })).toMatchObject({ reason: "error", error: "bad key" });
});

test("interrupting keeps the session coherent", async () => {
  async function* slow(signal?: AbortSignal): AsyncGenerator<ProviderEvent> {
    yield { type: "text", delta: "partial" };
    await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
  }
  const first = makeAgent([(request) => slow(request.signal), say("after")]);
  setTimeout(() => first.agent.interrupt(), 30);
  expect((await first.agent.prompt({ text: "go" })).reason).toBe("interrupted");
  expect(first.agent.session.context().messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect((await first.agent.prompt({ text: "again" })).text).toBe("after");

  const second = makeAgent([calls(call("bash", { command: "sleep 30" }), call("write", { file_path: "never", content: "" })), say("after")]);
  setTimeout(() => second.agent.interrupt(), 100);
  const started = Date.now();
  expect((await second.agent.prompt({ text: "go" })).reason).toBe("interrupted");
  expect(Date.now() - started).toBeLessThan(3000);
  const results = second.agent.session.context().messages.at(-1)!.content as any[];
  expect(results).toHaveLength(2);
  expect(results[1].output).toContain("Not run");
  expect(existsSync(join(second.cwd, "never"))).toBe(false);
});

test("steer is read before the next model call, queue when the turn would end", async () => {
  const { agent, provider } = makeAgent([calls(call("bash", { command: "sleep 0.2" })), say("first"), say("second")]);
  setTimeout(() => (agent.steer({ text: "steered" }), agent.queue({ text: "queued" })), 50);
  const result = await agent.prompt({ text: "go" });
  expect(result.text).toBe("second");
  const texts = (i: number) => provider.requests[i]!.messages.filter((m) => m.role === "user").map((m) => (m.content[0] as any).text);
  expect(texts(1)).toEqual(["go", "steered"]);
  expect(texts(2)).toEqual(["go", "steered", "queued"]);
});

test("a session reloads from its file, and a crash between call and result is repaired", async () => {
  const { agent, cwd } = makeAgent([say("one")]);
  await agent.prompt({ text: "hi" });
  agent.session.append({ type: "message", message: { role: "assistant", content: [{ type: "tool_call", id: "x", name: "bash", input: { command: "ls" } }] } });
  const reopened = Session.open(agent.session.path!);
  const next = makeAgent([say("two")], { cwd, session: reopened });
  expect(reopened.context().messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant", "tool"]);
  await next.agent.prompt({ text: "more" });
  expect(next.provider.requests[0]!.messages).toHaveLength(5);
  expect(reopened.title()).toBe("hi");
});

test("compaction replaces the older part by a summary and keeps the recent part", async () => {
  const big = "x".repeat(60_000);
  const steps = [say(big), say(big), say("SUMMARY TEXT"), say("after")];
  const { agent, provider, events } = makeAgent(steps);
  await agent.prompt({ text: "one" });
  await agent.prompt({ text: "two" });
  expect(await agent.compact(undefined, undefined, true)).toBe(true);
  await agent.prompt({ text: "three" });
  const sent = provider.requests.at(-1)!.messages;
  expect((sent[0]!.content[0] as any).text).toContain("SUMMARY TEXT");
  expect(sent.length).toBeLessThan(6);
  expect(events.some((e) => e.type === "compaction_end" && !e.error)).toBe(true);
  expect(Session.open(agent.session.path!).context().messages).toHaveLength(sent.length + 1);
});

test("a context overflow compacts and tries again", async () => {
  const { agent } = makeAgent([say("a".repeat(30_000)), say("b".repeat(30_000)), new ProviderError("prompt is too long", 400, false, true), say("SUMMARY"), say("recovered")]);
  await agent.prompt({ text: "one" });
  await agent.prompt({ text: "two" });
  expect((await agent.prompt({ text: "three" })).text).toBe("recovered");
});

test("a sub-agent has its own context and returns its last message", async () => {
  const { agent, provider, events } = makeAgent([calls(call("task", { description: "look", prompt: "find it" })), say("found it"), say("the sub-agent says: found it")]);
  const result = await agent.prompt({ text: "go" });
  expect(result.text).toContain("found it");
  expect(provider.requests[1]!.messages).toHaveLength(1);
  expect(provider.requests[1]!.system).toContain("sub-agent");
  expect(provider.requests[1]!.tools.some((t) => t.name === "task")).toBe(false);
  expect(events.some((e) => e.type === "subagent")).toBe(true);
  expect(agent.session.totals().usage.input).toBe(30); // two calls of the agent, one of the sub-agent
});

test("cost and usage add up", async () => {
  const { agent } = makeAgent([[{ type: "text", delta: "x" }, { type: "finish", reason: "stop", usage: usage(100, 50), cost: 0.25 }]]);
  const result = await agent.prompt({ text: "go" });
  expect(result.cost).toBe(0.25);
  expect(agent.session.totals()).toMatchObject({ cost: 0.25, usage: { input: 100, output: 50 } });
});

test("the summary is prepared in the background, then used when the limit is reached", async () => {
  const { agent, provider, events } = makeAgent([say("a".repeat(130_000)), say("b".repeat(130_000)), say("PREPARED SUMMARY"), say("c".repeat(100_000)), say("end")]);
  await agent.prompt({ text: "one" });
  await agent.prompt({ text: "two" });
  // third turn: past 60% of the window, a summary starts next to the model call (no compaction yet)
  await agent.prompt({ text: "three" });
  expect(events.some((e) => e.type === "compaction_start")).toBe(false);
  expect(provider.requests).toHaveLength(4);
  expect(provider.requests[2]!.tools).toHaveLength(0);
  // fourth turn: past 85%, the prepared summary is applied without another call
  await agent.prompt({ text: "four" });
  expect(provider.requests).toHaveLength(5);
  const sent = provider.requests[4]!.messages;
  expect((sent[0]!.content[0] as any).text).toContain("PREPARED SUMMARY");
  expect(JSON.stringify(sent)).not.toContain("aaaa"); // the first answer is now only in the summary
  expect((sent.at(-1)!.content[0] as any).text).toBe("four");
});

test("the core stays small", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = join(import.meta.dir, "../src/core");
  const lines = readdirSync(dir).reduce((sum, file) => sum + readFileSync(join(dir, file), "utf8").split("\n").length, 0);
  expect(lines).toBeLessThan(3000);
});

test("undo also restores what a sub-agent changed, and the turn counts what it spent", async () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, "a.txt"), "before\n");
  writeFileSync(join(cwd, "b.bin"), Buffer.from([0, 255, 1, 2]));
  const { agent } = makeAgent([calls(call("task", { description: "x", prompt: "do" })), calls(call("write", { file_path: "a.txt", content: "child\n" }), call("write", { file_path: "b.bin", content: "text" })), say("child done"), say("parent done")], { cwd });
  const result = await agent.prompt({ text: "go" });
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("child\n");
  expect(result.usage.input).toBe(40); // two calls of the agent, two of the sub-agent
  expect(agent.undo()?.sort()).toEqual([join(cwd, "a.txt"), join(cwd, "b.bin")]);
  expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("before\n");
  expect([...readFileSync(join(cwd, "b.bin"))]).toEqual([0, 255, 1, 2]);
});

test("going back to an earlier message brings back that branch's task list", async () => {
  const { agent } = makeAgent([calls(call("todo", { todos: [{ content: "one", status: "pending" }] })), say("ok"), calls(call("todo", { todos: [{ content: "two", status: "pending" }] })), say("ok")]);
  await agent.prompt({ text: "first" });
  const back = agent.session.leaf;
  await agent.prompt({ text: "second" });
  expect(agent.todos[0]!.content).toBe("two");
  agent.moveTo(back);
  expect(agent.todos[0]!.content).toBe("one");
  expect(agent.session.meta<{ content: string }[]>("todos")![0]!.content).toBe("one");
});

test("custom tools: the model sees and calls them; asked first, then covered by 'always'; refused in plan mode; reloaded", async () => {
  const cwd = tempDir();
  mkdirSync(join(cwd, ".maxxing", "tools"), { recursive: true });
  writeFileSync(join(cwd, ".maxxing", "tools", "count_words.json"), JSON.stringify({ description: "Counts the words of a text", command: "cat | wc -c", parameters: { text: "The text" } }));
  const asked: { title: string; suggestion?: string }[] = [];
  const host = { requestPermission: async (r: any) => (asked.push({ title: r.access.title, suggestion: r.suggestion }), { behavior: "always" as const }), askUser: async () => "x", approvePlan: async () => ({ approved: true }) };
  const { agent, provider } = makeAgent([calls(call("count_words", { text: "ab" })), calls(call("count_words", { text: "abc" })), say("done"), calls(call("count_words", { text: "x" })), say("planned")], { cwd, mode: "default", host, settings: { trustedFolders: [cwd] } });
  expect((await agent.prompt({ text: "go" })).reason).toBe("done");
  const declared = provider.requests[0]!.tools!.find((t) => t.name === "count_words")!;
  expect(declared).toMatchObject({ description: "Counts the words of a text", inputSchema: { required: ["text"] } });
  expect(asked).toEqual([{ title: "count_words: cat | wc -c", suggestion: "count_words" }]);
  const outputs = provider.requests.slice(1, 3).map((r) => (r.messages.at(-1)!.content[0] as any).output.trim());
  expect(outputs).toEqual([String(JSON.stringify({ text: "ab" }).length), String(JSON.stringify({ text: "abc" }).length)]);

  agent.permissions.mode = "plan";
  await agent.prompt({ text: "again" });
  expect((provider.requests.at(-1)!.messages.at(-1)!.content[0] as any).output).toContain("Plan mode is on");

  writeFileSync(join(cwd, ".maxxing", "tools", "second.json"), JSON.stringify({ description: "Another", command: "true" }));
  agent.reload();
  expect(agent.tools.map((t) => t.name)).toContain("second");
});
