// Drawing on the still of the owner's page (D306): the sheet to draw on, and its tools in the bar. The page below learns nothing.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";
import { Glyph } from "../../components/Glyph";
import { ownLine } from "../../api/hidden-characters";
import { DRAW } from "./glyphs";
import type { Still } from "./held";
import { INKS, LETTERS, WORDS_MAX, WORD_MAX, again, back, isMark, paint, standing, withMark, wordsOf } from "./marks";
import type { Drawing, Ink, Mark, Spot, Tip } from "./marks";

const TIPS: readonly (readonly [Tip, string, ReactNode])[] = [
  ["pen", "Pen", DRAW],
  ["arrow", "Arrow", <path key="arrow" d="M6 18 18 6M9 6h9v9" />],
  ["box", "Box", <path key="box" d="M4 6h16v12H4Z" />],
  ["text", "Text", <path key="text" d="M5 6h14M12 6v13" />],
];

export interface Hand {
  readonly tip: Tip;
  readonly ink: Ink;
  readonly hidden: boolean;
}
export const HAND: Hand = { tip: "pen", ink: "red", hidden: false };

interface Props {
  readonly drawing: Drawing;
  readonly hand: Hand;
  readonly onDrawing: (drawing: Drawing) => void;
  readonly onHand: (hand: Hand) => void;
  /** The picture is being made: nothing more is drawn on it. */
  readonly off: boolean;
}

