// D144: which of a project's runs parked or finished since the kernel last looked, for the Manager's run wake
// (`./run-events.ts`, `lw-manager-run:<workspace>:<run_id>:paused:<reason>` / `…:done`).
//
// Live, 2026-12-18 02:18–02:45Z: a triage session ran Loomwright's own `automate-helpers.sh dismissed-decide <run>.md
// <draft> drop` 353 times. Each call appends a Progress line to a run file that finished weeks earlier. The sweep then
// read "a park or finish at or after the settings' set_at" from the run file's mtime, so 46 long-finished runs
// (`automate-2026-10-27-125907-L1` to `automate-2026-12-05-155414`) each read as a finish just now. The kernel queued 46
// `…:done` wakes (queue ids 15710 on) and started 46 Manager sessions, one a minute. The `…:done` dedupe did not stop
// them, because these runs finished before set_at and had never been woken for. Any later write to a finished run file
// has the same effect: a ledger row, a backlog stamp, a meta-sync pull, or a rename-rewrite (which also resets birthtime).
//
// A file's mtime says when the file was last written, not when the run changed state, and Loomwright's run file does not
// date its own status change either: `## Status: done` has no timestamp, and the Progress line beside a finish is free
// text that has changed across versions and was hand-written in older runs (`auto-finalized`, `archived by owner`, `wave
// closed`, `TERMINATION`, `RUN COMPLETE` …). Matching it would be reading Loomwright's internals, not its contract. So the
// kernel dates a park or a finish by its own observation instead: it keeps the state each run read the last time
// this sweep looked, and a run wakes only when it now reads a park or finish it did not read then.
//
// - The record lives in `events` (`run_states_seen`, one row per project whenever its runs' open states change), so a
//   kernel restart keeps it. It holds only runs that were not `done` (`done` is terminal in Loomwright: `run-archive`
//   and `finalize-empty` stamp it, and a resume of a done run is refused), so the row stays small however many runs finish.
// - A run in the record that now reads a different park or reads `done` changed since the last look: it wakes.
// - A run the sweep has not seen this process, with no entry in the record (a new run file, or any run at the first
//   sweep after a start), is dated by its own creation record, the first timestamped `## Progress` line. Loomwright
//   writes that line when it creates the run, and later writes only append, so a ledger line never moves it. Such a
//   run wakes only if it was created after the last look (or after `set_at` when there is none): a new run that parked
//   or finished between two sweeps. An old run file, touched or pulled in, wakes nobody. A run with no timestamped
//   Progress line is never dated by its mtime: it wakes nobody (one such file in the live checkout, from July).
// - When the record is older than `set_at` (the owner saved the settings since), nothing it saw changing is dated after
//   `set_at`, so the sweep records the new states and wakes nobody for them (no backfill, as before).
//
// What this still catches: a run created and parked or finished between two sweeps (30 s), or while the kernel was
// stopped, by its creation line being newer than the last look; a run open at the last look, whatever happened to it
// while the kernel was stopped. Honest limits: the persisted record's time is its last write, so after a restart it
// may read older than the last look, which only widens "new" to runs created since then (each wakes once, by its
// dedupe key). A change in the 30 s before the owner saves the settings is not woken for. With no record at all (the
// first sweep after this was installed, or after the owner first saves the settings), a run created before `set_at`
// that was never seen open and already reads parked or finished is not woken for: nothing dates its park after
// `set_at` but its mtime, which is the flaw this replaces. At the install that is only a park in the restart's window,
// since the old sweep had already woken every park since `set_at` (their `source_ref`s are in the queue); after the
// settings are first saved, only one in the first 30 s. Reads only, apart from the `run_states_seen` row, which the
// caller writes (`record`) once its wakes are queued.

import { readRunText } from "../fence/read-plain.js";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/index.js";
import type { RunFile } from "./run-state.js";
import { runStateKey } from "./stale-run-wake.js";

/** The `events` kind of the sweep's record of a project's open run states. */
export const RUN_STATES_SEEN_EVENT = "run_states_seen";

/** How much older than the last look a new run's creation line may read (a run file written just as the sweep listed the folder). */
export const NEW_RUN_SLACK_MS = 60_000;

/** What the sweep saw the last time it looked at a project: each run's state, and when. */
interface Seen {
  /** Every run the sweep read this process (`done` included); from the persisted record, only the open ones. */
  readonly states: ReadonlyMap<string, string>;
  readonly at: number;
}

const seen = new Map<number, Seen>();

