// D184: which `abandoned` lanes of a parallel run were only put off (Loomwright's "defer to the next wave"), and which
// lane is trying the item again. Loomwright's lane table says `abandoned` for a deferred lane, a dropped one and one
// removed with `--abandon` alike; the difference is in the parent run file's own `## Progress` lines:
//
//   - `lane abandoned: L18 (<run>-L18) — deferred to the next wave by the scope re-gate (AUT-OVERLAP); salvage kept at …`
//     or `… by the owner after its no-PR stop; …`. A drop writes this same line, so it proves nothing alone;
//   - `scope re-gate: L18 defer to next wave — <item> left unchecked for the next plan-waves (shared <files> with L15)`:
//     the defer itself;
//   - `scope re-gate: L18 drop — …`: a drop, never a defer.
//
// The rules:
// - Loomwright's `end` (D179, `./lane-end.ts`) wins when the read has one: another outcome than `deferred` is never
//   relabelled. Without it (a failed or slow `lane-status`, a settled run, a list that reads no `end`), a lane is a
//   deferred one only when both lines above read, name the lane's own item, no drop line does, and the reason is one
//   Studio knows. Anything less keeps today's word: `abandoned`.
// - Tries belong to one item by its requirement path in the lane table, compared whole; never by a title.
// - `retried_as` is the newest later lane of the item, whatever its state, so a chain of tries ends at one lane.
// - Display only. The table's `abandoned` keeps its meaning everywhere the kernel acts on it (admission, fill, the
//   update's blockers, stranded checks), and `LaneCounts.abandoned` stays the whole count.
// - Every line read here is data (invariant 3): matched by shape, bounded, shown, never run.

import { join } from "node:path";
import type { LaneEnd } from "./lane-end.js";
import { parentRunFileOf } from "./lanes.js";
import type { LaneCounts, LaneTableRow } from "./lanes.js";
import { readRunFile } from "./run-close.js";

/**
 * What became of a deferred lane's item: `retried` (a later lane has it), `waiting` (its Queue row is still open),
 * `done` or `dropped` (its row was checked off with no later lane), `ended` (the run is over, or its row can't be read).
 */
export type PutOffItem = "retried" | "waiting" | "done" | "dropped" | "ended";

/** A lane that was put off, not lost. */
export interface LanePutOff {
  readonly item: PutOffItem;
  /** The newest later lane of the same item; null unless `retried`. */
  readonly retried_as: string | null;
  /** Why it was put off, in one plain sentence. */
  readonly reason: string;
}

type TableLane = Pick<LaneTableRow, "lane" | "item" | "state">;

const LANE = "L[1-9]\\d?";
const ABANDONED = new RegExp(`^lane abandoned: (${LANE}) \\([^)]*\\) — deferred to the next wave by (.*)$`);
const DEFER = new RegExp(`^scope re-gate: (${LANE}) defer to next wave — (.+?) left unchecked for the next plan-waves(?: \\(shared (.+) with (${LANE}(?:, ${LANE})*)\\))?$`);
const DROP = new RegExp(`^scope re-gate: (${LANE}) drop — `);

interface ParentFacts {
  readonly by: ReadonlyMap<string, string>;
  readonly defers: ReadonlyMap<string, { readonly item: string; readonly files: readonly string[]; readonly lanes: readonly string[] }>;
  readonly drops: ReadonlySet<string>;
  /** Each Queue item: whether it is checked off, and its `# skipped:` / `# abandoned:` tag. */
  readonly queue: ReadonlyMap<string, { readonly checked: boolean; readonly tag: string | null }>;
  readonly over: boolean;
}

/** The parent run file's lines the tries are read from. Pure. */
function parentFacts(text: string): ParentFacts {
  const by = new Map<string, string>();
  const defers = new Map<string, { item: string; files: string[]; lanes: string[] }>();
  const drops = new Set<string>();
  const queue = new Map<string, { checked: boolean; tag: string | null }>();
  let over = false;
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("## ")) {
      section = line;
      if (/^## Status:\s*done$/.test(line)) over = true;
      continue;
    }
    if (section === "## Queue") {
      const row = /^- \[([ xX])\] (.+?)(?:\s+# ([a-z_]+):.*)?$/.exec(line);
      if (row !== null) queue.set(row[2] as string, { checked: row[1] !== " ", tag: row[3] ?? null });
      continue;
    }
    if (section !== "## Progress" || !line.startsWith("- ")) continue;
    const said = line.slice(2).replace(/^\d{4}-\d{2}-\d{2}T\S+ /, "");
    const ab = ABANDONED.exec(said);
    if (ab !== null) by.set(ab[1] as string, ab[2] as string);
    const df = DEFER.exec(said);
    if (df !== null) defers.set(df[1] as string, { item: df[2] as string, files: (df[3] ?? "").split(", ").filter((f) => f !== ""), lanes: (df[4] ?? "").split(", ").filter((l) => l !== "") });
    const dr = DROP.exec(said);
    if (dr !== null) drops.add(dr[1] as string);
  }
  return { by, defers, drops, queue, over };
}

