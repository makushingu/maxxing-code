# Third-party software

Maxxing Code is written from scratch. It uses these libraries, bundled in the binary:

| Library | License | Used for |
|---|---|---|
| [@ai-sdk/anthropic, openai, google, openai-compatible, provider](https://github.com/vercel/ai) | Apache-2.0 | provider wire protocols, behind `src/providers/types.ts` |
| [@earendil-works/pi-tui](https://github.com/earendil-works/pi) | MIT | terminal rendering, editor, lists |
| [@agentclientprotocol/sdk](https://github.com/agentclientprotocol/typescript-sdk) | Apache-2.0 | the `acp` front end |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | MIT | MCP client |
| [node-html-markdown](https://github.com/crosstype/node-html-markdown) | MIT | web pages to Markdown |
| [diff](https://github.com/kpdecker/jsdiff) | BSD-3-Clause | diffs of edits |
| [marked](https://github.com/markedjs/marked) | MIT | Markdown in the terminal (through pi-tui) |
| [zod](https://github.com/colinhacks/zod) | MIT | required by the SDKs above |
| [Bun](https://bun.sh) | MIT | runtime embedded in the binary |

The model catalog (`src/catalog/catalog.json`) is a reduced copy of [models.dev](https://models.dev) (MIT).

The ideas behind the design owe a lot to Pi, OpenClaw, OpenCode and Claude Code; no code was copied from them.
