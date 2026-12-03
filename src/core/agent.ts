// The agent loop. One Agent drives one session: it streams the model, runs
// the tools it asks for (in parallel when they are independent), asks for
// permission, retries passing errors, compacts when the context fills up, and
// reports everything as events. It has no user interface.
import { costOf, modelInfo } from "../catalog/index.ts";
import { resolveProvider } from "../providers/index.ts";
import { type Effort, type ImageBlock, type Message, type Provider, ProviderError, type TextBlock, type ThinkingBlock, type ToolCallBlock, type ToolResultBlock, type Usage, emptyUsage } from "../providers/types.ts";
import { loadCustomTools } from "../tools/custom.ts";
import { buildTools } from "../tools/index.ts";
import type { Display, Host, PermissionAnswer, SubAgentRequest, Todo, Tool, ToolContext } from "../tools/types.ts";
import { errorText } from "../tools/util.ts";
import { Checkpoints } from "./checkpoints.ts";
import { COMPACT_AT, PREPARE_AT, estimateTokens, pickCut, summarize, usableWindow } from "./compaction.ts";
import { type PermissionMode, type Settings, addProjectRule } from "./config.ts";
import type { AgentEvent, TurnEndReason } from "./events.ts";
import { Permissions } from "./permissions.ts";
import { systemPrompt } from "./prompt.ts";
import { writtenToolCalls } from "./repair.ts";
import type { Session } from "./session.ts";
import { type InstructionFile, type MarkdownResource, type Skill, loadAgentTypes, loadInstructions, loadSkills } from "./workspace.ts";

export type UserInput = { text: string; images?: ImageBlock[] };
export type TurnResult = { reason: TurnEndReason; text: string; error?: string; usage: Usage; cost: number };

export type AgentOptions = {
  cwd: string;
  settings: Settings;
  session: Session;
  model: string;
  host: Host;
  onEvent?: (event: AgentEvent) => void;
  effort?: Effort;
  mode?: PermissionMode;
  /** Tools added to the built-in ones (MCP). */
  extraTools?: Tool[];
  /** Replaces the provider lookup (tests, embedding). */
  provider?: (model: string) => Provider;
  permissions?: Permissions;
  /** Set for a sub-agent: its extra instructions (may be empty). */
  subAgent?: string;
  onlyTools?: string[];
  maxSteps?: number;
  retryDelayMs?: number;
  /** Set for a sub-agent: records a file before it changes, in the checkpoint of the parent's turn. */
  beforeChange?: (path: string) => void;
};

const MAX_ATTEMPTS = 3;
const SMALL_CONTEXT = 16_384;
/** The same tool calls again and again: a note at the third time, the turn stops at the tenth. */
const REPEAT_NOTE = 3;
const REPEAT_STOP = 10;
const add = (a: Usage, b: Usage) => {
  for (const key of Object.keys(a) as (keyof Usage)[]) a[key] += b[key];
};
const userMessage = (input: UserInput): Message => ({ role: "user", content: [...(input.images ?? []), { type: "text", text: input.text }] });

/** A no-answer host: nothing can be asked, so what needs asking is refused. */
export const silentHost: Host = {
  requestPermission: async (request) => ({ behavior: "deny", message: `Not allowed in this non-interactive run (${request.reason}). Allow it with a permission rule or a mode (--mode accept-edits or bypass), or continue without it.` }),
  askUser: async () => undefined,
  approvePlan: async () => ({ approved: false, feedback: "No one can approve a plan in a non-interactive run: give the plan as your final answer." }),
};

export class Agent {
  readonly cwd: string;
  readonly session: Session;
  readonly permissions: Permissions;
  readonly checkpoints: Checkpoints;
  model: string;
  effort: Effort | undefined;
  todos: Todo[] = [];
  busy = false;
  /** Tokens of the context at the last model call. */
  contextTokens = 0;
  instructions: InstructionFile[];
  skills: Skill[];
  agentTypes: MarkdownResource[];
  tools: Tool[];
  readonly steering: UserInput[] = [];
  readonly queued: UserInput[] = [];

