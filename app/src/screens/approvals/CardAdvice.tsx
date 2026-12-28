// D169: a question card held for the owner, answerable in one click and readable in plain words.
//
// When the kernel gives a pending question card advice (`approval.advice`: the Manager's, or Loomwright's own
// "(Recommended)" mark), the card leads with it:
// - the summary first (at most three short sentences), then the kernel's own ruling lines (a finding the pick leaves for
//   the owner's ruling, D105);
// - one primary button, "Use recommended: <option>", when the kernel offers it in one click; it sends the recommendation
//   as the owner's own answer (`recommended: true`, checked again by the kernel). A recommendation the kernel won't take
//   in one click is shown with the kernel's reason and no button;
// - every other option one click away, each with its plain line. An option that needs more from the owner (a Fix
//   selected's drafts, a waiver's note) opens the details with it picked instead of sending. A recommended waiver does
//   the same with its suggested note filled in, for the owner to edit and send (D215);
// - the original card (Loomwright's own text, the options, the note) folded under "Details".
// With no advice, a decided card, or advice written for other questions than the card asks now, the card is as before.
//
// D206: with `help` it also carries "Help me decide" (`./HelpMeDecide.tsx`): the button, then what the read-only check
// found. LW Manager and the check agree: one main button. They differ: two equal choices and no main button. The check
// had no solid ground, failed, or is out of date: it adds no button of its own. Every answer is still the owner's press.
// Every value here is untrusted (a model or a run wrote it) and renders as React text through `printable`.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Approval, CardAdvice, CardAdviceOption, CardAdvicePick } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { HelpBand, HelpButton, HelpChecking, HelpFacts, Who, clock, failedText, helpViewOf, outdatedText } from "./HelpMeDecide";
import type { CardHelpState } from "./HelpMeDecide";
import { isFixSelected } from "./dismiss";
import { printable } from "./printable";
import type { OwnerQuestion, QuestionDraft } from "./QuestionCard";
import { hasWords, isWaiver } from "./waiver";
import "./approvals.css";
import { FailureLine } from "../../components/Failure/Failure";

/** The advice `a` shows, when it fits the card's questions now (same texts, same labels in order); else `undefined`. */
export function shownAdvice(a: Approval, questions: readonly OwnerQuestion[]): CardAdvice | undefined {
  const advice = a.advice;
  if (a.status !== "pending" || advice === undefined || advice.questions.length !== questions.length) return undefined;
  const fits = questions.every((q, i) => {
    const aq = advice.questions[i];
    return aq !== undefined && aq.question === q.question && aq.options.length === q.options.length && aq.options.every((o, j) => o.label === q.options[j]?.label);
  });
  return fits ? advice : undefined;
}

/** The draft that answers every question with its recommendation (a question with none is left unpicked). */
export function recommendedDraft(advice: Pick<CardAdvice, "questions">): QuestionDraft {
  const picks: Record<string, readonly string[]> = {};
  const notes: Record<string, string> = {};
  const findings: Record<string, readonly number[]> = {};
  for (const q of advice.questions) {
    const r = q.recommended;
    if (r === null) continue;
    picks[q.question] = [r.label];
    if (r.findings !== undefined) findings[q.question] = [...r.findings];
    else if (r.note !== undefined && r.note !== "") notes[q.question] = r.note;
  }
  return { picks, notes, ...(Object.keys(findings).length === 0 ? {} : { findings }) };
}

/** The draft that answers single question `q` with `label` alone. */
export function optionDraft(q: OwnerQuestion, label: string): QuestionDraft {
  return { picks: { [q.question]: [label] }, notes: {} };
}

/** The button's words for a pick: its label, and a Fix selected's drafts or a short note. */
export function pickText(p: CardAdvicePick): string {
  const label = printable(p.label);
  if (p.findings !== undefined && p.findings.length > 0) return `${label} (${p.findings.join(", ")})`;
  return p.note === undefined || p.note === "" ? label : `${label} (${printable(p.note)})`;
}

/** Whether the owner has picked or written anything in the card's form. */
const begun = (draft: QuestionDraft): boolean =>
  Object.values(draft.picks).some((p) => p.length > 0) || Object.values(draft.notes).some((n) => n !== "") || Object.keys(draft.other ?? {}).length > 0 || Object.values(draft.findings ?? {}).some((f) => f.length > 0);

