// D304: the card for a changed setup (D225), the owner's approve, and the runs that go on after it.
//
// When there is a card. Loomwright stopped a run or a lane for its setup (`../automate/setup-stop.ts`). A pass finds it,
// reads the project's review once, and files one card for the project. When the project itself has nothing to approve, the
// difference is in a lane's own folder, and that lane gets the card. With no first approval Loomwright stops nothing this
// way, so no pass reads anything. One card waits per place, and is updated where it is.
//
// What is kept. The card, the events and the notification hold counts, run ids and Loomwright's fingerprint: never a
// changed file's name, never a line. Those are read each time the card is opened, and go to the app that asked.
//
// What approves. Only `approveSetupCard`, which one app-only route calls. It takes the fingerprint of the lines this
// kernel last answered for that card, so what was never shown can't be approved, and hands it to Loomwright, which reads
// everything again and refuses when anything moved. The card turns to approved only after Loomwright recorded it. A call
// that ended without an answer is settled by the next read: nothing changed any more, at the very fingerprint that was
// pressed, means it was recorded.
//
// What goes on. The runs and lanes the card was for, each once for each stop, and only while it is still in that same
// stop. A run takes the owner's own Resume (`../gui/paused-runs.ts`), a lane its own restart (`./setup-lane.ts`). Start
// and stop stay the kernel's (invariant 2): no session is asked, and no run stopped for another reason is touched.
import { basename } from "node:path";
import { OWNER, SETUP_APPROVAL_CARD_SOURCE, decideApproval, getApproval, requestApproval } from "../approvals/store.js";
import type { ApprovalRow } from "../approvals/store.js";
import { SETUP_LEFT, SETUP_SETTLED, SETUP_STARTED, SETUP_STAYS, SETUP_TRIED, SETUP_UPDATED, ownerStarting, recordResume, noteApprovalSent, recordSetupApproval, resumesOf, sameWait } from "../approvals/setup-state.js";
import type { ResumeOutcome, SetupOutcome, SetupWait } from "../approvals/setup-state.js";
import { latestRunSessionOf, runLaunchOf, runSessionAt } from "../automate/run-sessions.js";
import { waitsForApproval } from "../automate/setup-stop.js";
import type { SetupStop } from "../automate/setup-stop.js";
import { listPausedRuns, queueRunResume } from "../gui/paused-runs.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import type { SetupLines, SetupRefusal, SetupReview, SetupReviewRead } from "./setup-review-parse.js";
import { setupReviewsOf } from "./setup-review.js";
import type { SetupTarget } from "./setup-review.js";
import { projectOfLaneRun, projectOfRun } from "./removed-project.js";
import { LAUNCH_MS, endStoppedOrphan, laneFolderOf, restartSetupLane } from "./setup-lane.js";
import type { SetupLaneDeps } from "./setup-lane.js";

/** How often the runs are looked at. */
export const SETUP_PASS_MS = 20_000;
/** How long a run that can't start yet is tried after the approval. */
export const RESUME_FOR_MS = 30 * 60_000;
/** How long a lane that Loomwright held is left before the next try. */
const HELD_AGAIN_MS = 60_000;
/** How long after a read that failed in Studio itself the next one is. */
const READ_AGAIN_MS = 10 * 60_000;
const NO_REF = { sessionId: null, taskId: null };

/** The card's payload. No file name and no line of a changed file is ever in it. */
export interface SetupCard {
  readonly source: typeof SETUP_APPROVAL_CARD_SOURCE;
  readonly workspace_id: number;
  readonly project: string;
  /** The lane whose own folder changed, or null: the project and everything it loads. */
  readonly lane: { readonly run_id: string; readonly lane: string } | null;
  /** Every stop it is for, with its run's own title. */
  readonly waiting: readonly (SetupWait & { readonly title: string })[];
  /** `unreadable`: Studio can't tell what changed, so nothing can be approved until it can. */
  readonly state: "changes" | "unreadable";
  readonly review_id: string | null;
  readonly can_approve: boolean;
  readonly counts: { readonly changes: number; readonly cannot_approve: number };
  /** What sort of thing changed (`plugin`, `hook`, `instruction`), for the card's title. */
  readonly kinds: readonly string[];
}

export interface SetupPressDeps {
  readonly store: Store;
  readonly now: () => Date;
}

export interface SetupCardDeps extends SetupPressDeps {
  /** False while the kill switch or the hold for an update is on. Asked before each start. */
  readonly mayStart: () => boolean;
  /** Absent where the kernel starts no lanes. */
  readonly lanes?: SetupLaneDeps;
}

