#!/usr/bin/env node
// Launcher of the npm package: runs the binary of this platform, installed as
// an optional dependency (maxxing-code-<os>-<arch>).
const { spawnSync } = require("node:child_process");
const name = `maxxing-code-${process.platform}-${process.arch}`;
let binary;
try {
  binary = require.resolve(`${name}/maxxing-code`);
} catch {
  console.error(`maxxing-code: no binary for ${process.platform} ${process.arch} (package ${name} is missing).`);
  console.error("Supported: linux and darwin, x64 and arm64. On Windows, use WSL.");
  process.exit(1);
}
const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" });
if (result.error) {
  console.error(`maxxing-code: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
