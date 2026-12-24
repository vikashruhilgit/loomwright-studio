// 2026-12-11 (owner): a Queue tab plan row says what its run is doing, in place of Start. Seen live on run
// automate-2026-12-09-005520 (`--parallel 3`): the "All open items" row still offered Start while its run went on, and
// the run's state sat on a separate Parked run card at the bottom of the tab.
//
// One state per row, read only from what the tab already reads (no second source of truth):
//   running  the plan's newest unfinished run reads `running` in its run file and the kernel lists no Resume for it (a
//            live lock holder), or it is listed with its own lanes in flight (its coordinator ended, its lanes work on).
//            The row shows its wave, its lanes by state and the coordinator session.
//   parked   the kernel lists it in `GET /automate/paused-runs` with no lane in flight: paused, or stranded (`running`
//            with no live holder and no lane). The row carries Resume and the reply box, and the progress line.
//   reading  the plan has an unfinished run but the tab has not read its state yet (or the read failed): no Start, so
//            a click never starts a second run by accident.
//   start    no unfinished run of this plan in this checkout (done, never run, or a run the kernel no longer lists:
//            retired, or read from the meta branch). Start returns.
// The progress line is built from the run file's waves (`LoomwrightRunWaves`: `wave built:`, `auto-resume:
// wave_closed … merged`, `fleet closeout:` and `## Current`'s `wave:`), never guessed. Pure.
import type { LanePutOff, LaneRunView, LaneView, LoomwrightAutomateRun, LoomwrightBacklogPlan, LoomwrightRunItem, LoomwrightRunWaves, PausedRunView, RunQueueCheckoutView } from "../../api/contract";
import { laneStanding, laneWords, standingLanes } from "./lane-states";
import { putOffWords } from "./lane-tries";

type PlanRun = LoomwrightBacklogPlan["runs"][number];

/** What the tab knows about this checkout's runs, for every plan row. */
export interface PlanRunReads {
  /** This checkout's runs from `GET /automate/paused-runs`. */
  readonly paused: readonly PausedRunView[];
  /** This checkout's kernel-started parallel runs (`GET …/lanes`). */
  readonly lanes: readonly LaneRunView[];
  /** This checkout's running kernel session (`GET /automate/run-queue`), or null. */
  readonly running: RunQueueCheckoutView["running"];
  /** Whether the paused-runs read above has landed: false while reading, or when it failed. */
  readonly known: boolean;
}

export type PlanRunState =
  | { readonly kind: "start" }
  | { readonly kind: "reading"; readonly runId: string }
  | {
      readonly kind: "running";
      readonly runId: string;
      readonly waves: LoomwrightRunWaves | null;
      /** Lanes by state, most first (`[]`: none read). */
      readonly lanes: readonly (readonly [string, number])[];
      /** The session to open: the checkout's running session, else the run's newest kernel session, else its first coordinator. */
      readonly session: number | null;
      /** The run's listing when its coordinator ended and its lanes work on (the reply box then reaches that coordinator). */
      readonly paused: PausedRunView | null;
    }
  | { readonly kind: "parked"; readonly runId: string; readonly waves: LoomwrightRunWaves | null; readonly run: PausedRunView };

/**
 * The plan's newest own run in this checkout that is not done, or undefined. `plan.runs` is newest first. Only a run
 * the kernel marks `own` (its `## Source` is this plan) counts: a run that only shares items with the plan, such as an
 * all-open-items run, is never this plan's run (2026-12-11, seen live: such a run's Resume showed on four plans' rows).
 * The kernel lists no lane run file under a plan.
 */
export function unfinishedRun(plan: Pick<LoomwrightBacklogPlan, "runs">): PlanRun | undefined {
  return plan.runs.find((r) => r.own === true && r.origin === "checkout" && r.status !== "done");
}

/**
 * Unfinished runs in this checkout that are not the plan's own but whose Queue names some of its items, newest first,
 * with how many. The row says so ("3 of its items are in run X") and links to the run; it never offers its Resume.
 */
export function sharedUnfinishedRuns(plan: Pick<LoomwrightBacklogPlan, "runs">): readonly { readonly runId: string; readonly items: number }[] {
  return plan.runs.filter((r) => r.own !== true && r.origin === "checkout" && r.status !== "done" && (r.shared_items ?? 0) > 0).map((r) => ({ runId: r.run_id, items: r.shared_items ?? 0 }));
}

/** "3 of its items are in run X" / "1 of its items is in run X". */
export function sharedRunWords(items: number, runId: string): string {
  return `${items} of its items ${items === 1 ? "is" : "are"} in run ${runId}`;
}

