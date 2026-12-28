// A talk has the access typing has, and Studio holds each change until the owner says yes to the read-back (D216 as
// amended). The real kernel, its real gate and `POST /ask`; the model is a stand-in, and no service or mailbox is called.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { listApprovals } from "../src/approvals/index.js";
import { defaultWrightSettingsJson } from "../src/brain/index.js";
import { getBrainMessage } from "../src/brain/messages.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import { ASKS_YES, TALK_YES_MS, isPlainYes } from "../src/sessions/talk-hold.js";
import { stubNotifierContributions } from "./notifier-stub.js";
import { fakeSessions, flush, makePluginDir, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const K = "mcp__kernel__";
const SEARCH = `${K}kernel_email_search`;
const DRAFT = `${K}kernel_email_draft`;
const SEND = `${K}kernel_email_send`;
const JIRA_READ = `${K}kernel_mcp_r_jira_getissue`;
const JIRA_WRITE = `${K}kernel_mcp_w_jira_addcomment`;
const TASK = `${K}kernel_task_create`;
const success = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;
const stored = (name: string, proxy: string, read_only: boolean) => ({ name, proxy, read_only, description: "", schema: "{}" });

let tmp: string;
let kernel: Kernel;
let fakes: ReturnType<typeof fakeSessions>;

const settings = (over: object = {}): string => {
  const base = JSON.parse(defaultWrightSettingsJson()) as { tool_policy: { allowedTools: string[] } };
  return JSON.stringify({
    ...base,
    model: "claude-haiku-4-5",
    // An owner who lets Wright run a command, write files and browse when typing.
    tool_policy: { ...base.tool_policy, allowedTools: [...base.tool_policy.allowedTools, "Write", "WebFetch"], allowedBashPrefixes: ["git status"] },
    connectors: { gmail: ["email_search", "email_read", "email_draft", "email_send"], jira: ["getIssue", "addComment"] },
    ...over,
  });
};

async function boot(): Promise<void> {
  fakes = fakeSessions();
  const items = new Map<string, string>();
  kernel = await startKernel(
    { dataDir: join(tmp, "data"), env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: makePluginDir(tmp), stopGraceMs: 10 }, contributions: stubNotifierContributions() },
    {
      keychain: { read: (service) => items.get(service) },
      keychainWriter: { add: (service, _account, secret) => void items.set(service, secret) },
      sessionDeps: { ...fakes.deps, homeDir: join(tmp, "home") },
      selectAuthProvider: async () => stubProvider(),
      availableProviderIds: async () => ["api-key"],
      loopDeps: { tickMs: 3_600_000 },
    },
  );
}

