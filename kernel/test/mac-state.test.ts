// D222 part 2, D223. Live, 2026-12-26 09:23 (+05:30): the lid was closed, `pmset -g log` reads "DarkWake from Deep Idle
// [CDNP] … Using BATT (Charge:25%) 45 secs", and the kernel started the Manager inside that wake. It answered lane L37's
// question and wrote "Studio is awake and running this check now, so the Mac is no longer asleep".
// The queue, the brain handler and the session manager are the ones the kernel runs; the Mac's reading is given.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { requestApproval } from "../src/approvals/store.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import { Budget } from "../src/budget/index.js";
import { SHORT_WAKE_MS, macStateLine, shortWakeRefusal } from "../src/health/mac-state.js";
import type { PowerReading } from "../src/health/power.js";
import { admissionFor, agentLimitsFor, startHold } from "../src/kernel.js";
import { appendEvent } from "../src/loop/internal.js";
import { EventLoop } from "../src/loop/index.js";
import { enqueueEvent, getQueueRow } from "../src/loop/queue.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const MANAGER = "lwm";
const T0 = new Date("2026-12-26T03:53:00.000Z");
/** CPU and network, no graphics or audio: `kIOPMSystemCapability*` (`IOPM.h`) for the log's "DarkWake". */
const SHORT_WAKE: PowerReading = { lid_closed: true, plugged_in: false, battery_percent: 25, capabilities: 9 };
/** Read from the owner's Mac on 2026-12-26 with the lid open. */
const AWAKE: PowerReading = { lid_closed: false, plugged_in: true, battery_percent: 37, capabilities: 15 };

let tmp: string;
let store: Store;
let clock: Date;
let power: PowerReading | undefined;
let asleep: number | undefined;
let wokeAt: string | undefined;
const readers = { power: () => power, asleepSinceBoot: () => asleep, wokeAt: () => wokeAt };
const later = (ms: number): void => {
  clock = new Date(clock.getTime() + ms);
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "mac-state-"));
  store = new Store({ dataDir: join(tmp, "data") });
  clock = T0;
  power = SHORT_WAKE;
  asleep = 0;
  wokeAt = undefined;
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const slept = (from: string, to: string, asleep_ms: number, kind = "sleep"): void => {
  appendEvent(store, "system_wake_detected", { sessionId: null, taskId: null }, { from, to, gap_ms: Date.parse(to) - Date.parse(from), kind, asleep_ms }, to);
};

