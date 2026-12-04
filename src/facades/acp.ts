// The ACP front end: Maxxing Code as an Agent Client Protocol agent on stdio
// (Harness Maxxing, Zed, JetBrains…). Built on the official SDK. What ACP does
// not carry (tokens and cost of each model call) goes in `_meta["maxxing-code"]`.
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";
import { type StartOptions, createAgent, startSettings } from "../app.ts";
import { configuredProviders, listModels, modelInfo } from "../catalog/index.ts";
import type { Agent, AgentOptions, UserInput } from "../core/agent.ts";
import { MODES, type McpServerConfig, type PermissionMode, VERSION } from "../core/config.ts";
import { usableWindow } from "../core/compaction.ts";
import type { AgentEvent } from "../core/events.ts";
import { Session, findSession, listSessions } from "../core/session.ts";
import { expandCommand, loadCommands } from "../core/workspace.ts";
import { McpHub } from "../mcp/client.ts";
import type { Effort, ImageBlock } from "../providers/types.ts";
import type { Display, Host } from "../tools/types.ts";

const META = "maxxing-code";
const EFFORTS: Effort[] = ["none", "low", "medium", "high", "max"];
const MODE_INFO: Record<PermissionMode, [name: string, description: string]> = {
  default: ["Default", "Ask before changing files or running commands"],
  "accept-edits": ["Accept edits", "Apply file edits without asking; commands still ask"],
  plan: ["Plan", "Read only: investigate and propose a plan"],
  bypass: ["Bypass", "Run everything without asking (deny rules still apply)"],
};
const KINDS: Record<string, acp.ToolKind> = { read: "read", write: "edit", edit: "edit", bash: "execute", grep: "search", glob: "search", web_fetch: "fetch", web_search: "fetch", todo: "think", task: "think", exit_plan: "switch_mode" };

export type Live = { agent: Agent; hub: McpHub; cwd: string };
type Meta = { model?: string; effort?: Effort; mode?: PermissionMode } | undefined;

const text = (value: string): acp.ContentBlock => ({ type: "text", text: value });

function displayContent(display: Display | undefined, output: string): acp.ToolCallContent[] {
  if (display?.type === "diff") return [{ type: "content", content: text(`\`\`\`diff\n${display.diff}\n\`\`\``) }];
  return output ? [{ type: "content", content: text(output.length > 20_000 ? `${output.slice(0, 20_000)}\n…` : output) }] : [];
}

/** ACP prompt blocks to our input: text, images, and files given as links or embedded. */
function toInput(blocks: acp.ContentBlock[]): UserInput {
  const parts: string[] = [];
  const images: ImageBlock[] = [];
  for (const block of blocks) {
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "image") images.push({ type: "image", mediaType: block.mimeType, data: block.data });
    else if (block.type === "resource_link") parts.push(`@${block.uri.replace(/^file:\/\//, "")}`);
    else if (block.type === "resource" && "text" in block.resource) parts.push(`<file path="${block.resource.uri.replace(/^file:\/\//, "")}">\n${block.resource.text}\n</file>`);
  }
  return { text: parts.join("\n"), images: images.length ? images : undefined };
}

