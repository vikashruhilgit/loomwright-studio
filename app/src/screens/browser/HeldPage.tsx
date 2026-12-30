// The owner's page held still, to pick parts of it and to measure between them (D302). What they see and point at is a picture of the
// page in this window; the page itself waits below it and learns nothing. Every field was covered in the picture before it came here.
// Nothing leaves: what is added stands in "Ask Wright", for the owner to look at and send.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import type { OwnPageStill, OwnTab, StudioBridge } from "../../api/contract";
import { ownLine } from "../../api/hidden-characters";
import { modalOpen } from "../../commands/keyboard";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { NO_TEXT, addressToSend } from "./AskWright";
import { cropOf } from "./crop";
import { DrawTools, HAND, Sheet } from "./Drawing";
import { DRAW, HIDDEN, MEASURE, SELECT } from "./glyphs";
import { GAPS_MAX, NOTE_MAX, PARTS_MAX, addDrawing, addGap, addPart, between, draw, drawOn, gapName, gapWay, hold, isDrawing, leave, partAt, partLooks, partName, stay, useHeld, waiting } from "./held";
import type { HoldTool, Measured, Still } from "./held";
import { drawnOn, standing, wordsOf } from "./marks";

/** The size of the card, and how far it stays from the edges, the bar and what it is about. */
const CARD = { width: 304, height: 176, edge: 12, bar: 60 };
const GLYPHS = { select: SELECT, draw: DRAW, measure: MEASURE } as const;
const NAMES = { select: "Select", draw: "Draw", measure: "Measure" } as const;
const HINTS: Readonly<Record<Exclude<HoldTool, "draw">, string>> = {
  select: "Click a part of the page. The page is held still.",
  measure: "Drag from one thing to another. Only the numbers are kept.",
};

