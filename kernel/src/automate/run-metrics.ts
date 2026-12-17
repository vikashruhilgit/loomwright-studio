// D121: how fast one `/automate` run is going, measured from what Studio and Loomwright already recorded. Read only:
// nothing here writes a file, a row or an event, starts a process or changes a run.
//
// Six figures, each with its source and the time window it covers, and each refused ("not enough data", with the
// reason) when its records can't carry it:
//   - items per day: the run file's checked-off Queue rows over the run's wall-clock days so far (24 h at least);
//   - hours per item: the median, per done item, from its first recorded step (its lane file's first Progress line,
//     or a sequential run's `picked <item>` line) to its `closeout: checked` line;
//   - first-pass wave builds: the wave-build run steps Studio recorded (D95), grouped into waves (a wave ends at the
//     attempt that opened its PR); a wave passed first time when its first attempt opened it. A wave-build refused
//     because another one held the lock is a duplicate start (D114) and never counts as the first attempt;
//   - first-pass lane PRs: each closed-out lane's own review result (Loomwright's `REVIEW_HEAL_RESULT`, schema 2):
//     `decision: READY` with `fix_cycles: 0`, from the one owned drain its lane file records;
//   - owner minutes per item: the time each question the owner answered waited, from its ask to the answer, summed
//     over the run and divided by the done items. The project Manager's answers are not the owner's (D90);
//   - tokens per item: the tokens Studio counted for the run (D26: input + output + cache writes), the lanes' and the
//     kernel run sessions', over the done items;
//   - idle slot-hours: the run's `parallel` slots less the lanes `running`, integrated over the lane states Studio
//     recorded on each change (D101).
//
// Mechanism only (invariant 1): these are counts of records, with no target, no judgement and no default. Every value
// read is untrusted data; Loomwright's step lines are matched against fixed prefixes, never run or shown as
// instructions.

import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { answeredByOf } from "../approvals/provenance.js";
import { resolvedPath } from "../protected-paths.js";
import { isLockRefusal, stepKind } from "../sessions/step-loop.js";
import type { Store } from "../store/index.js";
import type { MetaRunRead } from "./run-history.js";
import { MAX_RUN_FILE_BYTES, RUN_FILE_TITLE, isRunId } from "./run-state.js";

/** The event kinds read here, as their writers name them (pinned by `kernel/test/run-metrics.test.ts`). */
export const METRIC_EVENTS = Object.freeze({
  stepStarted: "run_step_started", // ../sessions/run-steps.ts
  stepEnded: "run_step_ended", // ../sessions/run-steps.ts
  questionNotified: "lane_question_notified", // ../loomwright/lane-view.ts
  laneAnswered: "lane_answered", // ../loomwright/lane-view.ts
  laneStates: "lane_states_seen", // ../loomwright/coordinator-wake.ts (D101)
});

/** At most this many lane files are read for one run. */
const MAX_LANES = 300;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How the run's items reach the base: one wave PR, each lane's own PR (`wave_mode: off`, or `--parallel 1`), or one item at a time. */
export type RunShape = "wave" | "per_pr" | "sequential";

export type RunMetricKey = "items_per_day" | "hours_per_item" | "first_pass_waves" | "first_pass_lanes" | "owner_minutes_per_item" | "tokens_per_item" | "idle_slot_hours";

export interface MetricWindow {
  readonly from: string;
  readonly to: string;
}

/** One figure, or why there is none. `value` is the figure itself (a rate, a fraction, minutes, tokens, hours). */
export type RunMetric =
  | {
      readonly key: RunMetricKey;
      readonly state: "ok";
      readonly value: number;
      /** The figure in words, e.g. `2.3 items a day (19 done in 8.3 days)`. */
      readonly text: string;
      /** What was counted, in words, beside the figure. */
      readonly notes: readonly string[];
      readonly source: string;
      readonly window: MetricWindow;
    }
  | {
      readonly key: RunMetricKey;
      /** `not_applicable`: the run's shape has no such thing (a sequential run builds no wave). */
      readonly state: "not_enough_data" | "not_applicable";
      readonly reason: string;
      readonly source: string;
      readonly window: MetricWindow | null;
    };

export interface RunMetrics {
  readonly run_id: string;
  readonly shape: RunShape;
  readonly parallel: number | null;
  readonly computed_at: string;
  readonly metrics: readonly RunMetric[];
}

// ---- inputs -----------------------------------------------------------------------------------------------------

/** A wave-build run step: when it started and how it ended (`null` while it runs). */
export interface WaveStep {
  /** The step's command, as its start recorded it (D95). */
  readonly command: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  /** The end's `outcome` (`exited`, `killed`, …); `null` while running. */
  readonly outcome: string | null;
  readonly code: number | null;
  readonly last_line: string | null;
}

/** A question to the owner about the run: when it was asked, and when and by whom it was answered (`null`: still open). */
export interface OwnerCard {
  readonly asked_at: string;
  readonly answered_at: string | null;
  readonly by: "owner" | "manager" | "other" | null;
  /** The lane that asked, or `null` for the run's own card (its coordinator's question, a kernel card about the run). */
  readonly lane: string | null;
  /** Whether the owner saw it as a Studio card (an approvals row); a lane question answered in a terminal had none. */
  readonly carded: boolean;
}

