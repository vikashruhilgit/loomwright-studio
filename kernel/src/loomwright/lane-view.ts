// lq8 (D60): the owner's view of a parallel run's lanes and the owner's answer to a lane's question, for the Loomwright
// page's Queue tab. Read: each linked run in the workspace's checkout (`lane_runs`), its lanes as Loomwright's
// `lane-status --json` reports them, its pending questions (`lane-status --inbox --json`), the kernel's own count of
// each lane's usage (`lane_usage`), the coordinator's own tokens, the last `lane_stop` and any lane that ran on a key
// instead of the CLI login (D60). Write: `lane-answer` with one of the question's own labels, run with the lane command
// env (the coordinator's own provider's env, no credential for a run on `cli-login`, and its host switch), and one
// `lane_answered` event. A lane held `scope_hold` is listed in the inbox with Loomwright's own owner question (18.15.0+:
// LP-SCOPE, AUT-OVERLAP, …, rebuilt from a fresh scope check on every read) and answered by the same verb as every
// entry, `lane-answer <lane_dir> scope_hold … --via studio`, which runs the matching `lane-scope-decide` itself; the
// kernel never runs `lane-scope-decide` (invariant 1). On an older install the hold is shown read-only. The view adds
// `lane-scope-check`'s read-only lines so the owner sees what the lane shares and with whom. Both are owner routes; the API server refuses the
// write to a kernel-started session (`isLaneAnswerWrite`). Notify: each question that becomes pending in a linked run's
// lane inbox records one owner notification (`notifyLaneQuestions`, the cockpit's due work), as a held approval of the
// coordinator's does. Everything read from Loomwright is data (invariant 3).

import { laneFillOf } from "./lane-fill.js";
import type { LaneFill } from "./lane-fill.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import { resolvedPath } from "../protected-paths.js";
import { MAX_NOTE, MAX_QUESTIONS, MAX_QUESTION_TEXT, OWNER_QUESTION_KIND, ownerQuestionsOf, parseOwnerQuestions, questionPayload } from "../sessions/owner-question.js";
import type { OwnerQuestion } from "../sessions/owner-question.js";
import { mirroredPartsOf, partsOf, relayedOf } from "./lane-mirror.js";
import { checkFindings, joinPicks, pickOptions, picksFindings, waiverNeedsNote, waiverNoteMessage } from "./answer-picks.js";
import { closeAnsweredLaneCard, withdrawLaneCards, withdrawRelayCard, withdrawRelaysCard } from "../approvals/replace.js";
import { LANE_QUESTION_CARD_SOURCE, canonicalJson, getApproval, requestApproval } from "../approvals/store.js";
import { HELD_ANSWER_LOST, kernelHoldApproval } from "../approvals/hold.js";
import { OWNER_ANSWERED_BY, answeredByName, answeredByOf, answeredByWords, managerModeOf, viaFor } from "../approvals/provenance.js";
import type { AnsweredBy } from "../approvals/provenance.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { readSessionLoomwright } from "../sessions/loomwright-path.js";
import { SCOPE_HOLD_ID, isLaneName, isToolUseId, laneAnswer, laneInbox, laneScopeAnswer, laneScopeCheck, laneStatus, lanesRootOf, readHeldAnswer, readLaneAnswer, runScript, readLaneTable } from "./lanes.js";
import type { HeldAnswer, LaneAnswerFile, LaneQuestion, LaneQuestionRef, LaneRow, ScopeDecision, ScriptRun } from "./lanes.js";
import { followHeldAnswers, noteHeldAnswer } from "./held-answer.js";
import type { HeldBy, LostAnswer } from "./held-answer.js";
import { installedVersionAt } from "./auto-resume.js";
import { LANE_GUARD_OFF_EVENT, OPTOUT_ANSWER_FORM, OPTOUT_GATE, OPTOUT_GATE_MIN_VERSION, OPTOUT_RELAUNCH_ID, isOptoutGate } from "./gate-optout-env.js";
import { laneUsageOf } from "../automate/lane-usage.js";
import { LANE_STOP_EVENT, LANE_WATCH_MS, nonCliLoginSessions, openLaneRuns } from "./lane-watch.js";
import type { LaneRunRow } from "./lane-watch.js";
import { isRunId } from "../automate/run-state.js";
import { INTRODUCED_FIELD, dismissPartOf, ghPrCommits, introducedFacts } from "./dismiss-introduced.js";
import type { IntroducedFacts, PrCommitsReader } from "./dismiss-introduced.js";
import { OWNER_RULING, asksOwnerRuling } from "./owner-ruling.js";
import { stripCredentialEnv } from "../auth/credential-env.js";
import { runGh } from "./readiness.js";
import { laneEndOf } from "./lane-end.js";
import type { LaneEnd } from "./lane-end.js";
import { readLaneTries } from "./lane-tries.js";
import type { LanePutOff } from "./lane-tries.js";

/** Whether `method path` is the owner's lane answer: refused to a marked session by the API server. */
export function isLaneAnswerWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/answer$/.test(path);
}

/** The most linked runs the view lists per workspace (newest first). */
export const LANE_VIEW_RUNS = 5;

/** One lane in the view. */
export interface LaneView {
  readonly lane: string;
  readonly item: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pr: string | null;
  /** The lane's questions that ask the owner (`asksOwner`): a hold that waits for another lane is not one. */
  readonly questions: number;
  readonly counted_tokens: number;
  readonly partial: boolean;
  /** D184: set only for a lane that was put off, not lost: what its item does now, and why (`./lane-tries.ts`). */
  readonly put_off?: LanePutOff;
}

/**
 * A lane held `scope_hold` (Loomwright's scope re-gate), beside its inbox entry. `gate` is the question's header
 * (`LP-SCOPE`, `AUT-OVERLAP`, …; `scope_clear` and `scope_wait` take no answer; `null` when Loomwright gave none);
 * `answerable` whether Studio can answer it here: both the install the inbox was read from and the coordinator's own
 * install (the one `lane-answer` runs from) are `SCOPE_QUESTION_MIN_VERSION` or later, and the entry has options;
 * `waits_for` the lane a decided Serialize waits for (nothing to answer); `check` `lane-scope-check`'s lines (`null`
 * when not read or unreadable); `in_approvals` whether its own card is pending now (D87).
 */
export interface ScopeHoldView {
  readonly gate: string | null;
  readonly answerable: boolean;
  /** D87: whether the hold's own card is pending in Approvals now; the Lanes tab says "Also in Approvals" only then. */
  readonly in_approvals: boolean;
  readonly waits_for: string | null;
  readonly check: readonly string[] | null;
}

/** The first Loomwright whose `lane-answer` answers a held lane's own scope question (vikashruhilgit/loomwright#1150). */
export const SCOPE_QUESTION_MIN_VERSION = "18.15.0";

/** D117: the first Loomwright whose scope `lane-answer` takes `--answered-by` (an older one refuses the flag). */
export const ANSWERED_BY_MIN_VERSION = "18.28.0";

/** D330: the first Loomwright whose `lane-answer` takes `--answered-by` on every question, and tells the lane that nobody was named without it (loomwright#1373). */
export const ANSWERED_BY_ALL_MIN_VERSION = "19.5.3";

/** Whether `X.Y.Z` version `v` is `min` or later. Pure; an unreadable version is not. */
export function versionAtLeast(v: string | undefined, min: string): boolean {
  const parse = (x: string | undefined): number[] | undefined => (x !== undefined && /^\d+\.\d+\.\d+$/.test(x) ? x.split(".").map(Number) : undefined);
  const a = parse(v);
  const b = parse(min);
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < 3; i += 1) if ((a[i] as number) !== (b[i] as number)) return (a[i] as number) > (b[i] as number);
  return true;
}

/** Whether the install at `installPath` answers a held lane's scope question with `lane-answer` (its own version, 18.15.0+). */
export function answersScopeQuestion(installPath: string | undefined): boolean {
  return installPath !== undefined && versionAtLeast(installedVersionAt(installPath), SCOPE_QUESTION_MIN_VERSION);
}

/** A held lane's question as one card's identity: a lane held again, or its question rebuilt with other options, is a new one. Pure. */
export function scopeHoldKeyOf(q: Pick<LaneQuestion, "asked_at" | "header" | "options">): string {
  return [q.asked_at ?? "unknown", q.header ?? "", ...q.options].join("|");
}

/** A pending question in the view: a scope hold carries `scope`. */
export type LaneQuestionView = LaneQuestion & {
  readonly scope?: ScopeHoldView;
  /** D190: the answer Loomwright keeps for it until it can hand it over: it asks the owner nothing now. */
  readonly held_answer?: { readonly label: string; readonly held_at: string; readonly answered_by?: AnsweredBy };
};

/** One linked parallel run in the view. */
export interface LaneRunView {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly settled: boolean;
  readonly coordinator_tokens: number;
  readonly lane_tokens: number;
  readonly lanes: readonly LaneView[];
  readonly questions: readonly LaneQuestionView[];
  /** Why the lanes or questions could not be read now (`lanes` then holds only the counted ones). */
  readonly read_error: string | null;
  readonly not_cli_login: readonly { readonly lane: string; readonly api_key_source: string | null }[];
  readonly last_stop: { readonly at: string; readonly why: string; readonly lanes: readonly { readonly lane: string; readonly outcome: string; readonly detail: string }[] } | null;
  /**
   * D170: Loomwright's last lane fill for the run (`lane-status --json` `fill`, D118's record): why each slot that runs
   * no lane runs none, naming its item. Null when unread, settled, or Loomwright wrote none. The plan rows read it to
   * say why an added item hasn't started.
   */
  readonly fill: LaneFill | null;
}

/** What the view needs beyond the store. */
export interface LaneViewDeps {
  readonly run?: ScriptRun;
  /** The coordinator session's recorded Loomwright install path (`sessions.loomwright_path`). */
  readonly installOf: (sessionId: number) => string | undefined;
  /** The install an answer runs from (the coordinator session's own, `answerLane`'s); `installOf` when absent. */
  readonly answerInstallOf?: (sessionId: number) => string | undefined;
}

/** The linked runs in `checkout`, newest first. */
export function laneRunsIn(store: Store, checkout: string): LaneRunRow[] {
  return store
    .prepare<[string, number], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? ORDER BY id DESC LIMIT ?")
    .all(resolvedPath(checkout), LANE_VIEW_RUNS);
}

/** The coordinator's own counted tokens (its budget rows that are not lane rows). */
function coordinatorTokens(store: Store, session: number): number {
  return (
    store
      .prepare<[number], number>("SELECT COALESCE(SUM(counted_tokens), 0) FROM budget WHERE session_id = ? AND id NOT IN (SELECT budget_id FROM lane_usage WHERE budget_id IS NOT NULL)")
      .pluck()
      .get(session) ?? 0
  );
}

function lastStop(store: Store, laneRun: number): LaneRunView["last_stop"] {
  const row = store
    .prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .get(LANE_STOP_EVENT, laneRun);
  if (row === undefined) return null;
  try {
    const p = JSON.parse(row.payload_json) as { why?: unknown; lanes?: unknown };
    const lanes = Array.isArray(p.lanes)
      ? p.lanes.map((l) => {
          const o = (l ?? {}) as Record<string, unknown>;
          return { lane: String(o.lane ?? ""), outcome: String(o.outcome ?? ""), detail: String(o.detail ?? "").slice(0, 300) };
        })
      : [];
    return { at: row.at, why: typeof p.why === "string" ? p.why : "", lanes };
  } catch {
    return null;
  }
}

