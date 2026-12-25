// D209: a newly installed Loomwright wakes, once, a run that was stuck before it.
//
// Live case (run automate-2026-12-17-202218, 2026-12-25): L31 read `stalled` from 2026-12-24T17:41Z, waiting for a fix in
// Loomwright itself. By 05:20Z the kernel had spent everything it does for a wait: the lane watch's wake (D63, once per
// state), the watchdog's wake and its one card (D87, D149). Studio installed the fix, 19.2.0, at 06:30:54Z. No lane had
// changed state, so no wake owner had a transition to act on, and the run sat until the owner approved another lane's card
// at 07:33Z. D66 left resuming after an install to Loomwright's own scan (`./auto-resume.ts`, D67), whose install
// trigger relaunches only an `escalated` lane with a recorded cause its fix table names: it answered "nothing to resume".
//
// The rule, in each lane-watch pass and from its own `lane-status --json` read: when the version watcher's record
// (`loomwright_contract_seen`: the version on disk whose contract the kernel read and accepted, whoever installed it) shows
// a newer release than the one before it, a run with a lane that was already stuck then gets one coordinator wake
// (`requestWake`, owner `loomwright_update`, transition `update <version>`). The event log keeps that transition, so it
// is once per version and run across restarts. A lane is stuck here as the watchdog means it (`waitKeysOf`, less the waits on
// purpose of D149), less those a new version changes nothing for: one Loomwright holds (every launch of it is refused: the owner's Stop on
// the lane (D208), D119's slot hold, a load hold), one with a decision before the owner, and one the owner said no for.
//
// No wake while anything `wakeBlock` names, a step-loop card (D108), an update still running, or a kernel run step whose
// end wakes the coordinator itself (a `lane-wait` step never ends for an update, so it does not count, as in D159). A block
// records nothing, so the wake follows once it clears, unless a coordinator has run on the new version by then: that one
// already reconciled every lane with it. The scan goes first: the wake waits `UPDATE_SCAN_FIRST_MS` after the install, so
// a lane the scan relaunches reads working by then, and the two never act on one lane at once.

import { currentUpdateRun, isNewerRelease } from "./plugin-update.js";
import { stepKind, stepLoopHold } from "../sessions/step-loop.js";
import { openRunStepsOf } from "../sessions/run-steps.js";
import { latestRunSessionOf } from "../automate/run-sessions.js";
import type { Store } from "../store/store.js";
import { wakeBlock } from "./coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "./coordinator-wake.js";
import type { LaneRunRow } from "./lane-watch.js";
import { laneWaitPurpose, openWaits, settledLeft, undecidedCardOf, waitKeysOf } from "./lane-watchdog.js";
import { psRead } from "./lanes.js";
import { LANE_EVENT_STEP_KINDS, requestWake } from "./wake-supervisor.js";
import type { WakeAnswer } from "./wake-supervisor.js";

/** How long after an install the wake leaves the run to Loomwright's own install scan, which the kernel starts at once. */
export const UPDATE_SCAN_FIRST_MS = 120_000;

/** The newest installed Loomwright release, the one it replaced, and when the kernel first read it. */
export interface InstalledUpdate {
  readonly from: string;
  readonly version: string;
  readonly path: string;
  readonly at: string;
}

/** The latest install as the version watcher recorded it, or `undefined` when it is no newer than the one before. Reads only. */
export function installedUpdate(store: Store): InstalledUpdate | undefined {
  const latest = store.prepare<[], { id: number; path: string; version: string }>("SELECT id, install_path AS path, plugin_version AS version FROM loomwright_contract_seen ORDER BY id DESC LIMIT 1").get();
  if (latest === undefined) return undefined;
  const before = store.prepare<[string], { id: number; version: string }>("SELECT id, plugin_version AS version FROM loomwright_contract_seen WHERE plugin_version <> ? ORDER BY id DESC LIMIT 1").get(latest.version);
  if (before === undefined || !isNewerRelease(before.version, latest.version)) return undefined;
  // The first row of this version since: a later one is the same version read from another folder.
  const at = store.prepare<[number], string>("SELECT first_seen_at FROM loomwright_contract_seen WHERE id > ? ORDER BY id LIMIT 1").pluck().get(before.id);
  return at === undefined ? undefined : { from: before.version, version: latest.version, path: latest.path, at };
}

/** The lanes of `doc` stuck since before `update`, as `L31 stalled`. Reads only. */
export function stuckBefore(store: Store, run: LaneRunRow, doc: WakeDoc, update: InstalledUpdate, deps: Pick<CoordinatorWakeDeps, "ps">): string[] {
  const waits = openWaits(store, run.id);
  return waitKeysOf(doc).flatMap((key) => {
    const [, lane = "", state = ""] = key.split(" ");
    const wait = waits.get(key);
    if (wait === undefined || Date.parse(wait.at) > Date.parse(update.at)) return [];
    if (doc.held_lanes?.includes(lane) === true || settledLeft(store, run.id, wait.id)) return [];
    if (undecidedCardOf(store, run, lane) !== undefined || laneWaitPurpose(doc, lane, deps.ps ?? psRead) !== undefined) return [];
    return [`${lane} ${state}`];
  });
}

/** Whether the run's newest coordinator already ran on `update`'s install (one a kernel restart interrupted did not, D87). */
function ranOn(store: Store, run: LaneRunRow, update: InstalledUpdate): boolean {
  const newest = Math.max(run.coordinator_session, latestRunSessionOf(store, run.checkout, run.parent_run_id) ?? 0);
  return store.prepare<[number], string | null>("SELECT loomwright_path FROM sessions WHERE id = ? AND status <> 'interrupted'").pluck().get(newest) === update.path;
}

/**
 * One pass over linked run `run`: wake its coordinator for the newest Loomwright update when a lane was stuck before it.
 * `undefined` when there is nothing to do. Writes only through `requestWake`; `wakeCoordinators` is the caller.
 */
export function watchUpdateWake(store: Store, run: LaneRunRow, doc: WakeDoc, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now" | "ps">): WakeAnswer | undefined {
  const update = installedUpdate(store);
  if (update === undefined || currentUpdateRun(store)?.state === "running" || ranOn(store, run, update)) return undefined;
  if (deps.now().getTime() - Date.parse(update.at) < UPDATE_SCAN_FIRST_MS) return undefined;
  return store.transaction((): WakeAnswer | undefined => {
    const lanes = stuckBefore(store, run, doc, update, deps);
    if (lanes.length === 0 || wakeBlock(store, run, doc, deps) !== undefined || stepLoopHold(store, run) !== undefined) return undefined;
    if (openRunStepsOf(store, run.checkout, run.parent_run_id, () => true).some((s) => !LANE_EVENT_STEP_KINDS.includes(stepKind(s.command)))) return undefined;
    const reason = `Loomwright was updated from ${update.from} to ${update.version}, and these lanes were stuck before it, so the new version may move them: ${lanes.join(", ")}`;
    return requestWake(store, run, { owner: "loomwright_update", transition: `update ${update.version}`, reasons: [reason], now: deps.now(), extra: { from: update.from, version: update.version, installed_at: update.at, lanes } });
  });
}
