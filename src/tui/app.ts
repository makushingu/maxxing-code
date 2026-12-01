// The interactive terminal: a client of the core like the others. It turns
// agent events into a transcript, and the editor's lines into prompts.
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { CombinedAutocompleteProvider, type Component, Container, Editor, Loader, type Markdown, ProcessTerminal, Text, type TUI, TuiMainScreen, matchesKey } from "@earendil-works/pi-tui";
import { type StartOptions, createAgent, defaultModel, modelProblem, startSettings } from "../app.ts";
import { configuredProviders, listModels, listProviders, modelInfo, probeEndpoint, providerKey } from "../catalog/index.ts";
import type { Agent, UserInput } from "../core/agent.ts";
import { estimateTokens, usableWindow } from "../core/compaction.ts";
import { MODES, type PermissionMode, type Settings, VERSION, addProjectRule, home, isTrusted, readJson, saveKey, updateUserSettings, writeJson } from "../core/config.ts";
import type { AgentEvent } from "../core/events.ts";
import { exportHtml, exportMarkdown } from "../core/export.ts";
import { systemPrompt } from "../core/prompt.ts";
import { Session, listSessions } from "../core/session.ts";
import { INSTRUCTION_FILES, expandCommand, loadCommands } from "../core/workspace.ts";
import { McpHub } from "../mcp/client.ts";
import type { Effort, ImageBlock, Protocol } from "../providers/types.ts";
import type { Host, PermissionAnswer, PermissionRequest, Question } from "../tools/types.ts";
import { errorText } from "../tools/util.ts";
import { Banner, type Choice, ChoiceDialog, FilterDialog, Footer, TextDialog, ToolBlock, UserBlock, assistantBlock, note } from "./components.ts";
import { clipboardImage, words } from "./clipboard.ts";
import { THEMES, setTheme, theme } from "./theme.ts";

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const EFFORTS: Effort[] = ["none", "low", "medium", "high", "max"];

const COMMANDS: [name: string, description: string][] = [
  ["help", "Commands and keys"],
  ["model", "Choose the model"],
  ["effort", "Reasoning effort: none, low, medium, high, max"],
  ["mode", "Permission mode: default, accept-edits, plan, bypass"],
  ["permissions", "Show the rules, or add one: /permissions allow Bash(npm test:*)"],
  ["connect", "Add a provider or your own API address (a local model, a gateway), then pick a model"],
  ["keys", "API keys: /keys, /keys set NAME"],
  ["new", "Start a new session"],
  ["clear", "Start a new session (same as /new)"],
  ["resume", "Resume an earlier session"],
  ["fork", "Go back to an earlier message and continue from there"],
  ["undo", "Undo the file changes of the last turn"],
  ["compact", "Summarize the conversation to free context"],
  ["context", "What fills the context window"],
  ["cost", "Tokens and cost of this session"],
  ["init", "Analyze the project and write MAXXING.md"],
  ["memory", "Instruction files loaded for this folder"],
  ["skills", "Skills available here"],
  ["mcp", "MCP servers and their tools"],
  ["agents", "Sub-agent types available here"],
  ["export", "Write the session as Markdown or HTML: /export [file.md | file.html]"],
  ["theme", `Colors: ${THEMES.join(", ")}`],
  ["doctor", "Check the installation"],
  ["quit", "Leave (also Ctrl+D)"],
];

const HELP = `Keys
  Enter            send · while it works: add a message it reads before its next step
  Alt+Enter        while it works: queue a message for when it has finished
  Shift+Enter      new line (also Ctrl+J)
  Esc              interrupt the work in progress
  Shift+Tab        next permission mode (default → accept-edits → plan → bypass)
  Ctrl+V           paste the image of the clipboard (a dropped image file works too)
  Ctrl+O           show or hide full tool outputs
  Ctrl+C           interrupt, clear the line, or leave (twice)
  @                mention a file · !command runs a shell command · /command`;

class App implements Host {
  private readonly tui: TUI = new TuiMainScreen(new ProcessTerminal());
  private readonly transcript = new Container();
  private readonly editor: Editor;
  private readonly footer = new Footer();
  private readonly loader: Loader;
  private readonly bottom = new Container();
  private agent!: Agent;
  private settings: Settings;
  private readonly hub = new McpHub();
  private expanded = false;
  private streaming: Markdown | undefined;
  private streamed = "";
  private readonly blocks = new Map<string, ToolBlock>();
  private dialog: Component | undefined;
  private dialogs: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private thinking = false;
  private shellContext = "";
  private lastCtrlC = 0;
  private exit!: (code: number) => void;

  constructor(private readonly options: StartOptions & { prompt?: string }) {
    this.settings = startSettings(options);
    setTheme(this.settings.theme);
    this.editor = new Editor(this.tui, theme.editor, { paddingX: 1 });
    this.loader = new Loader(this.tui, theme.accent, theme.muted, "Working…");
  }

