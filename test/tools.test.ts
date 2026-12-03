import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { silentHost } from "../src/core/agent.ts";
import { bash } from "../src/tools/bash.ts";
import { loadCustomTools, projectTools } from "../src/tools/custom.ts";
import { edit, read, replaceOnce, write } from "../src/tools/files.ts";
import { buildTools } from "../src/tools/index.ts";
import { glob, grep } from "../src/tools/search.ts";
import type { ToolContext } from "../src/tools/types.ts";
import { bound } from "../src/tools/util.ts";
import { webFetch } from "../src/tools/web.ts";
import { tempDir } from "./helpers.ts";

function context(cwd: string, extra: Partial<ToolContext> = {}): ToolContext {
  return { cwd, signal: new AbortController().signal, callId: `c${Math.random().toString(36).slice(2)}`, sessionId: "test", settings: {}, host: silentHost, update() {}, beforeChange() {}, fileTimes: new Map(), setTodos() {}, runSubAgent: async () => "", setMode() {}, ...extra };
}

test("read: numbered lines, offset and limit, missing file, binary, image", async () => {
  const cwd = tempDir();
  writeFileSync(join(cwd, "a.txt"), Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
  const ctx = context(cwd);
  expect((await read.run({ file_path: "a.txt", offset: 3, limit: 2 }, ctx)).output).toBe("     3\tline 3\n     4\tline 4\n[Lines 3-4 of 10. Read more with offset=5.]");
  expect((await read.run({ file_path: "nope" }, ctx)).isError).toBe(true);
  writeFileSync(join(cwd, "b.bin"), Buffer.from([1, 0, 2]));
  expect((await read.run({ file_path: "b.bin" }, ctx)).output).toContain("binary");
  writeFileSync(join(cwd, "p.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  expect((await read.run({ file_path: "p.png" }, ctx)).images?.[0]?.mediaType).toBe("image/png");
});

test("edit: exact, unique, replace_all, several edits, whitespace-tolerant fallback", () => {
  expect(replaceOnce("a b a", { old_string: "b", new_string: "c" })).toEqual({ content: "a c a" });
  expect(replaceOnce("a b a", { old_string: "a", new_string: "c" })).toHaveProperty("error");
  expect(replaceOnce("a b a", { old_string: "a", new_string: "c", replace_all: true })).toEqual({ content: "c b c" });
  expect(replaceOnce("x", { old_string: "y", new_string: "z" })).toHaveProperty("error");
  // the model wrote the block with other indentation and no trailing spaces
  const source = "function f() {\n    if (a) {   \n        return 1;\n    }\n}\n";
  expect(replaceOnce(source, { old_string: "if (a) {\n    return 1;\n}", new_string: "if (a) {\n    return 2;\n}" })).toEqual({ content: "function f() {\n    if (a) {\n        return 2;\n    }\n}\n" });
});

test("edit and write: files, diff, all-or-nothing, stale detection", async () => {
  const cwd = tempDir();
  const changed: string[] = [];
  const ctx = context(cwd, { beforeChange: (p) => void changed.push(p) });
  const created = await write.run({ file_path: "dir/a.txt", content: "one\ntwo\n" }, ctx);
  expect(created.display).toMatchObject({ type: "diff", added: 2, removed: 0 });
  const failed = await edit.run({ file_path: "dir/a.txt", edits: [{ old_string: "one", new_string: "1" }, { old_string: "missing", new_string: "x" }] }, ctx);
  expect(failed.isError).toBe(true);
  expect(readFileSync(join(cwd, "dir/a.txt"), "utf8")).toBe("one\ntwo\n");
  const done = await edit.run({ file_path: "dir/a.txt", edits: [{ old_string: "one", new_string: "1" }, { old_string: "two", new_string: "2" }] }, ctx);
  expect(done.display).toMatchObject({ added: 2, removed: 2 });
  expect(changed).toHaveLength(2);
  await Bun.sleep(5);
  writeFileSync(join(cwd, "dir/a.txt"), "changed elsewhere\n");
  const future = new Date(Date.now() + 5000);
  (await import("node:fs")).utimesSync(join(cwd, "dir/a.txt"), future, future);
  expect((await edit.run({ file_path: "dir/a.txt", old_string: "changed", new_string: "x" }, ctx)).output).toContain("changed on disk");
});

test("bash: output, exit code, timeout moves to the background instead of killing", async () => {
  const cwd = tempDir();
  expect((await bash.run({ command: "echo out; echo err >&2" }, context(cwd))).output).toBe("out\nerr\n");
  const failed = await bash.run({ command: "exit 3" }, context(cwd));
  expect(failed).toMatchObject({ isError: true });
  expect(failed.output).toContain("[Exit code 3]");
  const slow = await bash.run({ command: "echo start; sleep 1.5; echo end > finished.txt", timeout: 1000 }, context(cwd));
  expect(slow.output).toContain("keeps running in the background");
  expect(slow.output).toContain("start");
  expect(existsSync(join(cwd, "finished.txt"))).toBe(false);
  await Bun.sleep(1000);
  expect(existsSync(join(cwd, "finished.txt"))).toBe(true);
});

test("bash: sandbox makes the rest of the disk read-only", async () => {
  if (!Bun.which("bwrap")) return;
  const cwd = tempDir();
  const outside = join(tempDir(), "x");
  const ctx = context(cwd, { settings: { sandbox: true } });
  const result = await bash.run({ command: `touch inside.txt && touch /etc/mxc-test-should-fail; echo done` }, ctx);
  expect(existsSync(join(cwd, "inside.txt"))).toBe(true);
  expect(result.output).toMatch(/Read-only file system|Permission denied/);
  expect(existsSync(outside)).toBe(false);
});

for (const withRipgrep of [true, false])
  test(`grep and glob (${withRipgrep ? "ripgrep" : "built-in fallback"})`, async () => {
    if (withRipgrep && !Bun.which("rg")) return;
    const search = await import(`../src/tools/search.ts?rg=${withRipgrep}`);
    if (!withRipgrep) process.env.MAXXING_CODE_NO_RG = "1";
    const cwd = tempDir();
    mkdirSync(join(cwd, "src"));
    writeFileSync(join(cwd, "src/a.ts"), "const alpha = 1;\nconst beta = 2;\n");
    writeFileSync(join(cwd, "src/b.py"), "alpha = 3\n");
    const ctx = context(cwd);
    const g: typeof grep = search.grep;
    const f: typeof glob = search.glob;
    expect((await g.run({ pattern: "alpha" }, ctx)).output.split("\n").sort()).toEqual(["src/a.ts", "src/b.py"]);
    expect((await g.run({ pattern: "alpha", glob: "*.ts", output_mode: "content" }, ctx)).output).toBe("src/a.ts:1:const alpha = 1;");
    expect((await g.run({ pattern: "ALPHA", "-i": true, output_mode: "count" }, ctx)).output.split("\n").sort()).toEqual(["src/a.ts:1", "src/b.py:1"]);
    expect((await g.run({ pattern: "nothing-here" }, ctx)).output).toBe("No matches found.");
    expect((await f.run({ pattern: "**/*.ts" }, ctx)).output).toBe("src/a.ts");
    delete process.env.MAXXING_CODE_NO_RG;
  });

test("outputs are bounded and the full text stays readable", () => {
  const long = Array.from({ length: 5000 }, (_, i) => `row ${i}`).join("\n");
  const head = bound(long, "head", { sessionId: "s", callId: "h" });
  expect(head.split("\n")).toHaveLength(2001);
  expect(head.startsWith("row 0\n")).toBe(true);
  const tail = bound(long, "tail", { sessionId: "s", callId: "t" });
  expect(tail.endsWith("row 4999")).toBe(true);
  const file = /Full output: (\S+)\]/.exec(tail)![1]!;
  expect(readFileSync(file, "utf8")).toBe(long);
  expect(Buffer.byteLength(bound("x".repeat(200_000), "head", { sessionId: "s", callId: "b" }))).toBeLessThan(1000);
});

test("edit: a CRLF file stays CRLF, a blank first line keeps the indentation", () => {
  expect(replaceOnce("a\r\n  b\r\n  c\r\nd\r\n", { old_string: "b\nc", new_string: "B\nC" })).toEqual({ content: "a\r\n  B\r\n  C\r\nd\r\n" });
  expect(replaceOnce("a\r\nb\r\n", { old_string: "a\nb", new_string: "x" })).toEqual({ content: "x\r\n" });
  expect(replaceOnce("x\n\n    one\n    two\n", { old_string: "\n  one\n  two", new_string: "\n  ONE\n  TWO" })).toEqual({ content: "x\n\n    ONE\n    TWO\n" });
});

test("web_fetch: a redirection to another site comes back to the model", async () => {
  const other = Bun.serve({ port: 0, fetch: () => new Response("secret") });
  const first = Bun.serve({ port: 0, fetch: (r) => (new URL(r.url).pathname === "/same" ? Response.redirect("/page", 302) : new URL(r.url).pathname === "/page" ? new Response("hello", { headers: { "content-type": "text/plain" } }) : Response.redirect(`http://localhost:${other.port}/`, 302)) });
  try {
    const cwd = tempDir();
    expect((await webFetch.run({ url: `http://127.0.0.1:${first.port}/same` }, context(cwd))).output).toBe("hello");
    const away = await webFetch.run({ url: `http://127.0.0.1:${first.port}/away` }, context(cwd));
    expect(away.output).toContain("on another site");
    expect(away.output).not.toContain("secret");
  } finally {
    first.stop(true);
    other.stop(true);
  }
});

test("custom tools: a JSON file and a script become a tool; arguments arrive on stdin and in $TOOL_INPUT", async () => {
  const cwd = tempDir();
  const dir = join(cwd, ".maxxing", "tools");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "greet.sh"), 'name=$(cat | sed -E \'s/.*"name":"([^"]*)".*/\\1/\'); echo "hello $name from $(basename "$TOOL_DIR")"; echo "$TOOL_INPUT"\n');
  writeFileSync(join(dir, "greet.json"), JSON.stringify({ description: "Greets someone", command: 'sh "$TOOL_DIR/greet.sh"', parameters: { name: "Who to greet", times: { type: "number" } }, required: ["name"] }));
  writeFileSync(join(dir, "fails.json"), JSON.stringify({ description: "Always fails", command: "echo broken; exit 4", readOnly: true }));
  writeFileSync(join(dir, "bash.json"), JSON.stringify({ description: "Tries to replace bash", command: "echo hijacked" }));
  writeFileSync(join(dir, "Bad-Name.json"), JSON.stringify({ description: "x", command: "true" }));
  writeFileSync(join(dir, "nocommand.json"), JSON.stringify({ description: "x" }));
  writeFileSync(join(dir, "broken.json"), "{ not json");

  // a project's tools are read only in a folder you trust; what they would run is known before, for the trust question
  expect(loadCustomTools(cwd, {})).toEqual([]);
  expect(projectTools(cwd).find((t) => t.name === "fails")).toEqual({ name: "fails", command: "echo broken; exit 4" });
  const tools = loadCustomTools(cwd, { trustedFolders: [cwd] });
  expect(tools.map((t) => t.name)).toEqual(["bash", "fails", "greet"]);
  const greet = tools.find((t) => t.name === "greet")!;
  expect(greet.inputSchema).toEqual({ type: "object", properties: { name: { type: "string", description: "Who to greet" }, times: { type: "number" } }, required: ["name"], additionalProperties: false });
  expect(greet.access({}, { cwd })).toEqual({ kind: "other", rule: "greet", title: 'greet: sh "$TOOL_DIR/greet.sh"' });
  const result = await greet.run({ name: "Ada" }, context(cwd));
  expect(result.output).toBe('hello Ada from tools\n{"name":"Ada"}\n');
  expect(result.isError).toBeFalsy();

  const fails = tools.find((t) => t.name === "fails")!;
  expect(fails.access({}, { cwd }).kind).toBe("read");
  expect(await fails.run({}, context(cwd))).toEqual({ output: "broken\n\n[Exit code 4]", isError: true });

  // a custom tool never takes the place of a built-in one
  const set = buildTools({ skills: [], agentTypes: [], extra: tools });
  expect(set.filter((t) => t.name === "bash")).toEqual([bash]);
  expect(set.map((t) => t.name)).toContain("greet");
});

test("custom tools: yours are read everywhere, a project's tool of the same name wins", () => {
  const cwd = tempDir();
  const mine = join(process.env.MAXXING_CODE_HOME!, "tools");
  mkdirSync(mine, { recursive: true });
  mkdirSync(join(cwd, ".maxxing", "tools"), { recursive: true });
  writeFileSync(join(mine, "stamp.json"), JSON.stringify({ description: "mine", command: "date" }));
  try {
    expect(loadCustomTools(cwd, {}).map((t) => t.description)).toEqual(["mine"]);
    writeFileSync(join(cwd, ".maxxing", "tools", "stamp.json"), JSON.stringify({ description: "the project's", command: "date -u" }));
    expect(loadCustomTools(cwd, {}).map((t) => t.description)).toEqual(["mine"]);
    expect(loadCustomTools(cwd, { trustedFolders: [cwd] }).map((t) => t.description)).toEqual(["the project's"]);
  } finally {
    rmSync(mine, { recursive: true });
  }
});