/** How close two answers land for a run card to read as the relay of a lane question the same answer settled. */
export const RELAY_TOLERANCE_MS = 10 * 60_000;

/**
 * The questions whose wait is the owner's: answered by the owner, each wait counted once. A coordinator that relays a
 * lane's question asks it again on its own card, and the owner's one answer settles both (seen live: L12's AUT-OVERLAP,
 * asked 2026-12-12T19:07Z, relayed on card #154 at 02:13Z, both answered at 02:15Z). So a run card asked while an
 * owner-answered lane question was open, and answered within `RELAY_TOLERANCE_MS` of it, is that question's relay and
 * is not counted again. Lane questions are never merged with each other: two lanes waiting are two waits. Pure.
 */
export function ownerWaits(cards: readonly OwnerCard[]): { readonly asked_at: string; readonly answered_at: string; readonly carded: boolean }[] {
  const owner = cards.filter((c): c is OwnerCard & { answered_at: string } => c.by === "owner" && c.answered_at !== null);
  const lanes = owner.filter((c) => c.lane !== null);
  return owner
    .filter((c) => c.lane !== null || !lanes.some((l) => ms(l.asked_at) <= ms(c.asked_at) && ms(c.asked_at) <= ms(l.answered_at) && Math.abs(ms(l.answered_at) - ms(c.answered_at)) <= RELAY_TOLERANCE_MS))
    .map((c) => ({ asked_at: c.asked_at, answered_at: c.answered_at, carded: c.carded }));
}

/** The tokens Studio counted for the run. */
export interface RunTokens {
  readonly lanes: number;
  readonly sessions: number;
  readonly partial: boolean;
  readonly first_at: string | null;
  readonly last_at: string | null;
}

/** One recorded lane-state change: the run's status and how many lanes read `running`. */
export interface LaneSnapshot {
  readonly at: string;
  readonly run_status: string;
  readonly running: number;
}

export interface RunMetricsInput {
  readonly run_id: string;
  /** The parent run file's text. */
  readonly run_text: string;
  /** Each lane's run file (`<run>-L<n>.md`) by lane name. */
  readonly lane_texts: ReadonlyMap<string, string>;
  /** Each lane's review result file (`<run>-L<n>.review-heal-result.md`) by lane name. */
  readonly lane_results: ReadonlyMap<string, string>;
  readonly steps: readonly WaveStep[];
  readonly cards: readonly OwnerCard[];
  readonly tokens: RunTokens;
  readonly snapshots: readonly LaneSnapshot[];
  /** The earliest Studio record about the run, or `null` when Studio recorded nothing for it. */
  readonly studio_first_at: string | null;
}

// ---- the run file -----------------------------------------------------------------------------------------------

const PROGRESS_TIME = /^- (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z)(?=\s|$)/;
const QUEUE_LINE = /^- \[( |x|X)\] (\S+)(?:\s+#\s*(skipped|abandoned):.*)?$/;

function section(lines: readonly string[], name: string): string[] {
  const start = lines.findIndex((l) => l.trim() === `## ${name}`);
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    out.push(line);
  }
  return out;
}

function ms(at: string): number {
  const t = Date.parse(at);
  return Number.isFinite(t) ? t : Number.NaN;
}

