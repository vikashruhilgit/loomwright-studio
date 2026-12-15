// D98: the kernel stops waking a coordinator whose kernel run step keeps failing the same way, and asks the owner once.
//
// Live case, run automate-2026-12-09-005520, 2026-12-15 07:47Z–07:55Z (owner's store, read only). D95 made a
// coordinator's backgrounded Loomwright step the kernel's own process, and its end wakes the coordinator
// (`./run-steps.ts` `settle`). Three coordinators in a row re-ran `automate-wave.sh wave-build`, and each build was
// refused or stopped at once: session 607's step exited 1 ("local branch … -w1 already exists", event 123584), 609's
// exited 2 ("STOPPED — conflict merging L17 (PR #1195)", 123671), 611's exited 1 ("-w1 holds a stopped build's
// conflict pack", 123768). Each coordinator ended its turn saying "the kernel is building the wave PR" without acting
// on the STOPPED line, and each step end woke a new one (events 123606, 123673, 123770): about one coordinator every
// two minutes at $0.5–1.6 each on the API key (sessions 607–613 `model_usage_json`), with a Manager stop wake
// between, and no owner card. Nothing on the lanes, the PRs or from the owner changed between those wakes.
//
// So, before a step's end wakes its coordinator, `stepLoopOf` reads the kernel's own ledger (never a session's words:
// a coordinator's "the kernel is building the wave PR" is a claim, D95/D97) for the chain that ends in this step:
// - the run's earlier ended steps (same run, same checkout), newest first, while each is the SAME step (`stepKind`:
//   the Loomwright script and its subcommand, `automate-wave.sh wave-build`) and FAILED (`isFailedEnd`: exited non-zero
//   or died; a `killed` step is the owner's, and never wakes anyway);
// - with no progress between one link's end and the next (`progressBetween`): a lane or wave event D63 saw (a
//   `coordinator_wake` with keys and no `by`, which a merged wave PR is), a lane answered, noted or stopped, the owner's
//   reply or Resume of the run, the owner's yes on a kernel card of the run, or the run retired.
// A link's exit code and last line are NOT compared: Loomwright's refusal changes words and code as its own state
// moves (live: 1, 2, 1, three different lines) while nothing the kernel can see moved. What a result means stays
// Loomwright's (invariant 1); the kernel reads only "the same step failed again, and nothing new came in between".
//
// The chain's length minus one is its repeats. At `STEP_LOOP_REPEAT_CEILING` repeats the kernel stops waking: the step
// settles `looped` and the run gets ONE kernel-held card (`STEP_LOOP_CARD_SOURCE`) naming the step, each failed end's
// exit code and last line, and the coordinator's last words shown as its own unchecked report. A yes queues one resume
// of the coordinator (the owner's yes is progress, so the chain starts again from there); a no leaves the run, which
// stays on the Tasks page, where its card's Retire retires it. Later failed ends of the same chain wake nothing and ask
// nothing more. The card is withdrawn when the chain is broken some other way (a progress event, or the step ending
// well). There is no wall-clock window: elapsed time is not progress, so two failures an hour apart are as much a loop
// as two a minute apart. Lifecycle stays the kernel's (invariant 2); the owner is never given a command to type.

import { STEP_LOOP_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../automate/run-sessions.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_REF, queueCoordinatorWake, queuedLaunchOf } from "../loomwright/coordinator-wake.js";
import { lastCoordinatorMessage } from "../loomwright/run-stall.js";
import { openLaneRuns } from "../loomwright/lane-watch.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";

export { STEP_LOOP_CARD_SOURCE };

/**
 * The most repeats of one failing step the kernel wakes a coordinator for. The first failed end wakes (the coordinator
 * reads the result and acts: Loomwright's protocol); one repeat wakes (the coordinator may have made a change the
 * kernel can't see, such as resolving a conflict pack, and a second try is how it finds out); the second repeat is a
 * loop: two coordinators in a row read the same step failing and did nothing the kernel can see.
 */
