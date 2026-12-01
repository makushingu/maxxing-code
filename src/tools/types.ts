// The tool contract. Field names follow the ones Harness and Claude Code use
// (`file_path`, `command`, `content`…) so that nothing has to be translated.
import type { PermissionMode, Settings } from "../core/config.ts";
import type { Access } from "../core/permissions.ts";
import type { ImageBlock } from "../providers/types.ts";

export type Todo = { content: string; status: "pending" | "in_progress" | "completed" };

/** What a tool shows to people, next to the text the model gets. */
export type Display = { type: "diff"; path: string; diff: string; added: number; removed: number } | { type: "todos"; todos: Todo[] } | { type: "text"; text: string };

export type ToolResult = { output: string; isError?: boolean; images?: ImageBlock[]; display?: Display };

export type PermissionRequest = { toolName: string; callId: string; input: Record<string, unknown>; access: Access; suggestion?: string; reason: string; preview?: Display };
export type PermissionAnswer = { behavior: "allow" | "always" | "deny"; message?: string };
export type Question = { question: string; options: { label: string; description?: string }[]; multiple?: boolean };

/** The side of a front end (terminal, ACP client, nothing at all) the core may call during a turn. */
export interface Host {
  requestPermission(request: PermissionRequest): Promise<PermissionAnswer>;
  askUser(question: Question): Promise<string | undefined>;
  approvePlan(plan: string): Promise<{ approved: boolean; mode?: PermissionMode; feedback?: string }>;
}

export type SubAgentRequest = { description: string; prompt: string; agentType?: string };

export type ToolContext = {
  cwd: string;
  signal: AbortSignal;
  callId: string;
  sessionId: string;
  settings: Settings;
  host: Host;
  /** Live output while the tool runs (shell). */
  update(text: string): void;
  /** Called before a file is changed, so that the turn can be undone. */
  beforeChange(path: string): void;
  /** Remembers what was read, to detect files changed behind our back. */
  fileTimes: Map<string, number>;
  setTodos(todos: Todo[]): void;
  runSubAgent(request: SubAgentRequest): Promise<string>;
  setMode(mode: PermissionMode): void;
};

export interface Tool<I = any> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Safe to run next to other calls of the same model response. */
  parallel?: boolean;
  access(input: I, context: { cwd: string }): Access;
  run(input: I, context: ToolContext): Promise<ToolResult>;
}

export const schema = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