interface Memory {
  lastPass: number;
  passing: boolean;
  /** The stops each project was last read for: they are not read again until they differ. */
  readonly readFor: Map<number, string>;
  /** The fingerprint of the lines last answered for each card. */
  readonly shown: Map<number, string>;
  /** The repository each of those is of. */
  readonly repos: Map<number, string | null>;
  readonly approving: Set<number>;
  /** Cards whose unanswered press this kernel has already looked into. */
  readonly rechecked: Set<number>;
  /** Cards that waited when another one was approved: read once more, that approval may have covered them. */
  readonly maybeCovered: Map<number, { readonly until: number; readonly next: number }>;
  /** Projects whose last read failed in Studio, and when they are read again. */
  readonly readAgain: Map<number, number>;
  /** Lanes being started now, and when a held one was last tried. */
  readonly starting: Set<string>;
  readonly heldAt: Map<string, number>;
  /** When the look for a start that an earlier kernel began first failed. */
  readonly lookFailed: Map<string, number>;
}
const MEMORY = new WeakMap<Store, Memory>();
function memoryOf(store: Store): Memory {
  let m = MEMORY.get(store);
  if (m === undefined) {
    MEMORY.set(store, (m = { lastPass: Number.NEGATIVE_INFINITY, passing: false, readFor: new Map(), shown: new Map(), repos: new Map(), approving: new Set(), rechecked: new Set(), maybeCovered: new Map(), readAgain: new Map(), starting: new Set(), heldAt: new Map(), lookFailed: new Map() }));
    // An approval just before the kernel ended: the cards that waited then are still to be read.
    const last = store.prepare<[string], string>("SELECT max(at) FROM events WHERE kind = ? AND json_extract(payload_json, '$.outcome') = 'recorded'").pluck().get(SETUP_SETTLED);
    if (typeof last === "string") for (const { row } of pendingSetupCards(store)) if (row.requested_at <= last) m.maybeCovered.set(row.id, { until: Date.parse(last) + RESUME_FOR_MS, next: 0 });
  }
  return m;
}

// ---- What waits -----------------------------------------------------------------------------------------------------

interface Stopped extends SetupWait {
  readonly why: SetupStop["why"];
  readonly title: string;
  readonly workspace_id: number;
  readonly checkout: string;
  readonly agent: string;
}

/**
 * Whether run `runId` is the saved project's that its folder is now (D313). A run started from the page of a project that
 * was removed since isn't, also when its folder was added again: it gets no card there, and no approval starts it.
 */
function isOfProject(store: Store, { checkout, run_id: runId, workspace_id: workspace, at }: Stopped): boolean {
  const lanes = store.prepare<[string, string], number>("SELECT id FROM lane_runs WHERE checkout = ? AND parent_run_id = ?").pluck().get(resolvedPath(checkout), runId);
  if (lanes !== undefined) return projectOfLaneRun(store, lanes)?.id === workspace;
  const session = latestRunSessionOf(store, checkout, runId) ?? (at === null ? undefined : runSessionAt(store, checkout, runId, at));
  return projectOfRun(store, session === undefined ? undefined : runLaunchOf(store, session), checkout)?.id === workspace;
}

const isSaved = (store: Store, workspace: number): boolean => store.prepare<[number], number>("SELECT 1 FROM saved_workspaces WHERE id = ?").pluck().get(workspace) !== undefined;

/** Whether this very stop was there when the approved setup was turned off (D334): then it is the owner's own to resume. */
function stays(store: Store, wait: SetupWait): boolean {
  return store
    .prepare<[string, string], string>("SELECT payload_json FROM events WHERE kind = ? AND instr(payload_json, ?) > 0")
    .pluck()
    .all(SETUP_STAYS, wait.run_id)
    .some((j) => (JSON.parse(j) as { stays: readonly SetupWait[] }).stays.some((s) => sameWait(s, wait)));
}

/** Leave `stops` to the owner, but for those that an approval from before already starts again. */
function noteStays(store: Store, stops: readonly SetupWait[], now: Date): void {
  const left = stops.filter((s) => !stays(store, s) && !goesOn(store, waitOf(s), now));
  if (left.length > 0) appendEvent(store, SETUP_STAYS, NO_REF, { stays: left.map(waitOf) }, now.toISOString());
}