export const STEP_LOOP_REPEAT_CEILING = 2;
/** A wake withheld because the step's chain reached the ceiling: `{step, run_id, lane_run, kind, repeats, steps, approval_id}`. */
export const RUN_STEP_LOOP_EVENT = "run_step_loop";
/** A step-loop card's decision acted on, or the card withdrawn: `{approval_id, lane_run, outcome}`. Once per card. */
export const RUN_STEP_LOOP_SETTLED_EVENT = "run_step_loop_settled";
/** The notification source of a step-loop card. */
export const RUN_STEP_LOOP_SOURCE = "kernel:run-step-loop";
/** The `by` of the coordinator wake a yes on the card queues. */
export const STEP_LOOP_CARD_WAKE_BY = "step_loop_card";
/** The card's display bound. */
const MAX_DISPLAY = 4_000;

/** One ended step in a chain, from the kernel's ledger. */
export interface StepLink {
  readonly step: string;
  readonly session: number;
  readonly command: string;
  readonly outcome: string;
  readonly code: number | null;
  readonly last_line: string | null;
  /** The `run_step_ended` event's id and time. */
  readonly end_id: number;
  readonly at: string;
}

/** The chain of same failed steps that ends in one step's end, newest first, and its repeats (length minus one). */
export interface StepLoop {
  readonly kind: string;
  readonly links: readonly StepLink[];
  readonly repeats: number;
}

/** A command's script and subcommand: `automate-wave.sh wave-build` (a step's identity for a loop and a card's title). */
export function stepKind(command: string): string {
  const words = command.trim().split(/\s+/);
  const script = words.findIndex((w) => /\.sh$/.test(w));
  if (script < 0) return words.slice(0, 3).join(" ");
  return [words[script]?.split("/").pop(), words[script + 1]].filter((w) => w !== undefined).join(" ");
}

/** Whether a `run_step_ended` payload is a failure: exited non-zero, or died with no exit status. `killed` is the owner's. */
export function isFailedEnd(p: { readonly outcome?: unknown; readonly code?: unknown }): boolean {
  if (p.outcome === "died") return true;
  return p.outcome === "exited" && typeof p.code === "number" && p.code !== 0;
}

interface EndedRow {
  readonly id: number;
  readonly at: string;
  readonly payload: Record<string, unknown>;
}

/** The run's steps' markers by step id (their `run_step_started` payloads). */
function markersOf(store: Store, runId: string, checkout: string): Map<string, Record<string, unknown>> {
  const rows = store
    .prepare<[string, string], string>(
      "SELECT payload_json FROM events WHERE kind = 'run_step_started' AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.checkout') = ? ORDER BY id",
    )
    .pluck()
    .all(runId, checkout);
  const out = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const p = JSON.parse(r) as Record<string, unknown>;
    if (typeof p.step === "string") out.set(p.step, p);
  }
  return out;
}

function linkOf(row: EndedRow, marker: Record<string, unknown> | undefined): StepLink | undefined {
  if (marker === undefined || typeof row.payload.step !== "string") return undefined;
  return {
    step: row.payload.step,
    session: typeof marker.session === "number" ? marker.session : 0,
    command: typeof marker.command === "string" ? marker.command : "",
    outcome: typeof row.payload.outcome === "string" ? row.payload.outcome : "ended",
    code: typeof row.payload.code === "number" ? row.payload.code : null,
    last_line: typeof row.payload.last_line === "string" ? row.payload.last_line : null,
    end_id: row.id,
    at: row.at,
  };
}

/**
 * The first progress event of linked run `run` with an id in (`fromId`, `toId`), as a short reason, or `undefined`.
 * Progress is what the kernel itself recorded about the run's lanes, PRs or owner; never a session's words. Reads only.
 */
