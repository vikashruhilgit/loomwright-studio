// The owner-question card (28o): a run's `AskUserQuestion`, held by the kernel while the run waits. The owner picks an
// option for each question (several for a multi-select one) and may add a note; Answer sends them with the approval
// (`answers`, `notes`), and the kernel gives them back to the waiting run as the tool's answer. Decline denies it.
//
// - The questions come from the payload the kernel stored (`{kind: "owner_question", tool: "AskUserQuestion",
//   questions}`), read by type only. Every string is untrusted (a run wrote it) and goes through `printable` as React
//   text, never markup.
// - A labelled native radio group per single-select question, checkboxes per multi-select one; nothing is picked by
//   default, and Answer stays disabled until every question has a pick (`questionComplete`). While a control has focus
//   the screen's decision keys do nothing (`isEditableTarget`), as on the enable card.
// - A question is answered once: no Always button (the kernel refuses `always` for it too).
// - Once decided, the card shows the owner's answers (the kernel's `approval.answers`) read-only.
// - C5: every question also offers "Other…", which clears its picks and opens a text box: the typed text goes as that
//   question's `other` and reaches the run as its answer. Not on a card the kernel says takes none
//   (`approval.other_refused`: a lane question's own card, or a coordinator's card that mirrors one), nor on a lane
//   question's own card in any case (`laneQuestionOf`): Loomwright's lane-answer takes only the question's options.
// - An AUT-DISMISS question the kernel checked against its PR's commits shows which dismissed finding names a commit on
//   the PR's own branch, "introduced by this PR", under its text (`./introduced.ts`). A fact only; it picks nothing.
// - D152: an AUT-DISMISS "Fix selected on this PR" pick lists the question's drafts as checkboxes; Answer needs at least
//   one, and sends them as `findings` (`./dismiss.ts`). Loomwright reads them from the answer's note, which the kernel
//   makes exactly those numbers, so that question shows no note box.
import { useId } from "react";
import type { Approval, AnsweredBy } from "../../api/contract";
import { deliverySentence } from "./delivery";
import { DISMISS_HEADER, dismissDrafts, isFixSelected } from "./dismiss";
import type { DismissDraft } from "./dismiss";
import { introducedLines, introducedOf } from "./introduced";
import { printable } from "./printable";
import { WAIVER_NOTE_LABEL, WAIVER_NOTE_MISSING, WAIVER_NOTE_WHY, hasWords, isWaiver } from "./waiver";
import "./approvals.css";

/** Why `always` is never sent for a question. */
export const QUESTION_ALWAYS_REFUSED = "A question is answered once, so Always doesn't apply to it. To answer this kind the same way every time, use \"Always answer … this way\" under the card. Nothing was sent; pick an answer and press Answer.";

/** Said when Answer is pressed before every question has a pick. */
export const QUESTION_INCOMPLETE = "Pick or type an answer for every question first, and for \"Fix selected\" tick the drafts to fix. Nothing was sent.";

export interface OwnerQuestionOption {
  readonly label: string;
  readonly description: string;
}

export interface OwnerQuestion {
  readonly question: string;
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly OwnerQuestionOption[];
}

/**
 * What the owner has picked and written so far, by question text. A question with a key in `other` is answered by
 * typing (C5), with that text; it has no picks.
 */
export interface QuestionDraft {
  readonly picks: Readonly<Record<string, readonly string[]>>;
  readonly notes: Readonly<Record<string, string>>;
  readonly other?: Readonly<Record<string, string>>;
  /** D152: the drafts ticked under an AUT-DISMISS "Fix selected", by question text. */
  readonly findings?: Readonly<Record<string, readonly number[]>>;
}

/** The longest typed answer, the kernel's bound (`MAX_OTHER`, like the note). */
export const MAX_OTHER = 2000;

