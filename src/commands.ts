// Sub-commands that do not start a conversation.
import { writeFileSync } from "node:fs";
import { catalog, configuredProviders, listModels, listProviders, modelInfo, providerKey, refreshCatalog } from "./catalog/index.ts";
import { defaultModel, modelProblem } from "./app.ts";
import { VERSION, getKey, home, loadKeys, loadSettings, saveKey, updateUserSettings } from "./core/config.ts";
import { signIn, signOut } from "./mcp/auth.ts";
import { exportMarkdown } from "./core/export.ts";
import { Session, findSession, listSessions } from "./core/session.ts";
import { INSTRUCTION_FILES, loadInstructions, loadSkills } from "./core/workspace.ts";
import { ripgrep } from "./tools/search.ts";
import { update as runUpdate } from "./update.ts";

type Context = { cwd: string; refresh: boolean; print: (text: string) => void };
const mask = (value: string) => (value.length > 10 ? `${value.slice(0, 4)}…${value.slice(-4)}` : "…");

async function keys(args: string[], context: Context): Promise<number> {
  const { print } = context;
  const [action = "list", name] = args;
  if (action === "list") {
    const stored = loadKeys();
    const settings = loadSettings(process.cwd());
    const rows = configuredProviders(settings).map((p) => `  ${p.name.padEnd(24)} ${p.env.find((e) => getKey(e)) ?? ""} (${p.env.some((e) => process.env[e]) ? "environment" : "key file"})`);
    print(rows.length ? `Providers with a key:\n${rows.join("\n")}` : "No API key yet. Add one: maxxing-code keys set OPENROUTER_API_KEY");
    if (Object.keys(stored).length) print(`\nKey file (${home()}/keys.json):\n${Object.entries(stored).map(([k, v]) => `  ${k} = ${mask(v)}`).join("\n")}`);
    return 0;
  }
  if (!name || !/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("Give the name of the variable, for example ANTHROPIC_API_KEY.");
  if (action === "delete") return saveKey(name, undefined), print(`Deleted ${name}.`), 0;
  if (action !== "set") throw new Error("Usage: maxxing-code keys [list | set NAME | delete NAME]");
  // the value comes from stdin or a hidden prompt, never from the command line (shell history)
  let value: string;
  if (process.stdin.isTTY) {
    process.stdout.write(`Value of ${name} (hidden): `);
    process.stdin.setRawMode(true);
    value = await new Promise<string>((done) => {
      let typed = "";
      process.stdin.on("data", (chunk) => {
        for (const ch of chunk.toString()) {
          if (ch === "\r" || ch === "\n") return done(typed);
          if (ch === "\u0003") process.exit(130);
          if (ch === "\u007f") typed = typed.slice(0, -1);
          else typed += ch;
        }
      });
    });
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write("\n");
  } else value = (await Bun.stdin.text()).trim();
  if (!value.trim()) throw new Error("Empty value: nothing saved.");
  saveKey(name, value.trim());
  print(`Saved ${name} in ${home()}/keys.json (readable by you only).`);
  return 0;
}

async function models(args: string[], context: Context): Promise<number> {
  const { print } = context;
  if (context.refresh) print(`Catalog refreshed from models.dev: ${await refreshCatalog()}`);
  const settings = loadSettings(context.cwd);
  const [provider] = args;
  if (!provider) {
    const ready = configuredProviders(settings);
    print(`Catalog: ${Object.keys(catalog().providers).length} providers (models.dev, ${catalog().updated}). Default model: ${defaultModel(settings) ?? "none"}\n`);
    print(ready.length ? `With a key:\n${ready.map((p) => `  ${p.id.padEnd(22)} ${listModels(p.id).length} models`).join("\n")}` : "No provider has a key yet.");
    print(`\nAll providers: ${listProviders(settings).map((p) => p.id).join(", ")}\n\nList the models of one: maxxing-code models <provider>`);
    return 0;
  }
  const ids = listModels(provider);
  if (!ids.length) throw new Error(`No models known for "${provider}".`);
  print("model".padEnd(58) + "context   $ in / out per M tokens");
  for (const id of ids) {
    const info = modelInfo(`${provider}/${id}`);
    print(`${`${provider}/${id}`.padEnd(58)}${`${Math.round(info.context / 1000)}k`.padEnd(10)}${info.price.input} / ${info.price.output}${info.reasoning ? "  reasoning" : ""}${info.images ? "  images" : ""}`);
  }
  return 0;
}

async function sessions(_args: string[], context: Context): Promise<number> {
  const { print } = context;
  const list = listSessions(context.cwd);
  if (!list.length) return print("No session in this folder yet."), 0;
  for (const s of list.slice(0, 50)) print(`${s.id}  ${new Date(s.updatedAt).toISOString().slice(0, 16).replace("T", " ")}  ${String(s.messages).padStart(4)} msg  ${s.title}`);
  print("\nResume one: maxxing-code -r <id>");
  return 0;
}

async function exportCommand(args: string[], context: Context): Promise<number> {
  const { print } = context;
  const [id, file] = args;
  const found = id ? findSession(id, context.cwd) : listSessions(context.cwd)[0];
  if (!found) throw new Error("No such session.");
  const session = Session.open(found.path);
  const document = exportMarkdown(session);
  if (file) writeFileSync(file, document), print(`Written to ${file}`);
  else print(document);
  return 0;
}

async function doctor(_args: string[], context: Context): Promise<number> {
  const { print } = context;
  const settings = loadSettings(context.cwd);
  const model = defaultModel(settings);
  const problem = modelProblem(settings, model);
  const instructions = loadInstructions(context.cwd);
  const lines: [ok: boolean | null, text: string][] = [
    [true, `maxxing-code ${VERSION} (Bun ${Bun.version}, ${process.platform} ${process.arch})`],
    [true, `User folder: ${home()}`],
    [configuredProviders(settings).length > 0, `Providers with a key: ${configuredProviders(settings).map((p) => p.id).join(", ") || "none (maxxing-code keys set NAME)"}`],
    [!problem, problem ?? `Default model: ${model}`],
    [ripgrep() ? true : null, ripgrep() ? `ripgrep: ${ripgrep()}` : "ripgrep not found: search works with the slower built-in fallback"],
    [Bun.which("git") ? true : null, Bun.which("git") ? "git found" : "git not found"],
    [settings.sandbox ? !!Bun.which("bwrap") : null, settings.sandbox ? `Sandbox on: bubblewrap ${Bun.which("bwrap") ? "found" : "MISSING"}` : "Sandbox off (set \"sandbox\": true to run commands in bubblewrap)"],
    [null, `Instruction files: ${instructions.map((f) => f.path).join(", ") || `none (${INSTRUCTION_FILES.join(", ")})`}`],
    [null, `Skills: ${loadSkills(context.cwd).length}, MCP servers: ${Object.keys(settings.mcpServers ?? {}).length}`],
  ];
  for (const [ok, text] of lines) print(`${ok === true ? "ok  " : ok === false ? "FAIL" : "    "} ${text}`);
  return lines.some(([ok]) => ok === false) ? 1 : 0;
}

/** MCP servers of the user's settings: list, add, remove, sign in. */
async function mcp(args: string[], context: Context): Promise<number> {
  const { print } = context;
  const [action = "list", name, ...rest] = args;
  const servers = loadSettings(context.cwd).mcpServers ?? {};
  const usage = "Usage: maxxing-code mcp [list | add NAME URL | add NAME -- COMMAND ARGS… | remove NAME | login NAME | logout NAME]";
  if (action === "list") {
    const { McpHub } = await import("./mcp/client.ts");
    const hub = new McpHub();
    await hub.connect(servers, context.cwd);
    print(hub.status.length ? hub.status.map((s) => `${s.state === "connected" ? "ok  " : "FAIL"} ${s.name}: ${s.state === "connected" ? `${s.tools} tools` : s.error}  (${servers[s.name]!.url ?? [servers[s.name]!.command, ...(servers[s.name]!.args ?? [])].join(" ")})`).join("\n") : `No MCP server yet.\n${usage}`);
    await hub.close();
    return 0;
  }
  if (!name) throw new Error(usage);
  if (action === "add") {
    if (!rest.length) throw new Error(usage);
    const config = /^https?:\/\//.test(rest[0]!) ? { url: rest[0]! } : { command: rest[0]!, args: rest.slice(1) };
    updateUserSettings((s) => (s.mcpServers = { ...s.mcpServers, [name]: config }));
    print(`Added ${name}. Check it with: maxxing-code mcp list`);
    return 0;
  }
  const server = servers[name];
  if (!server) throw new Error(`No MCP server named "${name}". maxxing-code mcp list shows them.`);
  if (action === "remove") {
    updateUserSettings((s) => void delete s.mcpServers?.[name]);
    if (server.url) signOut(server.url);
    print(`Removed ${name}.`);
    return 0;
  }
  if ((action === "login" || action === "logout") && !server.url) throw new Error(`${name} is a local command: there is nothing to sign in to.`);
  if (action === "logout") return signOut(server.url!), print(`Signed out of ${name}.`), 0;
  if (action !== "login") throw new Error(usage);
  print(`Signed in to ${name}: ${await signIn(server.url!, print)} tools.`);
  return 0;
}

const update = (args: string[], context: Context) => runUpdate(args, context.print);

export const COMMANDS: Record<string, (args: string[], context: Context) => Promise<number>> = { keys, models, sessions, export: exportCommand, doctor, update, mcp };