  private abort: AbortController | undefined;
  private askLock: Promise<unknown> = Promise.resolve();
  private prepared: { firstKeptId: string; summary: Promise<string>; controller: AbortController } | undefined;
  private readonly fileTimes = new Map<string, number>();
  /** What the sub-agents of the running turn spent. */
  private subSpent = { usage: emptyUsage(), cost: 0 };

  constructor(private readonly options: AgentOptions) {
    this.cwd = options.cwd;
    this.session = options.session;
    this.model = options.model;
    this.effort = options.effort ?? options.settings.effort;
    this.permissions = options.permissions ?? new Permissions(options.cwd, options.settings, options.mode);
    this.checkpoints = new Checkpoints(this.session.id, !!this.session.path);
    this.instructions = loadInstructions(this.cwd);
    this.skills = loadSkills(this.cwd);
    this.agentTypes = loadAgentTypes(this.cwd);
    this.tools = this.buildTools();
    this.todos = this.session.meta<Todo[]>("todos") ?? [];
    this.repair();
    this.contextTokens = estimateTokens(this.session.context().messages);
  }

  private buildTools(): Tool[] {
    return buildTools({ skills: this.skills, agentTypes: this.agentTypes, subAgent: this.options.subAgent !== undefined, extra: [...loadCustomTools(this.cwd, this.options.settings), ...(this.options.extraTools ?? [])], only: this.options.onlyTools });
  }

  /** Reloads instruction files, skills and tools (after /init, a new MCP server…). */
  reload(extraTools?: Tool[]): void {
    if (extraTools) this.options.extraTools = extraTools;
    this.instructions = loadInstructions(this.cwd);
    this.skills = loadSkills(this.cwd);
    this.agentTypes = loadAgentTypes(this.cwd);
    this.tools = this.buildTools();
  }

  get mode(): PermissionMode {
    return this.permissions.mode;
  }

  setMode(mode: PermissionMode): void {
    if (this.permissions.mode === mode) return;
    this.permissions.mode = mode;
    this.emit({ type: "mode", mode });
  }

  private emit(event: AgentEvent): void {
    this.options.onEvent?.(event);
  }

  private provider(model = this.model): Provider {
    return this.options.provider ? this.options.provider(model) : resolveProvider(this.options.settings, model);
  }

  /** A session that stopped between a tool call and its result (crash, kill) is made whole again. */
  private repair(): void {
    const { messages } = this.session.context();
    const last = messages.at(-1);
    if (last?.role !== "assistant") return;
    const calls = last.content.filter((b): b is ToolCallBlock => b.type === "tool_call");
    if (calls.length)
      this.session.append({ type: "message", message: { role: "tool", content: calls.map((c) => ({ type: "tool_result", id: c.id, name: c.name, output: "Interrupted: the session stopped before this tool finished. Its effects are unknown; check before assuming.", isError: true })) } });
  }

  /** Read before the next model call of the running turn. */
  steer(input: UserInput): void {
    this.steering.push(input);
  }

  /** Read when the running turn would have ended. */
  queue(input: UserInput): void {
    this.queued.push(input);
  }

  interrupt(): void {
    this.abort?.abort();
  }

