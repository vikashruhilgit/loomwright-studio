// D90: a kernel session's own `lane-answer` call, read by the session gate.
//
// A run session (a parallel run's coordinator) can answer a lane itself: Loomwright's `lane-answer <lane_dir> <id>`
// through its admitted `automate-lanes.sh` / `automate-helpers.sh`, directly with `--answer '<label>'` (18.18.0) or with
// the answer on stdin (`echo '{"answers":…}' | bash … lane-answer …`, D84). Seen live 2026-12-13: coordinator session
// 551, resumed with the Manager's stop answer, ran `lane-answer … L10 toolu_01U38… --answer 'Re-plan now' --via
// lw-manager` on the question the owner was holding (card #164), and Studio then read the card as answered outside it.
//
// So the session gate reads every such call before it runs: on a question held for the owner (`../approvals/hold.ts`) it is
// refused `owner_hold` (`owner_help` when only a D206 help hold covers it); otherwise the kernel records who ran it
// (`lane_answer_relayed`, with Studio's `answered_by`), so the card it closes says who chose. Everything read from the
// command is untrusted text: matched, never run here.
//
// D140: a call that carries a decided card's answer (`relayedCardOf`: a card this session asked, approved, whose question
// relays this lane question and was answered with these labels) is that card's decider's choice, not the session's.
// Live, run automate-2026-12-17-202218: the owner answered coordinator 740's card #233 "Save" at 15:30:20Z, 740 ran
// `lane-answer … L4 … --answer 'Save'` six seconds later, and `lane_answer_relayed` (event 133503) credited the Manager
// in auto mode. So such a relay is credited to whoever decided the card (`approval_id` names it), and where the kernel
// can, it sends the answer itself through the owner's lane path (`../loomwright/lane-card.ts` `sendRelayedCardAnswer`),
// so Loomwright gets Studio's `--via` and `--answered-by` for that decider, never the session's own flags.

import { readRunText } from "../fence/read-plain.js";
import { basename, join, resolve } from "node:path";
import { answeredByName, managerAutoMode } from "../approvals/provenance.js";
import type { AnsweredBy } from "../approvals/provenance.js";
import { laneQuestionHold } from "../approvals/hold.js";
import { approvalView, getApproval, ownerAnswersOf } from "../approvals/store.js";
import { appendEvent } from "../loop/internal.js";
import { OPTOUT_GATE, isOptoutGate } from "../loomwright/gate-optout-env.js";
import { looseLabel, namesLane, partsOf, relayedOf } from "../loomwright/lane-mirror.js";
import { ANSWER_HELD, LANE_ANSWER_RELAYED_EVENT, heldAnswerText, notifiedQuestions, recordedRelays } from "../loomwright/lane-view.js";
import { SCOPE_HOLD_ID, isLaneName, lanesRootOf, readHeldAnswer } from "../loomwright/lanes.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { ownerQuestionsOf } from "./owner-question.js";
import type { OwnerQuestion } from "./owner-question.js";
import { LANE_ANSWER_SCRIPTS, laneAnswerStdinCall, pipelineStages } from "./pipelines.js";
import { foldLetters } from "./respell.js";
import { parseBashCommand } from "./shell-words.js";

/** A `lane-answer` call as the command names it. */
export interface LaneAnswerCall {
  readonly dir: string;
  readonly id: string;
  /** The chosen label(s) when the command carries them (`--answer`, or the stdin JSON's `answers`), joined with " / ". */
  readonly label: string | null;
  /** D140: the chosen labels one by one (one per part of a several-part question), when the command carries them. */
  readonly labels: readonly string[] | null;
  readonly via: string | null;
  /** D330: who the session says chose it (`--answered-by`, the last one, as Loomwright reads it), when it says so. */
  readonly answeredBy?: string;
}

/** The options `lane-answer` takes with a value, and those without, as Loomwright reads them (`lanes_answer`, relay.sh). */
const VALUE_OPTIONS: ReadonlySet<string> = new Set(["--owner-command", "--answer", "--answers-file", "--note-file", "--selection", "--via", "--answered-by"]);
const FLAG_OPTIONS: ReadonlySet<string> = new Set(["--deliver-pending", "--without-gate-optout"]);

/**
 * The arguments after `lane-answer`, walked as Loomwright walks them: options and the lane's folder and question id in
 * any order, each value option taking the next word whatever it is, and the last of a repeated option winning.
 * `undefined`: an unknown option, an option with no value, or a third word on its own. Pure.
 */
