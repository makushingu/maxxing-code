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

/** The same document as a standalone HTML page. */
export async function exportHtml(session: Session): Promise<string> {
  const { marked } = await import("marked");
  const title = session.title().replace(/[<&]/g, "");
  const css = "body{font:15px/1.6 system-ui,sans-serif;max-width:820px;margin:2rem auto;padding:0 1rem;color:#18181b}pre{background:#f4f4f5;padding:.8rem;border-radius:6px;overflow:auto;font-size:13px}code{font-family:ui-monospace,monospace}h2{color:#2563eb;font-size:1rem;margin-top:2rem}hr{border:0;border-top:1px solid #e4e4e7}";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body>${await marked.parse(exportMarkdown(session))}</body></html>\n`;
}