/** `sessions`: the live sessions, given by the caller so that it can close them when the client leaves. */
export function createAcpApp(extra: Partial<AgentOptions> = {}, sessions = new Map<string, Live>()): acp.AgentApp {
  const get = (id: string): Live => {
    const live = sessions.get(id);
    if (!live) throw acp.RequestError.invalidParams(undefined, `Unknown session ${id}`);
    return live;
  };

  const modes = (agent: Agent): acp.SessionModeState => ({ currentModeId: agent.mode, availableModes: MODES.map((id) => ({ id, name: MODE_INFO[id][0], description: MODE_INFO[id][1] })) });
  const configOptions = (agent: Agent, cwd: string): acp.SessionConfigOption[] => {
    const settings = startSettings({ cwd });
    const models = new Set([agent.model, ...configuredProviders(settings).flatMap((p) => listModels(p.id).map((m) => `${p.id}/${m}`)).slice(0, 500)]);
    return [
      { type: "select", id: "model", name: "Model", category: "model", currentValue: agent.model, options: [...models].map((value) => ({ value, name: value })) },
      { type: "select", id: "effort", name: "Reasoning effort", category: "thought_level", currentValue: agent.effort ?? "medium", options: EFFORTS.map((value) => ({ value, name: value })) },
    ];
  };

  async function open(client: acp.AgentContext, params: { cwd: string; mcpServers?: acp.McpServer[]; _meta?: Record<string, unknown> | null }, session: Session | undefined): Promise<Live> {
    const cwd = params.cwd;
    const meta = params._meta?.[META] as Meta;
    const options: StartOptions = { cwd, model: meta?.model, effort: meta?.effort, mode: meta?.mode };
    let sessionId = "";
    const notify = (update: acp.SessionUpdate) => client.notify(acp.CLIENT_METHODS.session_update, { sessionId, update }).catch(() => {});
    const ask = async (toolCall: acp.ToolCallUpdate, choices: acp.PermissionOption[]): Promise<string | undefined> => {
      const response = await client.request(acp.CLIENT_METHODS.session_request_permission, { sessionId, toolCall, options: choices });
      return response.outcome.outcome === "selected" ? response.outcome.optionId : undefined;
    };
    const host: Host = {
      async requestPermission(request) {
        const choices: acp.PermissionOption[] = [{ optionId: "allow", name: "Allow", kind: "allow_once" }];
        if (request.suggestion) choices.push({ optionId: "always", name: request.suggestion === "Edit" ? "Allow all edits this session" : `Always allow ${request.suggestion}`, kind: "allow_always" });
        choices.push({ optionId: "deny", name: "Deny", kind: "reject_once" });
        const picked = await ask({ toolCallId: request.callId, title: request.access.title, kind: KINDS[request.toolName] ?? "other", status: "pending", rawInput: request.input }, choices);
        return { behavior: picked === "allow" ? "allow" : picked === "always" ? "always" : "deny" };
      },
      // ACP has no question of its own: a question is a permission request whose options are the answers
      async askUser(question) {
        if (!question.options.length) return undefined;
        const picked = await ask(
          { toolCallId: `question-${crypto.randomUUID().slice(0, 8)}`, title: question.question, kind: "other", status: "pending", content: [{ type: "content", content: text(question.options.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ""}`).join("\n")) }] },
          question.options.map((o, i) => ({ optionId: `answer-${i}`, name: o.label, kind: "allow_once" as const })),
        );
        return picked ? question.options[Number(picked.slice(7))]?.label : undefined;
      },
      async approvePlan(plan) {
        const picked = await ask({ toolCallId: `plan-${crypto.randomUUID().slice(0, 8)}`, title: "Ready to code?", kind: "switch_mode", status: "pending", content: [{ type: "content", content: text(plan) }] }, [
          { optionId: "accept-edits", name: "Yes, and accept edits", kind: "allow_always" },
          { optionId: "default", name: "Yes, ask before each edit", kind: "allow_once" },
          { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
        ]);
        return picked && picked !== "plan" ? { approved: true, mode: picked as PermissionMode } : { approved: false };
      },
    };
    const onEvent = (event: AgentEvent) => {
      switch (event.type) {
        case "text":
          return void notify({ sessionUpdate: "agent_message_chunk", content: text(event.delta) });
        case "thinking":
          return void notify({ sessionUpdate: "agent_thought_chunk", content: text(event.delta) });
        case "tool_start": {
          const path = typeof event.input.file_path === "string" ? event.input.file_path : undefined;
          return void notify({ sessionUpdate: "tool_call", toolCallId: event.id, title: event.title, kind: KINDS[event.name] ?? "other", status: "in_progress", rawInput: event.input, locations: path ? [{ path }] : undefined, _meta: { [META]: { toolName: event.name } } });
        }
        case "tool_update":
          return void notify({ sessionUpdate: "tool_call_update", toolCallId: event.id, content: [{ type: "content", content: text(event.output) }] });
        case "tool_end":
          return void notify({ sessionUpdate: "tool_call_update", toolCallId: event.id, status: event.isError ? "failed" : "completed", content: displayContent(event.display, event.output), rawOutput: { output: event.output, isError: event.isError } });
        case "subagent":
          if (event.event.type === "tool_start") notify({ sessionUpdate: "tool_call_update", toolCallId: event.callId, content: [{ type: "content", content: text(`→ ${event.event.title}`) }] });
          return;
        case "todos":
          return void notify({ sessionUpdate: "plan", entries: event.todos.map((t) => ({ content: t.content, priority: "medium", status: t.status })) });
        case "mode":
          return void notify({ sessionUpdate: "current_mode_update", currentModeId: event.mode });
        case "assistant_message": {
          const info = modelInfo(event.model);
          return void notify({
            sessionUpdate: "usage_update",
            used: event.contextTokens,
            size: usableWindow(info.context, info.maxOutput),
            cost: { amount: agent.session.totals().cost, currency: "USD" },
            _meta: { [META]: { model: event.model, usage: event.usage, cost: event.cost } },
          });
        }
      }
    };
    const settings = extra.settings ?? startSettings(options);
    const servers: Record<string, McpServerConfig> = { ...settings.mcpServers };
    // servers handed over by the client are the client's choice: no trust question
    for (const server of params.mcpServers ?? []) {
      if ("command" in server) servers[server.name] = { command: server.command, args: server.args, env: Object.fromEntries(server.env.map((e) => [e.name, e.value])) };
      else if ("url" in server) servers[server.name] = { url: server.url, headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])) };
    }
    const hub = new McpHub();
    if (Object.keys(servers).length) await hub.connect(servers, cwd);
    const agent = createAgent(options, host, { ...extra, settings, session: session ?? extra.session, extraTools: hub.tools, onEvent });
    sessionId = agent.session.id;
    const live = { agent, hub, cwd };
    sessions.set(sessionId, live);
    const commands = [{ name: "compact", description: "Summarize the conversation to free context" }, { name: "undo", description: "Undo the file changes of the last turn" }, ...loadCommands(cwd).map((c) => ({ name: c.name, description: c.description || c.name }))];
    setTimeout(() => notify({ sessionUpdate: "available_commands_update", availableCommands: commands }), 0);
    return live;
  }

  /** Sends the stored conversation to the client, as if it were happening again. */
  async function replay(client: acp.AgentContext, live: Live): Promise<void> {
    const sessionId = live.agent.session.id;
    const send = (update: acp.SessionUpdate) => client.notify(acp.CLIENT_METHODS.session_update, { sessionId, update });
    for (const message of live.agent.session.context().messages)
      for (const block of message.content) {
        if (block.type === "text") await send({ sessionUpdate: message.role === "user" ? "user_message_chunk" : "agent_message_chunk", content: text(block.text) });
        else if (block.type === "thinking") await send({ sessionUpdate: "agent_thought_chunk", content: text(block.text) });
        else if (block.type === "tool_call") await send({ sessionUpdate: "tool_call", toolCallId: block.id, title: block.name, kind: KINDS[block.name] ?? "other", status: "in_progress", rawInput: block.input });
        else if (block.type === "tool_result") await send({ sessionUpdate: "tool_call_update", toolCallId: block.id, status: block.isError ? "failed" : "completed", content: displayContent(undefined, block.output) });
      }
  }

  return acp
    .agent({ name: "maxxing-code" })
    .onRequest(acp.AGENT_METHODS.initialize, ({ params }) => ({
      protocolVersion: Math.min(params.protocolVersion, acp.PROTOCOL_VERSION),
      agentInfo: { name: "maxxing-code", title: "Maxxing Code", version: VERSION },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true }, mcpCapabilities: { http: true }, sessionCapabilities: { list: {}, fork: {} } },
      authMethods: [],
    }))
    .onRequest(acp.AGENT_METHODS.session_new, async ({ params, client }) => {
      const live = await open(client, params, undefined);
      return { sessionId: live.agent.session.id, modes: modes(live.agent), configOptions: configOptions(live.agent, live.cwd) };
    })
    .onRequest(acp.AGENT_METHODS.session_load, async ({ params, client }) => {
      const found = findSession(params.sessionId, params.cwd);
      if (!found) throw acp.RequestError.invalidParams(undefined, `No session ${params.sessionId}`);
      const live = sessions.get(found.id) ?? (await open(client, params, Session.open(found.path)));
      await replay(client, live);
      return { modes: modes(live.agent), configOptions: configOptions(live.agent, live.cwd) };
    })
    .onRequest(acp.AGENT_METHODS.session_fork, async ({ params, client }) => {
      const found = sessions.has(params.sessionId) ? undefined : findSession(params.sessionId);
      const source = sessions.get(params.sessionId)?.agent.session ?? (found && found.id === params.sessionId ? Session.open(found.path) : undefined);
      if (!source) throw acp.RequestError.invalidParams(undefined, `No session ${params.sessionId}`);
      const live = await open(client, params, source.fork(params.cwd));
      return { sessionId: live.agent.session.id, modes: modes(live.agent), configOptions: configOptions(live.agent, live.cwd) };
    })
    .onRequest(acp.AGENT_METHODS.session_list, ({ params }) => ({
      sessions: listSessions(params.cwd ?? undefined).slice(0, 100).map((s) => ({ sessionId: s.id, cwd: s.cwd, title: s.title, updatedAt: new Date(s.updatedAt).toISOString() })),
    }))
    .onRequest(acp.AGENT_METHODS.session_set_mode, ({ params }) => {
      if (!MODES.includes(params.modeId as PermissionMode)) throw acp.RequestError.invalidParams(undefined, `Unknown mode ${params.modeId}`);
      get(params.sessionId).agent.setMode(params.modeId as PermissionMode);
    })
    .onRequest(acp.AGENT_METHODS.session_set_config_option, ({ params }) => {
      const live = get(params.sessionId);
      const value = String(params.value);
      if (params.configId === "model") {
        live.agent.model = value;
        live.agent.session.append({ type: "meta", key: "model", value });
      } else if (params.configId === "effort" && EFFORTS.includes(value as Effort)) live.agent.effort = value as Effort;
      else throw acp.RequestError.invalidParams(undefined, `Unknown option ${params.configId}`);
      return { configOptions: configOptions(live.agent, live.cwd) };
    })
    .onRequest(acp.AGENT_METHODS.session_prompt, async ({ params, client }) => {
      const { agent, cwd } = get(params.sessionId);
      const input = toInput(params.prompt);
      const slash = /^\/([\w:-]+)\s*([\s\S]*)$/.exec(input.text.trim());
      if (slash?.[1] === "compact" || slash?.[1] === "undo") {
        const message = agent.busy ? `Wait for the current turn to finish (or cancel it) before /${slash[1]}.` : slash[1] === "compact" ? ((await agent.compact(undefined, slash[2] || undefined, true)) ? "Conversation compacted." : "Nothing to compact yet.") : (agent.undo()?.map((f) => `Restored ${f}`).join("\n") ?? "Nothing to undo.");
        await client.notify(acp.CLIENT_METHODS.session_update, { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: text(message) } });
        return { stopReason: "end_turn" };
      }
      const command = slash && loadCommands(cwd).find((c) => c.name === slash[1]);
      if (command) input.text = expandCommand(command, slash![2] ?? "");
      if (agent.busy) {
        // a prompt during a turn is read before the next model call
        agent.steer(input);
        return { stopReason: "end_turn" };
      }
      const result = await agent.prompt(input);
      if (result.reason === "error") throw acp.RequestError.internalError(undefined, result.error);
      return { stopReason: result.reason === "interrupted" ? "cancelled" : "end_turn", _meta: { [META]: { usage: result.usage, cost: result.cost, reason: result.reason } } };
    })
    .onNotification(acp.AGENT_METHODS.session_cancel, ({ params }) => sessions.get(params.sessionId)?.agent.interrupt());
}

export async function runAcp(): Promise<number> {
  // stdout carries the protocol: nothing else may be written to it
  console.log = console.error;
  const stream = acp.ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>);
  const sessions = new Map<string, Live>();
  const connection = createAcpApp({}, sessions).connect(stream);
  await connection.closed;
  // the client is gone: stop what runs and the MCP servers started for it
  for (const live of sessions.values()) live.agent.interrupt();
  await Promise.all([...sessions.values()].map((live) => live.hub.close()));
  return 0;
}