function readArguments(words: readonly string[]): { readonly own: readonly string[]; readonly options: ReadonlyMap<string, string>; readonly deliver: boolean } | undefined {
  const own: string[] = [];
  const options = new Map<string, string>();
  let deliver = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i] as string;
    const eq = w.indexOf("=");
    if (VALUE_OPTIONS.has(w)) {
      const value = words[i + 1];
      if (value === undefined) return undefined;
      options.set(w, value);
      i += 1;
    } else if (FLAG_OPTIONS.has(w)) {
      deliver ||= w === "--deliver-pending";
    } else if (eq > 0 && VALUE_OPTIONS.has(w.slice(0, eq))) {
      // No Loomwright takes this form; read all the same, so a later one that does is not a way past the gate.
      options.set(w.slice(0, eq), w.slice(eq + 1));
    } else if (w === "" || w.startsWith("-") || own.length === 2) {
      return undefined;
    } else {
      own.push(w);
    }
  }
  return { own, options, deliver };
}

/**
 * The `lane-answer` call `command` runs: `bash <…/automate-lanes.sh or automate-helpers.sh> lane-answer …`, alone or as
 * the second stage of the D84 stdin pipe. `undefined` for any other command, and for a `--deliver-pending` call: it
 * delivers an answer chosen before, and chooses nothing. `"unread"`: it is a `lane-answer` whose arguments this cannot
 * tell apart, so nothing can be said about its question; the session gate refuses it (D332). Pure.
 */
export function laneAnswerCallOf(command: string): LaneAnswerCall | "unread" | undefined {
  const stages = pipelineStages(command);
  let call = command;
  let stdinLabels: string[] | null = null;
  if (stages !== undefined) {
    const second = laneAnswerStdinCall(stages);
    if (second === undefined) return undefined;
    call = second;
    const literal = /^echo '([^']*)'$/.exec(stages[0] as string)?.[1];
    try {
      const answers = (JSON.parse(literal ?? "{}") as { answers?: Record<string, unknown> }).answers ?? {};
      const labels = Object.values(answers).filter((v): v is string => typeof v === "string");
      stdinLabels = labels.length === 0 ? null : labels;
    } catch {
      stdinLabels = null;
    }
  }
  const parsed = parseBashCommand(call);
  if (parsed.kind !== "words") return undefined;
  const [program, path, sub] = parsed.words;
  if (program !== "bash" || path === undefined || !LANE_ANSWER_SCRIPTS.has(basename(path)) || sub !== "lane-answer") return undefined;
  const read = readArguments(parsed.words.slice(3));
  if (read === undefined) return "unread";
  if (read.deliver) return undefined;
  const [dir, id] = read.own;
  if (dir === undefined || id === undefined) return "unread";
  const answer = read.options.get("--answer");
  const labels = answer !== undefined ? [answer] : stdinLabels;
  const answeredBy = read.options.get("--answered-by");
  return { dir, id, label: labels === null ? null : labels.join(" / "), labels, via: read.options.get("--via") ?? null, ...(answeredBy === undefined ? {} : { answeredBy }) };
}

/**
 * The open linked run and lane whose directory is `dir` (`<checkout>-lanes/<run>/L<n>`), or `undefined`. A relative `dir`
 * is read from `cwd`, the session's own; letter case is ignored, as a Mac's or Windows' disk does (where it counts, the
 * other spelling is no folder and Loomwright refuses it).
 */
export function laneAt(store: Store, dir: string, cwd?: string): { readonly lane_run: number; readonly parent_run_id: string; readonly lane: string } | undefined {
  const real = (path: string): string => {
    try {
      return resolvedPath(path);
    } catch {
      return path;
    }
  };
  const fold = (path: string): string => foldLetters(path).toLowerCase();
  const plain = cwd === undefined ? resolve(dir) : resolve(cwd, dir);
  const wanted = real(plain);
  const runs = store.prepare<[], { id: number; checkout: string; parent_run_id: string }>("SELECT id, checkout, parent_run_id FROM lane_runs WHERE settled_at IS NULL ORDER BY id DESC").all();
  for (const r of runs) {
    const root = lanesRootOf(r.checkout, r.parent_run_id);
    for (const [path, base] of [[plain, root], [wanted, real(root)]] as const) {
      const lane = basename(path).toUpperCase();
      if (isLaneName(lane) && fold(path) === fold(`${base}/${lane}`)) return { lane_run: r.id, parent_run_id: r.parent_run_id, lane };
    }
  }
  return undefined;
}

/** What the session gate reads off a `lane-answer` call: its question, and the card that holds it, if any. */
export interface LaneAnswerRelay {
  readonly call: LaneAnswerCall;
  readonly target: { readonly lane_run: number; readonly parent_run_id: string; readonly lane: string };
  readonly held?: number;
}

