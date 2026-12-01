// Compaction: when the conversation nears the model's context window, the
// older part is replaced by a summary. The summary is prepared in the
// background before the limit is reached, so the turn does not wait for it.
import type { Message, Provider } from "../providers/types.ts";
import type { Entry } from "./session.ts";

export const KEEP_RECENT_TOKENS = 20_000;
/** Start preparing a summary at this share of the usable window, compact at the second. */
export const PREPARE_AT = 0.6;
export const COMPACT_AT = 0.85;

export function estimateTokens(messages: Message[]): number {
  let chars = 0;
  for (const message of messages)
    for (const block of message.content) {
      if (block.type === "text" || block.type === "thinking") chars += block.text.length;
      else if (block.type === "image") chars += 6000;
      else if (block.type === "tool_call") chars += JSON.stringify(block.input).length + block.name.length;
      else chars += block.output.length + (block.images?.length ?? 0) * 6000;
    }
  return Math.ceil(chars / 3.5);
}

/** Tokens left for the conversation once the answer and a safety margin are set aside. */
export const usableWindow = (context: number, maxOutput: number): number => Math.max(8_000, context - Math.min(maxOutput, 16_000) - 4_000);

/**
 * Where to cut: the id of the first entry kept. Recent entries worth about
 * `keep` tokens stay; the cut never separates a tool call from its result.
 */
export function pickCut(entries: Entry[], keep = KEEP_RECENT_TOKENS): string | null {
  let tokens = 0;
  let cut = -1;
  for (let i = entries.length - 1; i > 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "message") continue;
    tokens += estimateTokens([entry.message]);
    if (entry.message.role !== "tool") cut = i; // a user or assistant message may start the kept part
    if (tokens >= keep && cut > 0) break;
  }
  // nothing before the cut worth summarizing
  if (cut <= 0 || tokens < keep) return null;
  return entries[cut]!.id;
}

function transcript(messages: Message[]): string {
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text);
  const out: string[] = [];
  for (const message of messages)
    for (const block of message.content) {
      if (block.type === "text") out.push(`[${message.role}]\n${clip(block.text, 8000)}`);
      else if (block.type === "tool_call") out.push(`[tool call ${block.name}]\n${clip(JSON.stringify(block.input), 1500)}`);
      else if (block.type === "tool_result") out.push(`[tool result ${block.name}${block.isError ? " (error)" : ""}]\n${clip(block.output, 2000)}`);
      else if (block.type === "image") out.push(`[${message.role} attached an image]`);
    }
  return out.join("\n\n");
}

const SUMMARY_PROMPT = `You are summarizing a coding session so that work can continue from the summary alone. Write, in the language of the conversation:

1. Goal: what the user wants, with their exact constraints and preferences.
2. Done so far: the changes made, file by file (paths), and what was verified.
3. Key facts found: about the code base, commands that work, errors met and how they were solved.
4. Current state: what was in progress at the end, precisely.
5. Next steps: what remains, in order.

Keep file paths, function names, commands and error messages exact. Do not invent anything. No preamble.`;

export async function summarize(provider: Provider, model: string, messages: Message[], signal?: AbortSignal, instructions?: string): Promise<string> {
  let text = "";
  const content = `${SUMMARY_PROMPT}${instructions ? `\n\nAdditional instructions from the user: ${instructions}` : ""}\n\n<conversation>\n${transcript(messages)}\n</conversation>`;
  for await (const event of provider.stream({ model, system: "You write precise summaries of coding sessions.", messages: [{ role: "user", content: [{ type: "text", text: content }] }], tools: [], maxOutputTokens: 4000, signal }))
    if (event.type === "text") text += event.delta;
  if (!text.trim()) throw new Error("The model returned an empty summary.");
  return text.trim();
}
