// A scripted OpenAI-compatible server (Chat Completions, streaming) for the
// end-to-end tests: what it answers depends on the last message.
//   "write <file>" → a write tool call, "run <cmd>" → a bash tool call,
//   "slow" → a long slow answer, after a tool result → a closing sentence,
//   anything else → a Markdown answer.
type Chat = { messages: { role: string; content: unknown; tool_calls?: unknown[] }[] };

const sse = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
const chunk = (delta: object, finish: string | null = null) => ({ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
const usage = { id: "mock", choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } };

function plan(body: Chat): { text?: string; tool?: { name: string; args: object }; delay?: number } {
  const last = body.messages.at(-1)!;
  const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  if (last.role === "tool") return { text: `Done. The tool said: ${content.split("\n")[0]!.slice(0, 80)}` };
  const write = /write (\S+)/.exec(content);
  if (write) return { tool: { name: "write", args: { file_path: write[1], content: "hello from the mock\n" } } };
  const run = /run (.+?)(\"|$)/.exec(content);
  if (run) return { tool: { name: "bash", args: { command: run[1] } } };
  if (content.includes("slow")) return { text: Array.from({ length: 200 }, (_, i) => `word${i}`).join(" "), delay: 50 };
  return { text: "# Answer\n\nThis is a **mock** answer with `code` and a list:\n\n- one\n- two\n" };
}

export function startMock(port = 0) {
  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { text, tool, delay } = plan((await request.json()) as Chat);
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const send = (data: unknown) => controller.enqueue(encoder.encode(sse(data)));
          try {
            if (text) {
              for (const piece of text.match(/.{1,6}/gs) ?? []) {
                send(chunk({ content: piece }));
                if (delay) await Bun.sleep(delay);
              }
              send(chunk({}, "stop"));
            } else if (tool) {
              send(chunk({ tool_calls: [{ index: 0, id: `call_${crypto.randomUUID().slice(0, 8)}`, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }));
              send(chunk({}, "tool_calls"));
            }
            send(usage);
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          } catch {
            // the client went away (interrupt)
          }
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) };
}

if (import.meta.main) console.log(startMock(Number(process.env.PORT ?? 4141)).url);
