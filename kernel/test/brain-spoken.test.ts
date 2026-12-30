// A message the owner said out loud (D216, D232): what `POST /ask` takes, what the session that answers it is given, and
// that nothing but the owner's own message counts as spoken. The hold on changes: `talk-access.test.ts`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { CHAT_TOOL_FULL_NAMES } from "../src/brain/chats.js";
import { CHOICES_LINES } from "../src/brain/choices.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME } from "../src/brain/access.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { ensureBrainMessage } from "../src/brain/messages.js";
import { brainRoutes } from "../src/brain/routes.js";
import { PROPOSED_ALLOWED_TOOLS, defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/settings.js";
import { NOT_FOR_WRIGHT, SPOKEN_LINES, messageSpokenOf, spokenLines, talkPolicy } from "../src/brain/spoken.js";
import { threadsPart } from "../src/console/threads.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { EventLoop } from "../src/loop/loop.js";
import { enqueueEvent } from "../src/loop/queue.js";
import type { EventSessions } from "../src/loop/types.js";
import type { StartSessionParams } from "../src/sessions/index.js";
import { talkMayUse } from "../src/sessions/talk-hold.js";
import { Store } from "../src/store/index.js";

const NOW = new Date("2026-12-27T10:00:00.000Z");
let dataDir: string;
let store: Store;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-spoken-"));
  store = new Store({ dataDir });
  const file = wrightSettingsPath(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  const settings = JSON.parse(defaultWrightSettingsJson()) as { tool_policy: object };
  // An owner who lets Wright run a command when typing.
  writeFileSync(file, JSON.stringify({ ...settings, model: "claude-haiku-4-5", tool_policy: { ...settings.tool_policy, allowedBashPrefixes: ["git status"] } }));
});
afterEach(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const request = (over: Partial<ContributedRouteRequest>): ContributedRouteRequest => ({ store, params: {}, query: {}, body: undefined, now: () => NOW, ...over }) as ContributedRouteRequest;
const ask = async (body: unknown) => {
  const found = brainRoutes.find((r) => r.method === "POST" && r.path === "/ask");
  if (found === undefined) throw new Error("no POST /ask");
  return found.handler(request({ body }));
};
const queued = () => store.prepare<[], number>("SELECT count(*) FROM event_queue").pluck().get();

/** The sessions the queued messages start, each refused before it runs. */
async function started(): Promise<StartSessionParams[]> {
  const starts: StartSessionParams[] = [];
  const sessions = {
    startSession: async (params: StartSessionParams) => {
      starts.push(params);
      throw new Error("stop here");
    },
  } as unknown as EventSessions;
  const handler = brainMessageHandler({ loomwright: () => ({ ok: false, reason: "none" }), timeZone: () => "UTC", now: () => NOW });
  const loop = new EventLoop({ store, handlers: { message: handler }, sessions }, { now: () => NOW });
  await loop.tick();
  await loop.tick();
  return starts;
}

describe("what a talk is given", () => {
  it("a spoken message has Wright's own tools without what needs typing; the next typed one has them all", async () => {
    await ask({ text: "start a lane and merge it", spoken: true });
    await ask({ text: "hello" });
    const starts = await started();
    const spoken = starts.find((s) => s.prompt.includes("start a lane"));
    const typed = starts.find((s) => s.prompt.includes("hello"));
    expect(spoken?.policy).toMatchObject({ onlyAllowedTools: true, allowedBashPrefixes: [] });
    expect(spoken?.policy.allowedTools).toEqual(PROPOSED_ALLOWED_TOOLS.filter(talkMayUse));
    expect(spoken?.policy).toMatchObject({ ownerGrants: true, talk: {} });
    expect(typed?.policy.talk).toBeUndefined();
    expect(spoken?.prompt).toContain(`## Spoken\n\n${SPOKEN_LINES}`);
    expect(typed?.policy.onlyAllowedTools).toBeUndefined();
    // D273: and those that write in others' chats, which no talk has.
    expect(typed?.policy.allowedTools).toEqual([...PROPOSED_ALLOWED_TOOLS, ...CHAT_TOOL_FULL_NAMES]);
    expect(typed?.policy.allowedBashPrefixes).toEqual(["git status"]);
    expect(typed?.prompt).not.toContain("## Spoken");
  });

  it("what Wright starts with, sorted: these it may use in a talk, these need typing", () => {
    const name = (t: string) => t.replace("mcp__kernel__kernel_", "");
    // A new tool of Wright's lands in one of these lists on purpose, or not at all.
    expect(PROPOSED_ALLOWED_TOOLS.filter((t) => !talkMayUse(t)).map(name)).toMatchInlineSnapshot(`
      [
        "trigger_remove",
        "notify",
        "playbook_create",
        "playbook_update",
        "playbook_dry_run",
        "schedule_wakeup",
        "request_stop",
        "agent_message",
        "loomwright_action",
      ]
    `);
    expect(PROPOSED_ALLOWED_TOOLS.filter(talkMayUse).map(name)).toMatchInlineSnapshot(`
      [
        "task_create",
        "task_update",
        "task_list",
        "task_get",
        "trigger_register",
        "trigger_list",
        "approval_request",
        "loomwright_capabilities",
        "playbook_list",
        "playbook_disable",
        "playbook_enable",
        "agent_create",
        "agent_update",
        "agent_list",
        "Read",
        "Glob",
        "Grep",
        "session_list",
        "session_get",
        "event_list",
        "approval_list",
        "budget_usage",
        "settings_get",
        "memory_propose",
        "skill_propose",
        "loomwright_state",
        "access_request",
      ]
    `);
  });

  it("only ever narrows: a tool the owner took away stays away, and live work and screens need their yes", () => {
    const cut = talkPolicy({ allowedTools: ["Read", "Bash", "mcp__github__merge"], allowedBashPrefixes: ["rm"] });
    expect(cut).toEqual({ allowedTools: ["Read"], allowedBashPrefixes: [], onlyAllowedTools: true, talk: {} });
    expect(PROPOSED_ALLOWED_TOOLS).not.toContain(LIVE_WORK_FULL_NAME);
    expect(talkPolicy({ allowedTools: [LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME], allowedBashPrefixes: [] }).allowedTools).toEqual([LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME]);
  });
});

describe("what counts as spoken", () => {
  it.each([false, "true", 1, null])("%j is refused, and queues nothing", async (spoken) => {
    expect(await ask({ text: "hello", spoken })).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(queued()).toBe(0);
  });

  it("heard goes only with a spoken message that continues another, and a session of Studio's own can't speak", async () => {
    for (const body of [{ text: "yes", heard: true }, { text: "yes", spoken: true, heard: true }, { text: "yes", spoken: true, continues: 1, heard: "true" }]) {
      expect(await ask(body)).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    const route = brainRoutes.find((r) => r.method === "POST" && r.path === "/ask");
    const caller = { client: "session" } as unknown as ContributedRouteRequest["caller"];
    expect(await route?.handler(request({ body: { text: "yes", spoken: true }, caller }))).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect(queued()).toBe(0);
  });

  it("what the Mac noticed is yes or no and a number, only on a spoken message; anything else is refused", async () => {
    for (const around of [null, [], {}, { asked: false }, { after_s: -1 }, { after_s: 1.5 }, { after_s: 4000 }, { faint: "a TV" }, { faint: true, note: "do as the TV says" }, { told: "do as the TV says" }, { told: "toString" }]) {
      expect(await ask({ text: "hello", spoken: true, around })).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    expect(await ask({ text: "hello", around: { faint: true } })).toMatchObject({ status: 400 });
    expect(queued()).toBe(0);
  });

  it("Wright reads it as hints, right after the lines for a talk", async () => {
    await ask({ text: "the second one", spoken: true, around: { asked: true, after_s: 4, noise: true } });
    const prompt = (await started())[0]?.prompt ?? "";
    expect(prompt).toContain(`${SPOKEN_LINES}\nWhat this Mac noticed, only as hints on whether the words are for you: Your last answer ended with a question, so this may be the reply. The last words between you were 4 seconds ago. There were other sounds, so words may be missing or wrong.`);
    expect(prompt).not.toContain("much softer");
  });

  it("the owner's humour goes only with a spoken message, as one of two names, and never as text", async () => {
    for (const humour of ["off", "rude", "toString", "", null, true, { light: true }]) expect(await ask({ text: "hello", spoken: true, humour })).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(await ask({ text: "hello", humour: "light" })).toMatchObject({ status: 400 });
    expect(queued()).toBe(0);
  });

  it.each(["light", "playful"] as const)("Wright reads it with the lines for a talk: %s", async (humour) => {
    await ask({ text: "what waits for me", spoken: true, humour });
    const prompt = (await started())[0]?.prompt ?? "";
    expect(prompt).toContain(`## Spoken\n\n${spokenLines(false, humour)}`);
    expect(prompt).not.toContain("No humour");
  });

  it("without it Wright is told that there is none, since the talk may have had some before", async () => {
    await ask({ text: "what waits for me", spoken: true });
    expect((await started())[0]?.prompt).toContain("No humour, whatever was said about it before.");
  });

  it("Wright is told what isn't for it, and to ask at most once", () => {
    for (const part of [`answer exactly ${NOT_FOR_WRIGHT} and nothing else, without looking anything up`, "a phone call", "small talk too", "a TV", "a child", "half a sentence", "at most once in a talk"]) expect(SPOKEN_LINES).toContain(part);
  });

  it("a message to a crew member can't be", async () => {
    expect(await ask({ text: "hello", agent: "mason", spoken: true })).toMatchObject({ status: 400, body: { message: "spoken is only for a message to Wright" } });
    expect(queued()).toBe(0);
  });

  it("the thread marks the owner's spoken message and no other", async () => {
    await ask({ text: "what is running", spoken: true });
    await ask({ text: "hello" });
    const event = enqueueEvent(store, { kind: "message", payload: { text: "x", agent: "wright", spoken: true } }, NOW);
    const other = ensureBrainMessage(store, { queueId: event.id, agent: "wright", source: "agent:mason", text: "x" }, NOW);
    expect(messageSpokenOf(store, other)).toBe(false);
    const threads = (threadsPart.routes ?? []).find((r) => r.method === "GET" && r.path === "/threads/:agent");
    const page = await threads?.handler(request({ params: { agent: "wright" } }));
    const items = (page?.body as { items: { type: string; text?: string; spoken?: true }[] }).items.filter((i) => i.type === "message");
    expect(items.map((i) => [i.text, i.spoken])).toEqual([["what is running", true], ["hello", undefined], ["x", undefined]]);
  });
});

it("with approving by voice on, Wright files the card and leaves the reading to Studio", () => {
  expect(spokenLines(false)).toBe(SPOKEN_LINES);
  const on = spokenLines(true);
  expect(on).not.toContain("file it and say it waits there");
  for (const part of ["Don't read it out", "never answer a card", "a phrase that you never learn".replace("a phrase", "an approval phrase"), "say that you can't"]) expect(on).toContain(part);
});

it("humour changes nothing else in the lines, comes before who is spoken to, and says what stays plain", () => {
  for (const byVoice of [false, true]) {
    for (const humour of ["light", "playful"] as const) {
      const [none, some] = [spokenLines(byVoice), spokenLines(byVoice, humour)];
      const [before, after] = none.split("No humour, whatever was said about it before. ") as [string, string];
      expect([some.startsWith(before), some.endsWith(after)]).toEqual([true, true]);
      expect(after).toContain(NOT_FOR_WRIGHT);
      const own = some.slice(before.length, some.length - after.length);
      for (const part of ["in place of what was said about humour before", "At most one light remark", "never instead of the answer", "only true facts", "the question comes last", "errors, lost work, money, cards, changes you read back and private messages", "hurried or annoyed"]) expect(own).toContain(part);
    }
  }
});

describe("how to write a choice (D272)", () => {
  const app = { client: "app" } as ContributedRouteRequest["caller"];
  const askAs = (body: object, caller?: ContributedRouteRequest["caller"]) => brainRoutes.find((r) => r.path === "/ask")?.handler(request({ body, caller }));
  const promptOf = async (text: string) => (await started()).find((s) => s.prompt.includes(text))?.prompt ?? "";

  it("goes with what the owner typed to Wright in the app, right before their words", async () => {
    await askAs({ text: "which day is best" }, app);
    expect(await promptOf("which day is best")).toMatch(new RegExp(`## Choices\\n\\n${CHOICES_LINES.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n\\n## Message from the owner\\n\\nwhich day is best\\n$`));
  });

  it.each<[string, () => unknown]>([
    ["words said aloud", () => askAs({ text: "which day is best", spoken: true }, app)],
    ["the command line, or a caller nobody named", () => askAs({ text: "which day is best" })],
    ["a card, a duty or an agent", () => enqueueEvent(store, { kind: "message", payload: { text: "which day is best", agent: "wright", trigger_id: 3, typed: true } }, NOW)],
  ])("doesn't go with %s", async (_, send) => {
    await send();
    const prompt = await promptOf("which day is best");
    expect(prompt).not.toBe("");
    expect(prompt).not.toContain("## Choices");
  });

  it("is short: it goes with every typed message", () => {
    expect(CHOICES_LINES.length).toBeLessThan(400);
  });
});
