// Tools that talk to the session rather than to the machine: the task list,
// sub-agents, questions to the user, skills and the plan.
import { existsSync, readFileSync } from "node:fs";
import type { MarkdownResource, Skill } from "../core/workspace.ts";
import { type Todo, type Tool, schema } from "./types.ts";

const none = (title: string) => () => ({ kind: "none" as const, rule: "", title });

export const todo: Tool<{ todos: Todo[] }> = {
  name: "todo",
  description:
    "Write the task list of the current work (it replaces the previous list). Use it for work with three steps or more: one item in_progress at a time, mark items completed as soon as they are done.",
  inputSchema: schema(
    {
      todos: {
        type: "array",
        items: { type: "object", properties: { content: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["content", "status"] },
      },
    },
    ["todos"],
  ),
  access: none("Update the task list"),
  async run(input, ctx) {
    if (!Array.isArray(input.todos)) return { output: "todos must be a list", isError: true };
    const todos = input.todos.map((t) => ({ content: String(t.content ?? ""), status: (["pending", "in_progress", "completed"].includes(t.status) ? t.status : "pending") as Todo["status"] }));
    ctx.setTodos(todos);
    const left = todos.filter((t) => t.status !== "completed").length;
    return { output: `Task list updated: ${todos.length - left} of ${todos.length} done.`, display: { type: "todos", todos } };
  },
};

export const askUser: Tool<{ question: string; options?: { label: string; description?: string }[]; multiple?: boolean }> = {
  name: "ask_user",
  description:
    "Ask the user a question when a decision is theirs to make and the work cannot continue well without it. Give 2 to 5 short options when you can; the user may also answer in their own words. Do not use it for things you can find out yourself.",
  inputSchema: schema(
    {
      question: { type: "string" },
      options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label"] } },
      multiple: { type: "boolean", description: "Several options may be chosen" },
    },
    ["question"],
  ),
  access: none("Ask the user"),
  async run(input, ctx) {
    const options = (Array.isArray(input.options) ? input.options : []).map((o) => (typeof o === "string" ? { label: o } : o)).filter((o) => o?.label);
    const answer = await ctx.host.askUser({ question: String(input.question ?? ""), options, multiple: !!input.multiple });
    if (answer === undefined) return { output: "The user is not available to answer (non-interactive run). Decide by yourself with the safest reasonable choice and say which one you took.", isError: true };
    return { output: `The user answered: ${answer}` };
  },
};

export const exitPlan: Tool<{ plan: string }> = {
  name: "exit_plan",
  description: "Only in plan mode: present the finished plan (Markdown: what will change, in which files, how it will be checked) for the user's approval. On approval the plan mode ends and you may start the work.",
  inputSchema: schema({ plan: { type: "string", description: "The plan, in Markdown" } }, ["plan"]),
  access: none("Present the plan"),
  async run(input, ctx) {
    const answer = await ctx.host.approvePlan(String(input.plan ?? ""));
    if (!answer.approved) return { output: `The user did not approve the plan.${answer.feedback ? ` Their feedback: ${answer.feedback}` : ""} Stay in plan mode and revise it.`, isError: true };
    ctx.setMode(answer.mode ?? "default");
    return { output: "The user approved the plan. Plan mode is off: carry the plan out now." };
  },
};

export function skillTool(skills: Skill[]): Tool<{ name: string }> {
  return {
    name: "skill",
    description: `Load a skill: instructions written for a kind of task. Load the matching one BEFORE starting such a task.\nAvailable skills:\n${skills.map((s) => `- ${s.name}: ${s.description.slice(0, 300)}`).join("\n")}`,
    inputSchema: schema({ name: { type: "string", enum: skills.map((s) => s.name) } }, ["name"]),
    parallel: true,
    access: none("Load a skill"),
    async run(input) {
      const skill = skills.find((s) => s.name === input.name);
      if (!skill || !existsSync(skill.path)) return { output: `Unknown skill: ${input.name}. Available: ${skills.map((s) => s.name).join(", ")}`, isError: true };
      return { output: `<skill name="${skill.name}" dir="${skill.dir}">\n${readFileSync(skill.path, "utf8")}\n</skill>\nFiles mentioned by the skill are relative to ${skill.dir}.` };
    },
  };
}

export function taskTool(agentTypes: MarkdownResource[]): Tool<{ description: string; prompt: string; agent_type?: string }> {
  const list = agentTypes.length ? `\nAgent types:\n${agentTypes.map((a) => `- ${a.name}: ${a.description.slice(0, 200)}`).join("\n")}` : "";
  return {
    name: "task",
    description: `Hand a self-contained piece of work to a sub-agent with its own context (a broad search, an investigation across many files, an independent change). It knows nothing of this conversation: write a complete prompt (goal, what is known, what to return). Only its final answer comes back. Several task calls in one response run in parallel.${list}`,
    inputSchema: schema(
      { description: { type: "string", description: "3 to 5 words" }, prompt: { type: "string", description: "The full task" }, agent_type: { type: "string", description: "Optional agent type" } },
      ["description", "prompt"],
    ),
    parallel: true,
    access: (input) => ({ kind: "other", rule: "Task", target: input.agent_type, title: `Sub-agent: ${input.description}` }),
    async run(input, ctx) {
      if (input.agent_type && !agentTypes.some((a) => a.name === input.agent_type)) return { output: `Unknown agent type: ${input.agent_type}`, isError: true };
      return { output: await ctx.runSubAgent({ description: String(input.description ?? ""), prompt: String(input.prompt ?? ""), agentType: input.agent_type }) };
    },
  };
}
