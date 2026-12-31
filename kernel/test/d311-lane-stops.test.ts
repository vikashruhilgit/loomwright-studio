// D311: a Stop or a Kill of a run is done only when every lane really stopped. A stop that left a lane running, or that
// a kernel restart cut short, is tried again a limited number of times, in the same mode, and then the owner is told once.
// Never a real Loomwright, process or model: the script, `ps` and the signal are fakes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { LANE_AUTH_EVENT, LANE_STOP_EVENT, LANE_WATCH_MS, laneStopsDue, startLaneStopTimer, stopAllLanes, watchLanes } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { LANE_STOP_GAVE_UP_EVENT, LANE_STOP_RETRY_MS, LANE_STOP_TRIES, stopRunLanes } from "../src/loomwright/lane-stops.js";
import type { StopLaneDeps } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";
import { makePluginDir } from "./session-fakes.js";

const RUN = "automate-2026-12-30-100000";
const T0 = Date.parse("2026-12-30T10:00:00.000Z");
const LSTART = "Wed Dec 30 01:00:00 2026";

let dir: string;
let co: string;
let install: string;
let store: Store;
/** The processes that run: pid to its start and command. */
let procs: Map<number, { lstart: string; command: string }>;
let signals: number[];
let scripts: { args: string[]; grace: string | undefined }[];
/** The pids that end when sent TERM. */
let obeys: Set<number>;
let psFails: boolean;
let killed: number[];