  /** Runs one turn: the user's message, then model calls and tools until the model stops. */
  async prompt(input: UserInput): Promise<TurnResult> {
    if (this.busy) throw new Error("A turn is already running: use steer() or queue().");
    this.busy = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const usage = emptyUsage();
    let cost = 0;
    let text = "";
    let reason: TurnEndReason = "done";
    let error: string | undefined;
    let lastCalls = "";
    let repeats = 0;
    this.checkpoints.begin(this.session.leaf);
    this.subSpent = { usage: emptyUsage(), cost: 0 };
    this.emit({ type: "turn_start" });
    this.pushUser(input, "prompt");
    try {
      for (let step = 0; ; step++) {
        if (step >= (this.options.maxSteps ?? 250)) throw new Error("Step limit reached for one turn.");
        for (const steered of this.steering.splice(0)) this.pushUser(steered, "steer");
        await this.compactIfNeeded(signal);
        const call = await this.callModel(signal);
        add(usage, call.usage);
        cost += call.cost;
        if (call.interrupted) {
          reason = "interrupted";
          break;
        }
        const calls = call.message.content.filter((b): b is ToolCallBlock => b.type === "tool_call");
        const said = call.message.content.filter((b): b is TextBlock => b.type === "text").map((b) => b.text).join("");
        if (said) text = said;
        if (!calls.length) {
          if (!said && call.reason !== "stop") this.emit({ type: "notice", message: `The model stopped without an answer (${call.reason}).` });
          const next = this.steering.shift() ?? this.queued.shift();
          if (!next) break;
          this.pushUser(next, "queue");
          continue;
        }
        const same = JSON.stringify(calls.map((c) => [c.name, c.input]));
        repeats = same === lastCalls ? repeats + 1 : 1;
        lastCalls = same;
        if (repeats >= REPEAT_STOP) throw new Error(`Stopped: the model made the same tool call ${repeats} times in a row.`);
        const outcome = await this.runTools(calls, signal);
        if (repeats >= REPEAT_NOTE) outcome.results.at(-1)!.output += `\n\n[You have now made this exact call ${repeats} times in a row and it gives the same result. Do something different, or answer the user.]`;
        this.session.append({ type: "message", message: { role: "tool", content: outcome.results } });
        if (signal.aborted) reason = "interrupted";
        else if (outcome.denied) reason = "denied";
        if (reason !== "done") break;
      }
    } catch (caught) {
      if (signal.aborted) reason = "interrupted";
      else {
        reason = "error";
        error = errorText(caught);
      }
    } finally {
      this.checkpoints.end();
      this.busy = false;
      this.abort = undefined;
    }
    // what sub-agents spent belongs to the turn that started them
    add(usage, this.subSpent.usage);
    cost += this.subSpent.cost;
    this.emit({ type: "turn_end", reason, error, usage, cost });
    return { reason, text, error, usage, cost };
  }

  private pushUser(input: UserInput, from: "prompt" | "steer" | "queue"): void {
    this.session.append({ type: "message", message: userMessage(input) });
    this.emit({ type: "user_message", text: input.text, images: input.images?.length ?? 0, from });
  }

  /** One model call, retried on passing errors; a context overflow compacts and tries again. */
  private async callModel(signal: AbortSignal) {
    const info = modelInfo(this.model);
    const system = systemPrompt({ cwd: this.cwd, model: this.model, mode: this.mode, instructions: this.instructions, subAgent: this.options.subAgent });
    // a small context cannot afford long tool descriptions: the first sentence is kept
    const brief = (text: string) => (info.context <= SMALL_CONTEXT ? (/^.*?[.:](?=\s|$)/s.exec(text)?.[0] ?? text) : text);
    const tools = this.tools.map((t) => ({ name: t.name, description: brief(t.description), inputSchema: t.inputSchema }));
    let compacted = false;
    for (let attempt = 1; ; attempt++) {
      const blocks: (TextBlock | ThinkingBlock | ToolCallBlock)[] = [];
      let callUsage = emptyUsage();
      let reported: number | undefined;
      let reason = "other";
      let thinking: ThinkingBlock | undefined;
      try {
        const request = { model: info.id, system, messages: this.session.context().messages, tools, maxOutputTokens: Math.min(info.maxOutput, 32_000), effort: info.reasoning ? this.effort : undefined, signal };
        for await (const event of this.provider().stream(request)) {
          const last = blocks.at(-1);
          if (event.type === "text") {
            if (last?.type === "text") last.text += event.delta;
            else blocks.push({ type: "text", text: event.delta });
            this.emit({ type: "text", delta: event.delta });
          } else if (event.type === "thinking") {
            if (thinking && last === thinking) thinking.text += event.delta;
            else blocks.push((thinking = { type: "thinking", text: event.delta }));
            this.emit({ type: "thinking", delta: event.delta });
          } else if (event.type === "thinking_end") {
            if (thinking) thinking.meta = event.meta;
            thinking = undefined;
          } else if (event.type === "tool_call") blocks.push({ type: "tool_call", id: event.id, name: event.name, input: event.input, meta: event.meta });
          else if (event.type === "finish") {
            callUsage = event.usage;
            reported = event.cost;
            reason = event.reason;
          }
        }
      } catch (caught) {
        if (signal.aborted) {
          // keep what was said; calls that were not finished are dropped
          const kept = blocks.filter((b) => b.type !== "tool_call");
          if (kept.length) this.session.append({ type: "message", message: { role: "assistant", content: clean(kept) }, model: this.model, interrupted: true });
          return { message: { role: "assistant" as const, content: kept }, usage: callUsage, cost: 0, interrupted: true, reason: "interrupted" };
        }
        const failure = caught instanceof ProviderError ? caught : new ProviderError(errorText(caught));
        this.emit({ type: "stream_reset" });
        if (failure.contextOverflow && !compacted) {
          compacted = true;
          if (await this.compact(signal, undefined, true)) continue;
        }
        if (!failure.retryable || attempt >= MAX_ATTEMPTS) throw failure;
        const delayMs = failure.retryAfterMs ?? (this.options.retryDelayMs ?? 2000) * 3 ** (attempt - 1);
        this.emit({ type: "retry", attempt, max: MAX_ATTEMPTS, delayMs, message: failure.message });
        await sleep(delayMs, signal);
        continue;
      }
      const written = blocks.some((b) => b.type === "tool_call") ? [] : writtenToolCalls(blocks.filter((b): b is TextBlock => b.type === "text").map((b) => b.text).join(""), tools.map((t) => t.name));
      if (written.length) this.emit({ type: "stream_reset" }); // what was shown as text was a call
      const message = { role: "assistant" as const, content: written.length ? [...clean(blocks.filter((b) => b.type !== "text")), ...written] : clean(blocks) };
      const total = callUsage.input + callUsage.output + callUsage.cacheRead + callUsage.cacheWrite;
      this.contextTokens = total || estimateTokens([...this.session.context().messages, message]);
      const cost = reported ?? costOf(this.model, callUsage);
      this.session.append({ type: "message", message, usage: callUsage, cost, model: this.model });
      this.emit({ type: "assistant_message", message, usage: callUsage, cost, model: this.model, contextTokens: this.contextTokens });
      return { message, usage: callUsage, cost, interrupted: false, reason };
    }
  }

