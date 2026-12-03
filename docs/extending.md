# Skills, commands, sub-agents, custom tools

Four ways to make Maxxing Code yours, all plain files in the project (`.maxxing/`) or for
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

## Custom tools

A custom tool is a JSON file that names a command. The agent sees it like any built-in tool; when it calls it, the
command runs and what it prints is the result. Write the command in any language.

```
.maxxing/tools/customer.json
.maxxing/tools/customer.py
```

```json
{
  "description": "Look up a customer of the shop by e-mail: name, plan, last orders. Use before answering a question about an account.",
  "command": "python3 \"$TOOL_DIR/customer.py\"",
  "parameters": {
    "email": "The customer's e-mail address",
    "orders": { "type": "number", "description": "How many recent orders to return (default 5)" }
  },
  "required": ["email"],
  "readOnly": true
}
```

```python
import json, sys
args = json.load(sys.stdin)            # {"email": "ada@example.com"}
print(lookup(args["email"], args.get("orders", 5)))
```

| Field | Meaning |
|---|---|
| file name | the tool's name: lowercase letters, digits and `_`, starting with a letter (`customer.json` → `customer`) |
| `description` | what the tool does and when to use it: the model decides from this text. Required. |
| `command` | a shell command, run in the working directory. Required. |
| `parameters` | the arguments: a description (a string argument) or a JSON Schema property. Optional. |
| `required` | the arguments that must be given. Default: all of them. |
| `timeout` | milliseconds before the command moves to the background. Default 120000. |
| `readOnly` | `true` when the command changes nothing: it then runs without asking, in plan mode too. Default `false`. |

How the command is run:

- The arguments arrive as one JSON object on standard input, and in the `TOOL_INPUT` variable. `TOOL_DIR` is the
  folder of the tool file, so that the command finds its script wherever the agent works.
- Standard output and standard error together are the result. An exit code other than 0 marks it as an error.
- It runs like the `bash` tool: same timeout behavior, same output limits, inside the sandbox when it is on.

Permissions: a custom tool asks before it runs, like a command. "Always allow" adds a rule with the tool's name,
which you can also write yourself (`"allow": ["customer"]`, see [Permissions](permissions.md)). In plan mode it is
refused unless `readOnly` is true.

Where they live: `~/.maxxing-code/tools/` for every project, `.maxxing/tools/` for one project (it wins on a name
clash). **A project's tools are read only in a folder you trust**, like its MCP servers: cloning a repository never
gives it a tool. The terminal shows what they would run and asks once; `-p` says when they were left out. A file that is not valid is skipped, and a custom tool never replaces a built-in one. Tool files
are read when a session starts.

For a tool that keeps a connection open, or that someone already publishes, use an [MCP server](mcp.md) instead.

## Updates never undo your changes

Everything above, with instruction files, settings, rules and MCP servers, lives in your files, not in the program.
`maxxing-code update` replaces the binary and nothing else: there is nothing to merge and nothing to redo. If you
need a change these files cannot express, the source is small enough to read and change: start with
[Architecture](architecture.md).

