// D295: the mark on an item that is in another run too. Its details say which run, the run's state and where the item
// stands there. They open when the pointer is over the mark or the keyboard reaches it, and close on Esc. One other run:
// the mark is a link to it. Several: the mark is a button that keeps the details open, and each run in them is a link.
//
// The details are a `popover`, so no row, card or scrolling list cuts them off; the page places them under the mark, or
// above it when there is no room below. Every name is untrusted text, and a PR opens only through the app's allowlist.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Glyph } from "../../components/Glyph";
import { openExternalUrl } from "../integrations/actions";
import type { OtherRun } from "./other-runs";
import { otherRunsTitle, otherRunsWords } from "./other-runs";
import "./other-runs.css";

/** Long enough that a pointer crossing the list opens nothing, and that one on its way to the details keeps them open. */
const OPEN_MS = 120;
const CLOSE_MS = 200;
const GAP = 6;
const EDGE = 8;

/** Where the details go: ending at the mark's right edge, or starting at its left when that would leave the page (`view.left`: where the sidebar ends). */
export function placeDetails(mark: Pick<DOMRect, "left" | "right" | "top" | "bottom">, size: { readonly width: number; readonly height: number }, view: { readonly left: number; readonly width: number; readonly height: number }): { readonly left: number; readonly top: number } {
  const ending = mark.right - size.width;
  const left = ending >= view.left + EDGE ? ending : Math.max(EDGE, Math.min(mark.left, view.width - size.width - EDGE));
  const below = mark.bottom + GAP;
  const above = mark.top - GAP - size.height;
  return { left, top: below + size.height <= view.height - EDGE || above < EDGE ? below : above };
}

/** Nothing for an item that is in no other run. */
export function OtherRunsMark({ api, runs }: { readonly api: StudioBridge; readonly runs: readonly OtherRun[] }) {
  return runs.length === 0 ? null : <Mark api={api} runs={runs} />;
}

function Mark({ api, runs }: { readonly api: StudioBridge; readonly runs: readonly OtherRun[] }) {
  const [open, setOpen] = useState(false);
  /** Several runs: a click keeps the details open until the next click, Esc, or the keyboard leaves. */
  const [pinned, setPinned] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  const mark = (): HTMLElement | null => wrap.current?.firstElementChild as HTMLElement | null;

  const later = (ms: number, run: () => void): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(run, ms);
  };
  const close = useCallback((): void => {
    clearTimeout(timer.current);
    setOpen(false);
    setPinned(false);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  useLayoutEffect(() => {
    const el = details.current;
    if (!open || el === null) return undefined;
    // jsdom has no popovers: there the details are plain elements.
    if (typeof el.showPopover === "function") el.showPopover();
    const place = (): void => {
      const at = mark()?.getBoundingClientRect();
      if (at === undefined) return;
      const { left, top } = placeDetails(at, el.getBoundingClientRect(), { left: el.closest("main")?.getBoundingClientRect().left ?? 0, width: window.innerWidth, height: window.innerHeight });
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      if (el.contains(document.activeElement)) mark()?.focus();
      close();
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, close]);

  const only = runs.length === 1 ? runs[0] : undefined;
  const icon = (
    <Glyph className="lw-also-icon">
      <rect x="3" y="4" width="12" height="10" rx="2" />
      <path d="M19 9.5a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2" />
    </Glyph>
  );
  const shared = {
    className: "lw-also-mark",
    "data-open": open ? "true" : undefined,
    "data-testid": "lw-also-mark",
    "aria-label": otherRunsWords(runs),
    // The pointer's own click also focuses the mark; only the keyboard's focus opens the details here.
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      if (!e.currentTarget.matches(":focus-visible")) return;
      clearTimeout(timer.current);
      setOpen(true);
    },
  };
  return (
    <span
      ref={wrap}
      className="lw-also"
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") later(open ? 0 : OPEN_MS, () => setOpen(true));
      }}
      onPointerLeave={() => {
        const kept = pinned || wrap.current?.querySelector(":focus-visible") != null;
        if (kept) clearTimeout(timer.current);
        else later(CLOSE_MS, close);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      {only !== undefined ? (
        <a {...shared} href={only.href} onClick={close}>
          {icon}
        </a>
      ) : (
        <button
          {...shared}
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            if (pinned) close();
            else {
              clearTimeout(timer.current);
              setOpen(true);
              setPinned(true);
            }
          }}
        >
          {icon}
          <span className="lw-also-count">{runs.length}</span>
        </button>
      )}
      {!open ? null : (
        <div ref={details} id={id} popover="manual" className="lw-also-details" role="group" aria-label={otherRunsTitle(runs.length)} data-testid="lw-also-details">
          <strong>{otherRunsTitle(runs.length)}</strong>
          <ul>
            {runs.map((r) => (
              <li key={r.key}>
                <span className="lw-also-run">
                  <a className="loomwright-link" href={r.href} onClick={close}>
                    {r.name}
                  </a>
                  <Badge tone={r.badge.tone}>{r.badge.words}</Badge>
                </span>
                <span className="lw-also-here">
                  {`This item: ${r.here}`}
                  {r.pr === null ? null : (
                    <>
                      {", "}
                      <button type="button" className="loomwright-link" title={r.pr.url} onClick={() => void openExternalUrl(api, (r.pr as { readonly url: string }).url)}>
                        {`PR ${r.pr.number}`}
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <span className="lw-also-hint">{only === undefined ? "Choose a run to open it." : only.key.startsWith("queue-") ? "Click the mark to open the queue." : "Click the mark to open the run."}</span>
        </div>
      )}
    </span>
  );
}
