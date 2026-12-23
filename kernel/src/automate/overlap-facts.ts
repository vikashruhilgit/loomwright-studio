// D178: what the kernel knows about an AUT-OVERLAP scope re-gate, said to the Manager before it picks.
//
// Live case, run `automate-2026-12-17-202218` on vikashruhilgit/loomwright (read-only `studio.db` and run files,
// 2026-12-23). Four lanes on the same item, `.supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-
// routing.md` (L18 18:49Z, L19 18:51Z, L20 00:07Z, L21 02:02Z), each reached the coordinator's scope re-gate and asked
// AUT-OVERLAP (Serialize · Continue in parallel · Defer to next wave · Revise). The shared file each time was
// `loomwright/scripts/test-dispatch-pr-review.sh`, which L15 also changes, and L15's own run file read `escalated` with
// PR #1284 already open. The Manager (auto mode) answered "Defer to next wave" every time within about 20 s. Its notes
// say why: "Deferring keeps it unchecked and replanned once L15 merges" (L20, event 147711) and "nothing has changed
// since, so Defer to next wave again" (L19's D83 acknowledgement of L18, event 147203). Neither was true: Loomwright
// removed each lane (`lane-scope-decide: deferred L<n> … the lane is removed (salvage …)`), and its fill started the
// item again in a new lane within minutes, which planned it again (a new Launch Pad, about $12) and reached the same
// gate. Serialize would have kept the lane and its brief and taken L15's head, whose PR was already up.
//
// The mechanism (kernel, facts only; invariant 1): for an AUT-OVERLAP question of a parallel run, the Manager's wake
// (lane question or run card) carries what the kernel read, outside the data fence:
//  - each lane the question says it shares files with: where it stands and the PR it names, from the run's own lane
//    files (`readActiveRunState`'s `lane_runs`, the read the run's card uses);
//  - every earlier Defer of the same item in the same run of the same checkout, from Studio's own `lane_answered`
//    records matched by their `lane_runs` row (who chose it, when, and Loomwright's own result line), and that the
//    item came back in a new lane after it.
// It picks no answer and refuses none. Which option to prefer when the other lane's PR is already open is the owner's
// policy: the Manager's charter and its `preferences.md` (memory the owner reads and edits, in every Manager wake's
// context). The wake says so, naming the file; nothing here writes it.
//
// Honest limits: the lanes are read from the question's own text ("shares <files> with L15, L19 running beside it"),
// Loomwright's wording since 18.x; a question worded otherwise gets no peer facts, only the earlier defers. A PR named
// by a lane's run file is not checked on GitHub here (the wake's lookup guide offers kernel_github_pr_get for that).
// Every text read here is untrusted data: shown as data, never run.

import { readActiveRunState } from "./retired-runs.js";
import { laneRunIds } from "./run-rulings.js";
import type { RunLane } from "./run-state.js";
import type { Store } from "../store/index.js";

/** Loomwright's scope re-gate code for two lanes that plan the same files. */
export const OVERLAP_HEADER = "AUT-OVERLAP";
/** The longest run-file or result line quoted in a fact, so one long line can't crowd the wake. */
export const MAX_FACT_LINE = 300;
/** The most earlier defers a wake lists (the newest kept). */
export const MAX_DEFERS_LISTED = 6;

const LANE = /^L[0-9]{1,3}$/;
const ITEM = /\.supervisor\/requirements\/[^\s()]+\.md/;

/** One earlier Defer of the same item in the same run, from Studio's `lane_answered` record. */
export interface PriorDefer {
  readonly lane: string;
  readonly at: string;
  /** `lw-manager`, `owner`, …: the record's `by`. */
  readonly by: string;
  /** Loomwright's own result line (`lane-scope-decide: deferred …`), cut to one line. */
  readonly line: string;
}

/** What the kernel read about one AUT-OVERLAP question. */
export interface OverlapFacts {
  readonly lane: string | null;
  readonly item: string | null;
  /** Each lane the question says it shares files with, as the run's lane files read it (`null`: not in the run's table). */
  readonly peers: readonly { readonly lane: string; readonly read: Pick<RunLane, "state" | "pr"> | null }[];
  readonly defers: readonly PriorDefer[];
}

const oneLine = (s: string): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= MAX_FACT_LINE ? t : `${t.slice(0, MAX_FACT_LINE - 1)}…`;
};

/**
 * The lane an AUT-OVERLAP question is about: the first lane name it opens with (`L20 (…) shares …`, or the
 * coordinator's relay `AUT-OVERLAP — L19 (…) shares …`). Pure.
 */
export function overlapLaneOf(question: string | null | undefined): string | null {
  if (typeof question !== "string") return null;
  const m = /^\s*(?:AUT-OVERLAP\s*[—–-]\s*)?(L[0-9]{1,3})\b/.exec(question);
  return m?.[1] ?? null;
}

/** The item path the question names (`.supervisor/requirements/….md`), if any. Pure. */
export function overlapItemOf(question: string | null | undefined): string | null {
  if (typeof question !== "string") return null;
  return ITEM.exec(question)?.[0] ?? null;
}

/**
 * The lanes an AUT-OVERLAP question says the lane shares files with: the lane names right after the first " with "
 * that follows "shares" (`shares a.sh, b.sh with L15, L19 running beside it`, `… with L15, which is running …`). Never
 * the asking lane itself. Pure.
 */