/** The view of every linked parallel run in `checkout` (newest first). Never throws for a Loomwright read. */
export async function workspaceLanes(store: Store, checkout: string, deps: LaneViewDeps): Promise<LaneRunView[]> {
  const run = deps.run ?? runScript;
  const out: LaneRunView[] = [];
  for (const r of laneRunsIn(store, checkout)) {
    const usage = new Map(laneUsageOf(store, r.id).map((u) => [u.lane, u]));
    let rows: LaneRow[] = [];
    let questions: LaneQuestion[] = [];
    let readError: string | null = null;
    let fill: LaneFill | null = null;
    const ends = new Map<string, LaneEnd>();
    const install = deps.installOf(r.coordinator_session);
    if (r.settled_at !== null) {
      // A settled run: its lanes are closed out; the counts are the record.
    } else if (install === undefined) {
      readError = "the coordinator session's Loomwright install is not recorded";
    } else {
      // Independent reads, run together.
      const [status, inbox] = await Promise.all([laneStatus(run, install, r.checkout, r.parent_run_id), laneInbox(run, install, r.checkout, r.parent_run_id)]);
      if (status.ok) {
        rows = status.lanes;
        for (const [lane, raw] of status.ends) {
          const end = laneEndOf(raw);
          if (end !== null) ends.set(lane, end);
        }
        fill = laneFillOf(status.fill);
      } else readError = status.reason;
      if (inbox.ok) questions = inbox.questions;
      else readError = readError ?? inbox.reason;
    }
    const viewed = await questionViews(store, run, install, r, questions, answersScopeQuestion(install) && answersScopeQuestion((deps.answerInstallOf ?? deps.installOf)(r.coordinator_session)));
    const names = [...new Set([...rows.map((l) => l.lane), ...usage.keys()])].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const tries = readLaneTries(r.checkout, r.parent_run_id, readLaneTable(r.checkout, r.parent_run_id) ?? [], ends, r.settled_at !== null);
    const lanes: LaneView[] = names.map((name) => {
      const row = rows.find((l) => l.lane === name);
      const putOff = tries.get(name);
      const u = usage.get(name);
      return {
        lane: name,
        item: row?.item ?? null,
        state: row?.state ?? (r.settled_at !== null ? "closed" : "unknown"),
        reason: row?.reason ?? null,
        pr: row?.pr ?? null,
        // Only what asks the owner: a hold that waits for another lane, or continues by itself, is no question.
        questions: viewed.filter((q) => q.lane === name && asksOwner(q)).length,
        counted_tokens: u?.counted_tokens ?? 0,
        partial: u?.partial ?? false,
        ...(putOff === undefined ? {} : { put_off: putOff }),
      };
    });
    out.push({
      lane_run: r.id,
      parent_run_id: r.parent_run_id,
      coordinator_session: r.coordinator_session,
      agent: r.agent,
      settled: r.settled_at !== null,
      coordinator_tokens: coordinatorTokens(store, r.coordinator_session),
      lane_tokens: lanes.reduce((n, l) => n + l.counted_tokens, 0),
      lanes,
      questions: viewed,
      read_error: readError,
      not_cli_login: nonCliLoginSessions(store, r.id).map((s) => ({ lane: s.lane, api_key_source: s.api_key_source })),
      last_stop: lastStop(store, r.id),
      fill,
    });
  }
  return out;
}

/**
 * The pending questions as the owner sees them: a scope hold (`scope_hold`) carries its `scope` view (the Queue tab and
 * the Lanes page read the same). `scopeAnswers`: the installs answer a held lane's question (`answersScopeQuestion`).
 */
export async function questionViews(store: Store, run: ScriptRun, install: string | undefined, r: LaneRunRow, questions: readonly LaneQuestion[], scopeAnswers: boolean): Promise<LaneQuestionView[]> {
  const viewed: LaneQuestionView[] = [];
  for (const q of questions) {
    if (q.tool_use_id === SCOPE_HOLD_ID && install !== undefined) {
      viewed.push({ ...q, scope: await scopeHoldView(store, run, install, r, q, scopeAnswers) });
      continue;
    }
    const held = readHeldAnswer(r, q);
    const by = held === undefined ? undefined : heldByOf(store, r.id, q, held).answeredBy;
    viewed.push(held === undefined ? q : { ...q, held_answer: { label: held.label, held_at: held.held_at, ...(by === undefined ? {} : { answered_by: by }) } });
  }
  return viewed;
}

/** `L1 waits for L2 (Serialize): …`: the lane a decided Serialize waits for. Pure. */
export function scopeWaitOf(q: Pick<LaneQuestion, "lane" | "question">): string | null {
  const m = /^(L[0-9]{1,2}) waits for (L[0-9]{1,2}) \(Serialize\)/.exec(q.question ?? "");
  return m !== null && m[1] === q.lane ? (m[2] as string) : null;
}

/** The headers of a held lane's question that take no answer (Loomwright 18.15.0: the coordinator continues it, or it waits for another lane). */
const SCOPE_NO_ANSWER = new Set(["scope_clear", "scope_wait"]);

/**
 * Whether an inbox entry asks the owner anything: every lane question does, and so does a held lane's question, except
 * a hold that takes no answer (`scope_clear`, or a decided Serialize waiting for another lane, `scope_wait`). Live
 * 2026-12-19, run automate-2026-12-17-202218: L6 waited for L5 after a Serialize answer, Loomwright listed the wait in
 * the inbox ("no owner question"), and Studio counted it as a question waiting. D190: nor does one whose answer
 * Loomwright keeps (`held_answer`). Pure.
 */
export function asksOwner(q: Pick<LaneQuestionView, "tool_use_id" | "lane" | "header" | "question" | "held_answer">): boolean {
  if (q.held_answer !== undefined) return false;
  if (q.tool_use_id !== SCOPE_HOLD_ID) return true;
  return !(q.header !== null && SCOPE_NO_ANSWER.has(q.header)) && scopeWaitOf(q) === null;
}

/** The gate a held lane's question answers: its header, when it takes an answer (`LP-SCOPE`, `AUT-OVERLAP`, …). Pure. */
export function scopeGateOf(q: Pick<LaneQuestion, "header" | "options">): string | null {
  return q.header !== null && !SCOPE_NO_ANSWER.has(q.header) && q.options.length > 0 ? q.header : null;
}

/** A held lane's view: its header, whether Studio can answer it, the lane a Serialize waits for, and the read-only re-check (an undecided hold only). */
async function scopeHoldView(store: Store, run: ScriptRun, install: string, r: LaneRunRow, q: LaneQuestion, scopeAnswers: boolean): Promise<ScopeHoldView> {
  const waits = scopeWaitOf(q);
  let check: string[] | null = null;
  if (waits === null) {
    try {
      check = (await laneScopeCheck(run, install, r.checkout, `${lanesRootOf(r.checkout, r.parent_run_id)}/${q.lane}`)) ?? null;
    } catch {
      check = null;
    }
  }
  const holdKey = scopeHoldKeyOf(q);
  const inApprovals = pendingLaneCards(store).some((c) => c.lane_run === r.id && c.lane === q.lane && c.tool_use_id === SCOPE_HOLD_ID && c.hold_key === holdKey);
  return { gate: q.header, answerable: scopeAnswers && waits === null && scopeGateOf(q) !== null, in_approvals: inApprovals, waits_for: waits, check };
}

/** The longest note an answer may carry to a lane (the approval card's own bound, `MAX_NOTE`). */
export const MAX_LANE_NOTE = MAX_NOTE;

/** The most parts a lane question has (an `AskUserQuestion` call asks 1 to `MAX_QUESTIONS`). */
export const MAX_LANE_PARTS = MAX_QUESTIONS;

/**
 * The owner's answer to a lane's question. `after` is not sent anywhere: a held lane's Serialize waits for the lane
 * Loomwright's own question names (18.15.0+), so it is accepted and ignored. `note` only for a relayed question (a
 * held lane's decision has no lane session to carry it): free text Loomwright records and gives the lane with the
 * answer, never the decision itself.
 */
export interface LaneAnswerInput {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  /** The first part's choice (the only one for a one-part question or a scope hold). */
  readonly label: string;
  /** S10: one choice per part, in order, for a question with several parts; `labels[0]` is `label`. */
  readonly labels?: readonly string[];
  readonly after?: string;
  readonly note?: string;
}

/** Checks the body's shape. Pure. */
export function laneAnswerInputOf(body: unknown): LaneAnswerInput | { readonly error: string } {
  const b = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (!isRunId(b.parent_run_id)) return { error: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "lane, L1 to L99" };
  if (!isToolUseId(b.tool_use_id)) return { error: "tool_use_id, the question's id" };
  const isLabel = (v: unknown): v is string => typeof v === "string" && v !== "" && v.length <= 200;
  let labels: readonly string[] | undefined;
  if (b.labels !== undefined) {
    if (!Array.isArray(b.labels) || b.labels.length < 1 || b.labels.length > MAX_LANE_PARTS || !b.labels.every(isLabel)) return { error: `labels, one of each part's options (1 to ${MAX_LANE_PARTS} parts)` };
    labels = b.labels as string[];
    if (b.label !== undefined && b.label !== labels[0]) return { error: "label, the first part's choice (labels[0]) when labels is given" };
  }
  const label = labels?.[0] ?? b.label;
  if (!isLabel(label)) return { error: "label, one of the question's options" };
  if (b.after !== undefined && !isLaneName(b.after)) return { error: "after, the lane to wait for (L1 to L99)" };
  if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > MAX_LANE_NOTE || b.note.includes("\u0000"))) return { error: `note, at most ${MAX_LANE_NOTE} characters` };
  const note = typeof b.note === "string" && b.note.trim() !== "" ? b.note : undefined;
  return {
    parent_run_id: b.parent_run_id, lane: b.lane, tool_use_id: b.tool_use_id, label,
    ...(labels === undefined ? {} : { labels }),
    ...(b.after === undefined ? {} : { after: b.after }),
    ...(note === undefined ? {} : { note }),
  };
}

export interface LaneAnswerDeps extends LaneViewDeps {
  /** The lane command env for the coordinator session (`SessionManager.laneCommandEnv`); throws when it cannot be built. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly now: () => Date;
  /** Who answers, recorded on `lane_answered`: the owner (the default, the Lanes page) or the project's Manager (D64). */
  readonly by?: string;
  /** D65: the channel the owner's answer came in on (`app` or `cli`), recorded on `lane_answered`. */
  readonly client?: string;
  /** The approval card the answer came from, when the owner (or the Manager) answered a card that mirrors this question (`./lane-card.ts`). */
  readonly approvalId?: number;
  /**
   * D90: who chose the answer, recorded on `lane_answered` as `answered_by` (`../approvals/provenance.ts`). The Manager's
   * lane path passes the Manager and its mode; absent, the owner (`by`). Also picks Loomwright's `--via` word
   * (`viaFor`): `studio` for the owner, `studio-manager` for anyone else.
   */
  readonly answeredBy?: AnsweredBy;
}

/** What a scope answer came to, for the owner: `released` (relaunched), `relaunch_not_started` (released, relaunch held or blocked), `held` (waits for another lane), `integrate` (a merge to run by hand), `deferred`, `dropped`, `done`. */
export type ScopeAnswerStatus = "released" | "relaunch_not_started" | "held" | "integrate" | "deferred" | "dropped" | "done";

/** What an owner's answer came to: a scope answer's status, or `kept` (S4: Loomwright kept a lane answer until the run's load allows the lane's relaunch). */
export type LaneAnswerStatus = ScopeAnswerStatus | "kept";

