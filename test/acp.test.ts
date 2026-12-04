import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { createAcpApp } from "../src/facades/acp.ts";
import { call, calls, say, scripted, tempDir } from "./helpers.ts";

function connect(steps: Parameters<typeof scripted>[0], answer: (request: acp.RequestPermissionRequest) => string | undefined = () => "allow") {
  const provider = scripted(steps);
  const updates: acp.SessionUpdate[] = [];
  const asked: acp.RequestPermissionRequest[] = [];
  const client = acp
    .client({ name: "test" })
    .onNotification(acp.CLIENT_METHODS.session_update, ({ params }) => void updates.push(params.update))
    .onRequest(acp.CLIENT_METHODS.session_request_permission, ({ params }) => {
      asked.push(params);
      const optionId = answer(params);
      return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
    });
  const agent = client.connect(createAcpApp({ provider: () => provider, model: "test/model", retryDelayMs: 1 } as never)).agent;
  return { agent, provider, updates, asked };
}

test("initialize, new session, prompt with a tool call, permission, usage in _meta", async () => {
  const cwd = tempDir();
  const { agent, updates, asked } = connect([calls(call("write", { file_path: "a.txt", content: "x" }, "w1")), say("done")]);
  const init = await agent.request(acp.AGENT_METHODS.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  expect(init.agentInfo?.name).toBe("maxxing-code");
  expect(init.agentCapabilities?.loadSession).toBe(true);
  const session = await agent.request(acp.AGENT_METHODS.session_new, { cwd, mcpServers: [], _meta: { "maxxing-code": { model: "test/model" } } });
  expect(session.modes?.currentModeId).toBe("default");
  expect(session.modes?.availableModes.map((m) => m.id)).toEqual(["default", "accept-edits", "plan", "bypass"]);
  const response = await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId: session.sessionId, prompt: [{ type: "text", text: "go" }] });
  expect(response.stopReason).toBe("end_turn");
  expect((response._meta as any)["maxxing-code"].usage.input).toBe(20);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.toolCall).toMatchObject({ toolCallId: "w1", kind: "edit" });
  expect(asked[0]!.options.map((o) => o.kind)).toEqual(["allow_once", "allow_always", "reject_once"]);
  expect(existsSync(join(cwd, "a.txt"))).toBe(true);
  const kinds = updates.map((u) => u.sessionUpdate);
  expect(kinds).toContain("tool_call");
  expect(kinds).toContain("agent_message_chunk");
  const done = updates.find((u) => u.sessionUpdate === "tool_call_update" && u.status === "completed") as any;
  expect(done.content[0].content.text).toContain("+x");
  const usage = updates.filter((u) => u.sessionUpdate === "usage_update") as any[];
  expect(usage).toHaveLength(2);
  expect(usage[0]._meta["maxxing-code"]).toMatchObject({ model: "test/model", usage: { input: 10, output: 5 } });

  // the session can be loaded again: its history is replayed
  const again = connect([say("more")]);
  await again.agent.request(acp.AGENT_METHODS.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  await again.agent.request(acp.AGENT_METHODS.session_load, { sessionId: session.sessionId, cwd, mcpServers: [] });
  expect(again.updates.map((u) => u.sessionUpdate).slice(0, 4)).toEqual(["user_message_chunk", "tool_call", "tool_call_update", "agent_message_chunk"]);
  const listed = await again.agent.request(acp.AGENT_METHODS.session_list, { cwd });
  expect(listed.sessions.map((s) => s.sessionId)).toContain(session.sessionId);
});

test("fork: a copy of the conversation that goes its own way", async () => {
  const cwd = tempDir();
  const { agent, provider } = connect([say("hello"), say("from the fork"), say("from the original")]);
  const init = await agent.request(acp.AGENT_METHODS.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  expect(init.agentCapabilities?.sessionCapabilities?.fork).toEqual({});
  const { sessionId } = await agent.request(acp.AGENT_METHODS.session_new, { cwd, mcpServers: [] });
  await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: [{ type: "text", text: "first" }] });

  const fork = await agent.request(acp.AGENT_METHODS.session_fork, { sessionId, cwd, mcpServers: [] });
  expect(fork.sessionId).not.toBe(sessionId);
  expect(fork.modes?.currentModeId).toBe("default");
  await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId: fork.sessionId, prompt: [{ type: "text", text: "aside" }] });
  const texts = (i: number) => provider.requests[i]!.messages.map((m) => (m.content[0] as any).text);
  expect(texts(1)).toEqual(["first", "hello", "aside"]);
  await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: [{ type: "text", text: "second" }] });
  expect(texts(2)).toEqual(["first", "hello", "second"]);

  // from another process: the fork is read from disk, an unknown id is refused
  const other = connect([say("again")]);
  await other.agent.request(acp.AGENT_METHODS.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  const second = await other.agent.request(acp.AGENT_METHODS.session_fork, { sessionId: fork.sessionId, cwd, mcpServers: [] });
  await other.agent.request(acp.AGENT_METHODS.session_prompt, { sessionId: second.sessionId, prompt: [{ type: "text", text: "more" }] });
  expect(other.provider.requests[0]!.messages.map((m) => (m.content[0] as any).text)).toEqual(["first", "hello", "aside", "from the fork", "more"]);
  const refused = await other.agent.request(acp.AGENT_METHODS.session_fork, { sessionId: "nope", cwd, mcpServers: [] }).then(() => "", (e: Error) => e.message);
  expect(refused).toContain("No session nope");
});

test("modes, denial, cancel, questions and plan approval", async () => {
  const cwd = tempDir();
  const { agent, updates, provider, asked } = connect(
    [calls(call("bash", { command: "touch never" })), calls(call("ask_user", { question: "Which?", options: [{ label: "A" }, { label: "B" }] })), calls(call("exit_plan", { plan: "# the plan" })), say("planned"), calls(call("bash", { command: "sleep 30" })), say("unreached")],
    (request) => (request.toolCall.title === "Which?" ? "answer-1" : request.toolCall.kind === "switch_mode" ? "accept-edits" : "deny"),
  );
  await agent.request(acp.AGENT_METHODS.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} });
  const { sessionId } = await agent.request(acp.AGENT_METHODS.session_new, { cwd, mcpServers: [] });
  expect((await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: [{ type: "text", text: "go" }] })).stopReason).toBe("end_turn");
  expect(existsSync(join(cwd, "never"))).toBe(false);

  await agent.request(acp.AGENT_METHODS.session_set_mode, { sessionId, modeId: "plan" });
  await agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: [{ type: "text", text: "plan it" }] });
  expect((provider.requests[2]!.messages.at(-1)!.content[0] as any).output).toBe("The user answered: B");
  expect(asked.at(-1)!.toolCall.content).toBeDefined();
  expect(updates.some((u) => u.sessionUpdate === "current_mode_update" && u.currentModeId === "accept-edits")).toBe(true);

  await agent.request(acp.AGENT_METHODS.session_set_mode, { sessionId, modeId: "bypass" });
  const running = agent.request(acp.AGENT_METHODS.session_prompt, { sessionId, prompt: [{ type: "text", text: "sleep" }] });
  await Bun.sleep(150);
  await agent.notify(acp.AGENT_METHODS.session_cancel, { sessionId });
  expect((await running).stopReason).toBe("cancelled");
});
