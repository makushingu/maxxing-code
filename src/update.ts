// `maxxing-code update`: replaces this binary with the latest release. It runs only when asked:
// nothing checks for a new version in the background.
import { REPO, VERSION } from "./core/config.ts";
import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";

const API = `https://api.github.com/repos/${REPO}`;

type Release = { tag_name: string; assets: { name: string; url: string }[] };

/** A GitHub token, only needed while the repository is private: the environment, then the GitHub CLI. */
function token(): string | undefined {
  const fromEnv = process.env.MAXXING_CODE_GITHUB_TOKEN ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  if (!Bun.which("gh")) return undefined;
  const out = Bun.spawnSync(["gh", "auth", "token"], { stderr: "ignore" });
  return out.exitCode === 0 ? out.stdout.toString().trim() || undefined : undefined;
}

const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) > (y![i] ?? 0);
  return false;
};

async function api(url: string, auth: string | undefined, accept: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: accept, "User-Agent": "maxxing-code" };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  // the file itself is served from another host: follow by hand so the token never goes there
  const response = await fetch(url, { headers, redirect: "manual" });
  const next = response.headers.get("location");
  return response.status >= 300 && response.status < 400 && next ? fetch(next) : response;
}

export async function update(args: string[], print: (text: string) => void): Promise<number> {
  const checkOnly = args[0] === "check";
  const auth = token();
  const response = await api(`${API}/releases/latest`, auth, "application/vnd.github+json");
  if (!response.ok) {
    const why = response.status === 404 && !auth ? "the repository is private and no GitHub token was found (sign in with `gh auth login`, or set GH_TOKEN)" : `GitHub answered ${response.status}`;
    print(`Could not read the latest release: ${why}.`);
    return 1;
  }
  const release = (await response.json()) as Release;
  const latest = release.tag_name.replace(/^v/, "");
  if (!newer(latest, VERSION)) {
    print(`maxxing-code ${VERSION} is the latest version.`);
    return 0;
  }
  if (checkOnly) {
    print(`maxxing-code ${latest} is available (this is ${VERSION}). Install it with: maxxing-code update`);
    return 0;
  }
  const target = process.execPath;
  if (/[\\/]bun(\.exe)?$/.test(target)) {
    print(`Version ${latest} is available. This copy runs from the source: update it with git.`);
    return 1;
  }
  if (target.includes("node_modules")) {
    print(`Version ${latest} is available. This copy was installed with npm: npm install -g maxxing-code@latest`);
    return 1;
  }
  const file = `maxxing-code-${process.platform}-${process.arch}`;
  const packed = release.assets.find((a) => a.name === `${file}.gz`);
  const asset = packed ?? release.assets.find((a) => a.name === file);
  const sums = release.assets.find((a) => a.name === "checksums.txt");
  if (!asset || !sums) {
    print(`Release ${latest} has no binary for this system (${file}).`);
    return 1;
  }
  print(`Downloading maxxing-code ${latest}...`);
  const [binary, list] = await Promise.all([api(asset.url, auth, "application/octet-stream"), api(sums.url, auth, "application/octet-stream")]);
  if (!binary.ok || !list.ok) {
    print(`Download failed (${binary.ok ? list.status : binary.status}). Nothing changed.`);
    return 1;
  }
  const downloaded = new Uint8Array(await binary.arrayBuffer());
  const bytes = packed ? Bun.gunzipSync(downloaded) : downloaded;
  const expected = (await list.text()).split("\n").find((line) => line.endsWith(` ${file}`))?.split(" ")[0];
  const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (!expected || expected !== actual) {
    print("Checksum mismatch: the download is not what was published. Nothing changed.");
    return 1;
  }
  const fresh = `${target}.new`;
  try {
    writeFileSync(fresh, bytes);
    chmodSync(fresh, 0o755);
    if (process.platform === "darwin" && Bun.which("codesign") && Bun.spawnSync(["codesign", "-v", fresh], { stderr: "ignore" }).exitCode !== 0)
      Bun.spawnSync(["codesign", "--force", "--sign", "-", fresh], { stderr: "ignore" });
    renameSync(fresh, target); // the running program keeps its old file until it exits
  } catch (error) {
    rmSync(fresh, { force: true });
    print(`Could not replace ${target}: ${error instanceof Error ? error.message : error}. Nothing changed.`);
    return 1;
  }
  print(`Updated: maxxing-code ${VERSION} -> ${latest} (${target})`);
  return 0;
}
