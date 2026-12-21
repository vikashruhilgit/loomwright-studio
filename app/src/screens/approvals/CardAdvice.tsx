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
//   selected's drafts) opens the details with it picked instead of sending;
// - the original card (Loomwright's own text, the options, the note) folded under "Details".
// With no advice, a decided card, or advice written for other questions than the card asks now, the card is as before.
// Every value here is untrusted (a model or a run wrote it) and renders as React text through `printable`.
import { useState } from "react";
import type { ReactNode } from "react";
import type { Approval, CardAdvice, CardAdvicePick } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { isFixSelected } from "./dismiss";
import { printable } from "./printable";
import type { OwnerQuestion, QuestionDraft } from "./QuestionCard";
import "./approvals.css";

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
export function recommendedDraft(advice: CardAdvice): QuestionDraft {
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

export interface CardAdvicePanelProps {
  readonly approval: Approval;
  readonly questions: readonly OwnerQuestion[];
  /** The card's own form (`QuestionCard`), folded under Details when there is advice. */
  readonly children: ReactNode;
  /** Send `draft` as the owner's answer; `recommended`: it is the card's one-click recommendation. */
  readonly onSend: (draft: QuestionDraft, recommended: boolean) => void;
  /** Put `draft` in the card's form (an option that needs more from the owner). */
  readonly onDraft: (draft: QuestionDraft) => void;
  readonly busy: boolean;
  readonly disabled: boolean;
}

export function CardAdvicePanel({ approval: a, questions, children, onSend, onDraft, busy, disabled }: CardAdvicePanelProps) {
  const advice = shownAdvice(a, questions);
  const [open, setOpen] = useState(false);
  if (advice === undefined) return <>{children}</>;
  const single = questions.length === 1 && questions[0]?.multiSelect !== true ? questions[0] : undefined;
  const picks = advice.questions.map((q) => q.recommended);
  const allPicked = picks.every((p) => p !== null);
  const oneClick = advice.one_click.ok && allPicked;
  const recommendedLabel = single === undefined ? undefined : advice.questions[0]?.recommended?.label;
  const others = single === undefined ? [] : (advice.questions[0]?.options ?? []).filter((o) => o.label !== recommendedLabel);
  return (
    <div className="approvals-advice" data-testid="card-advice">
      {advice.summary === "" ? null : (
        <p className="approvals-advice-summary" data-testid="card-advice-summary">
          {printable(advice.summary)}
        </p>
      )}
      {advice.rulings.length === 0 ? null : (
        <ul className="approvals-advice-rulings" data-testid="card-advice-rulings">
          {advice.rulings.map((r) => (
            <li key={r}>{printable(r)}</li>
          ))}
        </ul>
      )}
      {!allPicked ? null : oneClick ? (
        <div className="approvals-advice-use">
          <Button variant="primary" loading={busy} disabled={disabled} onClick={() => onSend(recommendedDraft(advice), true)} data-testid="card-advice-use">
            {`Use recommended: ${picks.map((p) => pickText(p as CardAdvicePick)).join(" · ")}`}
          </Button>
          {single === undefined ? null : (advice.questions[0]?.options.find((o) => o.label === recommendedLabel)?.says ?? "") === "" ? null : (
            <p className="approvals-advice-reason" data-testid="card-advice-says">
              {printable(advice.questions[0]?.options.find((o) => o.label === recommendedLabel)?.says ?? "")}
            </p>
          )}
          {advice.reason === "" ? null : (
            <p className="approvals-advice-reason" data-testid="card-advice-reason">
              {advice.by === "loomwright" ? printable(advice.reason) : `Why: ${printable(advice.reason)}`}
            </p>
          )}
        </div>
      ) : (
        <p className="approvals-advice-reason" data-testid="card-advice-no-click">
          {`Recommended: ${picks.map((p) => pickText(p as CardAdvicePick)).join(" · ")}. `}
          {advice.reason === "" ? "" : `Why: ${printable(advice.reason)} `}
          {advice.one_click.ok ? "" : `Studio won't take it in one click: ${printable(advice.one_click.why)}. Pick it under Details.`}
        </p>
      )}
      {others.length === 0 || single === undefined ? null : (
        <div className="approvals-advice-others" role="group" aria-label={oneClick ? "Or pick another option" : "Options"} data-testid="card-advice-others">
          <span className="approvals-label">{oneClick ? "Or pick another" : "Options"}</span>
          {others.map((o) => {
            const needsMore = single.header.trim() === "AUT-DISMISS" && isFixSelected(o.label);
            return (
              <div key={o.label} className="approvals-advice-option" data-testid="card-advice-option">
                <Button
                  variant="secondary"
                  size="row"
                  disabled={disabled}
                  onClick={() => {
                    if (needsMore) {
                      onDraft(optionDraft(single, o.label));
                      setOpen(true);
                    } else onSend(optionDraft(single, o.label), false);
                  }}
                >
                  {needsMore ? `${printable(o.label)}…` : printable(o.label)}
                </Button>
                {o.says === "" ? null : <span className="approvals-well-note">{printable(o.says)}</span>}
              </div>
            );
          })}
        </div>
      )}
      <details className="approvals-advice-details" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="card-advice-details">
        <summary>Details: Loomwright&apos;s own words, every option and a note</summary>
        {children}
      </details>
    </div>
  );
}
