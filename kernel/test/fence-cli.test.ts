// D235 end to end, with nothing paid: the real session manager, the real Agent SDK and its bundled CLI, the real macOS
// fence, and a stand-in for the model that asks for one command. macOS only.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { macosFence } from "../src/fence/macos.js";
import { RunNotes } from "../src/fence/run-notes.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";
import { makePluginDir, stubProvider } from "./session-fakes.js";

const KEY = `sk-ant-api03-MADEUP${"x".repeat(80)}`;

describe.skipIf(process.platform !== "darwin")("a fenced session on the real CLI", () => {
  let root: string;
  let server: Server;
  let store: Store;
  let command = "";
  let seenKeys: Set<unknown>;
  let toolResult = "";
  let calls = 0;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync("/tmp/sfc-"));
    for (const d of ["home", "ws"]) mkdirSync(join(root, d));
    store = new Store({ dataDir: join(root, "data") });
    writeFileSync(join(root, "data", "token"), "MADEUP-SECRET");
    seenKeys = new Set();
    const send = (res: ServerResponse, block: object, delta: object, stop: string): void => {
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
    };
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString()));
      req.on("end", () => {
        if (!(req.url ?? "").includes("/v1/messages") || (req.url ?? "").includes("count_tokens")) return void res.writeHead(404).end("{}");
        seenKeys.add(req.headers["x-api-key"]);
        const last = (JSON.parse(body) as { messages: { content: unknown }[] }).messages.at(-1)?.content;
        const result = Array.isArray(last) ? (last as { type?: string; content?: unknown }[]).find((c) => c.type === "tool_result") : undefined;
        if (result === undefined) return send(res, { type: "tool_use", id: `t${++calls}`, name: "Bash", input: {} }, { type: "input_json_delta", partial_json: JSON.stringify({ command }) }, "tool_use");
        toolResult = JSON.stringify(result.content);
        send(res, { type: "text", text: "" }, { type: "text_delta", text: "finished" }, "end_turn");
      });
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("signs in, works, can't read the secret or its own key, and the owner hears about it", async () => {
    const script = join(root, "ws", "try.sh");
    writeFileSync(script, `echo WORKS; cat ${join(root, "data", "token")}; env; cat ${join(root, "data", "studio.db")}\n`);
    command = `bash ${script}`;
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const manager = new SessionManager(
      {
        store,
        authProvider: stubProvider({ buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url }) }),
        loomwrightPath: makePluginDir(root),
        baseEnv: { PATH: process.env.PATH, HOME: join(root, "home"), USER: process.env.USER, SHELL: "/bin/bash", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      },
      { homeDir: join(root, "home") },
    );
    const ask = { agent: "tester", cwd: join(root, "ws"), model: "claude-haiku-4-5", permissionMode: "default", policy: { allowedTools: [], allowedBashPrefixes: ["bash"] }, prompt: "go" } as const;
    const s = await manager.startSession(ask);
    expect(await s.done).toBe("completed");
    expect(await s.result).toBe("finished");
    expect([...seenKeys]).toEqual([KEY]);
    expect(toolResult).toContain("WORKS");
    expect(toolResult).toContain("Operation not permitted");
    expect(toolResult).not.toMatch(/MADEUP|SQLite/);
    await expect.poll(() => events(store, "session_fence_refused").length, { timeout: 8_000 }).toBe(1);
    expect(JSON.stringify(events(store, "session_fence_refused")[0]?.payload)).toContain("cat");

    // The CLI could write its own record of the conversation: a later session goes on from it, fenced again.
    command = "bash -c 'echo AGAIN'";
    const next = await manager.startSession({ ...ask, continueFrom: s.id });
    expect(await next.done).toBe("completed");
    expect(toolResult).toContain("AGAIN");
  }, 60_000);

  it("a Loomwright run is refused nothing, and what the fence would have refused is written down", async () => {
    command = `bash -c 'cat ${join(root, "data", "token")}; ps -p $$ >/dev/null && echo PS; sleep 3'`;
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const buildEnv = (base: Record<string, string | undefined>) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url });
    const runNotes = new RunNotes({ store, fence: macosFence(), homeDir: join(root, "home"), apiPort: () => undefined, now: () => new Date() });
    const manager = new SessionManager(
      {
        store,
        authProvider: stubProvider({ buildEnv }),
        runAuthProvider: { ...stubProvider({ buildEnv }), id: "run-stub" },
        runNotes,
        loomwrightPath: makePluginDir(root),
        baseEnv: { PATH: process.env.PATH, HOME: join(root, "home"), USER: process.env.USER, SHELL: "/bin/bash", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
      },
      { homeDir: join(root, "home") },
    );
    const s = await manager.startSession({ agent: "tester", cwd: join(root, "ws"), model: "claude-haiku-4-5", permissionMode: "default", policy: { allowedTools: [], allowedBashPrefixes: ["bash"] }, prompt: "go", authUse: "run" });
    expect(await s.done).toBe("completed");
    expect(toolResult).toMatch(/MADEUP-SECRET[^]*PS/);
    await new Promise((r) => setTimeout(r, 2_000));
    runNotes.stop();
    expect(events(store, "session_unfenced").at(-1)?.payload).toEqual({ reason: "loomwright_run", noted: true });
    expect(JSON.stringify(events(store, "session_fence_noted").map((e) => e.payload))).toContain("data/token");
  }, 60_000);
});