/** The relay `command` is, when it is a `lane-answer` call on a lane of an open linked run; else `undefined`. `cwd`: the session's. */
export function laneAnswerRelayOf(store: Store, command: string, cwd?: string): LaneAnswerRelay | undefined {
  const call = laneAnswerCallOf(command);
  if (call === undefined || call === "unread") return undefined;
  const target = laneAt(store, call.dir, cwd);
  if (target === undefined) return undefined;
  const held = laneQuestionHold(store, target.lane_run, target.lane, call.id);
  return { call, target, ...(held === undefined ? {} : { held }) };
}

/** Whether `--answered-by`'s words name the owner, in any letter case. Loomwright takes only exactly `owner` for them. Pure. */
function namesOwner(answeredBy: string | undefined): boolean {
  return answeredBy !== undefined && foldLetters(answeredBy).trim().toLowerCase() === "owner";
}

/**
 * D332: what a run session's own `lane-answer` is told when Studio cannot tell which question it answers or in whose
 * name, so no rule about held, kept or decided answers could be asked of it: its arguments don't read, or it names the
 * owner for a lane that belongs to no open run Studio knows. `undefined`: neither. Reads only.
 */
export function unreadLaneAnswerDenial(store: Store, command: string, cwd?: string): string | undefined {
  const call = laneAnswerCallOf(command);
  if (call === undefined) return undefined;
  if (call === "unread") {
    return "lane_answer_unread: Studio can't read which question this answers, so it didn't run. Write it out in full: lane-answer <full path of the lane's folder> <question id> --owner-command '<command>' --answer '<label>', with nothing it doesn't know.";
  }
  if (!namesOwner(call.answeredBy) || laneAt(store, call.dir, cwd) !== undefined) return undefined;
  return "not_the_owners_answer: Studio knows no open run with this lane, so it has no record that the owner chose this answer. Check the lane's folder, and if the choice is yours to make, run it again without --answered-by owner.";
}

/**
 * D158: whether the relay `relay` answers an AUT-OPTOUT question: the question as the kernel notified it, or else the
 * lane's own question file (`<lane>/.supervisor/inbox/questions/<id>.json`, read-only; the path is built from the open
 * run's recorded checkout, never from the command). Loomwright's `lane-answer` reads a call with no `--answered-by` as
 * the owner's, so a run session's own call on it must never run as the session wrote it. Reads only; never throws.
 */
export function relaysOptoutQuestion(store: Store, relay: Pick<LaneAnswerRelay, "call" | "target">): boolean {
  if (relay.call.id === SCOPE_HOLD_ID || !/^[A-Za-z0-9_-]{1,120}$/.test(relay.call.id)) return false;
  const notified = notifiedQuestions(store, { id: relay.target.lane_run }).find((n) => n.lane === relay.target.lane && n.tool_use_id === relay.call.id);
  if (notified !== undefined && partsOf(notified).some((p) => isOptoutGate(p.header))) return true;
  try {
    const checkout = store.prepare<[number], string>("SELECT checkout FROM lane_runs WHERE id = ?").pluck().get(relay.target.lane_run);
    if (typeof checkout !== "string") return false;
    const file = join(lanesRootOf(checkout, relay.target.parent_run_id), relay.target.lane, ".supervisor", "inbox", "questions", `${relay.call.id}.json`);
    const doc = JSON.parse(readRunText(file)) as { questions?: unknown };
    return Array.isArray(doc.questions) && doc.questions.some((q) => typeof q === "object" && q !== null && isOptoutGate((q as { header?: unknown }).header as string | undefined));
  } catch {
    return false;
  }
}

/**
 * D158: the session gate's reading of a run session's own `lane-answer` on AUT-OPTOUT: refused (the text the call is
 * told) unless it carries a card the owner decided by hand (not a standing answer), which the kernel then sends itself
 * as the owner (D140, `canSend`). `undefined`: not an AUT-OPTOUT question, or the owner's card. Reads only.
 */
export function optoutRelayDenial(store: Store, sessionId: number, relay: Pick<LaneAnswerRelay, "call" | "target">, canSend: boolean): string | undefined {
  if (!relaysOptoutQuestion(store, relay)) return undefined;
  const card = canSend ? relayedCardOf(store, sessionId, relay) : undefined;
  const owners = card?.decided_by === "owner" && (card.answered_by === undefined || (card.answered_by.role === "owner" && card.answered_by.standing === undefined));
  return owners ? undefined : optoutRelayRefusal(relay.target.lane);
}

