# Security

Maxxing Code runs commands and changes files on your machine, so its permission system is the part we take most
seriously.

## Reporting a vulnerability

Please do not open a public issue. Use
[**Report a vulnerability**](https://github.com/makushingu/maxxing-code/security/advisories/new) (GitHub's private
reporting), with the version, what an attacker can do and how to reproduce it. You will get an answer within a few
days, and credit in the changelog if you want it.

What counts: anything that lets a repository, a web page, a tool result or an MCP server run a command, change a
file, read a secret or send data out without the user having allowed it; a way around a deny rule, plan mode or
the sandbox; a release binary that does not match its checksum.

What does not: what a model does after you allowed it (`bypass` mode, an "always allow" rule you accepted), and
the behavior of the model provider you chose.

## Supported versions

Only the latest release gets fixes: `maxxing-code update` installs it. Versions before 0.4.0 let a repository
start a command when opened; do not use them.

## How it is built

- It asks before changing a file or running a command, unless a rule or a mode you chose says otherwise.
- A repository can make the rules stricter, never looser: trust, providers, `bypass` and the sandbox switch are
  read from your own settings only.
- API keys are stored in a file only you can read, and sent only to the provider they belong to.
- No telemetry, no background update. The install script and `update` verify a SHA-256 checksum.

Details: [docs/permissions.md](docs/permissions.md).
