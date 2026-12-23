// D180 (amends D69 and D118): a merged wave or per-PR lane that Loomwright's resumer held because a question to the owner
// was open is kept by the kernel, and sent to the coordinator once the question clears, with its reason.
//
// Why the kernel keeps it: Loomwright's `wave_closed` is a one-shot trigger. `automate-auto-resume.sh fire` answers
// `held — a question to the owner is open (…)`, writes one `## Progress` line ("a wave close is a one-shot event: say on
// the run file why the next wave did not start", 19.0.0) and keeps nothing; its `scan` fires only `install` and
// `answer`, and `answer` starts lanes, never the coordinator. In Loomwright's own world a live coordinator relays the
// lane question, so its `lane-wait` sees the merge after the answer. Under Studio the kernel relays lane questions
// (D63) and no coordinator is live, so nothing would carry the merge. Before D180 the kernel recorded this hold like a
// hand-over (`coordinator_wake` with `deferred_to: loomwright_auto_resume`), which D106 then spent for good. Live,
// run automate-2026-12-17-202218 on 2026-12-23: L24's PR #1291 merged at 11:30:38Z, the fire held for L22's open
// question (event 149711), the owner answered at about 11:33Z, and the merge never reached a coordinator. The one
// coordinator woken after it (for L22, 11:35:55Z) was told only "L22 reads escalated".
//
// The ledger (append-only `events`, replayed in id order per linked run):
// - `coordinator_wake_held` holds its `keys` (the fire's target: a wave key and its lanes' `merged` keys, or one lane's
//   key) with the fire's `pr` and `lines`. A pre-D180 `coordinator_wake` whose `deferred_to` is the resumer and whose
//   lines are this hold reads the same way, so a merge stranded before the fix is carried too.
// - Any other `coordinator_wake` carrying a held key releases it: that wake (a resume the resumer allowed, or any lane
//   watch wake the held keys rode along on) delivered it. Exactly once: the same record is what D106 spends.
// - `coordinator_wake_held_released` releases keys that became moot: the lane reads closed out (`removed`,
//   `abandoned`), or the wave is listed and every one of its lanes reads closed out. Only an explicit state releases:
//   a lane or wave absent from the read is kept, since Loomwright's read can drop an entry for a while (D106: wave
//   #1206 gone for 107 s mid-closeout) and `parseWakeDoc` skips a lane row that fails its shape check.
// Reads only; the writes are `./coordinator-wake.ts` `applyWake`'s, inside its transaction.

import type { Store } from "../store/store.js";
import type { WakeDoc } from "./coordinator-wake.js";

/** D180: a merge Loomwright's resumer held for an open owner question: `{lane_run, parent_run_id, checkout, keys, pr, lines}`. */
export const COORDINATOR_WAKE_HELD_EVENT = "coordinator_wake_held";
/** D180: held merge keys that became moot (their lane or wave reads closed out): `{lane_run, parent_run_id, keys, why}`. */
export const COORDINATOR_WAKE_HELD_RELEASED_EVENT = "coordinator_wake_held_released";
/**
 * D182: why a kept merge was not delivered on a pass: `{lane_run, parent_run_id, keys, why}`, recorded once per change of
 * `why` (or of the kept keys), so a merge the kernel keeps can never wait in silence. `why` is the kernel's own words
 * (`heldBlockWhy`), with pids and times taken out so the same cause reads the same on every pass.
 */
export const COORDINATOR_WAKE_HELD_BLOCKED_EVENT = "coordinator_wake_held_blocked";
/** The wake event (`./coordinator-wake.ts` `COORDINATOR_WAKE_EVENT`; repeated here so this module imports no values from it). */
const WAKE_EVENT = "coordinator_wake";
/** The deferral a pre-D180 hold recorded on its wake event. */
const DEFERRED_TO = "loomwright_auto_resume";
/** `fire`'s answer for an open owner question (probed on 18.13.1, unchanged in 19.0.0's `_ar_records`). */
const QUESTION_HOLD = "auto-resume: held — a question to the owner is open";
/** Lane states after which a held merge has nothing left to carry: the coordinator's closeout already ran. */
const CLOSED_OUT_STATES: readonly string[] = Object.freeze(["removed", "abandoned"]);

