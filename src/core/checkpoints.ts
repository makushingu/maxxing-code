// File checkpoints: the content of every file a turn changed, as it was before
// the turn, so that the turn can be undone. Stored next to the sessions.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home, readJson, writeJson } from "./config.ts";

export type Checkpoint = { entryId: string | null; files: Record<string, string | null> };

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
    this.current.files[path] = existsSync(path) ? readFileSync(path, "utf8") : null;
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
        writeFileSync(file, content);
      }
    }
    rmSync(path);
    this.count--;
    return { entryId: checkpoint.entryId, restored: Object.keys(checkpoint.files) };
  }
}