  // --- start and stop -----------------------------------------------------

  async run(): Promise<number> {
    const { tui } = this;
    tui.addChild(new Banner(() => [`v${VERSION} · ${this.options.cwd.replace(homedir(), "~")}`]));
    tui.addChild(this.transcript);
    tui.addChild(this.bottom);
    this.bottom.addChild(this.editor);
    tui.addChild(this.footer);
    tui.setFocus(this.editor);
    this.editor.onSubmit = (text) => void this.submit(text);
    tui.addInputListener((data) => this.onKey(data));
    this.remember();
    tui.start();
    const done = new Promise<number>((resolve) => (this.exit = resolve));
    try {
      await this.boot();
    } catch (error) {
      tui.stop();
      throw error;
    }
    const code = await done;
    this.loader.stop();
    tui.stop();
    await this.hub.close();
    if (this.agent.session.path && existsSync(this.agent.session.path)) process.stdout.write(`\nResume this session: maxxing-code -r ${this.agent.session.id}\n`);
    return code;
  }

  private async boot(): Promise<void> {
    const wanted = this.options.model ?? defaultModel(this.settings);
    if (modelProblem(this.settings, wanted) && !(await this.setup())) return this.exit(1);
    await this.connectMcp();
    this.startAgent(this.options);
    if (this.agent.session.context().messages.length) this.replay();
    else this.say(`${this.agent.instructions.length ? `${this.agent.instructions.length} instruction file(s) loaded. ` : `No ${INSTRUCTION_FILES[0]} here yet: /init writes one. `}Type /help for commands.`);
    this.refresh();
    if (this.options.prompt) void this.submit(this.options.prompt);
  }

  private startAgent(options: StartOptions, session?: Session): void {
    this.agent = createAgent(options, this, { settings: this.settings, session, extraTools: this.hub.tools, onEvent: (event) => this.onEvent(event) });
    const commands = [...COMMANDS.map(([name, description]) => ({ name, description })), ...loadCommands(this.options.cwd).map((c) => ({ name: c.name, description: c.description || "custom command" }))];
    this.editor.setAutocompleteProvider(new CombinedAutocompleteProvider(commands, this.options.cwd, Bun.which("fd") ?? Bun.which("fdfind")));
  }

  /** MCP servers of the user start at once; those a project declares, only when the folder is trusted. */
  private async connectMcp(): Promise<void> {
    const servers = { ...this.settings.mcpServers };
    const fromProject = this.settings.projectMcpServers ?? {};
    if (Object.keys(fromProject).length) {
      let trusted = isTrusted(this.settings, this.options.cwd);
      if (!trusted) {
        const list = Object.entries(fromProject).map(([name, s]) => `  ${name}: ${s.url ?? [s.command, ...(s.args ?? [])].join(" ")}`).join("\n");
        const answer = await this.choose("This folder declares MCP servers", note(`They run commands on this machine:\n${list}`, theme.text), [
          { value: "yes", label: "Trust this folder", description: "start them now and next time" },
          { value: "no", label: "Not now", description: "continue without them" },
        ]);
        trusted = answer === "yes";
        if (trusted) updateUserSettings((s) => (s.trustedFolders = [...(s.trustedFolders ?? []), this.options.cwd]));
      }
      if (trusted) Object.assign(servers, fromProject);
    }
    if (!Object.keys(servers).length) return;
    await this.hub.connect(servers, this.options.cwd);
    for (const s of this.hub.status) if (s.state === "failed") this.say(`MCP server ${s.name} failed: ${s.error}`, theme.warning);
  }

  /** First launch: pick a provider, paste a key, pick a model. */
  private async setup(): Promise<boolean> {
    this.say("Welcome. Maxxing Code needs a model: pick a provider (or your own API address), give its key, choose a model.", theme.text);
    const model = await this.connect();
    if (model) this.options.model = model;
    return !!model;
  }

