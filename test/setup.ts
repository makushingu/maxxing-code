import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Tests never touch the real user folder.
process.env.MAXXING_CODE_HOME = mkdtempSync(join(tmpdir(), "mxc-home-"));
