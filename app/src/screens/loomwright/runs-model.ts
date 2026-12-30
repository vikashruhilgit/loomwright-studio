// D188: the project page's one Runs tab, its facts and words (pure). What is a card (this checkout's unfinished runs),
// what a card asks of the owner, which plans have something to start, and how each reads. Every value from a run file,
// a plan doc or the kernel is untrusted text, passed through `safe`. Loomwright owns the states; nothing here decides one.
import type { Approval, HeldElsewhere, LanePutOff, LaneRunView, LoomwrightAutomateRun, LoomwrightBacklogPlan, LoomwrightLaneRunRow, LoomwrightMetaFreshness, LoomwrightMetaState, LoomwrightRunDetailResponse, PausedRunView } from "../../api/contract";
import type { BadgeTone } from "../../components/Badge/Badge";
import { answeredByWords, ownerQuestionsOf } from "../approvals/QuestionCard";
import { safe } from "../settings/model";
import { laneSettled, laneStuck, laneWords, laneWorking, standingLanes } from "./lane-states";
import { foldTries, putOffWords } from "./lane-tries";
import type { LaneWithTries } from "./lane-tries";
import { agoText, planCountWords, runTitle, stateWords, timeText } from "./model";
import type { PlanItemSettledBy, PlanView } from "./model";
import { setupStopped } from "./setup-stop";
import type { SetupStopped } from "./setup-stop";
import { laneTally, laneTallyText, planRunState } from "./planRun";
import type { PlanRunReads, PlanRunState } from "./planRun";

/** Runs per page. */
export const AUTOMATE_RUNS_PAGE = 50;

/** lc-8: how long typing must pause before the kernel is asked to search again (ms). */
export const SEARCH_DEBOUNCE_MS = 250;

export type Run = Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = { running: "accent", paused: "attention", done: "ok" };
const STATUS_WORDS: Readonly<Record<string, string>> = { running: "Running", paused: "Paused", done: "Done" };

/** Where a run's Queue came from. */
const SOURCE_WORDS: Readonly<Record<string, string>> = { backlog: "From backlog", folder: "From folder", prompt: "From prompt" };

/**
 * Whether a run can still change under the page: this checkout's run that is not done. A paused run counts (a
 * coordinator wake or a lane resumes it, a Manager answers its question); a meta copy never changes here.
 */
export function runUnfinished(run: Pick<Run, "status" | "origin">): boolean {
  return run.origin === "checkout" && run.status !== "done";
}

/** A run's badge: its status; a meta copy reading `running` says it is not live here (only this checkout's lock is). */
export function statusBadge(run: Run): { readonly tone: BadgeTone; readonly words: string } {
  if (run.status === "running" && run.origin === "meta") return { tone: "neutral", words: "Running (not live here)" };
  return { tone: STATUS_TONE[run.status] ?? "neutral", words: STATUS_WORDS[run.status] ?? safe(run.status) };
}

/**
 * D117: who chose a Timeline step's answer, when it is one: "Answered by you." or "Answered by Manager (auto mode)…",
 * naming a step whose own text says "owner answered" for an answer the owner did not choose. `null` otherwise.
 */
export function stepAnswerer(step: LoomwrightRunDetailResponse["progress"][number]): string | null {
  const by = step.answered_by;
  if (by === undefined) return null;
  const seen = step.answered_by_source === "studio" ? "" : " (as the run file records it)";
  const misread = by.role !== "owner" && /\bowner answered\b/.test(step.text) ? ` Not you: the run file says "owner answered" for every answer.` : "";
  return `Answered by ${answeredByWords(by)}${seen}.${misread}`;
}

/** A lane run file's state in words: `done`, `waiting for merge`, `paused (<reason>)`, `running`. */
export function laneStateWords(l: Pick<LoomwrightLaneRunRow, "status" | "pause_reason">): string {
  if (l.status === "done") return "done";
  if (l.status === "running") return "running";
  if (l.status === "paused") return l.pause_reason === "awaiting_merge" ? "waiting for merge" : l.pause_reason === null ? "paused" : `paused (${safe(l.pause_reason.replace(/_/g, " "))})`;
  return safe(l.status);
}

