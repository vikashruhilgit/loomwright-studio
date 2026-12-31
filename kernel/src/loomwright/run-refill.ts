// D159: a per-PR parallel run with a free lane, an item that can start now and no coordinator coming is woken once, with
// the reason.
//
// Live case (run automate-2026-12-17-202218, `--parallel 5`, `wave_mode: off`, Loomwright 18.29.0, 2026-12-19): the owner
// merged L5's PR #1252 at 06:49:21Z and Studio woke the coordinator. It closed L5 out, relaunched the stalled L7, armed
// `lane-wait` and ended its turn. Six more woken turns did the same by 07:19Z. None ran Loomwright's per-PR Refill
// (`lane-fill --write` after `plan-waves`), so the run ran 2 of 5 lanes while `archive-approved/02` could start, until the
// next merge at 15:52Z (which repeated it on 18.31.0). Nothing in the kernel noticed:
// - the lane watch (D63) wakes on lane and wave events, and a free slot is neither;
// - the coordinator's own `lane-wait` step was open, so the lane watchdog yielded to it (D113's `backstopYield`), and a
//   `lane-wait` waits for lane events, never for a free slot;
// - the run stall net (D91) needs no lane working, and L6 and L7 were working.
// Not yet shipped (2026-12-19): loomwright#1257, open, makes Loomwright own the refill (its Stop guard holds the
// coordinator's turn end while `lane-fill --starts` names an item, and `fleet-closeout` ends with a `refill —` line). No
// released Loomwright has it, so today this watch is the only refill path after a partial close-out on every install.
// Once #1257 ships it becomes the backstop for a coordinator that ended anyway, or one on an older install.
//
// The rule (generic, invariant 1: Loomwright's planner decides what can start, the kernel only asks it): in each lane-watch
// pass, from the same `lane-status --json` read, a linked run whose document reads `wave_mode: off` and `running`, whose run
// file holds fewer live lanes than its `- parallel: N` and an unchecked Queue item no lane holds, and whose coordinator
// may be woken now (`wakeBlock`: no live coordinator or run session, no held run lock, not the owner's Stop, the kill
// switch or Manual mode), gets one read-only `lane-fill <run file> --starts` at most every `REFILL_CHECK_MS`. Every item
// it names is an item the planner would start now that holds no lane. The wake is the refill watch's (`requestWake`,
// owner `refill_watch`), and its transition is the sorted set of those items, so the same unchanged set wakes once: a
// coordinator that ends again without refilling is not woken again for it, and a new set (another lane closed out, an
// item added) is a new transition. An install that predates `--starts` answers it with a usage refusal; the plain
// `lane-fill` reading is used then (its `… can start now and holds no lane yet` slots).

import { readRunText } from "../fence/read-plain.js";
import { join } from "node:path";
import type { Store } from "../store/store.js";
import type { CoordinatorWakeDeps, WakeDoc } from "./coordinator-wake.js";
import { isPerPrDoc, wakeBlock } from "./coordinator-wake.js";
import type { LaneRunRow } from "./lane-watch.js";
import { firstLine, laneScriptOf, parentRunFileOf } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";
import { requestWake } from "./wake-supervisor.js";

/** At most one `lane-fill` read of a run per this many milliseconds (the lane watch runs every 15 s). */
export const REFILL_CHECK_MS = 60_000;
/** One `lane-fill` read's ceiling (it reads `lane-status --json` and runs the planner). */
export const REFILL_TIMEOUT_MS = 60_000;
/** The prefix of a refill wake's transition; the rest is the sorted items. */
export const REFILL_TRANSITION = "refill";

/** Lane states that hold no slot (Loomwright's `lane-fill`: every lane row not removed or abandoned holds one). */
const FREE_STATES: readonly string[] = Object.freeze(["removed", "abandoned"]);

/** What a run file and the pass's read say about the run's slots. */
export interface RefillSlots {
  readonly n: number;
  readonly live: number;
  /** Unchecked Queue items that no lane row of the document holds, in Queue order. */
  readonly unplaced: readonly string[];
}

/**
 * The run file's `- parallel: N` (in `## Run Config`) and unchecked Queue items, against the document's lanes: the slots
 * free, and the items no lane holds. `undefined` when the file names no N of 1 or more. Pure.
 */
export function refillSlotsOf(runFile: string, doc: WakeDoc): RefillSlots | undefined {
  let section = "";
  let n: number | undefined;
  const queue: string[] = [];
  for (const line of runFile.split("\n")) {
    if (line.startsWith("## ")) {
      section = line.slice(3).trim();
      continue;
    }
    if (section === "Run Config" && n === undefined) {
      const m = /^-\s*parallel:\s*(\d+)/.exec(line);
      if (m !== null) n = Number(m[1]);
    }
    if (section === "Queue" && line.startsWith("- [ ] ")) queue.push(line.slice(6).trim());
  }
  if (n === undefined || !Number.isInteger(n) || n < 1) return undefined;
  const held = doc.lanes.filter((l) => !FREE_STATES.includes(l.state));
  const items = new Set(doc.lanes.map((l) => l.item).filter((i): i is string => typeof i === "string"));
  return { n, live: held.length, unplaced: queue.filter((i) => i !== "" && !items.has(i)) };
}