/** The two buttons in the row. */
export function HoldButtons({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const address = addressToSend(tab);
  const { tool } = useHeld(api, tab.id, address);
  if (address === undefined || api.ownTabs?.still === undefined) return null;
  return (["select", "draw"] as const).map((name) => {
    const label = name === "select" ? "Select a part of the page" : "Draw on a picture of the page";
    const on = tool === name || (name === "select" && tool === "measure");
    return (
      <button key={name} type="button" className={`own-row-button hold-button hold-${name}`} aria-pressed={on} aria-label={label} title={label} onClick={() => (on ? leave(api, tab.id, address) : hold(api, tab.id, name))}>
        <Glyph className="own-row-glyph">{GLYPHS[name]}</Glyph>
      </button>
    );
  });
}

export function HeldPage({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const address = addressToSend(tab);
  const { tool } = useHeld(api, tab.id, address);
  return tool === undefined ? null : <Holding api={api} tab={tab.id} now={address} tool={tool} />;
}

/** `now`: where the page is. It can go elsewhere at any moment, also right under a press, so the picture stays until the owner ends it. */
function Holding({ api, tab, now, tool }: { readonly api: StudioBridge; readonly tab: number; readonly now: string | undefined; readonly tool: HoldTool }) {
  const [waited] = useState(() => waiting(api));
  const [address] = useState(waited?.address ?? now ?? "");
  const gone = now !== address;
  const [still, setStill] = useState<OwnPageStill | undefined>(waited?.still);
  const { parts, gaps, drawings, drawing, leaving } = useHeld(api, tab, address);
  const [hand, setHand] = useState(HAND);
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Words are being typed on it. */
  const [typing, setTyping] = useState(false);
  const drawn = standing(drawing);
  const kept = drawn.length > 0;
  const [measured, setMeasured] = useState<Measured | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);
  /** `sure`: also with something drawn. */
  const end = useCallback(
    (sure = false) => {
      if (adding && !sure) return;
      if (sure) hold(api, tab, undefined);
      else leave(api, tab, now);
      // The button that began it is still there; what had the keyboard here isn't.
      if (sure || gone || !kept) document.querySelector<HTMLElement>(tool === "draw" ? ".hold-draw" : ".hold-select")?.focus();
    },
    [api, tab, tool, kept, adding, gone, now],
  );
  const addPicture = async (): Promise<void> => {
    if (still?.ok !== true || adding) return;
    setAdding(true);
    const picture = await drawnOn(still, drawn).catch(() => null);
    setAdding(false);
    // The owner went to another tab meanwhile, and may be drawing there.
    if (!isDrawing(api, tab, drawing)) return;
    setFailed(picture === null);
    if (picture === null) return;
    addDrawing(api, { tab, address, picture, words: wordsOf(drawn) });
    end(true);
  };
  const choose = (name: HoldTool): void => {
    setMeasured(undefined);
    hold(api, tab, name);
  };

  useEffect(() => {
    if (waited !== undefined) return undefined;
    let over = false;
    void api.ownTabs?.still?.(tab, address).catch((): OwnPageStill => ({ ok: false, why: "unread" })).then((got) => {
      if (over) return;
      setStill(got);
      if (got.ok) drawOn(api, { address, still: got });
    });
    return () => {
      over = true;
    };
  }, [api, tab, address, waited]);
  // In a page of another size things lie elsewhere, so the picture no longer says where. A drawing is the owner's work and stays: it is on
  // the picture. So does one that is only begun, or was just taken back.
  const [worked, setWorked] = useState(false);
  if (!worked && (typing || drawing.marks.length > 0)) setWorked(true);
  useEffect(() => {
    const place = box.current?.parentElement?.querySelector(":scope > .own-page");
    if (still?.ok !== true || worked || !(place instanceof Element) || typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(([entry]) => {
      const size = entry?.contentRect;
      if (size !== undefined && (Math.abs(size.width - still.width) > 2 || Math.abs(size.height - still.height) > 2)) hold(api, tab, undefined);
    });
    watch.observe(place);
    return () => watch.disconnect();
  }, [api, tab, still, worked]);
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !modalOpen()) end();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [end]);

  if (still === undefined) return null;
  const full = gaps.length >= GAPS_MAX;
  return (
    <div ref={box} className="held" style={still.ok ? { height: still.height } : undefined} data-testid="held">
      {!still.ok ? null : (
        <div className="held-sheet" style={{ width: still.width, left: `max(0px, (100% - ${still.width}px) / 2)` }}>
          {gone ? (
            <div className="held-layer" data-testid="held-gone">
              <img src={still.picture} alt="" draggable={false} />
            </div>
          ) : tool === "draw" ? (
            <Sheet still={still} drawing={drawing} hand={hand} off={adding} onDrawing={(next) => draw(api, next)} onHand={setHand} onTyping={setTyping} />
          ) : tool === "select" ? (
            <Selecting
              still={still}
              full={parts.length >= PARTS_MAX}
              onAdd={async (index, note) => {
                const part = still.parts[index];
                if (part === undefined) return;
                const { at, ...what } = part;
                addPart(api, { tab, address, part: what, note, picture: await cropOf(still.picture, at).catch(() => null) });
              }}
            />
          ) : (
            <Measuring still={still} measured={measured} onMeasure={setMeasured} />
          )}
        </div>
      )}
      <div className="held-bar" role="toolbar" aria-label="Tools for this page" data-testid="held-bar">
        {gone ? (
          <p role="status">The page has gone elsewhere.</p>
        ) : leaving ? (
          <p role="alert">Throw your drawing away?</p>
        ) : still.ok ? (
          <>
            <div className="held-tools">
              {(["select", "draw", "measure"] as const).map((name) => (
                <button key={name} type="button" aria-label={NAMES[name]} aria-pressed={tool === name} onClick={() => choose(name)}>
                  <Glyph className="held-glyph">{GLYPHS[name]}</Glyph>
                  <span>{NAMES[name]}</span>
                </button>
              ))}
            </div>
            {tool === "draw" ? <DrawTools drawing={drawing} hand={hand} off={adding} onDrawing={(next) => draw(api, next)} onHand={setHand} /> : null}
            {tool === "draw" && drawings.length === 0 && !failed ? null : <p role="status">{tool === "draw" ? (failed ? "Studio couldn't make this picture." : "One picture is the most for one question.") : tool === "measure" && measured !== undefined ? (full ? "Ten distances are the most for one question." : `${gapName(measured.gap)} ${gapWay(measured.gap)}.`) : HINTS[tool]}</p>}
            {tool === "measure" && measured !== undefined ? (
              <Button
                size="row"
                disabled={full}
                onClick={() => {
                  addGap(api, { tab, address, gap: measured.gap });
                  setMeasured(undefined);
                }}
              >
                Add
              </Button>
            ) : null}
          </>
        ) : (
          <p role="status">{NO_TEXT[still.why]}</p>
        )}
        {leaving && !gone ? (
          <>
            <Button size="row" onClick={() => end(true)}>
              Throw it away
            </Button>
            <Button size="row" variant="primary" onClick={() => stay(api)}>
              Keep drawing
            </Button>
          </>
        ) : tool === "draw" && kept && !gone ? (
          <Button key="add" size="row" variant="primary" loading={adding} disabled={drawings.length > 0} onClick={() => void addPicture()}>
            Add picture
          </Button>
        ) : (
          // Another button than "Add picture": a press that also ends the typing must not become that one.
          <Button key="done" size="row" variant="primary" onClick={() => end(gone)}>
            Done
          </Button>
        )}
      </div>
    </div>
  );
}