export function DrawTools({ drawing, hand, onDrawing, onHand, off }: Props) {
  const button = (label: string, glyph: ReactNode, press: () => void, more: { readonly pressed?: boolean; readonly off?: boolean } = {}): ReactNode => (
    <button key={label} type="button" className="draw-tool" aria-label={label} title={label} aria-pressed={more.pressed} disabled={off || more.off} onClick={press}>
      <Glyph className="held-glyph">{glyph}</Glyph>
    </button>
  );
  return (
    <div className="draw-tools" data-testid="draw-tools">
      <div role="group" aria-label="Draw with">
        {TIPS.map(([tip, label, glyph]) => button(label, glyph, () => onHand({ ...hand, tip, hidden: false }), { pressed: hand.tip === tip }))}
      </div>
      <div role="group" aria-label="Colour">
        {(Object.keys(INKS) as Ink[]).map((ink) => (
          <button key={ink} type="button" className="draw-ink" aria-label={`${ink.charAt(0).toUpperCase()}${ink.slice(1)}`} title={`${ink.charAt(0).toUpperCase()}${ink.slice(1)}`} aria-pressed={hand.ink === ink} disabled={off} onClick={() => onHand({ ...hand, ink, hidden: false })}>
            <span style={{ background: INKS[ink] }} />
          </button>
        ))}
      </div>
      <div role="group" aria-label="Your drawing">
        {button("Take back", <path d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3" />, () => onDrawing(back(drawing)), { off: drawing.upTo === 0 })}
        {button("Draw it again", <path d="m16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3" />, () => onDrawing(again(drawing)), { off: drawing.upTo === drawing.marks.length })}
        {button("Hide the drawing", <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" />, () => onHand({ ...hand, hidden: !hand.hidden }), { pressed: hand.hidden, off: drawing.upTo === 0 })}
      </div>
    </div>
  );
}

/** Where on the sheet the pointer is, never beside it. */
function spot(event: PointerEvent<HTMLElement>, { width, height }: Still): Spot {
  const at = event.currentTarget.getBoundingClientRect();
  return [Math.max(0, Math.min(width, event.clientX - at.left)), Math.max(0, Math.min(height, event.clientY - at.top))];
}

export function Sheet({ still, drawing, hand, onDrawing, onHand, off, onTyping }: Props & { readonly still: Still; readonly onTyping: (typing: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState<Mark | undefined>(undefined);
  /** The same at once: several moves can come before it is drawn again. */
  const latest = useRef<Mark | undefined>(undefined);
  /** Where words are being typed. */
  const [at, setAt] = useState<Spot | undefined>(undefined);
  const [typed, setTyped] = useState("");
  const writing = useRef(false);
  const full = wordsOf(standing(drawing)).length >= WORDS_MAX;

  useLayoutEffect(() => {
    const el = canvas.current;
    const sharp = window.devicePixelRatio || 1;
    if (el === null) return;
    [el.width, el.height] = [Math.round(still.width * sharp), Math.round(still.height * sharp)];
    const pen = el.getContext("2d");
    if (pen === null || hand.hidden) return;
    pen.scale(sharp, sharp);
    paint(pen, [...standing(drawing), ...(now === undefined ? [] : [now])]);
  }, [still, drawing, hand.hidden, now]);
  useEffect(() => {
    if (at === undefined) return;
    writing.current = true;
    field.current?.focus({ preventScroll: true });
  }, [at]);
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.altKey || (event.target instanceof HTMLElement && event.target.closest("input, textarea") !== null)) return;
      event.preventDefault();
      onDrawing(event.shiftKey ? again(drawing) : back(drawing));
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [drawing, onDrawing]);

  /** Ends the typing, once: the field also loses the keyboard when it goes. */
  const end = (keep: boolean): void => {
    if (!writing.current) return;
    writing.current = false;
    const words = ownLine(typed);
    if (keep && at !== undefined && words !== "") onDrawing(withMark(drawing, { tip: "text", ink: hand.ink, at, words, room: still.width - 8 }));
    setAt(undefined);
    setTyped("");
    onTyping(false);
  };
  const set = (mark: Mark | undefined): void => setNow((latest.current = mark));
  const drawTo = (event: PointerEvent<HTMLElement>): void => {
    const mark = latest.current;
    if (mark === undefined || mark.tip === "text") return;
    const here = spot(event, still);
    set(mark.tip === "box" ? { ...mark, to: here } : { ...mark, path: [...mark.path, here] });
  };
  return (
    <div className="held-layer">
      <img src={still.picture} alt="" draggable={false} />
      <canvas
        ref={canvas}
        className="draw-sheet"
        data-tip={hand.tip}
        aria-label={`The page, with ${standing(drawing).length} ${drawing.upTo === 1 ? "thing" : "things"} drawn on it`}
        role="img"
        data-testid="draw-sheet"
        onPointerDown={(event) => {
          if (event.button !== 0 || off) return;
          event.preventDefault();
          if (hand.hidden) onHand({ ...hand, hidden: false });
          // A press beside the words ends them.
          if (at !== undefined) return end(true);
          const here = spot(event, still);
          if (hand.tip === "text") {
            if (full) return;
            onTyping(true);
            return setAt(here);
          }
          event.currentTarget.setPointerCapture?.(event.pointerId);
          set(hand.tip === "box" ? { tip: "box", ink: hand.ink, from: here, to: here } : { tip: hand.tip, ink: hand.ink, path: [here] });
        }}
        onPointerMove={drawTo}
        onPointerUp={(event) => {
          drawTo(event);
          const mark = latest.current;
          if (mark !== undefined && isMark(mark)) onDrawing(withMark(drawing, mark));
          set(undefined);
        }}
        onPointerCancel={() => set(undefined)}
      />
      {at === undefined ? null : (
        <input
          ref={field}
          className="draw-words"
          aria-label="Your words on the page"
          maxLength={WORD_MAX}
          style={{ left: at[0], top: at[1] - LETTERS, color: INKS[hand.ink], width: `max(120px, ${typed.length + 2}ch)`, maxWidth: Math.max(60, still.width - at[0]) }}
          value={typed}
          onChange={(event) => setTyped(event.currentTarget.value)}
          onBlur={() => end(true)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.preventDefault();
            event.stopPropagation();
            end(event.key === "Enter");
          }}
        />
      )}
    </div>
  );
}
