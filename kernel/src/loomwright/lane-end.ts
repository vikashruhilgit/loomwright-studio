// D179: why a lane that left the run without landing ended, and what became of its item, as Loomwright reports it.
// Read off the installed Loomwright's contract, not its internals (loomwright#1293,
// `docs/result-schemas/lane-status-json.md` `end`): every `lane-status --json` `lanes[]` object carries a last key `end`,
// `null` unless the lane's table state is `removed` / `abandoned` and it did not land. When set:
//
//   - `outcome`: `deferred` (left this wave; its item stays queued), `stopped` (the owner's Stop or drop, a closed PR),
//     `failed` (removed while it read a failure), `superseded` (another lane landed the same item); a client shows an
//     unknown value by `reason`;
//   - `reason_code`: the gate or state that ended it (`AUT-OVERLAP`, `LP-SCOPE`, `AUT-DRIFT`, `no_pr_stop`, …), or null;
//   - `reason`: one plain line;
//   - `blocker`: the lanes it clashed with and their PRs, the shared files, and whether the clash has cleared;
//   - `item_fate`: `requeued` (its Queue row is still open; `lane` the newest later lane on it, null while none started),
//     `done_by` (another lane landed it: `lane` and `pr`, both null when the row was checked off with no lane landing
//     it), `dropped` (a drop or abandon, its row checked off skipped);
//   - `clears_when`: when the item can run again, in `lane-fill`'s words.
//
// What Studio does with it:
// - a capability read, never a version compare: an install that does not emit `end` (18.34.0 and older) reads `null`
//   here, and the Lanes page keeps its plain "abandoned" / "done" badge;
// - strict: an `end` that is not an object, or whose outcome is unknown with no reason to show it by, reads `null`;
//   a malformed part (a blocker lane that is not `L<n>`, an unknown fate state) is dropped on its own, never guessed;
// - every string in it is data (invariant 3): one line, control characters stripped, bounded; nothing here acts on it.
//   `salvage` (a local path) and `source` are not carried to the app: the page shows neither.

import { isLaneName } from "./lanes.js";

/** The outcomes Loomwright names; `null` for any other value (shown by `reason`). */
export type LaneEndOutcome = "deferred" | "stopped" | "failed" | "superseded";

/** What became of the lane's item. */
export interface LaneItemFate {
  readonly state: "requeued" | "done_by" | "dropped";
  /** `requeued`: the newest later lane on the item (null while none started); `done_by`: the lane that landed it. */
  readonly lane: string | null;
  readonly pr: string | null;
}

/** What the lane clashed with: the other lanes and their PRs, the shared files, and whether every one has landed or left. */
export interface LaneEndBlocker {
  readonly lanes: readonly { readonly lane: string; readonly pr: string | null }[];
  readonly paths: readonly string[];
  /** Total shared files Loomwright named; `paths` holds at most `MAX_PATHS` of them. */
  readonly paths_total: number;
  readonly cleared: boolean;
}

/** D179: Loomwright's `end` of one lane, as Studio reads it. */
export interface LaneEnd {
  readonly outcome: LaneEndOutcome | null;
  readonly reason_code: string | null;
  readonly reason: string | null;
  readonly blocker: LaneEndBlocker | null;
  readonly item_fate: LaneItemFate | null;
  readonly clears_when: string | null;
}

const OUTCOMES: ReadonlySet<string> = new Set(["deferred", "stopped", "failed", "superseded"]);
const FATES: ReadonlySet<string> = new Set(["requeued", "done_by", "dropped"]);
const MAX_LANES = 20;
const MAX_PATHS = 20;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Text from Loomwright, one line, bounded; empty or not a string reads `null`. */
function line(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" ? null : t.slice(0, max);
}

/** A github.com pull request URL, or `null`: the only PR the page links. */
function prOf(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d{1,9}$/.test(value) ? value : null;
}

function blockerOf(value: unknown): LaneEndBlocker | null {
  if (!isRec(value) || !Array.isArray(value.lanes)) return null;
  const lanes = value.lanes
    .filter(isRec)
    .filter((l) => isLaneName(l.lane))
    .slice(0, MAX_LANES)
    .map((l) => ({ lane: l.lane as string, pr: prOf(l.pr) }));
  const allPaths = Array.isArray(value.paths) ? value.paths.map((p) => line(p, 300)).filter((p): p is string => p !== null) : [];
  if (lanes.length === 0 && allPaths.length === 0) return null;
  return { lanes, paths: allPaths.slice(0, MAX_PATHS), paths_total: allPaths.length, cleared: value.cleared === true };
}

function fateOf(value: unknown): LaneItemFate | null {
  if (!isRec(value) || typeof value.state !== "string" || !FATES.has(value.state)) return null;
  return { state: value.state as LaneItemFate["state"], lane: isLaneName(value.lane) ? value.lane : null, pr: prOf(value.pr) };
}

/** D179: one lane object's `end`, or `null` when it is absent (an older Loomwright), null, or unreadable. Pure. */
export function laneEndOf(value: unknown): LaneEnd | null {
  if (!isRec(value)) return null;
  const outcome = typeof value.outcome === "string" && OUTCOMES.has(value.outcome) ? (value.outcome as LaneEndOutcome) : null;
  const reason = line(value.reason, 300);
  // Loomwright's rule: an unknown outcome is shown by its reason; with neither there is nothing true to show.
  if (outcome === null && reason === null) return null;
  const code = line(value.reason_code, 40);
  return {
    outcome,
    reason_code: code !== null && /^[A-Za-z0-9_-]+$/.test(code) ? code : null,
    reason,
    blocker: blockerOf(value.blocker),
    item_fate: fateOf(value.item_fate),
    clears_when: line(value.clears_when, 200),
  };
}
