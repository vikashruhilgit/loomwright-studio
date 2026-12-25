// D173: the Lanes tab's lane pool, led by the live lane states, never by Loomwright's last fill record alone.
//
// Live case (run automate-2026-12-17-202218, workspace 3, 2026-12-22 09:10 local). The header read "12 lanes: 3
// running" while the pool read "Running 1 of 5 lanes at Loomwright's last fill, 07:43" and listed L11 and L12 as "held:
// load overloaded", though both had started at 02:15Z and 02:16Z. The pool rendered `lane-status --json`'s `fill`, the
// `<run_id>.fill.json` record Loomwright writes only when the coordinator runs `lane-fill --write`; lanes that start
// later on `load_cleared` never rewrite it, so the record goes stale. It also lists only as many slots as were free then.
//
// So the pool now reads:
// - `running`: the lanes `lane-status --json` reads `running`, `created` or `answer_pending` now (Loomwright's own
//   definition of the fill's K, `docs/result-schemas/lane-status-json.md` `fill.running`), never the record's K;
// - `max`: the record's N, else the run file's `## Run Config` `- parallel: N`;
// - `slots`: the record's slots that still hold, each kept as Loomwright's plan at its time. A slot about an item that
//   now has a lane which runs (its own lane started) is dropped, and so is a free-slot reason for an item that has any
//   lane now (it started), and a lane-held reason (`hold`, `owner_card`, `closing`, `lane_parked`) once that lane has
//   moved to a state the reason no longer describes (held, then merged). A slot naming a *companion* lane (`same_files`, `waiting_on_item`) is kept: it waits on that
//   lane, which running does not change;
// - `queue`: every unchecked `## Queue` item, grouped in plain words: by its lane's live state when it has a lane, by
//   the record's reason when the record names it, and otherwise as "no reason from Loomwright yet".
//
// Honest limit: Loomwright's read-only planner (`automate-lanes.sh lane-fill <runfile>` without `--write`) gives the
// current reason per free slot, but the active install's contract (`docs/cockpit.json` `reports[]`, Loomwright 18.32.2)
// declares no report for it, and D53 runs only declared reports. Until it does, an item's waiting reason is the
// record's, labelled with the record's time. Pure.

import { LANE_OWNER_STOPPED_STATE } from "./lane-owner-stop.js";
import { uncheckedQueueItems } from "./run-close.js";
import type { LaneFill, LaneFillSlot } from "./lane-page.js";

/** The lane-status states Loomwright counts as running a slot (`fill.running`). */
export const RUNNING_LANE_STATES: readonly string[] = Object.freeze(["running", "created", "answer_pending"]);

/**
 * One plain-words group of the unchecked Queue items. `key` is stable (tests and order); `words` read after the count
 * whatever it is ("7 waiting on files L11 is changing"), so they carry no verb that agrees with a number.
 */
export interface LanePoolGroup {
  readonly key: string;
  readonly words: string;
  readonly count: number;
}

export interface LanePoolView {
  /** Lanes running now, from `lane-status --json` (the same read as each lane's state). */
  readonly running: number;
  /** The run's lane limit: the fill record's N, else `## Run Config` `- parallel: N`; null when neither reads. */
  readonly max: number | null;
  /** When Loomwright's plan (its last fill record) was made; null with no record. */
  readonly plan_at: string | null;
  /** The record's slots that still hold. */
  readonly slots: readonly LaneFillSlot[];
  /** How many of the record's slots were dropped because their item now has a lane. */
  readonly dropped: number;
  /** The unchecked Queue items, grouped; null when the run file can't be read. */
  readonly queue: { readonly left: number; readonly groups: readonly LanePoolGroup[] } | null;
}

/** A lane as the pool reads it: its name, item and live lane-status state. */
export interface PoolLane {
  readonly lane: string;
  readonly item: string | null;
  readonly state: string | null;
}

/** Free-slot kinds: the slot runs no lane and names an item not started (Loomwright's `fill.slots[].kind`). */
const FREE_SLOT_KINDS: readonly string[] = ["not_started", "same_files", "waiting_on_item", "no_touches", "few_items"];

/** `- parallel: N` in `## Run Config`, or null. Pure. */
export function runConfigParallel(runFile: string): number | null {
  let inConfig = false;
  for (const line of runFile.split("\n")) {
    if (line.startsWith("## ")) {
      inConfig = line.trimEnd() === "## Run Config";
      continue;
    }
    const m = inConfig ? /^- parallel: ([1-9]\d{0,2})\s*$/.exec(line) : null;
    if (m !== null) return Number(m[1]);
  }
  return null;
}

/**
 * The lane states in which a lane-held slot kind still describes its own lane (Loomwright's `fill.slots[].kind`). A
 * free-slot kind has none: an item that has a lane has started, so its "not started because" reason no longer holds.
 * Review of #569: a `hold` slot whose lane has since merged or died must go too, not only one whose lane runs.
 */
const KIND_HOLDS_IN: Readonly<Record<string, readonly string[]>> = {
  hold: ["held_for_load"],
  owner_card: ["awaiting_input", "blocked_launch", "awaiting_merge", "escalated", "scope_hold"],
  closing: ["merged"],
  lane_parked: ["escalated", "failed", "drain_died", "died", "stalled", "lost_to_reset", "missing", "no_pr_stop", "scope_hold"],
};

