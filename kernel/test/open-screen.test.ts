// D219: `kernel_open_screen` names a place and writes one event; it changes nothing else. Made-up rows, a scripted lane
// reader, no model and no window.
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { hasLiveClient, setLiveClients } from "../src/api/live-clients.js";
import { requestApproval } from "../src/approvals/store.js";
import { ACCESS_REQUEST_FULL_NAME, setWrightAccess } from "../src/brain/access.js";
import { OPEN_SCREEN_TABS, openScreenTool } from "../src/brain/open-screen.js";
import type { ContributedToolContext } from "../src/features/contribution.js";
import { registerLiveWorkReader } from "../src/loomwright/live-work.js";
import type { SessionRow } from "../src/sessions/types.js";
import { Store } from "../src/store/store.js";
import { events } from "./loop-helpers.js";

const NOW = new Date("2026-12-26T10:00:00.000Z");
const RUN = "automate-2026-12-26-090000";
let dataDir: string;
let store: Store;
let wsId: number;
/** Runs while the tool reads the lanes. */
let whileReading: () => void;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-open-screen-"));
  store = new Store({ dataDir });
  whileReading = () => undefined;
  wsId = store.prepare<[], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/work/garden', NULL, 'x', 'x') RETURNING id").pluck().get() as number;
  for (const [id, agent] of [[1, "wright"], [2, "mason"], [3, "wright"], [4, "wright"], [5, "wright"]] as const) store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (?, ?, 'running', '/', '/')").run(id, agent);
  message(1, "ask");
  requestApproval(store, { sessionId: null, agent: "mason", action: "Bash", payload: { tool: "Bash" }, source: "rail", display: "ls" }, NOW);
  registerLiveWorkReader(store, {
    workspaces: () => [{ id: wsId, path: "/work/garden", repo: null, state: "ready" }] as never,
    runs: () => ({ ok: true, total: 1, runs: [{ kind: "run", run_id: "automate-2026-12-25-080000" }] }) as never,
    lanes: async () => [],
    lanePage: async (_ws, run) => {
      whileReading();
      return run === RUN ? ({ parent_run_id: RUN, lanes: [{ lane: "L33" }, { lane: "L34" }] } as never) : undefined;
    },
  });
  setLiveClients(store, 1);
  give();
});
afterEach(() => {
  store.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const give = (given = true): boolean => setWrightAccess(store, "open_screens", given, NOW.toISOString(), { approvalId: null, sessionId: null });

/** A message session `sessionId` answers, from `source`. */
function message(sessionId: number, source: string): void {
  const queue = store.prepare<[], number>("INSERT INTO event_queue (kind, payload_json, enqueued_at, status) VALUES ('message', '{}', 'x', 'done') RETURNING id").pluck().get() as number;
  store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, status, session_id, created_at, updated_at) VALUES (?, 'wright', ?, 'show me lane 34', 'running', ?, 'x', 'x')").run(queue, source, sessionId);
}

async function open(args: Record<string, unknown>, sessionId = 1): Promise<Record<string, unknown>> {
  const ctx = {
    store,
    sessions: { stopSession: async () => "stopped", getSession: (id: number) => store.prepare<[number], SessionRow>("SELECT * FROM sessions WHERE id = ?").get(id) },
    sessionId,
    now: () => NOW,
    stepKey: (k: string) => k,
  } as unknown as ContributedToolContext;
  return (await openScreenTool.handler(z.object(openScreenTool.shape).parse(args), ctx)) as Record<string, unknown>;
}
const asked = () => events(store, "screen_open_asked").map((e) => e.payload);

/** Every row of every table, but the one event. */
function rows(): unknown {
  const tables = store.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sqlite_sequence' ORDER BY name").pluck().all();
  return Object.fromEntries(tables.map((t) => [t, store.prepare(t === "events" ? "SELECT * FROM events WHERE kind <> 'screen_open_asked'" : `SELECT * FROM "${t}"`).all()]));
}

describe("a place it opens", () => {
  const lane = { screen: "loomwright", project: 1, tab: "lanes", run: RUN, item: { kind: "lane", id: "L34" } };
  it.each([
    ["a lane", { screen: "loomwright", project: 1, run: RUN, lane: "L34" }, lane],
    ["a run's lanes", { screen: "loomwright", project: 1, run: RUN }, { screen: "loomwright", project: 1, tab: "lanes", run: RUN }],
    ["an ordinary run", { screen: "loomwright", project: 1, tab: "runs", run: "automate-2026-12-25-080000" }, { screen: "loomwright", project: 1, tab: "runs", run: "automate-2026-12-25-080000" }],
    ["a project", { screen: "loomwright", project: 1 }, { screen: "loomwright", project: 1, tab: "requirements" }],
    ["an approval", { screen: "approvals", item: "1" }, { screen: "approvals", item: { kind: "approval", id: "1" } }],
    ["a session", { screen: "sessions", item: "2" }, { screen: "sessions", item: { kind: "session", id: "2" } }],
    ["a screen", { screen: "memory" }, { screen: "memory" }],
  ])("%s: one event, and not another row changed", async (_what, args, place) => {
    const before = rows();
    expect(await open(args)).toMatchObject({ asked: place });
    expect(asked()).toEqual([{ place, message_id: 1 }]);
    expect(rows()).toEqual(before);
  });

  it("its tabs are the app's own", () => {
    const route = readFileSync(new URL("../../app/src/screens/loomwright/route.ts", import.meta.url), "utf8");
    const list = /LOOMWRIGHT_TABS = (\[[^\]]*\])/.exec(route)?.[1];
    expect(JSON.parse(list ?? "null")).toEqual([...OPEN_SCREEN_TABS]);
  });
});

