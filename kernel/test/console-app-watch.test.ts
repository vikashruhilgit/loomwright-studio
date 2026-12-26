// D112: the kernel notices when the Studio app stops answering. The live case (2026-12-16): the app's main thread
// blocked inside a macOS status-item update, with the kernel fine. The app beats from a timer on that thread; a silence
// past `APP_HANG_AFTER_MS` with its pid alive is one notification and one `app_unresponsive` event, never more per
// episode, and never for an app that exited, closed, or never beat. A heartbeat is never an owner act (D51).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_EXITED_EVENT,
  APP_HANG_AFTER_MS,
  APP_HEARTBEAT_MS,
  APP_HEARTBEAT_PATH,
  APP_RESPONSIVE_EVENT,
  APP_UNRESPONSIVE_EVENT,
  APP_UNRESPONSIVE_SOURCE,
  APP_UNRESPONSIVE_TITLE,
  createAppWatch,
  pidAlive,
  APP_WAKE_GRACE_MS,
} from "../src/console/app-watch.js";
import { countsAsOwnerSeen } from "../src/console/away.js";
import type { ContributedRouteResponse, RouteCaller } from "../src/features/contribution.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";

const T0 = new Date("2026-12-16T12:00:00.000Z");
const PID = 1200;
const TICK_MS = 1_000;

let tmp: string;
let store: Store;
let clock: number;
let alive: Set<number>;
let watch: ReturnType<typeof createAppWatch>;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d112-"));
  store = new Store({ dataDir: join(tmp, "data") });
  clock = 0;
  alive = new Set([PID]);
  watch = createAppWatch({ monotonic: () => clock, isAlive: (pid) => alive.has(pid) });
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const now = (): Date => new Date(T0.getTime() + clock);

function beat(body: unknown, caller: RouteCaller = { client: "app" }): Promise<ContributedRouteResponse> {
  const route = watch.routes.find((r) => r.method === "POST" && r.path === APP_HEARTBEAT_PATH);
  if (route === undefined) throw new Error("no heartbeat route");
  return route.handler({ params: {}, query: {}, body, store, now, caller });
}

/** The loop ticking once a second for `ms`. */
function run(ms: number): void {
  for (let spent = 0; spent < ms; spent += TICK_MS) {
    clock += TICK_MS;
    void watch.pass({ store, now });
  }
}

/** The app beating on time for `ms`, the loop ticking between beats. */
async function healthy(ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += APP_HEARTBEAT_MS) {
    run(APP_HEARTBEAT_MS);
    await beat({ pid: PID });
  }
}

const notifications = () =>
  store.prepare<[], { source: string; title: string; body: string }>("SELECT source, title, body FROM notifications ORDER BY id").all();