export interface CardAdvicePanelProps {
  readonly approval: Approval;
  readonly questions: readonly OwnerQuestion[];
  /** The card's own form (`QuestionCard`), folded under Details when there is advice (unless it was begun first). */
  readonly children: ReactNode;
  /** Send `draft` as the owner's answer; `recommended`: it is the card's one-click recommendation. */
  readonly onSend: (draft: QuestionDraft, recommended: boolean) => void;
  /** What the card's form holds now: a note the owner wrote there is never replaced by a suggested one. */
  readonly draft: QuestionDraft;
  /** Put `draft` in the card's form (an option that needs more from the owner). */
  readonly onDraft: (draft: QuestionDraft) => void;
  readonly busy: boolean;
  readonly disabled: boolean;
  /** D206: the help on this card (`useCardHelp`). Absent: no button and none shown. */
  readonly help?: CardHelpState | undefined;
  /** Whether `H` presses the button here (the Approvals screen). */
  readonly shortcut?: boolean;
}

/** A recommendation as words: every question's pick. A waiver's suggested note is shown on its own (`SuggestedNote`). */
const picksText = (picks: readonly (CardAdvicePick | null)[], questions: readonly OwnerQuestion[]): string =>
  picks.map((p, i) => (p === null ? "no recommendation" : isWaiver(questions[i]?.header ?? null, p.label) ? printable(p.label) : pickText(p))).join(" · ");

/** The waiver among `picks`, if one is recommended (D215). */
const waiverIn = (picks: readonly (CardAdvicePick | null)[], questions: readonly OwnerQuestion[]): CardAdvicePick | undefined =>
  picks.find((p, i): p is CardAdvicePick => p !== null && isWaiver(questions[i]?.header ?? null, p.label));

function Rulings({ lines }: { readonly lines: readonly string[] }) {
  return lines.length === 0 ? null : (
    <ul className="approvals-advice-rulings" data-testid="card-advice-rulings">
      {lines.map((r) => (
        <li key={r}>{printable(r)}</li>
      ))}
    </ul>
  );
}

