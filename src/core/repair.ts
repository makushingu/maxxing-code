// Small and local models often write a tool call as text instead of making it.
// When the whole answer is such a call (or several), it is read back as real calls.
import type { ToolCallBlock } from "../providers/types.ts";

type Written = { name?: unknown; arguments?: unknown; parameters?: unknown };

export function writtenToolCalls(text: string, tools: string[]): ToolCallBlock[] {
  const tagged = [...text.matchAll(/<tool_call>([\s\S]*?)<\/tool_call>/g)].map((m) => m[1]!);
  const bodies = tagged.length ? tagged : [text.replace(/^\s*```\w*\s*|\s*```\s*$/g, "")];
  const calls: ToolCallBlock[] = [];
  for (const body of bodies) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return [];
    }
    for (const item of (Array.isArray(parsed) ? parsed : [parsed]) as Written[]) {
      const raw = item?.arguments ?? item?.parameters;
      const input = typeof raw === "string" ? safeJson(raw) : raw;
      if (typeof item?.name !== "string" || !tools.includes(item.name) || !input || typeof input !== "object") return [];
      calls.push({ type: "tool_call", id: `written-${Date.now().toString(36)}-${calls.length}`, name: item.name, input: input as Record<string, unknown> });
    }
  }
  return calls;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