describe("the app watch (D112)", () => {
  it("raises one notification and one event when the app goes silent past the window with its pid alive", async () => {
    await beat({ pid: PID });
    await healthy(60_000);
    expect(notifications()).toEqual([]);
    run(APP_HANG_AFTER_MS);
    expect(notifications()).toEqual([]);
    run(TICK_MS);
    expect(notifications()).toEqual([{ source: APP_UNRESPONSIVE_SOURCE, title: APP_UNRESPONSIVE_TITLE, body: expect.stringContaining("has not answered for 11 s") }]);
    expect(events(store, APP_UNRESPONSIVE_EVENT).map((e) => e.payload)).toEqual([{ pid: PID, silent_s: 11 }]);
    // Still hung an hour later: the same one episode, nothing more.
    run(60 * 60 * 1000);
    expect(notifications()).toHaveLength(1);
    expect(events(store, APP_UNRESPONSIVE_EVENT)).toHaveLength(1);
  });

  it("logs app_responsive when the beats come back, and a second hang is a second episode", async () => {
    await beat({ pid: PID });
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(1);
    expect(await beat({ pid: PID })).toEqual({ status: 200, body: { ok: true } });
    expect(events(store, APP_RESPONSIVE_EVENT).map((e) => e.payload)).toEqual([{ pid: PID, silent_s: 12 }]);
    await healthy(30_000);
    expect(notifications()).toHaveLength(1);
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(2);
  });

  it("never fires before the app has beaten once: an app that never ran, or does not beat, is never reported", () => {
    run(60 * 60 * 1000);
    expect(notifications()).toEqual([]);
    expect(events(store)).toEqual([]);
  });

  it("a silence whose pid is gone is an exit, recorded quietly: no notification", async () => {
    await beat({ pid: PID });
    alive.delete(PID);
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toEqual([]);
    expect(events(store, APP_EXITED_EVENT).map((e) => e.payload)).toEqual([{ pid: PID, silent_s: 11, was_unresponsive: false }]);
    run(60_000);
    expect(events(store, APP_EXITED_EVENT)).toHaveLength(1);
  });

  it("the owner force-quitting a hung app ends the episode as an exit", async () => {
    await beat({ pid: PID });
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(1);
    alive.delete(PID);
    run(TICK_MS);
    expect(events(store, APP_EXITED_EVENT).map((e) => e.payload)).toEqual([{ pid: PID, silent_s: 13, was_unresponsive: true }]);
    run(60_000);
    expect(notifications()).toHaveLength(1);
  });

  it("closing: true on Quit disarms the watch", async () => {
    await beat({ pid: PID });
    await beat({ pid: PID, closing: true });
    run(60 * 60 * 1000);
    expect(notifications()).toEqual([]);
    expect(events(store)).toEqual([]);
  });

  it("a late tick (the kernel itself stalled) restarts the window instead of blaming the app", async () => {
    await beat({ pid: PID });
    run(TICK_MS);
    // The kernel's loop did not run for 30 s: the app's beats may be waiting unread on the socket.
    clock += 30_000;
    void watch.pass({ store, now });
    expect(notifications()).toEqual([]);
    await beat({ pid: PID });
    run(APP_HEARTBEAT_MS);
    expect(notifications()).toEqual([]);
  });

  it("a wake from sleep is not a silence: the live false alarm of 2026-12-25 22:43Z", async () => {
    await healthy(9_000);
    // Asleep 928 s, awake, and the app's first beat only 15 s after the wake.
    clock += 928_000;
    void watch.pass({ store, now });
    run(15_000);
    expect(notifications()).toEqual([]);
    await beat({ pid: PID });
    run(TICK_MS);
    expect(notifications()).toEqual([]);
  });

  it("a night of 45 s background wakes with an app that never gets to beat raises nothing", async () => {
    await healthy(9_000);
    for (let i = 0; i < 20; i += 1) {
      clock += 927_000;
      void watch.pass({ store, now });
      run(45_000);
    }
    expect(notifications()).toEqual([]);
    expect(events(store, APP_UNRESPONSIVE_EVENT)).toEqual([]);
  });

  it("an app still silent a minute after the wake is a hang, and the time asleep is not in its silence", async () => {
    await healthy(9_000);
    clock += 928_000;
    void watch.pass({ store, now });
    run(APP_WAKE_GRACE_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(1);
    expect(notifications()[0]?.body).toContain("has not answered for 61 s");
  });

  it("a kernel that keeps blocking for 12 s at a time still notices a silent app", async () => {
    await beat({ pid: PID });
    run(TICK_MS);
    for (let i = 0; i < 12; i += 1) {
      clock += 12_000;
      void watch.pass({ store, now });
    }
    expect(events(store, APP_UNRESPONSIVE_EVENT)).toHaveLength(1);
  });

  it("a kernel whose ticks stay late (every 6-8 s for a minute) still notices a silent app, exactly once", async () => {
    await beat({ pid: PID });
    run(TICK_MS);
    const gaps = [6_000, 7_000, 8_000, 6_500, 7_500, 6_000, 8_000, 7_000, 6_000];
    for (const gap of gaps) {
      clock += gap;
      void watch.pass({ store, now });
    }
    expect(events(store, APP_UNRESPONSIVE_EVENT)).toHaveLength(1);
    expect(notifications()).toHaveLength(1);
  });

  it("a slow kernel with a healthy app raises nothing: the beats read between late ticks keep it armed", async () => {
    await beat({ pid: PID });
    for (let i = 0; i < 10; i += 1) {
      clock += 7_000;
      void watch.pass({ store, now });
      // The app beat during the stretch; the poll phase reads it before the next tick.
      await beat({ pid: PID });
    }
    expect(notifications()).toEqual([]);
  });

  it("only an app-labelled caller beats: a session and the CLI are refused, and change nothing", async () => {
    await beat({ pid: PID });
    expect(await beat({ pid: PID }, { client: "session" })).toEqual({ status: 403, body: { error: "session_refused" } });
    expect(await beat({ pid: PID, closing: true }, { client: "session" })).toEqual({ status: 403, body: { error: "session_refused" } });
    expect(await beat({ pid: PID }, { client: "cli" })).toMatchObject({ status: 403, body: { error: "cli_refused" } });
    expect(await beat({ pid: PID, closing: true }, { client: "cli" })).toMatchObject({ status: 403, body: { error: "cli_refused" } });
    // Still armed on the app's beat: the refused closings did not disarm it.
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(1);
  });

  it("a closing from another pid does not disarm the watch; the armed pid's own closing does", async () => {
    await beat({ pid: PID });
    expect(await beat({ pid: 4321, closing: true })).toEqual({ status: 200, body: { ok: true } });
    run(APP_HANG_AFTER_MS + 2 * TICK_MS);
    expect(notifications()).toHaveLength(1);
    await beat({ pid: PID });
    await beat({ pid: PID, closing: true });
    run(60_000);
    expect(notifications()).toHaveLength(1);
  });

  it("refuses a kernel session's beat and any other body, and records nothing for them", async () => {
    expect(await beat({ pid: PID }, { client: "session" })).toEqual({ status: 403, body: { error: "session_refused" } });
    for (const body of [undefined, null, {}, { pid: "1200" }, { pid: 0 }, { pid: 1 }, { pid: 1.5 }, { pid: PID, closing: false }, { pid: PID, closing: "yes" }]) {
      expect((await beat(body)).status).toBe(400);
    }
    run(60_000);
    expect(notifications()).toEqual([]);
  });

  it("checks a pid with signal 0: this process is alive, a pid that cannot exist is not", () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2 ** 31 - 2)).toBe(false);
  });
});

describe("a heartbeat is never an owner act (D51)", () => {
  it("countsAsOwnerSeen leaves the app's heartbeat out, and still counts the app's other writes", () => {
    expect(countsAsOwnerSeen("POST", APP_HEARTBEAT_PATH, "app")).toBe(false);
    expect(countsAsOwnerSeen("POST", APP_HEARTBEAT_PATH, "cli")).toBe(false);
    expect(countsAsOwnerSeen("POST", "/pause", "app")).toBe(true);
  });
});