/** The card's advice as it came: its summary, its one-click button (or why there is none) and its reason. */
function Advice({ advice, words, noClick, single, main, note, action, busy, disabled, onSend }: { readonly advice: CardAdvice; readonly words: string; readonly noClick: ReactNode; readonly single: boolean; readonly main: boolean; readonly note: string | undefined; readonly action?: ReactNode } & Pick<CardAdvicePanelProps, "busy" | "disabled" | "onSend">) {
  const picks = advice.questions.map((q) => q.recommended);
  const allPicked = picks.every((p) => p !== null);
  const recommended = advice.questions[0]?.recommended?.label;
  const says = single ? (advice.questions[0]?.options.find((o) => o.label === recommended)?.says ?? "") : "";
  return (
    <>
      {note === undefined || advice.by !== "manager" ? null : <Who who="manager" note={note} />}
      {advice.summary === "" ? null : (
        <p className="approvals-advice-summary" data-testid="card-advice-summary">
          {printable(advice.summary)}
        </p>
      )}
      <Rulings lines={advice.rulings} />
      {!allPicked ? (
        action
      ) : advice.one_click.ok ? (
        <div className="approvals-advice-use">
          <div className="approvals-advice-press">
            <Button variant={main ? "primary" : "secondary"} loading={busy} disabled={disabled} onClick={() => onSend(recommendedDraft(advice), true)} data-testid="card-advice-use">
              {`Use recommended: ${words}`}
            </Button>
            {action}
          </div>
          {says === "" ? null : (
            <p className="approvals-advice-reason" data-testid="card-advice-says">
              {printable(says)}
            </p>
          )}
          {advice.reason === "" ? null : (
            <p className="approvals-advice-reason" data-testid="card-advice-reason">
              {advice.by === "loomwright" ? printable(advice.reason) : `Why: ${printable(advice.reason)}`}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="approvals-advice-reason" data-testid="card-advice-no-click">
            <p>
              {`Recommended: ${words}. `}
              {advice.reason === "" ? "" : `Why: ${printable(advice.reason)}`}
            </p>
            {noClick}
          </div>
          {action}
        </>
      )}
    </>
  );
}

export function CardAdvicePanel({ approval: a, questions, children, onSend, draft, onDraft, busy, disabled, help: state, shortcut = false }: CardAdvicePanelProps) {
  const advice = shownAdvice(a, questions);
  const [open, setOpen] = useState(false);
  // A press that needs the owner's note opens Details and puts the cursor in the note, which may be below the fold.
  const [toNote, setToNote] = useState(0);
  const frameRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (toNote > 0) frameRef.current?.querySelector<HTMLTextAreaElement>('[data-testid="question-note"]')?.focus();
  }, [toNote]);
  const help = state?.help;
  const view = state === undefined ? "before" : helpViewOf(help, state.reading, advice);
  // Advice can arrive, or a check finish, while the owner is answering. Folding the form under Details then would take
  // the field they are typing in away (and their next letters would press the screen's A and D). A form already begun
  // when the card changes stays where it is from then on, and what is new goes below it.
  // Whether it was folded until now is read off the page, which still shows the last view, not worked out per view.
  const now = `${view}:${advice !== undefined}`;
  const [shown, setShown] = useState(now);
  const [inPlace, setInPlace] = useState(false);
  if (shown !== now) {
    setShown(now);
    const form = frameRef.current?.querySelector('[data-testid="question-card"]') ?? null;
    if (form !== null && form.closest('[data-testid="card-advice-details"]') === null && (begun(draft) || form.contains(document.activeElement))) setInPlace(true);
  }
  if (advice === undefined && (state === undefined || (a.status !== "pending" && help === undefined))) return <>{children}</>;
  const single = questions.length === 1 && questions[0]?.multiSelect !== true ? questions[0] : undefined;
  const result = help?.check.result ?? undefined;

  /** Put `next` in the form under Details; for a waiver, a note the owner already wrote there stays. */
  const fill = (next: QuestionDraft): void => {
    const own = questions.filter((q) => hasWords(draft.notes[q.question]) && isWaiver(q.header, next.picks[q.question]?.[0] ?? "")).map((q) => [q.question, draft.notes[q.question] as string] as const);
    onDraft(own.length === 0 ? next : { ...next, notes: { ...next.notes, ...Object.fromEntries(own) } });
    setOpen(true);
    if (questions.some((q) => isWaiver(q.header, next.picks[q.question]?.[0] ?? ""))) setToNote((n) => n + 1);
  };
  /** In place of a one-click button: why there is none, or for a waiver its suggested note and the way to edit it. */
  const noClick = (rec: Pick<CardAdvice, "questions" | "one_click">): ReactNode => {
    if (rec.one_click.ok) return null;
    const waiver = waiverIn(rec.questions.map((q) => q.recommended), questions);
    if (waiver === undefined) return <p>{`Studio won't take it in one click: ${printable(rec.one_click.why)}. Pick it ${inPlace ? "in the form above" : "under Details"}.`}</p>;
    return (
      <div className="approvals-advice-waiver" data-testid="advice-waiver">
        <p>{waiver.note === undefined ? "It needs a note from you saying why." : `Suggested note: “${printable(waiver.note)}”`}</p>
        <Button variant="secondary" size="row" disabled={disabled} onClick={() => fill(recommendedDraft(rec))} data-testid="advice-waiver-edit">
          {`${printable(waiver.label)}${waiver.note === undefined ? "" : " with this note"}…`}
        </Button>
        <p className="approvals-well-note">Opens the note for you to change. Nothing is sent yet.</p>
      </div>
    );
  };
  const words = (picks: readonly (CardAdvicePick | null)[]): string => picksText(picks, questions);
  const send = { busy, disabled, onSend, words: advice === undefined ? "" : words(advice.questions.map((q) => q.recommended)), noClick: advice === undefined ? null : noClick(advice) };
  /** Every option of a single question but `except`, each with what it does. */
  const others = (options: readonly CardAdviceOption[], except: string | undefined, oneClick: boolean, title = oneClick ? "Or pick another" : "Options"): ReactNode => {
    const left = single === undefined ? [] : options.filter((o) => o.label !== except);
    if (single === undefined || left.length === 0) return null;
    return (
      <div className="approvals-advice-others" role="group" aria-label={title === "Or pick another" ? "Or pick another option" : title} data-testid="card-advice-others">
        <span className="approvals-label">{title}</span>
        {left.map((o) => {
          const needsMore = isWaiver(single.header, o.label) || (single.header.trim() === "AUT-DISMISS" && isFixSelected(o.label));
          return (
            <div key={o.label} className="approvals-advice-option" data-testid="card-advice-option">
              <Button
                variant="secondary"
                size="row"
                disabled={disabled}
                onClick={() => {
                  if (needsMore) fill(optionDraft(single, o.label));
                  else onSend(optionDraft(single, o.label), false);
                }}
              >
                {needsMore ? `${printable(o.label)}…` : printable(o.label)}
              </Button>
              {o.says === "" ? null : <span className="approvals-well-note">{printable(o.says)}</span>}
            </div>
          );
        })}
      </div>
    );
  };
  const details = (
    <details className="approvals-advice-details" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="card-advice-details">
      <summary>Details: Loomwright&apos;s own words, every option and a note</summary>
      {children}
    </details>
  );
  const frame = (body: ReactNode): ReactNode => (
    <div ref={frameRef} className="approvals-advice" data-testid="card-advice" {...(state === undefined ? {} : { "data-help": view })}>
      {body}
    </div>
  );
  /** The form shown plain. Always the same child of the frame, so React keeps its fields and focus in every view. */
  const plain = (above: ReactNode, below: ReactNode = null): ReactNode =>
    frame(
      <>
        {above}
        {children}
        {below}
      </>,
    );
  /** `body` and the form: folded under it, or above it when the form was begun first. */
  const withForm = (body: ReactNode): ReactNode =>
    inPlace
      ? plain(null, body)
      : frame(
          <>
            {body}
            {details}
          </>,
        );
  const refused =
    state?.refused === undefined ? null : (
      <FailureLine report={state.refused.report}>
        <HelpBand tone="attention" title={help === undefined || view !== "checking" ? "A check can't start right now" : "That didn't work"} testId="help-refused">
          {state.refused.text}
        </HelpBand>
      </FailureLine>
    );
  const button = state === undefined ? undefined : <HelpButton state={state} disabled={disabled} shortcut={shortcut} />;
  /** The card's own advice, or its form in place when it has none: what stands while the check adds no answer. */
  const asBefore = (extra: ReactNode, opts: { readonly action?: ReactNode; readonly note?: string; readonly main?: boolean } = {}): ReactNode => {
    const top = (
      <>
        {opts.action}
        {extra}
      </>
    );
    // Before a check, the button stays on top; a check's own part goes below a begun form.
    const checked = inPlace && view !== "before";
    if (advice === undefined) return checked ? plain(null, extra) : plain(top);
    const oneClick = advice.one_click.ok && advice.questions.every((q) => q.recommended !== null);
    const said = (action?: ReactNode): ReactNode => <Advice advice={advice} single={single !== undefined} main={opts.main ?? true} note={state === undefined ? undefined : (opts.note ?? "advice, not checked")} action={action} {...send} />;
    const rest = others(advice.questions[0]?.options ?? [], advice.questions[0]?.recommended?.label, oneClick);
    if (inPlace) {
      return plain(
        checked ? null : top,
        <>
          {checked ? extra : null}
          {said()}
          {rest}
        </>,
      );
    }
    return withForm(
      <>
        {said(opts.action)}
        {extra}
        {rest}
      </>,
    );
  };

  if (state === undefined || view === "before") {
    return asBefore(
      state === undefined ? null : (
        <>
          {refused}
          <p className="help-quiet">Help me decide checks the facts in a separate, read-only session and gives its own answer. Usually under a minute and 30k to 55k tokens.</p>
        </>
      ),
      { action: button },
    );
  }
  if (help === undefined) return asBefore(null);
  if (view === "checking") {
    return asBefore(
      <>
        <HelpChecking help={help} state={state} />
        {refused}
      </>,
    );
  }
  if (view === "failed") {
    return asBefore(
      <>
        <HelpBand tone="danger" title={help.check.status === "stopped" ? "The check was stopped" : "The check didn't finish"} testId="help-failed" action={<HelpButton state={state} disabled={disabled} shortcut={shortcut} again />}>
          {`${failedText(help)}${advice?.by === "manager" ? ` LW Manager's advice ${inPlace ? "below" : "above"} is still not checked.` : ""}`}
        </HelpBand>
        {refused}
      </>,
    );
  }
  // Under a settled question, a check that never finished left nothing to show.
  if (result === undefined) return plain(null);
  const picks = result.questions.map((q) => q.recommended);
  const facts = <HelpFacts help={help} result={result} />;
  const told = (
    <>
      <p className="approvals-advice-summary">{printable(result.asks)}</p>
      <p>
        <b>The check picked:</b> {picks.every((p) => p === null) ? "nothing, because it couldn't confirm enough." : `${words(picks)}. ${printable(result.why)}`}
      </p>
      {facts}
    </>
  );
  if (view === "gone") {
    return plain(
      null,
      <>
        <HelpBand tone="neutral" title="This question is no longer waiting" testId="help-gone">
          The help below was for this question and is kept with it.
        </HelpBand>
        {told}
      </>,
    );
  }
  if (view === "outdated") {
    const old = (
      <>
        <HelpBand tone="attention" title="This help is out of date" testId="help-outdated" action={<HelpButton state={state} disabled={disabled} shortcut={shortcut} again />}>
          {outdatedText(help)}
        </HelpBand>
        {refused}
        {advice === undefined ? null : <Advice advice={advice} single={single !== undefined} main={false} note="advice, not checked since the change" {...send} />}
        {others(advice?.questions[0]?.options ?? [], advice?.questions[0]?.recommended?.label, advice?.one_click.ok === true)}
        <details className="approvals-advice-details" data-testid="help-old">
          <summary>{`The help from ${clock(help.check.ended_at ?? help.check.started_at)}`}</summary>
          {told}
        </details>
      </>
    );
    return advice === undefined && !inPlace ? plain(old) : withForm(old);
  }
  if (view === "no_pick") {
    return asBefore(
      <>
        <HelpBand tone="attention" title="The check couldn't settle it" testId="help-no-pick">
          It found too little it could confirm, so it recommends nothing. What it did find is below.
        </HelpBand>
        {facts}
      </>,
      { note: "advice, not confirmed", main: false },
    );
  }

  const unconfirmed = result.not_confirmed.length;
  const says = result.questions[0]?.options ?? [];
  const checkClick = result.one_click.ok;
  /** The check's own pick as a press. It is the owner's plain answer: only the card's advice is "the recommendation". */
  const usePick = (variant: "primary" | "secondary", label: string, recommended: boolean): ReactNode =>
    checkClick ? (
      <Button variant={variant} loading={busy} disabled={disabled} onClick={() => (recommended && advice !== undefined ? onSend(recommendedDraft(advice), true) : onSend(recommendedDraft(result), false))} data-testid="help-use">
        {label}
      </Button>
    ) : (
      <div className="approvals-advice-reason" data-testid="help-no-click">
        {noClick(result)}
      </div>
    );
  const lead = <p className="approvals-advice-summary">{printable(result.asks)}</p>;
  const doubts =
    unconfirmed === 0 ? null : (
      <HelpBand tone="attention" title={unconfirmed === 1 ? "One thing couldn't be confirmed" : `${unconfirmed} things couldn't be confirmed`} testId="help-unconfirmed">
        They are marked in the list below. The recommendation doesn&apos;t rest on them alone.
      </HelpBand>
    );

  if (view === "disagree" && advice !== undefined) {
    return withForm(
      <>
        {lead}
        <div className="help-two" data-testid="help-two">
          <div>
            <Who who="manager" />
            <h3>{send.words}</h3>
            {advice.reason === "" ? null : <p>{printable(advice.reason)}</p>}
            <Rulings lines={advice.rulings} />
            {advice.one_click.ok ? (
              <Button variant="secondary" loading={busy} disabled={disabled} onClick={() => onSend(recommendedDraft(advice), true)} data-testid="card-advice-use">
                {`Use ${send.words}`}
              </Button>
            ) : (
              <div className="approvals-advice-reason">{send.noClick}</div>
            )}
          </div>
          <div>
            <Who who="check" />
            <h3>{words(picks)}</h3>
            <p>{printable(result.why)}</p>
            <Rulings lines={result.rulings} />
            {usePick("secondary", `Use ${words(picks)}`, false)}
          </div>
        </div>
        {help.check.compare?.differs == null ? null : (
          <p data-testid="help-differs">
            <b>Where they differ:</b> {printable(help.check.compare.differs)}
          </p>
        )}
        {facts}
        {others(says, undefined, false, "What each answer does")}
      </>,
    );
  }
  const agree = view === "agree";
  const clickable = checkClick && (!agree || advice?.one_click.ok === true);
  return withForm(
    <>
      {lead}
      <Rulings lines={result.rulings} />
      <div className="approvals-advice-use">
        <Who who={agree ? "both" : "check"} />
        {!clickable ? <p className="help-pick">{words(picks)}</p> : null}
        {agree && checkClick && advice?.one_click.ok === false ? (
          <div className="approvals-advice-reason">{send.noClick}</div>
        ) : (
          usePick("primary", `Use recommended: ${words(picks)}`, agree)
        )}
        <p>{printable(result.why)}</p>
      </div>
      {doubts}
      {others(says, picks[0]?.label, clickable)}
      {facts}
    </>,
  );
}
