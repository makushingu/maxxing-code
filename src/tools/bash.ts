import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { home } from "../core/config.ts";
import { type Tool, type ToolContext, type ToolResult, schema } from "./types.ts";
import { bound } from "./util.ts";

const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

/** Wraps a command in bubblewrap: the whole disk read-only, the working folder and /tmp writable. */
export function sandboxArgs(command: string, cwd: string): string[] {
  return ["bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", cwd, cwd, "--bind", "/tmp", "/tmp", "--die-with-parent", "--chdir", cwd, "bash", "-c", command];
}

export const bash: Tool<{ command: string; timeout?: number; run_in_background?: boolean; description?: string }> = {
  name: "bash",
  description:
    "Run a shell command (bash) in the working directory and return its output (stdout and stderr together). Default timeout 120 s (max 600 s, in milliseconds): a command still running at the timeout is NOT killed, it keeps running in the background and its output goes to a log file you can read later. Set run_in_background for servers and watchers. Prefer the read, grep, glob and edit tools over cat, grep, find and sed.",
  inputSchema: schema(
    {
      command: { type: "string", description: "The command to run" },
      timeout: { type: "number", description: "Milliseconds before the command moves to the background (default 120000)" },
      run_in_background: { type: "boolean", description: "Start the command and return at once" },
      description: { type: "string", description: "What the command does, in a few words" },
    },
    ["command"],
  ),
  access: (input) => ({ kind: "execute", rule: "Bash", target: String(input.command ?? ""), title: String(input.command ?? "") }),
  run: (input, ctx) => runShell(String(input.command ?? ""), input, ctx),
};

/** Runs a shell command the way the `bash` tool does (timeout to the background, bounded output, sandbox). Custom tools add what they get on stdin and their environment. */
export function runShell(command: string, input: { timeout?: number; run_in_background?: boolean; stdin?: string; env?: Record<string, string> }, ctx: ToolContext): Promise<ToolResult> {
  if (!command.trim()) return Promise.resolve({ output: "command is empty", isError: true });
  const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Number(input.timeout) || DEFAULT_TIMEOUT));
  const where = { sessionId: ctx.sessionId, callId: ctx.callId };
  const argv = ctx.settings.sandbox ? sandboxArgs(command, ctx.cwd) : ["bash", "-c", command];
  const started = Date.now();

  return new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd: ctx.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, MAXXING_CODE: "1", CI: process.env.CI ?? "true", GIT_TERMINAL_PROMPT: "0", ...input.env } });
    child.stdin.on("error", () => {}).end(input.stdin ?? "");
    let output = "";
    let log: ReturnType<typeof createWriteStream> | undefined;
    let logPath = "";
    let settled = false;
    let lastUpdate = 0;
    const onData = (chunk: Buffer) => {
      if (log) return void log.write(chunk);
      output += chunk.toString("utf8");
      if (output.length > 4_000_000) output = output.slice(-2_000_000);
      if (Date.now() - lastUpdate > 100) {
        lastUpdate = Date.now();
        ctx.update(output.slice(-4000));
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch {}
      }, 2000).unref();
    };
    const finish = (text: string, isError = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      resolve({ output: bound(text, "tail", where), isError });
    };
    const toBackground = (why: string) => {
      const dir = join(home(), "tmp", ctx.sessionId);
      mkdirSync(dir, { recursive: true });
      logPath = join(dir, `bg-${child.pid}.log`);
      log = createWriteStream(logPath);
      log.write(output);
      child.unref();
      finish(`${why} It keeps running in the background (pid ${child.pid}). Its output is written to ${logPath}: read that file to follow it, stop it with \`kill ${child.pid}\`.${output ? `\n\nOutput so far:\n${output}` : ""}`);
    };
    const onAbort = () => {
      kill();
      finish(`${output}\n[Interrupted by the user after ${Math.round((Date.now() - started) / 1000)} s]`, true);
    };
    const timer = setTimeout(() => toBackground(`The command was still running after ${Math.round(timeout / 1000)} s.`), input.run_in_background ? 300 : timeout);
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => finish(`Could not start the command: ${error.message}`, true));
    child.on("close", (code, signal) => {
      log?.end(`\n[exit ${code ?? signal}]\n`);
      const status = signal ? `\n[Killed by signal ${signal}]` : code ? `\n[Exit code ${code}]` : "";
      finish((output || "(no output)") + status, !!signal || !!code);
    });
  });
}