  /** Runs the calls of one response: neighbours that are safe together run in parallel, the others one by one. */
  private async runTools(calls: ToolCallBlock[], signal: AbortSignal): Promise<{ results: ToolResultBlock[]; denied: boolean }> {
    const results = new Map<string, ToolResultBlock>();
    let denied = false;
    const groups: ToolCallBlock[][] = [];
    for (const call of calls) {
      const parallel = this.tools.find((t) => t.name === call.name)?.parallel;
      const group = groups.at(-1);
      if (parallel && group && this.tools.find((t) => t.name === group[0]!.name)?.parallel) group.push(call);
      else groups.push([call]);
    }
    for (const group of groups) {
      await Promise.all(
        group.map(async (call) => {
          const skipped = signal.aborted ? "Not run: the user interrupted the turn." : denied ? "Not run: the user denied an earlier action of this response." : undefined;
          const result = skipped ? { output: skipped, isError: true } : await this.runTool(call, signal);
          if ("denied" in result && result.denied) denied = true;
          results.set(call.id, { type: "tool_result", id: call.id, name: call.name, output: result.output, isError: result.isError || undefined, images: result.images });
          this.emit({ type: "tool_end", id: call.id, name: call.name, output: result.output, isError: !!result.isError, display: result.display });
        }),
      );
    }
    return { results: calls.map((c) => results.get(c.id)!), denied };
  }