const lanePath = (lane: string): string => `${co}-lanes/${RUN}/${lane}`;
const laneProc = (lane: string, lstart = LSTART) => ({ lstart, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${lanePath(lane)} x` });
const row = (lane: string, pid: number, state = "launched", lstart = LSTART): string => `${lane}\t${lanePath(lane)}\t${lane}.md\tr-${lane}\t${pid}\t${lstart}\ts\t${state}\t-\t-`;
const table = (...rows: string[]): void => writeFileSync(join(co, ".supervisor", "automate", `${RUN}.lanes`), `#h\n${rows.join("\n")}\n`);

const deps: StopLaneDeps = {
  run: async (_script, args, opts) => {
    scripts.push({ args: [...args], grace: (opts as { env?: NodeJS.ProcessEnv }).env?.LOOMWRIGHT_LANES_STOP_GRACE_S });
    return { code: 1, stdout: "lane-remove: refused: dirty working tree\n", stderr: "" };
  },
  ps: (pid) => {
    if (psFails) throw new Error("ps timed out");
    return procs.get(pid);
  },
  signal: (pid) => {
    signals.push(pid);
    if (obeys.has(pid)) procs.delete(pid);
  },
  sleep: async () => undefined,
};

const sessions = () => ({
  getSession: (id: number) => store.prepare<[number], { status: string; loomwright_path: string | null; agent: string | null }>("SELECT status, loomwright_path, agent FROM sessions WHERE id = ?").get(id),
  stopSession: async (id: number) => {
    killed.push(id);
    store.prepare("UPDATE sessions SET status = 'stopped' WHERE id = ?").run(id);
  },
});

/** A linked run whose coordinator `id` ended with `reason` (`undefined`: still running). */
function linked(id: number, reason?: string): void {
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (?, 'lw-manager', ?, ?, ?)").run(id, reason === undefined ? "running" : "stopped", co, install);
  if (reason !== undefined) store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(new Date(T0).toISOString(), id, JSON.stringify({ reason }));
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', 'x', ?) ON CONFLICT (checkout, parent_run_id) DO UPDATE SET coordinator_session = excluded.coordinator_session")
    .run(co, RUN, id, new Date(T0).toISOString());
}

const events = (kind: string): Record<string, unknown>[] => store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p) as Record<string, unknown>);
const notices = () => store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications ORDER BY id").all();
const settle = async (): Promise<void> => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};
/** One watch pass, `n` retry periods and a little after the start, its stops finished. */
const pass = async (n: number): Promise<void> => {
  watchLanes(store, sessions(), new Date(T0 + n * (LANE_STOP_RETRY_MS + 5_000)), deps);
  await settle();
};
/** A kernel restart: everything held in memory is gone, the ledger stays. */
const restart = (): void => {
  store.close();
  store = new Store({ dataDir: join(dir, "data") });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "d311-"));
  co = join(dir, "repo");
  mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(co, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: x\n\n## Status: running\n\n## Run Config\n- parallel: 2\n`);
  install = makePluginDir(dir);
  store = new Store({ dataDir: join(dir, "data") });
  procs = new Map();
  signals = [];
  scripts = [];
  obeys = new Set();
  psFails = false;
  killed = [];
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a stop that left a lane running (A1)", () => {
  it("is tried again, for that lane alone, and is done once it ended", async () => {
    linked(1, "owner_stop");
    table(row("L1", 11), row("L2", 12));
    procs.set(11, laneProc("L1")).set(12, laneProc("L2"));
    obeys.add(11);
    await pass(0);
    expect(events(LANE_STOP_EVENT)).toMatchObject([{ mode: "stop", try: 1, done: false, left: ["L2"] }]);
    obeys.add(12);
    await pass(1);
    expect(signals).toEqual([11, 12, 12]);
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ mode: "stop", why: "owner_stop", try: 2, done: true, left: [], lanes: [{ lane: "L1", outcome: "stopped" }, { lane: "L2", outcome: "stopped" }] });
    await pass(2);
    expect(events(LANE_STOP_EVENT)).toHaveLength(2);
    expect(notices()).toEqual([]);
  });

  it("waits between tries, stops trying at the limit and tells the owner once, naming the lane and what to press", async () => {
    linked(1, "owner_stop");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    await pass(0);
    await pass(0.5);
    expect(events(LANE_STOP_EVENT)).toHaveLength(1);
    for (let n = 1; n < LANE_STOP_TRIES + 3; n++) await pass(n);
    expect(events(LANE_STOP_EVENT)).toHaveLength(LANE_STOP_TRIES);
    expect(events(LANE_STOP_GAVE_UP_EVENT)).toMatchObject([{ parent_run_id: RUN, why: "owner_stop", left: ["L2"] }]);
    // D312: its link opens the lane that still runs.
    expect(events("notification_created").at(-1)).toMatchObject({ about: { run: RUN, lane: "L2" } });
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.title).toBe("Lane L2 may still be running after your Stop");
    expect(notices()[0]?.body).toContain("press Stop on L2");
    // The owner's Stop never turned into a Kill.
    expect(scripts.every((s) => s.grace === undefined)).toBe(true);
    expect(events(LANE_STOP_EVENT).every((e) => e.mode === "stop")).toBe(true);
  });

  it("goes on after a kernel restart where it was, and never tells the owner twice", async () => {
    linked(1, "owner_kill");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    for (let n = 0; n < LANE_STOP_TRIES + 3; n++) {
      await pass(n);
      restart();
    }
    expect(events(LANE_STOP_EVENT).map((e) => e.try)).toEqual(Array.from({ length: LANE_STOP_TRIES }, (_, i) => i + 1));
    expect(scripts.every((s) => s.grace === "0")).toBe(true);
    expect(notices()).toHaveLength(1);
  });

  it("never signals a process whose identity can't be read or is not the lane's", async () => {
    linked(1, "owner_stop");
    table(row("L1", 11), row("L2", 12));
    procs.set(11, laneProc("L1")).set(12, { lstart: "Wed Dec 30 09:00:00 2026", command: "vim" });
    psFails = true;
    await pass(0);
    expect(signals).toEqual([]);
    expect(events(LANE_STOP_EVENT)[0]).toMatchObject({ done: false, left: ["L1", "L2"] });
    psFails = false;
    obeys.add(11);
    await pass(1);
    expect(signals).toEqual([11]);
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ done: true });
  });

  it("leaves a lane the owner started again since", async () => {
    linked(1, "owner_stop");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    await pass(0);
    const later = "Thu Dec 31 23:00:00 2026";
    procs.delete(12);
    procs.set(99, laneProc("L2", later));
    table(row("L2", 99, "launched", later));
    await pass(1);
    expect(signals).toEqual([12]);
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ done: true, left: [] });
    // It runs again, so it is never recorded as stopped.
    expect(events(LANE_STOP_EVENT)[1]?.lanes).toEqual([{ lane: "L2", outcome: "started_again", detail: "it was started again after this stop, so it was left running" }]);
  });

  it("records a lane that is gone from the table as stopped", async () => {
    linked(1, "owner_stop");
    table(row("L1", 11), row("L2", 12));
    procs.set(11, laneProc("L1")).set(12, laneProc("L2"));
    obeys.add(11);
    await pass(0);
    procs.delete(12);
    table(row("L1", 11));
    await pass(1);
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ done: true, lanes: [{ lane: "L1", outcome: "stopped" }, { lane: "L2", outcome: "stopped", detail: "it ended after an earlier try" }] });
  });

  it("does not take a new Stop all with it: that one also stops a lane started again", async () => {
    linked(1, "owner_kill");
    table(row("L1", 11), row("L2", 12));
    procs.set(11, laneProc("L1")).set(12, laneProc("L2"));
    await pass(0);
    const later = "Thu Dec 31 23:00:00 2026";
    procs.delete(12);
    procs.set(99, laneProc("L2", later));
    table(row("L1", 11), row("L2", 99, "launched", later));
    obeys.add(11).add(99);
    // The try is under way when Stop all comes.
    watchLanes(store, sessions(), new Date(T0 + LANE_STOP_RETRY_MS + 5_000), deps);
    const all = await stopAllLanes(store, sessions(), deps, () => new Date(T0 + LANE_STOP_RETRY_MS + 6_000));
    expect(signals).toContain(99);
    expect(all).toMatchObject([{ lanes: expect.arrayContaining([expect.objectContaining({ lane: "L2", outcome: "stopped" })]) }]);
  });

  it("is over once another session coordinates the run", async () => {
    linked(1, "owner_stop");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    await pass(0);
    linked(2);
    await pass(1);
    expect(events(LANE_STOP_EVENT)).toHaveLength(1);
  });

  it("whose lanes could not be read is tried again, and says so when they never can", async () => {
    linked(1, "owner_stop");
    mkdirSync(join(co, ".supervisor", "automate", `${RUN}.lanes`));
    for (let n = 0; n < LANE_STOP_TRIES + 1; n++) await pass(n);
    expect(events(LANE_STOP_EVENT)).toHaveLength(LANE_STOP_TRIES);
    expect(notices()).toMatchObject([{ title: "Studio could not check that every lane stopped" }]);
  });

  it("does not start old stops again: one recorded before this has no try number", async () => {
    linked(1, "owner_stop");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', 1, ?)").run(new Date(T0).toISOString(), LANE_STOP_EVENT, JSON.stringify({ lane_run: 1, mode: "stop", why: "owner_stop", lanes: [{ lane: "L2", outcome: "term_sent" }] }));
    await pass(1);
    expect(scripts).toEqual([]);
  });
});