/** Whether `line` names `path` as a whole path. */
function names(line: string, path: string): boolean {
  let from = 0;
  for (;;) {
    const at = line.indexOf(path, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : line.charAt(at - 1);
    const after = line.charAt(at + path.length);
    if (!/[A-Za-z0-9_./-]/.test(before) && !/[A-Za-z0-9_/-]/.test(after)) return true;
    from = at + 1;
  }
}

/** `## Progress` lines with their time (`null` when a line carries none), in file order. */
function progressOf(lines: readonly string[]): { readonly at: string | null; readonly line: string }[] {
  return section(lines, "Progress")
    .filter((l) => l.startsWith("- "))
    .map((line) => ({ at: PROGRESS_TIME.exec(line)?.[1] ?? null, line }));
}

export interface RunFileFacts {
  readonly shape: RunShape;
  readonly parallel: number | null;
  readonly status: string;
  readonly queued: number;
  /** Checked-off Queue rows without a `# skipped:` / `# abandoned:` reason. */
  readonly done: readonly string[];
  /** The run's earliest and latest Progress time. */
  readonly first_at: string | null;
  readonly last_at: string | null;
  /** Per done item: its first recorded step and its close-out, when both files say. */
  readonly items: ReadonlyMap<string, { readonly started_at: string | null; readonly done_at: string | null }>;
  /** Per lane: how many owned drains its run file records, and its first and last Progress time. */
  readonly lanes: ReadonlyMap<string, { readonly drains: number; readonly first_at: string | null; readonly last_at: string | null; readonly item: string | null }>;
}

function span(entries: readonly { readonly at: string | null }[]): { first: string | null; last: string | null } {
  let first: string | null = null;
  let last: string | null = null;
  for (const { at } of entries) {
    if (at === null || Number.isNaN(ms(at))) continue;
    if (first === null || ms(at) < ms(first)) first = at;
    if (last === null || ms(at) > ms(last)) last = at;
  }
  return { first, last };
}

/** The first `closeout: checked` line naming `item`, else `undefined`. */
function closedAt(progress: readonly { readonly at: string | null; readonly line: string }[], item: string): string | undefined {
  return progress.find((p) => p.at !== null && p.line.includes("closeout: checked") && names(p.line, item))?.at ?? undefined;
}

/** What the run file and its lane files say. Pure. */
export function runFileFacts(runText: string, laneTexts: ReadonlyMap<string, string>): RunFileFacts {
  const lines = runText.split(/\r?\n/);
  const config = section(lines, "Run Config").filter((l) => l.startsWith("- "));
  const p = config.map((l) => /\bparallel:\s*([1-9]\d{0,3})\b/.exec(l)?.[1]).find((v) => v !== undefined);
  const parallel = p === undefined ? null : Number(p);
  const waveOff = config.some((l) => /\bwave_mode:\s*off\b/.test(l));
  const shape: RunShape = parallel === null ? "sequential" : parallel === 1 || waveOff ? "per_pr" : "wave";
  const status = /^## Status:\s*(\S+)/m.exec(runText)?.[1] ?? "unknown";
  const queue = section(lines, "Queue")
    .map((l) => QUEUE_LINE.exec(l.trim()))
    .filter((m): m is RegExpExecArray => m !== null);
  const done = queue.filter((m) => m[1] !== " " && m[3] === undefined).map((m) => m[2] as string);
  const progress = progressOf(lines);
  const { first, last } = span(progress);

  const lanes = new Map<string, { drains: number; first_at: string | null; last_at: string | null; item: string | null }>();
  const laneProgress = new Map<string, ReturnType<typeof progressOf>>();
  for (const [lane, text] of laneTexts) {
    const ll = text.split(/\r?\n/);
    const lp = progressOf(ll);
    laneProgress.set(lane, lp);
    const s = span(lp);
    const item = section(ll, "Queue")
      .map((l) => QUEUE_LINE.exec(l.trim())?.[2])
      .find((v) => v !== undefined);
    lanes.set(lane, { drains: lp.filter((e) => e.at !== null && /^- \S+ owned drain started\b/.test(e.line)).length, first_at: s.first, last_at: s.last, item: item ?? null });
  }

  const items = new Map<string, { started_at: string | null; done_at: string | null }>();
  for (const item of done) {
    let started: string | null = null;
    let closed: string | null = null;
    for (const [lane, l] of lanes) {
      if (l.item !== item) continue;
      if (l.first_at !== null && (started === null || ms(l.first_at) < ms(started))) started = l.first_at;
      const c = closedAt(laneProgress.get(lane) ?? [], item);
      if (c !== undefined && (closed === null || ms(c) > ms(closed))) closed = c;
    }
    if (parallel === null) started = progress.find((e) => e.at !== null && /^- \S+ picked\b/.test(e.line) && names(e.line, item))?.at ?? null;
    if (closed === null) closed = closedAt(progress, item) ?? null;
    items.set(item, { started_at: started, done_at: closed });
  }
  return { shape, parallel, status, queued: queue.length, done, first_at: first, last_at: last, items, lanes };
}

/** A review result's `decision` and `fix_cycles` (Loomwright's `REVIEW_HEAL_RESULT` YAML block), else `undefined`. Pure. */
export function reviewResultOf(text: string): { readonly decision: string; readonly fix_cycles: number | null } | undefined {
  const block = /REVIEW_HEAL_RESULT:\s*\n([\s\S]*?)(?:\n```|$)/.exec(text)?.[1];
  if (block === undefined) return undefined;
  const decision = /^\s{2}decision:\s*"?([A-Z_]+)"?\s*$/m.exec(block)?.[1];
  if (decision === undefined) return undefined;
  const cycles = /^\s{2}fix_cycles:\s*(\d{1,4})\s*$/m.exec(block)?.[1];
  return { decision, fix_cycles: cycles === undefined ? null : Number(cycles) };
}

// ---- wording ----------------------------------------------------------------------------------------------------

const one = (n: number): string => (Math.round(n * 10) / 10).toFixed(1);
const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;

/** `147.4M`, `52.0k`, `830`. */
export function tokenText(n: number): string {
  if (n >= 1_000_000) return `${one(n / 1_000_000)}M`;
  if (n >= 1_000) return `${one(n / 1_000)}k`;
  return String(Math.round(n));
}

// ---- the figures ------------------------------------------------------------------------------------------------

const SOURCES = Object.freeze({
  items_per_day: "the run file's Queue check-offs and Progress times",
  hours_per_item: "the run file and each lane's run file: an item's first step and its close-out line",
  first_pass_waves: "the wave-build run steps Studio recorded (events run_step_started / run_step_ended)",
  first_pass_lanes: "each closed-out lane's review result (REVIEW_HEAL_RESULT) and its run file's drain lines",
  owner_minutes_per_item: "Studio's approvals and lane question events: ask to answer, for answers the owner gave",
  tokens_per_item: "Studio's token counts: lane usage and the run's kernel sessions (input, output and cache writes)",
  idle_slot_hours: "the run's parallel setting and the lane states Studio recorded on each change (event lane_states_seen)",
} satisfies Record<RunMetricKey, string>);

const none = (key: RunMetricKey, reason: string, window: MetricWindow | null = null, state: "not_enough_data" | "not_applicable" = "not_enough_data"): RunMetric => ({
  key,
  state,
  reason,
  source: SOURCES[key],
  window,
});

const ok = (key: RunMetric["key"], value: number, text: string, window: MetricWindow, notes: readonly string[] = []): RunMetric => ({ key, state: "ok", value, text, notes, source: SOURCES[key], window });

const unfinished = (status: string): boolean => status !== "done";

function itemsPerDay(f: RunFileFacts, now: string): RunMetric {
  if (f.first_at === null) return none("items_per_day", "the run file records no times");
  const to = unfinished(f.status) ? now : (f.last_at ?? now);
  const window = { from: f.first_at, to };
  const days = (ms(to) - ms(f.first_at)) / DAY;
  if (!(days >= 1)) return none("items_per_day", `the run has gone for ${one(Math.max(0, days * 24))} h; a daily rate needs a full day`, window);
  const rate = f.done.length / days;
  return ok("items_per_day", rate, `${one(rate)} items a day (${f.done.length} of ${f.queued} done in ${one(days)} days)`, window, unfinished(f.status) ? ["Counted to now: a paused run's days count too."] : []);
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function hoursPerItem(f: RunFileFacts): RunMetric {
  const measured: { start: string; end: string; hours: number }[] = [];
  for (const { started_at, done_at } of f.items.values()) {
    if (started_at === null || done_at === null) continue;
    const hours = (ms(done_at) - ms(started_at)) / HOUR;
    if (hours >= 0) measured.push({ start: started_at, end: done_at, hours });
  }
  if (f.done.length === 0) return none("hours_per_item", "no item is done yet");
  if (measured.length === 0) return none("hours_per_item", "no done item has both a recorded start and a close-out line in the run files");
  const from = measured.reduce((a, m) => (ms(m.start) < ms(a) ? m.start : a), (measured[0] as { start: string }).start);
  const to = measured.reduce((a, m) => (ms(m.end) > ms(a) ? m.end : a), (measured[0] as { end: string }).end);
  const hours = measured.map((m) => m.hours);
  const notes = [`Fastest ${one(Math.min(...hours))} h, slowest ${one(Math.max(...hours))} h.`];
  if (measured.length < f.done.length) notes.push(`${f.done.length - measured.length} done ${f.done.length - measured.length === 1 ? "item has" : "items have"} no start or close-out time and ${f.done.length - measured.length === 1 ? "is" : "are"} left out.`);
  return ok("hours_per_item", median(hours), `${one(median(hours))} h per item, start to done (median of ${plural(measured.length, "item")})`, { from, to }, notes);
}

/**
 * How a wave-build step of run `runId` ended, from its last line's fixed prefix. A duplicate start is only what D114's
 * `isLockRefusal` reads as one (Loomwright's exact lock-refusal line, exit 1); a near miss counts as a refusal or a
 * failure, never as dropped.
 */
export type WaveOutcome = "opened" | "ci_failed" | "conflict" | "duplicate" | "refused" | "failed" | "running";

export function waveOutcomeOf(step: WaveStep, runId: string): WaveOutcome {
  if (step.ended_at === null) return "running";
  const line = step.last_line ?? "";
  if (step.code === 0 && line.startsWith("wave-build: opened")) return "opened";
  if (isLockRefusal(stepKind(step.command), runId, step)) return "duplicate";
  if (line.startsWith("wave-build: STOPPED — local CI failed")) return "ci_failed";
  if (line.startsWith("wave-build: STOPPED — conflict")) return "conflict";
  if (line.startsWith("wave-build: refused")) return "refused";
  return "failed";
}

function firstPassWaves(f: RunFileFacts, runId: string, steps: readonly WaveStep[], now: string): RunMetric {
  if (f.shape !== "wave") return none("first_pass_waves", f.shape === "sequential" ? "a sequential run builds no wave" : "a per-PR run builds no wave: each lane PR merges on its own", null, "not_applicable");
  const sorted = [...steps].sort((a, b) => ms(a.started_at) - ms(b.started_at));
  if (sorted.length === 0) return none("first_pass_waves", "Studio has recorded no wave-build step for this run (it records them since D95, 2026-12-15)");
  const last = sorted.reduce((a, s) => Math.max(a, ms(s.ended_at ?? now)), 0);
  const window = { from: (sorted[0] as WaveStep).started_at, to: new Date(last).toISOString() };
  const counts = new Map<WaveOutcome, number>();
  let waves = 0;
  let firstTry = 0;
  let attempts: WaveOutcome[] = [];
  for (const s of sorted) {
    const o = waveOutcomeOf(s, runId);
    counts.set(o, (counts.get(o) ?? 0) + 1);
    if (o === "duplicate" || o === "running") continue;
    attempts.push(o);
    if (o === "opened") {
      waves += 1;
      if (attempts.length === 1) firstTry += 1;
      attempts = [];
    }
  }
  const c = (o: WaveOutcome): number => counts.get(o) ?? 0;
  const failed = c("ci_failed") + c("conflict") + c("failed");
  const parts = [`${c("opened")} opened a PR`, `${failed} failed (${c("ci_failed")} local CI, ${c("conflict")} merge conflict${c("failed") > 0 ? `, ${c("failed")} other` : ""})`, `${c("refused")} refused before building`];
  if (c("duplicate") > 0) parts.push(`${plural(c("duplicate"), "duplicate start")} behind another build's lock (not counted)`);
  if (c("running") > 0) parts.push(`${c("running")} still running`);
  const notes = [`${plural(sorted.length, "wave-build start")}: ${parts.join(", ")}.`];
  if (attempts.length > 0) notes.push(`The current wave has ${plural(attempts.length, "attempt")} and no PR yet; it is not in the figure.`);
  if (waves === 0) return none("first_pass_waves", `no wave build opened a PR in this window (${notes[0] ?? ""})`, window);
  return ok("first_pass_waves", firstTry / waves, `${firstTry} of ${plural(waves, "wave")} built on the first try`, window, notes);
}

function firstPassLanes(f: RunFileFacts, results: ReadonlyMap<string, string>): RunMetric {
  if (f.shape === "sequential") return none("first_pass_lanes", "a sequential run keeps only its latest item's review result, so first passes can't be counted per item", null, "not_applicable");
  let measured = 0;
  let first = 0;
  const entries: { at: string | null }[] = [];
  for (const [lane, text] of results) {
    const r = reviewResultOf(text);
    if (r === undefined) continue;
    const l = f.lanes.get(lane);
    measured += 1;
    if (l !== undefined) entries.push({ at: l.first_at }, { at: l.last_at });
    if (r.decision === "READY" && r.fix_cycles === 0 && l !== undefined && l.drains === 1) first += 1;
  }
  if (measured === 0) return none("first_pass_lanes", "no lane review result is in the checkout yet (a lane's files come back when it closes out)");
  const s = span(entries);
  const window = s.first === null || s.last === null ? null : { from: s.first, to: s.last };
  if (window === null) return none("first_pass_lanes", "the lanes with a review result have no run file times");
  return ok("first_pass_lanes", first / measured, `${first} of ${plural(measured, "lane PR")} ready after one review pass with no fixes`, window, [
    "A lane counts when its only drain ended READY with no fix cycle.",
  ]);
}

function ownerMinutesPerItem(f: RunFileFacts, cards: readonly OwnerCard[], studioFirst: string | null, now: string): RunMetric {
  if (studioFirst === null) return none("owner_minutes_per_item", "Studio recorded nothing for this run");
  const to = unfinished(f.status) ? now : (f.last_at ?? now);
  const window = { from: studioFirst, to };
  if (f.done.length === 0) return none("owner_minutes_per_item", "no item is done yet", window);
  const owner = ownerWaits(cards);
  const minutes = owner.reduce((n, c) => n + Math.max(0, ms(c.answered_at) - ms(c.asked_at)) / 60_000, 0);
  const open = cards.filter((c) => c.answered_at === null);
  const openMin = open.reduce((n, c) => n + Math.max(0, ms(now) - ms(c.asked_at)) / 60_000, 0);
  const manager = cards.filter((c) => c.by === "manager").length;
  const carded = owner.filter((c) => c.carded);
  const cardHours = carded.reduce((n, c) => n + Math.max(0, ms(c.answered_at) - ms(c.asked_at)) / HOUR, 0);
  const notes = [`${plural(owner.length, "question")} the owner answered waited ${one(minutes / 60)} h in all.`];
  if (carded.length < owner.length) notes.push(`${carded.length} of them were Studio cards (${one(cardHours)} h); ${owner.length - carded.length} the owner answered without a card (in a terminal).`);
  if (manager > 0) notes.push(`${plural(manager, "question")} the Manager answered ${manager === 1 ? "is" : "are"} not counted.`);
  if (open.length > 0) notes.push(`${plural(open.length, "question")} still ${open.length === 1 ? "waits" : "wait"} (${one(openMin / 60)} h so far, not counted).`);
  const per = minutes / f.done.length;
  return ok("owner_minutes_per_item", per, `${Math.round(per)} owner minutes per done item (${f.done.length} done)`, window, notes);
}

function tokensPerItem(f: RunFileFacts, t: RunTokens): RunMetric {
  const total = t.lanes + t.sessions;
  const window = t.first_at === null || t.last_at === null ? null : { from: t.first_at, to: t.last_at };
  if (total === 0 || window === null) return none("tokens_per_item", "Studio counted no tokens for this run");
  if (f.done.length === 0) return none("tokens_per_item", "no item is done yet", window);
  const per = total / f.done.length;
  const notes = [`${tokenText(total)} counted: ${tokenText(t.lanes)} in lanes, ${tokenText(t.sessions)} in the run's kernel sessions. Items still in flight spent some of it.`];
  if (t.partial) notes.push("Some lane counts are partial (a lane's session ended before its usage was read).");
  return ok("tokens_per_item", per, `${tokenText(per)} tokens per done item`, window, notes);
}

function idleSlotHours(f: RunFileFacts, snaps: readonly LaneSnapshot[], now: string): RunMetric {
  if (f.parallel === null) return none("idle_slot_hours", "a sequential run has no lane slots", null, "not_applicable");
  const sorted = [...snaps].sort((a, b) => ms(a.at) - ms(b.at));
  if (sorted.length === 0) return none("idle_slot_hours", "Studio has not recorded this run's lane states (it records them on each change since D101, 2026-12-16)");
  const end = unfinished(f.status) ? ms(now) : Math.min(ms(now), ms(f.last_at ?? now));
  const n = f.parallel;
  let idle = 0;
  let total = 0;
  let to = ms((sorted[0] as LaneSnapshot).at);
  for (let i = 0; i < sorted.length; i += 1) {
    const s = sorted[i] as LaneSnapshot;
    if (s.run_status === "done") break;
    const from = ms(s.at);
    const next = Math.min(end, i + 1 < sorted.length ? ms((sorted[i + 1] as LaneSnapshot).at) : end);
    if (!(next > from)) continue;
    const hours = (next - from) / HOUR;
    idle += Math.max(0, n - Math.min(n, s.running)) * hours;
    total += n * hours;
    to = next;
  }
  const window = { from: (sorted[0] as LaneSnapshot).at, to: new Date(to).toISOString() };
  if (total === 0) return none("idle_slot_hours", "the recorded lane states cover no time yet", window);
  return ok("idle_slot_hours", idle, `${one(idle)} of ${one(total)} slot-hours idle (${Math.round((idle / total) * 100)}%)`, window, [
    `${plural(n, "lane")} allowed; a slot is idle when fewer lanes read running (waiting for merge, held, asking or not started).`,
    "Between two recorded changes the states are taken as unchanged, including while Studio was not running.",
  ]);
}

/** Every figure for one run. Pure. */
export function computeRunMetrics(input: RunMetricsInput, now: Date): RunMetrics {
  const at = now.toISOString();
  const f = runFileFacts(input.run_text, input.lane_texts);
  return {
    run_id: input.run_id,
    shape: f.shape,
    parallel: f.parallel,
    computed_at: at,
    metrics: [
      itemsPerDay(f, at),
      hoursPerItem(f),
      firstPassWaves(f, input.run_id, input.steps, at),
      firstPassLanes(f, input.lane_results),
      ownerMinutesPerItem(f, input.cards, input.studio_first_at, at),
      tokensPerItem(f, input.tokens),
      idleSlotHours(f, input.snapshots, at),
    ],
  };
}

// ---- reading the records ----------------------------------------------------------------------------------------

export type RunMetricsRead =
  | { readonly ok: true; readonly metrics: RunMetrics }
  | { readonly ok: false; readonly error: "invalid_input" | "not_found" | "run_file_unreadable"; readonly message: string };

const LANE_FILE = (runId: string): RegExp => new RegExp(`^${runId.replace(/[.]/g, "\\.")}-(L[1-9]\\d{0,2})(\\.review-heal-result)?\\.md$`);

/** The run's own files (the run file, each lane's run file and review result), from the checkout, else its meta branch. */
export function readRunFiles(checkout: string, runId: string, meta?: MetaRunRead): { run: string; lanes: Map<string, string>; results: Map<string, string> } | { error: "not_found" | "run_file_unreadable"; message: string } {
  const dir = join(checkout, ".supervisor", "automate");
  const pattern = LANE_FILE(runId);
  const read = (path: string): string | undefined => {
    try {
      const st = lstatSync(path);
      return st.isFile() && st.size <= MAX_RUN_FILE_BYTES ? readFileSync(path, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };
  const run = read(join(dir, `${runId}.md`));
  if (run !== undefined) {
    const lanes = new Map<string, string>();
    const results = new Map<string, string>();
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return { error: "run_file_unreadable", message: "this run's folder can't be listed" };
    }
    for (const name of names) {
      const m = pattern.exec(name);
      if (m === null || lanes.size + results.size >= 2 * MAX_LANES) continue;
      const text = read(join(dir, name));
      if (text !== undefined) (m[2] === undefined ? lanes : results).set(m[1] as string, text);
    }
    return run.startsWith(RUN_FILE_TITLE) ? { run, lanes, results } : { error: "not_found", message: `no run ${runId} in this workspace` };
  }
  if (meta === undefined || !meta.ok) return { error: "not_found", message: `no run ${runId} in this workspace` };
  const prefix = ".supervisor/automate/";
  const own = meta.meta.automate.filter((e) => e.path.startsWith(prefix) && e.size <= MAX_RUN_FILE_BYTES && (e.path === `${prefix}${runId}.md` || pattern.test(e.path.slice(prefix.length))));
  const main = own.find((e) => e.path === `${prefix}${runId}.md`);
  if (main === undefined) return { error: "not_found", message: `no run ${runId} in this workspace` };
  let texts: ReadonlyMap<string, string>;
  try {
    texts = meta.meta.read(
      own.slice(0, 2 * MAX_LANES + 1).map((e) => e.id),
      MAX_RUN_FILE_BYTES,
    );
  } catch {
    return { error: "run_file_unreadable", message: `this run's files on ${meta.meta.branch} can't be read` };
  }
  const runText = texts.get(main.id);
  if (runText === undefined || !runText.startsWith(RUN_FILE_TITLE)) return { error: "not_found", message: `no run ${runId} in this workspace` };
  const lanes = new Map<string, string>();
  const results = new Map<string, string>();
  for (const e of own) {
    const m = pattern.exec(e.path.slice(prefix.length));
    const text = texts.get(e.id);
    if (m !== null && text !== undefined) (m[2] === undefined ? lanes : results).set(m[1] as string, text);
  }
  return { run: runText, lanes, results };
}

function parse(json: string | null): Record<string, unknown> {
  if (json === null) return {};
  try {
    const v = JSON.parse(json) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Who answered, from a `lane_answered` event or an approval's `decided_by`: the owner, the Manager, or someone else. */
function answerer(answeredBy: unknown, by: unknown, manager: (agent: string) => boolean): OwnerCard["by"] {
  const a = answeredByOf(answeredBy);
  if (a !== undefined) return a.role === "owner" ? "owner" : a.role === "manager" ? "manager" : "other";
  if (by === "owner") return "owner";
  if (typeof by === "string" && by !== "kernel" && manager(by)) return "manager";
  return by === null || by === undefined ? null : "other";
}

/** Everything Studio recorded about run `runId` of `checkout` in `store`. */
export function runRecords(store: Store, checkout: string, runId: string): Omit<RunMetricsInput, "run_id" | "run_text" | "lane_texts" | "lane_results"> {
  const where = resolvedPath(checkout);
  const laneRuns = new Set(
    store
      .prepare<[string, string], number>("SELECT id FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
      .pluck()
      .all(where, runId),
  );
  const coordinators = store
    .prepare<[string, string], number>("SELECT coordinator_session FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .pluck()
    .all(where, runId);
  // The kernel run sessions of this run: a resume, merge or continuation names its run id (a backlog launch names
  // none, so the session that created the run is found only when a lane run links it as its coordinator).
  const sessions = new Set<number>(coordinators);
  for (const row of store
    .prepare<[string], { session_id: number; checkout: string | null }>(
      `SELECT json_extract(w.result_json, '$.session_id') AS session_id, json_extract(q.payload_json, '$.automate_run.checkout') AS checkout
         FROM work_steps w JOIN event_queue q ON w.key = 'event:' || q.id || ':automate-run'
        WHERE w.status = 'done' AND json_valid(w.result_json) AND json_valid(q.payload_json)
          AND json_type(w.result_json, '$.session_id') = 'integer' AND json_extract(q.payload_json, '$.automate_run.run_id') = ?`,
    )
    .all(runId)) {
    if (row.checkout !== null && resolvedPath(row.checkout) === where) sessions.add(row.session_id);
  }
  const managers = new Map<string, boolean>();
  const isManager = (agent: string): boolean => {
    if (!managers.has(agent)) managers.set(agent, store.prepare<[string], number>("SELECT 1 FROM loomwright_project_crew WHERE manager = ? LIMIT 1").pluck().get(agent) !== undefined);
    return managers.get(agent) === true;
  };

  const events = store
    .prepare<[string, string, string, string, string, string, string], { at: string; kind: string; payload_json: string | null }>(
      // A step's start and end both carry its run id (`../sessions/run-steps.ts`); a lane event carries its parent's.
      `SELECT at, kind, payload_json FROM events
        WHERE kind IN (?, ?, ?, ?, ?) AND json_valid(payload_json)
          AND (json_extract(payload_json, '$.run_id') = ? OR json_extract(payload_json, '$.parent_run_id') = ?)
        ORDER BY id`,
    )
    .all(METRIC_EVENTS.stepStarted, METRIC_EVENTS.stepEnded, METRIC_EVENTS.questionNotified, METRIC_EVENTS.laneAnswered, METRIC_EVENTS.laneStates, runId, runId);

  let studioFirst: string | null = null;
  const seen = (at: string): void => {
    if (studioFirst === null || ms(at) < ms(studioFirst)) studioFirst = at;
  };
  const started = new Map<string, { at: string; command: string }>();
  const ended = new Map<string, { at: string; outcome: string | null; code: number | null; last_line: string | null }>();
  const asked = new Map<string, string>();
  const answers: { at: string; lane: string; tool: string | null; approval: number | null; by: OwnerCard["by"]; asked_at: string | null }[] = [];
  const snapshots: LaneSnapshot[] = [];
  for (const e of events) {
    const p = parse(e.payload_json);
    const lr = typeof p.lane_run === "number" ? p.lane_run : null;
    if (e.kind === METRIC_EVENTS.stepStarted || e.kind === METRIC_EVENTS.stepEnded) {
      const step = str(p.step);
      const co = str(p.checkout);
      if (step === null || (co !== null && resolvedPath(co) !== where)) continue;
      seen(e.at);
      if (e.kind === METRIC_EVENTS.stepStarted) {
        const command = str(p.command) ?? "";
        if (/\bautomate-wave\.sh wave-build\b/.test(command)) started.set(step, { at: e.at, command });
      } else ended.set(step, { at: e.at, outcome: str(p.outcome), code: typeof p.code === "number" ? p.code : null, last_line: str(p.last_line) });
      continue;
    }
    if (lr === null || !laneRuns.has(lr)) continue;
    seen(e.at);
    const lane = str(p.lane);
    if (e.kind === METRIC_EVENTS.questionNotified && lane !== null) {
      const key = `${lane}\0${str(p.tool_use_id) ?? ""}`;
      if (!asked.has(key)) asked.set(key, e.at);
    } else if (e.kind === METRIC_EVENTS.laneAnswered && lane !== null) {
      answers.push({ at: e.at, lane, tool: str(p.tool_use_id), approval: typeof p.approval_id === "number" ? p.approval_id : null, by: answerer(p.answered_by, p.by, isManager), asked_at: str(p.asked_at) });
    } else if (e.kind === METRIC_EVENTS.laneStates) {
      const lanes = typeof p.lanes === "object" && p.lanes !== null && !Array.isArray(p.lanes) ? Object.values(p.lanes as Record<string, unknown>) : [];
      snapshots.push({ at: e.at, run_status: str(p.run_status) ?? "unknown", running: lanes.filter((s) => s === "running").length });
    }
  }
  const steps: WaveStep[] = [...started].map(([step, s]) => {
    const end = ended.get(step);
    return { command: s.command, started_at: s.at, ended_at: end?.at ?? null, outcome: end?.outcome ?? null, code: end?.code ?? null, last_line: end?.last_line ?? null };
  });

  // The questions: each lane question once (its first ask to its first answer), then the run's own cards, which a lane
  // answer may already have counted (the same approval, or the same lane and tool call).
  const cards: OwnerCard[] = [];
  const counted = new Set<string>();
  const cardOf = new Map<string, number>();
  const approvalsCounted = new Set<number>();
  for (const a of answers) {
    const key = `${a.lane}\0${a.tool ?? ""}`;
    if (counted.has(key)) continue;
    const at = a.asked_at ?? asked.get(key);
    if (at === undefined) continue;
    counted.add(key);
    if (a.approval !== null) approvalsCounted.add(a.approval);
    cardOf.set(key, cards.length);
    cards.push({ asked_at: at, answered_at: a.at, by: a.by, lane: a.lane, carded: a.approval !== null });
  }
  const placeholders = (n: number): string => Array.from({ length: n }, () => "?").join(", ");
  const ids = [...laneRuns];
  const sess = [...sessions];
  const approvals = store
    .prepare<unknown[], { id: number; requested_at: string; decided_at: string | null; decided_by: string | null; status: string; payload_json: string | null }>(
      `SELECT id, requested_at, decided_at, decided_by, status, payload_json FROM approvals
        WHERE json_valid(payload_json) AND (json_extract(payload_json, '$.run_id') = ? OR json_extract(payload_json, '$.parent_run_id') = ?
          ${ids.length === 0 ? "" : `OR json_extract(payload_json, '$.lane_run') IN (${placeholders(ids.length)})`}
          ${sess.length === 0 ? "" : `OR requesting_session IN (${placeholders(sess.length)})`})
        ORDER BY id`,
    )
    .all(runId, runId, ...ids, ...sess);
  for (const a of approvals) {
    const p = parse(a.payload_json);
    const co = str(p.checkout);
    if (co !== null && resolvedPath(co) !== where) continue;
    seen(a.requested_at);
    const lane = str(p.lane);
    const key = lane === null ? null : `${lane}\0${str(p.tool_use_id) ?? ""}`;
    if (approvalsCounted.has(a.id)) continue;
    if (key !== null && counted.has(key)) {
      // The lane question this card showed: counted once, from the lane's ask, and it was a card.
      const i = cardOf.get(key);
      if (i !== undefined) cards[i] = { ...(cards[i] as OwnerCard), carded: true };
      continue;
    }
    if (a.status === "pending") {
      cards.push({ asked_at: a.requested_at, answered_at: null, by: null, lane, carded: true });
      continue;
    }
    // A card the kernel withdrew (replaced, or answered some other way) waited on no one Studio can name.
    const by = answerer(undefined, a.decided_by, isManager);
    if (by === null || a.decided_at === null) continue;
    cards.push({ asked_at: a.requested_at, answered_at: a.decided_at, by, lane, carded: true });
  }

  const lanes = ids.length === 0
    ? { total: 0, partial: 0, first: null, last: null }
    : (store
        .prepare<unknown[], { total: number | null; partial: number | null; first: string | null; last: string | null }>(
          `SELECT SUM(counted_tokens) AS total, MAX(partial) AS partial, MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM lane_usage WHERE lane_run IN (${placeholders(ids.length)})`,
        )
        .get(...ids) ?? { total: 0, partial: 0, first: null, last: null });
  const own = sess.length === 0
    ? { total: 0, first: null, last: null }
    : (store
        .prepare<unknown[], { total: number | null; first: string | null; last: string | null }>(
          `SELECT SUM(counted_tokens) AS total, MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM budget
            WHERE session_id IN (${placeholders(sess.length)}) AND id NOT IN (SELECT budget_id FROM lane_usage WHERE budget_id IS NOT NULL)`,
        )
        .get(...sess) ?? { total: 0, first: null, last: null });
  const tspan = span([{ at: lanes.first }, { at: lanes.last }, { at: own.first }, { at: own.last }]);
  return {
    steps,
    cards,
    tokens: { lanes: lanes.total ?? 0, sessions: own.total ?? 0, partial: (lanes.partial ?? 0) === 1, first_at: tspan.first, last_at: tspan.last },
    snapshots,
    studio_first_at: studioFirst,
  };
}

/** One run's figures: its files (the checkout's, else the meta branch's) and what `store` recorded about it. */
export function readRunMetrics(store: Store, checkout: string, runId: string, now: Date, meta?: MetaRunRead): RunMetricsRead {
  if (!isRunId(runId)) return { ok: false, error: "invalid_input", message: "that is not a run id" };
  const files = readRunFiles(checkout, runId, meta);
  if ("error" in files) return { ok: false, error: files.error, message: files.message };
  return {
    ok: true,
    metrics: computeRunMetrics({ run_id: runId, run_text: files.run, lane_texts: files.lanes, lane_results: files.results, ...runRecords(store, checkout, runId) }, now),
  };
}