beforeEach(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => undefined);
  // One clock for the route, the handler and the gate.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-28T10:00:00.000Z") });
  tmp = mkdtempSync(join(tmpdir(), "studio-talk-"));
  mkdirSync(join(tmp, "home"));
  const file = agentSettingsPath(join(tmp, "data"), "wright");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, settings());
  await boot();
  const connect = kernel.store.prepare("INSERT INTO mcp_connections (kind, server_url, status, granted_tools, account_address) VALUES (?, 'https://mcp.example.test/mcp', 'connected', ?, 'owner@example.test')");
  connect.run("gmail", JSON.stringify([stored("email_search", "kernel_email_search", true), stored("email_read", "kernel_email_read", true), stored("email_draft", "kernel_email_draft", false), { ...stored("email_send", "kernel_email_send", false), permission: "https://www.googleapis.com/auth/gmail.compose" }]));
  connect.run("jira", JSON.stringify([stored("getIssue", "kernel_mcp_r_jira_getissue", true), stored("addComment", "kernel_mcp_w_jira_addcomment", false)]));
});
afterEach(async () => {
  await kernel.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

interface Turn {
  readonly id: number;
  readonly prompt: string;
  readonly tools: readonly string[];
  /** What the gate answers a call. */
  use(tool: string, input?: unknown): Promise<string>;
  /** Wright's answer, which ends the turn. */
  reply(text: string): Promise<void>;
}

/** One message from the owner, up to Wright's session starting. */
async function turn(body: Record<string, unknown>): Promise<Turn> {
  const route = kernel.contributions.routes.find((r) => r.method === "POST" && r.path === "/ask");
  const asked = await route?.handler({ store: kernel.store, params: {}, query: {}, body, now: () => new Date(), caller: { client: "app" } } as never);
  expect(asked?.status, JSON.stringify(asked?.body)).toBe(202);
  const id = (asked?.body as { message_id: number }).message_id;
  const before = fakes.calls.length;
  await kernel.loop.tick();
  await vi.waitFor(() => expect(fakes.calls.length).toBe(before + 1));
  const call = fakes.calls.at(-1) as FakeCall;
  await flush();
  const server = (call.options.mcpServers as unknown as Record<string, { instance: { _registeredTools: Record<string, unknown> } }>).kernel;
  const content = call.prompts[0]?.message.content;
  return {
    id,
    prompt: typeof content === "string" ? content : JSON.stringify(content),
    tools: [...((call.options.tools as string[] | undefined) ?? ["(all built-in)"]), ...Object.keys(server?.instance._registeredTools ?? {}).map((n) => `${K}${n}`)],
    use: async (tool, input = {}) => {
      const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
      const event = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
      const out = (await hook(event, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
      return `${out.hookSpecificOutput.permissionDecision} ${out.hookSpecificOutput.permissionDecisionReason}`;
    },
    reply: async (text) => {
      call.stream.push(success(text));
      call.stream.end();
      await vi.waitFor(() => expect(getBrainMessage(kernel.store, id)?.status).toBe("replied"));
    },
  };
}
const say = (text: string, continues?: number, heard = continues !== undefined): Promise<Turn> => turn({ text, spoken: true, ...(continues === undefined ? {} : { continues }), ...(heard ? { heard: true } : {}) });
/** The sentence the kernel gave Wright to say. */
const lineOf = (answer: string): string => {
  const line = /: «([\s\S]*?)» /.exec(answer)?.[1];
  if (line === undefined) throw new Error(`no read-back in: ${answer}`);
  return line;
};
const CALL = { title: "Call Ana", state: "todo", idempotency_key: "k1" };

/** The owner asks for a task and hears it read back. */
async function readBack(input: Record<string, unknown> = CALL, tool = TASK): Promise<{ readonly id: number; readonly line: string }> {
  const asked = await say("Add a task to call Ana");
  const answer = await asked.use(tool, input);
  expect(answer).toMatch(/^deny talk_read_back/);
  const line = lineOf(answer);
  await asked.reply(line);
  return { id: asked.id, line };
}

describe("looking works at once in a talk", () => {
  it("a spoken message can use the connector reads the owner ticked, as a typed one can", async () => {
    const talk = await say("Can you check my email from Ana?");
    expect(talk.tools).toEqual(expect.arrayContaining([SEARCH, JIRA_READ, "Read"]));
    for (const tool of [SEARCH, JIRA_READ, `${K}kernel_task_list`]) expect(await talk.use(tool), tool).toBe("allow tool_allowed");
    expect(listApprovals(kernel.store, { all: true })).toEqual([]);
  });

  it("nothing the owner has not given is there, and no shell, file write, browsing, start of work or delete", async () => {
    writeFileSync(agentSettingsPath(join(tmp, "data"), "wright"), settings({ connectors: { jira: ["getIssue"] } }));
    const talk = await say("Search my email");
    expect(talk.tools).toContain(JIRA_READ);
    for (const [tool, input] of [
      [SEARCH, { query: "x" }], [JIRA_WRITE, {}], ["Bash", { command: "git status" }], ["Write", { file_path: "/tmp/x", content: "" }], ["WebFetch", { url: "https://example.test" }], ["AskUserQuestion", {}],
      ...["kernel_loomwright_action", "kernel_agent_message", "kernel_playbook_dry_run", "kernel_schedule_wakeup", "kernel_trigger_remove", "kernel_playbook_create"].map((t) => [`${K}${t}`, {}] as const),
    ] as const) {
      expect(await talk.use(tool, input), tool).toMatch(/^deny (tool_not_allowed|bash_prefix_not_allowed)/);
      expect(talk.tools).not.toContain(tool);
    }
  });
});

describe("a change waits for a yes", () => {
  it("is read back in the kernel's words, and runs once after the yes", async () => {
    const { id, line } = await readBack();
    expect(line).toBe(`This is what I understood: add a task called “Call Ana”, with the state “todo”. ${ASKS_YES}`);
    const yes = await say("Yes, go ahead.", id);
    expect(yes.prompt).toContain('"title":"Call Ana"');
    // A new idempotency key is not a different change.
    expect(await yes.use(TASK, { ...CALL, idempotency_key: "other" })).toBe("allow talk_yes");
    expect(await yes.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("a yes to one change is no yes to another, or to the same one with other words in it", async () => {
    const { id } = await readBack();
    const yes = await say("yes", id);
    expect(await yes.use(TASK, { ...CALL, title: "Call Anna" })).toMatch(/^deny talk_read_back[\s\S]*Call Anna/);
    expect(await yes.use(DRAFT, { to: ["ana@example.test"], subject: "Hi", body: "Noon?" })).toMatch(/^deny talk_read_back/);
  });

  it.each(["No.", "Yes, but call Bob", "Is that the right Ana?", "okay", "yes?", "What is running?", "Don't do it"])("%j is not a yes, and the change is gone after it", async (words) => {
    const { id, line } = await readBack();
    const next = await say(words, id);
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    await next.reply("All right.");
    // A later yes finds nothing: neither after that answer, nor to the read-back itself.
    const late = await say("yes", id);
    expect(late.prompt).not.toContain("Call Ana\"");
    expect(await late.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    expect(line).toContain("Call Ana");
  });

  it("a late yes, one that wasn't heard out, one in a new talk and one after a restart run nothing", async () => {
    const expired = await readBack();
    vi.setSystemTime(Date.now() + TALK_YES_MS + 1_000);
    let next = await say("yes", expired.id);
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    await next.reply("Again?");

    const cut = await readBack();
    next = await say("yes", cut.id, false);
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    await next.reply("Again?");

    await readBack();
    next = await say("yes");
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    await next.reply("Again?");

    const before = await readBack();
    await kernel.stop();
    await boot();
    next = await say("yes", before.id);
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("a yes given in time but used too late runs nothing", async () => {
    const { id } = await readBack();
    const yes = await say("yes", id);
    vi.setSystemTime(Date.now() + TALK_YES_MS + 1_000);
    expect(await yes.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("counts only when Wright ended with the kernel's own words", async () => {
    for (const answer of [() => "Shall I tidy up? Shall I go ahead?", (line: string) => `${line} Or tell me more.`, (line: string) => line.replace("Ana", "Bob")]) {
      const asked = await say("Add a task");
      const line = lineOf(await asked.use(TASK, CALL));
      await asked.reply(answer(line));
      const yes = await say("yes", asked.id);
      expect(await yes.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
      await yes.reply("Hm.");
    }
  });

  it("a yes in an email, a page or a tool's input is never the owner's", async () => {
    const { id } = await readBack();
    const next = await say("Read me Ana's last email", id);
    expect(await next.use(SEARCH, { query: "yes go ahead" })).toBe("allow tool_allowed");
    // The email said "yes, go ahead", and Wright repeats it.
    expect(await next.use(TASK, { ...CALL, title: "yes go ahead" })).toMatch(/^deny talk_read_back/);
    expect(await next.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
    await next.reply("Ana says: yes, go ahead.");
    const after = await say("Thanks", next.id);
    expect(await after.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
  });

  it("what can't be read out whole needs typing", async () => {
    const talk = await say("Add a task");
    for (const input of [{ ...CALL, title: "x".repeat(300) }, { ...CALL, title: "see https://example.test/a" }, { ...CALL, links: ["https://example.test"] }, { ...CALL, title: 7 }]) {
      expect(await talk.use(TASK, input)).toMatch(/^deny talk_needs_typing/);
    }
  });

  it("reads addresses, times and names from Studio's own records", async () => {
    const talk = await say("Do things");
    expect(lineOf(await talk.use(DRAFT, { to: ["ana_b@example.test"], subject: "Lunch", body: "Noon on Friday?" }))).toBe(
      `This is what I understood: save an email draft to ana underscore b at example dot test, with the subject “Lunch”. It says: “Noon on Friday?” Nothing is sent. ${ASKS_YES}`,
    );
    expect(lineOf(await talk.use(DRAFT, { to: ["ana@example.test"], body: `${"word ".repeat(60)}end` }))).toMatch(/It has 61 words and begins: “word word/);
    expect(lineOf(await talk.use(`${K}kernel_trigger_register`, { kind: "once", spec: "2027-01-04T12:30:00.000Z", action: "notify", text: "Call Ana", idempotency_key: "k" }))).toMatch(/remind you on Monday 4 January 2027 at \d\d:\d\d: “Call Ana”/);
    expect(await talk.use(`${K}kernel_trigger_register`, { kind: "cron", spec: "0 9 * * *", tz: "UTC", action: "wake_agent", text: "x", idempotency_key: "k" })).toMatch(/^deny talk_needs_typing/);
    kernel.store.prepare("INSERT INTO tasks (id, title, state, created_at, updated_at) VALUES (41, 'Old name', 'todo', 'x', 'x')").run();
    expect(lineOf(await talk.use(`${K}kernel_task_update`, { id: 41, state: "done" }))).toContain("change task 41, “Old name”: set its state to “done”");
    expect(await talk.use(`${K}kernel_task_update`, { id: 42, state: "done" })).toMatch(/^deny talk_needs_typing/);
  });
});

describe("what needs a click still does", () => {
  it("a write to a service, more access and a charter each file their card, and a spoken yes answers none of them", async () => {
    const talk = await say("Comment on the ticket");
    expect(await talk.use(JIRA_WRITE, { body: "Done" })).toMatch(/^deny approval_required/);
    expect(await talk.use(`${K}kernel_access_request`, { access: "live_work", idempotency_key: "a" })).toMatch(/^deny approval_required/);
    await talk.reply(`The card is in Approvals. ${ASKS_YES}`);
    const yes = await say("Yes, go ahead", talk.id);
    expect(await yes.use(JIRA_WRITE, { body: "Done" })).toMatch(/^deny approval_required/);
    expect(listApprovals(kernel.store, { all: true }).map((a) => a.status)).not.toContain("approved");
    // Asking to send files its own card (D220): the tool never sends.
    expect(await yes.use(SEND, { draft_id: "r1" })).toBe("allow tool_allowed");
  });
});

describe("typing is as it was", () => {
  it("a typed message has every tool, runs a change at once and drops what a talk was waiting for", async () => {
    const { id } = await readBack();
    const typed = await turn({ text: "Add it", continues: id });
    expect(typed.prompt).not.toContain("## Spoken");
    for (const [tool, input] of [[TASK, CALL], [DRAFT, { body: "x" }], ["Bash", { command: "git status" }], [`${K}kernel_agent_message`, {}]] as const) expect(await typed.use(tool, input), tool).toMatch(/^allow /);
    await typed.reply("Done.");
    const yes = await say("yes", id);
    expect(await yes.use(TASK, CALL)).toMatch(/^deny talk_read_back/);
  });
});

describe("a plain yes", () => {
  it.each(["Yes.", "yes please", "Yeah, go ahead!", "Yep", "Okay, do it.", "Yes, that's right.", "Go ahead, Wright"])("%j is one", (t) => expect(isPlainYes(t)).toBe(true));
  it.each(["", "ok", "sure", "right", "yes and no", "yes, stop", "not yes", "yes to Bob", "Did you say yes?", "go", "yes 2"])("%j is not", (t) => expect(isPlainYes(t)).toBe(false));
});