describe("Stop all, with the loop stopped (A1)", () => {
  it("is tried again while the switch is on, and finishes one a restart cut short", async () => {
    linked(1, "stop_requested");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    engageKillSwitch(store, new Date(T0).toISOString());
    // The kernel died before it reached the lanes.
    restart();
    laneStopsDue(store, sessions(), new Date(T0 + 1_000), deps);
    await settle();
    expect(events(LANE_STOP_EVENT)).toMatchObject([{ mode: "kill", why: "stop_all", try: 1, left: ["L2"] }]);
    obeys.add(12);
    laneStopsDue(store, sessions(), new Date(T0 + 2_000 + LANE_STOP_RETRY_MS), deps);
    await settle();
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ mode: "kill", try: 2, done: true });
  });

  it("does not take a Kill that began before it for its own, though written down after it", async () => {
    linked(1, "owner_kill");
    table(row("L1", 11), row("L2", 12));
    procs.set(11, laneProc("L1")).set(12, laneProc("L2"));
    obeys.add(11).add(12).add(99);
    const later = "Thu Dec 31 23:00:00 2026";
    let halted = false;
    // L2 was ended and started again while L1 was still being stopped; then Stop all, and the kernel ended before the lanes.
    await stopRunLanes(store, sessions(), store.prepare<[], LaneRunRow>("SELECT * FROM lane_runs").get()!, "kill", "owner_kill", {
      ...deps,
      signal: (pid, sig) => {
        deps.signal!(pid, sig);
        if (halted || pid !== 12) return;
        halted = true;
        procs.set(99, laneProc("L2", later));
        table(row("L1", 11), row("L2", 99, "launched", later));
        engageKillSwitch(store, new Date(T0 + 1_000).toISOString());
      },
    }, { now: () => new Date(halted ? T0 + 2_000 : T0) });
    expect(procs.has(99)).toBe(true);
    restart();
    laneStopsDue(store, sessions(), new Date(T0 + 20_000), deps);
    await settle();
    expect(procs.has(99)).toBe(false);
  });

  it("has a timer of its own, which does nothing while the switch is off", async () => {
    linked(1, "stop_requested");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const end = startLaneStopTimer(store, sessions(), () => new Date(T0), deps);
      vi.advanceTimersByTime(LANE_WATCH_MS);
      await settle();
      expect(scripts).toEqual([]);
      engageKillSwitch(store, new Date(T0).toISOString());
      vi.advanceTimersByTime(LANE_WATCH_MS);
      await settle();
      expect(events(LANE_STOP_EVENT)).toHaveLength(1);
      end();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on after the switch is released", async () => {
    linked(1, "stop_requested");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    engageKillSwitch(store, new Date(T0).toISOString());
    expect(await stopAllLanes(store, sessions(), deps, () => new Date(T0))).toMatchObject([{ lanes: [{ lane: "L2", outcome: "term_sent" }] }]);
    releaseKillSwitch(store, new Date(T0 + 1_000).toISOString());
    obeys.add(12);
    await pass(1);
    expect(events(LANE_STOP_EVENT)[1]).toMatchObject({ why: "stop_all", try: 2, done: true });
  });

  it("does not settle for a gentler stop already under way", async () => {
    linked(1, "owner_stop");
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    watchLanes(store, sessions(), new Date(T0), deps);
    await stopAllLanes(store, sessions(), deps, () => new Date(T0));
    expect(events(LANE_STOP_EVENT)).toMatchObject([{ mode: "stop", why: "owner_stop" }, { mode: "kill", why: "stop_all", try: 1 }]);
  });
});

