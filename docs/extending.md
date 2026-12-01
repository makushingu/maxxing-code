# Skills, commands, sub-agents

Three ways to teach Maxxing Code your workflows, all plain Markdown files in the project (`.maxxing/`) or for
every project (`~/.maxxing-code/`). The same files under `.claude/` are read too; `.maxxing/` wins on a name clash.

## Skills

A skill is a folder with a `SKILL.md`: instructions for one kind of task, loaded only when needed. The agent sees
the name and description of each skill; when a task matches, it loads the body with the `skill` tool.

```
.maxxing/skills/release/SKILL.md
.maxxing/skills/release/checklist.md      (any other file the skill refers to)
```

```markdown
---
name: release
description: Cut a release of this project (version bump, changelog, tag). Use when asked to release or publish.
---

1. Run `npm test`. Stop if anything fails.
2. Bump the version in package.json following semver…
3. Update CHANGELOG.md from `git log <last tag>..HEAD`…
```

The description decides when the skill is used: say what it does and when. `/skills` lists them.

## Custom commands

`.maxxing/commands/<name>.md` becomes `/<name>`: a prompt you reuse. `$ARGUMENTS` is replaced by what you type
after the command.

```markdown
---
description: Review the changes of a branch
---
Review the diff between main and $ARGUMENTS. Report bugs and risky changes only, most severe first, with file:line.
```

`/review feature/login` sends that prompt. Commands appear in the `/` completion and are offered to ACP clients.

## Sub-agent types

The `task` tool starts a sub-agent with its own context. By default it is a copy of the main agent. A file
`.maxxing/agents/<name>.md` defines a type with its own instructions, and optionally fewer tools or another model:

```markdown
---
name: explorer
description: Read-only search across the code base. Use for "where is…" and "how does… work" questions.
tools: read, grep, glob
model: openrouter/google/gemini-2.5-flash
---
You only search and read. Answer with the files and lines that matter, and a short explanation. Never propose edits.
```

The agent picks a type from its description. `/agents` lists them.