/** An answer's outcome. `line` is for the owner (plain words for a scope answer); `lines` Loomwright's own (scope answers). */
export type LaneAnswerResult =
  | { readonly ok: true; readonly line: string; readonly status?: LaneAnswerStatus; readonly lines?: readonly string[] }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly lines?: readonly string[] };

/** `lane-answer … scope_hold` names the decision it ran: `lane-answer: L6 LP-SCOPE — Extend Touches ⇒ lane-scope-decide continue`. Pure. */
export function scopeDecisionOf(lines: readonly string[]): { readonly decision: ScopeDecision; readonly after?: string } | undefined {
  for (const l of lines) {
    const m = /^lane-answer: L[0-9]{1,2} \S+ — .* ⇒ lane-scope-decide (continue|serialize|defer|drop|revise)(?: --after (L[0-9]{1,2}))?\s*$/.exec(l);
    if (m !== null) return { decision: m[1] as ScopeDecision, ...(m[2] === undefined ? {} : { after: m[2] }) };
  }
  return undefined;
}

/**
 * What `lane-answer … scope_hold` came to, in the owner's words: its own refusal or BLOCKED, else the decision it ran
 * and `lane-scope-decide`'s lines after it. Every line is Loomwright's (data). Pure.
 */
export function scopeOutcome(lane: string, decision: ScopeDecision | undefined, after: string | undefined, code: number | null, lines: readonly string[]): LaneAnswerResult {
  const find = (re: RegExp): string | undefined => lines.find((l) => re.test(l));
  if (code === null) return { ok: false, error: "lane_scope_failed", message: `Loomwright's lane-answer did not finish for ${lane}; read the lane again before answering again.`, lines };
  if (code === 3 || find(/^(?:automate-lanes: )?lane-(?:answer|scope-decide): BLOCKED/) !== undefined)
    return { ok: false, error: "lane_scope_blocked", message: `Loomwright needs this run's own command to relaunch ${lane}, and Studio has none recorded for it, so nothing changed.`, lines };
  if (code !== 0) {
    const refused = find(/^(?:automate-lanes: )?lane-(?:answer|scope-decide): refused — /);
    const why = refused?.replace(/^(?:automate-lanes: )?lane-(?:answer|scope-decide): refused — (?:L[0-9]{1,2} — )?/, "") ?? lines[lines.length - 1] ?? "no reason given";
    return { ok: false, error: "lane_scope_refused", message: `Loomwright didn't change ${lane}: ${why}`, lines };
  }
  if (find(/^lane-scope-decide: held — /) !== undefined)
    return { ok: true, status: "held", line: `${lane} waits for ${after ?? "the other lane"}. Loomwright brings its work into ${lane} once ${after ?? "it"} is ready for release.`, lines };
  if (find(/^lane-scope-decide: integrate — /) !== undefined)
    return { ok: true, status: "integrate", line: `${lane} stays held. ${after ?? "The other lane"}'s pull request is fetched into ${lane}; merge it there with the git command below (a conflict is yours to resolve).`, lines };
  const relaunch = find(/^lane-scope-decide: relaunch — /);
  if (find(/^lane-scope-decide: released /) !== undefined) {
    if (relaunch !== undefined && /\b(HELD|BLOCKED)\b/.test(relaunch))
      return { ok: true, status: "relaunch_not_started", line: `${lane} is released, but Loomwright did not relaunch it yet: ${relaunch.replace(/^lane-scope-decide: relaunch — /, "")}`, lines };
    const how = decision === "revise" ? " to plan its item again" : decision === "serialize" ? ` with ${after ?? "the other lane"}'s work merged in` : "";
    return { ok: true, status: "released", line: `${lane} is released and relaunched${how}.`, lines };
  }
  if (find(/^lane-scope-decide: deferred /) !== undefined)
    return { ok: true, status: "deferred", line: `${lane} was set aside: its item stays open for a later lane, the lane is removed and its work kept in salvage.`, lines };
  if (find(/^lane-scope-decide: dropped /) !== undefined)
    return { ok: true, status: "dropped", line: `${lane} is stopped: its item is checked off as skipped, the lane is removed and its work kept in salvage.`, lines };
  return { ok: true, status: "done", line: lines[lines.length - 1] ?? `Loomwright answered ${lane}.`, lines };
}

/**
 * Answer a lane's pending question with one of its own labels: the run is linked in `checkout`, the lane and question
 * are pending in Loomwright's inbox now, and the label is one of the question's options (Loomwright checks it again).
 * A scope hold (`scope_hold`) is answered with `lane-answer … scope_hold` (18.15.0+), which decides it itself. Answers `{ok, line}` or an error code.
 */
export async function answerLane(store: Store, checkout: string, input: LaneAnswerInput, deps: LaneAnswerDeps): Promise<LaneAnswerResult> {
  const r = store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const install = deps.installOf(r.coordinator_session);
  if (install === undefined) return { ok: false, error: "loomwright_unavailable", message: "the coordinator session's Loomwright install is not recorded" };
  const run = deps.run ?? runScript;
  const inbox = await laneInbox(run, install, r.checkout, r.parent_run_id);
  if (!inbox.ok) return { ok: false, error: "lane_inbox_unreadable", message: inbox.reason };
  const q = inbox.questions.find((x) => x.lane === input.lane && x.tool_use_id === input.tool_use_id);
  if (q === undefined) return { ok: false, error: "question_not_pending", message: `${input.lane} has no pending question ${input.tool_use_id}` };
  if (q.tool_use_id === SCOPE_HOLD_ID) {
    // A scope decision has no lane session to carry a note (Loomwright drops it), so a note would be lost without the owner knowing: refused instead.
    if (input.note !== undefined) return { ok: false, error: "invalid_input", message: "a held lane's decision takes no note" };
    if (input.labels !== undefined && input.labels.length !== 1) return { ok: false, error: "invalid_input", message: "a held lane's decision is one choice" };
    return answerScopeHold(store, r, install, q, input, deps);
  }
  // D190: Loomwright keeps one answer per lane, and a later one replaces it. Only the owner, answering by hand, may
  // replace a kept answer or one being sent now; anyone else's would silently undo a choice already made.
  if (!answersByHand(deps)) {
    if (answerInFlight(store, r.id, q.lane, q.tool_use_id)) return { ok: false, error: ANSWER_HELD, message: `an answer to ${q.lane}'s question is being sent now` };
    const held = readHeldAnswer(r, q);
    if (held !== undefined) return { ok: false, error: ANSWER_HELD, message: heldAnswerText(q.lane, held.label) };
  }
  // S10: one choice per part, each one of its own part's options; Loomwright checks it again.
  const labels = input.labels ?? [input.label];
  if (labels.length !== q.parts.length) {
    return { ok: false, error: "parts_mismatch", message: q.parts.length === 1 ? "This question has one part. Choose one option." : `This question has ${q.parts.length} parts. Choose one option for each part.` };
  }
  // D152: a multi-select part takes several of its labels in one value, comma-joined as Loomwright's lane-answer reads it.
  const sent: string[] = [];
  for (const [i, l] of labels.entries()) {
    const part = q.parts[i];
    const options = part?.options ?? [];
    const picked = part?.multiSelect === true ? pickOptions(options, l, true) : options.includes(l) ? { labels: [l] } : { error: "not_an_option" as const };
    if ("error" in picked || picked.labels.some((x) => !options.includes(x))) {
      return { ok: false, error: "invalid_label", message: q.parts.length === 1 ? "the answer must be one of the question's own options" : "each answer must be one of its own part's options" };
    }
    sent.push(joinPicks(picked.labels));
    // D152: Loomwright reads a Fix selected's drafts from the note, as their numbers alone; without them the lane asks
    // again (live: card #243, then #244). Every path checks it here: the Lanes tab, a card's delivery, the Manager.
    if (picksFindings(part?.header ?? null, l)) {
      const checked = checkFindings(part?.question ?? "", undefined, input.note);
      if ("error" in checked) return { ok: false, error: checked.error, message: `${checked.message}. On the Lanes tab, write the numbers alone as the note (for example 1, 3).` };
    }
    // D215: Loomwright records a waiver only with a note, and asks again without one (live: card #373, then #374).
    if (waiverNeedsNote(part?.header ?? null, l, input.note)) return { ok: false, error: "waiver_note_required", message: waiverNoteMessage(l) };
  }
  // D158: AUT-OPTOUT is the owner's alone. Anyone else (the Manager, a card it decided, a standing answer) is refused
  // here, before Loomwright runs; the owner's answer names itself (`--answered-by owner`), which Loomwright requires.
  const optout = optoutAnswerOf(q, sent);
  if (optout !== undefined) {
    const refused = optoutRefusal(install, deps);
    if (refused !== undefined) return refused;
  }
  let env: NodeJS.ProcessEnv;
  try {
    env = deps.envOf(r.coordinator_session);
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: err instanceof Error ? err.message.split("\n")[0] ?? "unavailable" : "unavailable" };
  }
  const laneDir = `${lanesRootOf(r.checkout, r.parent_run_id)}/${input.lane}`;
  // Loomwright writes the lane's answer file before its `lane-answer` returns (the relaunch takes seconds more), so an
  // inbox pass in between would close the question's cards as answered outside Studio. Marked until the record below.
  const flight = answersInFlight(store);
  const key = inFlightKey(r.id, input.lane, input.tool_use_id);
  flight.set(key, (flight.get(key) ?? 0) + 1);
  const chooser = chooserOf(store, deps);
  const who = optout === undefined ? answeredByFlag(install, chooser, false) : OWNER_ANSWERED_BY.role;
  let answered: Awaited<ReturnType<typeof laneAnswer>>;
  try {
    answered = await laneAnswer(run, install, r.checkout, laneDir, input.tool_use_id, sent, r.owner_command, env, input.note, viaFor(deps.by), who);
  } finally {
    const n = (flight.get(key) ?? 1) - 1;
    if (n > 0) flight.set(key, n);
    else flight.delete(key);
  }
  appendEvent(
    store,
    "lane_answered",
    { sessionId: r.coordinator_session, taskId: null },
    {
      by: deps.by ?? "owner", ...(deps.client === undefined ? {} : { client: deps.client }), ...(deps.approvalId === undefined ? {} : { approval_id: deps.approvalId }),
      ...(chooser === undefined ? {} : { answered_by: chooser }), via: viaFor(deps.by),
      lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane, tool_use_id: input.tool_use_id, label: labels.join(" / "),
      ...(labels.length > 1 ? { labels } : {}),
      ...(input.note === undefined ? {} : { note: input.note }), ok: answered.ok, ...(answered.kept ? { kept: true } : {}), line: answered.line,
    },
    deps.now().toISOString(),
  );
  // D158: the owner's AUT-OPTOUT relaunch, which Loomwright's lane-answer ran itself (the opt-out in that child only),
  // is recorded for the Lanes page, as D156's manual relaunch is. A kept one relaunches when Loomwright delivers it.
  if (optout?.relaunch === true && (answered.ok || answered.kept)) {
    appendEvent(
      store,
      LANE_GUARD_OFF_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), ...(deps.approvalId === undefined ? {} : { approval_id: deps.approvalId }),
        lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane, form: OPTOUT_ANSWER_FORM, tool_use_id: input.tool_use_id, ok: true,
        ...(answered.kept ? { kept: true } : {}), line: answered.line,
      },
      deps.now().toISOString(),
    );
  }
  // S4: a kept answer is not a refusal. The question stays pending in Loomwright's inbox (so `ok` stays false on the
  // record) until the coordinator's poll delivers it; the coordinator wake starts that poll (`./coordinator-wake.ts`).
  if (answered.kept) {
    // D190: the question is answered: its card is decided now, and the inbox pass follows the answer from here.
    try {
      const held = readHeldAnswer(r, q);
      if (held !== undefined) noteHeldAnswer(store, r, q, held, heldByOf(store, r.id, q, held), deps.now().toISOString());
    } catch {
      // The inbox pass reads the kept answer again and notes it then.
    }
    return { ok: true, status: "kept", line: `Loomwright kept ${answersByHand(deps) ? "your" : "the"} answer for ${input.lane}. It relaunches the lane once the run's load allows; nothing else to do. (${answered.line})`.slice(0, 600) };
  }
  return answered.ok ? { ok: true, line: answered.line } : { ok: false, error: "lane_answer_refused", message: answered.line || "Loomwright's lane-answer did not succeed" };
}