/** D158: what a run session is told when its own `lane-answer` on AUT-OPTOUT is refused. Pure. */
export function optoutRelayRefusal(lane: string): string {
  return `owner_only_gate: lane ${lane}'s question is ${OPTOUT_GATE}, which only the owner answers (whether the lane relaunches with the test-integrity guard off). Studio sends the owner's answer itself; don't run lane-answer for it. Leave it for the owner, and end your turn if it is all that is left.`;
}

/**
 * D190: what a run session's own `lane-answer` is told when the question already has an answer Loomwright keeps: the call
 * would replace it (one kept answer per lane), and that choice, the owner's or the Manager's, is made. Delivering it
 * (`--deliver-pending`) is not such a call (`laneAnswerCallOf`) and still runs. `undefined`: no kept answer. Reads only.
 */
export function heldAnswerRelayDenial(store: Store, relay: Pick<LaneAnswerRelay, "call" | "target">): string | undefined {
  const checkout = store.prepare<[number], string>("SELECT checkout FROM lane_runs WHERE id = ?").pluck().get(relay.target.lane_run);
  const held = checkout === undefined ? undefined : readHeldAnswer({ checkout, parent_run_id: relay.target.parent_run_id }, { lane: relay.target.lane, tool_use_id: relay.call.id });
  return held === undefined ? undefined : `${ANSWER_HELD}: ${heldAnswerText(relay.target.lane, held.label)}. Don't answer it again: hand the kept answer over with lane-answer <lane_dir> --deliver-pending when the run's load allows.`;
}

/**
 * D330, D332: what a run session's own `lane-answer --answered-by owner` (in any letter case) is told when Studio has no record that the owner chose
 * that answer: Loomwright would tell the lane it is the owner's decision. `undefined`: it claims no such thing, or it
 * carries a card the owner decided. Reads only.
 */
export function ownerClaimDenial(store: Store, sessionId: number, relay: Pick<LaneAnswerRelay, "call" | "target">): string | undefined {
  if (!namesOwner(relay.call.answeredBy) || relayedCardOf(store, sessionId, relay)?.answered_by?.role === "owner") return undefined;
  return `not_the_owners_answer: Studio has no record that the owner chose this answer for lane ${relay.target.lane}, so the lane must not be told that they did. If the choice is yours to make, run it again without --answered-by owner.`;
}

/** D140: the decided card a relay carries the answer of (`relayedCardOf`). */
export interface RelayedCard {
  readonly approval_id: number;
  /** The card's `decided_by`: `owner`, or the Manager that answered it. */
  readonly decided_by: string;
  /** Who chose, as the card's decision recorded it (D90), else read from `decided_by`. */
  readonly answered_by: AnsweredBy | undefined;
  /** The card's questions (0-based) whose answers the call carries, in order. */
  readonly questions: readonly number[];
}

/** How far back a session's decided cards are read for the one a relay carries. */
const RELAY_CARD_LOOKBACK = 20;

type Part = { readonly header: string | null; readonly question: string | null; readonly options: readonly string[] };

/**
 * Whether card question `q` relays part `part` of lane `lane`'s question: for a held lane (`scope_hold`, whose text the
 * kernel records nowhere while the coordinator re-gates it, D63) the question names the lane (`namesLane`); otherwise
 * it relays that part (`relayedOf`: its header and text, whatever labels), or has the part's header and names the lane. Pure.
 */
function relaysPart(q: OwnerQuestion, lane: string, toolUseId: string, part: Part | undefined): boolean {
  if (q.multiSelect) return false;
  if (toolUseId === SCOPE_HOLD_ID) return namesLane(q.question, lane);
  if (part === undefined) return false;
  return relayedOf(q, [part]).length > 0 || (part.header === q.header && namesLane(q.question, lane));
}

/**
 * D140: the card whose answer the relay `relay` of session `sessionId` carries. Each of the call's labels (one per part
 * of the lane question) is matched to the latest card this session asked and had approved that has a question relaying
 * that part answered with that label (as `looseLabel` reads it). Which part a question relays is what the hold recorded
 * for the card (`owner_question_relays`), or for a card with no such record (held before D140) `relaysPart`. Every label must be matched, and every
 * match must be one card, or cards all decided by one decider (S10's parts relayed on separate cards, D140 item 3): the
 * latest of them is the card. `undefined` when the call carries no labels, a label matches nothing among the session's
 * last `RELAY_CARD_LOOKBACK` decided cards, or the parts were decided by different deciders: the call is then credited
 * to the session itself. Reads only.
 */
