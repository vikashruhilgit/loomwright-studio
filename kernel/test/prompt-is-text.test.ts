// D301 on the real session manager, the real Agent SDK and its bundled program, with a stand-in for the model on this computer that
// keeps each request: a session's prompt is only text. Every file here is made up.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { LOOKING_POLICY, READING_POLICY } from "../src/browser/looking.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { ONLY_THE_PROMPT } from "../src/sessions/kernel-env.js";
import type { SessionPicture } from "../src/sessions/prompt.js";
import { LAST_LINE, userMessage } from "../src/sessions/prompt.js";
import { Store } from "../src/store/index.js";
import { madeUpPng } from "./made-up-png.js";
import { makePluginDir, stubProvider } from "./session-fakes.js";

const KEY = `sk-ant-api03-MADEUP${"x".repeat(80)}`;
const INSIDE = "MADEUP-INSIDE-THE-FILE";
const WORDS = `Look at @note.txt and @"note.txt" and @~/note.txt and @folder/ please, or write to ann@shop.example.`;

let root: string;
let plugin: string;
let server: Server;
let store: Store;
let manager: SessionManager;
let requests: string[] = [];

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pit-")));
  plugin = makePluginDir(root);
  for (const d of ["home", "ws", "ws/folder"]) mkdirSync(join(root, d), { recursive: true });
  for (const file of ["home/note.txt", "ws/note.txt", "ws/folder/MADEUP-INSIDE-THE-FILE.txt"]) writeFileSync(join(root, file), INSIDE);
  mkdirSync(join(plugin, "commands"), { recursive: true });
  mkdirSync(join(plugin, "skills", "made-up"), { recursive: true });
  writeFileSync(join(plugin, "commands", "made-up-command.md"), "---\ndescription: made up\n---\nTHE-COMMAND-RAN with: $ARGUMENTS\n");
  writeFileSync(join(plugin, "commands", "word-by-word.md"), "---\ndescription: made up\n---\nTHE-COMMAND-RAN with: $1 and $2 and $3 and $ARGUMENTS[3]\n");
  writeFileSync(join(plugin, "skills", "made-up", "SKILL.md"), "---\nname: made-up\ndescription: MADEUP-SKILL-IS-LISTED\n---\nNothing.\n");
  store = new Store({ dataDir: join(root, "data") });
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      if (!(req.url ?? "").includes("/v1/messages") || (req.url ?? "").includes("count_tokens")) return void res.writeHead(404).end("{}");
      requests.push(body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const e of [
        { type: "message_start", message: { id: `m${requests.length}`, type: "message", role: "assistant", model: "m", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "finished" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  manager = new SessionManager(
    {
      store,
      authProvider: stubProvider({ buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: url }) }),
      loomwrightPath: plugin,
      baseEnv: { PATH: process.env.PATH, HOME: join(root, "home"), USER: process.env.USER, SHELL: "/bin/bash", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    },
    { homeDir: join(root, "home") },
  );
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

/** Runs one session and gives what the model was sent. */
async function sent(prompt: string, policy: ToolPolicy, continueFrom?: number, pictures?: readonly SessionPicture[]): Promise<{ readonly id: number; readonly request: string }> {
  requests = [];
  const s = await manager.startSession({ agent: "tester", cwd: join(root, "ws"), model: "claude-haiku-4-5", permissionMode: "default", policy, prompt, ...(pictures === undefined ? {} : { pictures }), ...(continueFrom === undefined ? {} : { continueFrom }) });
  expect(await s.done).toBe("completed");
  expect(requests).toHaveLength(1);
  return { id: s.id, request: requests[0] as string };
}
/** `text` as it stands within the request. */
const written = (text: string): string => JSON.stringify(text).slice(1, -1);
const READS = { allowedTools: ["Read", "Skill"], allowedBashPrefixes: [] } satisfies ToolPolicy;

describe("a session's prompt is only text", () => {
  it("the model gets the words as they are and nothing of what they name, at the start and when the conversation goes on", async () => {
    const first = await sent(WORDS, READS);
    expect(first.request).toContain(written(WORDS));
    expect(first.request).not.toContain(INSIDE);
    const next = await sent(`Again. ${WORDS}`, READS, first.id);
    expect(next.request).toContain(written(`Again. ${WORDS}`));
    expect(next.request).not.toContain(INSIDE);
  }, 60_000);

  it("a picture that goes along arrives byte for byte, once, and no file on this computer holds it (D302)", async () => {
    const data = madeUpPng(300, 200).toString("base64");
    const { request } = await sent(WORDS, READING_POLICY, undefined, [{ type: "image/png", data, width: 300, height: 200 }]);
    expect(request.split(data)).toHaveLength(2);
    expect(request).toContain(written(WORDS));
    expect(request).not.toContain(INSIDE);
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((file) => file.isFile());
    expect(files.length).toBeGreaterThan(5);
    const bytes = Buffer.from(data, "base64");
    for (const file of files) {
      const held = readFileSync(join(file.parentPath, file.name));
      expect(held.includes(data.slice(0, 200)) || held.includes(bytes), file.name).toBe(false);
    }
    await expect(manager.startSession({ agent: "tester", cwd: join(root, "ws"), model: "claude-haiku-4-5", permissionMode: "default", policy: READS, prompt: "Hi", pictures: [] })).rejects.toThrow("pictures go only to a session that looks");
  }, 60_000);

  it("the session's skills are still listed", async () => {
    expect((await sent(WORDS, READS)).request).toContain("MADEUP-SKILL-IS-LISTED");
  }, 60_000);

  it("a command still runs, with its words", async () => {
    const { request } = await sent(`/loomwright:made-up-command ${WORDS}\n\nand\n@note.txt`, READS);
    expect(request).toContain("THE-COMMAND-RAN with: Look at");
    expect(request).toContain("ann@shop.example");
    expect(request).toContain("MADEUP-SKILL-IS-LISTED");
    expect(request).not.toContain(INSIDE);
  }, 60_000);

  it("also a command that takes its words one by one", async () => {
    const { request } = await sent(`/loomwright:word-by-word @note.txt "@note.txt" a\\ @note.txt '@~/note.txt'`, READS);
    expect(request).toContain("THE-COMMAND-RAN with: ");
    expect(request).not.toContain(INSIDE);
  }, 60_000);

  it.each([["web pages", LOOKING_POLICY], ["a page's text that the owner sent", READING_POLICY]])("a session that reads %s gets its prompt as well", async (_, policy) => {
    const { request } = await sent(WORDS, policy);
    expect(request).toContain(written(WORDS));
    expect(request).not.toContain(INSIDE);
  }, 60_000);

  // The words go as one plain string here, so nothing but the switch holds.
  it("the program obeys the switch that such a session gets: the words alone, and no list of skills", async () => {
    const asked = async (words: string, more: Readonly<Record<string, string | undefined>>): Promise<string> => {
      requests = [];
      const env = { PATH: process.env.PATH, HOME: join(root, "home"), ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...more };
      const session = query({ prompt: words, options: { cwd: join(root, "ws"), env, model: "claude-haiku-4-5", settingSources: [], tools: ["Skill"], plugins: [{ type: "local", path: plugin }], persistSession: false } });
      for await (const message of session) void message;
      expect(requests).toHaveLength(1);
      return requests.join();
    };
    expect(await asked("Hello", {})).toContain("MADEUP-SKILL-IS-LISTED");
    const request = await asked(WORDS, ONLY_THE_PROMPT);
    expect(request).toContain(written(WORDS));
    expect(request).not.toContain("MADEUP-SKILL-IS-LISTED");
    expect(request).not.toContain(INSIDE);
  }, 60_000);
});

describe("the prompt as it is handed over", () => {
  const content = (prompt: string): unknown => userMessage(prompt, "u").message.content;
  it("words go unchanged, before a line of Studio's", () => {
    expect(content(WORDS)).toEqual([{ type: "text", text: WORDS }, { type: "text", text: LAST_LINE }]);
  });
  it("a command keeps every address and path", () => {
    const kept = "/loomwright:automate --backlog docs/@scope/plan.md --by ann@shop.example https://a.example/@b";
    expect(content(kept)).toBe(kept);
    expect(content("/x @a (@b) \n@c")).toBe("/x \\\\@a (\\\\@b) \n\\\\@c");
  });
});
