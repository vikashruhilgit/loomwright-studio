// 28o: a run's question to the owner (`AskUserQuestion`), held in Approvals and answered back to the session.
//
// The Agent SDK gives a session the `AskUserQuestion` tool only when the host supplies `canUseTool` (probed
// 2026-12-06 on SDK 0.3.284: without it the tool is absent from the session's tool list). So the session manager
// supplies `canUseTool` to a session whose policy allows the tool (`ownerQuestionsEnabled`), its `PreToolUse` gate
// admits the call (`owner_question`), and `canUseTool` holds it as one pending approval whose payload is
// `questionPayload`'s, waits for the owner's decision, and gives the answers back as the tool's `answers` (and the
// owner's notes as `annotations`), the shape the SDK's own question dialog returns.
//
// Mechanism only (invariant 1): the kernel never picks or proposes an answer; it checks the owner's answer against
// the options the question offered, and nothing else. Every text here is untrusted (it came from a session) and is
// shown as text. This module imports nothing that loads the Agent SDK, so the `studio` CLI and the approvals store
// can use it.

import { FIX_SELECTED_LABEL, checkFindings, findingsNote, numbersOnlyNote, picksFindings, waiverNeedsNote, waiverNoteMessage } from "../loomwright/answer-picks.js";

/** The SDK tool a run asks the owner with. */
export const OWNER_QUESTION_TOOL = "AskUserQuestion";

/** The `kind` of an owner-question approval's payload. */
export const OWNER_QUESTION_KIND = "owner_question";

/** The SDK's bounds: 1-4 questions, 2-4 options each. */
export const MAX_QUESTIONS = 4;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
/** Text bounds, generous beside the SDK's own (a header is "max 12 chars" there), so a long Loomwright gate still fits. */
export const MAX_HEADER = 60;
export const MAX_QUESTION_TEXT = 2000;
export const MAX_LABEL = 200;
export const MAX_DESCRIPTION = 2000;
/** The longest note the owner may add to one answer. */
export const MAX_NOTE = 2000;
/** The longest typed ("Other") answer the owner may give a question instead of a pick (C5), bounded like the note. */
export const MAX_OTHER = MAX_NOTE;

/** The text a declined question's tool call is denied with. */
export const DECLINED_TEXT =
  "The owner declined to answer this question in Studio's Approvals. Treat the question as unanswered: do not pick an answer yourself; stop at this gate the way you would when you cannot ask.";

/** The text a question's tool call is denied with when its card was withdrawn (the session is ending). */
export const WITHDRAWN_TEXT = "This question was withdrawn before the owner answered it (the session is stopping). Do not pick an answer yourself.";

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

/** An owner-question approval's payload, what the card shows and the decision is checked against. */
export interface OwnerQuestionPayload {
  readonly kind: typeof OWNER_QUESTION_KIND;
  readonly tool: typeof OWNER_QUESTION_TOOL;
  readonly questions: readonly OwnerQuestion[];
}

/**
 * The owner's answer: one value per question (keyed by its text), and an optional note per question. `other` names
 * the questions the owner answered by typing instead of picking (C5), with the typed text, which is also that
 * question's value in `answers` (the run gets it there, like a pick).
 */
export interface OwnerAnswers {
  readonly answers: Readonly<Record<string, string>>;
  readonly notes?: Readonly<Record<string, string>>;
  readonly other?: Readonly<Record<string, string>>;
}

