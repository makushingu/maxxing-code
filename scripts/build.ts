// Builds the single-file binaries.
//   bun scripts/build.ts          this machine only → dist/maxxing-code
//   bun scripts/build.ts --all    every platform → dist/maxxing-code-<os>-<arch>(.gz), dist/checksums.txt and the
//                                 npm packages under dist/npm (the launcher plus one package per platform)
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { $ } from "bun";
import manifest from "../package.json" with { type: "json" };

const TARGETS = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
const all = process.argv.includes("--all");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

const compile = async (out: string, target?: string) => {
  await $`bun build --compile --minify --sourcemap=none ${target ? [`--target=bun-${target}`] : []} src/cli.ts --outfile ${out}`.quiet();
  console.log(`${out}  ${(Bun.file(out).size / 1_048_576).toFixed(0)} MB`);
};

if (!all) await compile("dist/maxxing-code");
else {
  const sums: string[] = [];
  const { version, description, license } = manifest;
  const common = { version, license, repository: { type: "git", url: `git+https://github.com/${manifest.repository.replace("github:", "")}.git` } };
  for (const target of TARGETS) {
    const file = `maxxing-code-${target}`;
    await compile(`dist/${file}`, target);
    const bytes = new Uint8Array(await Bun.file(`dist/${file}`).arrayBuffer());
    sums.push(`${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}  ${file}`);
    writeFileSync(`dist/${file}.gz`, Bun.gzipSync(bytes)); // what the install script and the update command download
    const [os, cpu] = target.split("-");
    const dir = `dist/npm/${file}`;
    mkdirSync(dir, { recursive: true });
    cpSync(`dist/${file}`, `${dir}/maxxing-code`);
    chmodSync(`${dir}/maxxing-code`, 0o755);
    writeFileSync(`${dir}/package.json`, `${JSON.stringify({ name: file, description: `Maxxing Code binary for ${os} ${cpu}`, ...common, os: [os], cpu: [cpu], files: ["maxxing-code"] }, null, 2)}\n`);
  }
  writeFileSync("dist/checksums.txt", `${sums.join("\n")}\n`);
  const here = `dist/maxxing-code-${process.platform}-${process.arch}`;
  if (await Bun.file(here).exists()) cpSync(here, "dist/maxxing-code"); // the one of this machine, for tests and the bench
  const main = "dist/npm/maxxing-code";
  mkdirSync(`${main}/bin`, { recursive: true });
  cpSync("npm/maxxing-code.cjs", `${main}/bin/maxxing-code.cjs`);
  for (const doc of ["README.md", "LICENSE", "THIRD_PARTY.md"]) cpSync(doc, `${main}/${doc}`);
  writeFileSync(
    `${main}/package.json`,
    `${JSON.stringify({ name: "maxxing-code", description, ...common, bin: { "maxxing-code": "bin/maxxing-code.cjs" }, files: ["bin"], optionalDependencies: Object.fromEntries(TARGETS.map((t) => [`maxxing-code-${t}`, version])) }, null, 2)}\n`,
  );
  console.log("dist/checksums.txt, dist/npm/ (publish each platform package, then maxxing-code)");
}