  /** Picks a provider or an address of your own, stores its key, picks a model. Returns the model, saved as the default. */
  private async connect(): Promise<string | undefined> {
    const top = ["anthropic", "openai", "google", "openrouter", "deepseek", "mistral", "groq", "xai"];
    const providers = listProviders(this.settings).sort((a, b) => Number(!!b.custom) - Number(!!a.custom) || (top.indexOf(a.id) + 1 || 99) - (top.indexOf(b.id) + 1 || 99) || a.name.localeCompare(b.name));
    const CUSTOM = "+custom";
    const id = await this.filter("Provider", [
      { value: CUSTOM, label: "Custom API", description: "any address: local model, gateway…" },
      ...providers.map((p) => ({ value: p.id, label: p.name, description: p.custom ? (p.baseURL ?? "your own") : providerKey(p) ? "key found" : p.env[0] })),
    ]);
    if (!id) return undefined;
    const providerId = id === CUSTOM ? await this.customApi() : id;
    if (!providerId) return undefined;
    Object.assign(this.settings, startSettings(this.options)); // same object: the agent reads it too
    const provider = listProviders(this.settings).find((p) => p.id === providerId);
    if (!provider) return undefined;
    if (!providerKey(provider) && provider.env[0] && !provider.custom) {
      const key = await this.askText(`API key for ${provider.name} (${provider.env[0]})`, "paste the key: it is stored in a file only you can read");
      if (!key) return undefined;
      saveKey(provider.env[0], key);
    }
    const models = listModels(provider.id);
    const picked = models.length
      ? await this.filter(`Model of ${provider.name}`, models.map((m) => ({ value: m, label: m, description: describeModel(`${provider.id}/${m}`) })))
      : await this.askText(`Model of ${provider.name}`, "the server did not list its models: type the name of one");
    if (!picked) return undefined;
    const model = `${provider.id}/${picked}`;
    updateUserSettings((s) => {
      s.model = model;
      const mine = s.providers?.[provider.id];
      if (mine && !mine.models?.includes(picked)) mine.models = [...(mine.models ?? []), picked];
    });
    Object.assign(this.settings, startSettings(this.options)); // same object: the agent reads it too
    return model;
  }