  private async runTool(call: ToolCallBlock, signal: AbortSignal): Promise<{ output: string; isError?: boolean; images?: ImageBlock[]; display?: Display; denied?: boolean }> {
    const tool = this.tools.find((t) => t.name === call.name);
    if (!tool) {
      this.emit({ type: "tool_start", id: call.id, name: call.name, input: call.input, title: call.name });
      return { output: `Unknown tool: ${call.name}. Available tools: ${this.tools.map((t) => t.name).join(", ")}`, isError: true };
    }
    const input = call.input;
    const missing = "__invalid_json" in input ? ["(the arguments were not valid JSON)"] : ((tool.inputSchema.required as string[] | undefined) ?? []).filter((key) => input[key] === undefined || input[key] === null);
    if (missing.length) {
      this.emit({ type: "tool_start", id: call.id, name: call.name, input, title: call.name });
      return { output: `Invalid arguments for ${call.name}: missing ${missing.join(", ")}. Expected: ${JSON.stringify(tool.inputSchema.properties)}`, isError: true };
    }
    const access = tool.access(input, { cwd: this.cwd });
    this.emit({ type: "tool_start", id: call.id, name: call.name, input, title: access.title });
    const decision = this.permissions.check(tool.name, access);
    if (decision.behavior === "deny") return { output: decision.reason, isError: true };
    if (decision.behavior === "ask") {
      // one question at a time, and a rule accepted meanwhile may already cover this call
      const pending = this.askLock.then(async (): Promise<PermissionAnswer> => {
        if (signal.aborted) return { behavior: "deny", message: "Interrupted." };
        if (this.permissions.check(tool.name, access).behavior === "allow") return { behavior: "allow" };
        return this.options.host.requestPermission({ toolName: tool.name, callId: call.id, input, access, suggestion: decision.suggestion, reason: decision.reason });
      });
      this.askLock = pending.catch(() => {});
      const answer = await pending;
      if (answer.behavior === "deny") {
        if (answer.message) return { output: `The user denied this action and said: ${answer.message}`, isError: true };
        return { output: "The user denied this action. Do not try to do the same thing another way: wait for what they ask next.", isError: true, denied: true };
      }
      if (answer.behavior === "always" && decision.suggestion) {
        if (decision.suggestion === "Edit") this.setMode("accept-edits");
        else {
          this.permissions.allowForSession(decision.suggestion);
          if (this.session.path) addProjectRule(this.cwd, "allow", decision.suggestion);
        }
      }
    }
    const context: ToolContext = {
      cwd: this.cwd,
      signal,
      callId: call.id,
      sessionId: this.session.id,
      settings: this.options.settings,
      host: this.options.host,
      update: (output) => this.emit({ type: "tool_update", id: call.id, output }),
      beforeChange: (path) => (this.options.beforeChange ? this.options.beforeChange(path) : this.checkpoints.record(path)),
      fileTimes: this.fileTimes,
      setTodos: (todos) => {
        this.todos = todos;
        this.session.append({ type: "meta", key: "todos", value: todos });
        this.emit({ type: "todos", todos });
      },
      runSubAgent: (request) => this.runSubAgent(request, call.id, signal),
      setMode: (mode) => this.setMode(mode),
    };
    try {
      return await tool.run(input, context);
    } catch (caught) {
      if (signal.aborted) return { output: "Interrupted by the user.", isError: true };
      return { output: `${call.name} failed: ${errorText(caught)}`, isError: true };
    }
  }

