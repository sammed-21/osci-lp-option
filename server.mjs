// Serves the prototype and runs the Claude agent. The API key stays here, never in the browser.
import http from "node:http";
import { readFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import AgentTools from "./agent-tools.js";

const PORT = Number(process.env.PORT) || 4173;
const FILES = { "/": ["index.html", "text/html"], "/model.js": ["model.js", "text/javascript"],
  "/agent-tools.js": ["agent-tools.js", "text/javascript"], "/snapshot.js": ["snapshot.js", "text/javascript"] };

const SYSTEM = `You are Oscillon's agent. The user provides liquidity to an ETH/USDC pool, and the price has moved outside their range, so their funds earn nothing. Decide whether they should sell one fully backed option on those funds or keep waiting.

Read the position, compare the offers, and stress-test the ones you are seriously considering. Then call propose exactly once with your decision. If it is rejected, choose something else.

The user's message says what they want. Respect it even when it is stricter than the numeric limits. Waiting is a good answer when no offer suits them. A higher premium usually means more risk, so do not simply pick the largest.

The reason you give is shown to the user before they approve. Write two or three short, plain sentences: why this fits what they asked for, and the main way it could go wrong, using dollar figures from the tools. Avoid options jargon. Never promise a profit.`;

const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const TOOLS = [
  { name: "get_position", description: "The user's idle position, the ETH price, and their hard limits.", input_schema: obj({}) },
  { name: "list_offers", description: "Every available option offer near the range, with premium after fees and any limits it breaks.", input_schema: obj({}) },
  { name: "stress_test", description: "Compare one offer with simply waiting, across a range of final ETH prices.", input_schema: obj({ offer_id: { type: "string" } }) },
  { name: "propose", description: "Submit the final recommendation for the user to approve. Use an empty offer_id when action is wait.",
    input_schema: obj({ action: { type: "string", enum: ["sell_option", "wait"] }, offer_id: { type: "string" }, reason: { type: "string" } }) },
].map((t) => ({ ...t, strict: true }));

async function runAgent(task, send) {
  const client = new Anthropic();
  const tools = AgentTools.createTools(task, (step) => send({ step }));
  const messages = [{ role: "user", content: task.goal || "Do what seems sensible for my idle position." }];
  for (let turn = 0; turn < 10 && !tools.proposal; turn++) {
    const res = await client.beta.messages.create({
      model: "claude-opus-5-6", max_tokens: 16000, output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      system: SYSTEM, tools: TOOLS, messages,
    });
    if (res.stop_reason !== "tool_use") break;
    messages.push({ role: "assistant", content: res.content });
    messages.push({ role: "user", content: res.content.filter((b) => b.type === "tool_use").map((b) => {
      const result = { type: "tool_result", tool_use_id: b.id };
      try {
        if (!TOOLS.some((t) => t.name === b.name)) throw new Error("Unknown tool");
        return { ...result, content: JSON.stringify(tools[b.name](b.input)) };
      } catch (e) { return { ...result, content: e.message, is_error: true }; }
    }) });
  }
  if (!tools.proposal) throw new Error("it stopped without a recommendation");
  send({ proposal: tools.proposal });
}

function explain(e) {
  if (e instanceof Anthropic.AuthenticationError) return "the API key was rejected";
  if (e instanceof Anthropic.RateLimitError) return "rate limited, try again shortly";
  if (e instanceof Anthropic.APIConnectionError) return "could not reach Claude";
  if (e instanceof Anthropic.APIError && e.status) return `Claude returned error ${e.status}`;
  if (/auth|api.?key|credential/i.test(e.message)) return "no API key set";
  return e.message;
}

http.createServer(async (req, res) => {
  // Local only: a JSON content type stops other websites from posting here and spending your key.
  if (req.method === "POST" && req.url === "/api/agent") {
    if (!/^application\/json/.test(req.headers["content-type"] || "")) return res.writeHead(415).end();
    let body = "";
    for await (const c of req) if ((body += c).length > 1e6) return res.writeHead(413).end();
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    const send = (m) => res.write(JSON.stringify(m) + "\n");
    try { await runAgent(JSON.parse(body), send); }
    catch (e) { console.error(e.message); send({ error: explain(e) }); }
    return res.end();
  }
  const f = FILES[req.url];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": f[1] + "; charset=utf-8" }).end(await readFile(new URL(f[0], import.meta.url)));
}).listen(PORT, "127.0.0.1", () => console.log(`Oscillon prototype: http://localhost:${PORT}`));