/** Whether a session under a policy with these tools gets the kernel's `canUseTool`, and so the tool. */
export function ownerQuestionsEnabled(allowedTools: readonly string[]): boolean {
  return allowedTools.includes(OWNER_QUESTION_TOOL);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A bounded string with no NUL, or `undefined`. */
function text(v: unknown, max: number, allowEmpty = false): string | undefined {
  if (typeof v !== "string" || v.length > max || v.includes("\u0000")) return undefined;
  if (!allowEmpty && v.trim() === "") return undefined;
  return v;
}

/**
 * The questions an `AskUserQuestion` call asks, checked, or why they can't be held: 1-4 questions, each with a
 * non-empty question text (unique within the call, since answers are keyed by it), a header and 2-4 options with
 * distinct non-empty labels. Extra fields (`preview`, the SDK's own `answers`) are dropped, never shown or held.
 */
export function parseOwnerQuestions(input: unknown): { readonly questions: readonly OwnerQuestion[] } | { readonly error: string } {
  if (!isRecord(input) || !Array.isArray(input.questions)) return { error: "the call has no questions list" };
  const raw = input.questions;
  if (raw.length < 1 || raw.length > MAX_QUESTIONS) return { error: `a call asks 1-${MAX_QUESTIONS} questions` };
  const seen = new Set<string>();
  const questions: OwnerQuestion[] = [];
  for (const q of raw) {
    if (!isRecord(q)) return { error: "a question is not an object" };
    const question = text(q.question, MAX_QUESTION_TEXT);
    const header = text(q.header, MAX_HEADER);
    if (question === undefined) return { error: `a question's text must be 1-${MAX_QUESTION_TEXT} characters` };
    if (header === undefined) return { error: `a question's header must be 1-${MAX_HEADER} characters` };
    if (seen.has(question)) return { error: "two questions have the same text" };
    seen.add(question);
    if (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") return { error: "multiSelect must be true or false" };
    if (!Array.isArray(q.options) || q.options.length < MIN_OPTIONS || q.options.length > MAX_OPTIONS) {
      return { error: `a question offers ${MIN_OPTIONS}-${MAX_OPTIONS} options` };
    }
    const labels = new Set<string>();
    const options: OwnerQuestionOption[] = [];
    for (const o of q.options) {
      if (!isRecord(o)) return { error: "an option is not an object" };
      const label = text(o.label, MAX_LABEL);
      if (label === undefined) return { error: `an option's label must be 1-${MAX_LABEL} characters` };
      if (labels.has(label)) return { error: "two options of one question have the same label" };
      labels.add(label);
      const description = o.description === undefined ? "" : text(o.description, MAX_DESCRIPTION, true);
      if (description === undefined) return { error: `an option's description must be at most ${MAX_DESCRIPTION} characters` };
      options.push({ label, description });
    }
    questions.push({ question, header, multiSelect: q.multiSelect === true, options });
  }
  return { questions };
}

/** The approval payload for `questions`. */
export function questionPayload(questions: readonly OwnerQuestion[]): OwnerQuestionPayload {
  return { kind: OWNER_QUESTION_KIND, tool: OWNER_QUESTION_TOOL, questions };
}

/** The approval's action line: the first question's header (and how many more). */
export function questionAction(questions: readonly OwnerQuestion[]): string {
  const first = questions[0]?.header ?? "Question";
  const more = questions.length > 1 ? ` (+${questions.length - 1} more)` : "";
  return `Question: ${first}${more}`.slice(0, 200);
}

/** The questions of an owner-question payload (as stored), or `undefined` for any other payload. */
export function ownerQuestionsOf(payload: unknown): readonly OwnerQuestion[] | undefined {
  if (!isRecord(payload) || payload.kind !== OWNER_QUESTION_KIND || payload.tool !== OWNER_QUESTION_TOOL) return undefined;
  const read = parseOwnerQuestions(payload);
  return "questions" in read ? read.questions : undefined;
}

/**
 * The owner's answers checked against `questions`, or why they are refused. Every question is answered exactly once,
 * by a pick in `answers` or by a typed answer in `other`, and nothing else is named: a single-select question takes
 * exactly one of its labels (a string); a multi-select one takes one or more of its labels (a string for one, or an
 * array), stored comma-joined as the SDK returns them. `other` is optional (C5): per question with no pick, a typed
 * answer of 1-`MAX_OTHER` characters (not only spaces, no NUL), which becomes that question's value as typed. A pick
 * and a typed answer on one question, a typed answer for a question the card does not ask, and an empty one are
 * refused. `notes` is optional: per question at most `MAX_NOTE` characters; an empty note is dropped.
 *
 * D152: `findings` is optional, per question the draft numbers an AUT-DISMISS "Fix selected on this PR" pick fixes
 * (`../loomwright/answer-picks.ts`). Such a pick needs them, given here or as a note of numbers alone (Loomwright's own
 * form), and its note becomes exactly those numbers, which is what Loomwright reads them from. Findings on any other
 * question, or beside a note of other words, are refused. An AUT-WAIVE waiver with no note is refused too (D215).
 */
export function checkOwnerAnswers(questions: readonly OwnerQuestion[], answers: unknown, notes: unknown, other?: unknown, findings?: unknown): OwnerAnswers | { readonly error: string } {
  if (!isRecord(answers)) return { error: "answers must be an object of question text to the chosen option" };
  if (other !== undefined && !isRecord(other)) return { error: "other must be an object of question text to the typed answer" };
  const known = new Map(questions.map((q) => [q.question, q] as const));
  for (const key of Object.keys(answers)) if (!known.has(key)) return { error: "answers name a question this card does not ask" };
  const typed: Record<string, string> = Object.create(null) as Record<string, string>;
  if (other !== undefined) {
    for (const [key, value] of Object.entries(other)) {
      const q = known.get(key);
      if (q === undefined) return { error: "other names a question this card does not ask" };
      if (Object.hasOwn(answers, key)) return { error: `"${q.header}" has both a pick and a typed answer: give one` };
      const t = text(value, MAX_OTHER);
      if (t === undefined) return { error: `the typed answer for "${q.header}" must be 1-${MAX_OTHER} characters` };
      typed[key] = t;
    }
  }
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const q of questions) {
    const own = typed[q.question];
    if (own !== undefined) {
      out[q.question] = own;
      continue;
    }
    if (!Object.hasOwn(answers, q.question)) return { error: `no answer for "${q.header}"` };
    const given = answers[q.question];
    const picked = Array.isArray(given) ? given : [given];
    if (picked.length === 0 || picked.some((p) => typeof p !== "string")) return { error: `the answer for "${q.header}" must name an option` };
    if (!q.multiSelect && picked.length !== 1) return { error: `"${q.header}" takes exactly one option` };
    const labels = new Set(q.options.map((o) => o.label));
    if (picked.some((p) => !labels.has(p as string))) return { error: `the answer for "${q.header}" is not one of its options` };
    if (new Set(picked).size !== picked.length) return { error: `the answer for "${q.header}" names an option twice` };
    out[q.question] = (picked as string[]).join(", ");
  }
  const withOther = Object.keys(typed).length === 0 ? {} : { other: typed };
  if (notes !== undefined && !isRecord(notes)) return { error: "notes must be an object of question text to a note" };
  const kept: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(notes ?? {})) {
    if (!known.has(key)) return { error: "notes name a question this card does not ask" };
    const note = text(value, MAX_NOTE, true);
    if (note === undefined) return { error: `a note must be at most ${MAX_NOTE} characters` };
    if (note.trim() !== "") kept[key] = note;
  }
  // D152: an AUT-DISMISS Fix selected carries its draft numbers, and its note is those numbers.
  if (findings !== undefined && !isRecord(findings)) return { error: "findings must be an object of question text to draft numbers" };
  for (const key of Object.keys(findings ?? {})) {
    const q = known.get(key);
    if (q === undefined) return { error: "findings name a question this card does not ask" };
    if (typed[key] !== undefined || !picksFindings(q.header, out[key] ?? "")) return { error: `findings go only with "${FIX_SELECTED_LABEL}" on an AUT-DISMISS question` };
  }
  for (const q of questions) {
    if (typed[q.question] !== undefined || !picksFindings(q.header, out[q.question] ?? "")) continue;
    const given = (findings as Record<string, unknown> | undefined)?.[q.question];
    const note = kept[q.question];
    if (given !== undefined && note !== undefined && numbersOnlyNote(note) === undefined) {
      return { error: `"${FIX_SELECTED_LABEL}" sends Loomwright the draft numbers as its note, so it takes no other note` };
    }
    const checked = checkFindings(q.question, given, note);
    if ("error" in checked) return { error: checked.message };
    kept[q.question] = findingsNote(checked.findings);
  }
  for (const q of questions) {
    const label = out[q.question] ?? "";
    if (typed[q.question] === undefined && waiverNeedsNote(q.header, label, kept[q.question])) return { error: waiverNoteMessage(label) };
  }
  return Object.keys(kept).length === 0 ? { answers: out, ...withOther } : { answers: out, notes: kept, ...withOther };
}

