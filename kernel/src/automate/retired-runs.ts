// Retired `/automate` runs (phase 8 item 27b): the kernel's own record that the
// owner retired a paused or stranded run, so its unfinished items are never
// carried into a later handover's backlog again (`./tickets-to-items.ts`, reason
// `run_retired`), even after Loomwright's run file is moved or removed.
//
// The record is one `automate_run_retired` row in the append-only `events` table
// (`events_no_update`), holding the checkout, the run id and the studio item file
// names the run file named when it was retired, and (28c) what closing the run for
// Loomwright did: `loomwright: {abandoned, close}` (`../loomwright/run-close.ts`).
// The kernel never edits, moves or deletes Loomwright's run file itself (invariant
// 4): the close runs Loomwright's own scripts. The owner's Retire route writes it;
// the handover and the paused-runs list read it. An event written before 28c has
// no `loomwright` field, and every reader here reads only `checkout`, `run_id` and
// `items`, so old and new records read alike.
//
// A retire applies only to the lines written before it. A ticket handed over again
// after its run was retired is the playbook's live work again: the handover that
// hands it over appends one `automate_retired_item_handed_again` event naming it
// (`recordHandedAgain`), and `retiredItemNames` reads the two kinds in event
// order, so a later retire names it again and a later hand-over lifts it again.
//
// The reads parse `payload_json` defensively: a row that is not this shape is
// ignored, never thrown. A checkout is compared as `paused-runs.ts` compares it
// (`resolve`, realpath-free).
//
// Imports: the loop's event helper, the store type, `node:path` and this
// feature's files: never the Agent SDK, the session manager or `kernel.ts`.
import { resolve } from "node:path";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import type { LoomwrightRetire } from "../loomwright/run-close.js";
import { isRunId, readRunState, withoutSettledLanes } from "./run-state.js";
import type { RunStateRead } from "./run-state.js";
import { MAX_BACKLOG_ITEMS, isItemName } from "./tickets-to-items.js";

/** The event kind of a retired run (its one writer is `recordRunRetired`). */
export const RUN_RETIRED_EVENT = "automate_run_retired";

/** The event kind of retired items a later handover handed over again (its one writer is `recordHandedAgain`). */
export const RETIRED_HANDED_AGAIN_EVENT = "automate_retired_item_handed_again";

/** One retired run, as recorded. */
export interface RunRetired {
  /** The checkout the run file lives in. */
  readonly checkout: string;
  readonly run_id: string;
  /** The studio item file names (`ticket-….md`) the run file named, each once. */
  readonly items: readonly string[];
  /** 28c: what closing the run for Loomwright did (absent on a record written before 28c). */
  readonly loomwright?: LoomwrightRetire;
}

/** The close outcomes a record may hold. */
const CLOSE_OUTCOMES: readonly string[] = Object.freeze(["done", "parked", "failed", "unsupported"]);

/** Whether `lw` is a `LoomwrightRetire` of bounded size (strings at most 1024 characters, at most `MAX_BACKLOG_ITEMS` abandoned items). */
function validLoomwright(lw: LoomwrightRetire): boolean {
  const short = (v: unknown): boolean => v === undefined || (typeof v === "string" && v.length <= 1024);
  if (typeof lw !== "object" || lw === null || !Array.isArray(lw.abandoned) || lw.abandoned.length > MAX_BACKLOG_ITEMS) return false;
  if (!lw.abandoned.every((i) => typeof i === "string" && i.length <= 1024)) return false;
  const c = lw.close as unknown as Record<string, unknown> | null;
  if (typeof c !== "object" || c === null || !CLOSE_OUTCOMES.includes(c["outcome"] as string)) return false;
  return ["do", "status", "pause_reason", "reason"].every((k) => short(c[k]));
}

/**
 * Records `retired` as one `automate_run_retired` event at `at`. Throws
 * `RangeError` `invalid_input: …`, before anything is written, for an empty
 * checkout, a run id that is not one (`isRunId`), an item that is not an item
 * file name, more than `MAX_BACKLOG_ITEMS` distinct items, or a `loomwright` close
 * outcome of another shape. Repeated items are kept once, in order.
 */
export function recordRunRetired(store: Store, retired: RunRetired, at: string): RunRetired {
  if (typeof retired.checkout !== "string" || retired.checkout === "") throw new RangeError("invalid_input: a retired run needs its checkout");
  if (!isRunId(retired.run_id)) throw new RangeError("invalid_input: the run id is not a Loomwright run id");
  const items = [...new Set(retired.items)];
  const bad = items.find((name) => !isItemName(name));
  if (bad !== undefined) throw new RangeError(`invalid_input: ${JSON.stringify(String(bad).slice(0, 80))} is not a studio item file name`);
  if (items.length > MAX_BACKLOG_ITEMS) throw new RangeError(`invalid_input: a retired run names at most ${MAX_BACKLOG_ITEMS} items (got ${items.length})`);
  if (retired.loomwright !== undefined && !validLoomwright(retired.loomwright)) throw new RangeError("invalid_input: the Loomwright close outcome is not one this record holds");
  const record: RunRetired = { checkout: retired.checkout, run_id: retired.run_id, items, ...(retired.loomwright === undefined ? {} : { loomwright: retired.loomwright }) };
  appendEvent(store, RUN_RETIRED_EVENT, NO_REF, { ...record }, at);
  return record;
}