/**
 * D158: whether lane question `q` asks AUT-OPTOUT on any part, and whether the answer `sent` (one label per part) picks
 * its relaunch, read off Loomwright's fixed option id (`option_ids`), never the label text. `undefined`: no such part. Pure.
 */
export function optoutAnswerOf(q: Pick<LaneQuestion, "parts">, sent: readonly string[]): { readonly part: number; readonly relaunch: boolean } | undefined {
  const part = q.parts.findIndex((p) => isOptoutGate(p.header));
  if (part < 0) return undefined;
  const p = q.parts[part] as LaneQuestion["parts"][number];
  const at = p.options.indexOf(sent[part] ?? "");
  return { part, relaunch: at >= 0 && p.optionIds?.[at] === OPTOUT_RELAUNCH_ID };
}

/** D190: the refusal of an answer to a lane question that already has one on its way (kept by Loomwright, or being sent). */
export const ANSWER_HELD = "answer_held";

/** D190: what an automatic path is told when it answers, or escalates, a question whose answer Loomwright keeps. Pure. */
export function heldAnswerText(lane: string, label: string): string {
  return `${lane}'s question is already answered ("${label}"): Loomwright keeps that answer and hands it to the lane when it can start it again. Only the owner can change it`;
}

/** D330: who chose this answer, as Studio knows it: recorded on `lane_answered` and told to Loomwright. `undefined`: nobody Studio can name. */
function chooserOf(store: Store, deps: Pick<LaneAnswerDeps, "by" | "answeredBy">): AnsweredBy | undefined {
  return deps.answeredBy ?? answeredByName(store, deps.by ?? "owner");
}

/**
 * D330: the `--answered-by` value for an answer `chooser` chose, or `undefined` for no flag. From 19.5.3 it goes with every
 * answer, `owner` for the owner's own. Before, a held lane's (`scope`) takes it from 18.28.0, where no flag means the owner,
 * and an ordinary question refuses it.
 */
function answeredByFlag(install: string, chooser: AnsweredBy | undefined, scope: boolean): string | undefined {
  const version = installedVersionAt(install);
  if (versionAtLeast(version, ANSWERED_BY_ALL_MIN_VERSION)) return chooser?.role === "owner" ? OWNER_ANSWERED_BY.role : answeredByWords(chooser);
  return scope && versionAtLeast(version, ANSWERED_BY_MIN_VERSION) ? answeredByWords(chooser) : undefined;
}

/** Whether the owner answers by hand (the Lanes tab, a card): not the Manager, an agent, or a standing answer (D120). Pure. */
function answersByHand(deps: Pick<LaneAnswerDeps, "by" | "answeredBy">): boolean {
  return (deps.by === undefined || deps.by === "owner") && (deps.answeredBy === undefined || (deps.answeredBy.role === OWNER_ANSWERED_BY.role && deps.answeredBy.standing === undefined));
}

/**
 * D190: who sent the answer Loomwright keeps for question `q`: Studio's last record of an answer to it, when it is the
 * same answer. Another label is an answer Studio did not see (Loomwright's own CLI), so nobody is named.
 */
function heldByOf(store: Store, laneRun: number, q: LaneQuestionRef, held: HeldAnswer): HeldBy {
  const before = answeredBefore(store, laneRun, q.lane, q.tool_use_id, { kept: true, relayed: true });
  const plain = (t: string): string => t.replace(/[\s,]+/g, " ").trim();
  if (before === undefined || (before.label !== null && plain(before.label) !== plain(held.label))) return { by: null };
  return { by: before.by, ...(before.answeredBy === undefined ? {} : { answeredBy: before.answeredBy }) };
}

/** D158: why an answer to AUT-OPTOUT can't be sent: it is not the owner's, or the install predates the gate. Reads only. */
function optoutRefusal(install: string, deps: Pick<LaneAnswerDeps, "by" | "answeredBy">): LaneAnswerResult | undefined {
  if (!answersByHand(deps)) return { ok: false, error: "owner_only_gate", message: `${OPTOUT_GATE} is yours alone: whether a lane runs with the test-integrity guard off is never answered for you. Answer it on the Lanes tab or its card.` };
  if (!versionAtLeast(installedVersionAt(install), OPTOUT_GATE_MIN_VERSION)) {
    return { ok: false, error: "needs_loomwright", message: `Answering ${OPTOUT_GATE} in Studio needs Loomwright ${OPTOUT_GATE_MIN_VERSION} or later, and this run's coordinator runs ${installedVersionAt(install) ?? "a version Studio can't read"}.` };
  }
  return undefined;
}

/**
 * The owner's answer to a held lane: `lane-answer <lane_dir> scope_hold` with one of the question's own labels, from
 * the coordinator's install, which must be `SCOPE_QUESTION_MIN_VERSION` or later (an older one has no such answer, and
 * the kernel never runs `lane-scope-decide` in its place). Loomwright rebuilds the question, checks the label again
 * and runs the decision the label names; the kernel reads which one from its line.
 */
async function answerScopeHold(store: Store, r: LaneRunRow, install: string, q: LaneQuestion, input: LaneAnswerInput, deps: LaneAnswerDeps): Promise<LaneAnswerResult> {
  if (!answersScopeQuestion(install)) {
    const v = installedVersionAt(install);
    return { ok: false, error: "needs_loomwright", message: `Deciding a held lane in Studio needs Loomwright ${SCOPE_QUESTION_MIN_VERSION} or later, and this run's coordinator runs ${v ?? "a version Studio can't read"}. Update Loomwright, or decide it with Loomwright.` };
  }
  if (scopeGateOf(q) === null) return { ok: false, error: "no_owner_decision", message: `${q.lane} is held, but Loomwright asks no owner decision for it now (${q.header ?? "no header"})` };
  if (!q.options.includes(input.label)) return { ok: false, error: "invalid_label", message: "the answer must be one of the question's own options" };
  let env: NodeJS.ProcessEnv;
  try {
    env = deps.envOf(r.coordinator_session);
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: err instanceof Error ? err.message.split("\n")[0] ?? "unavailable" : "unavailable" };
  }
  const run = deps.run ?? runScript;
  const laneDir = `${lanesRootOf(r.checkout, r.parent_run_id)}/${q.lane}`;
  // D117: who chose goes to Loomwright too, so its run-file line never reads "owner answered" for the Manager's answer.
  const chooser = chooserOf(store, deps);
  const answered = await laneScopeAnswer(run, install, r.checkout, laneDir, input.label, r.owner_command, env, viaFor(deps.by), answeredByFlag(install, chooser, true));
  const ran = scopeDecisionOf(answered.lines);
  const outcome = scopeOutcome(q.lane, ran?.decision, ran?.after, answered.code, answered.lines);
  appendEvent(
    store,
    "lane_answered",
    { sessionId: r.coordinator_session, taskId: null },
    {
      by: deps.by ?? "owner", ...(deps.client === undefined ? {} : { client: deps.client }), ...(deps.approvalId === undefined ? {} : { approval_id: deps.approvalId }),
      ...(chooser === undefined ? {} : { answered_by: chooser }),
      lane_run: r.id, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: input.label,
      via: "lane-answer", gate: q.header, decision: ran?.decision ?? null, after: ran?.after ?? null, asked_at: q.asked_at, code: answered.code, ok: outcome.ok,
      line: (answered.lines[answered.lines.length - 1] ?? "").slice(0, 300),
    },
    deps.now().toISOString(),
  );
  return outcome;
}

/** The recorded install path of session `id`, read from the store, as the view's `installOf`. */
export function installOfSession(store: Store, id: number): string | undefined {
  const path = store.prepare<[number], string | null>("SELECT loomwright_path FROM sessions WHERE id = ?").pluck().get(id);
  if (typeof path !== "string") return undefined;
  try {
    return readSessionLoomwright(path).installPath;
  } catch {
    return undefined;
  }
}

/**
 * The install a lane read (`lane-status`, `--inbox`) runs Loomwright from: the one active now, resolved once per call,
 * so a read right after an update uses the new install. The coordinator session's recorded install (`installOfSession`)
 * is a fallback only when the active one can't be resolved. Seen 2026-12-09: 18.12.0 installed at 19:13Z, and the
 * kernel went on spawning 18.11.11's `lane-status` until the next coordinator session recorded 18.12.0 (19:14Z).
 * Lane writes (answer, stop) keep the session's install: they speak the protocol the running lane was launched with.
 */
export function laneReadInstallOf(store: Store, activeInstall: () => string): (sessionId: number) => string | undefined {
  let active: string | undefined | null = null;
  return (id) => {
    if (active === null) {
      try {
        active = activeInstall();
      } catch {
        active = undefined;
      }
    }
    return active ?? installOfSession(store, id);
  };
}

/**
 * The last answer to lane question `toolUseId` of `lane` in linked run `laneRun` that Studio sent and Loomwright accepted
 * (`lane_answered` with `ok`; with `kept`, also one Loomwright kept for later): who sent it (the owner on the Lanes tab, a
 * card, or the Manager) and its label. `undefined` when Studio sent none. The one reader of this, for the card's delivery
 * (`./lane-card.ts`) and for a card closed as answered elsewhere (item 11).
 */
export function answeredBefore(
  store: Store,
  laneRun: number,
  lane: string,
  toolUseId: string,
  opts: { readonly kept?: boolean; readonly relayed?: boolean } = {},
): { readonly by: string | null; readonly label: string | null; readonly answeredBy?: AnsweredBy } | undefined {
  // D90 (`relayed`): a kernel session's own `lane-answer` call (`LANE_ANSWER_RELAYED_EVENT`, the session gate) also
  // counts, for the card close only: Loomwright's answer file is then the proof it was taken.
  const p = store
    .prepare<[number, string, string, number, number], string>(
      `SELECT payload_json FROM events WHERE kind IN ('lane_answered', '${LANE_ANSWER_RELAYED_EVENT}') AND json_extract(payload_json, '$.lane_run') = ?
         AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
         AND ((kind = 'lane_answered' AND (json_extract(payload_json, '$.ok') = 1 OR (? = 1 AND json_extract(payload_json, '$.kept') = 1)))
              OR (? = 1 AND kind = '${LANE_ANSWER_RELAYED_EVENT}')) ORDER BY id DESC LIMIT 1`,
    )
    .pluck()
    .get(laneRun, lane, toolUseId, opts.kept === true ? 1 : 0, opts.relayed === true ? 1 : 0);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { by?: unknown; label?: unknown; answered_by?: unknown; mode?: unknown; session?: unknown };
  const by = typeof e.by === "string" ? e.by : null;
  const answeredBy = answeredByOf(e.answered_by) ?? answeredByName(store, by, managerModeOf(e.mode));
  return { by, label: typeof e.label === "string" ? e.label : null, ...(answeredBy === undefined ? {} : { answeredBy }) };
}

