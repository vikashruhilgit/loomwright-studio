// A message the owner said out loud (D216): what `POST /ask` takes, what the session that answers it may use, and that
// nothing but the owner's own message counts as spoken.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME } from "../src/brain/access.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { ensureBrainMessage } from "../src/brain/messages.js";
import { brainRoutes } from "../src/brain/routes.js";
import { PROPOSED_ALLOWED_TOOLS, defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/settings.js";
import { LOOK_ONLY_TOOLS, SPOKEN_LINES, messageSpokenOf, talkPolicy } from "../src/brain/spoken.js";
import { threadsPart } from "../src/console/threads.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { EventLoop } from "../src/loop/loop.js";
import { enqueueEvent } from "../src/loop/queue.js";
import type { EventSessions } from "../src/loop/types.js";
import type { StartSessionParams } from "../src/sessions/index.js";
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

describe("a talk only looks", () => {
  it("a spoken message may use the look-only tools and nothing else; the next typed one has Wright's own again", async () => {
    await ask({ text: "start a lane and merge it", spoken: true });
    await ask({ text: "hello" });
    const starts = await started();
    const spoken = starts.find((s) => s.prompt.includes("start a lane"));
    const typed = starts.find((s) => s.prompt.includes("hello"));
    expect(spoken?.policy).toMatchObject({ onlyAllowedTools: true, allowedBashPrefixes: [] });
    expect(spoken?.policy.allowedTools).toEqual(PROPOSED_ALLOWED_TOOLS.filter((t) => LOOK_ONLY_TOOLS.includes(t)));
    expect(spoken?.policy).not.toHaveProperty("ownerGrants");
    expect(spoken?.prompt).toContain(`## Spoken\n\n${SPOKEN_LINES}`);
    expect(typed?.policy.onlyAllowedTools).toBeUndefined();
    expect(typed?.policy.allowedTools).toEqual(PROPOSED_ALLOWED_TOOLS);
    expect(typed?.policy.allowedBashPrefixes).toEqual(["git status"]);
    expect(typed?.prompt).not.toContain("## Spoken");
  });

  it("no tool that writes, asks for a card, runs work or gives access is on the list", () => {
    for (const tool of [...LOOK_ONLY_TOOLS]) expect(tool).toMatch(/^(Read|Glob|Grep)$|_(list|get|state|usage|capabilities|live_work|open_screen)$/);
    expect(LOOK_ONLY_TOOLS).not.toContain("mcp__kernel__kernel_access_request");
  });

  it("only ever narrows: a tool the owner took away stays away, and live work and screens need their yes", () => {
    const cut = talkPolicy({ allowedTools: ["Read", "Bash", "mcp__github__merge"], allowedBashPrefixes: ["rm"] });
    expect(cut).toEqual({ allowedTools: ["Read"], allowedBashPrefixes: [], onlyAllowedTools: true });
    expect(PROPOSED_ALLOWED_TOOLS).not.toContain(LIVE_WORK_FULL_NAME);
    expect(talkPolicy({ allowedTools: [LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME], allowedBashPrefixes: [] }).allowedTools).toEqual([LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME]);
  });
});

describe("what counts as spoken", () => {
  it.each([false, "true", 1, null])("%j is refused, and queues nothing", async (spoken) => {
    expect(await ask({ text: "hello", spoken })).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(queued()).toBe(0);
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