/** The tool input `canUseTool` gives back: the call's own input with the owner's answers (and notes as annotations). */
export function answeredInput(input: Record<string, unknown>, owner: OwnerAnswers): Record<string, unknown> {
  const annotations =
    owner.notes === undefined ? undefined : Object.fromEntries(Object.entries(owner.notes).map(([q, notes]) => [q, { notes }] as const));
  return { ...input, answers: { ...owner.answers }, ...(annotations === undefined ? {} : { annotations }) };
}

/** The prefix of a line the kernel adds to an answer's note, so it never reads as the owner's own words. */
export const KERNEL_NOTE_PREFIX = "[Studio] ";

/**
 * `owner` with the kernel's line `kernelNote` added to the first question's note (after the owner's own note, which is
 * kept verbatim), or `owner` unchanged when there is none. Pure.
 */
export function withKernelNote(questions: readonly OwnerQuestion[], owner: OwnerAnswers, kernelNote: string | undefined): OwnerAnswers {
  const key = questions[0]?.question;
  if (kernelNote === undefined || kernelNote === "" || key === undefined) return owner;
  const own = owner.notes?.[key];
  const line = `${KERNEL_NOTE_PREFIX}${kernelNote}`;
  return { answers: owner.answers, notes: { ...(owner.notes ?? {}), [key]: own === undefined ? line : `${own}\n\n${line}` }, ...(owner.other === undefined ? {} : { other: owner.other }) };
}
