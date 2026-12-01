// Sign-in for MCP servers that ask for one (OAuth): the official SDK does the protocol,
// this keeps what it must remember in a file only the user can read, and
// catches the browser's return on a local port.
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { join } from "node:path";
import { VERSION, home, readJson, writeJson } from "../core/config.ts";

const PORT = 38476;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
type Saved = { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string };
const path = () => join(home(), "mcp-auth.json");
const load = () => readJson<Record<string, Saved>>(path()) ?? {};
const patch = (url: string, change: (saved: Saved) => void) => {
  const all = load();
  change((all[url] ??= {}));
  writeJson(path(), all, 0o600);
};

export const signedIn = (url: string): boolean => !!load()[url]?.tokens;
export const signOut = (url: string): void => {
  const all = load();
  delete all[url];
  writeJson(path(), all, 0o600);
};

/** What the SDK needs to remember for one server. `open` is called with the sign-in page; without it, a missing sign-in is an error. */
export function authProvider(url: string, open?: (page: URL) => void): OAuthClientProvider {
  return {
    redirectUrl: REDIRECT,
    clientMetadata: { client_name: "Maxxing Code", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" } satisfies OAuthClientMetadata,
    clientInformation: () => load()[url]?.client,
    saveClientInformation: (client) => patch(url, (s) => (s.client = client)),
    tokens: () => load()[url]?.tokens,
    saveTokens: (tokens) => patch(url, (s) => (s.tokens = tokens)),
    saveCodeVerifier: (verifier) => patch(url, (s) => (s.verifier = verifier)),
    codeVerifier: () => load()[url]?.verifier ?? "",
    redirectToAuthorization: (page) => {
      if (!open) throw new Error("sign-in needed");
      open(page);
    },
  };
}

/** Opens the sign-in page, waits for the browser to come back, and checks that the server now answers. Returns its number of tools. */
export async function signIn(url: string, print: (text: string) => void, openBrowser = true): Promise<number> {
  let arrived: (code: string) => void = () => {};
  const code = new Promise<string>((resolve) => (arrived = resolve));
  const server = Bun.serve({
    port: PORT,
    hostname: "127.0.0.1",
    fetch(request) {
      const query = new URL(request.url);
      const value = query.searchParams.get("code");
      if (query.pathname !== "/callback" || !value) return new Response(query.searchParams.get("error_description") ?? "Nothing to do here.", { status: 400 });
      arrived(value);
      return new Response("Signed in. You can close this tab and go back to the terminal.");
    },
  });
  try {
    const provider = authProvider(url, (page) => {
      print(`Open this page to sign in:\n${page}`);
      const opener = process.platform === "darwin" ? "open" : "xdg-open";
      if (openBrowser && Bun.which(opener)) Bun.spawn([opener, page.toString()], { stderr: "ignore", stdout: "ignore" });
    });
    const transport = new StreamableHTTPClientTransport(new URL(url), { authProvider: provider });
    try {
      await new Client({ name: "maxxing-code", version: VERSION }).connect(transport);
      await transport.close();
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
      const timer = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("No answer from the browser after 5 minutes.")), 300_000));
      await transport.finishAuth(await Promise.race([code, timer]));
    }
    const client = new Client({ name: "maxxing-code", version: VERSION });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider: authProvider(url) }));
    const { tools } = await client.listTools();
    await client.close();
    return tools.length;
  } finally {
    server.stop(true);
  }
}
