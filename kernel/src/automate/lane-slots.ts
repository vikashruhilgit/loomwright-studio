// D119: "lanes at once across all runs", the owner's machine-wide lane limit, kept through Loomwright's own lane hold.
//
// Mechanism only (invariant 1): the number is the owner's (`<dataDir>/config/lane-limit.json`, `{"lanes_at_once": N}`,
// written only by `PUT /automate/lane-limit`, refused to a kernel-started session). Unset, or a file that can't be read,
// is no limit: it fails toward not holding, as Loomwright's own hold rule does.
//
// A lane holds a slot while it is in flight (`readLanesOf`: its `_lane-run` wrapper passes Loomwright's liveness proof,
// it waits on an answer, or it was answered within the resume grace), across every linked parallel run on this machine.
//
// Studio never starts, signals, refuses or relaunches a lane (D70). It acts only through Loomwright's one hold writer,
// `scripts/automate-hold.sh`, beside the admitted `automate-lanes.sh`:
// - At the start (`holdForLaneSlot`, the session gate): a coordinator's `lane-launch <lane_dir>` for a lane not in flight,
//   while the lanes in flight fill the limit, first holds that lane (`hold <run file> --lane L<n> --by owner --reason
//   'lane slots full: …' --owner-command '<the owner's setting>'`). The call then runs as it was: Loomwright reads HELD
//   (exit 4) and records the lane `held_for_load` itself.
// - On the tick (`laneSlotsDue`): while a slot is free, the oldest slot hold (Loomwright's `since`) is released through
//   `release <run file> --lane L<n>`, with the coordinator's lane env, so Loomwright's own way back starts the lane. While
//   the slots are full, a lane Loomwright itself held for load (`held_for_load` with no hold) is slot-held too, so
//   `lane-wait`'s `load_cleared` relaunch does not start it past the limit.
// A slot hold is recognised only by its reason (`isSlotHoldReason`); the kernel never releases any other hold, an
// owner's own included. Loomwright's hold record is the one record: there is no kernel table of holds.
//
// Honest limits (D119): Loomwright knows two holders, so a slot hold reads `by: owner` with the owner's setting as its
// command; a lane started outside the coordinator's own call between two ticks is not held at its start; a lane held at
// its first launch comes back through `lane-wait` (Loomwright's `hold_released` sends `--continue`, which needs a session).
import { readRunText } from "../fence/read-plain.js";
import { existsSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pageRunRemoved } from "../loomwright/removed-project.js";
import { appendEvent } from "../loop/internal.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";
import { firstLine, isLaneName, lanesRootOf, psShared, readLaneTable, readLanesOf, runScript } from "../loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../loomwright/lanes.js";
import { resolvedPath } from "../protected-paths.js";
import { parseBashCommand } from "../sessions/shell-words.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";

/** The owner's setting file, under the data dir. */
export const LANE_LIMIT_FILE = join("config", "lane-limit.json");
/** The limit's bounds: Loomwright's `--parallel` is 1 to 10 per run; several runs may share the machine. */
export const MAX_LANES_AT_ONCE = 32;
/** The owner's Save. */
export const LANE_LIMIT_SET_EVENT = "automate_lane_limit_set";
/** The kernel held a lane for a slot (at its start, or on the tick). */
export const LANE_SLOT_HELD_EVENT = "lane_slot_held";
/** The kernel released a slot hold (a slot came free, or the limit was raised or unset). */
export const LANE_SLOT_RELEASED_EVENT = "lane_slot_released";
/** A hold or release Loomwright refused, or that could not run. */
export const LANE_SLOT_FAILED_EVENT = "lane_slot_failed";
/** How often the tick runs at most. */
export const LANE_SLOTS_TICK_MS = 30_000;
/** One hold call's ceiling (it writes a line and notifies). */
const HOLD_TIMEOUT_MS = 60_000;
/** One release's ceiling: Loomwright's way back may run `lane-launch`. */
const RELEASE_TIMEOUT_MS = 10 * 60_000;