/** Every run and lane stopped for a setup an approval can clear, less those left to the owner when it was turned off, and the projects whose runs couldn't be read. */
function stoppedNow(store: Store): { readonly stopped: readonly Stopped[]; readonly unread: ReadonlySet<string> } {
  const { runs, going, unreadable } = listPausedRuns(store);
  const stopped = [...runs, ...going].flatMap((r): Stopped[] => {
    if (r.workspace_id === null) return [];
    const of = { workspace_id: r.workspace_id, checkout: r.checkout, agent: r.agent, run_id: r.run_id, title: r.title };
    // A run that is stopped itself brings its lanes back when it goes on.
    if (waitsForApproval(r.setup_stop)) return [{ ...of, lane: null, at: r.setup_stop.at, why: r.setup_stop.why }];
    return r.lane_runs.flatMap((l) => (waitsForApproval(l.setup_stop) ? [{ ...of, lane: l.lane, at: l.setup_stop.at, why: l.setup_stop.why }] : []));
  }).filter((s) => !stays(store, s) && isOfProject(store, s));
  return { stopped, unread: new Set(unreadable.map((u) => u.checkout)) };
}

const cardOf = (row: Pick<ApprovalRow, "payload_json">): SetupCard => JSON.parse(row.payload_json) as SetupCard;
const waitOf = ({ run_id, lane, at }: SetupWait): SetupWait => ({ run_id, lane, at });
const shownWait = (s: Stopped): SetupCard["waiting"][number] => ({ ...waitOf(s), title: s.title });

/** The setup cards that wait for the owner, oldest first. */
export function pendingSetupCards(store: Store): { readonly row: ApprovalRow; readonly card: SetupCard }[] {
  return store
    .prepare<[string], number>("SELECT id FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? ORDER BY id")
    .pluck()
    .all(SETUP_APPROVAL_CARD_SOURCE)
    .flatMap((id) => {
      const row = getApproval(store, id);
      return row === undefined ? [] : [{ row, card: cardOf(row) }];
    });
}

const covers = (card: SetupCard, s: Stopped): boolean => card.workspace_id === s.workspace_id && (card.lane === null || (card.lane.run_id === s.run_id && card.lane.lane === s.lane));

function targetOf(store: Store, card: Pick<SetupCard, "workspace_id" | "lane">): SetupTarget | undefined {
  const project = setupReviewsOf(store)?.targets().find((t) => t.workspace_id === card.workspace_id);
  if (project === undefined || card.lane === null) return project;
  const path = laneFolderOf(project.path, card.lane.run_id, card.lane.lane);
  return path === undefined ? undefined : { workspace_id: card.workspace_id, path };
}

// ---- The card -------------------------------------------------------------------------------------------------------

const KINDS: readonly string[] = ["plugin", "marketplace", "mcp_server", "hook", "instruction"];

/** What `approved_file` says while something was approved. */
const ON: readonly string[] = ["present", "malformed", "unreadable"];

type ReviewFacts = Pick<SetupCard, "state" | "review_id" | "can_approve" | "counts" | "kinds">;

/** What a card says of a read, or null when there is nothing to ask: no change, or a check that isn't on. `on`: whether it is known to be on when the read can't tell. */
function factsOf(review: SetupReview, on: boolean): ReviewFacts | null {
  const counts = { changes: review.counts.changes, cannot_approve: review.counts.cannot_approve };
  if (review.state === "changes" && review.approved_file === "present") return { state: "changes", review_id: review.review_id, can_approve: review.can_approve, counts, kinds: KINDS.filter((k) => review.changes.some((c) => c.kind === k)) };
  return review.state === "unreadable" && (review.approved_file === null ? on : ON.includes(review.approved_file)) ? { state: "unreadable", review_id: null, can_approve: false, counts, kinds: [] } : null;
}

const TITLE = "Your setup or instructions changed. A run is waiting for you";
const UNREAD_TITLE = "Studio can't read your setup. A run is waiting for you";
/** Only a check that is on finds a difference. */
const checkIsOn = (stopped: readonly Stopped[]): boolean => stopped.some((s) => s.why === "drift");

function raise(store: Store, of: Pick<SetupCard, "workspace_id" | "project" | "lane">, waiting: readonly Stopped[], facts: ReviewFacts, now: Date): void {
  const payload: SetupCard = { source: SETUP_APPROVAL_CARD_SOURCE, ...of, waiting: waiting.map(shownWait), ...facts };
  const title = facts.state === "unreadable" ? UNREAD_TITLE : TITLE;
  store.transaction(() => {
    const row = requestApproval(store, { agent: "Loomwright", sessionId: null, action: title, payload, source: "tool", notify: false }, now);
    recordNotification(store, { source: "kernel:setup-approval", title, body: `Open card ${row.id} in Approvals to see what changed. Nothing runs again until you answer it there.`, about: { card: row.id } }, now);
  });
}

