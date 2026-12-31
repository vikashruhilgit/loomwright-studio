// The "···" menu in the owner's row with the page's width, the chip that says it isn't full, and the edge to drag (D305).
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";
import type { OwnTab, StudioBridge } from "../../api/contract";
import { Glyph } from "../../components/Glyph";
import { ariaKeys, showKeys } from "../../platform/keys";
import { keepInCorner, useNoCorner } from "./Corner";
import { MORE } from "./glyphs";
import { act } from "./own-tabs";
import { NARROWEST, ROOM, WIDTHS, setWidth, useWidth } from "./page-width";
import type { WidthName } from "./page-width";

const STEP = 10;

export function WidthChip({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const { name, points, shown } = useWidth(api, tab.id);
  if (name === "full" || !tab.page) return null;
  return (
    <span className="width-chip" data-testid="width-chip">
      <span role="status">
        {WIDTHS[name]}, {shown ?? points} wide
      </span>
      <button type="button" aria-label="Back to full width" title="Back to full width" onClick={() => setWidth(api, tab.id, "full")}>
        <Glyph className="width-chip-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </span>
  );
}

/** `signIns`: the key's line, while the row has no room for the key (D325). */
export function PageMenu({ api, tab, onFind, signIns }: { readonly api: StudioBridge; readonly tab: OwnTab; /** Missing while the page can't be searched. */ readonly onFind?: (() => void) | undefined; readonly signIns?: { readonly locked: boolean; readonly open: () => void } | undefined }) {
  const [open, setOpen] = useState(false);
  const { name } = useWidth(api, tab.id);
  const noCorner = useNoCorner(tab);
  const now = `${tab.zoom ?? 100}%`;
  /** Where the page was when the menu was opened. One that went on since is not what the owner means to open elsewhere. */
  const [from, setFrom] = useState(tab.address);
  const moved = from !== tab.address;
  const all = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return undefined;
    all.current?.querySelector<HTMLElement>("input:checked")?.focus();
    const away = (event: Event): void => {
      if (event.target instanceof Node && all.current?.contains(event.target) !== true) setOpen(false);
    };
    // The page has the keyboard once the owner presses in it.
    const left = (): void => setOpen(false);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("focusin", away);
    window.addEventListener("blur", left);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("focusin", away);
      window.removeEventListener("blur", left);
    };
  }, [open]);
  if (!tab.page) return null;
  return (
    <div
      ref={all}
      className="ask-wright"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button ref={button} type="button" className="own-row-button page-more" aria-haspopup="dialog" aria-expanded={open} aria-label="More for this page" title="More for this page" onClick={() => {
          setFrom(tab.address);
          setOpen(!open);
        }}>
        <Glyph className="own-row-glyph">{MORE}</Glyph>
      </button>
      {open ? (
        <div className="eye-popup ask-popup page-menu" role="dialog" aria-label="More for this page" data-testid="page-menu">
          <div className="page-menu-line">
            <span id={id}>Page width</span>
            <div className="held-tools" role="radiogroup" aria-labelledby={id} aria-describedby={`${id}-help`}>
              {(Object.keys(WIDTHS) as WidthName[]).map((one) => (
                <label key={one} data-on={one === name ? "" : undefined}>
                  <input type="radio" className="vh" name={id} checked={one === name} onChange={() => setWidth(api, tab.id, one)} />
                  {WIDTHS[one]}
                </label>
              ))}
            </div>
          </div>
          <p id={`${id}-help`}>Only the width changes. The site still sees a computer.</p>
          <hr />
          <button type="button" className="page-menu-act" aria-disabled={noCorner === undefined ? undefined : true} aria-describedby={noCorner === undefined ? undefined : `${id}-corner`} onClick={() => void (noCorner === undefined && keepInCorner(api, tab.id))}>
            Keep in a corner
          </button>
          {noCorner === undefined ? null : <p id={`${id}-corner`}>{noCorner}</p>}
          <button
            type="button"
            className="page-menu-act"
            aria-disabled={onFind === undefined ? true : undefined}
            aria-keyshortcuts={ariaKeys("Meta+F")}
            onClick={() => {
              if (onFind === undefined) return;
              setOpen(false);
              onFind();
            }}
          >
            Find in this page <kbd>{showKeys("⌘F")}</kbd>
          </button>
          <div className="page-menu-line" role="group" aria-label="Zoom">
            <span>Zoom</span>
            <span className="page-zoom">
              <button type="button" className="own-row-button" aria-label="Smaller" title="Smaller" onClick={() => act(api, { do: "zoom", tab: tab.id, way: "out" })}>
                <Glyph className="page-zoom-glyph">
                  <path d="M5 12h14" />
                </Glyph>
              </button>
              <button type="button" className="page-zoom-now" aria-label={`${now}, back to 100%`} title="Back to 100%" onClick={() => act(api, { do: "zoom", tab: tab.id, way: "reset" })}>
                {now}
              </button>
              <button type="button" className="own-row-button" aria-label="Larger" title="Larger" onClick={() => act(api, { do: "zoom", tab: tab.id, way: "in" })}>
                <Glyph className="page-zoom-glyph">
                  <path d="M5 12h14M12 5v14" />
                </Glyph>
              </button>
            </span>
          </div>
          <hr />
          <button
            type="button"
            className="page-menu-act"
            aria-disabled={moved ? true : undefined}
            aria-describedby={moved ? `${id}-moved` : undefined}
            onClick={() => {
              if (moved) return;
              setOpen(false);
              act(api, { do: "outside", tab: tab.id, address: tab.address });
            }}
          >
            Open in my own browser
          </button>
          {moved ? <p id={`${id}-moved`}>The page has moved on. Close this menu and open it again.</p> : null}
          {signIns === undefined ? null : (
            <>
              <hr />
              <button
                type="button"
                className="page-menu-act page-menu-line"
                aria-haspopup="dialog"
                onClick={() => {
                  setOpen(false);
                  signIns.open();
                }}
              >
                Sign-ins {signIns.locked ? <span className="eye-quiet">Locked</span> : null}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** What is dragged to make the page wider or narrower. It stands beside the page, and the page stays in the middle. */
export function WidthEdge({ api, tab, box, zoom }: { readonly api: StudioBridge; readonly tab: number; readonly box: RefObject<HTMLDivElement | null>; readonly zoom: number }) {
  const { points, shown } = useWidth(api, tab);
  /** How far beside the edge it was taken. */
  const [taken, setTaken] = useState<number | undefined>(undefined);
  const now = shown ?? points ?? NARROWEST;
  const most = (): number => Math.max(NARROWEST, Math.floor(((box.current?.parentElement?.clientWidth ?? 0) - 2 * ROOM) * zoom));
  const to = (wide: number): void => setWidth(api, tab, "free", Math.min(most(), wide));
  return (
    <>
      <div
        className="own-edge"
        role="separator"
        aria-orientation="vertical"
        aria-label="Width of the page"
        aria-valuemin={NARROWEST}
        aria-valuemax={most()}
        aria-valuenow={now}
        tabIndex={0}
        data-testid="own-edge"
        onKeyDown={(event) => {
          const step = event.key === "ArrowRight" ? STEP : event.key === "ArrowLeft" ? -STEP : 0;
          if (step === 0) return;
          event.preventDefault();
          to(now + step);
        }}
        onPointerDown={(event) => {
          const at = box.current?.getBoundingClientRect();
          if (event.button !== 0 || at === undefined) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setTaken(event.clientX - at.right);
        }}
        onPointerMove={(event) => {
          const at = box.current?.getBoundingClientRect();
          if (taken !== undefined && at !== undefined) to(2 * (event.clientX - taken - (at.left + at.right) / 2) * zoom);
        }}
        onPointerUp={() => setTaken(undefined)}
        onLostPointerCapture={() => setTaken(undefined)}
      />
      {/* Over everything while it is dragged, so that the page below doesn't take the mouse. */}
      {taken === undefined ? null : createPortal(<div className="own-dragging" data-testid="own-dragging" />, document.body)}
    </>
  );
}