export const EMPTY_DRAFT: QuestionDraft = { picks: {}, notes: {} };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The questions an owner-question approval asks, or `undefined` for any other approval (or a payload that does not read). */
export function ownerQuestionsOf(a: Approval): readonly OwnerQuestion[] | undefined {
  const p = a.payload;
  if (!isRecord(p) || p.kind !== "owner_question" || p.tool !== "AskUserQuestion" || !Array.isArray(p.questions)) return undefined;
  const out: OwnerQuestion[] = [];
  for (const q of p.questions) {
    if (!isRecord(q) || typeof q.question !== "string" || typeof q.header !== "string" || !Array.isArray(q.options)) return undefined;
    const options: OwnerQuestionOption[] = [];
    for (const o of q.options) {
      if (!isRecord(o) || typeof o.label !== "string") return undefined;
      options.push({ label: o.label, description: typeof o.description === "string" ? o.description : "" });
    }
    out.push({ question: q.question, header: q.header, multiSelect: q.multiSelect === true, options });
  }
  return out.length === 0 ? undefined : out;
}

/**
 * S5: the lane a kernel-held lane question card asks for (`{lane, run}`), or `undefined` for any other card. The kernel
 * holds it with no session (payload `source: "lane-question"`) and sends the answer to the lane itself.
 */
export function laneQuestionOf(a: Approval): { readonly lane: string; readonly run: string; readonly held: boolean } | undefined {
  const p = a.payload;
  if (a.requesting_session !== null || !isRecord(p) || p.source !== "lane-question" || typeof p.lane !== "string" || typeof p.parent_run_id !== "string") return undefined;
  // A lane held before it writes code (`scope_hold`, Loomwright 18.15.0+): its decision carries no note.
  return { lane: p.lane, run: p.parent_run_id, held: p.tool_use_id === "scope_hold" };
}

/** The gate line of a lane question card (S5), by its state. Every value read from the payload goes through `printable`. */
function laneGateText(a: Approval, lane: { readonly lane: string; readonly run: string; readonly held: boolean }, verb: string): string {
  const l = printable(lane.lane);
  // D190: an answer Loomwright keeps for the lane. Only a card the owner holds still asks while one waits.
  const delivery = deliverySentence(a);
  if (delivery !== undefined) {
    return a.status === "pending" ? `${delivery} You kept this card for yourself, so it stays open: ${verb} replaces that answer with yours. Decline leaves it as it is.` : delivery;
  }
  if (a.status === "pending" && a.asks_again !== undefined) {
    return `Asked again: the answer on card #${a.asks_again.card}, "${printable(a.asks_again.label)}", never reached lane ${l}. The lane waits until you answer; ${verb} sends your choice to it. Decline leaves the lane waiting; you can still answer it on the Loomwright page, Lanes tab.`;
  }
  if (a.status === "pending" && lane.held) {
    return `Lane ${l} of run ${printable(lane.run)} is held before it writes code until you decide. ${verb} sends your choice to Loomwright, which decides the lane with it. Decline leaves the lane held; you can still decide it on the Loomwright page, Lanes tab.`;
  }
  if (a.withdrawn_question === "lane_question_gone" && lane.held) return `Withdrawn: lane ${l} is no longer held for this question. It was decided elsewhere, or Loomwright asks it again with other options.`;
  if (a.status === "pending") {
    return `Lane ${l} of run ${printable(lane.run)} waits until you answer. ${verb} sends your choice to the lane. Decline leaves the lane waiting; you can still answer it on the Loomwright page, Lanes tab.`;
  }
  if (a.withdrawn_question === "lane_question_answered" && a.answered_elsewhere !== undefined) return `${answeredElsewhereSentence(a.answered_elsewhere, a.answered_by)} Lane ${l} has its answer; this card sent nothing.`;
  if (a.withdrawn_question === "lane_question_gone") return `Withdrawn: lane ${l} no longer asks this. It was answered elsewhere, or asked again as a new question.`;
  if (a.withdrawn_question === "lane_run_closed") return "Withdrawn: the run closed before you answered.";
  if (a.status === "denied") return `You declined to answer. Lane ${l} still waits; answer it on the Loomwright page, Lanes tab.`;
  return `Studio sends your answer to lane ${l}. If it can't, you get a notification.`;
}

/**
 * Item 11: the gate line of the coordinator's copy of a lane question, closed when that lane question had its answer:
 * where it was answered, and that the run got the same answer. Every value read from the approval goes through `printable`.
 */