/**
 * D90: the event the session gate appends when it lets a kernel session run Loomwright's `lane-answer` itself (a run
 * session relaying an answer, as coordinator 551 did on 2026-12-13): who ran it, so the card it closes is not read as
 * answered outside Studio. It records the call, not Loomwright's acceptance.
 */
export const LANE_ANSWER_RELAYED_EVENT = "lane_answer_relayed";

/**
 * D140: the event the question hold records with a run session's card, naming the lane question each of its questions
 * relays (`../automate/lane-twin.ts` `relabelLaneCopies` `relays`): `{approval_id, questions, relays: [{question,
 * lane_run, lane, tool_use_id, part?, hold_key?}]}`. Read when its lanes settle (`withdrawSettledRelays`).
 */
export const OWNER_QUESTION_RELAYS_EVENT = "owner_question_relays";

/** The event that records a lane question's notification: one per run, lane and question id, ever. */
export const LANE_QUESTION_NOTIFIED_EVENT = "lane_question_notified";
/** The notification source of a lane question. */
export const LANE_QUESTION_SOURCE = "kernel:lane-question";

/** The questions of linked run `r` the kernel notified (`lane_question_notified`), as data. */
export type NotifiedPart = { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] };
export function notifiedQuestions(
  store: Store,
  r: Pick<LaneRunRow, "id">,
): (NotifiedPart & { readonly lane: string; readonly tool_use_id: string; readonly notified_at: string; readonly parts?: readonly NotifiedPart[] })[] {
  const rows = store
    .prepare<[string, number], { at: string; payload_json: string }>(`SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id`)
    .all(LANE_QUESTION_NOTIFIED_EVENT, r.id);
  const out: (NotifiedPart & { lane: string; tool_use_id: string; notified_at: string; parts?: NotifiedPart[] })[] = [];
  const partOf = (e: Record<string, unknown>): NotifiedPart => ({
    header: typeof e.header === "string" ? e.header : null,
    question: typeof e.question === "string" ? e.question : null,
    options: Array.isArray(e.options) ? e.options.filter((o): o is string => typeof o === "string") : [],
  });
  for (const row of rows) {
    const e = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (typeof e.lane !== "string" || typeof e.tool_use_id !== "string" || e.tool_use_id.startsWith(SCOPE_HOLD_ID)) continue;
    // S10: a several-part question's notified record carries every part.
    const parts = Array.isArray(e.parts) ? e.parts.filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null).map(partOf) : undefined;
    out.push({ lane: e.lane, tool_use_id: e.tool_use_id, notified_at: row.at, ...partOf(e), ...(parts === undefined ? {} : { parts }) });
  }
  return out;
}

/**
 * Whether the question `toolUseId` of `lane` in linked run `laneRun` was already notified, by any coordinator session
 * of the run: a resume's session becomes the coordinator (`lane_runs.coordinator_session`), and before S5 the read was
 * keyed by it, so every resume notified each still-pending question again (seen live: L3-NEXT three times).
 */
function questionNotified(store: Store, run: LaneRunRow, lane: string, toolUseId: string): boolean {
  return (
    store
      .prepare<[string, number, string, string], number>(
        `SELECT 1 FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ?
           AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ? LIMIT 1`,
      )
      .pluck()
      .get(LANE_QUESTION_NOTIFIED_EVENT, run.id, lane, toolUseId) !== undefined
  );
}

/**
 * Where a lane question's card sends its answer (S5): the linked run, the lane and the question. `hold_key` only for a
 * held lane's card (`scopeHoldKeyOf`): its `tool_use_id` is always `scope_hold`, so the hold it asks about is named too.
 */
export interface LaneCardTarget {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly hold_key?: string;
}

/** Whether inbox entry `q` is the question card target `c` asks: the same lane and id, and for a held lane the same hold. Pure. */
export function cardAsks(c: Pick<LaneCardTarget, "lane" | "tool_use_id" | "hold_key">, q: LaneQuestion): boolean {
  return q.lane === c.lane && q.tool_use_id === c.tool_use_id && (q.tool_use_id !== SCOPE_HOLD_ID || c.hold_key === scopeHoldKeyOf(q));
}

/** What a lane's card shows as the header of a question that has none. */
export const NO_HEADER_LABEL = "Lane question";

/**
 * The card the kernel holds for lane question `q` of run `r`: `undefined` when no card can ask it (a shape an
 * owner-question card can't hold: fewer than 2 or more than 4 options, a repeated label). A held lane (`scope_hold`)
 * has one only when `scopeAnswers` (its installs answer it, `answersScopeQuestion`) and its question takes an answer;
 * its card names the hold (`hold_key`). Pure.
 */
export function laneCardPayload(r: Pick<LaneRunRow, "id" | "parent_run_id">, q: LaneQuestion, scopeAnswers = false, introduced?: IntroducedFacts): Record<string, unknown> | undefined {
  const scope = q.tool_use_id === SCOPE_HOLD_ID;
  if (scope && (!scopeAnswers || scopeWaitOf(q) !== null || scopeGateOf(q) === null)) return undefined;
  // S10: every part is its own question on the card, in order; the card's answers go back as one `lane-answer`.
  const clip = (t: string): string => (t.length > MAX_QUESTION_TEXT ? `${t.slice(0, MAX_QUESTION_TEXT - 1)}…` : t);
  const questions = q.parts.map((p) => ({ question: clip(p.question ?? `Lane ${q.lane} asks a question with no text. Read it on the Lanes tab.`), header: p.header ?? NO_HEADER_LABEL, multiSelect: p.multiSelect === true, options: p.options.map((label) => ({ label, description: "" })) }));
  const checked = parseOwnerQuestions({ questions });
  if ("error" in checked) return undefined;
  const target: LaneCardTarget = { lane_run: r.id, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, ...(scope ? { hold_key: scopeHoldKeyOf(q) } : {}) };
  // An AUT-DISMISS question's "introduced by this PR" fact (`./dismiss-introduced.ts`), beside the question
  // text, which stays as Loomwright wrote it (the mirror rule matches on it).
  return { ...questionPayload(checked.questions), source: LANE_QUESTION_CARD_SOURCE, ...target, ...(introduced === undefined ? {} : { [INTRODUCED_FIELD]: introduced }) };
}

/** The lane target of a lane question card's payload, or `undefined` for any other payload. Pure. */
export function laneCardTargetOf(payload: unknown): LaneCardTarget | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  if (p.source !== LANE_QUESTION_CARD_SOURCE || typeof p.lane_run !== "number" || !isRunId(p.parent_run_id) || !isLaneName(p.lane) || !isToolUseId(p.tool_use_id)) return undefined;
  if (p.tool_use_id === SCOPE_HOLD_ID && typeof p.hold_key !== "string") return undefined;
  return { lane_run: p.lane_run, parent_run_id: p.parent_run_id, lane: p.lane, tool_use_id: p.tool_use_id, ...(typeof p.hold_key === "string" ? { hold_key: p.hold_key } : {}) };
}

/** Every lane question card the kernel holds (S5), any status, oldest first. */
export function laneCardsOf(store: Store): ({ readonly approval_id: number } & LaneCardTarget)[] {
  const rows = store
    .prepare<[string], { id: number; payload_json: string }>(
      `SELECT id, payload_json FROM approvals WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ? ORDER BY id`,
    )
    .all(LANE_QUESTION_CARD_SOURCE);
  const out: ({ approval_id: number } & LaneCardTarget)[] = [];
  for (const row of rows) {
    const t = laneCardTargetOf(JSON.parse(row.payload_json) as unknown);
    if (t !== undefined) out.push({ approval_id: row.id, ...t });
  }
  return out;
}

