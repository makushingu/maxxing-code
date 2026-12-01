// MCP client: connects to the configured servers (stdio or HTTP) with the
// official SDK and exposes their tools as ordinary tools named
// mcp__<server>__<tool>.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type McpServerConfig, type Settings, VERSION, isTrusted } from "../core/config.ts";
import { authProvider, signedIn } from "./auth.ts";
import type { ImageBlock } from "../providers/types.ts";
import type { Tool } from "../tools/types.ts";
import { bound, errorText } from "../tools/util.ts";

export type McpStatus = { name: string; state: "connected" | "failed"; tools: number; error?: string };

const safe = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");

export class McpHub {
  readonly tools: Tool[] = [];
  readonly status: McpStatus[] = [];
  private clients: Client[] = [];

  /** Connects to every server; one that fails is reported and skipped. */
  async connect(servers: Record<string, McpServerConfig>, cwd: string): Promise<void> {
    await Promise.all(
      Object.entries(servers).map(async ([name, config]) => {
        try {
          const client = new Client({ name: "maxxing-code", version: VERSION });
          const transport = config.url
            ? /\/sse\/?$/.test(new URL(config.url).pathname)
              ? new SSEClientTransport(new URL(config.url), { requestInit: { headers: config.headers } })
              : new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers }, authProvider: signedIn(config.url) ? authProvider(config.url) : undefined })
            : new StdioClientTransport({ command: config.command ?? "", args: config.args ?? [], env: { ...(process.env as Record<string, string>), ...config.env }, cwd, stderr: "ignore" });
          await client.connect(transport, { timeout: 30_000 });
          const { tools } = await client.listTools();
          this.clients.push(client);
          for (const tool of tools) this.tools.push(this.wrap(name, client, tool));
          this.status.push({ name, state: "connected", tools: tools.length });
        } catch (error) {
          const needsSignIn = config.url && (error instanceof UnauthorizedError || (error as { code?: number }).code === 401 || /\b401\b|unauthorized|sign-in needed/i.test(errorText(error)));
          this.status.push({ name, state: "failed", tools: 0, error: needsSignIn ? `sign-in needed: maxxing-code mcp login ${name}` : errorText(error) });
        }
      }),
    );
    this.tools.sort((a, b) => a.name.localeCompare(b.name));
  }

  private wrap(server: string, client: Client, tool: { name: string; description?: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }): Tool {
    const name = `mcp__${safe(server)}__${safe(tool.name)}`;
    return {
      name,
      description: (tool.description ?? tool.name).slice(0, 2000),
      inputSchema: tool.inputSchema,
      access: () => ({ kind: "other", rule: name, title: `${server}: ${tool.name}` }),
      async run(input, ctx) {
        const result = (await client.callTool({ name: tool.name, arguments: input }, undefined, { signal: ctx.signal, timeout: 300_000 })) as { content?: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
        const text: string[] = [];
        const images: ImageBlock[] = [];
        for (const part of result.content ?? []) {
          if (part.type === "text" && part.text) text.push(part.text);
          else if (part.type === "image" && part.data) images.push({ type: "image", mediaType: part.mimeType ?? "image/png", data: part.data });
          else text.push(`[${part.type}]`);
        }
        return { output: bound(text.join("\n") || "(no output)", "head", { sessionId: ctx.sessionId, callId: ctx.callId }), isError: !!result.isError, images: images.length ? images : undefined };
      },
    };
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map((c) => c.close().catch(() => {})));
    this.clients = [];
  }
}

/** For runs without a person to ask: the user's servers, and the project's only when the folder is already trusted. */
export async function connectConfigured(settings: Settings, cwd: string): Promise<McpHub> {
  const hub = new McpHub();
  const servers = { ...settings.mcpServers, ...(isTrusted(settings, cwd) ? settings.projectMcpServers : undefined) };
  if (Object.keys(servers).length) await hub.connect(servers, cwd);
  return hub;
}