/** Write `next` over the waiting card `row` when it differs. */
function update(store: Store, row: ApprovalRow, next: SetupCard, now: Date): void {
  const json = JSON.stringify(next);
  if (JSON.stringify(cardOf(row)) === json) return;
  store.transaction(() => {
    if (store.prepare("UPDATE approvals SET payload_json = ? WHERE id = ? AND status = 'pending'").run(json, row.id).changes === 1) {
      appendEvent(store, SETUP_UPDATED, NO_REF, { approval_id: row.id, review_id: next.review_id, state: next.state }, now.toISOString());
    }
  });
}

/** The stops a card is for: as they are now, or as the card last knew them when the project can't be read now. */
function stopsOf(store: Store, card: SetupCard): readonly SetupWait[] {
  const { stopped, unread } = stoppedNow(store);
  const path = setupReviewsOf(store)?.targets().find((t) => t.workspace_id === card.workspace_id)?.path;
  return path !== undefined && unread.has(path) ? card.waiting : stopped.filter((s) => covers(card, s));
}

/** D317: the list of approvals names this card's press. */
const recordCard = (store: Store, id: number, card: SetupCard, now: Date, repo: string | undefined, partly = false): void =>
  recordSetupApproval(store, { press: `card:${id}`, how: "card", workspace_id: card.workspace_id, project: card.project, lane: card.lane?.lane ?? null, changes: card.counts.changes - card.counts.cannot_approve, version: null, repo, ...(partly ? { partly } : {}) }, now);

/** Settle a waiting card, naming the stops that go on after it. */
function settle(store: Store, row: ApprovalRow, outcome: SetupOutcome, now: Date, repo?: string): void {
  const at = now.toISOString();
  store.transaction(() => {
    if (getApproval(store, row.id)?.status !== "pending") return;
    const others = pendingSetupCards(store).filter((c) => c.row.id !== row.id && c.card.lane !== null);
    const card = cardOf(row);
    const goes = outcome === "recorded" || outcome === "covered" ? stopsOf(store, card).filter((s) => !(card.lane === null && others.some((o) => o.card.waiting.some((w) => sameWait(w, s))))) : [];
    if (outcome === "recorded") {
      decideApproval(store, { id: row.id, decision: "once", by: OWNER, client: "app", setupRecorded: true }, now);
      recordCard(store, row.id, card, now, repo);
    } else {
      store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, row.id);
      appendEvent(store, "approval_decided", NO_REF, { id: row.id, decision: "deny", by: "kernel", action: row.action, withdrawn_question: `setup_${outcome}` }, at);
    }
    if (outcome === "off") noteStays(store, stopsOf(store, card), now);
    appendEvent(store, SETUP_SETTLED, NO_REF, { approval_id: row.id, outcome, goes: goes.map(waitOf), workspace_id: card.workspace_id }, at);
  });
  memoryOf(store).shown.delete(row.id);
}

/** Whether the owner's press on this card reached Loomwright at `reviewId` and no answer to it came back. */
function pressUnanswered(store: Store, id: number, reviewId: string | null): boolean {
  const last = store
    .prepare<[string, string, number], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE kind IN (?, ?) AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1")
    .get(SETUP_STARTED, SETUP_TRIED, id);
  if (last === undefined || reviewId === null) return false;
  const p = JSON.parse(last.payload_json) as { review_id?: unknown; outcome?: unknown };
  return p.review_id === reviewId && (last.kind === SETUP_STARTED || p.outcome === "unknown");
}

/** Bring a waiting card in line with a fresh read of what it is about. */
function applyRead(store: Store, row: ApprovalRow, { review, repo_key }: Pick<SetupReviewRead<SetupReview>, "review" | "repo_key">, now: Date): void {
  const { maybeCovered } = memoryOf(store);
  const may = maybeCovered.get(row.id);
  const covered = may !== undefined && now.getTime() <= may.until;
  // A read that failed says nothing about it: once more later.
  if (covered && review.state === "unreadable") maybeCovered.set(row.id, { ...may, next: now.getTime() + READ_AGAIN_MS });
  else maybeCovered.delete(row.id);
  if (review.approved_file === "absent") return settle(store, row, "off", now);
  const facts = factsOf(review, true);
  if (facts !== null) return update(store, row, { ...cardOf(row), ...facts }, now);
  // No review at all says nothing about what was approved.
  if (review.state !== "none") return settle(store, row, "over", now);
  if (pressUnanswered(store, row.id, review.review_id)) return settle(store, row, "recorded", now, repo_key ?? undefined);
  settle(store, row, covered ? "covered" : "matches", now);
}

