// D119: "lanes at once across all runs", kept through Loomwright's own lane hold (`src/automate/lane-slots.ts`).
//
// The session gate's check (`holdForLaneSlot`) and the tick (`laneSlotsPass`) run against a real `Store`, real `.lanes`
// tables under temp checkouts, a fake `ps` (which lanes' `_lane-run` wrappers pass Loomwright's liveness proof) and a
// stub `automate-hold.sh` that keeps holds the way Loomwright's `hold-json` reports them. The last block runs the REAL
// installed `automate-hold.sh` (when this machine has one) in a temp checkout, so the arguments Studio passes and the
// `hold-json` it parses are Loomwright's own, never only this file's idea of them.
//
// Before D119 there was no lane limit at all: every case below that expects a hold or a release fails on that build
// (the module did not exist), and the wake case shows the old behaviour: a slot-held lane woke the coordinator.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LANE_SLOT_HELD_EVENT,
  LANE_SLOT_RELEASED_EVENT,
  holdForLaneSlot,
  isSlotHold,
  isSlotHoldReason,
  laneLaunchCallOf,
  laneSlotsPass,
  parseHoldJson,
  readLaneLimit,
  slotHoldReason,
  slotOwnerCommand,
  writeLaneLimit,
} from "../src/automate/lane-slots.js";
import { parseWakeDoc, wakeKeysOf } from "../src/loomwright/coordinator-wake.js";
import { waitKeysOf } from "../src/loomwright/lane-watchdog.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";

const T0 = new Date("2026-12-17T09:00:00.000Z");
const LSTART = "Thu Dec 17 08:00:00 2026";

let dir: string;
let install: string;
let store: Store;

/** Which lane wrappers run: `pid -> lane dir`. */
let alive: Map<number, string>;
const ps: PsRead = (pid) => {
  const path = alive.get(pid);
  return path === undefined ? undefined : { lstart: LSTART, command: `bash ${install}/scripts/automate-lanes.sh _lane-run ${path} --x` };
};

interface Lane {
  readonly name: string;
  readonly state: string;
  /** Its wrapper runs (in flight). */
  readonly live?: boolean;
}

let nextPid = 4000;

/** A checkout with run `run` and its `.lanes` table; returns the checkout. Links it to coordinator `session`. */
function runWith(name: string, run: string, session: number, lanes: readonly Lane[]): string {
  const co = join(dir, name);
  mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(co, ".supervisor", "automate", `${run}.md`), `# Automate Run: ${run}\n\n## Status: running\n\n## Run Config\n- parallel: 3\n`);
  let table = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  for (const l of lanes) {
    const path = join(`${co}-lanes`, run, l.name);
    mkdirSync(path, { recursive: true });
    const pid = l.live === true ? nextPid++ : null;
    if (pid !== null) alive.set(pid, path);
    table += `${l.name}\t${path}\ta.md\t${run}-${l.name}\t${pid ?? "-"}\t${pid === null ? "-" : LSTART}\t-\t${l.state}\t-\t-\n`;
  }
  writeFileSync(join(co, ".supervisor", "automate", `${run}.lanes`), table);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', 'x', ?)")
    .run(co, run, session, T0.toISOString());
  return co;
}

/** A stub `automate-hold.sh`: lane holds per run file, as `hold-json` reports them. */
function stubHold(): { run: ScriptRun; calls: string[][]; holds: Map<string, Record<string, Record<string, string>>> } {
  const holds = new Map<string, Record<string, Record<string, string>>>();
  const calls: string[][] = [];
  let tick = 0;
  const run: ScriptRun = async (script, args) => {
    calls.push([script, ...args]);
    const [verb, rf] = args;
    const lanes = holds.get(rf as string) ?? {};
    holds.set(rf as string, lanes);
    const lane = args[args.indexOf("--lane") + 1] as string;
    if (verb === "hold-json") return { code: 0, stdout: JSON.stringify({ run: null, lanes }), stderr: "" };
    if (verb === "hold") {
      const since = `2026-12-17T09:00:${String(10 + tick++).padStart(2, "0")}Z`;
      lanes[lane] = { state: "held", by: "owner", since, reason: args[args.indexOf("--reason") + 1] as string, scope: "lane" };
      return { code: 0, stdout: `automate-hold: held — ${lane} — owner since ${since}\n`, stderr: "" };
    }
    if (verb === "release") {
      delete lanes[lane];
      return { code: 0, stdout: `automate-hold: releasing — ${lane} — owner\nautomate-hold: released — ${lane}\n`, stderr: "" };
    }
    return { code: 2, stdout: "", stderr: "unknown" };
  };
  return { run, calls, holds };
}

