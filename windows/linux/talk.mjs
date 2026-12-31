// A real conversation in the box, with a stand-in for the model and a made-up key; then the kernel is killed in the
// middle of one, and the next kernel ends what is left and goes on with the conversation. Only where the Claude tool is
// inside. `check.mjs` runs this as the kernel.
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const from = "/opt/studio/kernel/dist";
const { SessionManager } = await import(`${from}/sessions/index.js`);
const { Store } = await import(`${from}/store/index.js`);
const { projectBoxes } = await import(`${from}/fence/project-box.js`);
const { execWorkSync } = await import(`${from}/sessions/work-user.js`);
const DATA = "/home/studio/.loomwright-studio";
const WORK = "/home/studio-work/talk";
const KEY = "sk-ant-made-up";
const [mode, address] = process.argv.slice(2);
const work = (script) => execWorkSync("bash", ["-c", script], { encoding: "utf8", timeout: 20_000 }).trim();

const kernel = (url) => {
  const store = new Store({ dataDir: DATA });
  const { ANTHROPIC_API_KEY: _, ...base } = process.env;
  const provider = (id) => ({ id, account: "made-up", buildEnv: () => ({ ...base, ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url }), health: () => ({ status: "ok" }) });
  const baseEnv = { PATH: process.env.PATH, HOME: "/home/studio-work", USER: "studio-work", SHELL: "/bin/bash", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const projectBox = projectBoxes(store);
  return { store, manager: new SessionManager({ store, authProvider: provider("stand-in"), runAuthProvider: provider("stand-in-run"), projectBox, loomwrightPath: "/opt/check-plugin", baseEnv }) };
};
const ask = { agent: "tester", cwd: WORK, model: "claude-haiku-4-5", permissionMode: "default", policy: { allowedTools: [], allowedBashPrefixes: ["bash"] }, prompt: "go" };

if (mode === "first") {
  // The kernel that will be killed.
  await kernel(address).manager.startSession(ask);
  setInterval(() => {}, 1000);
} else {
  let failed = 0;
  const say = (good, what, more = "") => {
    if (!good) failed++;
    console.log(`${good ? "ok:" : "NOT OK:"} ${what}${good ? "" : `: ${String(more).replace(/\s+/g, " ").slice(0, 600)}`}`);
  };
  let [command, result, calls, key, seen] = ["", "", 0, "", 0];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      if (!req.url.includes("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end("{}");
      key = req.headers["x-api-key"];
      const messages = JSON.parse(body).messages;
      seen = messages.length;
      const last = messages.at(-1).content;
      const tool = Array.isArray(last) ? last.find((c) => c.type === "tool_result") : undefined;
      if (tool !== undefined) result = JSON.stringify(tool.content);
      const [block, delta, stop] = tool === undefined
        ? [{ type: "tool_use", id: `t${++calls}`, name: "Bash", input: {} }, { type: "input_json_delta", partial_json: JSON.stringify({ command }) }, "tool_use"]
        : [{ type: "text", text: "" }, { type: "text_delta", text: "finished" }, "end_turn"];
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of [
        { type: "message_start", message: { id: `m${++calls}`, type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: block },
        { type: "content_block_delta", index: 0, delta },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}`;
  const until = async (test, seconds) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) if (test()) return true;
    return false;
  };
  const running = (mark) => work(`pgrep -fc '^sleep ${mark}$' || true`) !== "0";

  writeFileSync(`${DATA}/check-secret`, "made-up-secret", { mode: 0o600 });
  work(`mkdir -p ${WORK} && cd ${WORK} && git init -q`);

  // The kernel, killed while its session works.
  command = "bash -c 'sleep 4444'";
  const first = spawn(process.execPath, ["/opt/talk.mjs", "first", url], { stdio: ["ignore", "inherit", "inherit"] });
  say(await until(() => running(4444), 60), "a session starts a command in its box");
  first.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 1500));
  say(running(4444), "a killed kernel leaves the box");
  const { store, manager } = kernel(url);
  const ended = await manager.reapOrphans();
  say(ended.length === 1 && ended[0].reason === "group_killed", "the next kernel knows it and ends it", JSON.stringify(ended));
  say(await until(() => !running(4444) && work("pgrep -c bwrap || true") === "0", 5), "nothing of it is left");

  command = `bash -c 'echo WORKS; id -un; echo x > made; cat ${DATA}/check-secret; env'`;
  const said = async (more) => {
    const s = await manager.startSession({ ...ask, ...more });
    return { id: s.id, done: await s.done };
  };
  const one = await said({});
  say(one.done === "completed" && result.includes("WORKS") && result.includes("studio-work"), "a whole conversation in the box", `${one.done} ${result}`);
  say(key === KEY && !result.includes(KEY), "its key reached the model and not its commands", result);
  say(!result.includes("made-up-secret"), "it can't read the kernel's folder", result);
  say(work(`stat -c %U ${WORK}/made`) === "studio-work", "its files are its user's");
  const before = seen;
  command = "bash -c 'echo AGAIN'";
  const two = await said({ continueFrom: one.id });
  say(two.done === "completed" && result.includes("AGAIN") && seen > before, "the conversation goes on in a new box, with what was said", `${two.done} ${before} ${seen} ${result}`);

  command = `bash -c 'echo RUNS; readlink /proc/self/ns/pid; pgrep -fc sleep; cat ${DATA}/check-secret; (setsid sleep 4555 >/dev/null 2>&1 &)'`;
  const run = await said({ agent: "lw-manager", authUse: "run" });
  say(run.done === "completed" && result.includes("RUNS") && !result.includes("made-up-secret"), "a Loomwright run's session talks in its project's box", `${run.done} ${result}`);
  say(running(4555), "what it left there runs on");
  command = "bash -c 'pgrep -fa 4555'";
  const next = await said({ agent: "lw-manager", authUse: "run", continueFrom: run.id });
  say(next.done === "completed" && result.includes("sleep 4555"), "and the next one of the project sees it, in the same conversation", `${next.done} ${result}`);
  work("pkill -9 -xf 'sleep 4555'; pkill -9 -f ' keeper$'; true");

  const unfenced = store.prepare("SELECT count(*) AS n FROM events WHERE kind = 'session_unfenced'").get().n;
  say(unfenced === 0, "each was in a box", unfenced);
  store.close();
  server.closeAllConnections();
  server.close();
  work(`rm -rf ${WORK} ~/.claude/boxed ~/.studio-projects`);
  execFileSync("rm", ["-f", `${DATA}/check-secret`]);
  execFileSync("rm", ["-rf", `${DATA}/project-boxes`]);
  console.log(failed === 0 ? "all as it should be" : `${failed} not as they should be`);
  process.exit(failed === 0 ? 0 : 1);
}