/** The pending lane question cards (S5), with their target. */
function pendingLaneCards(store: Store): ({ readonly approval_id: number } & LaneCardTarget)[] {
  const pending = new Set(store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'pending' AND requesting_session IS NULL").pluck().all());
  return laneCardsOf(store).filter((c) => pending.has(c.approval_id));
}

/** Whether lane question `toolUseId` of `lane` in linked run `laneRun` already has its card (any status); a held lane's, for hold `holdKey`. */
function laneCardExists(store: Store, laneRun: number, lane: string, toolUseId: string, holdKey?: string): boolean {
  return (
    store
      .prepare<[string, number, string, string, string | null, string | null], number>(
        `SELECT 1 FROM approvals WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = ?
           AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
           AND (? IS NULL OR json_extract(payload_json, '$.hold_key') = ?) LIMIT 1`,
      )
      .pluck()
      .get(LANE_QUESTION_CARD_SOURCE, laneRun, lane, toolUseId, holdKey ?? null, holdKey ?? null) !== undefined
  );
}

/**
 * D153: the event that records a pending lane card brought up to the shape `laneCardPayload` builds now for its question
 * (`refreshLaneCard`). Its `approval_` prefix makes the app refetch Approvals, as for any card change.
 */
export const LANE_CARD_REFRESHED_EVENT = "approval_refreshed";

/** The pending lane card rows asking lane question (`laneRun`, `lane`, `toolUseId`): one, by the dedupe key. Not a held lane's. */
function pendingLaneCardRows(store: Store, laneRun: number, lane: string, toolUseId: string): { readonly id: number; readonly action: string; readonly payload_json: string }[] {
  return store
    .prepare<[string, number, string, string], { id: number; action: string; payload_json: string }>(
      `SELECT id, action, payload_json FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.source') = ? AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ?
         AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id`,
    )
    .all(LANE_QUESTION_CARD_SOURCE, laneRun, lane, toolUseId);
}

/**
 * D153: the questions of the pending card asking lane question (`laneRun`, `lane`, `toolUseId`), as the card shows them
 * now, or `undefined` with none. The Manager's lane wake reads a part's multi-select mark here first: a question notified
 * before D152 has no mark on its `lane_question_notified` event, while its card is refreshed to the lane's own shape.
 */
export function pendingLaneCardQuestions(store: Store, laneRun: number, lane: string, toolUseId: string): readonly OwnerQuestion[] | undefined {
  if (toolUseId === SCOPE_HOLD_ID) return undefined;
  const [row] = pendingLaneCardRows(store, laneRun, lane, toolUseId);
  return row === undefined ? undefined : ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
}

/**
 * D153: bring the pending card of lane question `q` up to `fresh`, the payload `laneCardPayload` builds for it now, when
 * the questions it stores differ (a multi-select mark, an option, a text): live card #244 was raised before D152 with
 * `multiSelect: false` and kept it, so the owner could tick one of the three fixes lane L3 asked for. Updated in place,
 * so its id, its dedupe key, its lane target, the notification and events that name it, and an owner hold on it (D90)
 * all stay; only `questions` (and the action, from the header) change, and every other stored field is kept. One
 * `approval_refreshed` event records the questions it had. A decided card is never touched (`status = 'pending'` guard),
 * nor a held lane's (its card is withdrawn when its hold changes), nor one Studio is answering now. Returns how many it
 * refreshed. Called in the inbox pass's transaction.
 */
function refreshLaneCard(store: Store, r: Pick<LaneRunRow, "id" | "parent_run_id">, q: LaneQuestion, fresh: Record<string, unknown>, at: string): number {
  if (q.tool_use_id === SCOPE_HOLD_ID || answerInFlight(store, r.id, q.lane, q.tool_use_id)) return 0;
  const want = canonicalJson(fresh.questions);
  let n = 0;
  for (const row of pendingLaneCardRows(store, r.id, q.lane, q.tool_use_id)) {
    const stored = JSON.parse(row.payload_json) as Record<string, unknown>;
    if (canonicalJson(stored.questions) === want) continue;
    const action = `Lane ${q.lane} asks: ${q.header ?? "a question"}`.slice(0, 200);
    const changed = store
      .prepare("UPDATE approvals SET payload_json = ?, action = ? WHERE id = ? AND status = 'pending'")
      .run(canonicalJson({ ...stored, questions: fresh.questions }), action, row.id).changes;
    if (changed !== 1) continue;
    appendEvent(
      store,
      LANE_CARD_REFRESHED_EVENT,
      { sessionId: null, taskId: null },
      { id: row.id, action, reason: "lane_question_reshaped", lane_run: r.id, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, before: stored.questions ?? null },
      at,
    );
    n += 1;
  }
  return n;
}

/** The notification's text for question `q` of `run`. Every part from Loomwright is untrusted text, shown, never run. */
export function laneQuestionNotice(run: Pick<LaneRunRow, "parent_run_id">, q: LaneQuestion, card = false): { readonly title: string; readonly body: string } {
  if (q.tool_use_id === SCOPE_HOLD_ID) {
    const opts = q.options.length > 0 ? q.options.join(", ") : "an answer";
    const why = q.header === "LP-SCOPE" ? "it plans files outside its item's Touches" : q.header === "AUT-OVERLAP" ? "it may share files with another lane" : `Loomwright asks ${q.header ?? "a decision"}`;
    const where = card ? "in Approvals, or on the Loomwright page, Queue tab" : "on the Loomwright page, Queue tab";
    return {
      title: `Lane ${q.lane} is held: ${why}`.slice(0, MAX_NOTIFICATION_TITLE),
      body: [
        `${q.lane} of run ${run.parent_run_id} saved its plan and is held before it writes code.`,
        q.question ?? "",
        `Choose ${opts} ${where}. The lane waits until you do.`,
      ].filter((l) => l !== "").join("\n").slice(0, MAX_NOTIFICATION_BODY),
    };
  }
  const title = `Lane ${q.lane} asks: ${q.header ?? "a question"}${q.parts.length > 1 ? ` (${q.parts.length} parts)` : ""}`.slice(0, MAX_NOTIFICATION_TITLE);
  const lines = [
    ...q.parts.flatMap((p, i) => [
      `${q.parts.length > 1 ? `${i + 1}. ` : ""}${p.question ?? "(Loomwright recorded no question text.)"}`,
      p.options.length > 0 ? `Options: ${p.options.join(" / ")}` : "",
    ]),
    card
      ? `Answer it in Approvals, or on the Loomwright page, Queue tab, lane ${q.lane} of run ${run.parent_run_id}. The lane waits until you do.`
      : `Answer it on the Loomwright page, Queue tab, lane ${q.lane} of run ${run.parent_run_id}. The lane waits until you do.`,
  ].filter((l) => l !== "");
  return { title, body: lines.join("\n").slice(0, MAX_NOTIFICATION_BODY) };
}

/**
 * The lane questions this kernel is answering now, per store: `answerLane` marks one from before Loomwright's
 * `lane-answer` runs until its `lane_answered` record (a count, as two answers to one question may overlap). The inbox
 * pass leaves those questions' cards for its next pass, which then reads who answered them in Studio. In memory only: a
 * kernel stopped mid-answer loses the mark, and the next pass closes the cards from Loomwright's answer file alone.
 */
const inFlight = new WeakMap<Store, Map<string, number>>();
function answersInFlight(store: Store): Map<string, number> {
  let m = inFlight.get(store);
  if (m === undefined) {
    m = new Map();
    inFlight.set(store, m);
  }
  return m;
}
function inFlightKey(laneRun: number, lane: string, toolUseId: string): string {
  return `${laneRun}\u0000${lane}\u0000${toolUseId}`;
}
/** Whether `answerLane` is answering question `toolUseId` of `lane` in linked run `laneRun` now. */
function answerInFlight(store: Store, laneRun: number, lane: string, toolUseId: string): boolean {
  return answersInFlight(store).has(inFlightKey(laneRun, lane, toolUseId));
}

/** `iso` as epoch milliseconds, or `undefined` when it is not a time. Pure. */
function timeOf(iso: string | null | undefined): number | undefined {
  if (typeof iso !== "string") return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

/**
 * When lane question `toolUseId` was answered: Loomwright's answer file `at`, else the time Studio recorded its own
 * answer (`lane_answered`), else `undefined` (unknown).
 */
function answeredAtOf(store: Store, laneRun: number, lane: string, toolUseId: string, fileAt: string | null): string | undefined {
  if (timeOf(fileAt) !== undefined) return fileAt as string;
  const at = store
    .prepare<[number, string, string], string>(
      `SELECT at FROM events WHERE kind = 'lane_answered' AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.lane') = ?
         AND json_extract(payload_json, '$.tool_use_id') = ? ORDER BY id LIMIT 1`,
    )
    .pluck()
    .get(laneRun, lane, toolUseId);
  return at ?? undefined;
}

/**
 * Whether a card requested at `requestedAt` was asked while the lane question was pending: at or after it was notified
 * (`notifiedAt`), and no later than it was answered (`answeredAt`). Fails closed: a time that does not read, or an
 * unknown answer time, is no. Pure.
 */
export function askedWhilePending(requestedAt: string, notifiedAt: string, answeredAt: string | undefined): boolean {
  const asked = timeOf(requestedAt);
  const notified = timeOf(notifiedAt);
  const answered = timeOf(answeredAt);
  if (asked === undefined || notified === undefined || answered === undefined) return false;
  return asked >= notified && asked <= answered;
}

/**
 * Item 11: the coordinator's own pending question cards (28o) of run `r` that restate a lane question which has left the
 * inbox with its answer (the Lanes tab, the lane's own card, the Manager, or outside Studio). Before, such a card stayed
 * pending after the lane had its answer (seen live: card 137, the coordinator's copy of lane L8's AUT-DISMISS card 136),
 * so the coordinator waited on a question already answered and the owner was asked twice. Each closes as answered with
 * the lane's answer (`closeAnsweredLaneCard` with `twinOf`), and the waiting coordinator gets it.
 *
 * Which lane question a card restates is the S1 mirror rule (`./lane-mirror.ts`), over the questions this run notified:
 * the card must mirror exactly one of them, and none still pending in the inbox (one asked again, or another lane asking
 * the same, leaves the card to the owner), and it must have been asked while that question was pending
 * (`askedWhilePending`). Its answer is read from the lane's answer file. D132: a copy the lane's answer can't close (the
 * label is not one of its options, or the copy relays the question with labels of its own) and a copy whose question
 * left with no answer file wait on nothing, so they are withdrawn (`withdrawRelayCard`), and the held call is told why.
 * Answers how many it closed or withdrew; throws only on a store error.
 */
function closeAnsweredTwins(store: Store, r: LaneRunRow, inbox: readonly LaneQuestion[], at: string): number {
  const rows = store
    .prepare<[number, string, string], { id: number; payload_json: string; requested_at: string }>(
      `SELECT id, payload_json, requested_at FROM approvals WHERE status = 'pending' AND requesting_session = ? AND json_valid(payload_json)
         AND json_extract(payload_json, '$.kind') = ? AND COALESCE(json_extract(payload_json, '$.source'), '') <> ? ORDER BY id`,
    )
    .all(r.coordinator_session, OWNER_QUESTION_KIND, LANE_QUESTION_CARD_SOURCE);
  if (rows.length === 0) return 0;
  const notified = notifiedQuestions(store, r);
  // D190: a question whose answer Loomwright keeps is answered, though the lane still lists it: the coordinator, which
  // hands that answer over, must not wait on its own copy of the question.
  const open = inbox.filter((q) => readHeldAnswer(r, q) === undefined);
  const asked = open.filter((q) => q.tool_use_id !== SCOPE_HOLD_ID);
  let closed = 0;
  for (const row of rows) {
    const cards = ownerQuestionsOf(JSON.parse(row.payload_json) as unknown);
    if (cards === undefined || cards.some((c) => c.multiSelect)) continue;
    if (mirroredPartsOf(cards, asked).length > 0) continue;
    const found = mirroredPartsOf(cards, notified);
    const q = found[0];
    if (found.length !== 1 || q === undefined) {
      // D140: a card whose every question relays a lane question (several lanes', or one part of a several-part one), as
      // its hold recorded, is withdrawn once every one of them is settled.
      if (withdrawSettledRelays(store, r, row, cards.length, open, at)) {
        closed += 1;
        continue;
      }
      // D132: a one-question card that relays a lane question with labels of its own (held before D132 relabelled such
      // cards, or a read that failed then) is withdrawn once that question has its answer or is gone.
      if (withdrawSettledRelay(store, r, row, cards, asked, notified, at)) closed += 1;
      continue;
    }
    if (answerInFlight(store, r.id, q.lane, q.tool_use_id)) continue;
    const answer = takenAnswer(r, q);
    if (answer === undefined) {
      // D132: the lane no longer asks it and no answer was recorded: the copy waits on nothing, so it is withdrawn.
      if (cards.length === 1 && askedWhilePending(row.requested_at, q.notified_at, row.requested_at)) {
        if (withdrawRelayCard(store, row.id, "relayed_lane_question_gone", { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: null, by: null }, at)) closed += 1;
      }
      continue;
    }
    // A copy is asked while the lane waits: at or after the question was notified, before it was answered. A question of
    // the coordinator's own that happens to match a lane's templated text (the same gate, options and boilerplate) but
    // was asked before that lane asked, or after it was answered, is not its copy and stays the owner's.
    if (!askedWhilePending(row.requested_at, q.notified_at, "held_at" in answer ? at : answeredAtOf(store, r.id, q.lane, q.tool_use_id, answer.at))) continue;
    // Each part's label, by the lane's question text (Loomwright's answer file keys), else by place.
    const values = Object.values(answer.answers);
    const answers: Record<string, string> = {};
    const parts = partsOf(q);
    let ok = true;
    cards.forEach((card, i) => {
      const part = parts[i];
      const label = (part?.question !== null && part?.question !== undefined ? answer.answers[part.question] : undefined) ?? answer.answers[String(i)] ?? values[i];
      if (label === undefined || !card.options.some((o) => o.label === label)) ok = false;
      else answers[card.question] = label;
    });
    const before = answeredBefore(store, r.id, q.lane, q.tool_use_id, { kept: true, relayed: true });
    if (!ok) {
      // D132: the lane has an answer this copy doesn't offer: it waits on nothing, so it is withdrawn with that answer.
      if (withdrawRelayCard(store, row.id, "relayed_lane_question_answered", { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label: answer.label, by: before?.by ?? null }, at)) closed += 1;
      continue;
    }
    if (closeAnsweredLaneCard(store, row.id, { ...answer, answers, studio_by: before?.by ?? null, ...(before?.answeredBy === undefined ? {} : { answered_by: before.answeredBy }) }, at, { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id })) closed += 1;
  }
  return closed;
}

/** The answer to lane question `q`: the lane's own answer file, else (D190) the one Loomwright keeps for it. */
function takenAnswer(r: LaneRunRow, q: LaneQuestionRef): LaneAnswerFile | HeldAnswer | undefined {
  return readLaneAnswer(`${lanesRootOf(r.checkout, r.parent_run_id)}/${q.lane}`, q.tool_use_id) ?? readHeldAnswer(r, q);
}

/**
 * D190: ask lane question `q` again: the answer Loomwright kept for it never reached the lane, and the lane still asks.
 * A new card (the first one is decided, and stays so), held for the owner so no automatic path answers it a second
 * time, and one notification. Answers the card's id, or `undefined` when no card can hold the question (then the
 * notification alone sends the owner to the Lanes page). Called in the inbox pass's transaction.
 */
function askLaneQuestionAgain(store: Store, r: LaneRunRow, q: LaneQuestion, lost: LostAnswer, now: Date): number | undefined {
  const old = JSON.parse(getApproval(store, lost.card)?.payload_json ?? "null") as Record<string, unknown> | null;
  const payload = laneCardPayload(r, q, false, old?.[INTRODUCED_FIELD] as IntroducedFacts | undefined);
  let id: number | undefined;
  if (payload !== undefined) {
    id = requestApproval(store, { agent: r.agent, sessionId: null, action: `Lane ${q.lane} asks: ${q.header ?? "a question"}`.slice(0, 200), payload, source: "tool", notify: false }, now).id;
    kernelHoldApproval(store, { id, rule: HELD_ANSWER_LOST, kind: q.header ?? "a question", option: lost.label, proposed_by: lost.answered_by?.role === "owner" ? "owner" : (lost.answered_by?.agent ?? "unknown"), lane: q.lane }, now);
  }
  const whose = lost.answered_by?.role === "owner" ? "Your answer" : "The answer";
  const notice = laneQuestionNotice(r, q, id !== undefined);
  recordNotification(
    store,
    {
      source: LANE_QUESTION_SOURCE,
      title: `Lane ${q.lane} asks again: ${q.header ?? "a question"}`.slice(0, MAX_NOTIFICATION_TITLE),
      body: `${whose} "${lost.label.slice(0, 200)}" didn't reach lane ${q.lane}: Loomwright no longer has it.\n${notice.body}`.slice(0, MAX_NOTIFICATION_BODY),
      sessionId: r.coordinator_session,
      about: { card: id, checkout: r.checkout, run: r.parent_run_id, lane: q.lane },
    },
    now,
  );
  return id;
}

/** D140: one recorded relay of a card question (`OWNER_QUESTION_RELAYS_EVENT`), as read back. */
export interface RecordedRelay {
  readonly question: number;
  readonly lane_run: number;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly part?: number;
  readonly hold_key?: string;
}

/** The relays the hold recorded for card `approvalId` (`OWNER_QUESTION_RELAYS_EVENT`), with how many questions it held. */
export function recordedRelays(store: Store, approvalId: number): { readonly questions: number; readonly relays: readonly RecordedRelay[] } | undefined {
  const p = store
    .prepare<[string, number], string>(`SELECT payload_json FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1`)
    .pluck()
    .get(OWNER_QUESTION_RELAYS_EVENT, approvalId);
  if (p === undefined) return undefined;
  const e = JSON.parse(p) as { questions?: unknown; relays?: unknown };
  if (typeof e.questions !== "number" || !Array.isArray(e.relays)) return undefined;
  const relays: RecordedRelay[] = [];
  for (const x of e.relays as unknown[]) {
    if (typeof x !== "object" || x === null) return undefined;
    const o = x as Record<string, unknown>;
    if (typeof o.question !== "number" || typeof o.lane_run !== "number" || typeof o.lane !== "string" || typeof o.tool_use_id !== "string") return undefined;
    relays.push({
      question: o.question, lane_run: o.lane_run, lane: o.lane, tool_use_id: o.tool_use_id,
      ...(typeof o.part === "number" ? { part: o.part } : {}), ...(typeof o.hold_key === "string" ? { hold_key: o.hold_key } : {}),
    });
  }
  return { questions: e.questions, relays };
}

/**
 * D140 (items 2 and 3 of D132's limits): withdraw the run session's pending card `row` when its hold recorded a relay for
 * every one of its `count` questions (`OWNER_QUESTION_RELAYS_EVENT`), and the card is either several questions (live,
 * card #231: L2's LP-RULE-OVR and the AUT-OVERLAP holds of L3 and L1) or one question relaying one part of a several-part
 * lane question; and every relayed lane question of this run has left the inbox (a held lane: no hold with the recorded
 * `hold_key`), with no answer of Studio's in flight. Such a card waits on nothing: S1 sends a several-lane card question
 * by question only once it is answered, and nothing withdrew it as a whole, so a coordinator held on it after every lane
 * had its answer until someone answered it again. One relayed question is withdrawn as D132 withdraws a single relay
 * (`relayed_lane_question_answered | _gone`, with the part's label); several as `relayed_lane_questions_settled`, with
 * each question's lane and answer (`relayed_lanes`), and the held call is told each (`relayWithdrawText`). A card with a
 * question of the coordinator's own (no relay recorded for it) is left: the coordinator needs that answer. Returns
 * whether it withdrew the card.
 */
function withdrawSettledRelays(store: Store, r: LaneRunRow, row: { readonly id: number }, count: number, inbox: readonly LaneQuestion[], at: string): boolean {
  const rec = recordedRelays(store, row.id);
  if (rec === undefined || rec.questions !== count || rec.relays.length !== count) return false;
  if (new Set(rec.relays.map((x) => x.question)).size !== count || rec.relays.some((x) => x.lane_run !== r.id)) return false;
  if (count === 1 && rec.relays[0]?.part === undefined) return false;
  const pending = (x: RecordedRelay): boolean =>
    inbox.some((q) => q.lane === x.lane && q.tool_use_id === x.tool_use_id && (x.tool_use_id !== SCOPE_HOLD_ID || x.hold_key === undefined || scopeHoldKeyOf(q) === x.hold_key));
  if (rec.relays.some((x) => pending(x) || answerInFlight(store, r.id, x.lane, x.tool_use_id))) return false;
  const notified = notifiedQuestions(store, r);
  const settled = [...rec.relays]
    .sort((a, b) => a.question - b.question)
    .map((x) => {
      const before = answeredBefore(store, r.id, x.lane, x.tool_use_id, { kept: true, relayed: true });
      let label: string | null = null;
      if (x.tool_use_id === SCOPE_HOLD_ID) label = before?.label ?? null;
      else {
        const answer = takenAnswer(r, x);
        if (answer !== undefined && x.part === undefined) label = answer.label;
        else if (answer !== undefined && x.part !== undefined) {
          // The part's label, by the part's text (Loomwright's answer file keys), else by place.
          const text = notified.find((n) => n.lane === x.lane && n.tool_use_id === x.tool_use_id)?.parts?.[x.part]?.question;
          label = (text === undefined || text === null ? undefined : answer.answers[text]) ?? answer.answers[String(x.part)] ?? Object.values(answer.answers)[x.part] ?? answer.label;
        }
      }
      return { question: x.question + 1, parent_run_id: r.parent_run_id, lane: x.lane, tool_use_id: x.tool_use_id, label, by: label === null ? null : (before?.by ?? null) };
    });
  const [one] = settled;
  if (count === 1 && one !== undefined) {
    const { question: _q, ...lane } = one;
    return withdrawRelayCard(store, row.id, lane.label === null ? "relayed_lane_question_gone" : "relayed_lane_question_answered", lane, at);
  }
  return withdrawRelaysCard(store, row.id, settled, at);
}

/**
 * D132: withdraw the run session's pending one-question card `row` when it relays (`relayedOf`: the lane question's header
 * and text, with labels of its own) exactly one lane question this run notified, that question no longer waits in the
 * inbox, Studio is not answering it now, and the card was asked while it waited: with the lane's answer when its answer
 * file has one (`relayed_lane_question_answered`), else as gone (`relayed_lane_question_gone`). Live, card #233. The card
 * can't close as answered, since the lane's label is not one of its options; the held call is told the lane's answer
 * instead (`relayWithdrawText`). Returns whether it withdrew the card.
 */
function withdrawSettledRelay(
  store: Store,
  r: LaneRunRow,
  row: { readonly id: number; readonly requested_at: string },
  cards: readonly OwnerQuestion[],
  asked: readonly LaneQuestion[],
  notified: ReturnType<typeof notifiedQuestions>,
  at: string,
): boolean {
  const [card] = cards;
  if (cards.length !== 1 || card === undefined) return false;
  if (relayedOf(card, asked).length > 0) return false;
  const found = relayedOf(card, notified.filter((q) => q.parts === undefined || q.parts.length <= 1));
  const [q] = found;
  if (found.length !== 1 || q === undefined) return false;
  if (answerInFlight(store, r.id, q.lane, q.tool_use_id)) return false;
  const answer = takenAnswer(r, q);
  const answeredAt = answer === undefined ? row.requested_at : "held_at" in answer ? at : answeredAtOf(store, r.id, q.lane, q.tool_use_id, answer.at);
  if (!askedWhilePending(row.requested_at, q.notified_at, answeredAt)) return false;
  const target = { parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id };
  if (answer === undefined) return withdrawRelayCard(store, row.id, "relayed_lane_question_gone", { ...target, label: null, by: null }, at);
  const before = answeredBefore(store, r.id, q.lane, q.tool_use_id, { kept: true, relayed: true });
  return withdrawRelayCard(store, row.id, "relayed_lane_question_answered", { ...target, label: answer.label, by: before?.by ?? null }, at);
}

/**
 * Record one owner notification for every pending question in an open linked run's lane inbox that has none yet (the
 * coordinator's own questions notify when their approval is held; a lane's question is relayed through Loomwright's
 * inbox instead, so it is read here). Once per run, lane and question id: a `lane_question_notified` event in the same
 * transaction as the notification is the record, so a later read of the same pending question adds nothing. A run whose
 * install or inbox can't be read now is read again on a later pass. Answers how many it recorded; never throws.
 */
export async function notifyLaneQuestions(
  store: Store,
  deps: LaneViewDeps & {
    readonly now: () => Date;
    /**
     * D63: whether a lane's `scope_hold` notifies now or waits for the coordinator Studio wakes for it
     * (`./coordinator-wake.ts` `scopeHoldNotice`). Absent: every hold notifies at once.
     */
    readonly scopeHoldNotice?: (run: LaneRunRow, lane: string) => "notify" | "hold";
    /** Reads a PR's commit SHAs for an AUT-DISMISS question's label; default `gh api` (read-only) in the run's checkout. */
    readonly prCommits?: (checkout: string) => PrCommitsReader;
  },
): Promise<number> {
  const run = deps.run ?? runScript;
  const prCommits = deps.prCommits ?? ((checkout: string) => ghPrCommits(runGh, checkout, stripCredentialEnv(process.env)));
  let recorded = 0;
  const open = openLaneRuns(store);
  // S5: a closed run's lane cards can't be answered any more.
  try {
    const closed = pendingLaneCards(store).filter((c) => !open.some((r) => r.id === c.lane_run));
    if (closed.length > 0) withdrawLaneCards(store, closed.map((c) => c.approval_id), "lane_run_closed", deps.now().toISOString());
    followHeldAnswers(store, { open: (id) => open.some((r) => r.id === id), at: deps.now().toISOString() });
  } catch {
    // Tried again on a later pass.
  }
  for (const r of open) {
    try {
      const install = deps.installOf(r.coordinator_session);
      if (install === undefined) continue;
      const inbox = await laneInbox(run, install, r.checkout, r.parent_run_id);
      if (!inbox.ok) continue;
      // S5: a card whose question Loomwright no longer lists (answered elsewhere, asked again, lane gone) is withdrawn.
      // Item 11: one answered without its card (Loomwright's `lane-answer` CLI, its policy, the Lanes tab or the Manager)
      // has its answer file in the lane's inbox, and closes as answered there, with the label; only one with none is gone.
      // A question Studio is answering now is left to the next pass, which reads who answered it in Studio. A held lane's
      // card goes too when the hold it asks about ended or its question was rebuilt with other options (a hold's question
      // is rebuilt from a fresh scope check on every read); the new one gets its own card below.
      const gone = pendingLaneCards(store).filter(
        (c) => c.lane_run === r.id && !inbox.questions.some((q) => cardAsks(c, q)) && !answerInFlight(store, r.id, c.lane, c.tool_use_id),
      );
      const stillGone: number[] = [];
      for (const c of gone) {
        // A held lane's answer writes no answer file (Loomwright records it on the run file): its card is gone.
        const answer = c.tool_use_id === SCOPE_HOLD_ID ? undefined : readLaneAnswer(`${lanesRootOf(r.checkout, r.parent_run_id)}/${c.lane}`, c.tool_use_id);
        if (answer === undefined) stillGone.push(c.approval_id);
        else {
          const before = answeredBefore(store, r.id, c.lane, c.tool_use_id, { kept: true, relayed: true });
          closeAnsweredLaneCard(store, c.approval_id, { ...answer, studio_by: before?.by ?? null, ...(before?.answeredBy === undefined ? {} : { answered_by: before.answeredBy }) }, deps.now().toISOString());
        }
      }
      if (stillGone.length > 0) withdrawLaneCards(store, stillGone, "lane_question_gone", deps.now().toISOString());
      // D190: an answer Loomwright keeps decides the question's card, whoever sent it and however (`answerLane` notes its
      // own at once; this finds a run session's own call, and one a stopped kernel left), and is followed until the lane
      // has it. One it no longer keeps while the lane still asks brings the question back to the owner.
      for (const q of inbox.questions) {
        const held = answerInFlight(store, r.id, q.lane, q.tool_use_id) ? undefined : readHeldAnswer(r, q);
        if (held !== undefined) noteHeldAnswer(store, r, q, held, heldByOf(store, r.id, q, held), deps.now().toISOString());
      }
      const asking = (q: LaneQuestionRef): LaneQuestion | undefined => inbox.questions.find((x) => x.lane === q.lane && x.tool_use_id === q.tool_use_id);
      followHeldAnswers(store, {
        open: (id) => open.some((x) => x.id === id),
        read: {
          run: r,
          asks: (q) => asking(q) !== undefined,
          answering: (q) => answerInFlight(store, r.id, q.lane, q.tool_use_id),
          ask: (q, lost) => askLaneQuestionAgain(store, r, asking(q) as LaneQuestion, lost, deps.now()),
        },
        at: deps.now().toISOString(),
      });
      // Item 11: the coordinator's copy of a lane question that now has its answer closes as answered too. A failure here
      // is tried again on a later pass and never keeps this pass from notifying the run's new questions.
      try {
        closeAnsweredTwins(store, r, inbox.questions, deps.now().toISOString());
      } catch {
        // Tried again on a later pass.
      }
      const scopeAnswers = answersScopeQuestion(install);
      // The lanes' PRs, read once per pass and only when an AUT-DISMISS question is about to be recorded.
      let lanePrs: Promise<{ readonly ok: true; readonly lanes: LaneRow[] } | { readonly ok: false; readonly reason: string }> | undefined;
      for (const q of inbox.questions) {
        // A scope hold is keyed by when it was held, so a lane held again (after Revise) notifies again; a decided
        // Serialize (`scope_wait`) waits on another lane, not on the owner, so it notifies nothing.
        if (q.tool_use_id === SCOPE_HOLD_ID && scopeWaitOf(q) !== null) continue;
        // D190: a question whose answer Loomwright keeps asks the owner nothing (it is raised if that answer is lost).
        if (readHeldAnswer(r, q) !== undefined) continue;
        const key = q.tool_use_id === SCOPE_HOLD_ID ? `${SCOPE_HOLD_ID}@${q.asked_at ?? "unknown"}` : q.tool_use_id;
        // D63: the coordinator's re-gate comes first; the owner hears of a hold only if Loomwright leaves it to them.
        if (q.tool_use_id === SCOPE_HOLD_ID && deps.scopeHoldNotice?.(r, q.lane) === "hold") continue;
        // An AUT-DISMISS question about to be recorded: which finding names a commit on the lane's own PR, read before the
        // write (the read is async). Facts only (invariant 1); the question text is only matched (invariant 3). Once per
        // question: before its notification, and again only for a card the pass below will backfill (a question notified
        // before cards existed). A notified question that can't hold a card (`laneCardPayload` undefined: too few or too
        // many options, a repeated label) is never read again; its card check alone would stay open on every pass.
        let introduced: IntroducedFacts | undefined;
        const dismissPart = q.tool_use_id === SCOPE_HOLD_ID ? -1 : dismissPartOf(q.parts);
        const backfill = (): boolean => laneCardPayload(r, q, scopeAnswers) !== undefined && !laneCardExists(store, r.id, q.lane, q.tool_use_id);
        if (dismissPart >= 0 && (!questionNotified(store, r, q.lane, key) || backfill())) {
          lanePrs ??= laneStatus(run, install, r.checkout, r.parent_run_id).catch((err: unknown) => ({ ok: false as const, reason: err instanceof Error ? err.message : "unreadable" }));
          const status = await lanePrs;
          const text = q.parts[dismissPart]?.question ?? "";
          introduced = status.ok
            ? await introducedFacts(text, dismissPart, status.lanes.find((l) => l.lane === q.lane)?.pr ?? null, prCommits(r.checkout))
            : await introducedFacts(text, dismissPart, null, prCommits(r.checkout), status.reason);
        }
        const at = deps.now();
        const wrote = store.transaction(() => {
          const notified = questionNotified(store, r, q.lane, key);
          // S5: the question's Approvals card, once per question, ever (also for one notified before cards existed).
          const payload = laneCardPayload(r, q, scopeAnswers, introduced);
          const card = payload !== undefined && !laneCardExists(store, r.id, q.lane, q.tool_use_id, q.tool_use_id === SCOPE_HOLD_ID ? scopeHoldKeyOf(q) : undefined);
          // D153: a card already raised keeps up with its question's shape (live #244: raised before D152, multi-select false).
          if (payload !== undefined && !card) refreshLaneCard(store, r, q, payload, at.toISOString());
          if (notified && !card) return false;
          const approvalId = card
            ? requestApproval(store, { agent: r.agent, sessionId: null, action: `${q.tool_use_id === SCOPE_HOLD_ID ? `Lane ${q.lane} is held` : `Lane ${q.lane} asks`}: ${q.header ?? "a question"}`.slice(0, 200), payload, source: "tool", notify: false }, at).id
            : undefined;
          // D224: a question that asks for the owner's ruling is held for them from the start: the Manager only advises.
          if (approvalId !== undefined && asksOwnerRuling(q.parts)) kernelHoldApproval(store, { id: approvalId, rule: OWNER_RULING, kind: q.header ?? "a question", lane: q.lane }, at);
          if (notified) return false;
          const notice = laneQuestionNotice(r, q, payload !== undefined);
          const row = recordNotification(store, { source: LANE_QUESTION_SOURCE, title: notice.title, body: notice.body, sessionId: r.coordinator_session, about: { card: approvalId, checkout: r.checkout, run: r.parent_run_id, lane: q.lane } }, at);
          appendEvent(
            store,
            LANE_QUESTION_NOTIFIED_EVENT,
            { sessionId: r.coordinator_session, taskId: null },
            {
              lane_run: r.id, parent_run_id: r.parent_run_id, lane: q.lane, tool_use_id: key, header: q.header, notification_id: row.id,
              ...(approvalId === undefined ? {} : { approval_id: approvalId }),
              // D64: the Manager's wake (`../automate/run-events.ts`) shows these, as data.
              question: (q.question ?? "").slice(0, 2000), options: q.options.slice(0, 10).map((o) => o.slice(0, 200)),
              // D152: a multi-select question (the lane's question file says so) is answered with several labels.
              ...(q.parts[0]?.multiSelect === true ? { multiSelect: true } : {}),
              ...(q.parts.length > 1 ? { parts: q.parts.map((p) => ({ header: p.header, question: (p.question ?? "").slice(0, 2000), options: p.options.slice(0, 10).map((o) => o.slice(0, 200)), ...(p.multiSelect === true ? { multiSelect: true } : {}) })) } : {}),
              ...(introduced === undefined ? {} : { [INTRODUCED_FIELD]: introduced }),
            },
            at.toISOString(),
          );
          return true;
        });
        if (wrote) recorded += 1;
      }
    } catch {
      // A run that can't be read or recorded now is tried again on a later pass; it never fails the due work.
    }
  }
  return recorded;
}

/** D140: whether session `sessionId` coordinates an open linked run (a read of the store only; never throws). */
export function coordinatesOpenLaneRun(store: Store, sessionId: number): boolean {
  try {
    return openLaneRuns(store).some((r) => r.coordinator_session === sessionId);
  } catch {
    return false;
  }
}

/**
 * D140: the held lanes' questions (`scope_hold`, one that takes an answer: a scope gate, not a wait after Serialize)
 * pending now in the lane inbox of every open linked run session `sessionId` coordinates, for the question hold
 * (`../automate/lane-twin.ts` `relabelLaneCopies` `held`): a hold the coordinator re-gates (D63) is notified nowhere,
 * so its question is in no kernel record. Each names its hold (`scopeHoldKeyOf`). An install or inbox that can't be read
 * gives none. Never throws.
 */
export async function heldScopesOf(
  store: Store,
  sessionId: number,
  deps: Pick<LaneViewDeps, "installOf" | "run">,
): Promise<{ lane_run: number; lane: string; hold_key: string; header: string | null; question: string | null; options: readonly string[] }[]> {
  const out: { lane_run: number; lane: string; hold_key: string; header: string | null; question: string | null; options: readonly string[] }[] = [];
  try {
    for (const r of openLaneRuns(store).filter((x) => x.coordinator_session === sessionId)) {
      const install = deps.installOf(r.coordinator_session);
      if (install === undefined || !answersScopeQuestion(install)) continue;
      const inbox = await laneInbox(deps.run ?? runScript, install, r.checkout, r.parent_run_id);
      if (!inbox.ok) continue;
      for (const q of inbox.questions) {
        if (q.tool_use_id !== SCOPE_HOLD_ID || scopeGateOf(q) === null || scopeWaitOf(q) !== null || q.options.length === 0) continue;
        out.push({ lane_run: r.id, lane: q.lane, hold_key: scopeHoldKeyOf(q), header: q.header, question: q.question, options: q.options });
      }
    }
  } catch {
    // A hold with no inbox read relabels from the kernel's own records only.
  }
  return out;
}

/** One pass at a time per store, at most every `LANE_WATCH_MS`. */
const questionPass = new WeakMap<Store, { last: number; running: boolean }>();

/** The due-work entry: start `notifyLaneQuestions` off the tick (never awaited), throttled and one pass at a time. */
export function laneQuestionsDue(store: Store, deps: Parameters<typeof notifyLaneQuestions>[1]): void {
  const nowMs = deps.now().getTime();
  const state = questionPass.get(store) ?? { last: Number.NEGATIVE_INFINITY, running: false };
  if (state.running || nowMs - state.last < LANE_WATCH_MS) return;
  state.last = nowMs;
  state.running = true;
  questionPass.set(store, state);
  void notifyLaneQuestions(store, deps)
    .catch(() => 0)
    .finally(() => {
      state.running = false;
    });
}
