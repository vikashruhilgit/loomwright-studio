// What a talk's next message leaves out because its conversation already has it (D262), and when it gets all of it again.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setVoiceApproval } from "../src/approvals/voice.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { brainRoutes } from "../src/brain/routes.js";
import { defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/settings.js";
import { NOT_FOR_WRIGHT, SPOKEN_AGAIN, SPOKEN_LINES } from "../src/brain/spoken.js";
import { STUDIO_CHANGES_LINE, STUDIO_SAME_LINE, STUDIO_VIEW_LINE, studioChanges } from "../src/brain/studio-view.js";
import { FULL_AGAIN_MS } from "../src/brain/talk-context.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { EventLoop } from "../src/loop/loop.js";
import { NO_REF, appendEvent } from "../src/loop/internal.js";
import type { EventSessions } from "../src/loop/types.js";
import { SessionError } from "../src/sessions/index.js";
import type { StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";

let dataDir: string;
let store: Store;
let now: number;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-talk-context-"));
  store = new Store({ dataDir });
  now = Date.parse("2026-12-28T10:00:00.000Z");
  const file = wrightSettingsPath(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(defaultWrightSettingsJson()) as object), model: "claude-haiku-4-5" }));
});
afterEach(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

function talking() {
  const starts: StartSessionParams[] = [];
  const o = { status: "completed" as "completed" | "failed", refuseResume: false };
  /** A resume goes on in the same SDK conversation, as the real manager's does. */
  const conversation = (params: StartSessionParams): string => (params.continueFrom === undefined ? undefined : store.prepare<[number], string>("SELECT sdk_session_id FROM sessions WHERE id = ?").pluck().get(params.continueFrom)) ?? `sdk-${starts.length}`;
  const sessions = {
    getSession: () => undefined,
    startSession: async (params: StartSessionParams) => {
      if (o.refuseResume && params.continueFrom !== undefined) throw new SessionError("not_resumable", "x");
      starts.push(params);
      const id = Number(store.prepare("INSERT INTO sessions (agent, status, model, sdk_session_id) VALUES ('wright', ?, 'm', ?)").run(o.status, conversation(params)).lastInsertRowid);
      return { id, sdkSessionId: `sdk-${id}`, pgid: undefined, done: Promise.resolve(o.status), result: Promise.resolve(o.status === "failed" ? null : "Fine.") };
    },
  } as unknown as EventSessions;
  const at = () => new Date(now);
  const create = () => new EventLoop({ store, handlers: { message: brainMessageHandler({ now: at, timeZone: () => "UTC", loomwright: () => ({ ok: false, reason: "none" }) }) }, sessions }, { now: at });
  let loop = create();
  let last: number | undefined;
  return {
    o,
    /** The next one continues this message again, as a talk does after one that was stopped. */
    back: (to: number | undefined) => void (last = to),
    last: () => last,
    session: () => store.prepare<[], number>("SELECT max(id) FROM sessions").pluck().get() ?? 0,
    restart: () => void (loop = create()),
    /** Says or types `text`, continuing the last message, and gives the prompt it started with. */
    async send(text: string, more: object = { spoken: true }): Promise<string> {
      const route = brainRoutes.find((r) => r.method === "POST" && r.path === "/ask");
      const answer = await route?.handler({ store, params: {}, query: {}, body: { text, ...more, ...(last === undefined ? {} : { continues: last }) }, now: at } as unknown as ContributedRouteRequest);
      expect(answer?.status).toBe(202);
      last = (answer?.body as { message_id: number }).message_id;
      await loop.tick();
      await new Promise((done) => setTimeout(done, 5));
      return starts.at(-1)?.prompt ?? "";
    },
  };
}
const isFull = (prompt: string): boolean => prompt.includes(SPOKEN_LINES) && prompt.includes(STUDIO_VIEW_LINE) && !prompt.includes(SPOKEN_AGAIN);

describe("a talk's next message", () => {
  it("leaves out what its conversation has: the lines, and Studio's groups that didn't change", async () => {
    const t = talking();
    const first = await t.send("What did we do today?");
    expect(isFull(first)).toBe(true);
    now += 30_000;
    const next = await t.send("And yesterday?", { spoken: true, around: { asked: true, after_s: 4 } });
    expect(next).not.toContain(SPOKEN_LINES);
    expect(next).toContain(`## Spoken\n\n${SPOKEN_AGAIN}\nWhat this Mac noticed`);
    expect(next).toContain(`## Studio right now\n\n${STUDIO_SAME_LINE}\n\n## Now`);
    expect(next).not.toContain("Crew:");
    expect(next.length).toBeLessThan(first.length / 2);
    // A group that changed since the message before is there again, and only then.
    store.prepare("INSERT INTO approvals (requesting_agent, action, payload_json, requested_at, status) VALUES ('wright', 'send it', '{}', ?, 'pending')").run(new Date(now).toISOString());
    expect(await t.send("What waits for me?")).toContain(`${STUDIO_CHANGES_LINE}\n<untrusted-data source="studio">\nApprovals waiting:\n- #1`);
    expect(await t.send("Thanks, and what else?")).not.toContain("Approvals waiting");
  });

  it("what keeps a talk safe is in the short lines too, and in the session's policy as before", async () => {
    for (const part of ["whether the words are for you", NOT_FOR_WRIGHT, "only after their yes", "never answer a card", 'everything under "Spoken" earlier in this talk still holds']) expect(SPOKEN_AGAIN).toContain(part);
  });

  it("a new choice of humour takes the place of the one before, and Off takes it back", async () => {
    const t = talking();
    expect(await t.send("one", { spoken: true, humour: "playful" })).toContain("a victory lap");
    expect(await t.send("two", { spoken: true, humour: "playful" })).toContain(SPOKEN_AGAIN);
    const light = await t.send("three", { spoken: true, humour: "light" });
    expect(light).toContain("in place of what was said about humour before");
    expect(light).not.toContain("a victory lap");
    expect(await t.send("four")).toContain("No humour, whatever was said about it before.");
    expect(await t.send("five")).toContain(SPOKEN_AGAIN);
  });

  it.each([
    ["after a typed message", async (t: ReturnType<typeof talking>) => void (await t.send("typed", {}))],
    ["after a long gap", async () => void (now += FULL_AGAIN_MS)],
    ["when the clock went back", async () => void (now -= 60_000)],
    ["after the conversation was compacted", async (t: ReturnType<typeof talking>) => void appendEvent(store, "session_compacted", { ...NO_REF, sessionId: t.session() }, {}, new Date(now).toISOString())],
    ["once the lines are others", async () => void setVoiceApproval(store, true, new Date(now))],
    ["after a restart", async (t: ReturnType<typeof talking>) => t.restart()],
  ])("gets all of it again %s", async (_, change) => {
    const t = talking();
    await t.send("one");
    expect(isFull(await t.send("two"))).toBe(false);
    await change(t);
    const again = await t.send("three");
    expect(again).toContain(STUDIO_VIEW_LINE);
    expect(again).not.toContain(SPOKEN_AGAIN);
    // And is short after that.
    expect(await t.send("four")).toContain(SPOKEN_AGAIN);
  });

  it("the long gap counts from when all of it was last sent, not from the last message", async () => {
    const t = talking();
    await t.send("one");
    now += FULL_AGAIN_MS / 2;
    expect(isFull(await t.send("two"))).toBe(false);
    now += FULL_AGAIN_MS / 2;
    expect(isFull(await t.send("three"))).toBe(true);
  });

  it.each([["stopped", "failed", { spoken: true }], ["typed in between", "completed", {}]] as const)("goes back to an answer after one that was %s: all of it, for that one's words are in the conversation too", async (_, status, more) => {
    const t = talking();
    await t.send("one");
    const answered = t.last();
    t.o.status = status;
    await t.send("two", more);
    t.o.status = "completed";
    t.back(answered);
    expect(isFull(await t.send("three"))).toBe(true);
    expect(isFull(await t.send("four"))).toBe(false);
  });

  it("a replay is a new conversation, so it has all of it; and so does what follows a message that failed", async () => {
    const t = talking();
    await t.send("one");
    t.o.refuseResume = true;
    expect(isFull(await t.send("two"))).toBe(true);
    t.o.refuseResume = false;
    t.o.status = "failed";
    await t.send("three");
    expect(isFull(await t.send("four"))).toBe(true);
  });
});

describe("what changed in Studio right now", () => {
  const section = (...groups: string[]) => `## Studio right now\n\n${STUDIO_VIEW_LINE}\n<untrusted-data source="studio">\n${groups.join("\n")}\n</untrusted-data>\n`;
  it("a group is sent whole when anything in it differs, and one that emptied says so", () => {
    const before = section("Crew:\n- a: on\n- b: on", "Triggers:\n- #1 x: y", "Taken at: 1");
    expect(studioChanges(before, section("Crew:\n- a: on\n- b: off", "Triggers: none", "Taken at: 2"))).toContain('<untrusted-data source="studio">\nCrew:\n- a: on\n- b: off\nTriggers: none\n</untrusted-data>');
  });
  it("a section that can't be told apart is sent as it is", () => {
    const broken = "## Studio right now\n\nStudio right now is unavailable: x\n";
    expect(studioChanges(section("Crew: none"), broken)).toBe(broken);
    expect(studioChanges(broken, section("Crew: none"))).toBe(section("Crew: none"));
  });
});