const launch = (co: string, run: string, lane: string, tail = "--owner-command '/loomwright:automate --resume r'"): string =>
  `bash ${install}/scripts/automate-lanes.sh lane-launch ${join(`${co}-lanes`, run, lane)} ${tail}`;

const events = (kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "d119-slots-"));
  install = join(dir, "install");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#!/bin/bash\n");
  writeFileSync(join(install, "scripts", "automate-hold.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(dir, "data") });
  alive = new Map();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the owner's limit", () => {
  it("unset by default; a whole number 1..32 is saved and recorded; null unsets; a bad file is no limit", () => {
    expect(readLaneLimit(store.dataDir)).toEqual({ state: "unset", lanes_at_once: null });
    expect(writeLaneLimit(store, 3, T0)).toEqual({ state: "set", lanes_at_once: 3 });
    expect(events("automate_lane_limit_set")).toEqual([{ lanes_at_once: 3 }]);
    expect(() => writeLaneLimit(store, 0, T0)).toThrow(RangeError);
    expect(() => writeLaneLimit(store, 33, T0)).toThrow(RangeError);
    expect(writeLaneLimit(store, null, T0)).toEqual({ state: "unset", lanes_at_once: null });
    mkdirSync(join(store.dataDir, "config"), { recursive: true });
    writeFileSync(join(store.dataDir, "config", "lane-limit.json"), '{"lanes_at_once": "3"}');
    expect(readLaneLimit(store.dataDir)).toMatchObject({ state: "invalid", lanes_at_once: null });
  });

  it("a slot hold's reason and command are the marker, and only that reason is the kernel's", () => {
    expect(slotHoldReason(3, 3)).toBe("lane slots full: 3 of 3 lanes at once across all runs (Studio)");
    expect(isSlotHoldReason(slotHoldReason(4, 3))).toBe(true);
    expect(isSlotHoldReason("hold the merge-heavy lanes")).toBe(false);
    expect(isSlotHold({ state: "held", by: "owner", reason: slotHoldReason(3, 3) })).toBe(true);
    expect(isSlotHold({ state: "releasing", by: "owner", reason: slotHoldReason(3, 3) })).toBe(false);
    expect(isSlotHold({ state: "held", by: "rule", reason: slotHoldReason(3, 3) })).toBe(false);
    expect(slotOwnerCommand(3)).toBe("Studio setting: lanes at once across all runs = 3");
  });

  it("reads the lane-launch forms the coordinator runs, and nothing else", () => {
    expect(laneLaunchCallOf("bash /i/scripts/automate-lanes.sh lane-launch /c-lanes/r/L5 --owner-command 'x'")).toEqual({ script: "/i/scripts/automate-lanes.sh", dir: "/c-lanes/r/L5" });
    expect(laneLaunchCallOf("bash /i/scripts/automate-lanes.sh lane-launch /c-lanes/r/L5 --continue --owner-command 'x'")).toMatchObject({ dir: "/c-lanes/r/L5" });
    expect(laneLaunchCallOf("bash /i/scripts/automate-helpers.sh lane-launch /c-lanes/r/L5")).toMatchObject({ dir: "/c-lanes/r/L5" });
    expect(laneLaunchCallOf("bash /i/scripts/automate-lanes.sh lane-status x --json")).toBeUndefined();
    expect(laneLaunchCallOf("bash /i/scripts/automate-lanes.sh lane-launch --help")).toBeUndefined();
    expect(laneLaunchCallOf("bash relative/automate-lanes.sh lane-launch /c-lanes/r/L5")).toBeUndefined();
  });
});

