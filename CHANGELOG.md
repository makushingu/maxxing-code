# Changelog

What changed in each version, newest first. Versions follow [semantic versioning](https://semver.org); until 1.0,
a minor version may change a behavior. Each version is a tag (`v0.4.0`) and a
[release](https://github.com/makushingu/maxxing-code/releases) with its binaries.

## Unreleased

## 0.6.0 - 2026-12-04

- ACP: `session/fork` copies a session's conversation into a new session that goes its own way (for a side
  question or another try), in the same process or from disk.
- A new logo (`docs/assets/logo.svg`) and README banner.

## 0.5.1 - 2026-12-03

- Fix: a project that brings only custom tools now gets the question to trust the folder (before, its tools were
  never loaded in the terminal), and `-p` says when they were left out.
- Documentation: custom tools under ACP, README introduction. The unused logo file is gone.

## 0.5.0 - 2026-12-03

- Custom tools: a JSON file in `.maxxing/tools/` (or `~/.maxxing-code/tools/`) that names a command becomes a tool
  of the agent. Arguments arrive as JSON on standard input, the output is the result; any language. They ask
  before running unless marked `readOnly`, "always allow" works by name, and a project's tools are read only in a
  trusted folder. See [Extending](docs/extending.md#custom-tools).
- The start screen and the install script show the large letters alone again, without the mascot beside them.

## 0.4.1 - 2026-12-03

- A mascot: it stands beside the large letters on the start screen and in the install script (beside the name in a
  narrower terminal), and is the logo of the site.
- The site is [maxxing-code.com](https://maxxing-code.com), with the documentation. Install with
  `curl -fsSL https://maxxing-code.com/install | sh` (the same script; the site counts its downloads per day and
  country, nothing else).

## 0.4.0 - 2026-12-03

Security and fixes. **Update from any earlier version**: they are affected by the first point.

- A repository could run a command on your machine as soon as Maxxing Code started in it: its settings file could
  declare itself trusted (`"trustedFolders": [""]`), which started its MCP servers without asking. A project's
  settings files can now only make things stricter: `trustedFolders`, `providers` (where your keys are sent),
  `bypass` and turning the sandbox off are read from your own settings only, and the allow rules of a project's
  files apply once you have trusted the folder (the trust question shows them).
- Rules you accept ("always allow", `/permissions`) are saved in `~/.maxxing-code/rules/`, not in the project;
  a deny rule added with `/permissions` applies at once.
- `~/` paths and symbolic links are checked where they really lead: a deny rule on `~/.ssh/**` held only for
  absolute paths, and accept-edits changed `~/.bashrc` without asking.
- Read-only commands no longer include the uses that write or run something else (`git branch -D`, `sort -o`,
  `uniq IN OUT`, `git diff --output`, `tree -o`, `date -s`, `rg --pre`…); they ran without asking, plan mode included.
- Deny rules see through `sudo`, `env`, `$(...)`, `bash -c` and `eval`.
- `/undo` also restores the files a sub-agent changed, and binary files byte for byte. A turn's cost and usage
  include its sub-agents (`-p --json`).
- `edit` keeps the CRLF line ends of a file; an `old_string` starting with a blank line keeps the indentation.
- Going back (`/fork`, `/undo`) brings back the task list of that branch.
- `web_fetch` follows redirections on the same site only; one to another site comes back to the model, so the
  next fetch is checked by the rules.
- Shift+Tab cycles default, accept-edits and plan: `bypass` takes `/mode bypass`.
- ACP: `/undo` and `/compact` wait for the running turn; sessions and their MCP servers are closed when the client
  leaves.
- Removed: reading the context size from an Ollama server. `/connect` asks for the context size of a custom
  endpoint instead, whatever the server.

## 0.3.0 - 2026-12-01

- Local models: the real context size is read from Ollama, with a warning when it is too small (its default of
  4,096 tokens cuts the instructions); a tool call written as text is run as a call; small contexts get shorter
  tool descriptions; `/connect` on a saved endpoint reads its models again.
- A model that repeats the same tool call gets a note at the third time and is stopped at the tenth.
- Claude models through OpenRouter use prompt caching.
- Releases carry compressed binaries: the install script and `maxxing-code update` download half as much.
- Removed: the HTML export of sessions (Markdown stays) and the two-row logo of narrow terminals.
- Inside: one table for the terminal commands, one place where the model changes, `keys` and `doctor` shared
  between the terminal and the shell, version and repository address written once.

## 0.2.1 - 2026-12-01

- System prompt: says what Maxxing Code is and where its source and documentation are, and has a short section on
  each tool and on how to call tools, written to hold with small and local models too.

## 0.2.0 - 2026-12-01

- `/connect`: add a provider from the terminal, or **Custom API**: any address and key (a local model, a gateway).
  The models are read from the server; `models` and `context` describe an endpoint of your own in the settings.
- Ctrl+V pastes the image of the clipboard; a dropped image file with spaces in its name is attached too.
- The messages you typed are kept between launches (arrow up).
- `maxxing-code mcp add | list | remove`, and `mcp login | logout` for servers that ask for a sign-in (OAuth).
  Addresses ending in `/sse` use the older SSE transport.
- A model that writes a tool call as text instead of making it is reported.

## 0.1.3 - 2026-12-01

- `maxxing-code update` installs the latest release in place (checksum verified); `update check` only reports.
  It runs only when asked.

## 0.1.2 - 2026-12-01

- The chosen model is kept: a `model` written by another tool in a `.claude/settings.json` (the one in the home
  folder included) no longer replaces it, and `/new` keeps the model picked with `/model`.

## 0.1.1 - 2026-12-01

- Start screen: large shaded letters in the terminal interface and in the install script, with a compact form for
  narrow terminals. `NO_COLOR` is respected.

## 0.1.0 - 2026-12-01

First version.

- Core: streaming agent loop, parallel tool calls, steer and queue while it works, clean interruption, three
  attempts on passing errors, compaction prepared in the background, bounded tool outputs.
- Providers: Anthropic Messages, OpenAI Chat Completions (and every compatible endpoint), OpenAI Responses, Gemini.
  Embedded model catalog (models.dev) with context sizes and prices; cost per call and per session.
- Tools: `read`, `write`, `edit`, `bash`, `grep`, `glob`, `web_fetch`, `web_search`, `todo`, `task`, `ask_user`,
  `skill`, `exit_plan`, and MCP tools (stdio and HTTP).
- Permissions: modes `default`, `accept-edits`, `plan`, `bypass`; allow / deny / ask rules; optional bubblewrap
  sandbox for commands on Linux.
- Instruction files: `MAXXING.md`, compatible with `CLAUDE.md` and `AGENTS.md`, `@imports`, skills, custom
  commands, sub-agent types, `.mcp.json`.
- Sessions: JSONL tree files, resume, fork, undo of file changes, export to Markdown and HTML.
- Front ends: interactive terminal, `-p`, `--json`, `acp`.
