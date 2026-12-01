// The pieces of the transcript and the dialogs shown in place of the editor.
import { type Component, Container, Input, Markdown, SelectList, type SelectItem, Text, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Display } from "../tools/types.ts";
import { banner, theme } from "./theme.ts";

const SUMMARY: Record<string, (input: Record<string, unknown>) => string> = {
  read: (i) => `${i.file_path}${i.offset ? `:${i.offset}` : ""}`,
  write: (i) => String(i.file_path),
  edit: (i) => String(i.file_path),
  bash: (i) => String(i.command).split("\n")[0]!,
  grep: (i) => `${i.pattern}${i.path ? ` in ${i.path}` : ""}${i.glob ? ` (${i.glob})` : ""}`,
  glob: (i) => String(i.pattern),
  web_fetch: (i) => String(i.url),
  web_search: (i) => String(i.query),
  task: (i) => String(i.description),
  skill: (i) => String(i.name),
  ask_user: (i) => String(i.question),
  todo: () => "",
  exit_plan: () => "",
};

/** A tool call: one line while it runs, a short result after; Ctrl+O shows the whole output. */
export class ToolBlock implements Component {
  status: "running" | "done" | "error" = "running";
  output = "";
  display: Display | undefined;
  live = "";
  activity = "";
  constructor(
    readonly name: string,
    readonly input: Record<string, unknown>,
    private readonly expanded: () => boolean,
  ) {}

  invalidate(): void {}

  render(width: number): string[] {
    const dot = this.status === "running" ? theme.warning("●") : this.status === "error" ? theme.error("●") : theme.success("●");
    const summary = (SUMMARY[this.name] ?? ((i) => JSON.stringify(i)))(this.input);
    const lines = [truncateToWidth(` ${dot} ${theme.bold(this.name)} ${theme.muted(summary)}`, width)];
    const body: string[] = [];
    const limit = this.expanded() ? Number.POSITIVE_INFINITY : this.status === "error" ? 8 : 4;
    if (this.status === "running") {
      const tail = (this.activity || this.live).trimEnd().split("\n").slice(-4);
      if (tail.join("").trim()) body.push(...tail.map((l) => theme.dim(l)));
    } else if (this.display?.type === "diff") {
      const diff = this.display.diff.split("\n").filter((l) => l !== "");
      const shown = this.expanded() ? diff : diff.slice(0, 24);
      for (const line of shown) body.push(line.startsWith("+") ? theme.added(line) : line.startsWith("-") ? theme.removed(line) : line.startsWith("@@") ? theme.accent(line) : theme.dim(line));
      if (shown.length < diff.length) body.push(theme.dim(`… ${diff.length - shown.length} more lines (Ctrl+O)`));
    } else if (this.display?.type === "todos") {
      for (const todo of this.display.todos) body.push(todo.status === "completed" ? theme.dim(`☑ ${todo.content}`) : todo.status === "in_progress" ? theme.accent(`▶ ${todo.content}`) : `☐ ${todo.content}`);
    } else if (this.name !== "read" || this.status === "error" || this.expanded()) {
      const out = this.output.trimEnd().split("\n");
      const shown = out.slice(0, limit);
      body.push(...shown.map((l) => (this.status === "error" ? theme.error(l) : theme.dim(l))));
      if (shown.length < out.length) body.push(theme.dim(`… ${out.length - shown.length} more lines (Ctrl+O)`));
    } else body.push(theme.dim(`${this.output.split("\n").length} lines`));
    for (const line of body) for (const wrapped of this.expanded() ? wrapTextWithAnsi(line, width - 5) : [truncateToWidth(line, width - 5)]) lines.push(`   ${theme.dim("│")} ${wrapped}`);
    return lines;
  }
}

export class UserBlock implements Component {
  constructor(
    private readonly text: string,
    private readonly note = "",
  ) {}
  invalidate(): void {}
  render(width: number): string[] {
    const lines = this.text.split("\n").flatMap((l) => wrapTextWithAnsi(l, width - 4));
    return ["", ...lines.map((l, i) => theme.userBg(`${i === 0 ? theme.accent(" ❯ ") : "   "}${l}${" ".repeat(Math.max(0, width - 3 - visibleWidth(l)))}`)), ...(this.note ? [theme.dim(`   ${this.note}`)] : [])];
  }
}