// ---- The owner's three presses ----------------------------------------------------------------------------------------

export type SetupCardError = "no_such_card" | "not_waiting" | "no_folder" | "busy" | "not_shown";
type Refused = { readonly ok: false; readonly error: SetupCardError };

function waitingCard(store: Store, id: number): { readonly ok: true; readonly row: ApprovalRow; readonly card: SetupCard } | Refused {
  const row = getApproval(store, id);
  if (row === undefined || row.requesting_session !== null || cardOf(row).source !== SETUP_APPROVAL_CARD_SOURCE) return { ok: false, error: "no_such_card" };
  return row.status === "pending" ? { ok: true, row, card: cardOf(row) } : { ok: false, error: "not_waiting" };
}

/** Read what card `id` is about afresh, bring the card in line, and answer the changes with their lines. */
export async function openSetupCard(deps: SetupPressDeps, id: number): Promise<{ readonly ok: true; readonly review: SetupReview; readonly lines: readonly SetupLines[] } | Refused> {
  const { store } = deps;
  const found = waitingCard(store, id);
  if (!found.ok) return found;
  const reviews = setupReviewsOf(store);
  const target = targetOf(store, found.card);
  if (reviews === undefined || target === undefined) return { ok: false, error: "no_folder" };
  const memory = memoryOf(store);
  memory.shown.delete(id);
  const read: SetupReviewRead<SetupReview> = await reviews.readLines(target);
  const now = waitingCard(store, id);
  if (!now.ok) return now;
  applyRead(store, now.row, read, deps.now());
  if (read.review.state === "changes" && read.review.can_approve && read.review.review_id !== null) {
    memory.shown.set(id, read.review.review_id);
    memory.repos.set(id, read.repo_key ?? null);
  }
  return { ok: true, review: read.review, lines: read.lines };
}

/**
 * The approved setup is off (D334), so no card has anything left to ask. What they were for stays stopped: only the owner's
 * own Resume starts it, also after the check is turned on again. A stop that had no card yet is left to them as well, and
 * so is one that a check from before still made: each pass while it is off (`later`) asks this again. Then only for a
 * changed setup, which nothing but an approval can find: Loomwright refuses for other reasons without one too, and those
 * stops are like any other.
 */
export function closeSetupCards(store: Store, now: Date, later = false): void {
  for (const { row } of pendingSetupCards(store)) settle(store, row, "off", now);
  noteStays(store, stoppedNow(store).stopped.filter((s) => !later || s.why === "drift"), now);
  const memory = memoryOf(store);
  memory.maybeCovered.clear();
  memory.readFor.clear();
}

/** How many runs are stopped for a changed setup, themselves or with a lane, with a card or before it is there, less those that an approval already starts again. */
export const runsStoppedForSetup = (store: Store, now: Date): number =>
  new Set([...pendingSetupCards(store).flatMap((c) => c.card.waiting), ...stoppedNow(store).stopped].filter((w) => !goesOn(store, waitOf(w), now)).map((w) => w.run_id)).size;

/** Something was approved, which may be what other cards wait for too: they are read again on the next pass. */
export function rereadSetupCards(store: Store, now: Date): void {
  const memory = memoryOf(store);
  for (const { row } of pendingSetupCards(store)) memory.maybeCovered.set(row.id, { until: now.getTime() + RESUME_FOR_MS, next: 0 });
  memory.readFor.clear();
  memory.lastPass = Number.NEGATIVE_INFINITY;
}

/** `partly`: recorded, but Loomwright can't approve `left` of it as it stands, so the runs would stop again. */
export type SetupPress = { readonly ok: true; readonly outcome: "recorded" | "partly" | "moved" | "unknown" } | { readonly ok: true; readonly outcome: "refused"; readonly why: SetupRefusal } | Refused;