describe("a place it refuses", () => {
  it.each([
    ["place_unknown", { screen: "loomwright", project: 1, run: RUN, lane: "L99" }],
    ["place_unknown", { screen: "loomwright", project: 1, run: "automate-2020-01-01-000000" }],
    ["place_unknown", { screen: "loomwright", project: 9 }],
    ["place_unknown", { screen: "approvals", item: "99" }],
    ["place_unknown", { screen: "sessions", item: "99" }],
    ["place_unknown", { screen: "team", item: "nobody" }],
    ["invalid_place", { screen: "approvals", item: "1?decide=once" }],
    ["invalid_place", { screen: "tasks", item: "4" }],
    ["invalid_place", { screen: "team", project: 1 }],
    ["invalid_place", { screen: "loomwright", run: RUN }],
    ["invalid_place", { screen: "loomwright", project: 1, lane: "L34" }],
    ["invalid_place", { screen: "loomwright", project: 1, run: RUN, tab: "setup" }],
    ["invalid_place", { screen: "loomwright", item: "L34" }],
  ])("%s for %j", async (error, args) => {
    expect((await open(args)).error).toBe(error);
    expect(asked()).toEqual([]);
  });

  it("names no address and no screen outside the list", async () => {
    await expect(open({ screen: "https://example.com" })).rejects.toThrow();
    await expect(open({ screen: "chat" })).rejects.toThrow();
    expect(Object.keys(openScreenTool.shape)).toEqual(["screen", "item", "project", "tab", "run", "lane"]);
  });
});

describe("when it may move the window", () => {
  it("only Wright, only while the owner's yes stands, also when it is taken back during the read", async () => {
    expect((await open({ screen: "memory" }, 2)).error).toBe("not_lead");
    whileReading = () => void give(false);
    expect((await open({ screen: "loomwright", project: 1, run: RUN })).error).toBe("access_not_given");
    expect((await open({ screen: "memory" })).error).toBe("access_not_given");
    expect(asked()).toEqual([]);
  });

  it("only in answer to the owner: never a trigger, a crew member, another approval or a session with no message", async () => {
    for (const source of ["trigger:3", "agent:mason", "message", "approval:1"]) {
      message(3, source);
      expect((await open({ screen: "memory" }, 3)).error).toBe("owner_did_not_ask");
    }
    expect((await open({ screen: "memory" }, 5)).error).toBe("owner_did_not_ask");
    expect(asked()).toEqual([]);
  });

  it("the owner's Allow on this very card counts: what they asked for before it opens in the turn after it", async () => {
    const card = (access: string): number => requestApproval(store, { sessionId: 4, agent: "wright", action: "kernel_access_request", payload: { tool: ACCESS_REQUEST_FULL_NAME, input: { access } }, source: "rail", display: "x" }, NOW).id;
    const allow = (id: number): void => void store.prepare("UPDATE approvals SET status = 'approved', decided_by = 'owner' WHERE id = ?").run(id);
    const other = card("live_work");
    allow(other);
    message(4, `approval:${other}`);
    expect((await open({ screen: "memory" }, 4)).error).toBe("owner_did_not_ask");
    const own = card("open_screens");
    message(4, `approval:${own}`);
    expect((await open({ screen: "memory" }, 4)).error).toBe("owner_did_not_ask");
    allow(own);
    expect((await open({ screen: "memory" }, 4)).asked).toEqual({ screen: "memory" });
  });

  it("one screen per message, also for two calls at once; the next message may open another", async () => {
    const both = await Promise.all([open({ screen: "loomwright", project: 1, run: RUN }), open({ screen: "loomwright", project: 1, run: RUN, lane: "L33" })]);
    expect(both.filter((b) => b.error === "one_per_message")).toHaveLength(1);
    expect(asked()).toHaveLength(1);
    message(1, "ask");
    expect((await open({ screen: "budget" })).asked).toEqual({ screen: "budget" });
  });

  it("says so when no window is open", async () => {
    setLiveClients(store, 0);
    expect(hasLiveClient(store)).toBe(false);
    expect((await open({ screen: "memory" })).error).toBe("no_window");
    expect(asked()).toEqual([]);
  });
});
