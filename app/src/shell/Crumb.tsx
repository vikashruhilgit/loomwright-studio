// Crumb: the trail of a click-through view, "Parent / Current": what this view is part of. The parent's name is the one
// focusable part and goes up to it; a `/` separator (`aria-hidden`) and the current view's name, plain text, follow.
// It has no chevron and never says Back: that is the title bar's one control, which goes where the owner was (D191,
// `NavBack.tsx`).
//
// Settled props (Tasks, Playbooks and Memory adopt this in their own items, so none is added,
// renamed or made optional here): `parent`, `current`, `onBack` (go up), the screen's own `className`, and the optional
// `testId` and `ref` (React 19 takes `ref` as a prop; a screen focuses the button when its view opens). Like `Glyph`,
// the crumb carries no CSS of its own.
import { type Ref, useEffect, useRef } from "react";
import { Button } from "../components/Button/Button";

export interface CrumbProps {
  /** The view this one is part of, for example "Budget & audit". */
  readonly parent: string;
  /** The view the owner is in, for example "Audit log". Plain text, not focusable. */
  readonly current: string;
  readonly onBack: () => void;
  /** The screen's own class for the crumb row, for example `budget-crumb`. */
  readonly className: string;
  readonly testId?: string;
  readonly ref?: Ref<HTMLButtonElement>;
}

/** For a view whose row went away as it opened: the crumb takes the focus nothing else has. */
export function useCrumbFocus(view: unknown): Ref<HTMLButtonElement> {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view !== undefined && (document.activeElement === null || document.activeElement === document.body)) ref.current?.focus({ preventScroll: true });
  }, [view]);
  return ref;
}

export function Crumb({ parent, current, onBack, className, testId, ref }: CrumbProps) {
  return (
    <nav className={className} aria-label="Breadcrumb">
      <Button ref={ref} size="row" variant="ghost" data-testid={testId} onClick={onBack}>
        {parent}
      </Button>
      <span aria-hidden="true">/</span>
      <span aria-current="page">{current}</span>
    </nav>
  );
}