function twinText(a: Approval, e: NonNullable<Approval["answered_elsewhere"]>): string {
  const lane = a.lane_twin_of === undefined ? "The lane" : `Lane ${printable(a.lane_twin_of.lane)}`;
  return `${answeredElsewhereSentence(e, a.answered_by)} ${lane} asked the same question and has this answer; the run got it too, so this card needed no answer.`;
}

/**
 * Item 11: where a lane question was answered when its card was not what answered it, as one sentence: "Answered outside
 * Studio: <label>.", "Answered by Loomwright's policy: <label>." or "Answered in Studio by <who>: <label>.". Escaped.
 */
export function answeredElsewhereSentence(e: NonNullable<Approval["answered_elsewhere"]>, by?: AnsweredBy): string {
  const label = printable(e.label);
  // D90: Studio's own record of who chose wins over Loomwright's `source`, which says `human` for every lane answer.
  if (by !== undefined && by.role !== "outside") return `Answered by ${answeredByWords(by)}: ${label}.${relayWords(by)}`;
  if (e.studio_by !== null) return `Answered in Studio by ${printable(e.studio_by)}: ${label}.`;
  if (e.source === "policy") return `Answered by Loomwright's policy: ${label}.`;
  return `Answered outside Studio${e.via === null ? "" : ` (${printable(e.via)})`}: ${label}.`;
}

/**
 * D90: who chose an answer, in words: "you", "Manager (auto mode)", "Manager (allowed kinds)", "<crew member> (a crew
 * member, not you)", "Loomwright's policy" or "someone outside Studio". The agent's name is escaped.
 */
export function answeredByWords(by: AnsweredBy): string {
  switch (by.role) {
    case "owner":
      // D120: the owner's standing answer chose it, not a click on this card.
      return by.standing === undefined ? "you" : `your standing answer (#${by.standing}; undo it in the project's Settings)`;
    case "manager":
      return `Manager${by.mode === "auto" ? " (auto mode)" : by.mode === "allowed_kinds" ? " (allowed kinds)" : ""}${by.agent === null ? "" : `, ${printable(by.agent)}`}`;
    case "agent":
      return `${by.agent === null ? "a crew member" : printable(by.agent)} (a crew member, not you)`;
    case "loomwright_policy":
      return "Loomwright's policy";
    default:
      return "someone outside Studio";
  }
}

/** D90: when a run session sent the answer to the lane itself, which one. "" otherwise. */
function relayWords(by: AnsweredBy): string {
  return by.session === undefined ? "" : ` Run session #${by.session} sent it to the lane.`;
}

/** D90: the sentence for a decided question card whose `answered_by` names who chose, or `undefined` without one. */
export function answeredBySentence(a: Approval): string | undefined {
  const by = a.answered_by;
  if (by === undefined) return undefined;
  return `Answered by ${answeredByWords(by)}.${relayWords(by)}`;
}

/** Whether `a` is an owner question (the screen's no-Always gate and its Answer / Decline buttons key on this). */
export function isOwnerQuestion(a: Approval): boolean {
  return ownerQuestionsOf(a) !== undefined;
}

/** Whether `q` is answered by typing (Other chosen), C5. */
export function typingOther(draft: QuestionDraft, q: OwnerQuestion): boolean {
  return draft.other !== undefined && Object.hasOwn(draft.other, q.question);
}

/**
 * D152: the drafts `q` lists when its pick is AUT-DISMISS's Fix selected (the owner ticks which to fix), else
 * `undefined`. A question that lists none keeps its note box: a note of numbers alone still names them.
 */
export function fixSelectedDrafts(draft: QuestionDraft, q: OwnerQuestion): readonly DismissDraft[] | undefined {
  if (q.header.trim() !== DISMISS_HEADER || typingOther(draft, q) || !(draft.picks[q.question] ?? []).some(isFixSelected)) return undefined;
  const drafts = dismissDrafts(q.question);
  return drafts.length === 0 ? undefined : drafts;
}