/** The owner's Approve on card `id`, for the lines they were shown under `reviewId`. */
export async function approveSetupCard(deps: SetupPressDeps, id: number, reviewId: string): Promise<SetupPress> {
  const { store } = deps;
  const found = waitingCard(store, id);
  if (!found.ok) return found;
  const reviews = setupReviewsOf(store);
  const target = targetOf(store, found.card);
  if (reviews === undefined || target === undefined) return { ok: false, error: "no_folder" };
  const memory = memoryOf(store);
  if (memory.approving.has(id)) return { ok: false, error: "busy" };
  if (memory.shown.get(id) !== reviewId || found.card.review_id !== reviewId || !found.card.can_approve) return { ok: false, error: "not_shown" };
  memory.approving.add(id);
  memory.rechecked.delete(id);
  try {
    appendEvent(store, SETUP_STARTED, NO_REF, { approval_id: id, review_id: reviewId }, deps.now().toISOString());
    noteApprovalSent(store, memory.repos.get(id), deps.now());
    const answer = await reviews.approve(target, reviewId);
    // Whatever the answer, the lines on the screen are from before it.
    memory.shown.delete(id);
    if (!store.isOpen) return { ok: true, outcome: "unknown" };
    const outcome = answer.outcome === "recorded" ? (answer.left === 0 ? "recorded" : "partly") : answer.outcome === "unknown" ? "unknown" : answer.why === "review_moved" || answer.why === "file_moved" ? "moved" : "refused";
    appendEvent(store, SETUP_TRIED, NO_REF, { approval_id: id, review_id: reviewId, outcome, ...(answer.outcome === "refused" ? { why: answer.why } : {}) }, deps.now().toISOString());
    const repo = answer.outcome === "recorded" ? answer.repo : undefined;
    if (outcome === "recorded") {
      settle(store, found.row, "recorded", deps.now(), repo);
      rereadSetupCards(store, deps.now());
    } else if (outcome === "partly") recordCard(store, id, found.card, deps.now(), repo, true);
    return outcome === "refused" ? { ok: true, outcome, why: answer.outcome === "refused" ? answer.why : "failed" } : { ok: true, outcome };
  } finally {
    memory.approving.delete(id);
  }
}

/** The owner's Not now: the card stays, and says when it was left. It answers nothing and reminds of nothing. */
export function leaveSetupCard(deps: SetupPressDeps, id: number): { readonly ok: true } | Refused {
  const found = waitingCard(deps.store, id);
  if (!found.ok) return found;
  appendEvent(deps.store, SETUP_LEFT, NO_REF, { approval_id: id }, deps.now().toISOString());
  return { ok: true };
}

// ---- The pass -------------------------------------------------------------------------------------------------------

/** One look at the stopped runs, at most every `SETUP_PASS_MS`. Not awaited by the loop: a read can take half a minute. */
export function setupCardsDue(deps: SetupCardDeps): Promise<void> | undefined {
  const memory = memoryOf(deps.store);
  const now = deps.now().getTime();
  if (memory.passing || now - memory.lastPass < SETUP_PASS_MS) return undefined;
  memory.lastPass = now;
  memory.passing = true;
  return setupPass(deps).finally(() => {
    memory.passing = false;
  });
}

export async function setupPass(deps: SetupCardDeps): Promise<void> {
  const { store } = deps;
  await resumeStopped(deps);
  const reviews = setupReviewsOf(store);
  if (reviews === undefined || !store.isOpen) return;
  // Off, whoever turned it off: nothing is asked, so nothing is read either.
  if (!reviews.anythingApproved()) return closeSetupCards(store, deps.now(), true);
  const { stopped, unread } = stoppedNow(store);
  const pending = pendingSetupCards(store);
  for (const { row, card } of pending) {
    const target = reviews.targets().find((t) => t.workspace_id === card.workspace_id);
    // A lane with a card of its own waits for that one, whatever the project's card answers.
    const own = (s: Stopped): boolean => card.lane === null && pending.some((c) => c.card.lane !== null && covers(c.card, s));
    const waiting = stopped.filter((s) => covers(card, s) && !own(s));
    if (waiting.length > 0) update(store, row, { ...card, waiting: waiting.map(shownWait) }, deps.now());
    // A press under way decides for itself. A folder that can't be read now says nothing about its runs.
    else if (!memoryOf(store).approving.has(row.id) && (target === undefined || !unread.has(target.path))) settle(store, row, "over", deps.now());
  }
  // A project with no stop now is read anew for its next one, also when that is the same one after an Undo (D313).
  const { readFor } = memoryOf(store);
  for (const w of readFor.keys()) if (!stopped.some((s) => s.workspace_id === w)) readFor.delete(w);
  for (const workspace of new Set(stopped.map((s) => s.workspace_id))) {
    await readProject(deps, workspace, stopped.filter((s) => s.workspace_id === workspace));
    if (!store.isOpen) return;
  }
}