/**
 * The items a `lane-fill` read names as able to start now: `lane-fill: start <item>` lines (`--starts`), else the plain
 * reading's `lane-fill: slot <k> — <item> can start now and holds no lane yet (…)` slots. Lane-fill text is data
 * (invariant 3): an item is kept only as one line of at most 500 characters. Pure.
 */
export function startsOf(out: string): string[] {
  const items: string[] = [];
  for (const line of out.split("\n")) {
    const start = /^lane-fill: start (\S.*)$/.exec(line);
    const slot = start === null ? /^lane-fill: slot \d+ — (\S.*?) can start now and holds no lane yet \(/.exec(line) : null;
    const item = (start ?? slot)?.[1]?.trim();
    if (item !== undefined && item !== "" && item.length <= 500 && !items.includes(item)) items.push(item);
  }
  return items;
}

/** Whether a `--starts` call was refused as an unknown option (an install from before it). Pure. */
export const startsUnknown = (code: number | null, out: string): boolean => code !== 0 && /unknown option --starts/.test(out);

/** The refill wake's transition for a set of items: one per distinct set, whatever their order. Pure. */
export const refillTransitionOf = (items: readonly string[]): string => `${REFILL_TRANSITION} ${[...items].sort().join(", ")}`;

/** The kernel's words for why it wakes the coordinator. Pure. */
export function refillReasonOf(items: readonly string[], slots: RefillSlots): string {
  return `${String(items.length)} item(s) can start now in a free lane and hold no lane (running ${String(slots.live)} of ${String(slots.n)} lanes): ${items.join(", ")}. Refill (lanes.md "Per-PR mode" Refill): plan-waves, lane-create and lane-launch for each, then lane-fill --write`;
}

export type RefillOutcome =
  | { readonly lane_run: number; readonly woke: true; readonly queue_id: number; readonly items: readonly string[] }
  | { readonly lane_run: number; readonly woke: false; readonly why: string; readonly items: readonly string[] };

/** The last `lane-fill` read of each linked run, per store (`REFILL_CHECK_MS`). */
const lastRead = new WeakMap<Store, Map<number, number>>();

/**
 * One refill check of linked run `run` from the pass's read (`doc`): `undefined` when the run has no free slot with an
 * unplaced item (no Loomwright call), else what happened. Writes only through `requestWake`. Never throws on a script
 * failure (it reads as nothing to do now).
 */
export async function watchRunRefill(
  store: Store,
  run: LaneRunRow,
  doc: WakeDoc,
  install: string,
  deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged" | "now">,
  script: ScriptRun,
): Promise<RefillOutcome | undefined> {
  if (!isPerPrDoc(doc) || doc.run_status !== "running") return undefined;
  let text: string;
  try {
    text = readRunText(join(run.checkout, parentRunFileOf(run.parent_run_id)));
  } catch {
    return undefined;
  }
  const slots = refillSlotsOf(text, doc);
  if (slots === undefined || slots.live >= slots.n || slots.unplaced.length === 0) return undefined;
  const block = wakeBlock(store, run, doc, deps);
  if (block !== undefined) return { lane_run: run.id, woke: false, why: block, items: [] };
  const nowMs = deps.now().getTime();
  const reads = lastRead.get(store) ?? new Map<number, number>();
  lastRead.set(store, reads);
  const last = reads.get(run.id);
  if (last !== undefined && nowMs - last < REFILL_CHECK_MS) return { lane_run: run.id, woke: false, why: "refill_read_recent", items: [] };
  reads.set(run.id, nowMs);
  const lanes = laneScriptOf(install);
  const rf = parentRunFileOf(run.parent_run_id);
  let res = await script(lanes, ["lane-fill", rf, "--starts"], { cwd: run.checkout, timeoutMs: REFILL_TIMEOUT_MS });
  if (startsUnknown(res.code, `${res.stdout}\n${res.stderr}`)) res = await script(lanes, ["lane-fill", rf], { cwd: run.checkout, timeoutMs: REFILL_TIMEOUT_MS });
  if (res.code !== 0) return { lane_run: run.id, woke: false, why: `lane_fill_failed: ${firstLine(res.stderr) || firstLine(res.stdout) || `exit ${String(res.code)}`}`, items: [] };
  const items = startsOf(res.stdout);
  if (items.length === 0) return { lane_run: run.id, woke: false, why: "nothing_can_start", items: [] };
  return store.transaction((): RefillOutcome => {
    // The read took time: the coordinator may have come back meanwhile. Re-check before the one door.
    const again = wakeBlock(store, run, doc, deps);
    if (again !== undefined) return { lane_run: run.id, woke: false, why: again, items };
    const w = requestWake(store, run, { owner: "refill_watch", transition: refillTransitionOf(items), reasons: [refillReasonOf(items, slots)], now: deps.now(), extra: { items } });
    if (w.woke) return { lane_run: run.id, woke: true, queue_id: w.queue_id, items };
    return { lane_run: run.id, woke: false, why: w.why === "joined" ? `joined_queued: ${String(w.queue_id)}` : w.why, items };
  });
}