describe("at the start: the coordinator's lane-launch while the slots are full", () => {
  it("holds the lane through Loomwright's writer first (3 of 3 in flight across two runs)", async () => {
    runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "running", live: true }]);
    // Run b's L2 was just created by its coordinator's lane-create and is not running yet.
    const b = runWith("b", "automate-b", 200, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "created" }]);
    writeLaneLimit(store, 3, T0);
    const hold = stubHold();
    const out = await holdForLaneSlot(store, launch(b, "automate-b", "L2"), { run: hold.run, ps, now: () => T0 });
    expect(out).toMatchObject({ kind: "held", lane: "L2", in_flight: 3, limit: 3 });
    expect(hold.calls).toEqual([
      [
        join(install, "scripts", "automate-hold.sh"),
        "hold",
        join(b, ".supervisor", "automate", "automate-b.md"),
        "--lane",
        "L2",
        "--by",
        "owner",
        "--reason",
        "lane slots full: 3 of 3 lanes at once across all runs (Studio)",
        "--owner-command",
        "Studio setting: lanes at once across all runs = 3",
      ],
    ]);
    expect(events(LANE_SLOT_HELD_EVENT)).toMatchObject([{ parent_run_id: "automate-b", lane: "L2", in_flight: 3, limit: 3, at: "launch" }]);
  });

  it("holds nothing with a slot free, with no limit, or for a lane already in flight", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "created" }]);
    const hold = stubHold();
    const deps = { run: hold.run, ps, now: () => T0 };
    expect(await holdForLaneSlot(store, launch(a, "automate-a", "L2"), deps)).toMatchObject({ kind: "none", why: "limit unset" });
    writeLaneLimit(store, 2, T0);
    expect(await holdForLaneSlot(store, launch(a, "automate-a", "L2"), deps)).toMatchObject({ kind: "none", why: "a slot is free" });
    writeLaneLimit(store, 1, T0);
    expect(await holdForLaneSlot(store, launch(a, "automate-a", "L1", "--continue"), deps)).toMatchObject({ kind: "none", why: "the lane is in flight" });
    expect(await holdForLaneSlot(store, "bash /x/automate-lanes.sh lane-status r --json", deps)).toMatchObject({ kind: "none" });
    expect(hold.calls).toEqual([]);
  });

  it("a run linked twice (the same checkout spelled two ways) is one run: its live lane reads in flight, never held", async () => {
    // `lane_runs` is UNIQUE on the checkout as written, so `/w/a` and `/w/a/` can both be open for one run; both resolve
    // to the same checkout and lanes root. The count keeps the run once; the gate must read the lane under that same row
    // (PR #502's review: the count kept the lowest id while the gate's lookup took the highest, so a live lane read
    // "not in flight" and was held).
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }]);
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 101, 'lw-manager', 'x', ?)")
      .run(`${a}/`, "automate-a", T0.toISOString());
    writeLaneLimit(store, 1, T0);
    const hold = stubHold();
    expect(await holdForLaneSlot(store, launch(a, "automate-a", "L1", "--continue"), { run: hold.run, ps, now: () => T0 })).toMatchObject({ kind: "none", why: "the lane is in flight" });
    expect(hold.calls).toEqual([]);
  });

  it("an unreadable ps holds nothing (fails toward the lane starting, as Loomwright's own reader does)", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "created" }]);
    writeLaneLimit(store, 1, T0);
    const hold = stubHold();
    const broken: PsRead = () => {
      throw new Error("ps timed out");
    };
    expect(await holdForLaneSlot(store, launch(a, "automate-a", "L2"), { run: hold.run, ps: broken, now: () => T0 })).toMatchObject({ kind: "none", why: "the lanes in flight can't be read" });
    expect(hold.calls).toEqual([]);
  });
});