describe("a run found on a key (A2)", () => {
  const onKey = (): void => {
    const root = `${co}-lanes/${RUN}`;
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "L2.stream.log"), `${JSON.stringify({ type: "system", subtype: "init", session_id: "s2", apiKeySource: "ANTHROPIC_API_KEY" })}\n`);
  };

  it("has its stop tried again until the lane ended", async () => {
    linked(1);
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    onKey();
    await pass(0);
    expect(killed).toEqual([1]);
    obeys.add(12);
    await pass(1);
    expect(events(LANE_AUTH_EVENT)).toHaveLength(1);
    expect(events(LANE_STOP_EVENT)).toMatchObject([{ why: LANE_AUTH_EVENT, try: 1, done: false }, { why: LANE_AUTH_EVENT, try: 2, done: true }]);
  });

  it("is stopped after a restart that came between the record and the stop", async () => {
    linked(1);
    table(row("L2", 12));
    procs.set(12, laneProc("L2"));
    onKey();
    // The record is written; the stop is lost with the kernel.
    watchLanes(store, sessions(), new Date(T0), { ...deps, run: () => new Promise(() => undefined) });
    await settle();
    expect(events(LANE_AUTH_EVENT)).toHaveLength(1);
    expect(events(LANE_STOP_EVENT)).toEqual([]);
    restart();
    obeys.add(12);
    await pass(1);
    expect(events(LANE_STOP_EVENT)).toMatchObject([{ why: LANE_AUTH_EVENT, mode: "kill", done: true }]);
  });
});