export function overlapPeersOf(question: string | null | undefined, lane: string | null = overlapLaneOf(question)): string[] {
  if (typeof question !== "string") return [];
  const at = question.indexOf("shares ");
  if (at < 0) return [];
  const m = / with ((?:L[0-9]{1,3})(?:(?:, | and |, and )L[0-9]{1,3})*)\b/.exec(question.slice(at));
  if (m?.[1] === undefined) return [];
  const names = m[1].split(/, and |, | and /).filter((n) => LANE.test(n) && n !== lane);
  return [...new Set(names)];
}

interface LaneAnsweredRow {
  readonly at: string;
  readonly payload_json: string;
}

/**
 * Earlier Defers of `item` in run `runId` of `checkout`, other than `lane`'s own, from Studio's `lane_answered` records
 * (oldest first). A run id is not unique across projects (`lane_runs` is `UNIQUE (checkout, parent_run_id)`), so a
 * record counts only when its `lane_run` is this checkout's row for the run (`laneRunIds`, as D117's reads).
 */
export function priorDefersOf(store: Store, checkout: string, runId: string, item: string, lane: string | null): PriorDefer[] {
  const lanes = laneRunIds(store, { checkout, runId });
  if (lanes.size === 0) return [];
  const rows = store
    .prepare<[string], LaneAnsweredRow>(
      `SELECT at, payload_json FROM events
        WHERE kind = 'lane_answered' AND json_valid(payload_json)
          AND json_extract(payload_json, '$.parent_run_id') = ?
          AND json_extract(payload_json, '$.decision') = 'defer'
          AND json_extract(payload_json, '$.ok') = 1
        ORDER BY id`,
    )
    .all(runId);
  const out: PriorDefer[] = [];
  for (const row of rows) {
    const p = JSON.parse(row.payload_json) as { lane?: unknown; lane_run?: unknown; by?: unknown; line?: unknown };
    if (typeof p.lane_run !== "number" || !lanes.has(p.lane_run)) continue;
    if (typeof p.lane !== "string" || p.lane === lane || typeof p.line !== "string" || !p.line.includes(item)) continue;
    out.push({ lane: p.lane, at: row.at, by: typeof p.by === "string" ? p.by : "unknown", line: oneLine(p.line) });
  }
  return out;
}

/**
 * What the kernel reads about an AUT-OVERLAP question of run `runId` in `checkout` (`lane` when the wake knows it,
 * else read from the question). `undefined` for any other gate. Reads only; an unreadable run reads no peers.
 */
export function overlapFacts(store: Store, input: { readonly checkout: string; readonly runId: string | undefined; readonly kind: string; readonly question: string | null | undefined; readonly lane?: string | null }): OverlapFacts | undefined {
  if (input.kind !== OVERLAP_HEADER || input.runId === undefined) return undefined;
  const lane = input.lane ?? overlapLaneOf(input.question);
  const read = readActiveRunState(store, input.checkout);
  const run = read.ok ? read.runs.find((r) => r.run_id === input.runId) : undefined;
  const lanes = run?.lane_runs ?? [];
  const item = overlapItemOf(input.question) ?? (lane === null ? null : (lanes.find((l) => l.lane === lane)?.item ?? null));
  const peers = overlapPeersOf(input.question, lane).map((name) => {
    const row = lanes.find((l) => l.lane === name);
    return { lane: name, read: row === undefined ? null : { state: row.state, pr: row.pr } };
  });
  const defers = item === null ? [] : priorDefersOf(store, input.checkout, input.runId, item, lane);
  return { lane, item, peers, defers };
}

/**
 * The wake lines for `facts`, outside the data fence: kernel text over run-file and record values (each cut to one
 * line). `[]` when the kernel read nothing to say. Pure.
 */
export function overlapFactLines(facts: OverlapFacts | undefined, manager: string): string[] {
  if (facts === undefined) return [];
  const known = facts.peers.filter((p) => p.read !== null);
  if (known.length === 0 && facts.defers.length === 0) return [];
  const self = facts.lane ?? "this lane";
  const lines = ["Facts the kernel read about this overlap (from the run's lane files and Studio's own answer records; they pick no answer):"];
  for (const p of known) {
    const state = oneLine(p.read?.state ?? "unknown").replace(/_/g, " ");
    lines.push(
      p.read?.pr
        ? `- ${p.lane} reads ${state} and its run file names PR ${oneLine(p.read.pr)}: that lane's PR is already up, so a Serialize answer has a PR to wait for and a head to take.`
        : `- ${p.lane} reads ${state} and its run file names no PR yet.`,
    );
  }
  const defers = facts.defers.slice(-MAX_DEFERS_LISTED);
  if (defers.length > 0) {
    const item = facts.item === null ? "this item" : oneLine(facts.item);
    lines.push(
      `- ${item} was deferred ${facts.defers.length === 1 ? "once" : `${facts.defers.length} times`} earlier in this run${facts.defers.length > defers.length ? ` (the newest ${defers.length} listed)` : ""}, and after ${facts.defers.length === 1 ? "it" : "each"} Loomwright started it again in a new lane, which planned it from the start and reached this gate again; ${self} is the latest:`,
      ...defers.map((d) => `  - ${d.lane} at ${d.at}, chosen by ${d.by}. Loomwright's result (data): ${JSON.stringify(d.line)}`),
      `- In this run, ${facts.defers.length === 1 ? "that defer" : "each of those defers"} removed its lane and left its saved Launch Pad brief in the run's salvage folder, and the item's next lane planned it again rather than reuse it. Serialize and Continue in parallel keep ${self} and its brief.`,
    );
  }
  lines.push(`Which option to prefer here is the owner's call, set in your charter and memory/${manager}/preferences.md (in your context above); these facts are what the kernel knows, not a pick.`);
  return lines;
}
