import { expect, test } from "bun:test";
import { join } from "node:path";
import { McpHub } from "../src/mcp/client.ts";
import { call, calls, makeAgent, say } from "./helpers.ts";

test("MCP tools are listed, called, and subject to permissions", async () => {
  const hub = new McpHub();
  await hub.connect({ calc: { command: process.execPath, args: [join(import.meta.dir, "fixtures-mcp.ts")] }, broken: { command: "/nonexistent" } }, process.cwd());
  expect(hub.status.find((s) => s.name === "calc")).toMatchObject({ state: "connected", tools: 1 });
  expect(hub.status.find((s) => s.name === "broken")!.state).toBe("failed");
  const { agent, provider } = makeAgent([calls(call("mcp__calc__add", { a: 2, b: 3 })), say("5")], { extraTools: hub.tools });
  await agent.prompt({ text: "add" });
  expect((provider.requests[1]!.messages.at(-1)!.content[0] as any).output).toBe("5");
  const asking = makeAgent([calls(call("mcp__calc__add", { a: 2, b: 3 })), say("x")], { extraTools: hub.tools, mode: "default" });
  await asking.agent.prompt({ text: "add" });
  expect((asking.provider.requests[1]!.messages.at(-1)!.content[0] as any).isError).toBe(true);
  await hub.close();
});
