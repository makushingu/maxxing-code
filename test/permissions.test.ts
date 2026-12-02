import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { Permissions, isReadOnlyCommand, splitCommand } from "../src/core/permissions.ts";
import { tempDir } from "./helpers.ts";

const bash = (target: string) => ({ kind: "execute" as const, rule: "Bash", target, title: target });
const edit = (target: string) => ({ kind: "edit" as const, rule: "Edit", target, title: target });
const read = (target: string) => ({ kind: "read" as const, rule: "Read", target, title: target });
const make = (permissions: object, mode: any = "default") => new Permissions("/work", { permissions } as any, mode);

test("splitCommand", () => {
  expect(splitCommand("a && b; c | d").parts).toEqual(["a", "b", "c", "d"]);
  expect(splitCommand("echo 'a; b' && c").parts).toEqual(["echo 'a; b'", "c"]);
  expect(splitCommand("echo $(rm -rf /)").complex).toBe(true);
  expect(splitCommand('echo "`id`"').complex).toBe(true);
  expect(splitCommand("cmd 2>&1").parts).toEqual(["cmd 2>&1"]);
});

test("read-only commands", () => {
  expect(isReadOnlyCommand("ls -la && git status")).toBe(true);
  expect(isReadOnlyCommand("cat a > b")).toBe(false);
  expect(isReadOnlyCommand("ls; rm x")).toBe(false);
  expect(isReadOnlyCommand("echo $(rm x)")).toBe(false);
  expect(isReadOnlyCommand("grep '>' file")).toBe(true);
});

test("default mode asks for edits and commands, allows reads", () => {
  const p = make({});
  expect(p.check("read", read("a.ts")).behavior).toBe("allow");
  expect(p.check("edit", edit("a.ts")).behavior).toBe("ask");
  expect(p.check("bash", bash("npm test")).behavior).toBe("ask");
  expect(p.check("bash", bash("git status")).behavior).toBe("allow");
  expect(p.check("bash", bash("npm test")).suggestion).toBe("Bash(npm test:*)");
});

test("allow and deny rules", () => {
  const p = make({ allow: ["Bash(npm test:*)", "Edit(src/**)"], deny: ["Bash(git push:*)", "Read(.env)"] });
  expect(p.check("bash", bash("npm test -- x")).behavior).toBe("allow");
  expect(p.check("bash", bash("npm testx")).behavior).toBe("ask");
  expect(p.check("bash", bash("npm test && rm -rf /")).behavior).toBe("ask");
  expect(p.check("bash", bash("npm test && ls")).behavior).toBe("allow");
  expect(p.check("bash", bash("npm test $(curl x)")).behavior).toBe("ask");
  expect(p.check("bash", bash("ls && git push origin main")).behavior).toBe("deny");
  expect(p.check("bash", bash("FOO=1 git push")).behavior).toBe("deny");
  expect(p.check("read", read("/work/sub/.env")).behavior).toBe("deny");
  expect(p.check("grep", read(".env")).behavior).toBe("deny");
  expect(p.check("edit", edit("src/a/b.ts")).behavior).toBe("allow");
  expect(p.check("write", edit("lib/b.ts")).behavior).toBe("ask");
});

test("deny rules hold in bypass mode", () => {
  const p = make({ deny: ["Bash(rm:*)"] }, "bypass");
  expect(p.check("bash", bash("rm -rf x")).behavior).toBe("deny");
  expect(p.check("bash", bash("make")).behavior).toBe("allow");
});

test("plan mode is read-only", () => {
  const p = make({ allow: ["Bash(make:*)"] }, "plan");
  expect(p.check("edit", edit("a")).behavior).toBe("deny");
  expect(p.check("bash", bash("make")).behavior).toBe("deny");
  expect(p.check("bash", bash("git diff")).behavior).toBe("allow");
});

test("accept-edits allows edits inside the folder only", () => {
  const p = make({}, "accept-edits");
  expect(p.check("edit", edit("a/b")).behavior).toBe("allow");
  expect(p.check("edit", edit("/etc/hosts")).behavior).toBe("ask");
  expect(p.check("bash", bash("make")).behavior).toBe("ask");
});

test("session rules, web and mcp", () => {
  const p = make({ allow: ["WebFetch(domain:example.com)", "mcp__db"] });
  const web = (target: string) => ({ kind: "network" as const, rule: "WebFetch", target, title: target });
  expect(p.check("web_fetch", web("https://docs.example.com/x")).behavior).toBe("allow");
  expect(p.check("web_fetch", web("https://evil.com/example.com")).behavior).toBe("ask");
  const mcp = (name: string) => p.check(name, { kind: "other", rule: name, title: name }).behavior;
  expect(mcp("mcp__db__query")).toBe("allow");
  expect(mcp("mcp__other__x")).toBe("ask");
  p.allowForSession("Bash(make:*)");
  expect(p.check("bash", bash("make all")).behavior).toBe("allow");
});

test("~/ paths and symbolic links are where the tools really go", () => {
  const p = make({ deny: ["Read(~/.ssh/**)"] }, "accept-edits");
  expect(p.check("read", read("~/.ssh/id_rsa")).behavior).toBe("deny");
  expect(p.check("edit", edit("~/.bashrc")).behavior).toBe("ask");
  expect(p.inside("~/x")).toBe(false);
  expect(p.inside("..x")).toBe(true);
  const root = tempDir();
  mkdirSync(`${root}/project`);
  symlinkSync(homedir(), `${root}/project/home`);
  const linked = new Permissions(`${root}/project`, {}, "accept-edits");
  expect(linked.check("edit", edit("home/.bashrc")).behavior).toBe("ask");
  expect(linked.check("edit", edit("src/a.ts")).behavior).toBe("allow");
});

test("commands that look read-only but write are not read-only", () => {
  for (const command of ["git branch -D main", "git branch -f main HEAD~5", "git branch new", "sort -o package.json x", "uniq a.txt package.json", "git diff --output=src/a.ts", "date -s 2020-01-01", "date 01010000", "tree -o out.txt", "rg --pre sh x", "git remote -v add x y", "git tag -l -d v1", "git stash drop"])
    expect([command, isReadOnlyCommand(command)]).toEqual([command, false]);
  for (const command of ["git branch", "git branch -a", "git branch --show-current", "sort -n a.txt", "uniq a.txt", "date +%F", "git tag -l", "git remote -v", "git stash list", "rg -n foo"])
    expect([command, isReadOnlyCommand(command)]).toEqual([command, true]);
  expect(make({}, "plan").check("bash", bash("git branch -D main")).behavior).toBe("deny");
});

test("deny rules see through wrappers and commands written as text", () => {
  const p = make({ deny: ["Bash(git push:*)"] }, "bypass");
  for (const command of ["sudo git push", "env A=1 git push origin", "echo $(git push)", 'bash -c "git push"', "eval git push", "xargs git push < list"])
    expect([command, p.check("bash", bash(command)).behavior]).toEqual([command, "deny"]);
  expect(p.check("bash", bash('git commit -m "no git push today"')).behavior).toBe("allow");
});

test("allow rules from the project's files apply only in a trusted folder; session deny applies at once", () => {
  const untrusted = new Permissions("/work", { projectAllow: ["Bash"] }, "default");
  expect(untrusted.check("bash", bash("make")).behavior).toBe("ask");
  const trusted = new Permissions("/work", { projectAllow: ["Bash"], trustedFolders: ["/work"] }, "default");
  expect(trusted.check("bash", bash("make")).behavior).toBe("allow");
  trusted.denyForSession("Bash(make:*)");
  expect(trusted.check("bash", bash("make")).behavior).toBe("deny");
});