/** Read a project's setup once for the stops it has now, and file the card that is missing. */
async function readProject(deps: SetupCardDeps, workspace: number, stopped: readonly Stopped[]): Promise<void> {
  const { store } = deps;
  const memory = memoryOf(store);
  const reviews = setupReviewsOf(store);
  const target = reviews?.targets().find((t) => t.workspace_id === workspace);
  if (reviews === undefined || target === undefined) return;
  const cards = pendingSetupCards(store).filter((c) => c.card.workspace_id === workspace);
  const key = JSON.stringify(stopped.map(waitOf));
  const first = memory.readFor.get(workspace) !== key;
  // An approval of another card since this one was filed may have covered it, and a press may have ended unanswered.
  for (const { row, card } of cards) {
    const at = targetOf(store, card);
    if (at === undefined || memory.approving.has(row.id)) continue;
    const unanswered = !memory.rechecked.has(row.id) && pressUnanswered(store, row.id, card.review_id);
    if (!unanswered && (memory.maybeCovered.get(row.id)?.next ?? Number.POSITIVE_INFINITY) > deps.now().getTime()) continue;
    memory.rechecked.add(row.id);
    const read = await reviews.readLines(at);
    if (getApproval(store, row.id)?.status === "pending" && !memory.approving.has(row.id)) applyRead(store, row, read, deps.now());
  }
  const bare = stopped.filter((s) => !cards.some((c) => covers(c.card, s)) && !goesOn(store, waitOf(s), deps.now()));
  // A stop that an approval starts again is looked at once more when it is still there afterwards.
  if ((!first && deps.now().getTime() < (memory.readAgain.get(workspace) ?? Number.POSITIVE_INFINITY)) || bare.length === 0) return;
  memory.readFor.set(workspace, key);
  const project = basename(target.path);
  const { review } = await reviews.readLines(target);
  // Turned off while this was read: nothing is asked any more.
  if (!store.isOpen || !reviews.anythingApproved()) return;
  if (review.state === "unreadable" && review.approved_file === null) memory.readAgain.set(workspace, deps.now().getTime() + READ_AGAIN_MS);
  else memory.readAgain.delete(workspace);
  const facts = factsOf(review, checkIsOn(bare));
  if (facts !== null) return raise(store, { workspace_id: workspace, project, lane: null }, bare, facts, deps.now());
  if (review.state !== "none") return;
  for (const s of bare) {
    if (s.lane === null) continue;
    const of = { workspace_id: workspace, lane: { run_id: s.run_id, lane: s.lane } };
    const at = targetOf(store, of);
    if (at === undefined) continue;
    const own = factsOf((await reviews.readLines(at)).review, checkIsOn([s]));
    if (!store.isOpen || !reviews.anythingApproved()) return;
    if (own !== null) raise(store, { ...of, project }, [s], own, deps.now());
  }
}

// ---- What goes on --------------------------------------------------------------------------------------------------

const settledCards = (store: Store): { at: string; payload_json: string }[] =>
  store
    .prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_array_length(payload_json, '$.goes') > 0 ORDER BY id DESC LIMIT 50")
    .all(SETUP_SETTLED);

/** From this long after a start, a second look that fails is the last. */
const LOOK_FOR_MS = 30 * 60_000;

const startKeyOf = (id: number, g: SetupWait): string => JSON.stringify([id, waitOf(g)]);

/**
 * The starts begun by a kernel that ended before the answer: each may run, so it is never started again, and it is ended
 * when it was stopped meanwhile. Also asked while the kill switch is on, when no pass is made.
 */
export async function endSetupOrphans(deps: Pick<SetupCardDeps, "store" | "now" | "lanes">): Promise<void> {
  const { store } = deps;
  for (const { payload_json } of settledCards(store)) {
    const { approval_id: id, workspace_id: workspace } = JSON.parse(payload_json) as { approval_id: number; workspace_id: number };
    for (const t of resumesOf(store, id)) {
      const { starting, lookFailed } = memoryOf(store);
      const key = startKeyOf(id, t);
      if (t.outcome !== "starting" || starting.has(key) || ownerStarting(store, t)) continue;
      // One look at a time, and written down after it: a kernel that ends in the middle leaves it to the next.
      starting.add(key);
      try {
        const end = t.lane === null || deps.lanes === undefined ? "not_started" : await endStoppedOrphan(store, workspace, { ...t, lane: t.lane }, t.said_at, deps.lanes, deps.now);
        if (!store.isOpen) return;
        lookFailed.delete(key);
        if (end !== undefined) recordResume(store, id, t, end, deps.now());
      } catch {
        // Loomwright can't be found, or a file can't be read: asked again, but not for good. The run's Stop is there to press.
        if (!store.isOpen) return;
        const now = deps.now().getTime();
        const first = lookFailed.get(key) ?? now;
        lookFailed.set(key, first);
        // `first` is lost when Studio ends, so by the start itself as well: a kernel that keeps ending would ask for good.
        if (now - first > LAUNCH_MS || (now > first && now - Date.parse(t.said_at) > LOOK_FOR_MS)) recordResume(store, id, t, "not_started", deps.now());
      } finally {
        starting.delete(key);
      }
    }
  }
}

