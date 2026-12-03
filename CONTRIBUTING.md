# Contributing

Bug reports, ideas and pull requests are welcome.

## Before you write code

- **A bug**: open an issue with the version (`maxxing-code --version`), the provider and model, and the smallest
  way to reproduce it. `maxxing-code doctor` output helps.
- **A feature**: open an issue first. The project stays small on purpose, and the answer may be "this belongs in
  a skill, a command or an MCP server" rather than in the code.
- **A vulnerability**: not in a public issue, see [SECURITY.md](SECURITY.md).

## Set up

You need [Bun](https://bun.sh) 1.4 or later.

```sh
bun install
bun run dev          # run from source
bun test             # no network, no API key
bun run typecheck
bun run build        # dist/maxxing-code
```

Read [docs/architecture.md](docs/architecture.md) and [docs/decisions.md](docs/decisions.md) first: they say where
things go and why.

## What a pull request needs

- `bun test` and `bun run typecheck` pass; a fix comes with a test that failed before it.
- **The core stays small.** `src/core` holds the loop, sessions, compaction and permissions, and a test fails
  above 3,000 lines. What can live in a tool, a front end or a Markdown file does not go in the core.
- **It works with every provider.** No feature that only one provider can serve, unless it degrades cleanly.
- **Docs in the same commit.** A change the user can see updates `docs/` and adds a line to `CHANGELOG.md` under
  `## Unreleased`.
- **Dependencies**: as few as possible, permissive licenses only (MIT, Apache-2.0, BSD), listed in
  `THIRD_PARTY.md`.
- **No telemetry**, no background network call, nothing that runs without being asked.
- **Your own code.** Ideas from other agents are welcome, their code is not.

One subject per pull request, with a title that says what changes for the user.

## Releases

Versions follow [semantic versioning](https://semver.org); until 1.0, a minor version may change a behavior.
The version is written once, in `package.json`. A release is: the version bumped, `## Unreleased` renamed in
`CHANGELOG.md` with the date, `bun run build:all`, a tag `vX.Y.Z` and a GitHub release carrying the binaries,
their `.gz` and `checksums.txt`.

## License

By contributing, you agree that your contribution is released under the [MIT license](LICENSE).
