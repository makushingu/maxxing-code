# Configuration

Everything lives in plain files. Nothing is required: without any of them, Maxxing Code asks what it needs.

## Files

| File | What |
|---|---|
| `~/.maxxing-code/settings.json` | your settings, for every project |
| `~/.maxxing-code/keys.json` | API keys you asked it to store (mode 0600) |
| `~/.maxxing-code/MAXXING.md` | your instructions, for every project |
| `~/.maxxing-code/skills/`, `commands/`, `agents/` | your skills, commands and sub-agent types |
| `~/.maxxing-code/sessions/`, `checkpoints/`, `tmp/` | sessions, undo data, full tool outputs |
| `~/.maxxing-code/catalog.json` | the model catalog, after `models --refresh` |
| `<project>/MAXXING.md` (also `CLAUDE.md`, `AGENTS.md`) | the project's instructions |
| `<project>/.maxxing/settings.json` | the project's settings, shared with the team |
| `<project>/.maxxing/settings.local.json` | the project's settings on this machine; keep it out of version control |
| `~/.maxxing-code/rules/` | the permission rules you accepted for a folder ("always allow", `/permissions`) |
| `<project>/.maxxing/skills/`, `commands/`, `agents/` | the project's skills, commands and sub-agent types |
| `<project>/.mcp.json` | the project's MCP servers |

`.claude/` is read wherever `.maxxing/` is. `MAXXING_CODE_HOME` moves `~/.maxxing-code` elsewhere.

## Settings

```json
{
  "model": "anthropic/claude-sonnet-4-5",
  "effort": "medium",
  "mode": "default",
  "theme": "harness",
  "sandbox": false,
  "permissions": { "allow": [], "ask": [], "deny": [] },
  "providers": { "local": { "protocol": "openai-chat", "baseURL": "http://localhost:11434/v1" } },
  "mcpServers": {}
}
```

| Setting | Values | See |
|---|---|---|
| `model` | `provider/model` | [Models](models.md) |
| `effort` | `none`, `low`, `medium`, `high`, `max` | [Models](models.md) |
| `mode` | `default`, `accept-edits`, `plan`, `bypass` | [Permissions](permissions.md) |
| `theme` | `harness`, `dark`, `light` | |
| `sandbox` | `true` runs commands in bubblewrap (Linux) | [Permissions](permissions.md) |
| `permissions` | `allow`, `ask`, `deny` rule lists | [Permissions](permissions.md) |
| `providers` | custom endpoints: `protocol`, `baseURL`, `apiKeyEnv`, `name` | [Models](models.md) |
| `mcpServers` | `command` + `args` + `env`, or `url` + `headers` | [MCP](mcp.md) |
| `trustedFolders` | folders whose MCP servers, custom tools and allow rules are used (written when you trust one; your settings only) | [MCP](mcp.md) |

Settings files are merged in this order, later ones winning: user, then for each folder from the root down to the
working directory `.claude/settings.json`, `.claude/settings.local.json`, `.maxxing/settings.json`,
`.maxxing/settings.local.json`. Permission lists add up instead of replacing each other. Command-line options win
over settings. From a `.claude` folder only the permission rules and the MCP servers are read: its model and its
other choices belong to another tool.

A project's settings files may set `model`, `smallModel`, `effort`, `theme`, `mode` (not `bypass`), `"sandbox": true`,
permission rules and MCP servers. Their allow rules and MCP servers wait until you trust the folder. `providers`,
`trustedFolders`, `bypass` and turning the sandbox off are read from your own settings only: a repository you open
must not choose where your keys go or what runs without asking.

## Environment variables

| Variable | |
|---|---|
| `<PROVIDER>_API_KEY` | the key of a provider (`maxxing-code models` shows the exact name for each) |
| `MAXXING_CODE_MODEL` | the model, over the `model` setting |
| `MAXXING_CODE_HOME` | the user folder (default `~/.maxxing-code`) |
| `BRAVE_API_KEY`, `TAVILY_API_KEY` | enables the `web_search` tool |
| `NO_COLOR` | no colors in the terminal |

Commands run by the agent get `MAXXING_CODE=1` in their environment.

## Privacy

Maxxing Code sends your conversation and the content of the files it reads to the model provider you chose, and
nothing to anyone else: no telemetry, no crash reports, no update check. The only other network calls are the ones
you ask for (`web_fetch`, `web_search`, MCP servers, `models --refresh`).