export function relayedCardOf(store: Store, sessionId: number, relay: Pick<LaneAnswerRelay, "call" | "target">): RelayedCard | undefined {
  const labels = relay.call.labels;
  if (labels === null || labels.length === 0) return undefined;
  const notified = relay.call.id === SCOPE_HOLD_ID ? undefined : notifiedQuestions(store, { id: relay.target.lane_run }).find((n) => n.lane === relay.target.lane && n.tool_use_id === relay.call.id);
  const parts: readonly (Part | undefined)[] = notified === undefined ? [] : partsOf(notified);
  if (notified !== undefined && parts.length !== labels.length) return undefined;
  const ids = store
    .prepare<[number, number], number>(
      `SELECT id FROM approvals WHERE requesting_session = ? AND status = 'approved' AND decided_by IS NOT NULL AND json_valid(payload_json)
         AND json_extract(payload_json, '$.kind') = 'owner_question' ORDER BY decided_at DESC, id DESC LIMIT ?`,
    )
    .pluck()
    .all(sessionId, RELAY_CARD_LOOKBACK);
  const cards = ids.flatMap((id) => {
    const row = getApproval(store, id);
    if (row === undefined || row.decided_by === null) return [];
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      return [];
    }
    const questions = ownerQuestionsOf(payload);
    const answers = ownerAnswersOf(store, id)?.answers;
    // A card held since D140 recorded which lane question each of its questions relays: that record decides.
    const recorded = recordedRelays(store, id)?.relays;
    return questions === undefined || answers === undefined ? [] : [{ row, questions, answers, recorded }];
  });
  const relays = (c: (typeof cards)[number], q: OwnerQuestion, i: number, k: number): boolean => {
    if (c.recorded === undefined) return relaysPart(q, relay.target.lane, relay.call.id, parts[k]);
    const r = c.recorded.find((x) => x.question === i);
    return r !== undefined && r.lane_run === relay.target.lane_run && r.lane === relay.target.lane && r.tool_use_id === relay.call.id && (r.part ?? 0) === k;
  };
  const matches = labels.map((label, k) => {
    for (const c of cards) {
      const i = c.questions.findIndex((q, j) => relays(c, q, j, k) && c.answers[q.question] !== undefined && looseLabel(c.answers[q.question] as string) === looseLabel(label));
      if (i >= 0) return { c, i };
    }
    return undefined;
  });
  if (matches.some((m) => m === undefined)) return undefined;
  const found = matches as { c: (typeof cards)[number]; i: number }[];
  const deciders = new Set(found.map((m) => m.c.row.decided_by));
  const [latest] = [...found].sort((a, b) => ids.indexOf(a.c.row.id) - ids.indexOf(b.c.row.id));
  if (deciders.size !== 1 || latest === undefined) return undefined;
  const row = latest.c.row;
  return {
    approval_id: row.id,
    decided_by: row.decided_by as string,
    answered_by: approvalView(store, row).answered_by ?? answeredByName(store, row.decided_by),
    questions: found.filter((m) => m.c.row.id === row.id).map((m) => m.i),
  };
}

/**
 * Record an allowed relay: session `sessionId` of crew member `agent` ran `lane-answer` itself. D140: when the call
 * carries a decided card's answer (`relayedCardOf`), it is credited to that card's decider (the owner, or the Manager
 * and its mode), with `approval_id`; else to the session's agent, as before.
 */
export function recordLaneAnswerRelay(store: Store, sessionId: number, agent: string | null, relay: LaneAnswerRelay, at: string): void {
  const card = relayedCardOf(store, sessionId, relay);
  let by = agent;
  let answeredBy: AnsweredBy | undefined;
  if (card !== undefined) {
    by = card.decided_by;
    const chose = card.answered_by;
    answeredBy = chose === undefined ? undefined : { ...chose, session: sessionId };
  } else {
    const auto = agent !== null && managerAutoMode(store, agent);
    answeredBy = answeredByName(store, agent, agent === null ? null : auto ? "auto" : "allowed_kinds", sessionId);
  }
  appendEvent(
    store,
    LANE_ANSWER_RELAYED_EVENT,
    { sessionId, taskId: null },
    {
      by, session: sessionId, ...(answeredBy === undefined ? {} : { answered_by: answeredBy }), ...(card === undefined ? {} : { approval_id: card.approval_id }),
      lane_run: relay.target.lane_run, parent_run_id: relay.target.parent_run_id, lane: relay.target.lane, tool_use_id: relay.call.id,
      label: relay.call.label, via: relay.call.via,
    },
    at,
  );
}