/** The persisted record of `workspaceId`'s open runs, or `undefined` when none was made. */
function persisted(store: Store, workspaceId: number): Seen | undefined {
  const raw = store
    .prepare<[string, number], string>(
      "SELECT payload_json FROM events WHERE session_id IS NULL AND kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.workspace_id') = ? ORDER BY id DESC LIMIT 1",
    )
    .pluck()
    .get(RUN_STATES_SEEN_EVENT, workspaceId);
  if (raw === undefined) return undefined;
  const p = JSON.parse(raw) as { seen_at?: unknown; open?: unknown };
  const at = typeof p.seen_at === "string" ? Date.parse(p.seen_at) : NaN;
  if (!Number.isFinite(at) || typeof p.open !== "object" || p.open === null) return undefined;
  const states = new Map<string, string>();
  for (const [id, key] of Object.entries(p.open as Record<string, unknown>)) if (typeof key === "string") states.set(id, key);
  return { states, at };
}

/** The open (not `done`) runs of `states`, sorted, as the record stores them. */
function openOf(states: ReadonlyMap<string, string>): Record<string, string> {
  const open: Record<string, string> = {};
  for (const id of [...states.keys()].sort()) {
    const key = states.get(id) as string;
    if (key !== "done") open[id] = key;
  }
  return open;
}

/** The first timestamped `## Progress` line of a run file (its creation record), or `undefined` when it has none. */
export function runCreatedAt(file: string): number | undefined {
  let text: string;
  try {
    text = readRunText(file);
  } catch {
    return undefined;
  }
  let inProgress = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      if (inProgress) return undefined;
      inProgress = line.trim() === "## Progress";
      continue;
    }
    if (!inProgress) continue;
    const m = /^- (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)(?:\s|$)/.exec(line);
    if (m !== null) {
      const at = Date.parse(m[1] as string);
      return Number.isFinite(at) ? at : undefined;
    }
  }
  return undefined;
}

/** A sweep's read: the runs to wake, and `record`, which notes what this sweep saw (in process and, when it changed, on disk). */
export interface RunStateRead {
  readonly changed: readonly RunFile[];
  readonly record: () => void;
}

/**
 * The runs of `runs` (a project's top-level runs, lanes already left out) that parked or finished since the sweep last
 * looked. `setAt` is the question settings' `set_at`: nothing before it wakes. Nothing is recorded until the caller
 * calls `record`, after it queued every wake (PR #528 review): a kill between the two leaves the last look as it was,
 * so the next sweep finds the same changes again and the queue's `source_ref` dedupes the wakes already queued. A
 * record written first would mark a run seen whose wake never reached the queue, and it would never wake (invariant 2).
 */
export function runStateChanges(store: Store, workspaceId: number, checkout: string, runs: readonly RunFile[], setAt: string, now: Date): RunStateRead {
  const since = Date.parse(setAt);
  const last = seen.get(workspaceId) ?? persisted(store, workspaceId);
  const states = new Map<string, string>();
  for (const run of runs) states.set(run.run_id, runStateKey(run));
  // The last look was before the settings (or never happened): a change it would show is not dated after set_at.
  const datable = last !== undefined && last.at >= since;
  // A run not in the last look is new if its creation line reads after this bound.
  const newAfter = last === undefined ? since : Math.max(since, last.at - NEW_RUN_SLACK_MS);
  const folder = join(resolve(checkout), ".supervisor", "automate");
  const changed: RunFile[] = [];
  for (const run of runs) {
    const key = states.get(run.run_id) as string;
    if (run.status !== "paused" && run.status !== "done") continue;
    const before = last?.states.get(run.run_id);
    if (before !== undefined) {
      if (before !== key && datable) changed.push(run);
      continue;
    }
    // Not in the last look: a run file new to the folder (created, or pulled in from the meta branch), or, from the
    // persisted record, a run that was already `done`. Date it by its creation line; an untouched file is skipped on its
    // mtime first (its creation line cannot be newer than its last write), so a restart reads only touched files.
    const file = join(folder, `${run.run_id}.md`);
    let mtime: number;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      continue;
    }
    if (mtime < newAfter) continue;
    const created = runCreatedAt(file);
    if (created !== undefined && created >= newAfter) changed.push(run);
  }
  // Recorded when the open states changed, and when the record predates the settings, so a restart after the owner
  // saves them reads a record it can date changes against.
  const persist = last === undefined || !datable || JSON.stringify(openOf(states)) !== JSON.stringify(openOf(last.states));
  return {
    changed,
    record: () => {
      if (persist) appendEvent(store, RUN_STATES_SEEN_EVENT, { sessionId: null, taskId: null }, { workspace_id: workspaceId, seen_at: now.toISOString(), open: openOf(states) }, now.toISOString());
      seen.set(workspaceId, { states, at: now.getTime() });
    },
  };
}

/** Forget the in-process record (tests; the persisted one stays). */
export function resetRunStatesSeen(): void {
  seen.clear();
}
