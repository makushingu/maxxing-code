# Maxxing Code

A coding agent for your terminal that works with **any API key**: Anthropic, OpenAI, Google Gemini, OpenRouter, or
any OpenAI-compatible endpoint (Ollama, vLLM, LM Studio and about 300 hosted providers).

```
$ maxxing-code
 ❯ the tests of the cart module fail, find out why and fix it
 ● bash npm test
   │ FAIL  cart.test.ts > applies the discount
 ● read src/cart/pricing.ts
 ● edit src/cart/pricing.ts
   │ -  return subtotal * (1 - discount);
   │ +  return subtotal * (1 - discount / 100);
 ● bash npm test
 The discount was read as a fraction instead of a percentage (src/cart/pricing.ts:14). Fixed; the 42 tests pass.
```

- **One binary, any model.** No runtime to install. Pick the model per session; prices and context sizes come from
  an embedded catalog, so the cost of a session is known to the cent.
- **Safe by default.** It asks before changing a file or running a command. Four modes (`default`, `accept-edits`,
  `plan`, `bypass`), and allow / deny rules that hold in every mode. A repository you open cannot loosen them.
- **Your project's instructions, as they are.** It reads `MAXXING.md`, and also `CLAUDE.md` and `AGENTS.md`, with
  `@imports`, skills, custom commands and `.mcp.json`. Nothing to convert.
- **Four ways to use it.** Interactive terminal, `-p` for scripts, `--json` for an event stream, and `acp` to plug
  it into an editor or another tool through the [Agent Client Protocol](https://agentclientprotocol.com).
- **Nothing leaves your machine** except the calls to the model provider you chose. No telemetry, no silent update.
- **A small core.** The agent loop, sessions, compaction and permissions fit in under 3,000 lines you can read.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/romainmaxxing/maxxing-code/main/scripts/install.sh | sh
```

Linux and macOS (x64 and arm64). On Windows, use WSL. An npm package will follow.

## Start

```sh
export OPENROUTER_API_KEY=...        # or ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY...
cd your-project
maxxing-code
```

Without a key in the environment, the first launch asks for a provider, a key (stored in a file only you can read)
and a model. Then type what you want done. `/help` lists the commands and the keys.

```sh
maxxing-code -p "explain what src/server.ts does"          # one answer, then exit
git diff | maxxing-code -p "review this diff"              # stdin is read too
maxxing-code -p --json --mode accept-edits "add a test"    # events as JSON lines
maxxing-code -c                                            # continue the last session of this folder
```

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | install, keys, first session, the keys of the keyboard |
| [Models and providers](docs/models.md) | choosing a model, custom endpoints, costs |
| [Instruction files](docs/instructions.md) | `MAXXING.md`, compatibility with `CLAUDE.md` and `AGENTS.md`, imports |
| [Permissions](docs/permissions.md) | modes, rules, the sandbox |
| [Tools](docs/tools.md) | what the agent can do, and its limits |
| [Sessions](docs/sessions.md) | resume, fork, undo, compaction, export |
| [Skills, commands, sub-agents](docs/extending.md) | teach it your workflows |
| [MCP](docs/mcp.md) | connect MCP servers |
| [Scripting](docs/scripting.md) | `-p`, `--json`, exit codes |
| [ACP](docs/acp.md) | use it from an editor or another program |
| [Configuration](docs/configuration.md) | every setting and file |
| [Architecture](docs/architecture.md) | how the code is organized, for contributors |

## Status

Version 0.1: young, used daily by its authors, expect rough edges. Not in this version: subscription logins (API
keys only), LSP, plugins and hooks, native Windows, a desktop app.

## License

[MIT](LICENSE). Built on the shoulders of open libraries: see [THIRD_PARTY.md](THIRD_PARTY.md).