/** Whether a record slot no longer holds, given each item's lane now. */
function slotStale(slot: LaneFillSlot, laneOfItem: ReadonlyMap<string, PoolLane>): boolean {
  if (slot.item === null) return false;
  const own = laneOfItem.get(slot.item);
  if (own === undefined) return false;
  if (own.state !== null && RUNNING_LANE_STATES.includes(own.state)) return true;
  if (FREE_SLOT_KINDS.includes(slot.kind)) return true;
  const holdsIn = KIND_HOLDS_IN[slot.kind];
  // An unknown kind is kept (Loomwright's words, with the plan's time); a known one only while its lane is still there.
  return holdsIn !== undefined && (own.state === null || !holdsIn.includes(own.state));
}

/** A laned item's group, from its lane's live state. */
function laneGroup(state: string | null): { key: string; words: string } {
  switch (state) {
    case "running":
    case "created":
    case "answer_pending":
      return { key: "running", words: "running" };
    case "held_for_load":
      return { key: "held", words: "held until the load or a slot frees" };
    case "awaiting_input":
    case "blocked_launch":
      return { key: "owner", words: "waiting for you" };
    case "awaiting_merge":
      return { key: "awaiting_merge", words: "waiting for a PR to merge" };
    case "merged":
      return { key: "closing", words: "merged, closing out" };
    case "scope_hold":
      return { key: "scope_hold", words: "waiting for the coordinator's file check" };
    case LANE_OWNER_STOPPED_STATE:
      return { key: "stopped_by_owner", words: "stopped by you" };
    case "escalated":
    case "failed":
    case "drain_died":
    case "died":
    case "stalled":
    case "lost_to_reset":
    case "missing":
      return { key: "stopped", words: "stopped, needing a look" };
    case "gone":
    case "removed":
    case "abandoned":
    case "no_pr_stop":
      return { key: "ended", words: "ended without merging" };
    default:
      return { key: "lane_other", words: "in a lane in another state" };
  }
}

/** An item with no lane: its group from the record's slot that names it, if any. */
function slotGroup(slot: LaneFillSlot | undefined): { key: string; words: string } {
  switch (slot?.kind) {
    case undefined:
      return { key: "no_reason", words: "with no reason from Loomwright yet" };
    case "same_files":
      return slot.lane === null ? { key: "same_files", words: "waiting on files a running item is changing" } : { key: `same_files:${slot.lane}`, words: `waiting on files ${slot.lane} is changing` };
    case "waiting_on_item":
      return { key: "waiting_on_item", words: "waiting on an item that hasn't merged" };
    case "no_touches":
      return { key: "no_touches", words: "to run alone (no list of the files it changes)" };
    case "not_started":
      return { key: "not_started", words: "next to start" };
    case "owner_card":
      return { key: "owner", words: "waiting for you" };
    case "hold":
      return { key: "held", words: "held until the load or a slot frees" };
    default:
      return { key: "other", words: "waiting for another reason" };
  }
}

/**
 * The pool view from the fill record, the live lanes and the parent run file's text (undefined when unread). Null when
 * there is nothing to show: no record, no limit and no queue. Pure.
 */
export function lanePoolOf(fill: LaneFill | null, lanes: readonly PoolLane[], runFile: string | undefined): LanePoolView | null {
  const running = lanes.filter((l) => l.state !== null && RUNNING_LANE_STATES.includes(l.state)).length;
  const laneOfItem = new Map<string, PoolLane>();
  for (const l of lanes) if (l.item !== null) laneOfItem.set(l.item, l); // lane order: the newest lane of an item wins
  const kept = (fill?.slots ?? []).filter((s) => !slotStale(s, laneOfItem));
  const max = fill?.max ?? (runFile === undefined ? null : runConfigParallel(runFile));
  let queue: LanePoolView["queue"] = null;
  if (runFile !== undefined) {
    const { items, unusable } = uncheckedQueueItems(runFile);
    const slotOfItem = new Map<string, LaneFillSlot>();
    for (const s of kept) if (s.item !== null && !slotOfItem.has(s.item)) slotOfItem.set(s.item, s);
    const groups = new Map<string, { key: string; words: string; count: number }>();
    const add = (g: { key: string; words: string }): void => {
      const had = groups.get(g.key);
      if (had === undefined) groups.set(g.key, { ...g, count: 1 });
      else had.count += 1;
    };
    for (const item of items) {
      const own = laneOfItem.get(item);
      add(own === undefined ? slotGroup(slotOfItem.get(item)) : laneGroup(own.state));
    }
    for (let i = 0; i < unusable; i += 1) add({ key: "unreadable", words: "unreadable in the run file" });
    const left = items.length + unusable;
    // Running first, then the largest group; "no reason yet" last.
    const rank = (g: LanePoolGroup): number => (g.key === "running" ? 0 : g.key === "no_reason" || g.key === "unreadable" ? 2 : 1);
    queue = { left, groups: [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.count - a.count) };
  }
  if (fill === null && max === null && (queue === null || queue.left === 0)) return null;
  return { running, max, plan_at: fill?.at ?? null, slots: kept, dropped: (fill?.slots.length ?? 0) - kept.length, queue };
}