/** Lane names with runs of three or more in a row joined: `L1–L3`, `L4, L5`, `L1, L3`. */
export function laneNames(lanes: readonly string[]): string {
  const nums = lanes.map((l) => Number(l.slice(1)));
  if (nums.some((n) => !Number.isInteger(n))) return lanes.map((l) => safe(l)).join(", ");
  const parts: string[] = [];
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && (nums[j + 1] as number) === (nums[j] as number) + 1) j += 1;
    if (j - i >= 2) parts.push(`L${nums[i] as number}–L${nums[j] as number}`);
    else for (let k = i; k <= j; k += 1) parts.push(`L${nums[k] as number}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** A parent run's lanes in one line, by state in lane order: `L1–L3 done · L4, L5 waiting for merge`. */
export function laneSummaryText(lanes: readonly Pick<LoomwrightLaneRunRow, "lane" | "status" | "pause_reason">[]): string {
  const byWords = new Map<string, string[]>();
  for (const l of lanes) {
    const words = laneStateWords(l);
    byWords.set(words, [...(byWords.get(words) ?? []), l.lane]);
  }
  return [...byWords.entries()].map(([words, names]) => `${laneNames(names)} ${words}`).join(" · ");
}

/**
 * D170: a plan item ticked done in the plan doc while nothing on the board says more than open. Seen live 2026-12-22:
 * such a file can carry a `## Status: done` stamp below an older `## Status: pending` line, and the board reads the first.
 */
export function tickedWords(state: string | null): string {
  if (state === "unknown") return "Done in this plan (ticked), but the board can't read its file's status line";
  if (state === null) return "Done in this plan (ticked); the board has no row for it";
  return `Done in this plan (ticked), but the board still reads it ${stateWords(state)}`;
}

/** D186: an item a run or its own file finished while the saved board still reads it open: what it is now, and that. */
export function settledWords(state: string, by: PlanItemSettledBy, board: string): string {
  const words = stateWords(state);
  const now = `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
  return `${now}${by === "run" ? " in a run" : ", its own file says"} (the saved board still says ${stateWords(board)})`;
}

/** "18:04, 6 Dec (12 min ago)": an ISO time and how long ago it was, from `nowMs`. */
function whenWords(iso: string, nowMs: number): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? timeText(iso) : `${timeText(iso)} (${agoText(Math.max(0, Math.round((nowMs - at) / 1000)))})`;
}

/**
 * The page's note on the meta branch: which commit it was read at and (28r) where from and how fresh, or why it can't
 * be read. With no `freshness` (an older kernel) it reads as before.
 */
export function metaWords(meta: LoomwrightMetaState, freshness: LoomwrightMetaFreshness | null | undefined, nowMs: number = Date.now()): string | null {
  if (meta === null) return null;
  const failure = freshness?.last_failure == null ? "" : ` The last fetch failed at ${whenWords(freshness.last_failure.at, nowMs)}: ${safe(freshness.last_failure.reason)}.`;
  if ("error" in meta) return `Run history on ${safe(meta.branch)} can't be read (${safe(meta.error)}); only this checkout's own runs show.${failure}`;
  const read = `Includes runs read from ${safe(meta.branch)} at ${safe(meta.commit.slice(0, 8))}`;
  if (freshness == null) return `${read} (as last fetched).`;
  if (freshness.source === "mirror") {
    return `${read}, fetched ${freshness.fetched_at === null ? "at an unknown time" : whenWords(freshness.fetched_at, nowMs)}. Refresh fetches it again.${failure}`;
  }
  return `${read}, as this checkout last fetched it. Refresh to fetch the latest.${failure}`;
}


// ---- Names ----------------------------------------------------------------------------------------------------------

/** A run's name: its title without the run id many run files write in front of it, else the id read as a title. */
export function runName(run: Pick<Run, "run_id" | "title">): string {
  const title = run.title.trim();
  const rest = title.startsWith(run.run_id) ? title.slice(run.run_id.length).replace(/^[\s\u2014\u2013:-]+/, "") : title;
  return rest === "" ? runTitle(run.run_id).title : safe(rest);
}

/** A plan's name: its heading without Loomwright's own "plan doc (… not an implementable item)" ending, else its file name. */
export function planName(plan: Pick<LoomwrightBacklogPlan, "path" | "title">): string {
  const title = plan.title.trim().replace(/\s*(?:[\u2014\u2013-]\s*plan doc \([^()]*not an implementable item\)|\(plan doc[^()]*not an implementable item\))$/i, "");
  return safe(title === "" ? plan.path.slice(plan.path.lastIndexOf("/") + 1) : title);
}

// ---- Cards: this checkout's unfinished runs --------------------------------------------------------------------------

/** One lane as a card lists it, from whichever read names it. */
export interface CardLane {
  readonly lane: string;
  readonly item: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pr: string | null;
  readonly questions: number;
  readonly put_off?: LanePutOff;
}

/** Something a run waits on the owner for. A lane's own wait sits on that lane's row; the rest are the run's. */
export type RunNeed =
  | { readonly kind: "question"; readonly lane: string | null; readonly approval: number | null }
  | { readonly kind: "merge"; readonly lane: string | null; readonly pr: string | null; readonly wave?: true }
  | { readonly kind: "parked"; readonly reason: string | null; readonly stranded: boolean; /** D298 */ readonly held?: HeldElsewhere; /** D304 */ readonly setup?: SetupStopped };

export interface RunCardView {
  readonly run: Run;
  readonly state: PlanRunState;
  readonly lanes: readonly CardLane[];
  readonly needs: readonly RunNeed[];
}

/** The run as a one-run plan it owns, so `planRunState` reads it the way its plan's row does. */
export function runStateOf(run: Run, reads: PlanRunReads): PlanRunState {
  return planRunState({ runs: [{ run_id: run.run_id, status: run.status, origin: run.origin, parallel: run.parallel, waves: run.waves ?? null, own: true }] }, reads);
}

/** A run's lanes: the kernel's linked lanes, else its paused listing's, else the lane run files beside its own. */
export function cardLanes(run: Run, linked: LaneRunView | undefined, paused: PausedRunView | undefined): readonly CardLane[] {
  if (linked !== undefined && linked.lanes.length > 0) return standingLanes(linked.lanes);
  const listed = paused?.lane_runs ?? [];
  if (listed.length > 0) return listed.map((l) => ({ ...l, reason: null, questions: l.state === "awaiting_input" ? 1 : 0 }));
  return (run.lane_runs ?? []).map((l) => ({ lane: l.lane, item: l.item, state: l.status === "paused" ? (l.pause_reason ?? "paused") : l.status, reason: null, pr: l.prs[0]?.url ?? null, questions: 0 }));
}

/** Whether each lane's PR merges on its own (D99). In a wave run the lanes wait for the wave's one PR, not for the owner. */
export function lanesMergeAlone(run: Pick<Run, "waves">): boolean {
  return run.waves == null || run.waves.mode === "off";
}

/**
 * What the run waits on the owner for (D188), only from reads Studio already makes: a lane's questions (`GET …/lanes`
 * counts only those that ask the owner) or the run session's own pending question card, a lane, wave or run parked on
 * its PR's merge, and a run with a Resume (`GET /automate/paused-runs`: parked or stranded). Pure.
 */
export function runNeeds(run: Run, state: PlanRunState, lanes: readonly CardLane[], sessions: readonly number[], approvals: readonly Approval[] | undefined): readonly RunNeed[] {
  const needs: RunNeed[] = [];
  for (const l of lanes) {
    if (l.put_off !== undefined) continue;
    if (l.questions > 0 || l.state === "awaiting_input") needs.push({ kind: "question", lane: l.lane, approval: null });
    else if (l.state === "awaiting_merge" && lanesMergeAlone(run)) needs.push({ kind: "merge", lane: l.lane, pr: l.pr });
  }
  for (const a of approvals ?? []) {
    if (a.status !== "pending" || a.requesting_session === null || !sessions.includes(a.requesting_session) || ownerQuestionsOf(a) === undefined) continue;
    needs.push({ kind: "question", lane: null, approval: a.id });
  }
  const waves = new Map((run.waves?.mode === "off" ? [] : (run.waves?.built ?? [])).map((b) => [b.wave ?? `pr:${b.pr}`, b]));
  for (const b of waves.values()) if (!b.merged) needs.push({ kind: "merge", lane: null, pr: `#${b.pr}`, wave: true });
  if (state.kind === "parked") {
    const { pause_reason, pr, stranded, held_elsewhere } = state.run;
    const setup = setupStopped(state.run);
    if (setup !== undefined) needs.push({ kind: "parked", reason: pause_reason, stranded, setup });
    else if (pause_reason === "awaiting_merge" && !needs.some((n) => n.kind === "merge")) needs.push({ kind: "merge", lane: null, pr });
    else if (pause_reason !== "awaiting_merge") needs.push({ kind: "parked", reason: pause_reason, stranded, ...(held_elsewhere === undefined ? {} : { held: held_elsewhere }) });
  } else if (state.kind === "reading" && run.status !== "running") needs.push({ kind: "parked", reason: run.pause_reason, stranded: false });
  return needs;
}

/** Whether a card is working now: a live run, or one whose state isn't read yet and whose file says running. */
export function cardRunning(card: Pick<RunCardView, "run" | "state">): boolean {
  return card.state.kind === "running" || (card.state.kind === "reading" && card.run.status === "running");
}

/**
 * This checkout's unfinished runs as cards: those that need the owner first, then the running ones, each in the
 * kernel's order. A run whose file is not done but that the kernel no longer lists (retired) is no card: there is
 * nothing to resume, so it stays with the finished runs, under its own status.
 */
export function runCards(runs: readonly LoomwrightAutomateRun[], reads: PlanRunReads, approvals: readonly Approval[] | undefined): readonly RunCardView[] {
  const rank = (c: RunCardView): number => (c.needs.length > 0 ? 0 : cardRunning(c) ? 1 : 2);
  return runs
    .filter((r): r is Run => r.kind === "run" && runUnfinished(r))
    .flatMap((run) => {
      const state = runStateOf(run, reads);
      if (state.kind === "start") return [];
      const linked = reads.lanes.find((l) => l.parent_run_id === run.run_id && !l.settled);
      const paused = reads.paused.find((p) => p.run_id === run.run_id);
      const lanes = cardLanes(run, linked, paused);
      const sessions = [state.kind === "running" ? state.session : null, linked?.coordinator_session ?? null, paused?.last_session?.id ?? null].filter((s): s is number => s !== null);
      return [{ run, state, lanes, needs: runNeeds(run, state, lanes, sessions, approvals) }];
    })
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map((x) => x.c);
}

/** A lane's place on its card: what waits on the owner (a question, a merge, a stop), then lanes at work, then the rest, unknown states included. */
function laneRank(l: CardLane, alone: boolean): number {
  if (l.put_off !== undefined) return 4;
  if (l.questions > 0 || l.state === "awaiting_input") return 0;
  if (l.state === "awaiting_merge") return alone ? 1 : 4;
  return laneStuck(l.state) ? 2 : laneWorking(l.state) ? 3 : 4;
}

/**
 * A card's lanes: a row for each one still at work or waiting (`laneRank`'s order), and the finished ones as one line of
 * counts. `alone`: whether each lane's PR merges on its own (`lanesMergeAlone`).
 */
export function splitLanes(lanes: readonly CardLane[], alone: boolean): { readonly active: readonly LaneWithTries<CardLane>[]; readonly rest: string } {
  const settled = (l: CardLane): boolean => (l.put_off !== undefined ? l.put_off.item !== "waiting" : laneSettled(l.state));
  const active = foldTries(lanes)
    .filter((r) => !settled(r.lane))
    .map((r, i) => ({ r, i }))
    .sort((a, b) => laneRank(a.r.lane, alone) - laneRank(b.r.lane, alone) || a.i - b.i)
    .map((x) => x.r);
  return { active, rest: safe(laneTallyText(laneTally(lanes.filter(settled)))) };
}

/** What a lane on a card is doing, in the owner's words. */
export function cardLaneWords(l: CardLane, alone: boolean): string {
  // D184: put off with no later lane yet, so its item still waits.
  if (l.put_off !== undefined) return `${putOffWords(l.put_off)}. ${safe(l.put_off.reason)}`;
  if (l.questions > 0 || l.state === "awaiting_input") return l.questions > 1 ? `asks you ${l.questions} questions` : "asks you a question";
  if (l.state === "awaiting_merge") return alone ? "waits for your merge" : "waits for its wave's merge";
  return `${safe(laneWords(l.state))}${l.reason === null ? "" : ` (${safe(l.reason)})`}`;
}

/** Why a run is parked, in words: Loomwright's own reason with its underscores read as spaces. */
export function parkedWords(need: Extract<RunNeed, { readonly kind: "parked" }>): string {
  const why = need.reason === null ? "" : `: ${safe(need.reason.replace(/_/g, " "))}`;
  if (need.stranded) return `Its session ended mid-run and nothing is running it${why}.`;
  return why === "" ? "It is parked and waits for Resume." : `Parked${why}.`;
}

/** When a run ran: its first and last times, or the one it has. */
export function runTimes(run: Pick<Run, "first_at" | "last_at">): string | null {
  if (run.first_at === null) return null;
  const from = timeText(run.first_at);
  if (run.last_at === null || run.last_at === run.first_at) return from;
  const to = timeText(run.last_at);
  // "14:30, 16 Dec" to "16:00, 16 Dec" names its day once.
  const day = from.slice(from.indexOf(","));
  return from.includes(",") && to.endsWith(day) ? `${from.slice(0, -day.length)} to ${to}` : `${from} to ${to}`;
}

/** "From backlog .supervisor/requirements/x.md", or null for a run file that names no source. */
export function sourceWords(run: Pick<Run, "source">): string | null {
  return run.source === null ? null : `${SOURCE_WORDS[run.source.kind] ?? "From"} ${safe(run.source.value)}`;
}

export const itemsDone = (run: Pick<Run, "checked" | "items">): string => `${run.checked} of ${run.items.length} ${run.items.length === 1 ? "item" : "items"} done`;

// ---- Plans -----------------------------------------------------------------------------------------------------------

export interface PlanRowView {
  readonly plan: LoomwrightBacklogPlan;
  readonly view: PlanView;
  /** What the plan's own unfinished run is doing; `start` when it has none. */
  readonly state: PlanRunState;
  /** D194: every item it has left waits in a queued run already, so a Start would run them twice. */
  readonly queued?: boolean;
}

/** Whether every item `plan` has left to do is in `waiting` (`GET …/requirements`). */
export function planQueued(plan: Pick<LoomwrightBacklogPlan, "items">, waiting: ReadonlySet<string>): boolean {
  const left = plan.items.filter((i) => !i.checked && i.status !== "done" && i.status !== "abandoned" && i.queued_in == null);
  return left.length > 0 && left.every((i) => waiting.has(i.path));
}

/**
 * Where each plan shows (D188). `ready`: a plan doc with items to start and no unfinished run of its own, the only
 * kind with a Start. `onCard`: its own run is on a card, which names the plan. `rest`: nothing to start from here, its
 * items all in a run, waiting or settled, or a folder (`planStartBlock`); it waits behind a control that counts it.
 */
export function placePlans(views: readonly PlanRowView[], cardIds: ReadonlySet<string>): { readonly ready: readonly PlanRowView[]; readonly onCard: readonly PlanRowView[]; readonly rest: readonly PlanRowView[] } {
  const ready: PlanRowView[] = [];
  const onCard: PlanRowView[] = [];
  const rest: PlanRowView[] = [];
  for (const v of views) {
    if (v.state.kind !== "start") (cardIds.has(v.state.runId) ? onCard : rest).push(v);
    else if (v.plan.kind === "plan" && v.view.pending > 0 && v.queued !== true) ready.push(v);
    else rest.push(v);
  }
  const rank = (v: PlanRowView): number => REST_ORDER.indexOf(restKind(v));
  return { ready, onCard, rest: rest.map((v, i) => ({ v, i })).sort((a, b) => rank(a.v) - rank(b.v) || a.i - b.i).map((x) => x.v) };
}

export type RestKind = "in_run" | "waiting" | "settled" | "folder";
const REST_ORDER: readonly RestKind[] = ["in_run", "waiting", "settled", "folder"];

/** Why a plan has nothing to start. */
export function restKind(v: Pick<PlanRowView, "plan" | "view" | "state" | "queued">): RestKind {
  if (v.state.kind !== "start") return "in_run";
  if (v.plan.kind === "folder") return "folder";
  if (v.view.inRun > 0) return "in_run";
  return v.queued === true || v.view.waiting > 0 ? "waiting" : "settled";
}

/** "2 in a run, 1 waiting, 23 settled, 40 folders": what the control that hides them counts. */
export function restWords(rest: readonly PlanRowView[]): string {
  const count = (k: RestKind): number => rest.filter((v) => restKind(v) === k).length;
  return REST_ORDER.flatMap((k) => {
    const n = count(k);
    if (n === 0) return [];
    return [k === "in_run" ? `${n} in a run` : k === "folder" ? `${n} ${n === 1 ? "folder" : "folders"}` : `${n} ${k}`];
  }).join(", ");
}

/** What the badges in the list of plans with nothing to start mean. */
export const PLAN_BADGE_LEGEND =
  "In a run: every item left is in a run that isn't finished. Waiting: nothing to start now, but its items wait in a queued run, or are parked, proposed or follow-ups. Settled: every item is done or closed. Folder: Start takes a plan doc, so a folder of items can't be started here.";

const REST_BADGE: Readonly<Record<RestKind, { readonly tone: BadgeTone; readonly words: string }>> = {
  in_run: { tone: "accent", words: "In a run" },
  waiting: { tone: "neutral", words: "Waiting" },
  settled: { tone: "ok", words: "Settled" },
  folder: { tone: "neutral", words: "Folder" },
};
export const restBadge = (v: PlanRowView): { readonly tone: BadgeTone; readonly words: string } => REST_BADGE[restKind(v)];

function tally(keys: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts.entries()].map(([k, n]) => `${n} ${planCountWords(k)}`);
}

