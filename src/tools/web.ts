import { NodeHtmlMarkdown } from "node-html-markdown";
import { REPO, getKey } from "../core/config.ts";
import { type Tool, schema } from "./types.ts";
import { bound, errorText } from "./util.ts";

const USER_AGENT = `maxxing-code (+https://github.com/${REPO})`;

export const webFetch: Tool<{ url: string }> = {
  name: "web_fetch",
  description: "Fetch a web page and return it as Markdown (or the raw text for JSON and plain text). For documentation, API references and pages the user points to.",
  inputSchema: schema({ url: { type: "string", description: "http(s) URL" } }, ["url"]),
  parallel: true,
  access: (input) => ({ kind: "network", rule: "WebFetch", target: String(input.url ?? ""), title: `Fetch ${input.url}` }),
  async run(input, ctx) {
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      return { output: `Invalid URL: ${input.url}`, isError: true };
    }
    if (!/^https?:$/.test(url.protocol)) return { output: "Only http and https URLs are supported.", isError: true };
    try {
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]);
      // redirections are followed by hand: one to another site comes back to the model, whose next fetch is checked
      // against the permission rules like any other (an allowed domain must not open the door to every other one)
      let response: Response | undefined;
      for (let hops = 0; ; hops++) {
        response = await fetch(url, { signal, headers: { "user-agent": USER_AGENT, accept: "text/markdown, text/html;q=0.9, */*;q=0.5" }, redirect: "manual" });
        const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
        if (!location) break;
        const next = new URL(location, url);
        if (next.hostname !== url.hostname || !/^https?:$/.test(next.protocol))
          return { output: `${url} redirects to ${next}, on another site. Fetch that address with web_fetch to follow it.` };
        if (hops >= 5) return { output: `Too many redirections from ${input.url}.`, isError: true };
        url = next;
      }
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok) return { output: `HTTP ${response.status} ${response.statusText} for ${url}`, isError: true };
      if (!/text|json|xml|javascript|markdown/.test(type)) return { output: `Unsupported content type: ${type || "unknown"}`, isError: true };
      const body = (await response.text()).slice(0, 5_000_000);
      const text = type.includes("html") ? NodeHtmlMarkdown.translate(body.replace(/<(script|style|noscript|svg|nav|footer)\b[\s\S]*?<\/\1>/gi, "")) : body;
      return { output: bound(text.trim() || "(empty page)", "head", { sessionId: ctx.sessionId, callId: ctx.callId }) };
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      return { output: `Could not fetch ${url}: ${errorText(error)}`, isError: true };
    }
  },
};

type Hit = { title: string; url: string; snippet: string };

const ENGINES: Record<string, (query: string, key: string, signal: AbortSignal) => Promise<Hit[]>> = {
  BRAVE_API_KEY: async (query, key, signal) => {
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?count=8&q=${encodeURIComponent(query)}`, { signal, headers: { "x-subscription-token": key, accept: "application/json" } });
    if (!response.ok) throw new Error(`Brave Search: HTTP ${response.status}`);
    const data = (await response.json()) as { web?: { results?: { title: string; url: string; description: string }[] } };
    return (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.description }));
  },
  TAVILY_API_KEY: async (query, key, signal) => {
    const response = await fetch("https://api.tavily.com/search", { method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ query, max_results: 8 }) });
    if (!response.ok) throw new Error(`Tavily: HTTP ${response.status}`);
    const data = (await response.json()) as { results?: { title: string; url: string; content: string }[] };
    return (data.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content }));
  },
};

/** The name of the configured search key, if any: web_search only exists when there is one. */
export const searchKeyName = (): string | undefined => Object.keys(ENGINES).find((name) => getKey(name));

export const webSearch: Tool<{ query: string }> = {
  name: "web_search",
  description: "Search the web. Returns titles, URLs and snippets; fetch a result with web_fetch to read it.",
  inputSchema: schema({ query: { type: "string" } }, ["query"]),
  parallel: true,
  access: (input) => ({ kind: "network", rule: "WebSearch", target: String(input.query ?? ""), title: `Search the web: ${input.query}` }),
  async run(input, ctx) {
    const name = searchKeyName();
    if (!name) return { output: "No search key is configured (BRAVE_API_KEY or TAVILY_API_KEY).", isError: true };
    try {
      const hits = await ENGINES[name]!(input.query, getKey(name)!, AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]));
      if (!hits.length) return { output: "No results." };
      return { output: hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet?.replace(/<[^>]+>/g, "").slice(0, 300) ?? ""}`).join("\n\n") };
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      return { output: errorText(error), isError: true };
    }
  },
};
