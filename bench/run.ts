// A small bench of coding tasks, the same for every agent and model, to know
// where we stand with numbers. Each task: a folder to start from, a prompt,
// and a script that says whether the result is right.
//
//   bun bench/run.ts --agent maxxing-code --model openrouter/<model> [--only task] [--runs 1]
//   bun bench/run.ts --agent opencode --model openrouter/<model>
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { agent: { type: "string", default: "maxxing-code" }, model: { type: "string" }, only: { type: "string" }, runs: { type: "string", default: "1" }, timeout: { type: "string", default: "300" }, bin: { type: "string" } } });
if (!values.model) throw new Error("--model is required");
const root = join(import.meta.dir, "tasks");
const ours = values.bin ?? join(import.meta.dir, "../dist/maxxing-code");

const AGENTS: Record<string, (prompt: string, model: string) => string[]> = {
  "maxxing-code": (prompt, model) => [ours, "-p", "--json", "--mode", "bypass", "--model", model, prompt],
  opencode: (prompt, model) => [values.bin ?? "opencode", "run", "--model", model, prompt],
};
const command = AGENTS[values.agent!];
if (!command) throw new Error(`Unknown agent ${values.agent}. Known: ${Object.keys(AGENTS).join(", ")}`);

type Row = { task: string; pass: boolean; seconds: number; steps?: number; tokens?: number; cost?: number; note?: string };
const rows: Row[] = [];
for (const task of readdirSync(root).sort()) {
  if (values.only && task !== values.only) continue;
  for (let run = 0; run < Number(values.runs); run++) {
    const dir = mkdtempSync(join(tmpdir(), `bench-${task}-`));
    cpSync(join(root, task, "setup"), dir, { recursive: true });
    const prompt = readFileSync(join(root, task, "prompt.md"), "utf8").trim();
    // OpenCode: same model for its side calls (titles), nothing asked, nothing shared
    if (values.agent === "opencode") writeFileSync(join(dir, "opencode.json"), JSON.stringify({ small_model: values.model, permission: { edit: "allow", bash: "allow" }, autoupdate: false, share: "disabled" }));
    const started = Date.now();
    const child = Bun.spawn(command(prompt, values.model), { cwd: dir, stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, PWD: dir, MAXXING_CODE_HOME: join(dir, ".bench-home") } }); // PWD too: some agents trust it over the real working directory
    const timer = setTimeout(() => child.kill(), Number(values.timeout) * 1000);
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    await child.exited;
    clearTimeout(timer);
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    const verify = Bun.spawnSync(["bash", join(root, task, "verify.sh")], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    const row: Row = { task, pass: verify.exitCode === 0, seconds };
    if (values.agent === "maxxing-code") {
      const events = out.split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
      const result = events.find((e) => e.type === "result");
      row.steps = events.filter((e) => e.type === "assistant_message").length;
      row.tokens = result ? result.usage.input + result.usage.output + result.usage.cacheRead + result.usage.cacheWrite : undefined;
      row.cost = result?.cost;
      if (result?.reason !== "done") row.note = result?.error ?? result?.reason ?? err.trim().split("\n").at(-1);
    } else if (child.exitCode !== 0) row.note = err.trim().split("\n").at(-1)?.slice(0, 120);
    rows.push(row);
    console.log(`${row.pass ? "PASS" : "FAIL"}  ${task.padEnd(14)} ${String(seconds).padStart(6)} s${row.steps !== undefined ? `  ${row.steps} calls  ${row.tokens ?? "?"} tokens` : ""}${row.note ? `  (${row.note})` : ""}  ${dir}`);
  }
}
const passed = rows.filter((r) => r.pass).length;
console.log(`\n${values.agent} with ${values.model}: ${passed}/${rows.length} passed, ${rows.reduce((s, r) => s + r.seconds, 0).toFixed(0)} s in total`);
const file = join(import.meta.dir, "results", `${new Date().toISOString().slice(0, 10)}-${values.agent}-${values.model.replace(/[^\w.-]+/g, "_")}.json`);
writeFileSync(file, `${JSON.stringify({ agent: values.agent, model: values.model, date: new Date().toISOString(), passed, total: rows.length, rows }, null, 2)}\n`);