describe("on the tick: release the oldest slot hold while a slot is free", () => {
  const deps = (run: ScriptRun) => ({ run, ps, now: () => T0, installOf: () => install, envOf: () => ({ PATH: "/usr/bin" }) });

  it("releases in Loomwright's since order, one per free slot, and keeps the rest", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "held_for_load" }, { name: "L3", state: "held_for_load" }]);
    writeLaneLimit(store, 2, T0);
    const hold = stubHold();
    const rf = join(a, ".supervisor", "automate", "automate-a.md");
    hold.holds.set(rf, {
      L3: { state: "held", by: "owner", since: "2026-12-17T08:10:00Z", reason: slotHoldReason(2, 2) },
      L2: { state: "held", by: "owner", since: "2026-12-17T08:20:00Z", reason: slotHoldReason(2, 2) },
    });
    const seen = await laneSlotsPass(store, deps(hold.run));
    const releases = hold.calls.filter((c) => c[1] === "release");
    expect(releases).toEqual([[join(install, "scripts", "automate-hold.sh"), "release", rf, "--lane", "L3", "--owner-command", "Studio setting: lanes at once across all runs = 2"]]);
    expect(events(LANE_SLOT_RELEASED_EVENT)).toMatchObject([{ lane: "L3", in_flight: 1, limit: 2 }]);
    expect(seen).toMatchObject({ in_flight: 1, held: [{ lane: "L2", reason: slotHoldReason(2, 2) }] });
  });

  it("releases nothing while full, and never an owner's own hold (no slot marker)", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "held_for_load" }, { name: "L3", state: "held_for_load" }]);
    writeLaneLimit(store, 1, T0);
    const hold = stubHold();
    const rf = join(a, ".supervisor", "automate", "automate-a.md");
    hold.holds.set(rf, {
      L2: { state: "held", by: "owner", since: "2026-12-17T08:10:00Z", reason: slotHoldReason(1, 1) },
      L3: { state: "held", by: "owner", since: "2026-12-17T08:00:00Z", reason: "the owner's own hold" },
    });
    await laneSlotsPass(store, deps(hold.run));
    expect(hold.calls.filter((c) => c[1] === "release")).toEqual([]);
    writeLaneLimit(store, 5, T0);
    await laneSlotsPass(store, deps(hold.run));
    expect(hold.calls.filter((c) => c[1] === "release").map((c) => c[4])).toEqual(["L2"]);
  });

  it("unsetting the limit releases every slot hold", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "held_for_load" }, { name: "L3", state: "held_for_load" }]);
    const hold = stubHold();
    const rf = join(a, ".supervisor", "automate", "automate-a.md");
    hold.holds.set(rf, {
      L2: { state: "held", by: "owner", since: "2026-12-17T08:10:00Z", reason: slotHoldReason(1, 1) },
      L3: { state: "held", by: "owner", since: "2026-12-17T08:11:00Z", reason: slotHoldReason(1, 1) },
    });
    await laneSlotsPass(store, deps(hold.run));
    expect(hold.calls.filter((c) => c[1] === "release").map((c) => c[4])).toEqual(["L2", "L3"]);
  });

  it("while full, a lane Loomwright held for load (no hold of its own) is slot-held, so lane-wait does not start it", async () => {
    const a = runWith("a", "automate-a", 100, [{ name: "L1", state: "running", live: true }, { name: "L2", state: "held_for_load" }]);
    writeLaneLimit(store, 1, T0);
    const hold = stubHold();
    const seen = await laneSlotsPass(store, deps(hold.run));
    expect(hold.calls.filter((c) => c[1] === "hold").map((c) => [c[2], c[4], c[8]])).toEqual([[join(a, ".supervisor", "automate", "automate-a.md"), "L2", slotHoldReason(1, 1)]]);
    expect(events(LANE_SLOT_HELD_EVENT)).toMatchObject([{ lane: "L2", at: "tick" }]);
    expect(seen.held).toMatchObject([{ lane: "L2" }]);
  });
});

describe("a slot-held lane is the kernel's: no coordinator wake (D63), no stuck wait (D87)", () => {
  // A lane row's own `hold` is Loomwright's (pinned against the real `lane-status --json` in the last block).
  const doc = (hold: unknown) =>
    JSON.stringify({ run_status: "running", lanes: [{ lane: "L1", state: "running" }, { lane: "L2", state: "held_for_load", hold }], waves: [] });

  it("Loomwright's load hold still wakes; the kernel's slot hold does not", () => {
    const load = parseWakeDoc(doc(null));
    expect(load === undefined ? [] : wakeKeysOf(load)).toEqual(["state L2 held_for_load"]);
    const slot = parseWakeDoc(doc({ state: "held", by: "owner", since: "2026-12-17T09:00:00Z", reason: slotHoldReason(3, 3), scope: "lane" }));
    expect(slot === undefined ? ["unparsed"] : wakeKeysOf(slot)).toEqual([]);
    expect(slot === undefined ? ["unparsed"] : waitKeysOf(slot)).toEqual([]);
    const owner = parseWakeDoc(doc({ state: "held", by: "owner", since: "2026-12-17T09:00:00Z", reason: "hold this one", scope: "lane" }));
    expect(owner === undefined ? [] : wakeKeysOf(owner)).toEqual(["state L2 held_for_load"]);
  });
});

