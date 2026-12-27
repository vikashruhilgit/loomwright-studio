// D222, part 6: the cup in the bottom bar, beside Pause all: the kernel's one saved keep-awake choice, as Settings shows
// it. Five looks, each with its own shape and words; a click opens a menu with the four choices. While the kernel can't be
// reached, or has no keep awake, the cup is disabled and claims nothing.
import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeepAwakeChoice, KeepAwakeView, StudioBridge } from "../../api/contract";
import { Glyph } from "../../components/Glyph";
import { useFeedRefetch } from "../budget/useUsage";
import { KEEP_AWAKE_CHOICES, choiceNote, cupText, cupUnknown } from "./model";
import { powerChanged } from "./power-changed";
import { useCupPower } from "./useCupPower";
import { useKeepAwake } from "./useKeepAwake";
import "./power.css";
import { WORDS } from "../../platform/words";

const BODY = "M4 10h12v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z";
const STEAM = <path d="M8 7c-1-1.5 1-2.5 0-4M12.5 7c-1-1.5 1-2.5 0-4" />;

const CUPS: Readonly<Record<KeepAwakeView["state"], ReactNode>> = {
  off: <path d={BODY} />,
  ready: (
    <>
      <path d={BODY} />
      {STEAM}
    </>
  ),
  on: (
    <>
      <path d={BODY} fill="currentColor" />
      {STEAM}
    </>
  ),
  paused: (
    <>
      <path d={BODY} />
      <path d="M8.2 13v4M11.8 13v4" />
    </>
  ),
  low: (
    <>
      <path d={BODY} />
      <path d="M10 12.2v3M10 17.6h.01" />
    </>
  ),
};

export interface KeepAwakeCupProps {
  readonly api: StudioBridge;
  readonly live: boolean;
  /** The newest keep-awake event in the feed. */
  readonly eventId: number;
  /** The bar's latest machine reading: each new one is when the cup may read again. */
  readonly beat: unknown;
}

export function KeepAwakeCup({ api, live, eventId, beat }: KeepAwakeCupProps) {
  const polled = useCupPower(api, live, beat);
  useFeedRefetch(eventId, powerChanged);
  const { keep, busy, problem, change, forget } = useKeepAwake(api, polled);
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const cup = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const { latest, lastOk } = polled.read;
  const view = lastOk?.power ?? null;
  const now = live && latest?.kind === "ok" && keep !== undefined ? { keep, text: cupText(keep, view) } : undefined;
  const known = now !== undefined;
  const tip = now?.text.tip ?? cupUnknown(live, latest);

  const close = (): void => {
    setOpen(false);
    forget();
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    if (!known) {
      closeRef.current();
      return undefined;
    }
    const outside = (e: PointerEvent): void => {
      if (e.target instanceof Node && box.current?.contains(e.target) !== true) closeRef.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open, known]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // A plain key pressed in the menu is the menu's, never a page's shortcut.
    e.stopPropagation();
    if (e.key === "Escape" || (e.key === "Tab" && e.shiftKey)) {
      e.preventDefault();
      close();
      cup.current?.focus();
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (at + 1) % items.length : e.key === "ArrowUp" ? (at <= 0 ? items.length : at) - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    items[to]?.focus();
  };

  const toggle = (): void => {
    if (open) {
      close();
      return;
    }
    // The menu also says whether a run is working, which moves with no event.
    polled.reload();
    setOpen(true);
  };

  const item = (value: KeepAwakeChoice, label: string): ReactNode => {
    const note = choiceNote(value, view);
    const picked = now?.keep.choice === value;
    return (
      <button key={value} type="button" role="menuitemradio" aria-checked={picked} aria-labelledby={`${id}-${value}`} aria-describedby={note === null ? undefined : `${id}-${value}-note`} tabIndex={picked ? 0 : -1} onClick={() => change({ choice: value })}>
        <span id={`${id}-${value}`}>{label}</span>
        {note === null ? null : (
          <span className="cup-note" id={`${id}-${value}-note`}>
            {note}
          </span>
        )}
      </button>
    );
  };

  return (
    <span
      className="cup"
      ref={box}
      onBlur={(e) => {
        // Focus went elsewhere in the window. With none named, the window itself lost it, or a click is on its way.
        if (open && e.relatedTarget !== null && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <button
        ref={cup}
        type="button"
        className={now?.text.badge == null ? "dock-btn" : "dock-btn dock-btn-badge"}
        data-look={now?.text.look}
        data-tip={tip}
        aria-label={tip}
        aria-haspopup="menu"
        aria-expanded={open && known}
        disabled={!known}
        onClick={toggle}
        data-testid="keep-awake-cup"
      >
        <Glyph className="dock-glyph">
          {CUPS[now?.text.look ?? "off"]}
          <path d="M16 11.5h1.5a2.5 2.5 0 0 1 0 5H16" />
        </Glyph>
        {now?.text.badge == null ? null : <span className="dock-badge">{now.text.badge}</span>}
      </button>
      {!open || now === undefined ? null : (
        <div className="cup-menu" onKeyDown={onKeyDown} data-testid="keep-awake-menu">
          <p className="cup-now" role="status">
            {now.text.heading}
          </p>
          <div ref={menu} role="menu" aria-label={`Keep this ${WORDS.computer} awake`} aria-describedby={`${id}-lid`} aria-busy={busy ? "true" : undefined}>
            {KEEP_AWAKE_CHOICES.map((c) => item(c.value, c.label))}
          </div>
          {problem === null ? null : (
            <p className="cup-problem" role="alert">
              {problem}
            </p>
          )}
          <p className="cup-lid" id={`${id}-lid`}>
            Closing the lid still puts it to sleep.
          </p>
        </div>
      )}
    </span>
  );
}
