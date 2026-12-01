#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { MODES, type PermissionMode, VERSION } from "./core/config.ts";
import type { Effort } from "./providers/types.ts";

const HELP = `maxxing-code ${VERSION}: a coding agent for your terminal, with any API key.

Usage
  maxxing-code [options] [prompt]     start an interactive session
  maxxing-code -p "prompt"            answer once and exit (reads stdin too)
  maxxing-code -p --json "prompt"     same, as a stream of JSON events
  maxxing-code acp                    speak the Agent Client Protocol on stdio

Options
  -m, --model <provider/model>        model to use
      --mode <mode>                   default | accept-edits | plan | bypass
      --effort <level>                none | low | medium | high | max
  -c, --continue                      continue the last session of this folder
  -r, --resume <id>                   resume a session by id
      --allow <rule>, --deny <rule>   add a permission rule, e.g. "Bash(npm test:*)"
      --cwd <dir>                     work in another folder
      --verbose                       with -p: show tool calls on stderr
  -v, --version    -h, --help

Commands
  keys [list | set NAME | delete NAME]   API keys (stored in a private file)
  models [provider] [--refresh]          providers and models of the catalog
  sessions                               sessions of this folder
  export <id> [file.md]                  a session as Markdown
  mcp [list | add | remove | login]      MCP servers: add NAME URL, add NAME -- COMMAND ARGS…, login NAME
  doctor                                 check the installation
  update [check]                         install the latest version (check: only say if there is one)
`;

/** What was piped in. With a prompt already given, an open but silent stdin is not waited for. */
async function readStdin(wait: boolean): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  return new Promise((done) => {
    const finish = () => (process.stdin.pause(), done(Buffer.concat(chunks).toString("utf8").trim()));
    const timer = wait ? undefined : setTimeout(finish, 300);
    process.stdin.on("data", (chunk: Buffer) => (clearTimeout(timer), chunks.push(chunk)));
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      print: { type: "boolean", short: "p" },
      json: { type: "boolean" },
      model: { type: "string", short: "m" },
      mode: { type: "string" },
      effort: { type: "string" },
      continue: { type: "boolean", short: "c" },
      resume: { type: "string", short: "r" },
      allow: { type: "string", multiple: true },
      deny: { type: "string", multiple: true },
      cwd: { type: "string" },
      verbose: { type: "boolean" },
      refresh: { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.version) return console.log(VERSION), 0;
  if (values.help) return console.log(HELP), 0;
  if (values.mode && !MODES.includes(values.mode as PermissionMode)) throw new Error(`Unknown mode "${values.mode}". Modes: ${MODES.join(", ")}`);
  const cwd = resolve(values.cwd ?? process.cwd());
  if (values.cwd) process.chdir(cwd);
  const start = { cwd, model: values.model, mode: values.mode as PermissionMode | undefined, effort: values.effort as Effort | undefined, continue: values.continue, resume: values.resume, allow: values.allow, deny: values.deny };

  const [command, ...rest] = positionals;
  const commands = await import("./commands.ts");
  if (command && command in commands.COMMANDS && !values.print) return commands.COMMANDS[command]!(rest, { cwd, refresh: !!values.refresh, print: console.log });
  if (command === "acp") return (await import("./facades/acp.ts")).runAcp();

  const prompt = positionals.join(" ");
  if (values.print || values.json || !process.stdout.isTTY) {
    const piped = await readStdin(!prompt);
    const text = [prompt, piped].filter(Boolean).join("\n\n");
    if (!text) throw new Error("Nothing to do: give a prompt, as an argument or on stdin.");
    return (await import("./facades/print.ts")).runPrint({ ...start, prompt: text, json: values.json, verbose: values.verbose });
  }
  return (await import("./tui/app.ts")).runTui({ ...start, prompt: prompt || undefined });
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`maxxing-code: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