const frame = ({ x, y, width, height }: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): CSSProperties => ({ left: x, top: y, width, height });

/** Where on the picture the pointer is. */
function spot(event: PointerEvent<HTMLElement>): readonly [number, number] {
  const at = event.currentTarget.getBoundingClientRect();
  return [event.clientX - at.left, event.clientY - at.top];
}

/** The picture, and the part that is pointed at. The arrow keys go from part to part, and Enter takes one. */
function Picture({ still, label, at, chosen, onPoint, onTake, onDown, onUp }: {
  readonly still: Still;
  readonly label: string;
  readonly at: number | undefined;
  readonly chosen?: number | undefined;
  readonly onPoint: (index: number | undefined) => void;
  readonly onTake: (index: number) => void;
  readonly onDown?: (index: number | undefined) => void;
  readonly onUp?: (index: number | undefined) => void;
}) {
  const id = useId();
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => layer.current?.focus({ preventScroll: true }), []);
  const { parts } = still;
  const part = at === undefined ? undefined : parts[at];
  const key = (event: KeyboardEvent): void => {
    const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (step !== 0 && parts.length > 0) onPoint(at === undefined ? (step > 0 ? 0 : parts.length - 1) : (at + step + parts.length) % parts.length);
    else if ((event.key === "Enter" || event.key === " ") && at !== undefined && !event.repeat) onTake(at);
    else return;
    event.preventDefault();
  };
  const pointed = (event: PointerEvent<HTMLElement>): number | undefined => partAt(parts, ...spot(event));
  return (
    <div
      ref={layer}
      className="held-picture"
      role="listbox"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={part === undefined ? undefined : `${id}-part`}
      data-testid="held-picture"
      onKeyDown={key}
      onPointerMove={(event) => onPoint(pointed(event))}
      // A drag measures here. It must not mark text as well.
      onMouseDown={(event) => {
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        onDown?.(pointed(event));
      }}
      onPointerUp={(event) => {
        if (event.button !== 0) return;
        const index = pointed(event);
        if (onUp !== undefined) onUp(index);
        else if (index !== undefined) onTake(index);
      }}
    >
      <img src={still.picture} alt="" draggable={false} />
      {chosen === undefined || chosen === at || parts[chosen] === undefined ? null : <div className="held-part" data-chosen="" style={frame(parts[chosen].at)} />}
      {part === undefined ? null : (
        <div id={`${id}-part`} className="held-part" role="option" aria-selected={chosen === at} aria-label={partName(part)} aria-setsize={parts.length} aria-posinset={(at ?? 0) + 1} data-chosen={chosen === at ? "" : undefined} style={frame(part.at)}>
          <span className="held-kind" data-inside={part.at.y < 18 ? "" : undefined}>
            {part.kind}
          </span>
        </div>
      )}
    </div>
  );
}

function Selecting({ still, full, onAdd }: { readonly still: Still; readonly full: boolean; readonly onAdd: (index: number, note: string) => Promise<void> }) {
  const [at, setAt] = useState<number | undefined>(undefined);
  const [chosen, setChosen] = useState<number | undefined>(undefined);
  const layer = useRef<HTMLDivElement>(null);
  const part = chosen === undefined ? undefined : still.parts[chosen];
  const again = (): void => {
    setChosen(undefined);
    layer.current?.querySelector<HTMLElement>(".held-picture")?.focus({ preventScroll: true });
  };
  return (
    <div ref={layer} className="held-layer">
      <Picture still={still} label="Parts of the page. Go through them with the arrow keys, and press Enter to choose one." at={part === undefined ? at : chosen} chosen={chosen} onPoint={(index) => part === undefined && setAt(index)} onTake={setChosen} />
      {part === undefined || chosen === undefined ? null : <PartCard key={chosen} still={still} index={chosen} full={full} onAdd={onAdd} onClose={again} />}
    </div>
  );
}