/** The lane scripts a coordinator's `lane-launch` goes through (`automate-helpers.sh` forwards lane subcommands). */
const LANE_LAUNCH_SCRIPTS: ReadonlySet<string> = new Set(["automate-lanes.sh", "automate-helpers.sh"]);

// ---- The owner's setting ------------------------------------------------------------------------------------------

export type LaneLimit =
  | { readonly state: "set"; readonly lanes_at_once: number }
  | { readonly state: "unset"; readonly lanes_at_once: null }
  | { readonly state: "invalid"; readonly lanes_at_once: null; readonly reason: string };

export function isLaneLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_LANES_AT_ONCE;
}

/** The owner's limit. Absent: `unset`. Unreadable or not `{lanes_at_once: N}`: `invalid` (no limit). */
export function readLaneLimit(dataDir: string): LaneLimit {
  let text: string;
  try {
    text = readRunText(join(dataDir, LANE_LIMIT_FILE));
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { state: "unset", lanes_at_once: null };
    return { state: "invalid", lanes_at_once: null, reason: "unreadable" };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.keys(parsed).length === 1) {
      const n = (parsed as { lanes_at_once?: unknown }).lanes_at_once;
      if (isLaneLimit(n)) return { state: "set", lanes_at_once: n };
    }
  } catch {
    // Falls through: not JSON.
  }
  return { state: "invalid", lanes_at_once: null, reason: "not_a_setting" };
}

/** Set the owner's limit (`null`: unset, the file removed) and record it. Owner route only. */
export function writeLaneLimit(store: Store, lanesAtOnce: number | null, at: Date): LaneLimit {
  if (lanesAtOnce !== null && !isLaneLimit(lanesAtOnce)) throw new RangeError(`lanes_at_once must be a whole number from 1 to ${MAX_LANES_AT_ONCE}, or null`);
  const path = join(store.dataDir, LANE_LIMIT_FILE);
  if (lanesAtOnce === null) rmSync(path, { force: true });
  else writeFileAtomic(path, `${JSON.stringify({ lanes_at_once: lanesAtOnce }, null, 2)}\n`);
  appendEvent(store, LANE_LIMIT_SET_EVENT, { sessionId: null, taskId: null }, { lanes_at_once: lanesAtOnce }, at.toISOString());
  forceLaneSlotsPass(store);
  return readLaneLimit(store.dataDir);
}

/** Whether `method path` writes the limit (any method but a read, as `isRunQueueWrite`): refused to a marked session. */
export function isLaneLimitWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/automate\/lane-limit\/?$/.test(path);
}

// ---- The slot hold's words ----------------------------------------------------------------------------------------

const REASON_HEAD = "lane slots full: ";
const REASON_TAIL = " lanes at once across all runs (Studio)";

/** A slot hold's reason: what Loomwright records and shows, and how the kernel knows its own holds. Pure. */
export function slotHoldReason(inFlight: number, limit: number): string {
  return `${REASON_HEAD}${inFlight} of ${limit}${REASON_TAIL}`;
}

/** Whether `reason` is a slot hold's (`slotHoldReason`). Pure. */
export function isSlotHoldReason(reason: unknown): boolean {
  return typeof reason === "string" && reason.startsWith(REASON_HEAD) && reason.endsWith(REASON_TAIL);
}

/** The owner command a slot hold or release carries: the owner's own setting, which the kernel applies. Pure. */
export function slotOwnerCommand(limit: number | null): string {
  return limit === null ? "Studio setting: lanes at once across all runs, unset" : `Studio setting: lanes at once across all runs = ${limit}`;
}

/** One hold as `automate-hold.sh hold-json` gives it. */
export interface HoldRecord {
  readonly state: string;
  readonly by: string | null;
  readonly since: string | null;
  readonly reason: string | null;
}

/** Whether a hold record is a live slot hold of the kernel's. Pure. */
export function isSlotHold(h: unknown): boolean {
  if (typeof h !== "object" || h === null) return false;
  const r = h as Record<string, unknown>;
  return r.state === "held" && r.by === "owner" && isSlotHoldReason(r.reason);
}

