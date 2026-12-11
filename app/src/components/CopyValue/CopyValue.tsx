// Copy controls for values the owner pastes elsewhere (a command, a path, a PID, a branch, a sha, a run or session
// id, a PR link, an error, a log). Two pieces, one behaviour:
//
//   CopyButton   a small icon button that copies `value` exactly, shows a check for a moment, and says
//                "Copied" or "Couldn't copy" to assistive tech (never a silent failure).
//   ClippedValue a value shown on one line that may be cut with an ellipsis: the full value is the hover title,
//                and its CopyButton copies the full value, never the visible part (a shortened sha copies the
//                whole sha, a `~/…` path copies the real path).
//
// A ClippedValue's button (and any `quiet` one) is hidden until its row is hovered or it has focus, so a table of
// values reads as text; it is always in the tab order. A CopyButton on its own (a well's head, a PR link) shows. Never pass a secret: a token or key is not a value to copy (the auth screens show none).
import { useEffect, useRef, useState } from "react";
import { copyText } from "../copyText";
import { IconButton } from "../IconButton/IconButton";
import "./CopyValue.css";

/** How long the check shows after a copy. */
export const COPIED_MS = 1500;

export interface CopyButtonProps {
  /** Exactly what goes on the clipboard. */
  readonly value: string;
  /** What is copied, in words: the button reads "Copy <what>" (`command`, `run id`, `PR link`). */
  readonly what: string;
  /** Where the tooltip sits; `right` at a row's right edge. */
  readonly tipAlign?: "center" | "right";
  /** Quiet: hidden until its row (`tr`, `li`) or value is hovered, or it has focus. For a value in a table or list. */
  readonly quiet?: boolean;
  /**
   * In the Tab order (default). `false` inside a one-Tab-stop table whose rows move by J and K (`data-nav-row`, Budget):
   * the table stays one stop, and the control is still a click away (Settings' auth Copy does the same).
   */
  readonly tabbable?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

export function CopyButton({ value, what, tipAlign = "center", quiet = false, tabbable = true, className, testId = "copy-value" }: CopyButtonProps) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (): Promise<void> => {
    const ok = await copyText(value);
    clearTimeout(timer.current);
    setState(ok ? "copied" : "failed");
    timer.current = setTimeout(() => setState("idle"), COPIED_MS);
  };
  const label = state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : `Copy ${what}`;
  return (
    <span className={["copyvalue-button", quiet ? "copyvalue-quiet" : "", className ?? ""].filter((c) => c !== "").join(" ")} data-state={state}>
      <IconButton icon={state === "copied" ? "copied" : "copy"} done={state === "copied"} label={label} tipAlign={tipAlign} onClick={() => void copy()} tabIndex={tabbable ? undefined : -1} data-testid={testId} />
      <span className="copyvalue-sr-only" role="status">
        {state === "copied" ? `Copied ${what}` : state === "failed" ? `Couldn't copy ${what}` : ""}
      </span>
    </span>
  );
}

export interface ClippedValueProps {
  /** The full value: the hover title and what Copy copies. */
  readonly value: string;
  /** What shows, when it differs from `value` (a `~/…` path, a short sha). Defaults to `value`. */
  readonly display?: string;
  /** What the value is, in words, for the Copy button ("command", "path", "branch"). */
  readonly what: string;
  /** Monospace, for a command, path, sha or id. */
  readonly mono?: boolean;
  /** Extra classes for the text (a screen's colour or size). */
  readonly className?: string;
  readonly testId?: string;
  /** A test id for the text alone (default `<testId>-text`), so a screen keeps the id its tests read. */
  readonly textTestId?: string;
  /** The Copy control's place in the Tab order: see `CopyButton`'s `tabbable`. */
  readonly tabbable?: boolean;
}

export function ClippedValue({ value, display, what, mono = false, className, testId, textTestId, tabbable = true }: ClippedValueProps) {
  return (
    <span className="copyvalue" data-testid={testId}>
      <span className={["copyvalue-text", mono ? "copyvalue-mono" : "", className ?? ""].filter((c) => c !== "").join(" ")} title={value} data-testid={textTestId ?? (testId === undefined ? undefined : `${testId}-text`)}>
        {display ?? value}
      </span>
      <CopyButton value={value} what={what} tipAlign="right" quiet tabbable={tabbable} testId={testId === undefined ? "copy-value" : `${testId}-copy`} />
    </span>
  );
}