export function progressBetween(store: Store, run: Pick<LaneRunRow, "id" | "parent_run_id" | "checkout">, fromId: number, toId: number): string | undefined {
  const rows = store
    .prepare<[number, number], { id: number; kind: string; payload_json: string }>(
      `SELECT id, kind, payload_json FROM events WHERE id > ? AND id < ? AND json_valid(payload_json)
         AND kind IN ('coordinator_wake', 'lane_answered', 'lane_note_sent', 'lane_stop', 'run_reply_sent', 'automate_run_retired', 'event_enqueued')
       ORDER BY id`,
    )
    .all(fromId, toId);
  for (const r of rows) {
    const p = JSON.parse(r.payload_json) as Record<string, unknown>;
    const ofRun = p.lane_run === run.id || p.parent_run_id === run.parent_run_id || p.run_id === run.parent_run_id;
    if (r.kind === COORDINATOR_WAKE_EVENT) {
      if (p.lane_run !== run.id) continue;
      // D63's lane or wave event (no `by`), or a wake on the owner's yes to a kernel card of the run.
      if (p.by === undefined && Array.isArray(p.keys) && p.keys.length > 0) return `lane_event: event ${r.id} (${(p.keys as unknown[]).join(", ")})`;
      if (p.by === "watchdog_card" || p.by === "run_stall_card" || p.by === STEP_LOOP_CARD_WAKE_BY) return `owner_yes: event ${r.id} (${String(p.by)})`;
      continue;
    }
    if (r.kind === "event_enqueued") {
      // The owner's Resume of the run (`gui/paused-runs.ts`): a run launch queued with no source ref; every kernel wake has one.
      if (typeof p.source_ref === "string" && p.source_ref.startsWith(`${COORDINATOR_WAKE_REF}:`)) continue;
      if (typeof p.queue_id !== "number") continue;
      const q = store.prepare<[number], string>("SELECT payload_json FROM event_queue WHERE id = ?").pluck().get(p.queue_id);
      if (q === undefined) continue;
      let launch: unknown;
      try {
        launch = (JSON.parse(q) as Record<string, unknown>)[AUTOMATE_RUN_KEY];
      } catch {
        continue;
      }
      if (typeof launch === "object" && launch !== null && (launch as { run_id?: unknown }).run_id === run.parent_run_id && p.source_ref == null) return `owner_resume: event ${r.id}`;
      continue;
    }
    if (r.kind === "automate_run_retired") {
      if (p.run_id === run.parent_run_id) return `run_retired: event ${r.id}`;
      continue;
    }
    if (ofRun) return `${r.kind}: event ${r.id}`;
  }
  return undefined;
}

/**
 * The chain of same failed steps of `run` that ends in step `step`'s end (event `endId`), or `undefined` when that end
 * is not a failure. Reads the ledger only.
 */
