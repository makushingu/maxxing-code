// Builds the single-file binaries. `bun scripts/build.ts` for this machine,
// `bun scripts/build.ts --all` for every supported platform.
import { mkdirSync, rmSync } from "node:fs";
import { $ } from "bun";

const TARGETS = ["bun-linux-x64", "bun-linux-arm64", "bun-darwin-x64", "bun-darwin-arm64"];
const all = process.argv.includes("--all");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
for (const target of all ? TARGETS : [undefined]) {
  const out = target ? `dist/maxxing-code-${target.replace("bun-", "")}` : "dist/maxxing-code";
  await $`bun build --compile --minify --sourcemap=none ${target ? [`--target=${target}`] : []} src/cli.ts --outfile ${out}`.quiet();
  console.log(`${out}  ${(Bun.file(out).size / 1_048_576).toFixed(0)} MB`);
}
