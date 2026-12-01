# Changelog

## 0.3.0

- Local models: the real context size is read from Ollama, with a warning when it is too small (its default of
  4,096 tokens cuts the instructions); a tool call written as text is run as a call; small contexts get shorter
  tool descriptions; `/connect` on a saved endpoint reads its models again.
- A model that repeats the same tool call gets a note at the third time and is stopped at the tenth.
- Claude models through OpenRouter use prompt caching.
- Releases carry compressed binaries: the install script and `maxxing-code update` download half as much.
- Removed: the HTML export of sessions (Markdown stays) and the two-row logo of narrow terminals.
- Inside: one table for the terminal commands, one place where the model changes, `keys` and `doctor` shared
  between the terminal and the shell, version and repository address written once.

## 0.2.1

- System prompt: says what Maxxing Code is and where its source and documentation are, and has a short section on
  each tool and on how to call tools, written to hold with small and local models too.

## 0.2.0

- `/connect`: add a provider from the terminal, or **Custom API**: any address and key (a local model, a gateway).
  The models are read from the server; `models` and `context` describe an endpoint of your own in the settings.
- Ctrl+V pastes the image of the clipboard; a dropped image file with spaces in its name is attached too.
- The messages you typed are kept between launches (arrow up).
- `maxxing-code mcp add | list | remove`, and `mcp login | logout` for servers that ask for a sign-in (OAuth).
  Addresses ending in `/sse` use the older SSE transport.
- A model that writes a tool call as text instead of making it is reported.

## 0.1.3

- `maxxing-code update` installs the latest release in place (checksum verified); `update check` only reports.
  It runs only when asked.

## 0.1.2

- The chosen model is kept: a `model` written by another tool in a `.claude/settings.json` (the one in the home
  folder included) no longer replaces it, and `/new` keeps the model picked with `/model`.

## 0.1.1

- Start screen: large shaded letters in the terminal interface and in the install script, with a compact form for
  narrow terminals. `NO_COLOR` is respected.

## 0.1.0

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