describe("a queued Manager wake and the Mac's short background wakes", () => {
  let loop: EventLoop;
  let fakes: ReturnType<typeof fakeSessions>;
  const sessions = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM sessions").pluck().get() as number;
  const parked = (): unknown[] => store.prepare<[], string>("SELECT json_extract(payload_json, '$.reason') FROM events WHERE kind = 'event_parked'").pluck().all();

  beforeEach(() => {
    const home = join(tmp, "home");
    const checkout = join(tmp, "work");
    mkdirSync(home);
    mkdirSync(checkout);
    const charter = {
      id: MANAGER,
      display_name: "LW Manager",
      avatar: { shape: "turtle", hue: "crew-teal" },
      persona: "The Manager for a Loomwright project.",
      duties: ["Keep track of the project's runs."],
      boundaries: ["Never merges."],
      model: "claude-sonnet-5-5",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [], never: ["gh_api_write"] },
      limits: { sessions_at_once: 2 },
      workspaces: [checkout],
    };
    expect(createAgent(store, store.dataDir, charter, { by: "owner" }, T0)).toMatchObject({ ok: true });
    const ws = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid;
    store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
    const provider = stubProvider();
    const budget = new Budget({ store, authProvider: provider, agentLimits: agentLimitsFor(store.dataDir) }, { now: () => clock });
    fakes = fakeSessions();
    const manager = new SessionManager(
      {
        store,
        authProvider: provider,
        loomwrightPath: makePluginDir(tmp),
        stopGraceMs: 10,
        baseEnv: { PATH: "/usr/bin" },
        admission: admissionFor(budget, provider.id, undefined, undefined, (request) => startHold(store, request, clock, readers)),
      },
      { ...fakes.deps, homeDir: home, now: () => clock },
    );
    const message = brainMessageHandler({
      now: () => clock,
      timeZone: () => "UTC",
      loomwright: () => ({ ok: false, reason: "not_installed (test)" }),
      macState: (s, at) => macStateLine(s, at, readers),
    });
    loop = new EventLoop({ store, handlers: { message }, sessions: manager }, { now: () => clock });
  });

  /** A Manager wake for a pending card, as `run-events.ts` queues one. */
  function managerWake(): number {
    const card = requestApproval(store, { agent: MANAGER, sessionId: null, action: "Lane L37 asks", payload: {}, source: "tool", notify: false }, clock).id;
    return enqueueEvent(store, { kind: "message", payload: { agent: MANAGER, text: "Lane L37 has a question." }, sourceRef: `lw-manager-question:${card}` }, clock).id;
  }

  // The bit has not been read in a real short wake, so the same night must hold with it set too.
  it.each([
    ["with the graphics bit clear", SHORT_WAKE],
    ["with the graphics bit set, against every sign so far", { ...SHORT_WAKE, capabilities: 15 }],
  ])("the live case, %s: nothing starts in the 45-second wakes, the wake is kept, and it starts once the lid is open", async (_, reading) => {
    power = reading;
    wokeAt = T0.toISOString();
    const id = managerWake();
    for (let night = 0; night < 3; night++) {
      for (let s = 0; s < 45; s += 15) {
        await loop.tick();
        later(15_000);
      }
      later(15 * 60_000);
      asleep = (asleep as number) + 15 * 60_000;
      wokeAt = clock.toISOString();
    }
    expect(sessions()).toBe(0);
    expect(getBrainMessageByQueueId(store, id)?.status).toBe("parked");
    // One line in the audit log however long the night is, and no attempts burnt on it.
    expect(parked()).toEqual(["mac_short_wake"]);
    expect(getQueueRow(store, id)).toMatchObject({ status: "pending", attempts: 1 });

    power = AWAKE;
    await loop.tick();
    expect(getBrainMessageByQueueId(store, id)?.status).toBe("running");
    expect(sessions()).toBe(1);
  });

  it("the session is told the Mac's state as it starts, not as the wake was queued", async () => {
    managerWake();
    await loop.tick();
    power = AWAKE;
    later(60_000);
    await loop.tick();
    await expect.poll(() => fakes.calls[0]?.prompts.length).toBe(1);
    const sent = JSON.stringify(fakes.calls[0]?.prompts[0]);
    expect(sent).toContain("Lane L37 has a question.");
    expect(sent).toContain(`(${clock.toISOString()}): This Mac is fully awake. The lid is open and it is plugged in, with the battery at 37%.`);
    expect(sent).not.toContain("background wake");
  });

  it("the owner's own message starts in any wake, and carries no line", async () => {
    enqueueEvent(store, { kind: "message", payload: { agent: MANAGER, text: "How is the run going?" } }, clock);
    await loop.tick();
    expect(sessions()).toBe(1);
    await expect.poll(() => fakes.calls[0]?.prompts.length).toBe(1);
    expect(JSON.stringify(fakes.calls[0]?.prompts[0])).not.toContain("The Mac, read by the kernel");
  });
});