/** `hold-json`'s `{run, lanes: {L<n>: hold}}`, or `undefined` when it does not read. Pure. */
export function parseHoldJson(out: string): { readonly run: HoldRecord | null; readonly lanes: ReadonlyMap<string, HoldRecord> } | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
  } catch {
    return undefined;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return undefined;
  const d = doc as { run?: unknown; lanes?: unknown };
  const rec = (v: unknown): HoldRecord | null => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    if (typeof r.state !== "string") return null;
    const s = (k: string): string | null => (typeof r[k] === "string" ? (r[k] as string).slice(0, 300) : null);
    return { state: r.state, by: s("by"), since: s("since"), reason: s("reason") };
  };
  const lanes = new Map<string, HoldRecord>();
  if (typeof d.lanes === "object" && d.lanes !== null && !Array.isArray(d.lanes)) {
    for (const [lane, v] of Object.entries(d.lanes as Record<string, unknown>)) {
      const h = rec(v);
      if (isLaneName(lane) && h !== null) lanes.set(lane, h);
    }
  }
  return { run: rec(d.run), lanes };
}

// ---- Counting the slots -------------------------------------------------------------------------------------------

/** The lane runs to count, one per checkout and parent run (a checkout's run linked twice counts once). */
function countedRuns(store: Store): LaneRunRow[] {
  const seen = new Set<string>();
  const out: LaneRunRow[] = [];
  for (const r of openLaneRuns(store)) {
    const key = `${resolve(r.checkout)}\u0000${r.parent_run_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/** The lanes in flight on this machine: each counted run's live lanes, by lane run id. `undefined` when any can't be read. */
export function lanesInFlight(store: Store, ps: PsRead = psShared, nowMs: number = Date.now()): { readonly count: number; readonly byRun: ReadonlyMap<number, ReadonlySet<string>> } | undefined {
  const byRun = new Map<number, Set<string>>();
  let count = 0;
  for (const r of countedRuns(store)) {
    const read = readLanesOf(r.checkout, r.parent_run_id, ps, nowMs);
    if (read === undefined) return undefined;
    const lanes = new Set(read.live.map((l) => l.lane));
    byRun.set(r.id, lanes);
    count += lanes.size;
  }
  return { count, byRun };
}

/** The run file a hold names: `<checkout>/.supervisor/automate/<parent_run_id>.md`. */
function runFileOf(checkout: string, parentRunId: string): string {
  return join(checkout, ".supervisor", "automate", `${parentRunId}.md`);
}

// ---- At the start: the session gate -------------------------------------------------------------------------------

/** A `lane-launch` call as the command names it: the script's path (its install's `scripts/`) and the lane dir. */
export interface LaneLaunchCall {
  readonly script: string;
  readonly dir: string;
}

/** The `lane-launch` call `command` runs (`bash <…/automate-lanes.sh> lane-launch <lane dir> …`), else `undefined`. Pure. */
export function laneLaunchCallOf(command: string): LaneLaunchCall | undefined {
  const parsed = parseBashCommand(command);
  if (parsed.kind !== "words") return undefined;
  const [program, script, sub, dir] = parsed.words;
  if (program !== "bash" || script === undefined || !script.startsWith("/") || !LANE_LAUNCH_SCRIPTS.has(basename(script)) || sub !== "lane-launch") return undefined;
  if (dir === undefined || dir.startsWith("-")) return undefined;
  return { script, dir };
}

/** The open lane run and lane whose directory is `dir` (`<checkout>-lanes/<run>/L<n>`), or `undefined`. */
function laneRunAt(store: Store, dir: string): { readonly run: LaneRunRow; readonly lane: string } | undefined {
  const lane = basename(dir);
  if (!isLaneName(lane)) return undefined;
  const real = (p: string): string => {
    try {
      return resolvedPath(p);
    } catch {
      return p;
    }
  };
  const wanted = real(resolve(dir));
  // The same row the count keeps for a run (`countedRuns`: one per checkout and run, the lowest id), so the gate's
  // "in flight" lookup and the count agree on a run linked twice under two spellings of its checkout.
  for (const run of countedRuns(store)) {
    const root = lanesRootOf(run.checkout, run.parent_run_id);
    if (`${root}/${lane}` === resolve(dir) || `${real(root)}/${lane}` === wanted) return { run, lane };
  }
  return undefined;
}

/** What the gate's slot check did. */
export type SlotGateOutcome =
  | { readonly kind: "none"; readonly why: string }
  | { readonly kind: "held"; readonly lane_run: number; readonly lane: string; readonly in_flight: number; readonly limit: number; readonly line: string }
  | { readonly kind: "failed"; readonly lane_run: number; readonly lane: string; readonly why: string };

export interface SlotDeps {
  readonly run?: ScriptRun;
  readonly ps?: PsRead;
  readonly now: () => Date;
}

/**
 * The session gate's slot check for a coordinator's call (D119): on a `lane-launch` for a lane not in flight while the
 * lanes in flight fill the owner's limit, hold that lane through Loomwright's writer first. Never refuses the call and
 * never throws: the call runs either way, and Loomwright decides what the launch does.
 */
export async function holdForLaneSlot(store: Store, command: string, deps: SlotDeps): Promise<SlotGateOutcome> {
  try {
    const call = laneLaunchCallOf(command);
    if (call === undefined) return { kind: "none", why: "not a lane-launch" };
    const limit = readLaneLimit(store.dataDir);
    if (limit.state !== "set") return { kind: "none", why: `limit ${limit.state}` };
    const target = laneRunAt(store, call.dir);
    if (target === undefined) return { kind: "none", why: "not a lane of a linked run" };
    const script = join(dirname(call.script), "automate-hold.sh");
    if (!existsSync(script)) return { kind: "none", why: "this Loomwright has no automate-hold.sh" };
    const flight = lanesInFlight(store, deps.ps ?? psShared, deps.now().getTime());
    if (flight === undefined) return { kind: "none", why: "the lanes in flight can't be read" };
    if (flight.byRun.get(target.run.id)?.has(target.lane) === true) return { kind: "none", why: "the lane is in flight" };
    if (flight.count < limit.lanes_at_once) return { kind: "none", why: "a slot is free" };
    return await placeHold(store, deps, script, target.run, target.lane, flight.count, limit.lanes_at_once, "launch");
  } catch (err) {
    return { kind: "none", why: `the slot check could not run: ${firstLine(err instanceof Error ? err.message : String(err))}` };
  }
}

async function placeHold(store: Store, deps: SlotDeps, script: string, run: LaneRunRow, lane: string, inFlight: number, limit: number, at: "launch" | "tick"): Promise<SlotGateOutcome> {
  const reason = slotHoldReason(inFlight, limit);
  const args = ["hold", runFileOf(run.checkout, run.parent_run_id), "--lane", lane, "--by", "owner", "--reason", reason, "--owner-command", slotOwnerCommand(limit)];
  const res = await (deps.run ?? runScript)(script, args, { cwd: run.checkout, timeoutMs: HOLD_TIMEOUT_MS });
  const line = firstLine(res.stdout) || firstLine(res.stderr);
  const stamp = deps.now().toISOString();
  if (res.code !== 0 || !/^automate-hold: (held|already held)/.test(line)) {
    appendEvent(store, LANE_SLOT_FAILED_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, lane, verb: "hold", at, exit: res.code, line: line.slice(0, 300) }, stamp);
    return { kind: "failed", lane_run: run.id, lane, why: line.slice(0, 300) || `automate-hold.sh hold exited ${String(res.code)}` };
  }
  appendEvent(store, LANE_SLOT_HELD_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, lane, in_flight: inFlight, limit, at, reason, line: line.slice(0, 300) }, stamp);
  return { kind: "held", lane_run: run.id, lane, in_flight: inFlight, limit, line: line.slice(0, 300) };
}

// ---- On the tick: release, and hold Loomwright's own load holds while full ---------------------------------------

/** One slot-held lane, as the overview shows it. */
export interface SlotHeldLane {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly checkout: string;
  readonly lane: string;
  readonly since: string | null;
  readonly reason: string;
}

/** What the last pass saw. */
export interface LaneSlotsSeen {
  readonly at: string;
  /** Lanes in flight across all runs; `null` when they could not be read. */
  readonly in_flight: number | null;
  readonly held: readonly SlotHeldLane[];
  /** Runs whose holds could not be read, in words. */
  readonly unread: readonly string[];
}

export interface LaneSlotsDeps extends SlotDeps {
  /** The active Loomwright install a run's coordinator uses (`installOfSession`); `undefined` when none resolves. */
  readonly installOf: (coordinatorSession: number) => string | undefined;
  /** The coordinator's lane command env (`SessionManager.laneCommandEnv`): a release may start a lane. */
  readonly envOf: (coordinatorSession: number) => NodeJS.ProcessEnv;
}

interface PassState {
  running: boolean;
  last: number;
  seen: LaneSlotsSeen | null;
}
const PASSES = new WeakMap<Store, PassState>();

function stateOf(store: Store): PassState {
  let s = PASSES.get(store);
  if (s === undefined) {
    s = { running: false, last: Number.NEGATIVE_INFINITY, seen: null };
    PASSES.set(store, s);
  }
  return s;
}

/** Run the next tick's pass now (the owner changed the limit). */
export function forceLaneSlotsPass(store: Store): void {
  stateOf(store).last = Number.NEGATIVE_INFINITY;
}

/** Tests only. */
export function resetLaneSlotsForTests(store: Store): void {
  PASSES.delete(store);
}

/** What the last pass saw, or `null` before the first. */
export function lastLaneSlotsSeen(store: Store): LaneSlotsSeen | null {
  return stateOf(store).seen;
}

/** The tick: at most once per `LANE_SLOTS_TICK_MS`, one pass off the tick (never awaited). */
export function laneSlotsDue(store: Store, deps: LaneSlotsDeps): void {
  const state = stateOf(store);
  const nowMs = deps.now().getTime();
  if (state.running || nowMs - state.last < LANE_SLOTS_TICK_MS) return;
  state.last = nowMs;
  state.running = true;
  void laneSlotsPass(store, deps)
    .catch(() => undefined)
    .finally(() => {
      state.running = false;
    });
}

/**
 * One pass (D119): read every counted run's holds; release the oldest slot holds while a slot is free (all of them with
 * no limit); while the slots are full, slot-hold each lane Loomwright itself holds for load. Never throws.
 */
export async function laneSlotsPass(store: Store, deps: LaneSlotsDeps): Promise<LaneSlotsSeen> {
  const run = deps.run ?? runScript;
  const stamp = deps.now().toISOString();
  const limit = readLaneLimit(store.dataDir);
  const cap = limit.state === "set" ? limit.lanes_at_once : null;
  const flight = lanesInFlight(store, deps.ps ?? psShared, deps.now().getTime());
  const held: (SlotHeldLane & { readonly run: LaneRunRow; readonly script: string })[] = [];
  const loadHeld: { run: LaneRunRow; lane: string; script: string }[] = [];
  const unread: string[] = [];
  for (const r of countedRuns(store)) {
    const install = deps.installOf(r.coordinator_session);
    const script = install === undefined ? undefined : join(install, "scripts", "automate-hold.sh");
    if (script === undefined || !existsSync(script)) continue;
    const res = await run(script, ["hold-json", runFileOf(r.checkout, r.parent_run_id)], { cwd: r.checkout, timeoutMs: HOLD_TIMEOUT_MS });
    const holds = res.code === 0 ? parseHoldJson(res.stdout) : undefined;
    if (holds === undefined) {
      unread.push(`${r.parent_run_id}: ${firstLine(res.stderr) || firstLine(res.stdout) || `hold-json exited ${String(res.code)}`}`);
      continue;
    }
    for (const [lane, h] of holds.lanes) {
      if (isSlotHold(h)) held.push({ lane_run: r.id, parent_run_id: r.parent_run_id, checkout: r.checkout, lane, since: h.since, reason: h.reason ?? "", run: r, script });
    }
    // A lane Loomwright held for load (its own admission), not in flight, with no hold of its own or of its run.
    if (holds.run === null) {
      for (const row of readLaneTable(r.checkout, r.parent_run_id) ?? []) {
        if (row.state !== "held_for_load" || holds.lanes.has(row.lane)) continue;
        if (flight?.byRun.get(r.id)?.has(row.lane) === true) continue;
        loadHeld.push({ run: r, lane: row.lane, script });
      }
    }
  }
  let inFlight = flight?.count ?? null;
  const releasedKeys = new Set<string>();
  if (inFlight !== null || cap === null) {
    held.sort((a, b) => (a.since ?? "").localeCompare(b.since ?? ""));
    for (const h of held) {
      if (cap !== null && inFlight !== null && inFlight >= cap) break;
      // D313: a release starts the lane, so a removed project's lanes stay held until its Undo.
      if (pageRunRemoved(store, h.run.coordinator_session)) continue;
      const args = ["release", runFileOf(h.checkout, h.parent_run_id), "--lane", h.lane, "--owner-command", slotOwnerCommand(cap)];
      let env: NodeJS.ProcessEnv;
      try {
        env = deps.envOf(h.run.coordinator_session);
      } catch (err) {
        appendEvent(store, LANE_SLOT_FAILED_EVENT, { sessionId: h.run.coordinator_session, taskId: null }, { lane_run: h.lane_run, parent_run_id: h.parent_run_id, lane: h.lane, verb: "release", line: `no lane env: ${firstLine(err instanceof Error ? err.message : String(err))}` }, stamp);
        continue;
      }
      const res = await run(h.script, args, { cwd: h.checkout, env, timeoutMs: RELEASE_TIMEOUT_MS });
      const lines = `${res.stdout}`.split("\n").filter((l) => l.startsWith("automate-hold:")).map((l) => l.trim().slice(0, 300));
      if (res.code !== 0 || lines.length === 0 || lines.some((l) => /refused/.test(l))) {
        appendEvent(store, LANE_SLOT_FAILED_EVENT, { sessionId: h.run.coordinator_session, taskId: null }, { lane_run: h.lane_run, parent_run_id: h.parent_run_id, lane: h.lane, verb: "release", exit: res.code, line: (lines[0] ?? firstLine(res.stderr)).slice(0, 300) }, stamp);
        continue;
      }
      releasedKeys.add(`${h.lane_run}:${h.lane}`);
      appendEvent(store, LANE_SLOT_RELEASED_EVENT, { sessionId: h.run.coordinator_session, taskId: null }, { lane_run: h.lane_run, parent_run_id: h.parent_run_id, lane: h.lane, in_flight: inFlight, limit: cap, since: h.since, lines }, stamp);
      // The way back may have started the lane: it takes a slot from now on.
      if (inFlight !== null) inFlight += 1;
    }
  }
  // While full, a lane Loomwright held for load is slot-held, so its `load_cleared` relaunch waits for a slot.
  const newly: SlotHeldLane[] = [];
  if (cap !== null && inFlight !== null && inFlight >= cap) {
    for (const l of loadHeld) {
      const out = await placeHold(store, deps, l.script, l.run, l.lane, inFlight, cap, "tick");
      if (out.kind === "held") newly.push({ lane_run: l.run.id, parent_run_id: l.run.parent_run_id, checkout: l.run.checkout, lane: l.lane, since: stamp, reason: slotHoldReason(inFlight, cap) });
    }
  }
  const seen: LaneSlotsSeen = {
    at: stamp,
    in_flight: flight?.count ?? null,
    held: [
      ...held.filter((h) => !releasedKeys.has(`${h.lane_run}:${h.lane}`)).map(({ lane_run, parent_run_id, checkout, lane, since, reason }) => ({ lane_run, parent_run_id, checkout, lane, since, reason })),
      ...newly,
    ],
    unread,
  };
  stateOf(store).seen = seen;
  return seen;
}

/** The overview's read: the owner's limit, and what the last pass saw. */
export function laneSlotsView(store: Store): { readonly limit: LaneLimit; readonly max: number; readonly seen: LaneSlotsSeen | null } {
  return { limit: readLaneLimit(store.dataDir), max: MAX_LANES_AT_ONCE, seen: lastLaneSlotsSeen(store) };
}