export function stepLoopOf(store: Store, run: Pick<LaneRunRow, "id" | "parent_run_id" | "checkout">, checkout: string, step: string): StepLoop | undefined {
  const markers = markersOf(store, run.parent_run_id, checkout);
  const ends = store
    .prepare<[string, string], { id: number; at: string; payload_json: string }>(
      "SELECT id, at, payload_json FROM events WHERE kind = 'run_step_ended' AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.checkout') = ? ORDER BY id",
    )
    .all(run.parent_run_id, checkout)
    .map((r) => ({ id: r.id, at: r.at, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));
  const at = ends.findIndex((e) => e.payload.step === step);
  if (at < 0) return undefined;
  const last = linkOf(ends[at] as EndedRow, markers.get(step));
  if (last === undefined || !isFailedEnd(ends[at]?.payload ?? {})) return undefined;
  const kind = stepKind(last.command);
  const links: StepLink[] = [last];
  for (let i = at - 1; i >= 0; i--) {
    const e = ends[i] as EndedRow;
    const link = linkOf(e, markers.get(String(e.payload.step)));
    if (link === undefined || !isFailedEnd(e.payload) || stepKind(link.command) !== kind) break;
    if (progressBetween(store, run, link.end_id, (links[links.length - 1] as StepLink).end_id) !== undefined) break;
    links.push(link);
  }
  return { kind, links, repeats: links.length - 1 };
}

/** The step-loop cards of linked run `laneRun`: id, status, the chain's first step, and when requested. */
function cardsOf(store: Store, laneRun: number): { readonly id: number; readonly status: string; readonly first: string | null; readonly requested_at: string }[] {
  return store
    .prepare<[string, number], { id: number; status: string; first: string | null; requested_at: string }>(
      `SELECT id, status, json_extract(payload_json, '$.first_step') AS first, requested_at FROM approvals
        WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`,
    )
    .all(STEP_LOOP_CARD_SOURCE, laneRun);
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}

/** The card's display: what failed, how often, what the kernel did, the choices, then the coordinator's words. Pure but for the message read. */
function displayOf(run: LaneRunRow, loop: StepLoop, message: ReturnType<typeof lastCoordinatorMessage>): string {
  const oldestFirst = [...loop.links].reverse();
  const head = [
    `Run: ${run.parent_run_id} in ${run.checkout}`,
    `The kernel ran \`${loop.kind}\` for the run's coordinator ${oldestFirst.length} times in a row, and it failed each time, with no new lane, PR or owner event in between. Each failure woke a new coordinator, so the kernel has stopped waking it.`,
    ...oldestFirst.map((l, i) => `${i + 1}. Session ${l.session}'s step ${l.outcome === "died" ? "died with no exit status" : `exited ${l.code ?? "?"}`} at ${l.at}: ${oneLine(l.last_line ?? "(no output)", 400)}`),
  ];
  const tail = [
    "Approve (Resume it): the kernel queues one resume of the run's coordinator. Do first whatever the lines above ask a person to do.",
    "Deny (Leave it): the run stays as it is, on the Tasks page, and nothing more is asked about this step. To retire the run, use Retire on its card there.",
  ];
  const label = message === undefined ? "The coordinator left no report Studio can read." : `Session ${message.from === "kernel_session" ? String(message.session) : "(Loomwright's resumer)"}'s report, in its own words (Studio hasn't checked it):`;
  const fixed = [...head, label, ...tail].join("\n").length + 2;
  const body = message === undefined ? [] : [oneLine(message.text, Math.max(200, MAX_DISPLAY - fixed))];
  return [...head, label, ...body, ...tail].join("\n").slice(0, MAX_DISPLAY);
}

/** What the kernel did with a looped step: the card raised, the pending one named, or none because this chain was asked already. */
export interface LoopCard {
  readonly approval_id: number | null;
  readonly card: "raised" | "pending" | "already_asked";
}

/**
 * Withhold the wake for a looped step and ask the owner once: a card unless one of the run's step-loop cards is pending
 * or this chain (by its first step) was already asked. Records `run_step_loop`. Call inside the settle's transaction.
 */
export function holdLoopedStep(store: Store, run: LaneRunRow, loop: StepLoop, now: Date): LoopCard {
  const at = now.toISOString();
  const last = loop.links[0] as StepLink;
  const first = loop.links[loop.links.length - 1] as StepLink;
  const cards = cardsOf(store, run.id);
  const pending = cards.find((c) => c.status === "pending");
  const asked = cards.find((c) => c.first === first.step);
  let result: LoopCard;
  if (pending !== undefined) result = { approval_id: pending.id, card: "pending" };
  else if (asked !== undefined) result = { approval_id: asked.id, card: "already_asked" };
  else {
    const message = lastCoordinatorMessage(store, run);
    const card = requestApproval(
      store,
      {
        agent: run.agent,
        sessionId: null,
        action: `Run ${run.parent_run_id}: ${loop.kind} failed ${loop.links.length} times in a row, so the kernel stopped waking its coordinator`.slice(0, 200),
        payload: {
          source: STEP_LOOP_CARD_SOURCE,
          lane_run: run.id,
          parent_run_id: run.parent_run_id,
          checkout: run.checkout,
          kind: loop.kind,
          first_step: first.step,
          last_step: last.step,
          repeats: loop.repeats,
          steps: [...loop.links].reverse().map((l) => ({ step: l.step, session: l.session, outcome: l.outcome, code: l.code, last_line: l.last_line, at: l.at })),
        },
        source: "tool",
        notify: false,
        display: displayOf(run, loop, message),
      },
      now,
    );
    recordNotification(
      store,
      {
        source: RUN_STEP_LOOP_SOURCE,
        title: `Run ${run.parent_run_id} needs you: ${loop.kind} keeps failing`.slice(0, 200),
        body: `The kernel ran ${loop.kind} ${loop.links.length} times in a row for the run's coordinator and it failed each time (last: ${oneLine(last.last_line ?? "no output", 600)}). It stopped waking the coordinator. The card in Approvals resumes it on your yes.`.slice(0, 2_000),
        sessionId: last.session,
      },
      now,
    );
    result = { approval_id: card.id, card: "raised" };
  }
  appendEvent(
    store,
    RUN_STEP_LOOP_EVENT,
    { sessionId: last.session, taskId: null },
    { step: last.step, run_id: run.parent_run_id, lane_run: run.id, kind: loop.kind, repeats: loop.repeats, ceiling: STEP_LOOP_REPEAT_CEILING, steps: [...loop.links].reverse().map((l) => l.step), approval_id: result.approval_id, card: result.card },
    at,
  );
  return result;
}

/**
 * Act on each step-loop card: a decided one not yet settled (a yes queues one resume of the coordinator unless the run
 * is closed or a launch of it is already queued; a no leaves the run), and a pending one whose chain was broken since
 * it was asked (a progress event of the run, or a later end of the same step that did not fail) is withdrawn. Once per
 * card (`run_step_loop_settled`). Answers the settlements.
 */
export function settleStepLoopCards(store: Store, now: Date): { readonly approval_id: number; readonly outcome: string }[] {
  const rows = store
    .prepare<[string, string], { id: number; status: string; action: string; decided_by: string | null; payload_json: string }>(
      `SELECT a.id, a.status, a.action, a.decided_by, a.payload_json FROM approvals a WHERE a.requesting_session IS NULL AND json_valid(a.payload_json)
         AND json_extract(a.payload_json, '$.source') = ?
         AND NOT EXISTS (SELECT 1 FROM events e WHERE e.kind = ? AND json_extract(e.payload_json, '$.approval_id') = a.id) ORDER BY a.id`,
    )
    .all(STEP_LOOP_CARD_SOURCE, RUN_STEP_LOOP_SETTLED_EVENT);
  const out: { approval_id: number; outcome: string }[] = [];
  const at = now.toISOString();
  for (const row of rows) {
    store.transaction(() => {
      const p = JSON.parse(row.payload_json) as { lane_run?: unknown; kind?: unknown; checkout?: unknown };
      const run = openLaneRuns(store).find((r) => r.id === p.lane_run);
      let outcome: string;
      let queueId: number | undefined;
      if (row.status === "pending") {
        const why = run === undefined ? "run_closed" : brokenSince(store, run, row.id, typeof p.kind === "string" ? p.kind : "");
        if (why === undefined) return;
        if (store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, row.id).changes !== 1) return;
        appendEvent(store, "approval_decided", { sessionId: null, taskId: null }, { id: row.id, decision: "deny", by: "kernel", action: row.action, withdrawn_question: `step_loop_broken: ${why}` }, at);
        outcome = "withdrawn";
      } else if (row.status !== "approved") outcome = "left";
      else if (run === undefined || queuedLaunchOf(store, run.parent_run_id, run.checkout) !== undefined) outcome = "not_woken";
      else {
        queueId = queueCoordinatorWake(store, run, [], now, { by: STEP_LOOP_CARD_WAKE_BY, approval_id: row.id });
        outcome = queueId === undefined ? "not_woken" : "woke";
      }
      appendEvent(store, RUN_STEP_LOOP_SETTLED_EVENT, { sessionId: null, taskId: null }, { approval_id: row.id, lane_run: p.lane_run, outcome, decided_by: row.decided_by, ...(queueId === undefined ? {} : { queue_id: queueId }) }, at);
      out.push({ approval_id: row.id, outcome });
    });
  }
  return out;
}

