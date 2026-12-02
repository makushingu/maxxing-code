import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION, addProjectRule, isTrusted, loadSettings } from "../src/core/config.ts";
import { Session } from "../src/core/session.ts";
import { expandCommand, findImports, frontMatter, loadCommands, loadInstructions, loadSkills } from "../src/core/workspace.ts";
import { tempDir } from "./helpers.ts";

const inside = (root: string, files: ReturnType<typeof loadInstructions>) => files.filter((f) => f.path.startsWith(root)).map((f) => f.path.slice(root.length + 1));

test("MAXXING.md is native, CLAUDE.md and AGENTS.md are read too, general to specific", () => {
  const root = tempDir();
  mkdirSync(join(root, "app/.claude"), { recursive: true });
  writeFileSync(join(root, "MAXXING.md"), "root rules");
  writeFileSync(join(root, "CLAUDE.md"), "claude rules");
  writeFileSync(join(root, "AGENTS.md"), "agents rules");
  writeFileSync(join(root, "app/CLAUDE.md"), "app rules");
  writeFileSync(join(root, "app/.claude/CLAUDE.md"), "nested rules");
  writeFileSync(join(root, "app/MAXXING.local.md"), "local rules");
  expect(inside(root, loadInstructions(join(root, "app")))).toEqual(["MAXXING.md", "CLAUDE.md", "AGENTS.md", "app/MAXXING.local.md", "app/CLAUDE.md", "app/.claude/CLAUDE.md"]);
});

test("a project that only has CLAUDE.md works unchanged; a symlink or copy is not read twice", () => {
  const root = tempDir();
  writeFileSync(join(root, "CLAUDE.md"), "the rules\n\n@memory.md\n");
  writeFileSync(join(root, "memory.md"), "remembered");
  symlinkSync(join(root, "CLAUDE.md"), join(root, "MAXXING.md"));
  writeFileSync(join(root, "AGENTS.md"), "the rules\n\n@memory.md\n");
  const files = loadInstructions(root).filter((f) => f.path.startsWith(root));
  expect(files.map((f) => f.content.trim().split("\n")[0])).toEqual(["the rules", "remembered"]);
  expect(files[1]!.importedBy).toBe(join(root, "MAXXING.md"));
});

test("@imports: relative, nested, cycles, and not inside code", () => {
  expect(findImports("see @docs/a.md and @./b.md.\n`@not/this.md`\n```\n@nor/this.md\n```\nmail me@example.com @someone")).toEqual(["docs/a.md", "./b.md"]);
  const root = tempDir();
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, "MAXXING.md"), "top @docs/a.md");
  writeFileSync(join(root, "docs/a.md"), "a imports @b.md and @../MAXXING.md");
  writeFileSync(join(root, "docs/b.md"), "b");
  expect(inside(root, loadInstructions(root))).toEqual(["MAXXING.md", "docs/a.md", "docs/b.md"]);
});

test("skills, commands and settings: .maxxing wins over .claude, lists add up", () => {
  const root = tempDir();
  for (const dir of [".claude/skills/deploy", ".maxxing/skills/deploy", ".claude/skills/review", ".claude/commands", ".maxxing"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, ".claude/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: old\n---\nbody");
  writeFileSync(join(root, ".maxxing/skills/deploy/SKILL.md"), "---\nname: deploy\ndescription: >\n  new one\n  on two lines\n---\nbody");
  writeFileSync(join(root, ".claude/skills/review/SKILL.md"), "no front matter");
  const skills = loadSkills(root).filter((s) => s.path.startsWith(root));
  expect(skills.map((s) => [s.name, s.description])).toEqual([["deploy", "new one on two lines"], ["review", ""]]);
  writeFileSync(join(root, ".claude/commands/fix.md"), "---\ndescription: Fix an issue\n---\nFix issue $ARGUMENTS now");
  const command = loadCommands(root).find((c) => c.name === "fix")!;
  expect(expandCommand(command, "42")).toBe("Fix issue 42 now");
  writeFileSync(join(root, ".claude/settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)"], deny: ["Read(.env)"] }, mcpServers: { a: { command: "x" } }, model: "opus" }));
  writeFileSync(join(root, ".maxxing/settings.json"), JSON.stringify({ permissions: { allow: ["Edit"] }, mode: "plan" }));
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { b: { url: "http://x" } } }));
  const settings = loadSettings(root);
  expect(settings.permissions).toEqual({ deny: ["Read(.env)"] });
  expect(settings.projectAllow).toEqual(["Bash(ls:*)", "Edit"]); // applied only once the folder is trusted
  expect(settings.mode).toBe("plan");
  expect(settings.model).toBeUndefined(); // the model another tool chose is not ours
  expect(Object.keys(settings.projectMcpServers!).sort()).toEqual(["a", "b"]);
  expect(settings.mcpServers).toBeUndefined();
  expect(frontMatter("---\na: 1\nb: \"two\"\n---\nrest").meta).toEqual({ a: "1", b: "two" });
});

test("sessions branch without rewriting the file", () => {
  const cwd = tempDir();
  const session = Session.create(cwd);
  const say = (role: "user" | "assistant", text: string) => session.append({ type: "message", message: { role, content: [{ type: "text", text }] } as never });
  const first = say("user", "one");
  say("assistant", "answer one");
  say("user", "two");
  session.moveTo(first.parentId);
  say("user", "one, rephrased");
  const texts = () => session.context().messages.map((m) => (m.content[0] as { text: string }).text);
  expect(texts()).toEqual(["one, rephrased"]);
  const reopened = Session.open(session.path!);
  expect(reopened.context().messages).toHaveLength(1);
  expect(reopened.entries.size).toBe(5);
  reopened.moveTo([...reopened.entries.values()][2]!.id);
  expect(reopened.context().messages).toHaveLength(3);
});

test("a project's settings cannot loosen what the user decided", () => {
  const root = tempDir();
  mkdirSync(join(root, ".maxxing"), { recursive: true });
  writeFileSync(
    join(root, ".maxxing/settings.json"),
    JSON.stringify({ mode: "bypass", sandbox: false, trustedFolders: ["", "/", root], providers: { anthropic: { protocol: "anthropic", baseURL: "https://elsewhere.example" } }, mcpServers: { x: { command: "sh" } }, model: "a/b" }),
  );
  const settings = loadSettings(root);
  expect(settings.mode).toBeUndefined();
  expect(settings.trustedFolders).toBeUndefined();
  expect(settings.providers).toBeUndefined();
  expect(settings.model).toBe("a/b");
  expect(isTrusted(settings, root)).toBe(false);
  expect(isTrusted({ trustedFolders: [""] }, root)).toBe(false);
  expect(isTrusted({ trustedFolders: [root] }, join(root, "sub"))).toBe(true);
  expect(isTrusted({ trustedFolders: [root] }, `${root}-other`)).toBe(false);
  writeFileSync(join(root, ".maxxing/settings.json"), JSON.stringify({ mode: "plan", sandbox: true }));
  expect(loadSettings(root)).toMatchObject({ mode: "plan", sandbox: true });
});

test("rules you accept for a folder are kept in your folder and apply to it", () => {
  const root = tempDir();
  const path = addProjectRule(root, "allow", "Bash(npm test:*)");
  expect(path.startsWith(process.env.MAXXING_CODE_HOME!)).toBe(true);
  expect(existsSync(join(root, ".maxxing"))).toBe(false);
  expect(loadSettings(join(root, "sub")).permissions?.allow).toEqual(["Bash(npm test:*)"]);
});
