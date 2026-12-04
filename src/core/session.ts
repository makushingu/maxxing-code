// A session is one JSONL file: a header line, then entries that form a tree
// (id / parentId). The conversation is the path from the current leaf up to
// the root. Branching and compaction never rewrite the file: they append.
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, Usage } from "../providers/types.ts";
import { ensureDir, home } from "./config.ts";

export type Entry = { id: string; parentId: string | null; ts: number } & (
  | { type: "message"; message: Message; usage?: Usage; cost?: number; model?: string; interrupted?: boolean }
  | { type: "compaction"; summary: string; firstKeptId: string | null; tokensBefore: number }
  | { type: "leaf"; target: string | null } // moves the current leaf (branch, undo)
  | { type: "meta"; key: string; value: unknown }
);
export type Header = { type: "session"; version: 1; id: string; cwd: string; createdAt: number; parentSession?: string };
type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "id" | "parentId" | "ts"> : never) : never;

export const newId = (): string => crypto.randomUUID().replace(/-/g, "").slice(0, 12);
export const sessionsRoot = () => join(home(), "sessions");
const slug = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "root";
export const sessionDir = (cwd: string) => join(sessionsRoot(), slug(cwd));

export type SessionSummary = { id: string; path: string; cwd: string; createdAt: number; updatedAt: number; title: string; messages: number };

export class Session {
  readonly entries = new Map<string, Entry>();
  leaf: string | null = null;
  private constructor(
    readonly header: Header,
    readonly path: string | undefined,
  ) {}

  get id() {
    return this.header.id;
  }

  /** `persist: false` keeps the session in memory (sub-agents, tests). */
  static create(cwd: string, options: { persist?: boolean; parentSession?: string } = {}): Session {
    const header: Header = { type: "session", version: 1, id: `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${newId()}`, cwd, createdAt: Date.now(), parentSession: options.parentSession };
    const path = options.persist === false ? undefined : join(ensureDir(sessionDir(cwd)), `${header.id}.jsonl`);
    return new Session(header, path);
  }

  static open(path: string): Session {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
    let header: Header | undefined;
    const parsed: Entry[] = [];
    for (const line of lines) {
      try {
        const value = JSON.parse(line);
        if (value.type === "session") header = value;
        else if (value.id) parsed.push(value);
      } catch {
        // a torn last line (crash while writing) is ignored: the file stays usable
      }
    }
    if (!header) throw new Error(`Not a session file: ${path}`);
    const session = new Session(header, path);
    for (const entry of parsed) session.apply(entry);
    return session;
  }

  private apply(entry: Entry): void {
    this.entries.set(entry.id, entry);
    this.leaf = entry.type === "leaf" ? entry.target : entry.id;
  }

  append(entry: NewEntry): Entry {
    const full = { ...entry, id: newId(), parentId: this.leaf, ts: Date.now() } as Entry;
    if (this.path) {
      if (!existsSync(this.path)) writeFileSync(this.path, `${JSON.stringify(this.header)}\n`);
      appendFileSync(this.path, `${JSON.stringify(full)}\n`);
    }
    this.apply(full);
    return full;
  }

  /** Entries from the root to the current leaf (or to `from`). */
  branch(from: string | null = this.leaf): Entry[] {
    const out: Entry[] = [];
    for (let id = from; id; ) {
      const entry = this.entries.get(id);
      if (!entry) break;
      if (entry.type !== "leaf") out.unshift(entry);
      id = entry.parentId;
    }
    return out;
  }

  /** A new session file holding this session's current branch; the copy then goes its own way (ACP `session/fork`). */
  fork(cwd: string = this.header.cwd): Session {
    const copy = Session.create(cwd, { parentSession: this.id });
    const entries = this.branch();
    if (copy.path) writeFileSync(copy.path, `${[copy.header, ...entries].map((e) => JSON.stringify(e)).join("\n")}\n`);
    for (const entry of entries) copy.apply(entry);
    return copy;
  }

  /** Continue from an earlier entry: what came after stays in the file as another branch. */
  moveTo(target: string | null): void {
    this.append({ type: "leaf", target });
  }

  /**
   * What is sent to the model: after the last compaction, its summary followed
   * by the entries kept; otherwise every message of the branch.
   */
  context(): { messages: Message[]; entries: Entry[] } {
    const branch = this.branch();
    let start = 0;
    let summary: string | undefined;
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (entry.type !== "compaction") continue;
      summary = entry.summary;
      const kept = entry.firstKeptId ? branch.findIndex((e) => e.id === entry.firstKeptId) : -1;
      start = kept >= 0 ? kept : i + 1;
      break;
    }
    const entries = branch.slice(start).filter((e) => e.type === "message");
    const messages = entries.map((e) => (e as Extract<Entry, { type: "message" }>).message);
    if (summary !== undefined)
      messages.unshift({ role: "user", content: [{ type: "text", text: `<summary>\nThe conversation so far was compacted. Summary of what came before:\n\n${summary}\n</summary>` }] });
    return { messages, entries };
  }

  /** The last value of a meta entry on the current branch (`everywhere`: in the whole file, e.g. the title). */
  meta<T>(key: string, everywhere = false): T | undefined {
    let value: T | undefined;
    for (const entry of everywhere ? this.entries.values() : this.branch()) if (entry.type === "meta" && entry.key === key) value = entry.value as T;
    return value;
  }

  totals(): { cost: number; usage: Usage } {
    const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    let cost = 0;
    const count = (part: { cost?: number; usage?: Usage }) => {
      cost += part.cost ?? 0;
      if (part.usage) for (const key of Object.keys(usage) as (keyof Usage)[]) usage[key] += part.usage[key] ?? 0;
    };
    for (const entry of this.entries.values()) {
      if (entry.type === "message") count(entry);
      else if (entry.type === "meta" && entry.key === "subagent") count(entry.value as { cost?: number; usage?: Usage }); // what sub-agents spent
    }
    return { cost, usage };
  }

  title(): string {
    const named = this.meta<string>("title", true);
    if (named) return named;
    for (const entry of this.branch())
      if (entry.type === "message" && entry.message.role === "user") {
        const text = entry.message.content.find((b) => b.type === "text");
        if (text?.type === "text" && !text.text.startsWith("<")) return text.text.replace(/\s+/g, " ").slice(0, 80);
      }
    return "(empty)";
  }
}

/** Sessions of a folder (or of every folder), most recent first. */
export function listSessions(cwd?: string): SessionSummary[] {
  const dirs = cwd ? [sessionDir(cwd)] : existsSync(sessionsRoot()) ? readdirSync(sessionsRoot()).map((d) => join(sessionsRoot(), d)) : [];
  const out: SessionSummary[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".jsonl")) continue;
      const path = join(dir, file);
      try {
        const session = Session.open(path);
        out.push({ id: session.id, path, cwd: session.header.cwd, createdAt: session.header.createdAt, updatedAt: statSync(path).mtimeMs, title: session.title(), messages: session.context().entries.length });
      } catch {
        // unreadable file: skipped
      }
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function findSession(idOrPrefix: string, cwd?: string): SessionSummary | undefined {
  const all = listSessions(cwd);
  return all.find((s) => s.id === idOrPrefix) ?? all.find((s) => s.id.includes(idOrPrefix)) ?? (cwd ? findSession(idOrPrefix) : undefined);
}
