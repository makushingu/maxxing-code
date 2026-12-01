import type { MarkdownResource, Skill } from "../core/workspace.ts";
import { bash } from "./bash.ts";
import { edit, read, write } from "./files.ts";
import { glob, grep } from "./search.ts";
import { askUser, exitPlan, skillTool, taskTool, todo } from "./session.ts";
import type { Tool } from "./types.ts";
import { searchKeyName, webFetch, webSearch } from "./web.ts";

export type ToolSetOptions = { skills: Skill[]; agentTypes: MarkdownResource[]; subAgent?: boolean; extra?: Tool[]; only?: string[] };

/** The tools of a session. A sub-agent gets no task, ask_user or exit_plan. */
export function buildTools(options: ToolSetOptions): Tool[] {
  const tools: Tool[] = [read, write, edit, bash, grep, glob, webFetch];
  if (searchKeyName()) tools.push(webSearch);
  tools.push(todo);
  if (options.skills.length) tools.push(skillTool(options.skills));
  if (!options.subAgent) tools.push(taskTool(options.agentTypes), askUser, exitPlan);
  tools.push(...(options.extra ?? []));
  return options.only ? tools.filter((t) => options.only!.includes(t.name)) : tools;
}