/** `draft` with draft `n` ticked (or unticked) under `q`'s Fix selected, kept in ascending order. */
export function toggleFinding(draft: QuestionDraft, q: OwnerQuestion, n: number, on: boolean): QuestionDraft {
  const current = draft.findings?.[q.question] ?? [];
  const next = (on ? [...current.filter((x) => x !== n), n] : current.filter((x) => x !== n)).sort((a, b) => a - b);
  return { ...draft, findings: { ...(draft.findings ?? {}), [q.question]: next } };
}

/** D215: whether `q`'s pick is a waiver, whose note is required. */
export function waiving(draft: QuestionDraft, q: OwnerQuestion): boolean {
  return !typingOther(draft, q) && (draft.picks[q.question] ?? []).some((label) => isWaiver(q.header, label));
}

/** D215: whether a waiver in `draft` still has no note. */
export function waiverNoteMissing(questions: readonly OwnerQuestion[], draft: QuestionDraft): boolean {
  return questions.some((q) => waiving(draft, q) && !hasWords(draft.notes[q.question]));
}

/** Why `draft` can't be sent yet. */
export function incompleteText(questions: readonly OwnerQuestion[], draft: QuestionDraft): string {
  return waiverNoteMissing(questions, draft) ? WAIVER_NOTE_MISSING : QUESTION_INCOMPLETE;
}

/** Whether every question has at least one pick, or a typed answer that is not only spaces; a Fix selected, a ticked draft (D152); a waiver, its note (D215). */
export function questionComplete(questions: readonly OwnerQuestion[], draft: QuestionDraft): boolean {
  return questions.every((q) => {
    if (typingOther(draft, q)) return (draft.other?.[q.question] ?? "").trim() !== "";
    if ((draft.picks[q.question] ?? []).length === 0 || waiverNoteMissing([q], draft)) return false;
    return fixSelectedDrafts(draft, q) === undefined || (draft.findings?.[q.question] ?? []).length > 0;
  });
}

/**
 * The approve body's `answers`, `notes` (blank notes dropped) and `other` (C5: the typed answers, present only when
 * there is one). A single-select answer is its label; a multi-select one the list. A typed question is left out of
 * `answers`, since the kernel takes a typed answer only for a question with no pick.
 */
export function questionBody(
  questions: readonly OwnerQuestion[],
  draft: QuestionDraft,
): { answers: Record<string, string | string[]>; notes?: Record<string, string>; other?: Record<string, string>; findings?: Record<string, number[]> } {
  const answers: Record<string, string | string[]> = {};
  const other: Record<string, string> = {};
  const findings: Record<string, number[]> = {};
  for (const q of questions) {
    if (typingOther(draft, q)) {
      other[q.question] = draft.other?.[q.question] ?? "";
      continue;
    }
    const picks = draft.picks[q.question] ?? [];
    answers[q.question] = q.multiSelect ? [...picks] : (picks[0] ?? "");
    // D152: a Fix selected sends its ticked drafts; its note is theirs (the kernel writes it), so none is sent.
    if (fixSelectedDrafts(draft, q) !== undefined) findings[q.question] = [...(draft.findings?.[q.question] ?? [])];
  }
  const typed = Object.keys(other).length === 0 ? {} : { other };
  const picked = Object.keys(findings).length === 0 ? {} : { findings };
  const notes: Record<string, string> = {};
  for (const q of questions) {
    const note = draft.notes[q.question];
    if (note !== undefined && note.trim() !== "" && findings[q.question] === undefined) notes[q.question] = note;
  }
  return Object.keys(notes).length === 0 ? { answers, ...typed, ...picked } : { answers, notes, ...typed, ...picked };
}

/** `draft` with Other chosen on `q` (its picks cleared, any text kept), or unchosen. */
export function chooseOther(draft: QuestionDraft, q: OwnerQuestion, on: boolean): QuestionDraft {
  const { [q.question]: kept, ...rest } = draft.other ?? {};
  if (!on) return { ...draft, other: rest };
  return { ...draft, picks: { ...draft.picks, [q.question]: [] }, other: { ...rest, [q.question]: kept ?? "" } };
}

