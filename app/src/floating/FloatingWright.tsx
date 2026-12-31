// Wright above other apps (D323): what the small window draws. It knows only what it is told (`shape.ts`), says which button was
// pressed, and never what a card holds.
import { useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import type { FloatingMic, FloatingState } from "../api/contract";
import { Glyph } from "../components/Glyph";
import { WrightFigure } from "../shell/WrightFigure";
import type { WrightPose } from "../shell/WrightFigure";
import type { FloatingButton, FloatingPage, FloatingView, TalkButton } from "./shape";

const POSE: Readonly<Record<FloatingState, WrightPose>> = { starting: "idle", listening: "listen", working: "work", speaking: "speak", muted: "muted", hold: "muted", needs: "idle" };
/** Moved less than this, a press on Wright is a click. */
const DRAG_FROM = 4;

const Voice = () => (
  <Glyph className="floating-glyph">
    <path d="M4 10v4h3l5 4V6L7 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />
  </Glyph>
);
const Mic = ({ off = false }: { readonly off?: boolean }) => (
  <Glyph className="floating-glyph">
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
    {off ? <path d="m3 3 18 18" /> : null}
  </Glyph>
);
const Level = ({ level }: { readonly level: number }) => (
  <span className="talk-level" data-level={level} aria-hidden="true">
    <i />
    <i />
    <i />
    <i />
    <i />
  </span>
);

interface MicLook {
  readonly press: TalkButton;
  readonly words: string;
  readonly icon: ReactNode;
  readonly lit: boolean;
}
const MIC: Readonly<Record<Exclude<FloatingMic, "none">, MicLook>> = {
  mute: { press: "mute", words: "Mute", icon: <Mic />, lit: false },
  unmute: { press: "unmute", words: "Unmute", icon: <Mic off />, lit: true },
  "carry-on": { press: "carry-on", words: "Carry on", icon: <Glyph className="floating-glyph"><path d="M8 5v14l11-7z" fill="currentColor" /></Glyph>, lit: true },
  opening: { press: "mute", words: "The microphone is opening. Press to stay muted", icon: <Mic />, lit: false },
};

/** Made small, the sign on Wright's corner. The microphone comes first: whether it is on is what the owner has to know. */
function badge({ state, mic, level }: FloatingView): readonly [ReactNode, string] {
  if (state === "needs") return ["!", "something needs you"];
  if (mic === "carry-on") return [<Glyph key="b" className="floating-glyph"><path d="M8 5v14M16 5v14" strokeWidth="3" /></Glyph>, "on hold"];
  if (mic === "unmute") return [<Mic key="b" off />, "muted"];
  if (state === "speaking") return [<Voice key="b" />, "Wright speaks"];
  if (state === "listening") return [<Level key="b" level={level} />, "listening"];
  return [<Glyph key="b" className="floating-glyph"><path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="4" /></Glyph>, state === "working" ? "working" : "getting ready"];
}

export function FloatingWright({ view, page }: { readonly view: FloatingView; readonly page: FloatingPage }) {
  const { state, mic, title, words, level, small, keys } = view;
  const first = useRef<HTMLButtonElement>(null);
  const from = useRef<{ readonly x: number; readonly y: number; moved: boolean } | undefined>(undefined);
  // The owner asked for it from the menu, and another form has other buttons.
  useEffect(() => {
    if (keys) first.current?.focus();
  }, [keys, small]);
  useEffect(() => {
    if (!keys) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") page.press("keys-off");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keys, page]);

  // It can be dragged by all of it that is no button, and made small by Wright too.
  const down = (event: PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || (event.target as Element).closest("button:not(.floating-small)") !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    from.current = { x: event.screenX, y: event.screenY, moved: false };
    page.drag("start");
  };
  const move = (event: PointerEvent<HTMLElement>): void => {
    const start = from.current;
    if (start === undefined) return;
    if (!start.moved && Math.hypot(event.screenX - start.x, event.screenY - start.y) < DRAG_FROM) return;
    start.moved = true;
    page.drag("move");
  };
  const up = (): void => {
    const start = from.current;
    if (start === undefined) return;
    from.current = undefined;
    page.drag("end");
    if (small && !start.moved) page.press("big");
  };
  // A drag over the words moves the window. It doesn't select them.
  const plain = (event: MouseEvent<HTMLElement>): void => {
    if ((event.target as Element).closest("button") === null) event.preventDefault();
  };
  const drags = { onMouseDown: plain, onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const button = (press: FloatingButton, name: string, icon: ReactNode, className = "", ref?: typeof first, tip = name) => (
    <button ref={ref} type="button" className={className} aria-label={name} title={tip} onClick={() => page.press(press)}>
      {icon}
    </button>
  );

  if (small) {
    const [sign, says] = badge(view);
    return (
      <main className="floating" data-small="" aria-label="Talk with Wright" {...drags}>
        {/* With the pointer `up` opens it, so a drag doesn't. A key's click has no pointer (`detail` 0). */}
        <button ref={first} type="button" className="floating-small" aria-label={`Open Wright: ${says}`} onClick={(event) => (event.detail === 0 ? page.press("big") : undefined)}>
          <WrightFigure pose={POSE[state]} />
          <span className="floating-badge" data-state={state} aria-hidden="true">
            {sign}
          </span>
        </button>
        <span className="vh" role="status">{title}</span>
      </main>
    );
  }
  const look = mic === "none" ? undefined : MIC[mic];
  const sign = state === "listening" ? <Level level={level} /> : state === "speaking" ? <Voice /> : null;
  return (
    <main className="floating" data-state={state} data-keys={keys ? "" : undefined} aria-label="Talk with Wright" {...drags}>
      <div className="floating-card">
        <WrightFigure pose={POSE[state]} />
        {sign === null ? null : <span className="floating-sign">{sign}</span>}
        <p title={words}>
          <b role="status" className={sign === null ? undefined : "vh"}>{title}</b> {words}
        </p>
        {state === "needs" ? <button ref={first} type="button" className="floating-go" onClick={() => page.press("open")}>Open Studio</button> : null}
        {look === undefined ? null : button(look.press, look.words, look.icon, look.lit ? "floating-lit" : "", state === "needs" ? undefined : first)}
        {button("end", "End talk", <span className="talk-square" />, "", look === undefined && state !== "needs" ? first : undefined)}
      </div>
      <div className="floating-tools" role="group" aria-label="This window">
        {button("open", "Go back to Studio", <Glyph className="floating-glyph"><rect x="3" y="4.5" width="18" height="15" rx="3" /><path d="m14.5 15.5-5-5M9.5 14.5v-4h4" /></Glyph>)}
        {button("small", "Make it small", <Glyph className="floating-glyph"><path d="M6 12h12" /></Glyph>)}
        {button("hide", "Hide it", <Glyph className="floating-glyph"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11" /></Glyph>, "", undefined, "Hide it. The talk goes on")}
      </div>
    </main>
  );
}