describe("shortWakeRefusal", () => {
  const ask = (besideRuns = true) => shortWakeRefusal(store, { besideRuns }, clock, readers);

  it("a background wake that lasts two minutes is not short: a run held awake behind a closed lid still gets its Manager", () => {
    expect(ask()).toEqual({ admitted: false, reason: "mac_short_wake", retryAt: new Date(T0.getTime() + 15_000).toISOString() });
    later(SHORT_WAKE_MS - 1);
    expect(ask()).toMatchObject({ admitted: false });
    later(1);
    expect(ask()).toBeUndefined();
  });

  it("sleep between two looks starts the two minutes again", () => {
    ask();
    later(SHORT_WAKE_MS + 15 * 60_000);
    asleep = 15 * 60_000;
    expect(ask()).toMatchObject({ admitted: false });
  });

  it("holds nothing when the Mac does not say, and reads nothing for any other start", () => {
    power = undefined;
    expect(ask()).toBeUndefined();
    power = { ...SHORT_WAKE, capabilities: null };
    expect(ask()).toBeUndefined();
    power = { ...SHORT_WAKE, capabilities: 15 };
    asleep = 60_000;
    expect(ask()).toBeUndefined();
    const never = () => {
      throw new Error("read");
    };
    expect(shortWakeRefusal(store, {}, clock, { power: never, asleepSinceBoot: never, wokeAt: never })).toBeUndefined();
  });

  it("a closed lid with an outside screen: held for the first two minutes after a sleep, then never", () => {
    power = { ...AWAKE, lid_closed: true };
    wokeAt = T0.toISOString();
    later(SHORT_WAKE_MS - 1);
    expect(ask()).toMatchObject({ admitted: false, reason: "mac_short_wake" });
    later(1);
    expect(ask()).toBeUndefined();
    expect(macStateLine(store, clock, readers)).toContain("This Mac is fully awake. The lid is closed and it is plugged in");
  });

  it("an open lid starts at once, though the line does not yet call the Mac awake", () => {
    power = AWAKE;
    wokeAt = T0.toISOString();
    later(10_000);
    expect(ask()).toBeUndefined();
    expect(macStateLine(store, clock, readers)).toContain("This Mac woke 10 s ago. This may be only a short wake");
  });
});

describe("macStateLine", () => {
  it("in a background wake: the lid, the battery, the sleep, and what the Manager may not claim", () => {
    slept("2026-12-25T21:32:00.000Z", "2026-12-26T00:32:00.000Z", 3 * 60 * 60_000);
    slept("2026-12-26T00:32:45.000Z", "2026-12-26T03:52:45.000Z", 183 * 60_000);
    expect(macStateLine(store, T0, readers)).toBe(
      "The Mac, read by the kernel as you were started (2026-12-26T03:53:00.000Z): This Mac is in a background wake. It is not fully awake, and it can go back to sleep at any moment. " +
        "The lid is closed and it is on battery at 25%. It slept for 6 h 3 min of the last 6 h 21 min. That you are running does not mean it is awake: never say that it is. " +
        "Only the owner can keep it awake. Never stop, restart or drop a lane for being slow while the Mac slept.",
    );
  });

  it("the 09:23 wake with the graphics bit set: never told as awake, by the kernel's record of the sleep or by macOS's wake time alone", () => {
    power = { ...SHORT_WAKE, capabilities: 15 };
    const expected =
      "This Mac woke 15 s ago. This may be only a short wake, and it can go back to sleep at any moment. The lid is closed and it is on battery at 25%.";
    wokeAt = "2026-12-26T03:52:45.000Z";
    expect(macStateLine(store, T0, readers)).toContain(expected);
    wokeAt = undefined;
    slept("2026-12-26T03:36:00.000Z", "2026-12-26T03:52:45.000Z", 1_005_000);
    const line = macStateLine(store, T0, readers);
    expect(line).toContain(expected);
    expect(line).toContain("never say that it is.");
    expect(line).not.toContain("fully awake");
  });

  it("the graphics bit set, but no word on when the Mac last slept: not confirmed", () => {
    power = AWAKE;
    asleep = 60 * 60_000;
    expect(macStateLine(store, T0, readers)).toContain("Studio could not confirm that this Mac is fully awake: it could not read when the Mac last slept.");
    asleep = undefined;
    expect(macStateLine(store, T0, readers)).toContain("could not confirm");
  });

  it("awake after a sleep still says how long it slept; a pause is not a sleep", () => {
    power = AWAKE;
    slept("2026-12-26T02:00:00.000Z", "2026-12-26T02:30:00.000Z", 0, "pause");
    expect(macStateLine(store, T0, readers)).toMatch(/battery at 37%\.$/);
    slept("2026-12-26T02:53:00.000Z", "2026-12-26T03:39:00.000Z", 46 * 60_000);
    expect(macStateLine(store, T0, readers)).toContain("This Mac is fully awake. The lid is open and it is plugged in, with the battery at 37%. It slept for 46 min of the last 1 h.");
  });

  it("says plainly what it could not read, and guesses nothing", () => {
    power = undefined;
    const line = macStateLine(store, T0, readers);
    expect(line).toContain("Studio could not read whether this Mac is fully awake. That you are running does not mean it is awake");
    expect(line).not.toMatch(/lid|battery/);
  });
});
