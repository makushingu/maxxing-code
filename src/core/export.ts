import type { Session } from "./session.ts";

/** A session as a Markdown document: what was said, what was run. */
export function exportMarkdown(session: Session): string {
  const out = [`# ${session.title()}`, "", `Session ${session.id} · ${session.header.cwd} · ${new Date(session.header.createdAt).toISOString().slice(0, 16).replace("T", " ")}`, ""];
  for (const entry of session.branch()) {
    if (entry.type === "compaction") out.push("---", "", `*Earlier conversation compacted. Summary:*`, "", entry.summary, "", "---", "");
    if (entry.type !== "message") continue;
    for (const block of entry.message.content) {
      if (block.type === "text") out.push(entry.message.role === "user" ? `## User\n\n${block.text}` : block.text, "");
      else if (block.type === "image") out.push("*(image)*", "");
      else if (block.type === "tool_call") out.push(`**${block.name}** \`${JSON.stringify(block.input).slice(0, 300)}\``, "");
      else if (block.type === "tool_result") out.push("```", block.output.slice(0, 2000) + (block.output.length > 2000 ? "\n…" : ""), "```", "");
    }
  }
  const { cost, usage } = session.totals();
  out.push("---", "", `Tokens: ${usage.input + usage.cacheRead + usage.cacheWrite} in, ${usage.output} out · Cost: $${cost.toFixed(4)}`);
  return out.join("\n");
}
