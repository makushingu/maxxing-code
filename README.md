<p align="center"><a href="https://maxxing-code.com"><img src="docs/assets/banner.jpg" alt="Maxxing Code: a coding agent for your terminal, with any API key" width="100%"></a></p>

# Maxxing Code

[![Release](https://img.shields.io/github/v/release/makushingu/maxxing-code)](https://github.com/makushingu/maxxing-code/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[maxxing-code.com](https://maxxing-code.com)** · [Documentation](https://maxxing-code.com/docs/getting-started) · [Changelog](https://maxxing-code.com/changelog)

An open source coding agent for your terminal, small enough to read and easy to make your own. It works with
**any API key**: Anthropic, OpenAI, Google Gemini, OpenRouter, or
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
- **Yours to extend, without a fork.** Add a tool with a JSON file and a script in any language; add skills,
  commands and sub-agent types as Markdown files. An update replaces the binary and never touches them.
- **Four ways to use it.** Interactive terminal, `-p` for scripts, `--json` for an event stream, and `acp` to plug
  it into an editor or another tool through the [Agent Client Protocol](https://agentclientprotocol.com).
- **Nothing leaves your machine** except the calls to the model provider you chose. No telemetry, no silent update.
- **A small core.** The agent loop, sessions, compaction and permissions fit in under 3,000 lines you can read.

## Install

```sh
curl -fsSL https://maxxing-code.com/install | sh
```

Linux and macOS (x64 and arm64). On Windows, use WSL. The script checks the checksum of what it downloads and
installs to `~/.local/bin`. Later, `maxxing-code update` installs the latest release; nothing updates by itself.

From source, with [Bun](https://bun.sh): `bun install && bun run build` gives `dist/maxxing-code`.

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

Young and moving fast: used daily by its authors, expect rough edges. Versions follow
[semantic versioning](https://semver.org); until 1.0, a minor version may change a behavior, and the
[changelog](CHANGELOG.md) says so. Not there yet: subscription logins (API keys only), LSP, plugins and hooks,
native Windows, a desktop app, an npm package.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Built on the shoulders of open libraries: see [THIRD_PARTY.md](THIRD_PARTY.md).
