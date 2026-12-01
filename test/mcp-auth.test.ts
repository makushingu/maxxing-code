import { expect, test } from "bun:test";
import { McpHub } from "../src/mcp/client.ts";
import { signIn, signOut, signedIn } from "../src/mcp/auth.ts";

/** A tiny MCP server behind OAuth: registration, authorization page that sends the browser back, token, then the protocol. */
function server() {
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const s = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = url.origin;
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
      if (url.pathname.startsWith("/.well-known/oauth-authorization-server"))
        return json({ issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
      if (url.pathname === "/register") return json({ ...((await request.json()) as object), client_id: "client-1" }, 201);
      if (url.pathname === "/authorize") return Response.redirect(`${url.searchParams.get("redirect_uri")}?code=the-code&state=${url.searchParams.get("state") ?? ""}`, 302);
      if (url.pathname === "/token") return (await request.text()).includes("the-code") ? json({ access_token: "the-token", token_type: "Bearer", expires_in: 3600 }) : json({ error: "invalid_grant" }, 400);
      if (url.pathname !== "/mcp") return json({}, 404);
      if (request.headers.get("authorization") !== "Bearer the-token") return json({ error: "unauthorized" }, 401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = (await request.json()) as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result = message.method === "initialize" ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "guarded", version: "1" } } : { tools: [{ name: "ping", inputSchema: { type: "object" } }] };
      return json({ jsonrpc: "2.0", id: message.id, result });
    },
  });
  return { url: `http://127.0.0.1:${s.port}/mcp`, stop: () => s.stop(true) };
}

test("an MCP server behind a sign-in: refused, signed in through the browser, then connected", async () => {
  const guarded = server();
  try {
    const before = new McpHub();
    await before.connect({ guarded: { url: guarded.url } }, process.cwd());
    expect(before.status[0]).toMatchObject({ state: "failed", error: "sign-in needed: maxxing-code mcp login guarded" });

    // the "browser": follows the sign-in page, which sends it back to the local port
    const tools = await signIn(guarded.url, (text) => void fetch(text.split("\n")[1]!), false);
    expect(tools).toBe(1);
    expect(signedIn(guarded.url)).toBe(true);

    const after = new McpHub();
    await after.connect({ guarded: { url: guarded.url } }, process.cwd());
    expect(after.status[0]).toMatchObject({ state: "connected", tools: 1 });
    await after.close();

    signOut(guarded.url);
    expect(signedIn(guarded.url)).toBe(false);
  } finally {
    guarded.stop();
  }
});