  /** Asks for an address and a key, checks what the server answers, and saves it as a provider. Returns its id. */
  private async customApi(): Promise<string | undefined> {
    const url = await this.askText("Address of the API", "for example http://localhost:11434 (Ollama), http://localhost:1234 (LM Studio), https://api.example.com/v1");
    if (!url || !/^https?:\/\//.test(url.trim())) return url ? (this.say("The address must start with http:// or https://.", theme.warning), undefined) : undefined;
    const key = (await this.askText("API key", "leave empty when the server needs none (a local model)")) ?? "";
    const kind = await this.choose("Which API does it speak?", undefined, [
      { value: "openai-chat", label: "OpenAI compatible", description: "Ollama, LM Studio, vLLM, llama.cpp, most gateways and services" },
      { value: "anthropic", label: "Anthropic Messages" },
      { value: "openai-responses", label: "OpenAI Responses" },
      { value: "gemini", label: "Gemini" },
    ]);
    if (!kind) return undefined;
    const found = await probeEndpoint(url, key || undefined);
    const baseURL = found?.baseURL ?? url.trim().replace(/\/+$/, "");
    const host = new URL(baseURL).hostname;
    const local = /^(localhost|127\.|0\.0\.0\.0|\[?::1)/.test(host);
    let id = local ? "local" : (host.split(".").at(-2) ?? host).replace(/[^a-z0-9]/gi, "").toLowerCase() || "custom";
    const taken = listProviders(this.settings).find((p) => p.id === id);
    if (taken && taken.baseURL !== baseURL) id = `${id}-${new URL(baseURL).port || "api"}`;
    const size = found?.context ?? Number.parseInt((await this.askText("Context size of its models, in tokens", "the server did not say: 128000 is a common value, a local model often has 8192 to 32768 (empty = 128000)")) ?? "", 10);
    const apiKeyEnv = key ? `${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY` : undefined;
    if (apiKeyEnv) saveKey(apiKeyEnv, key);
    updateUserSettings((s) => {
      s.providers = { ...s.providers, [id]: { protocol: kind as Protocol, baseURL, apiKeyEnv, name: local ? "Local model" : host, models: found?.models, context: size > 0 ? size : undefined } };
    });
    this.say(found ? `${baseURL} answers: ${found.models.length} model(s).` : `${baseURL} did not list its models (it may still work): saved as "${id}".`, found ? theme.success : theme.warning);
    return id;
  }

  // --- transcript ---------------------------------------------------------

  private say(text: string, color?: (s: string) => string): void {
    this.transcript.addChild(note(text, color));
    this.tui.requestRender();
  }

  private replay(): void {
    for (const message of this.agent.session.context().messages)
      for (const block of message.content) {
        if (block.type === "text") this.transcript.addChild(message.role === "user" ? new UserBlock(block.text) : assistantBlock(block.text));
        else if (block.type === "tool_call") {
          const tool = new ToolBlock(block.name, block.input, () => this.expanded);
          this.blocks.set(block.id, tool);
          this.transcript.addChild(tool);
        } else if (block.type === "tool_result") {
          const tool = this.blocks.get(block.id);
          if (tool) Object.assign(tool, { status: block.isError ? "error" : "done", output: block.output });
        }
      }
    this.say(`Session ${this.agent.session.id} resumed.`);
  }

  private refresh(): void {
    const { agent } = this;
    const info = modelInfo(agent.model);
    const used = Math.round((agent.contextTokens / usableWindow(info.context, info.maxOutput)) * 100);
    const colors: Record<PermissionMode, (s: string) => string> = { default: theme.muted, "accept-edits": theme.success, plan: theme.accent, bypass: theme.error };
    const { cost } = agent.session.totals();
    this.footer.left = `${theme.muted(agent.model)}${agent.effort ? theme.dim(` · ${agent.effort}`) : ""} ${theme.dim("·")} ${colors[agent.mode](agent.mode)}${theme.dim(" (Shift+Tab)")}`;
    this.footer.right = theme.dim(`${used}% context · $${cost.toFixed(cost < 1 ? 4 : 2)}`);
    this.loader.setMessage(`${this.thinking ? "Thinking…" : "Working…"} ${theme.dim(`Esc to interrupt${this.pending ? ` · ${this.pending} message(s) waiting` : ""}`)}`);
    this.tui.requestRender();
  }

  private setBusy(busy: boolean): void {
    if (busy && !this.bottom.children.includes(this.loader)) {
      this.bottom.children.unshift(this.loader);
      this.loader.start();
    } else if (!busy) {
      this.loader.stop();
      this.bottom.removeChild(this.loader);
    }
  }

  private onEvent(event: AgentEvent): void {
    switch (event.type) {
      case "turn_start":
        this.setBusy(true);
        break;
      case "user_message":
        if (event.from !== "prompt") {
          this.pending = Math.max(0, this.pending - 1);
          this.transcript.addChild(new UserBlock(event.text));
        }
        break;
      case "thinking":
        this.thinking = true;
        break;
      case "text":
        this.thinking = false;
        this.streamed += event.delta;
        if (!this.streaming) this.transcript.addChild((this.streaming = assistantBlock("")));
        this.streaming.setText(this.streamed.trimStart());
        break;
      case "stream_reset":
        if (this.streaming) this.transcript.removeChild(this.streaming);
        this.streaming = undefined;
        this.streamed = "";
        break;
      case "assistant_message":
        // a model that cannot call tools writes the call as text instead: say so rather than leave the user guessing
        if (!event.message.content.some((b) => b.type === "tool_call") && /^\s*(```\w*\s*)?\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"(arguments|parameters)"/.test(this.streamed))
          this.say("This model wrote a tool call as plain text instead of making it: it does not handle tools well. Pick another model with /model.", theme.warning);
        this.streaming = undefined;
        this.streamed = "";
        break;
      case "tool_start": {
        this.streaming = undefined;
        this.streamed = "";
        const block = new ToolBlock(event.name, event.input, () => this.expanded);
        this.blocks.set(event.id, block);
        this.transcript.addChild(block);
        break;
      }
      case "tool_update": {
        const block = this.blocks.get(event.id);
        if (block) block.live = event.output;
        break;
      }
      case "tool_end": {
        const block = this.blocks.get(event.id);
        if (block) Object.assign(block, { status: event.isError ? "error" : "done", output: event.output, display: event.display });
        break;
      }
      case "subagent": {
        const block = this.blocks.get(event.callId);
        if (block && event.event.type === "tool_start") block.activity = `→ ${event.event.name} ${event.event.title}`;
        break;
      }
      case "retry":
        this.say(`${event.message}. Retrying in ${Math.round(event.delayMs / 1000)} s (${event.attempt}/${event.max - 1})…`, theme.warning);
        break;
      case "notice":
        this.say(event.message, theme.warning);
        break;
      case "compaction_start":
        this.say("Compacting the conversation…");
        break;
      case "compaction_end":
        this.say(event.error ? `Compaction: ${event.error}` : `Compacted: about ${Math.round(event.tokensBefore / 1000)}k → ${Math.round(event.tokensAfter / 1000)}k tokens.`);
        break;
      case "turn_end":
        this.setBusy(false);
        this.thinking = false;
        if (event.reason === "error") this.say(`Error: ${event.error}`, theme.error);
        else if (event.reason === "interrupted") this.say("Interrupted.", theme.warning);
        // messages that were waiting when the turn stopped go back to the editor instead of being lost
        if (this.agent.steering.length || this.agent.queued.length) {
          const waiting = [...this.agent.steering.splice(0), ...this.agent.queued.splice(0)].map((m) => m.text);
          this.editor.setText([...waiting, this.editor.getText()].filter(Boolean).join("\n"));
          this.pending = 0;
        }
        break;
    }
    this.refresh();
  }

  // --- keys and input -----------------------------------------------------

  private onKey(data: string): { consume?: boolean } | undefined {
    if (matchesKey(data, "ctrl+c")) {
      if (this.dialog) return { consume: false, ...this.cancelDialog() };
      if (this.agent?.busy) this.agent.interrupt();
      else if (this.editor.getText()) this.editor.setText("");
      else if (Date.now() - this.lastCtrlC < 1500) this.exit(0);
      else {
        this.lastCtrlC = Date.now();
        this.say("Press Ctrl+C again to leave.");
      }
      return { consume: true };
    }
    if (this.dialog) return undefined;
    if (matchesKey(data, "escape") && this.agent?.busy && !this.editor.isShowingAutocomplete()) return this.agent.interrupt(), { consume: true };
    if (matchesKey(data, "ctrl+d") && !this.editor.getText()) return this.exit(0), { consume: true };
    if (matchesKey(data, "shift+tab") && this.agent) {
      this.agent.setMode(MODES[(MODES.indexOf(this.agent.mode) + 1) % MODES.length]!);
      return this.refresh(), { consume: true };
    }
    if (matchesKey(data, "ctrl+v")) {
      const pasted = clipboardImage();
      if (pasted.path) this.editor.insertTextAtCursor(`${pasted.path} `);
      else this.say(pasted.problem ?? "No image in the clipboard.");
      return { consume: true };
    }
    if (matchesKey(data, "ctrl+o")) {
      this.expanded = !this.expanded;
      return this.tui.requestRender(true), { consume: true };
    }
    if (matchesKey(data, "alt+enter") && this.agent?.busy && this.editor.getText().trim()) {
      this.agent.queue(this.input(this.editor.getText()));
      this.editor.setText("");
      this.pending++;
      return this.refresh(), { consume: true };
    }
    return undefined;
  }

  /** The last messages typed, kept between launches (arrow up brings them back). */
  private remember(text?: string): void {
    const path = join(home(), "history.json");
    const past = (readJson<string[]>(path) ?? []).filter((line) => line !== text);
    if (text === undefined) for (const line of past) this.editor.addToHistory(line);
    else writeJson(path, [...past, text].slice(-300), 0o600);
  }

  /** Text typed by the user, with the images it points to and the shell output gathered since. */
  private input(text: string): UserInput {
    const images: ImageBlock[] = [];
    for (const word of words(text)) {
      const path = resolve(this.options.cwd, word.replace(/^@/, ""));
      const type = IMAGE_TYPES[extname(path).toLowerCase()];
      if (type && existsSync(path)) images.push({ type: "image", mediaType: type, data: readFileSync(path).toString("base64") });
    }
    const full = this.shellContext + text;
    this.shellContext = "";
    return { text: full, images: images.length ? images : undefined };
  }

  private async submit(raw: string): Promise<void> {
    const text = raw.trim();
    if (!text || !this.agent) return;
    this.editor.setText("");
    this.editor.addToHistory(text);
    this.remember(text);
    try {
      if (text.startsWith("!")) return await this.shell(text.slice(1).trim());
      if (text.startsWith("/")) {
        const [, name = "", args = ""] = /^\/([\w:-]*)\s*([\s\S]*)$/.exec(text) ?? [];
        const custom = loadCommands(this.options.cwd).find((c) => c.name === name);
        if (COMMANDS.some(([n]) => n === name) || name === "exit") return await this.command(name, args.trim());
        if (!custom) return this.say(`Unknown command /${name}. /help lists them.`, theme.warning);
        return await this.turn(expandCommand(custom, args.trim()), text);
      }
      if (this.agent.busy) {
        this.agent.steer(this.input(text));
        this.pending++;
        return this.refresh();
      }
      await this.turn(text);
    } catch (error) {
      this.setBusy(false);
      this.say(`Error: ${errorText(error)}`, theme.error);
    }
  }

  private async turn(text: string, shown = text): Promise<void> {
    if (this.agent.busy) return this.say("Wait for the current work to finish (or Esc) before this command.", theme.warning);
    const input = this.input(text);
    this.transcript.addChild(new UserBlock(shown, input.images ? `${input.images.length} image(s) attached` : ""));
    await this.agent.prompt(input);
    this.refresh();
  }

  /** `!command`: runs it now; its output is shown and given to the model with the next message. */
  private async shell(command: string): Promise<void> {
    if (!command) return;
    const block = new ToolBlock("bash", { command }, () => this.expanded);
    this.transcript.addChild(block);
    const output = await new Promise<string>((done) => {
      const child = spawn("bash", ["-c", command], { cwd: this.options.cwd, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      const add = (chunk: Buffer) => {
        out += chunk.toString();
        block.live = out.slice(-2000);
        this.tui.requestRender();
      };
      child.stdout.on("data", add);
      child.stderr.on("data", add);
      child.on("close", (code) => done(out + (code ? `\n[Exit code ${code}]` : "")));
      child.on("error", (error) => done(String(error)));
    });
    Object.assign(block, { status: /\[Exit code \d+\]$/.test(output) ? "error" : "done", output: output || "(no output)" });
    this.shellContext += `<shell command="${command}">\n${output.slice(-20_000)}\n</shell>\n\n`;
    this.tui.requestRender();
  }

  // --- dialogs (they take the place of the editor) ---------------------------

  private cancelDialog(): object {
    (this.dialog as { handleInput?: (d: string) => void })?.handleInput?.("\x1b");
    return { consume: true };
  }

  private show<T>(build: (done: (value: T) => void) => Component): Promise<T> {
    const run = () =>
      new Promise<T>((resolve) => {
        const dialog = build((value) => {
          this.bottom.removeChild(dialog);
          this.bottom.addChild(this.editor);
          this.dialog = undefined;
          this.tui.setFocus(this.editor);
          this.tui.requestRender();
          resolve(value);
        });
        this.dialog = dialog;
        this.bottom.removeChild(this.editor);
        this.bottom.addChild(dialog);
        this.tui.setFocus(dialog);
        this.tui.requestRender();
      });
    const result = this.dialogs.then(run);
    this.dialogs = result.catch(() => {});
    return result;
  }

  private choose = (title: string, body: Component | undefined, choices: Choice[]) => this.show<string | undefined>((done) => new ChoiceDialog(title, body, choices, done));
  private filter = (title: string, choices: Choice[]) => this.show<string | undefined>((done) => new FilterDialog(title, choices, done));
  private askText = (title: string, placeholder: string) => this.show<string | undefined>((done) => new TextDialog(title, placeholder, done));

  async requestPermission(request: PermissionRequest): Promise<PermissionAnswer> {
    const detail = request.toolName === "bash" ? String(request.input.command) : request.toolName === "edit" || request.toolName === "write" ? previewEdit(request.input) : JSON.stringify(request.input, null, 2).slice(0, 1500);
    const choices: Choice[] = [{ value: "allow", label: "Yes" }];
    if (request.suggestion) choices.push({ value: "always", label: request.suggestion === "Edit" ? "Yes, and accept all edits this session" : `Yes, and always allow ${request.suggestion}`, description: request.suggestion === "Edit" ? "" : "saved for this project" });
    choices.push({ value: "deny", label: "No" }, { value: "tell", label: "No, and say what to do instead" });
    const answer = await this.choose(`Allow ${request.toolName}?`, note(detail, theme.text), choices);
    if (answer === "allow" || answer === "always") return { behavior: answer };
    if (answer === "tell") return { behavior: "deny", message: (await this.askText("What should it do instead?", "your instruction")) ?? undefined };
    return { behavior: "deny" };
  }

  async askUser(question: Question): Promise<string | undefined> {
    const other = "__other__";
    const picked = question.options.length ? await this.choose(question.question, undefined, [...question.options.map((o) => ({ value: o.label, label: o.label, description: o.description })), { value: other, label: "Something else…" }]) : other;
    if (picked === other) return (await this.askText(question.question, "your answer")) ?? "(no answer)";
    return picked ?? "(the user dismissed the question)";
  }

  async approvePlan(plan: string): Promise<{ approved: boolean; mode?: PermissionMode; feedback?: string }> {
    const answer = await this.choose("Plan ready. Start the work?", assistantBlock(plan), [
      { value: "accept-edits", label: "Yes, and accept edits" },
      { value: "default", label: "Yes, ask before each edit" },
      { value: "no", label: "No, keep planning" },
    ]);
    if (answer === "accept-edits" || answer === "default") return { approved: true, mode: answer };
    return { approved: false, feedback: (await this.askText("What should change in the plan?", "optional")) ?? undefined };
  }

  // --- slash commands -----------------------------------------------------

  private async command(name: string, args: string): Promise<void> {
    const { agent } = this;
    const idle = () => (agent.busy ? (this.say("Wait for the current work to finish (or Esc) before this command.", theme.warning), false) : true);
    switch (name) {
      case "help":
        return this.say(`${HELP}\n\nCommands\n${COMMANDS.map(([n, d]) => `  /${n.padEnd(13)}${d}`).join("\n")}`, theme.text);
      case "quit":
      case "exit":
        return this.exit(0);
      case "model": {
        const ready = configuredProviders(this.settings);
        const model = args || (await this.filter("Model", ready.flatMap((p) => listModels(p.id).map((m) => ({ value: `${p.id}/${m}`, label: `${p.id}/${m}`, description: describeModel(`${p.id}/${m}`) })))));
        if (!model) return;
        const problem = modelProblem(this.settings, model);
        if (problem) return this.say(problem, theme.warning);
        agent.model = model;
        this.options.model = model; // the next /new keeps it
        agent.session.append({ type: "meta", key: "model", value: model });
        updateUserSettings((s) => (s.model = model));
        return this.say(`Model: ${model}${modelInfo(model).known ? "" : " (not in the catalog: context size and prices unknown)"}`);
      }
      case "effort": {
        const effort = (args || (await this.choose("Reasoning effort", undefined, EFFORTS.map((e) => ({ value: e, label: e }))))) as Effort | undefined;
        if (!effort || !EFFORTS.includes(effort)) return;
        agent.effort = effort;
        updateUserSettings((s) => (s.effort = effort));
        return this.say(`Effort: ${effort}${modelInfo(agent.model).reasoning ? "" : " (this model has no reasoning setting)"}`);
      }
      case "mode": {
        const mode = (args || (await this.choose("Permission mode", undefined, MODES.map((m) => ({ value: m, label: m }))))) as PermissionMode | undefined;
        if (mode && MODES.includes(mode)) agent.setMode(mode);
        return;
      }
      case "permissions": {
        const [kind, ...rule] = args.split(/\s+/);
        if ((kind === "allow" || kind === "deny") && rule.length) {
          addProjectRule(this.options.cwd, kind, rule.join(" "));
          if (kind === "allow") agent.permissions.allowForSession(rule.join(" "));
          return this.say(`Rule added to .maxxing/settings.local.json: ${kind} ${rule.join(" ")}${kind === "deny" ? " (applies from the next session)" : ""}`);
        }
        const p = this.settings.permissions ?? {};
        return this.say(`Mode: ${agent.mode}\nAllow: ${p.allow?.join(", ") || "none"}\nAsk:   ${p.ask?.join(", ") || "none"}\nDeny:  ${p.deny?.join(", ") || "none"}\n\nAdd one: /permissions allow Bash(npm test:*)   ·   /permissions deny Read(.env)`, theme.text);
      }
      case "connect": {
        if (!idle()) return;
        const model = await this.connect();
        if (!model) return;
        agent.model = model;
        this.options.model = model;
        agent.session.append({ type: "meta", key: "model", value: model });
        this.refresh();
        return this.say(`Model: ${model}`);
      }
      case "keys": {
        const [action, keyName] = args.split(/\s+/);
        if (action === "set" && keyName) {
          const value = await this.askText(`Value of ${keyName}`, "paste the key");
          if (value) saveKey(keyName, value), this.say(`Saved ${keyName}.`);
          return;
        }
        return this.say(`Providers with a key: ${configuredProviders(this.settings).map((p) => p.id).join(", ") || "none"}\nAdd one: /keys set OPENROUTER_API_KEY (or set the variable in your shell)`, theme.text);
      }
      case "new":
      case "clear":
        if (!idle()) return;
        this.transcript.clear();
        this.blocks.clear();
        this.startAgent({ ...this.options, continue: false, resume: undefined, model: agent.model, mode: agent.mode });
        this.say("New session.");
        return this.refresh();
      case "resume": {
        if (!idle()) return;
        const list = listSessions(this.options.cwd).filter((s) => s.id !== agent.session.id);
        if (!list.length) return this.say("No other session in this folder.");
        const id = args || (await this.filter("Resume a session", list.map((s) => ({ value: s.id, label: s.title, description: `${new Date(s.updatedAt).toISOString().slice(0, 16).replace("T", " ")} · ${s.messages} messages` }))));
        const found = list.find((s) => s.id === id || s.id.includes(id ?? "\0"));
        if (!found) return;
        this.transcript.clear();
        this.blocks.clear();
        this.startAgent({ ...this.options, model: undefined }, Session.open(found.path));
        this.replay();
        return this.refresh();
      }
      case "fork": {
        if (!idle()) return;
        const turns = agent.session.branch().filter((e) => e.type === "message" && e.message.role === "user");
        if (!turns.length) return this.say("Nothing to go back to yet.");
        const id = await this.filter("Continue from before which message?", turns.map((e) => ({ value: e.id, label: e.type === "message" ? (e.message.content.find((b) => b.type === "text") as { text: string } | undefined)?.text.replace(/\s+/g, " ").slice(0, 90) ?? "" : "" })).reverse());
        const entry = turns.find((e) => e.id === id);
        if (!entry || entry.type !== "message") return;
        agent.session.moveTo(entry.parentId);
        this.transcript.clear();
        this.blocks.clear();
        this.replay();
        this.editor.setText((entry.message.content.find((b) => b.type === "text") as { text: string } | undefined)?.text ?? "");
        return this.say("Back before that message (files are unchanged; the other branch stays in the session file). Edit and send.");
      }
      case "undo": {
        if (!idle()) return;
        const restored = agent.undo();
        if (!restored) return this.say("No file change to undo.");
        this.transcript.clear();
        this.blocks.clear();
        this.replay();
        return this.say(`Undone. Restored: ${restored.join(", ")}`);
      }
      case "compact":
        if (!idle()) return;
        this.setBusy(true);
        await agent.compact(undefined, args || undefined, true).finally(() => this.setBusy(false));
        return this.refresh();
      case "context": {
        const info = modelInfo(agent.model);
        const window = usableWindow(info.context, info.maxOutput);
        const system = Math.ceil(systemPrompt({ cwd: agent.cwd, model: agent.model, mode: agent.mode, instructions: agent.instructions }).length / 3.5);
        const tools = Math.ceil(JSON.stringify(agent.tools.map((t) => [t.name, t.description, t.inputSchema])).length / 3.5);
        const messages = estimateTokens(agent.session.context().messages);
        const k = (n: number) => `${(n / 1000).toFixed(1)}k`.padStart(8);
        return this.say(`Context of ${agent.model}: ${k(info.context).trim()} tokens (${k(window).trim()} usable)\n  system prompt and instruction files ${k(system)}\n  tools (${agent.tools.length}) ${" ".repeat(24)}${k(tools)}\n  conversation ${" ".repeat(23)}${k(messages)}\n  last call measured by the provider  ${k(agent.contextTokens)}  (${Math.round((agent.contextTokens / window) * 100)}%)`, theme.text);
      }
      case "cost": {
        const { cost, usage } = agent.session.totals();
        return this.say(`Session ${agent.session.id}\n  input ${usage.input} · cached ${usage.cacheRead} · cache writes ${usage.cacheWrite} · output ${usage.output} tokens\n  cost $${cost.toFixed(4)}${modelInfo(agent.model).known ? "" : " (model not in the catalog: price unknown)"}`, theme.text);
      }
      case "init":
        return this.turn(`Analyze this project and write a ${INSTRUCTION_FILES[0]} file at its root: what the project is, how it is organized, the commands to build, test and lint it, the conventions the code follows, and anything a new contributor must know. Keep it short and factual (under 60 lines), from what you actually read. If a ${INSTRUCTION_FILES[0]}, CLAUDE.md or AGENTS.md already exists, improve ${INSTRUCTION_FILES[0]} from it instead of starting over.${args ? `\n\n${args}` : ""}`, "/init").then(() => agent.reload());
      case "memory":
        return this.say(agent.instructions.length ? `Instruction files loaded:\n${agent.instructions.map((f) => `  ${f.path}${f.importedBy ? theme.dim(` (imported by ${f.importedBy})`) : ""}`).join("\n")}` : `No instruction file found (${INSTRUCTION_FILES.join(", ")}). /init writes one.`, theme.text);
      case "skills":
        return this.say(agent.skills.length ? agent.skills.map((s) => `  ${s.name}: ${s.description.slice(0, 100)}`).join("\n") : "No skill here. Put one in .maxxing/skills/<name>/SKILL.md.", theme.text);
      case "agents":
        return this.say(agent.agentTypes.length ? agent.agentTypes.map((a) => `  ${a.name}: ${a.description.slice(0, 100)}`).join("\n") : "No agent type here. Put one in .maxxing/agents/<name>.md.", theme.text);
      case "mcp":
        return this.say(this.hub.status.length ? this.hub.status.map((s) => `  ${s.name}: ${s.state}${s.state === "connected" ? `, ${s.tools} tools` : ` (${s.error})`}`).join("\n") : "No MCP server. Add one from a shell: maxxing-code mcp add NAME URL (or: add NAME -- COMMAND ARGS…), then start again.", theme.text);
      case "export": {
        const file = resolve(this.options.cwd, args || `session-${agent.session.id}.md`);
        writeFileSync(file, file.endsWith(".html") ? await exportHtml(agent.session) : exportMarkdown(agent.session));
        return this.say(`Written to ${file}`);
      }
      case "theme": {
        const name = args || (await this.choose("Theme", undefined, THEMES.map((t) => ({ value: t, label: t }))));
        if (!name || !THEMES.includes(name)) return;
        setTheme(name);
        updateUserSettings((s) => (s.theme = name));
        return this.say(`Theme: ${name}. It applies fully at the next start.`);
      }
      case "doctor": {
        const lines: string[] = [];
        const original = console.log;
        console.log = (line: string) => void lines.push(line);
        await (await import("../commands.ts")).COMMANDS.doctor!([], { cwd: this.options.cwd, refresh: false }).finally(() => (console.log = original));
        return this.say(lines.join("\n"), theme.text);
      }
    }
  }
}

function describeModel(ref: string): string {
  const info = modelInfo(ref);
  return `${Math.round(info.context / 1000)}k · $${info.price.input}/${info.price.output}`;
}

function previewEdit(input: Record<string, unknown>): string {
  const lines = [String(input.file_path)];
  const edits = Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [input];
  for (const edit of edits) {
    if (typeof edit.content === "string") lines.push(...edit.content.split("\n").slice(0, 20).map((l) => theme.added(`+ ${l}`)));
    if (typeof edit.old_string === "string") lines.push(...edit.old_string.split("\n").slice(0, 12).map((l) => theme.removed(`- ${l}`)));
    if (typeof edit.new_string === "string") lines.push(...edit.new_string.split("\n").slice(0, 12).map((l) => theme.added(`+ ${l}`)));
  }
  return lines.join("\n");
}

export async function runTui(options: StartOptions & { prompt?: string }): Promise<number> {
  return new App(options).run();
}