// ---- Loomwright's own writer -----------------------------------------------------------------------------------

const REAL_INSTALL = join(process.env.HOME ?? "/nonexistent", ".claude", "plugins", "cache", "atelier", "loomwright", "18.24.2");
const realHold = join(REAL_INSTALL, "scripts", "automate-hold.sh");
const realLanes = join(REAL_INSTALL, "scripts", "automate-lanes.sh");

describe.skipIf(!existsSync(realHold))("the real automate-hold.sh (18.24.2) takes these exact arguments", () => {
  it("hold, check, hold-json and release, in a temp checkout with no notifier and no resumer", () => {
    const co = join(dir, "real");
    mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
    const rf = join(co, ".supervisor", "automate", "automate-2026-12-17-000000.md");
    writeFileSync(rf, "# Automate Run: automate-2026-12-17-000000\n\n## Status: running\n\n## Run Config\n- parallel: 3\n\n## Progress\n");
    // Loomwright's `hold-json` lists only lanes in the run's `.lanes` table (`lane-create` writes the row before `lane-launch`).
    writeFileSync(join(co, ".supervisor", "automate", "automate-2026-12-17-000000.lanes"), `L5\t${join(`${co}-lanes`, "automate-2026-12-17-000000", "L5")}\ta.md\t-\t-\t-\t-\tcreated\t-\t-\n`);
    const env = { ...process.env, LOOMWRIGHT_HOLD_NOTIFY_CMD: "/usr/bin/true", LOOMWRIGHT_HOLD_AUTO_RESUME: join(dir, "no-resumer.sh"), LOOMWRIGHT_HOLD_RULE_FILE: join(dir, "no-rule.json") };
    writeFileSync(join(dir, "no-resumer.sh"), "exit 0\n");
    const sh = (...args: string[]): string => execFileSync("/bin/bash", [realHold, ...args], { cwd: co, env, encoding: "utf8" });
    const held = sh("hold", rf, "--lane", "L5", "--by", "owner", "--reason", slotHoldReason(3, 3), "--owner-command", slotOwnerCommand(3));
    expect(held).toMatch(/^automate-hold: held — L5 — owner since /);
    expect(sh("check", rf, "--lane", "L5")).toMatch(/^hold: owner since /);
    const parsed = parseHoldJson(sh("hold-json", rf));
    expect(parsed?.run).toBeNull();
    expect(isSlotHold(parsed?.lanes.get("L5"))).toBe(true);
    // The REAL `lane-status --json` (read-only) carries each lane's own hold on its row (18.24.2 `status-read.sh`:
    // `. + {hold: ($hj.lanes[.lane] // null)}`), beside the run's top-level hold: the field `parseWakeDoc` reads.
    const statusOut = execFileSync("/bin/bash", [realLanes, "lane-status", rf, "--json"], { cwd: co, env, encoding: "utf8" });
    const status = JSON.parse(statusOut.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "{}") as { lanes?: Record<string, unknown>[]; hold?: unknown };
    expect(status.hold).toBeNull();
    const row = status.lanes?.find((l) => l.lane === "L5");
    expect(row?.hold).toEqual({ state: "held", by: "owner", since: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as unknown, reason: slotHoldReason(3, 3), scope: "lane" });
    expect(isSlotHold(row?.hold)).toBe(true);
    // The table says `created` here (nothing was launched). A launch Loomwright refused for this hold reads
    // `held_for_load` on the same row; with the real row's hold, that reads quiet. That both show together on a live
    // lane is the one thing only a live held lane proves (docs/OPEN_QUESTIONS.md, D119).
    const asLaunched = statusOut.replace(/"state":"created"/, '"state":"held_for_load"');
    expect(parseWakeDoc(asLaunched)?.lanes.find((l) => l.lane === "L5")?.state).toBe("held_for_slot");
    expect(parseWakeDoc(statusOut)?.lanes.find((l) => l.lane === "L5")?.state).toBe("created");
    const released = sh("release", rf, "--lane", "L5", "--owner-command", slotOwnerCommand(3));
    expect(released).toContain("automate-hold: released — L5");
    expect(parseHoldJson(sh("hold-json", rf))?.lanes.size).toBe(0);
  });
});