/**
 * A plan's facts, each number once: "Never run · 5 to start", or "3 to start (3 conflict) · 6 done · 2 runs". Items to
 * start in any state but plain open say which in brackets; the others follow by state.
 */
export function planFacts(plan: Pick<LoomwrightBacklogPlan, "runs">, view: PlanView): string {
  const odd = tally(view.items.filter((i) => i.pending && i.state !== null && i.state !== "open").map((i) => i.state as string));
  // Items in a run come first of these: they are why there is less to start.
  const settledOrPlaced = view.items.filter((i) => !i.pending);
  const others = tally([...settledOrPlaced.filter((i) => i.place === "in_run"), ...settledOrPlaced.filter((i) => i.place !== "in_run")].map((i) => (i.place !== null ? `place:${i.place}` : (i.state ?? "not on the board"))));
  const start = view.pending === 0 ? null : `${view.pending} to start${odd.length === 0 ? "" : ` (${odd.join(", ")})`}`;
  const runs = plan.runs.length === 0 ? null : `${plan.runs.length} ${plan.runs.length === 1 ? "run" : "runs"}`;
  return [view.neverRun ? "Never run" : null, start, ...others, runs].filter((p): p is string => p !== null).join(" · ");
}

// ---- The quick filter ------------------------------------------------------------------------------------------------

export const RUN_FILTERS = [
  { id: "all", label: "All" },
  { id: "needs", label: "Needs you" },
  { id: "running", label: "Running" },
  { id: "ready", label: "Ready to start" },
  { id: "blocked", label: "Can't start yet" },
  { id: "done", label: "Done" },
] as const;
export type RunFilter = (typeof RUN_FILTERS)[number]["id"];

/** Which cards a filter lists. */
export function cardsFor(filter: RunFilter, cards: readonly RunCardView[]): readonly RunCardView[] {
  if (filter === "all") return cards;
  if (filter === "needs") return cards.filter((c) => c.needs.length > 0);
  return filter === "running" ? cards.filter(cardRunning) : [];
}
