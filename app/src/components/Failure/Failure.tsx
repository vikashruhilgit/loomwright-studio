// How a failure is shown, everywhere (D240, docs/UI.md "Failures"): the plain sentence, and at the end of its line one info
// icon that opens the actual error under it: the step, the time, the code, and a copy button. A press opens it, never a
// hover alone, so it works by keyboard; a second press, or Escape inside it, closes it.
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CopyButton } from "../CopyValue/CopyValue";
import { IconButton } from "../IconButton/IconButton";
import { type FailureReport, type Told, reportLines, reportText } from "./failure-model";
import "./Failure.css";

export const SHOW_ERROR = "Show the actual error";
export const HIDE_ERROR = "Hide the actual error";

/** The icon and what it opens, for a line that already wraps (`FailureLine`, a toast). */
export function FailureInfo({ report }: { readonly report: FailureReport }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <IconButton ref={button} icon="info" label={open ? HIDE_ERROR : SHOW_ERROR} tipAlign="right" className="failure-info" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} data-testid="failure-info" />
      {open ? (
        <div
          className="failure-details"
          id={id}
          role="group"
          aria-label="The actual error"
          data-testid="failure-details"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setOpen(false);
            button.current?.focus();
          }}
        >
          <dl>
            {reportLines(report).map(([label, value], i) => (
              // By place: a label can come twice, and the lines never move.
              <div key={i}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <CopyButton value={reportText(report)} what="the error" tipAlign="right" testId="failure-copy" />
        </div>
      ) : null}
    </>
  );
}

/** A screen's own failure line with the icon at its end. Without a report it is the line alone. */
export function FailureLine({ report, children }: { readonly report: FailureReport | undefined; readonly children: ReactNode }) {
  return report === undefined ? (
    children
  ) : (
    <div className="failure-line">
      {children}
      {/* A new failure starts closed. */}
      <FailureInfo key={report.at} report={report} />
    </div>
  );
}

/** A failure as a line of its own: its sentence, then the icon when a call failed. Draws nothing without one. */
export function FailureText({ failure, className, testId, role = "alert" }: { readonly failure: Told | null | undefined; readonly className?: string; readonly testId?: string; readonly role?: "alert" | "status" }) {
  return failure == null ? null : (
    <FailureLine report={failure.report}>
      <p className={className} role={role} data-testid={testId}>
        {failure.text}
      </p>
    </FailureLine>
  );
}
