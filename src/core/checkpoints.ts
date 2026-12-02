// File checkpoints: the content of every file a turn changed, as it was before
// the turn, so that the turn can be undone. Stored next to the sessions.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home, readJson, writeJson } from "./config.ts";

/** A file as it was: its text, `{ base64 }` when it is not text (an image, a binary), or null when it did not exist. */
type Saved = string | { base64: string } | null;
export type Checkpoint = { entryId: string | null; files: Record<string, Saved> };

function snapshot(path: string): Saved {
  if (!existsSync(path)) return null;
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  return !bytes.includes(0) && Buffer.from(text, "utf8").equals(bytes) ? text : { base64: bytes.toString("base64") };
}

export class Checkpoints {
  private current: Checkpoint | undefined;
  private readonly dir: string | undefined;
  private count = 0;

  constructor(sessionId: string, persist: boolean) {
    if (!persist) return;
    this.dir = join(home(), "checkpoints", sessionId);
    if (existsSync(this.dir)) this.count = readdirSync(this.dir).length;
  }

  /** `entryId`: the leaf of the session before the turn started. */
  begin(entryId: string | null): void {
    this.current = { entryId, files: {} };
  }

  record(path: string): void {
    if (!this.current || path in this.current.files) return;
    this.current.files[path] = snapshot(path);
  }

  end(): void {
    const checkpoint = this.current;
    this.current = undefined;
    if (!checkpoint || !Object.keys(checkpoint.files).length || !this.dir) return;
    writeJson(join(this.dir, `${String(++this.count).padStart(5, "0")}.json`), checkpoint);
  }

  /** Restores the files of the last turn that changed some, and returns where the session should go back to. */
  undo(): { entryId: string | null; restored: string[] } | undefined {
    if (!this.dir || !this.count) return undefined;
    const path = join(this.dir, `${String(this.count).padStart(5, "0")}.json`);
    const checkpoint = readJson<Checkpoint>(path);
    if (!checkpoint) return undefined;
    for (const [file, content] of Object.entries(checkpoint.files)) {
      if (content === null) rmSync(file, { force: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, typeof content === "string" ? content : Buffer.from(content.base64, "base64"));
      }
    }
    rmSync(path);
    this.count--;
    return { entryId: checkpoint.entryId, restored: Object.keys(checkpoint.files) };
  }
}