/** `draft` with `label` picked (or unpicked, for a multi-select question) on `q`. */
export function togglePick(draft: QuestionDraft, q: OwnerQuestion, label: string, on: boolean): QuestionDraft {
  const current = draft.picks[q.question] ?? [];
  const next = q.multiSelect ? (on ? [...current.filter((l) => l !== label), label] : current.filter((l) => l !== label)) : on ? [label] : [];
  // Keep the options' own order, so the answer reads the way the question listed them.
  const ordered = q.options.map((o) => o.label).filter((l) => next.includes(l));
  // A pick ends a typed answer on the same question (the kernel takes one or the other).
  const other = on && draft.other !== undefined && Object.hasOwn(draft.other, q.question) ? chooseOther(draft, q, false).other : draft.other;
  return { ...draft, picks: { ...draft.picks, [q.question]: ordered }, ...(other === undefined ? {} : { other }) };
}

export interface QuestionCardProps {
  readonly approval: Approval;
  readonly questions: readonly OwnerQuestion[];
  readonly draft: QuestionDraft;
  readonly onChange: (draft: QuestionDraft) => void;
  readonly disabled: boolean;
  /** The name of the button that sends the answer, as the gate line says it (Chat's is Submit, item 12). Default "Answer". */
  readonly verb?: string;
}

