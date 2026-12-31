// D327: does a resumed session's result include the use of a turn that was cut off (kill -9) before its result? A stub API on this
// Mac, so no account and no spend. node p29-usage-after-cut-turn.mjs
import { query } from "@anthropic-ai/claude-agent-sdk";
// SDK 0.3.284, 2026-12-31: no. One finished call, 23 cut off, one more: the result says 200 and 20, two calls. A finished turn is in it.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
let n = 0;
const send = (res, block, delta, stop) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const e of [{ type: "message_start", message: { id: `m${n}`, type: "message", role: "assistant", model: "claude-haiku-4-5", content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: block }, { type: "content_block_delta", index: 0, delta }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 10 } }, { type: "message_stop" }]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); res.end(); };
let mode = "tool";
const root = mkdtempSync("/tmp/p29-");
const srv = createServer((q, r) => { q.resume(); q.on("end", () => { if (!q.url.includes("/v1/messages") || q.url.includes("count_tokens")) return r.writeHead(404).end("{}"); n += 1; if (mode === "tool") return send(r, { type: "tool_use", id: `t${n}`, name: "Bash", input: {} }, { type: "input_json_delta", partial_json: JSON.stringify({ command: "true" }) }, "tool_use"); send(r, { type: "text", text: "" }, { type: "text_delta", text: "done" }, "end_turn"); }); });
await new Promise((o) => srv.listen(0, "127.0.0.1", o));
let child;
const run = async (prompt, resume, killAfter) => {
  let sid, result, seen = 0;
  try {
    for await (const m of query({ prompt, options: { ...(resume ? { resume } : {}), cwd: root, model: "claude-haiku-4-5", settingSources: [], permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true, env: { PATH: process.env.PATH, HOME: root, USER: "x", ANTHROPIC_API_KEY: "sk-ant-api03-MADEUP" + "x".repeat(80), ANTHROPIC_BASE_URL: `http://127.0.0.1:${srv.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" }, spawnClaudeCodeProcess: ({ command, args, cwd, env }) => (child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "ignore"] })) } })) {
      sid = m.session_id ?? sid;
      if (m.type === "assistant" && ++seen === killAfter) { await new Promise((o) => setTimeout(o, 1500)); child.kill("SIGKILL"); }
      if (m.type === "result") result = m.modelUsage;
    }
  } catch (e) { if (killAfter === undefined) console.log("error", String(e).slice(0, 200)); }
  return { sid, calls: n, in: Object.values(result ?? {}).map((u) => [u.inputTokens, u.outputTokens]) };
};
mode = "text"; const a = await run("one", undefined); console.log("turn 1", a.calls, a.in);
mode = "tool"; const b = await run("two", a.sid, 3); console.log("cut turn, calls so far", b.calls, b.in);
mode = "text"; const c = await run("three", a.sid); console.log("resumed", c.calls, c.in, "100 and 10 per call");
srv.closeAllConnections(); srv.close(); process.exit(0);