/** Start each run and lane an approval was for, once. What can't start yet is tried again until `RESUME_FOR_MS`. */
export async function resumeStopped(deps: SetupCardDeps): Promise<void> {
  const { store } = deps;
  await endSetupOrphans(deps);
  if (!store.isOpen) return;
  const settled = settledCards(store);
  if (settled.length === 0) return;
  for (const { at, payload_json } of settled) {
    const { approval_id: id, goes, workspace_id: workspace } = JSON.parse(payload_json) as { approval_id: number; goes: readonly SetupWait[]; workspace_id: number };
    const tried = resumesOf(store, id);
    const memory = memoryOf(store);
    const left = goes.filter((g) => !tried.some((t) => sameWait(t, g) && t.outcome !== "held"));
    if (left.length === 0) continue;
    const late = deps.now().getTime() - Date.parse(at) > RESUME_FOR_MS;
    const { stopped, unread } = stoppedNow(store);
    for (const wait of left) {
      // Asked before each: a lane's start can take minutes. An Undo starts nothing that waited, so it is over for good.
      if (!isSaved(store, workspace)) {
        recordResume(store, id, wait, "not_started", deps.now());
        continue;
      }
      const now = stopped.find((s) => s.workspace_id === workspace && sameWait(s, wait));
      if (now === undefined && unread.size > 0 && !late) continue;
      if (now === undefined || late || (wait.lane !== null && deps.lanes === undefined)) {
        recordResume(store, id, wait, now === undefined && !late ? "moved_on" : "not_started", deps.now());
        continue;
      }
      if (!deps.mayStart()) continue;
      if (now.lane === null) {
        store.transaction(() => {
          const queued = queueRunResume(store, { agent: now.agent, checkout: now.checkout, run_id: now.run_id }, deps.now());
          if ("queue_id" in queued) recordResume(store, id, wait, "started", deps.now());
        });
        continue;
      }
      // Recorded first: a kernel that ends in the middle never starts the same lane twice.
      const k = startKeyOf(id, wait);
      if (deps.now().getTime() - (memory.heldAt.get(k) ?? Number.NEGATIVE_INFINITY) < HELD_AGAIN_MS) continue;
      memory.starting.add(k);
      try {
        recordResume(store, id, wait, "starting", deps.now());
        const end = await restartSetupLane(store, now.checkout, now.run_id, now.lane, now.at, deps.lanes as SetupLaneDeps, deps.now);
        if (!store.isOpen) return;
        recordResume(store, id, wait, end === "started" ? "started" : end === "held" ? "held" : "not_started", deps.now());
        if (end === "held") memory.heldAt.set(k, deps.now().getTime());
        else memory.heldAt.delete(k);
      } finally {
        memory.starting.delete(k);
      }
    }
  }
}

/** Whether an approval already starts this very stop again: it says so until the run has moved. */
function goesOn(store: Store, wait: SetupWait, now: Date): boolean {
  return store
    .prepare<[string, string], string>("SELECT payload_json FROM events WHERE kind = ? AND at >= ?")
    .pluck()
    .all(SETUP_SETTLED, new Date(now.getTime() - RESUME_FOR_MS).toISOString())
    .map((j) => JSON.parse(j) as { approval_id: number; goes: readonly SetupWait[] })
    .some((s) => s.goes.some((g) => sameWait(g, wait)) && !resumesOf(store, s.approval_id).some((r) => sameWait(r, wait) && r.outcome === "not_started"));
}

/** How long a new stop may be without its card. */
const NEW_STOP_MS = 10 * 60_000;

/**
 * Whether a stop is the owner's to end, so no session is woken for it: its card waits, it goes on after an approval, it
 * stayed stopped when the approved setup was turned off (D334), or it is too new for its card to be there. A stop that gets no card (a project Studio hasn't saved) stays everybody's.
 */
export function setupStopHeld(store: Store, runId: string, lane: string | null, stop: SetupStop | undefined, now: Date): boolean {
  if (!waitsForApproval(stop)) return false;
  const wait: SetupWait = { run_id: runId, lane, at: stop.at };
  // A time that hasn't come yet is no time.
  const age = stop.at === null ? Number.NaN : now.getTime() - Date.parse(stop.at);
  if (age > -60_000 && age < NEW_STOP_MS) return true;
  if (pendingSetupCards(store).some((c) => c.card.waiting.some((w) => sameWait(w, wait)))) return true;
  return goesOn(store, wait, now) || stays(store, wait);
}