export function QuestionCard({ approval: a, questions, draft, onChange, disabled, verb = "Answer" }: QuestionCardProps) {
  const titleId = useId();
  const groupId = useId();
  const pending = a.status === "pending";
  const lane = laneQuestionOf(a);
  const offersOther = lane === undefined && a.other_refused === undefined;
  const introduced = introducedOf(a);
  return (
    <section className="approvals-merge" aria-labelledby={titleId} data-testid="question-card">
      <header className="approvals-merge-head">
        <h3 className="approvals-merge-title" id={titleId}>
          {pending ? "The run is waiting for your answer" : "The run's question"}
        </h3>
      </header>
      {questions.map((q, qi) => {
        const name = `${groupId}-q${qi}`;
        const picked = draft.picks[q.question] ?? [];
        const answered = a.answers?.[q.question];
        const typedAnswer = a.other?.[q.question] !== undefined;
        const typing = typingOther(draft, q);
        const note = pending ? (draft.notes[q.question] ?? "") : (a.notes?.[q.question] ?? "");
        const drafts = pending ? fixSelectedDrafts(draft, q) : undefined;
        const ticked = draft.findings?.[q.question] ?? [];
        const waives = pending && waiving(draft, q);
        return (
          <fieldset key={q.question} className="approvals-question" data-testid="question" disabled={!pending || disabled}>
            <legend className="approvals-label" data-testid="question-header">
              {printable(q.header)}
            </legend>
            <p className="approvals-merge-text" data-testid="question-text">
              {printable(q.question)}
            </p>
            {introduced?.part === qi ? (
              <ul className="approvals-merge-text" data-testid="question-introduced">
                {introducedLines(introduced).map((l) => (
                  <li key={l}>{l.startsWith("Introduced by this PR:") ? <><strong>Introduced by this PR:</strong>{l.slice("Introduced by this PR:".length)}</> : l}</li>
                ))}
              </ul>
            ) : null}
            {pending ? (
              <div role="presentation" style={{ display: "grid", gap: "var(--space-1, 4px)" }}>
                {q.options.map((o) => (
                  <label key={o.label} className="approvals-merge-text" data-testid="question-option" style={{ display: "flex", gap: "var(--space-2, 8px)", alignItems: "baseline" }}>
                    <input
                      type={q.multiSelect ? "checkbox" : "radio"}
                      name={name}
                      value={o.label}
                      checked={picked.includes(o.label)}
                      onChange={(e) => onChange(togglePick(draft, q, o.label, e.currentTarget.checked))}
                    />
                    <span>
                      <strong>{printable(o.label)}</strong>
                      {o.description === "" ? null : <span className="approvals-well-note"> — {printable(o.description)}</span>}
                    </span>
                  </label>
                ))}
                {!offersOther ? null : (
                  <label className="approvals-merge-text" data-testid="question-other" style={{ display: "flex", gap: "var(--space-2, 8px)", alignItems: "baseline" }}>
                    <input type={q.multiSelect ? "checkbox" : "radio"} name={name} value="" checked={typing} onChange={(e) => onChange(chooseOther(draft, q, e.currentTarget.checked))} />
                    <span>
                      <strong>Other…</strong>
                      <span className="approvals-well-note"> — type your own answer instead</span>
                    </span>
                  </label>
                )}
                {drafts === undefined ? null : (
                  <div role="group" aria-label="Drafts to fix" data-testid="question-findings" style={{ display: "grid", gap: "var(--space-1, 4px)", marginTop: "var(--space-2, 8px)" }}>
                    <span className="approvals-label">Which drafts to fix on this PR (the others are followed up)</span>
                    {drafts.map((d) => (
                      <label key={d.n} className="approvals-merge-text" data-testid="question-finding" style={{ display: "flex", gap: "var(--space-2, 8px)", alignItems: "baseline" }}>
                        <input type="checkbox" value={d.n} checked={ticked.includes(d.n)} onChange={(e) => onChange(toggleFinding(draft, q, d.n, e.currentTarget.checked))} />
                        <span>
                          <strong>{d.n}.</strong> {printable(d.title)}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                {typing && offersOther ? (
                  <label className="approvals-merge-text" style={{ display: "grid", gap: "var(--space-1, 4px)" }}>
                    <span className="approvals-label">Your answer (goes to the run as the answer to this question)</span>
                    <span className="field">
                      <textarea
                        className="field-control"
                        data-testid="question-other-text"
                        rows={2}
                        maxLength={MAX_OTHER}
                        value={draft.other?.[q.question] ?? ""}
                        onChange={(e) => onChange({ ...draft, other: { ...(draft.other ?? {}), [q.question]: e.currentTarget.value } })}
                      />
                    </span>
                  </label>
                ) : null}
              </div>
            ) : (
              <p className="approvals-merge-text" data-testid="question-answer">
                {answered === undefined ? "Not answered." : typedAnswer ? <>Answered in your own words: <strong>{printable(answered)}</strong></> : <>Answered: <strong>{printable(answered)}</strong></>}
              </p>
            )}
            {pending && lane?.held === true ? null : pending && drafts !== undefined ? (
              <p className="approvals-merge-text approvals-well-note" data-testid="question-findings-note">
                Loomwright reads the drafts to fix from this answer&apos;s note, so the note is the numbers you tick
                {ticked.length === 0 ? "" : ` (${ticked.join(", ")})`} and nothing else.
              </p>
            ) : pending ? (
              <label className="approvals-merge-text" style={{ display: "grid", gap: "var(--space-1, 4px)", marginTop: "var(--space-2, 8px)" }}>
                <span className="approvals-label">{waives ? WAIVER_NOTE_LABEL : "Note (optional, goes to the run with your answer)"}</span>
                {waives ? (
                  <span className="approvals-well-note" id={`${name}-why`} data-testid="question-note-why">
                    {WAIVER_NOTE_WHY}
                  </span>
                ) : null}
                <span className="field">
                  <textarea
                    className="field-control"
                    data-testid="question-note"
                    {...(waives ? { required: true, "aria-describedby": `${name}-why` } : {})}
                    rows={2}
                    maxLength={2000}
                    value={note}
                    onChange={(e) => onChange({ ...draft, notes: { ...draft.notes, [q.question]: e.currentTarget.value } })}
                  />
                </span>
              </label>
            ) : note === "" ? null : (
              <p className="approvals-merge-text" data-testid="question-note-read">
                Note: {printable(note)}
              </p>
            )}
          </fieldset>
        );
      })}
      <p className="approvals-merge-gate" data-testid="question-gate">
        {lane !== undefined ? (
          laneGateText(a, lane, verb)
        ) : pending ? (
          <>
            <strong>The run waits until you answer.</strong> {verb} sends your choice back to it; Decline tells it you won't answer, and it stops at this step. Stopping the session withdraws this card.
          </>
        ) : !pending && a.answered_elsewhere !== undefined ? (
          twinText(a, a.answered_elsewhere)
        ) : a.withdrawn_question !== undefined ? (
          "Withdrawn by the kernel before you answered: the session that asked has ended."
        ) : a.status === "denied" ? (
          "You declined to answer."
        ) : (
          "Your answer went back to the run."
        )}
      </p>
    </section>
  );
}