export const assistantBlock = (text: string) => new Markdown(text, 1, 0, theme.markdown);
export const note = (text: string, color: (s: string) => string = theme.dim) => new Text(color(text), 1, 0);

/** The start screen at the top of the transcript. */
export class Banner implements Component {
  constructor(private readonly details: () => string[]) {}
  invalidate(): void {}
  render(width: number): string[] {
    return banner(width, this.details()).map((line) => truncateToWidth(line, width));
  }
}

/** The line under the editor: model, mode, context, cost. */
export class Footer implements Component {
  left = "";
  right = "";
  invalidate(): void {}
  render(width: number): string[] {
    const gap = Math.max(1, width - visibleWidth(this.left) - visibleWidth(this.right) - 2);
    return [truncateToWidth(` ${this.left}${" ".repeat(gap)}${this.right} `, width)];
  }
}

const WIDE = { minPrimaryColumnWidth: 24, maxPrimaryColumnWidth: 64 };

export type Choice = { value: string; label: string; description?: string };

/** A titled list of choices, with an optional body above (a command, a plan, a diff). */
export class ChoiceDialog extends Container {
  readonly list: SelectList;
  constructor(title: string, body: Component | undefined, choices: Choice[], done: (value: string | undefined) => void, maxVisible = 8) {
    super();
    this.addChild(new Text(theme.accent(theme.bold(title)), 1, 0));
    if (body) this.addChild(body);
    this.list = new SelectList(choices as SelectItem[], maxVisible, theme.select, WIDE);
    this.list.onSelect = (item) => done(item.value);
    this.list.onCancel = () => done(undefined);
    this.addChild(this.list);
    this.addChild(new Text(theme.dim("↑↓ choose · Enter confirm · Esc cancel"), 1, 0));
  }
  handleInput(data: string): void {
    this.list.handleInput(data);
  }
}

/** A list that narrows as you type (models, providers, sessions). */
export class FilterDialog extends Container {
  private readonly input = new Input({ prompt: theme.accent("› "), placeholder: "type to filter" });
  private list!: SelectList;
  focused = true;
  constructor(
    title: string,
    private readonly choices: Choice[],
    private readonly done: (value: string | undefined) => void,
  ) {
    super();
    this.addChild(new Text(theme.accent(theme.bold(title)), 1, 0));
    this.addChild(this.input);
    this.input.focused = true;
    this.input.onEscape = () => done(undefined);
    this.narrow();
  }
  /** Keeps the choices that contain every word typed, in their label or description. */
  private narrow(): void {
    const words = this.input.getValue().toLowerCase().split(/\s+/).filter(Boolean);
    const kept = this.choices.filter((c) => words.every((w) => `${c.label} ${c.description ?? ""}`.toLowerCase().includes(w)));
    if (this.list) this.removeChild(this.list);
    this.list = new SelectList((kept.length ? kept : [{ value: "", label: "(nothing matches)" }]) as SelectItem[], 10, theme.select, WIDE);
    this.list.onSelect = (item) => this.done(item.value || undefined);
    this.list.onCancel = () => this.done(undefined);
    this.addChild(this.list);
  }
  handleInput(data: string): void {
    // arrows, Enter and Esc go to the list; everything else edits the filter
    if (["up", "down", "pageUp", "pageDown", "enter", "escape"].some((key) => matchesKey(data, key as never))) return this.list.handleInput(data);
    this.input.handleInput(data);
    this.narrow();
  }
}

/** One line of free text (a key, a reason, an answer). */
export class TextDialog extends Container {
  private readonly input: Input;
  focused = true;
  constructor(title: string, placeholder: string, done: (value: string | undefined) => void) {
    super();
    this.addChild(new Text(theme.accent(theme.bold(title)), 1, 0));
    this.input = new Input({ prompt: theme.accent("› "), placeholder });
    this.input.focused = true;
    this.input.onSubmit = (value) => done(value.trim() || undefined);
    this.input.onEscape = () => done(undefined);
    this.addChild(this.input);
    this.addChild(new Text(theme.dim("Enter confirm · Esc cancel"), 1, 0));
  }
  handleInput(data: string): void {
    this.input.handleInput(data);
  }
}