function PartCard({ still, index, full, onAdd, onClose }: { readonly still: Still; readonly index: number; readonly full: boolean; readonly onAdd: (index: number, note: string) => Promise<void>; readonly onClose: () => void }) {
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  const part = still.parts[index];
  if (part === undefined) return null;
  const { at } = part;
  const { width, height, edge, bar } = CARD;
  // Beside the part where there is room, else over it, and always whole.
  const right = at.x + at.width + edge;
  const left = right + width + edge <= still.width ? right : at.x - edge - width >= edge ? at.x - edge - width : Math.max(edge, Math.min(at.x + edge, still.width - width - edge));
  const top = Math.max(edge, Math.min(at.y - 16, still.height - height - bar));
  const add = async (): Promise<void> => {
    if (full || adding) return;
    setAdding(true);
    await onAdd(index, ownLine(note));
    onClose();
  };
  return (
    <form
      className="held-card"
      role="dialog"
      aria-label={partName(part)}
      style={{ left, top, width }}
      data-testid="held-card"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") onClose();
        else if (event.key === "Enter" && event.target === field.current) void (event.repeat || add());
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="ask-top">
        <h2>{partName(part)}</h2>
        <button type="button" className="own-row-button" aria-label="Close" onClick={onClose}>
          <Glyph className="own-row-glyph">
            <path d="M18 6 6 18M6 6l12 12" />
          </Glyph>
        </button>
      </div>
      <p className="held-looks">{partLooks(part)}</p>
      <textarea ref={field} className="ask-question" rows={2} aria-label="Your note on this part" placeholder="Your note, if you have one" maxLength={NOTE_MAX} value={note} onChange={(event) => setNote(event.currentTarget.value.replace(/\s*\n\s*/g, " "))} />
      <p className="eye-top">
        <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
        <span>{full ? "Five parts are the most for one question." : "Nothing has left yet."}</span>
      </p>
      <div className="eye-acts">
        <Button type="submit" size="row" variant="primary" disabled={full} loading={adding}>
          Add
        </Button>
        <Button size="row" onClick={onClose}>
          Choose another
        </Button>
      </div>
    </form>
  );
}

function Measuring({ still, measured, onMeasure }: { readonly still: Still; readonly measured: Measured | undefined; readonly onMeasure: (measured: Measured | undefined) => void }) {
  const [at, setAt] = useState<number | undefined>(undefined);
  const [from, setFrom] = useState<number | undefined>(undefined);
  /** From the press to its end. */
  const dragging = useRef(false);
  const { parts, scale } = still;
  const to = (index: number | undefined, start = from): Measured | undefined => {
    const [a, b] = [start === undefined ? undefined : parts[start], index === undefined ? undefined : parts[index]];
    return a === undefined || b === undefined ? undefined : between(a.at, b.at, scale);
  };
  const take = (index: number | undefined): void => {
    const got = to(index);
    onMeasure(got);
    // The first of two, or the two don't lie apart: then it begins again there.
    setFrom(got === undefined ? index : undefined);
  };
  const shown = measured ?? to(at);
  const line = shown?.line;
  const down = shown?.gap.way === "down";
  return (
    <div className="held-layer">
      <Picture
        still={still}
        label="Parts of the page. Go through them with the arrow keys, and press Enter on two of them to measure between them."
        at={at}
        chosen={from}
        onPoint={setAt}
        onTake={take}
        onDown={(index) => {
          dragging.current = true;
          setAt(index);
          // A second press after a first one ends there; else this one begins.
          if (from === undefined || to(index) === undefined) {
            onMeasure(undefined);
            setFrom(index);
          }
        }}
        onUp={(index) => {
          if (!dragging.current) return;
          dragging.current = false;
          if (index !== from) take(index);
        }}
      />
      {line === undefined || shown === undefined ? null : (
        <div className="held-line" data-way={shown.gap.way} data-testid="held-line" style={down ? { left: line.x, top: line.y, height: line.length } : { left: line.x, top: line.y, width: line.length }}>
          <span data-side={down && line.x > still.width - 110 ? "left" : undefined} data-under={!down && line.y < 34 ? "" : undefined}>
            {gapName(shown.gap)}
          </span>
        </div>
      )}
    </div>
  );
}