/** Why a pending card's chain no longer stands: a progress event of the run since the card, or the same step ending well. */
function brokenSince(store: Store, run: LaneRunRow, approvalId: number, kind: string): string | undefined {
  const asked = store.prepare<[number], number>("SELECT id FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1").pluck().get(approvalId);
  if (asked === undefined) return undefined;
  const top = (store.prepare<[], number>("SELECT COALESCE(MAX(id), 0) FROM events").pluck().get() ?? 0) + 1;
  const progress = progressBetween(store, run, asked, top);
  if (progress !== undefined) return progress;
  const markers = markersOf(store, run.parent_run_id, resolvedPath(run.checkout));
  const ends = store
    .prepare<[number, string], { id: number; payload_json: string }>("SELECT id, payload_json FROM events WHERE kind = 'run_step_ended' AND id > ? AND json_valid(payload_json) AND json_extract(payload_json, '$.run_id') = ? ORDER BY id")
    .all(asked, run.parent_run_id);
  for (const e of ends) {
    const p = JSON.parse(e.payload_json) as Record<string, unknown>;
    const command = markers.get(String(p.step))?.command;
    if (typeof command === "string" && stepKind(command) === kind && !isFailedEnd(p) && p.outcome !== "killed") return `step_ended_well: event ${e.id}`;
  }
  return undefined;
}