/** The checkout and item names of one well-formed record payload for `checkout`, else `undefined`. */
function parsedRecord(payloadJson: string, want: string): { checkout: string; p: Record<string, unknown>; items: string[] } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const p = parsed as Record<string, unknown>;
  if (typeof p["checkout"] !== "string" || p["checkout"] === "" || resolve(p["checkout"]) !== want) return undefined;
  const items = Array.isArray(p["items"]) ? (p["items"] as unknown[]).filter(isItemName) : [];
  return { checkout: p["checkout"], p, items };
}

/** Every well-formed retired-run record for `checkout`, oldest first. */
function retiredRecords(store: Store, checkout: string): RunRetired[] {
  const want = resolve(checkout);
  const rows = store.prepare<[string], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").all(RUN_RETIRED_EVENT);
  const out: RunRetired[] = [];
  for (const row of rows) {
    const rec = parsedRecord(row.payload_json, want);
    if (rec === undefined || !isRunId(rec.p["run_id"])) continue;
    const lw = rec.p["loomwright"] as LoomwrightRetire | undefined;
    out.push({ checkout: rec.checkout, run_id: rec.p["run_id"], items: rec.items, ...(lw !== undefined && validLoomwright(lw) ? { loomwright: lw } : {}) });
  }
  return out;
}

/**
 * The newest retired-run record per run id in `checkout`: a Retire whose Loomwright close did not reach `done` can be
 * closed again (`POST /automate/paused-runs/:run_id/close`), which appends a newer record. Reads only.
 */
export function latestRetiredRecords(store: Store, checkout: string): Map<string, RunRetired> {
  const out = new Map<string, RunRetired>();
  for (const r of retiredRecords(store, checkout)) out.set(r.run_id, r);
  return out;
}

/** Whether the owner retired run `runId` in `checkout`, however the path to it was written. Reads only. */
export function isRunRetired(store: Store, checkout: string, runId: string): boolean {
  const at = store.prepare<[string, string], string>("SELECT json_extract(payload_json, '$.checkout') FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ?").pluck().all(RUN_RETIRED_EVENT, runId);
  return at.some((c) => typeof c === "string" && resolvedPath(c) === resolvedPath(checkout));
}

/** The ids of the runs retired in `checkout`. Reads only. */
export function retiredRunIds(store: Store, checkout: string): Set<string> {
  return new Set(retiredRecords(store, checkout).map((r) => r.run_id));
}

/**
 * `readRunState(checkout)` without the runs the owner retired (28c): a retired run is never `live`, never `parked`
 * and never resumed, whatever its run file still reads. The run lock is kept as read: a live holder is a run
 * running now, retired or not, so it still blocks a second drain. Every kernel reader that decides on the run
 * state (the crew's `kernel_automate_state`, the launch's single-drain check, the merge check, PR routing, the PR
 * tracker's owner, the paused-runs list, the Retire/Resume block check) goes through this, so they cannot disagree about a retired run.
 * Discard reads one run's own file raw on purpose: it acts on that run's recorded branch. Reads only.
 */
export function readActiveRunState(store: Store, checkout: string, opts: Parameters<typeof readRunState>[1] = {}): RunStateRead {
  const read = readRunState(checkout, opts);
  if (!read.ok) return read;
  const retired = retiredRunIds(store, checkout);
  if (retired.size === 0) return read;
  return { ...read, runs: withoutSettledLanes(read.runs.filter((r) => !retired.has(r.run_id)), retired) };
}

/**
 * The item file names a retired run in `checkout` named and no handover has handed over again since (event order):
 * a handover never carries them (`run_retired`). Reads only.
 */
export function retiredItemNames(store: Store, checkout: string): Set<string> {
  const want = resolve(checkout);
  const rows = store
    .prepare<[string, string], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE kind IN (?, ?) ORDER BY id")
    .all(RUN_RETIRED_EVENT, RETIRED_HANDED_AGAIN_EVENT);
  const names = new Set<string>();
  for (const row of rows) {
    const rec = parsedRecord(row.payload_json, want);
    if (rec === undefined) continue;
    if (row.kind === RUN_RETIRED_EVENT) {
      if (!isRunId(rec.p["run_id"])) continue;
      for (const name of rec.items) names.add(name);
    } else {
      for (const name of rec.items) names.delete(name);
    }
  }
  return names;
}

/**
 * Records that a handover in `checkout` handed over `handed` (item file names) again: those a retired run named are
 * lifted from `retiredItemNames` by one `automate_retired_item_handed_again` event at `at`. Writes nothing when none
 * of them is retired. Returns the names it lifted, in `handed`'s order.
 */
export function recordHandedAgain(store: Store, checkout: string, handed: Iterable<string>, at: string): string[] {
  const retired = retiredItemNames(store, checkout);
  const items = [...new Set(handed)].filter((name) => isItemName(name) && retired.has(name));
  if (items.length > 0) appendEvent(store, RETIRED_HANDED_AGAIN_EVENT, NO_REF, { checkout, items }, at);
  return items;
}
