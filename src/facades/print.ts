// The two non-interactive front ends: -p prints the answer, --json prints
// every event as one JSON object per line.
import { type StartOptions, createAgent, startSettings } from "../app.ts";
import { type AgentOptions, silentHost } from "../core/agent.ts";
import type { AgentEvent } from "../core/events.ts";
import { isTrusted } from "../core/config.ts";
import { projectTools } from "../tools/custom.ts";
import { connectConfigured } from "../mcp/client.ts";
import type { ImageBlock } from "../providers/types.ts";

export type PrintOptions = StartOptions & { prompt: string; images?: ImageBlock[]; json?: boolean; verbose?: boolean };

const EXIT = { done: 0, error: 1, denied: 2, interrupted: 130 } as const;

export async function runPrint(options: PrintOptions, extra: Partial<AgentOptions> = {}, out: (line: string) => void = (line) => void process.stdout.write(line)): Promise<number> {
  const err = (line: string) => void process.stderr.write(line);
  let streamed = false;
  const onEvent = (event: AgentEvent) => {
    if (options.json) return out(`${JSON.stringify(event)}\n`);
    if (event.type === "text") {
      streamed = true;
      out(event.delta);
    } else if (event.type === "stream_reset" && streamed) out("\n");
    else if (event.type === "assistant_message" && streamed) {
      streamed = false;
      out("\n");
    } else if (event.type === "retry") err(`[retry ${event.attempt}/${event.max - 1} in ${Math.round(event.delayMs / 1000)} s: ${event.message}]\n`);
    else if (event.type === "notice") err(`[${event.message}]\n`);
    else if (options.verbose && event.type === "tool_start") err(`[${event.name}] ${event.title}\n`);
    else if (options.verbose && event.type === "tool_end" && event.isError) err(`[${event.name} failed] ${event.output.slice(0, 300)}\n`);
  };
  const settings = extra.settings ?? startSettings(options);
  const hub = await connectConfigured(settings, options.cwd);
  for (const server of hub.status) if (server.state === "failed") err(`[MCP server ${server.name} failed: ${server.error}]\n`);
  if (!isTrusted(settings, options.cwd) && (Object.keys(settings.projectMcpServers ?? {}).length || settings.projectAllow?.length || projectTools(options.cwd).length))
    err("[The MCP servers, custom tools and allow rules of this folder's files are not used: the folder is not trusted yet (start maxxing-code here once to trust it).]\n");
  const agent = createAgent(options, silentHost, { ...extra, settings, extraTools: hub.tools, onEvent });
  if (options.json) out(`${JSON.stringify({ type: "session", id: agent.session.id, cwd: agent.cwd, model: agent.model, mode: agent.mode })}\n`);
  const stop = () => agent.interrupt();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const result = await agent.prompt({ text: options.prompt, images: options.images });
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  await hub.close();
  if (options.json) out(`${JSON.stringify({ type: "result", reason: result.reason, text: result.text, error: result.error, cost: result.cost, usage: result.usage, session: agent.session.id })}\n`);
  else if (result.reason === "error") err(`Error: ${result.error}\n`);
  else if (result.reason === "denied") err("Stopped: an action needed a permission nobody could give.\n");
  return EXIT[result.reason];
}