  private async runSubAgent(request: SubAgentRequest, callId: string, signal: AbortSignal): Promise<string> {
    const type = this.agentTypes.find((a) => a.name === request.agentType);
    const { Session } = await import("./session.ts");
    const child = new Agent({
      ...this.options,
      session: Session.create(this.cwd, { persist: false, parentSession: this.session.id }),
      model: type?.meta.model?.includes("/") ? type.meta.model : this.model,
      permissions: this.permissions,
      subAgent: type?.body ?? "",
      onlyTools: type?.meta.tools ? type.meta.tools.split(",").map((t) => t.trim().toLowerCase()) : undefined,
      maxSteps: 100,
      // its file changes are undone with the turn that started it
      beforeChange: (path) => (this.options.beforeChange ? this.options.beforeChange(path) : this.checkpoints.record(path)),
      onEvent: (event) => this.emit({ type: "subagent", callId, event }),
    });
    const stop = () => child.interrupt();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const result = await child.prompt({ text: request.prompt });
      add(this.subSpent.usage, result.usage);
      this.subSpent.cost += result.cost;
      this.session.append({ type: "meta", key: "subagent", value: { description: request.description, cost: result.cost, usage: result.usage } });
      if (result.reason === "error") throw new Error(result.error ?? "the sub-agent failed");
      if (result.reason === "interrupted") throw new Error("the sub-agent was interrupted");
      return result.text || "(the sub-agent returned no text)";
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  // --- compaction ---------------------------------------------------------

  private async compactIfNeeded(signal: AbortSignal): Promise<void> {
    const info = modelInfo(this.model);
    const window = usableWindow(info.context, info.maxOutput);
    const tokens = Math.max(this.contextTokens, estimateTokens(this.session.context().messages));
    if (tokens >= window * COMPACT_AT) await this.compact(signal);
    else if (tokens >= window * PREPARE_AT && !this.prepared) this.prepare();
  }

  /** Starts a summary in the background; `compact` picks it up when the limit is reached. */
  private prepare(): void {
    const { entries } = this.session.context();
    const firstKeptId = pickCut(entries);
    if (!firstKeptId) return;
    const cut = entries.findIndex((e) => e.id === firstKeptId);
    const controller = new AbortController();
    const messages = this.session.context().messages.slice(0, this.session.context().messages.length - (entries.length - cut));
    const summary = summarize(this.provider(), modelInfo(this.model).id, messages, controller.signal);
    summary.catch(() => {});
    this.prepared = { firstKeptId, summary, controller };
  }

  /** Replaces the older part of the conversation by a summary. Returns false when there was nothing to compact. */
  async compact(signal?: AbortSignal, instructions?: string, force = false): Promise<boolean> {
    const before = estimateTokens(this.session.context().messages);
    let prepared = this.prepared;
    this.prepared = undefined;
    if (instructions || (prepared && !this.session.branch().some((e) => e.id === prepared!.firstKeptId))) {
      prepared?.controller.abort();
      prepared = undefined;
    }
    this.emit({ type: "compaction_start" });
    try {
      let firstKeptId: string | null;
      let summary: string;
      if (prepared) {
        firstKeptId = prepared.firstKeptId;
        summary = await prepared.summary;
      } else {
        const { entries, messages } = this.session.context();
        // a forced compaction (/compact, overflow) keeps less of the recent past
        firstKeptId = pickCut(entries, force || instructions !== undefined ? 4_000 : undefined);
        const cut = firstKeptId ? entries.findIndex((e) => e.id === firstKeptId) : entries.length;
        const old = messages.slice(0, messages.length - (entries.length - cut));
        if (old.length < 2) {
          this.emit({ type: "compaction_end", tokensBefore: before, tokensAfter: before, error: "Nothing to compact yet." });
          return false;
        }
        summary = await summarize(this.provider(), modelInfo(this.model).id, old, signal, instructions);
      }
      if (this.todos.some((t) => t.status !== "completed")) summary += `\n\nTask list:\n${this.todos.map((t) => `- [${t.status}] ${t.content}`).join("\n")}`;
      // the entry goes at the end of the branch; `firstKeptId` says which earlier entries stay in context
      this.session.append({ type: "compaction", summary, firstKeptId, tokensBefore: before });
      this.contextTokens = estimateTokens(this.session.context().messages);
      this.emit({ type: "compaction_end", tokensBefore: before, tokensAfter: this.contextTokens });
      return true;
    } catch (caught) {
      if (signal?.aborted) throw caught;
      this.emit({ type: "compaction_end", tokensBefore: before, tokensAfter: before, error: errorText(caught) });
      return false;
    }
  }

  /** Undoes the last turn that changed files: restores them and moves the session back before that turn. */
  undo(): string[] | undefined {
    if (this.busy) throw new Error("Wait for the current work to finish (or interrupt it) before undoing.");
    const result = this.checkpoints.undo();
    if (!result) return undefined;
    this.moveTo(result.entryId);
    return result.restored;
  }

  /** Continues the conversation from an earlier entry; the task list and context follow the branch. */
  moveTo(entryId: string | null): void {
    this.session.moveTo(entryId);
    this.prepared?.controller.abort();
    this.prepared = undefined;
    this.todos = this.session.meta<Todo[]>("todos") ?? [];
    this.contextTokens = estimateTokens(this.session.context().messages);
    this.emit({ type: "todos", todos: this.todos });
  }
}

const clean = <T extends TextBlock | ThinkingBlock | ToolCallBlock>(blocks: T[]): T[] => blocks.filter((b) => b.type === "tool_call" || b.text.trim() !== "");

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), reject(new DOMException("Aborted", "AbortError"))), { once: true });
  });
}