/** Whether `fire`'s lines are its open-question hold. Pure. */
export function isQuestionHold(lines: readonly unknown[]): boolean {
  return lines.some((l) => typeof l === "string" && l.startsWith(QUESTION_HOLD));
}

/** Whether a `coordinator_wake` payload is a pre-D180 record of a question hold (not a wake, and not a hand-over). Pure. */
export function isLegacyQuestionHold(payload: { readonly deferred_to?: unknown; readonly lines?: unknown }): boolean {
  return payload.deferred_to === DEFERRED_TO && Array.isArray(payload.lines) && isQuestionHold(payload.lines);
}

/**
 * D181: the resumer triggers whose claim never starts a coordinator: their actions relaunch or answer lanes only, and
 * the claim is released when the action ends (19.0.0 `ar_fire`: only a `coordinator` record, from `wave_closed`,
 * `queue_added`, `parallel_raised` or a run-wide `hold_released`, hands the claim over). `scan` runs `install` then
 * `answer`, and the kernel runs `scan` itself (D67), so its own scan holds the claim for a few seconds of every pass.
 */
const LANE_ONLY_CLAIM = /^auto-resume: held — claimed by pid \d+ \((install|answer|load_cleared|checks_settled|network_back), since /;

/** D181: whether `fire`'s lines are a hold on a claim no coordinator stands behind (a lane-only trigger's). Pure. */
export function isLaneOnlyClaim(lines: readonly unknown[]): boolean {
  return lines.some((l) => typeof l === "string" && LANE_ONLY_CLAIM.test(l));
}

/**
 * D181: whether a `coordinator_wake` payload recorded a merge as handed to the resumer when nothing took it over: a
 * lane-only trigger's claim. It is neither a wake nor a hold: it spends nothing and releases nothing. Pure.
 */
export function isLaneOnlyClaimDeferral(payload: { readonly deferred_to?: unknown; readonly lines?: unknown }): boolean {
  return payload.deferred_to === DEFERRED_TO && Array.isArray(payload.lines) && isLaneOnlyClaim(payload.lines);
}

/** One merge key the kernel holds for the coordinator. */
export interface HeldMerge {
  readonly key: string;
  /** The PR `fire` was given (a wave PR, or the lane's own PR in per-PR mode); null when a pre-D180 record named none. */
  readonly pr: string | null;
  /** The event that holds it. */
  readonly event: number;
}

const waveOf = (key: string): string | null => /^wave (\S+) merged$/.exec(key)?.[1] ?? null;
const laneOf = (key: string): string | null => /^state (L\d{1,2}) merged$/.exec(key)?.[1] ?? null;

/** The merge keys linked run `laneRun` holds now, oldest first. Reads only. */
export function heldMerges(store: Store, laneRun: number): HeldMerge[] {
  const rows = store
    .prepare<[string, string, string, number], { id: number; kind: string; payload_json: string }>(
      `SELECT id, kind, payload_json FROM events WHERE kind IN (?, ?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
    )
    .all(WAKE_EVENT, COORDINATOR_WAKE_HELD_EVENT, COORDINATOR_WAKE_HELD_RELEASED_EVENT, laneRun);
  const held = new Map<string, HeldMerge>();
  for (const row of rows) {
    let p: { keys?: unknown; pr?: unknown; deferred_to?: unknown; lines?: unknown };
    try {
      p = JSON.parse(row.payload_json) as typeof p;
    } catch {
      continue;
    }
    const keys = Array.isArray(p.keys) ? p.keys.filter((k): k is string => typeof k === "string") : [];
    // D181: a merge recorded as handed to a lane-only claim was taken by no one: the record changes nothing.
    if (row.kind === WAKE_EVENT && isLaneOnlyClaimDeferral(p)) continue;
    if (row.kind === COORDINATOR_WAKE_HELD_EVENT || (row.kind === WAKE_EVENT && isLegacyQuestionHold(p))) {
      // A pre-D180 record names no PR: a wave key in the same record is the PR its lanes' keys were fired with.
      const pr = typeof p.pr === "string" ? p.pr : (keys.map(waveOf).find((w) => w !== null) ?? null);
      for (const k of keys) if (!held.has(k)) held.set(k, { key: k, pr, event: row.id });
    } else {
      for (const k of keys) held.delete(k);
    }
  }
  return [...held.values()];
}

/**
 * Whether `doc` shows a held merge with nothing left to carry: its lane is listed and reads closed out, or its wave is
 * listed, lists at least one lane, and every one of those lanes is listed and reads closed out. A lane or wave absent
 * from `doc` is not moot: absence is not proof of closeout (D106 saw a wave drop from the read for 107 s mid-closeout,
 * and `parseWakeDoc` skips a malformed lane row), so the key stays held and the resumer decides. A key that names
 * neither a wave nor a lane is moot. Pure.
 */
export function mootHeld(h: HeldMerge, doc: WakeDoc): boolean {
  const closedOut = (name: string): boolean => {
    const lane = doc.lanes.find((x) => x.lane === name);
    return lane !== undefined && CLOSED_OUT_STATES.includes(lane.state);
  };
  const wave = waveOf(h.key);
  if (wave !== null) {
    const w = doc.waves.find((x) => x.pr === wave);
    return w !== undefined && w.lanes.length > 0 && w.lanes.every(closedOut);
  }
  const name = laneOf(h.key);
  return name === null || closedOut(name);
}

/**
 * Whether `doc` shows a question to the owner open, as Loomwright's resumer reads one (`_ar_records`: a lane
 * `awaiting_input`, or holding an unanswered question while not `answer_pending`). Only gates when a held merge is
 * fired again (each held fire writes a `## Progress` line); the resumer's own read still decides. Pure.
 */
export function questionOpen(doc: WakeDoc): boolean {
  return doc.lanes.some((l) => l.state === "awaiting_input" || ((l.questions ?? 0) > 0 && l.state !== "answer_pending"));
}

/**
 * D182: a held reason as the kernel records it: one line, at most 300 characters, with every pid and UTC time taken out
 * (`claimed by pid 30060 (install, since 2026-12-23T15:26:12Z)` reads `claimed by pid (install, since <time>)`), so the
 * same cause on the next pass is the same reason, recorded once. Pure.
 */
export function heldBlockWhy(why: string): string {
  return why
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<time>")
    .replace(/\bpid \d+/g, "pid")
    .trim()
    .slice(0, 300);
}

/**
 * D182: the last blocked record of linked run `laneRun` (`{why, keys}`), or `undefined` when none was made. A pass
 * records a new one only when its reason or its kept keys differ from this one. A key is delivered once (D106), so
 * the same keys never come back after a delivery. Reads only.
 */
export function lastHeldBlock(store: Store, laneRun: number): { readonly why: string; readonly keys: readonly string[] } | undefined {
  const row = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(COORDINATOR_WAKE_HELD_BLOCKED_EVENT, laneRun);
  if (row === undefined) return undefined;
  try {
    const p = JSON.parse(row) as { why?: unknown; keys?: unknown };
    return { why: typeof p.why === "string" ? p.why : "", keys: Array.isArray(p.keys) ? p.keys.filter((k): k is string => typeof k === "string") : [] };
  } catch {
    return undefined;
  }
}

/**
 * D182: the state a held merge's lane reads when its own closeout already ran in the lane (`awaiting_go`, `done`) and
 * only the coordinator's `fleet-closeout` is left (Loomwright's lanes.md "On each `--resume`": it closes out a lane that
 * reads `merged`, `awaiting_go` or `done`), else null. Pure.
 */
export function landedLaneState(key: string, doc: WakeDoc): string | null {
  const name = laneOf(key);
  if (name === null) return null;
  const state = doc.lanes.find((l) => l.lane === name)?.state;
  return state === "awaiting_go" || state === "done" ? state : null;
}

/** The PR to fire a held merge with: its recorded PR, else its lane's PR as `doc` names it. Pure. */
export function heldPrOf(h: HeldMerge, doc: WakeDoc): string | null {
  if (h.pr !== null) return h.pr;
  const name = laneOf(h.key);
  return name === null ? null : (doc.lanes.find((l) => l.lane === name)?.pr ?? null);
}
