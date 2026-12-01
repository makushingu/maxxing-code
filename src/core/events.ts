// Everything the core tells a front end during a turn. The four front ends
// (terminal, -p, --json, acp) are consumers of this one stream.
import type { Message, Usage } from "../providers/types.ts";
import type { Display, Todo } from "../tools/types.ts";
import type { PermissionMode } from "./config.ts";

export type TurnEndReason = "done" | "interrupted" | "error" | "denied";

export type AgentEvent =
  | { type: "turn_start" }
  | { type: "user_message"; text: string; images: number; from: "prompt" | "steer" | "queue" }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "stream_reset" } // the call is retried: drop what it had streamed
  | { type: "assistant_message"; message: Message; usage: Usage; cost: number; model: string; contextTokens: number }
  | { type: "tool_start"; id: string; name: string; input: Record<string, unknown>; title: string }
  | { type: "tool_update"; id: string; output: string }
  | { type: "tool_end"; id: string; name: string; output: string; isError: boolean; display?: Display }
  | { type: "retry"; attempt: number; max: number; delayMs: number; message: string }
  | { type: "compaction_start" }
  | { type: "compaction_end"; tokensBefore: number; tokensAfter: number; error?: string }
  | { type: "todos"; todos: Todo[] }
  | { type: "mode"; mode: PermissionMode }
  | { type: "notice"; message: string }
  | { type: "subagent"; callId: string; event: AgentEvent }
  | { type: "turn_end"; reason: TurnEndReason; error?: string; usage: Usage; cost: number };