/** `L15`, `L15 and L19`, `L1, L2 and L3`. */
function lanesWords(lanes: readonly string[]): string {
  return lanes.length < 2 ? (lanes[0] ?? "") : `${lanes.slice(0, -1).join(", ")} and ${lanes[lanes.length - 1] as string}`;
}

/** Why a lane was put off, from the gate that did it (most specific first, as Loomwright reads one), or null for one Studio does not know. */
function reasonOf(gates: readonly string[], lanes: readonly string[], files: readonly string[], total: number): string | null {
  if (gates.includes("AUT-OVERLAP")) {
    if (lanes.length === 0) return "It changes the same files as another lane.";
    const first = files[0]?.slice(0, 200);
    const which = first === undefined ? "" : `: ${first}${total > 1 ? ` and ${total - 1} more` : ""}`;
    return `It changes the same ${total === 1 ? "file" : "files"} as ${lanesWords(lanes)}${which}.`;
  }
  if (gates.includes("AUT-DRIFT")) return "Its requirement changed while it was being worked on.";
  if (gates.includes("LP-SCOPE")) return "Its plan grew beyond the files its item names.";
  if (gates.includes("no_pr_stop")) return "Its plan stopped without a PR.";
  return null;
}

/** The gates Loomwright's `deferred to the next wave by …` names. */
function gatesOf(by: string): string[] {
  if (by.startsWith("the owner after its no-PR stop")) return ["no_pr_stop"];
  const m = /^the scope re-gate \(([^)]+)\)/.exec(by);
  return m === null ? [] : (m[1] as string).split(", ");
}

const laneNumber = (lane: string): number => Number(lane.slice(1));

/**
 * The put-off lanes of a run by lane name (module comment). `text` is the parent run file (`undefined` when it can't be
 * read), `ends` Loomwright's `end` of each lane whose read has one, `settled` whether Studio settled the run. Pure.
 */
export function laneTriesOf(rows: readonly TableLane[], text: string | undefined, ends: ReadonlyMap<string, LaneEnd> = new Map(), settled = false): Map<string, LanePutOff> {
  const out = new Map<string, LanePutOff>();
  const facts = parentFacts(text ?? "");
  for (const row of rows) {
    if (row.state !== "abandoned" || row.item === null) continue;
    const end = ends.get(row.lane);
    let reason: string | null;
    if (end !== undefined) {
      if (end.outcome !== "deferred") continue;
      const b = end.blocker;
      reason = reasonOf(end.reason_code === null ? [] : [end.reason_code], b?.lanes.map((l) => l.lane) ?? [], b?.paths ?? [], b?.paths_total ?? 0) ?? end.reason;
    } else {
      const by = facts.by.get(row.lane);
      const defer = facts.defers.get(row.lane);
      if (by === undefined || defer === undefined || defer.item !== row.item || facts.drops.has(row.lane)) continue;
      reason = reasonOf(gatesOf(by), defer.lanes, defer.files, defer.files.length);
    }
    if (reason === null) continue;
    const later = rows.filter((r) => r.item === row.item && laneNumber(r.lane) > laneNumber(row.lane)).sort((a, b) => laneNumber(b.lane) - laneNumber(a.lane))[0];
    if (later !== undefined) {
      out.set(row.lane, { item: "retried", retried_as: later.lane, reason });
      continue;
    }
    const q = facts.queue.get(row.item);
    const fate = end?.item_fate?.state;
    const item: PutOffItem =
      fate === "done_by"
        ? "done"
        : fate === "dropped" || (q?.checked === true && (q.tag === "skipped" || q.tag === "abandoned"))
          ? "dropped"
          : q?.checked === true
            ? "done"
            : !settled && !facts.over && (q !== undefined || fate === "requeued")
              ? "waiting"
              : "ended";
    out.set(row.lane, { item, retried_as: null, reason });
  }
  return out;
}

/** `laneTriesOf` for run `parentRunId` in `checkout`. The run file is read only when a lane reads `abandoned`. Never throws. */
export function readLaneTries(checkout: string, parentRunId: string, rows: readonly TableLane[], ends?: ReadonlyMap<string, LaneEnd>, settled = false): Map<string, LanePutOff> {
  if (!rows.some((r) => r.state === "abandoned")) return new Map();
  return laneTriesOf(rows, readRunFile(join(checkout, parentRunFileOf(parentRunId))), ends, settled);
}

/** `counts` with the put-off lanes told apart: `retried` (a later lane has the item) and `deferred` (none has). Pure. */
export function countsWithTries(counts: LaneCounts, tries: ReadonlyMap<string, LanePutOff>): LaneCounts {
  if (tries.size === 0) return counts;
  const retried = [...tries.values()].filter((t) => t.item === "retried").length;
  return { ...counts, retried, deferred: tries.size - retried };
}