/**
 * Lane states counted, most first, then by name: `[["running", 2], ["awaiting_merge", 1]]`. D184: an earlier try is not
 * counted (the lane that replaced it is), and a lane put off with none after it counts as `deferred`.
 */
export function laneTally(lanes: readonly { readonly state: string; readonly put_off?: LanePutOff }[]): readonly (readonly [string, number])[] {
  const tally = new Map<string, number>();
  for (const l of lanes) {
    if (l.put_off?.item === "retried") continue;
    const state = l.put_off !== undefined ? "deferred" : l.state === "removed" ? "done" : l.state;
    tally.set(state, (tally.get(state) ?? 0) + 1);
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The row's state (see the header). */
export function planRunState(plan: Pick<LoomwrightBacklogPlan, "runs">, reads: PlanRunReads): PlanRunState {
  const run = unfinishedRun(plan);
  if (run === undefined) return { kind: "start" };
  if (!reads.known) return { kind: "reading", runId: run.run_id };
  const waves = run.waves ?? null;
  const listed = reads.paused.find((p) => p.run_id === run.run_id);
  const linked = reads.lanes.find((l) => l.parent_run_id === run.run_id && !l.settled);
  if (listed !== undefined && (listed.lanes ?? []).length === 0) return { kind: "parked", runId: run.run_id, waves, run: listed };
  if (listed === undefined && run.status !== "running") return { kind: "start" };
  const laneRows = (listed?.lane_runs ?? []).length > 0 ? (listed?.lane_runs ?? []) : standingLanes(linked?.lanes ?? []);
  const session = reads.running?.session_id ?? listed?.last_session?.id ?? linked?.coordinator_session ?? null;
  return { kind: "running", runId: run.run_id, waves, lanes: laneTally(laneRows), session, paused: listed ?? null };
}

/** `2 running, 1 awaiting merge`. */
export function laneTallyText(tally: readonly (readonly [string, number])[]): string {
  return tally.map(([state, n]) => `${n} ${laneWords(state)}`).join(", ");
}

/**
 * The run's progress in one line, from its waves: `Wave 1 done (PR #1148 merged, 3 lanes closed out) · wave 2 under
 * way`. Null for a run with no waves (not parallel, or an older kernel). A wave rebuilt in rounds counts once, by its
 * last build.
 */
export function waveProgressText(waves: LoomwrightRunWaves | null | undefined): string | null {
  if (waves === null || waves === undefined) return null;
  // D99: a per-PR run (`wave_mode: off`) builds no wave PR: each lane parks on its own PR, merged on its own. Never
  // "No wave built yet" or "wave N under way", which would say a wave PR is coming.
  if (waves.mode === "off") {
    const lanes = waves.closed_out > 0 ? ` · ${waves.closed_out} ${waves.closed_out === 1 ? "lane" : "lanes"} merged and closed out` : "";
    return `No wave PR: each lane's PR merges on its own${lanes}`;
  }
  const byWave = new Map<string, LoomwrightRunWaves["built"][number]>();
  for (const b of waves.built) byWave.set(b.wave === null ? `pr:${b.pr}` : `w:${b.wave}`, b);
  const built = [...byWave.values()];
  const parts: string[] = [];
  const merged = built.filter((b) => b.merged);
  const last = merged[merged.length - 1];
  if (last !== undefined) {
    const name = last.wave === null ? (merged.length === 1 ? "1 wave" : `${merged.length} waves`) : merged.length === 1 ? `Wave ${last.wave}` : `Waves ${merged[0]?.wave ?? "?"} to ${last.wave}`;
    const lanes = waves.closed_out > 0 ? `, ${waves.closed_out} ${waves.closed_out === 1 ? "lane" : "lanes"} closed out` : "";
    parts.push(`${name} done (PR #${last.pr} merged${lanes})`);
  }
  for (const b of built.filter((x) => !x.merged)) parts.push(`${b.wave === null ? "A wave" : `Wave ${b.wave}`} built: PR #${b.pr} waits for your merge`);
  const highest = Math.max(0, ...built.map((b) => b.wave ?? 0));
  if (waves.current !== null && waves.current > highest) parts.push(`${parts.length === 0 ? "Wave" : "wave"} ${waves.current} under way`);
  if (parts.length === 0) return "No wave built yet";
  return parts.join(" · ");
}

// ---- 2026-12-11 (owner): the Queue tab's items of a live or parked run ----------------------------------------------

/** The Queue tab's item groups, in the owner's order. */
export const QUEUE_GROUPS = Object.freeze(["done", "in_progress", "next", "parked"] as const);
export type QueueGroup = (typeof QUEUE_GROUPS)[number];

export const QUEUE_GROUP_WORDS: Readonly<Record<QueueGroup, string>> = Object.freeze({ done: "Done", in_progress: "In progress", next: "Next", parked: "Parked" });

/** One run item as the Queue tab lists it: its group and the lane working it (null when none is linked). */
export interface QueueItemRow {
  readonly item: LoomwrightRunItem;
  readonly group: QueueGroup;
  readonly lane: LaneView | null;
}

/** A lane state that waits on someone or something: Loomwright's park, stop, hold, question and stall words. */
const WAITING_LANE = /park|stop|held|hold|question|stall|await_?input|awaiting_input|blocked|escalat/i;

/** An item path or a lane's item as one key: `.supervisor/requirements/a/b.md` and `a/b` both read `a/b`. */
export function itemKey(path: string): string {
  const rest = path.replace(/^\.?\/?\.supervisor\/requirements\//, "");
  return rest.endsWith(".md") ? rest.slice(0, -".md".length) : rest;
}

/**
 * Each item of `run` in its Queue group, read only from the run file's own check-off and `## Current` and the lanes the
 * kernel links to the run (`lanes`): a done or abandoned check is Done; a skipped check, or a lane waiting on someone,
 * is Parked; the current item or one a lane works is In progress; the rest is Next, an item whose lane was put off and that waits
 * to be tried again (D184) included. Never guessed from anything else.
 */
export function queueItems(run: Pick<Extract<LoomwrightAutomateRun, { kind: "run" }>, "items">, lanes: readonly LaneView[]): readonly QueueItemRow[] {
  const byItem = new Map<string, LaneView>();
  for (const l of lanes) if (l.item !== null) byItem.set(itemKey(l.item), l);
  return run.items.map((item) => {
    const lane = byItem.get(itemKey(item.path)) ?? null;
    const group: QueueGroup =
      item.check === "done" || item.check === "abandoned"
        ? "done"
        : item.check === "skipped" || (lane !== null && WAITING_LANE.test(lane.state))
          ? "parked"
          : item.current || (lane !== null && lane.put_off === undefined)
            ? "in_progress"
            : "next";
    return { item, group, lane };
  });
}

// ---- D170 (2026-12-22, owner): where a plan item a running run holds really is -------------------------------------

/** A lane's PR as the row names it: `PR #1271` from a pull URL or `#1271`, else null. Pure. */
export function prWords(pr: string | null): string | null {
  if (pr === null) return null;
  const m = /(?:\/pull\/|^#?)([1-9][0-9]{0,8})\/?$/.exec(pr.trim());
  return m === null ? null : `PR #${m[1] as string}`;
}

/**
 * Where an item that run `runId` holds in its Queue stands, in the owner's words, from what the tab already reads
 * (`GET …/lanes`: the run's lanes from Loomwright's `lane-status`, and its last fill): the lane working it ("Running in
 * L12 (PR #1271)"), else the fill slot that names it ("Queued in run X, waiting: <Loomwright's words>"), else only its
 * Queue row ("In run X's Queue"). The lane's newest row wins when the item had more than one. Pure.
 */
export function itemPlaceWords(path: string, runId: string, lanes: readonly Pick<LaneRunView, "parent_run_id" | "lanes" | "fill">[]): string {
  const run = lanes.find((l) => l.parent_run_id === runId);
  const lane = [...(run?.lanes ?? [])].reverse().find((l) => l.item === path);
  if (lane !== undefined) {
    // D184: the item's newest lane was put off, so the item itself waits.
    if (lane.put_off !== undefined) return `${lane.lane} in run ${runId}: ${putOffWords(lane.put_off)}. ${lane.put_off.reason}`;
    const pr = prWords(lane.pr);
    const state = laneWords(laneStanding(lane.state));
    const head = lane.state === "running" ? `Running in ${lane.lane}` : `${lane.lane} in run ${runId}: ${state}${lane.reason === null ? "" : ` (${lane.reason})`}`;
    return pr === null ? head : `${head} (${pr})`;
  }
  const slot = (run?.fill?.slots ?? []).find((s) => s.item === path);
  if (slot !== undefined) return `Queued in run ${runId}, waiting: ${slot.text}`;
  return `In run ${runId}'s Queue; it starts as a lane frees up`;
}

/**
 * Why Start adds nothing now, or null when it may: every item still to do is already in a running run's Queue (the
 * kernel answers such a start `already:` too, D170). Pure.
 */
export function allInRunWords(view: { readonly pending: number; readonly inRun: number; readonly inRunIds: readonly string[] }): string | null {
  if (view.pending > 0 || view.inRun === 0) return null;
  const runs = view.inRunIds.length === 1 ? `run ${view.inRunIds[0] as string}` : `runs ${view.inRunIds.join(", ")}`;
  return `All its items are already in ${runs}; Start adds nothing new.`;
}
