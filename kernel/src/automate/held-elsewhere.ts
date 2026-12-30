// D298: Loomwright's `claimed_elsewhere` pause (19.5.0): every item a run has left is being built in another run of the
// same checkout, so it parks before it picks one. Nothing failed. Its run file says which run holds what in one
// `## Progress` line, written by `automate-next-step.sh` (a sequential run) or by the coordinator (a parallel run):
//
//   <time> parked claimed_elsewhere — every item left is held: <item> (being built in <run>, PR 7); <item> (needs <item>, which is not finished in <run> yet)
//
// That text is untrusted data: cut to one line, clipped, shown as text only. What the holding runs are doing is not in
// it; `heldElsewhere` reads that from the same read of the run files, because a holding run that is itself paused or
// stopped will never finish by waiting for it. Reads only: nothing here resumes, retires or fails a run.

import { isRunId } from "../loomwright/lanes.js";
import { SETUP_REFUSED } from "./setup-stop.js";
import { oneLine } from "./text-rules.js";
import type { RunFile, RunStateRead } from "./run-state.js";

/** The run file's `pause_reason` for this pause. */
export const CLAIMED_ELSEWHERE = "claimed_elsewhere";

/** The most held items a run answers, and the longest text of each. */
const MAX_HELD = 20;
const MAX_TEXT = 300;

/** One held item as the run file's own line words it; `item` is null when the line isn't in the script's form. */
export interface HeldItem {
  readonly item: string | null;
  readonly why: string;
  /** The holding run, or null when the line names none Studio can read. */
  readonly run_id: string | null;
}

/**
 * What the holding runs are doing, the one that needs the owner most first: `stopped` (paused, or its session ended
 * mid-item), `merge` (its PR waits to be merged), `going`, `finished` (done, retired or gone), `unknown`.
 */
export type HolderState = "stopped" | "merge" | "going" | "finished" | "unknown";

export interface HeldElsewhere {
  readonly items: readonly HeldItem[];
  /** Held items left out of `items`. */
  readonly more: number;
  readonly state: HolderState;
}

const PARKED = new RegExp(`\\bparked ${CLAIMED_ELSEWHERE}\\b\\s*(?:—|-|:)?\\s*(.*)$`);
const HELD = /^(\S.*?\.md) \((.*)\)$/;
const HOLDER = /\b(?:being built|finished) in ([A-Za-z0-9._-]+)/;

const cut = (text: string): string => {
  const line = oneLine(text).trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT - 1)}…` : line;
};

/** The run id a held item's text names, its lane suffix dropped: the parent run is what the owner resumes or retires. */
function holderOf(why: string): string | null {
  const id = (HOLDER.exec(why)?.[1] ?? /\bautomate-\d{4}-\d\d-\d\d-\d{6}(?:-L\d+)?\b/.exec(why)?.[0])?.replace(/\.+$/, "").replace(/-L\d+$/, "");
  return id !== undefined && isRunId(id) ? id : null;
}

/** The held items of a run file's last `parked claimed_elsewhere` line, `[]` when it has none. Pure. */
export function heldItemsOf(lines: readonly string[]): HeldItem[] {
  const line = lines.findLast((l) => l.startsWith("- ") && PARKED.test(l));
  const text = line === undefined ? "" : (PARKED.exec(line)?.[1] ?? "").replace(/^every item left is held:\s*/, "").trim();
  if (text === "") return [];
  return text.split(/; (?=\S+\.md \()/).map((part) => {
    const m = HELD.exec(part.trim());
    const why = cut(m === null ? part : (m[2] as string));
    return { item: m === null ? null : cut(m[1] as string), why, run_id: holderOf(m === null ? part : (m[2] as string)) };
  });
}

type Stranded = (run: RunFile) => boolean;

function stateOf(runId: string | null, read: Extract<RunStateRead, { ok: true }>, stranded: Stranded): HolderState {
  if (runId === null) return "unknown";
  const run = read.runs.find((r) => r.run_id === runId);
  if (run === undefined || run.status === "done") return "finished";
  if (run.status === "paused") return run.pause_reason === "awaiting_merge" ? "merge" : "stopped";
  if (run.status !== "running") return "unknown";
  // The lock names the run it drives; one that names none may be this run's.
  const driven = read.lock.held && (read.lock.run_id === undefined || read.lock.run_id === runId);
  return !driven && stranded(run) ? "stopped" : "going";
}

const ORDER: readonly HolderState[] = ["stopped", "merge", "going", "unknown", "finished"];

/** Who holds what `run` has left and what they are doing, or undefined when `run` isn't in this pause. `stranded` is `isStranded` (`./run-state.ts`, which imports this module). Pure. */
export function heldElsewhere(run: Pick<RunFile, "pause_reason" | "status" | "held">, read: Extract<RunStateRead, { ok: true }>, stranded: Stranded): HeldElsewhere | undefined {
  if (run.status !== "paused" || run.pause_reason !== CLAIMED_ELSEWHERE) return undefined;
  const all = run.held ?? [];
  const states = all.map((h) => stateOf(h.run_id, read, stranded));
  return { items: all.slice(0, MAX_HELD), more: Math.max(0, all.length - MAX_HELD), state: ORDER.find((s) => states.includes(s)) ?? "unknown" };
}

/** A pause reason for a sentence: this pause and a setup stop (D304) in plain words, every other as the run file has it. */
export function pauseWords(reason: string | null): string | null {
  if (reason === SETUP_REFUSED) return "the setup check stopped it";
  return reason === CLAIMED_ELSEWHERE ? "every item left is being built in another run" : reason;
}
