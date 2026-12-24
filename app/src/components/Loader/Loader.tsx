// The loading system (docs/design/design-system/components/Loader, D192), drawn from the logo's ribbon.
//
// - Part of a screen, or one action, is loading: the Travelling twist. `Loader` in a button or a row, `LoadingLine` for
//   one line of words, `Loading` round a section's skeleton of `Bar`s.
// - Studio itself is starting, or a whole screen is loading: Running light (`LargeLoader`). It stands in for the
//   skeletons and never sits above them, so an area only ever shows one of the two.
//
// Only `transform` moves, in steps, in CSS. Each loader moves for a short while and rests; the words carry a long wait.
// `motion.ts` freezes them while the window is not in front and on an overloaded Mac.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import "./Loader.css";
import { TWIST_BOX, TWIST_FRAMES, TWIST_PATH } from "./twist";

/** The words change this often, and nothing else re-renders during a wait. */
export const WAIT_STEP_S = 5;
/** From here a wait offers a way out. */
export const WAY_OUT_S = 15;

export interface LoaderProps {
  readonly size?: 14 | 16;
  /** How many times the twist goes round before it rests. */
  readonly turns?: number;
  readonly testId?: string;
}

/** The small loader. Decorative: the button's or the line's own words say what is loading. */
export function Loader({ size = 14, turns = 10, testId }: LoaderProps) {
  return (
    <span className="ld" data-size={size} data-testid={testId} aria-hidden="true">
      {/* The span moves, not the svg: Chromium can't move an svg on the compositor, and would wake the page every frame. */}
      <span className="ld-film" style={{ animationIterationCount: turns }}>
        <svg viewBox={`0 0 ${TWIST_BOX * TWIST_FRAMES} ${TWIST_BOX}`}>
          <path d={TWIST_PATH} />
        </svg>
      </span>
    </span>
  );
}

/** At most this many bars of one skeleton move. */
export const MOVING_BARS = 4;

export interface BarProps {
  /** Which moving bar this is, from 0. Leave it out, or pass `MOVING_BARS` or more, for one that stays still. */
  readonly move?: number;
  readonly className?: string;
  readonly width?: string;
}

/** One line of a skeleton: a flat ribbon. A twist passes along it twice, then it rests. */
export function Bar({ move, className, width }: BarProps) {
  const moving = move !== undefined && move < MOVING_BARS;
  return (
    <i className={className === undefined ? "ld-bar" : `ld-bar ${className}`} data-move={moving ? move : undefined} style={width === undefined ? undefined : { width }}>
      {moving ? (
        <>
          <u className="ld-pane ld-pane-back">
            <Pinch />
          </u>
          <u className="ld-pane ld-pane-front">
            <Pinch />
          </u>
        </>
      ) : null}
    </i>
  );
}

/** Where the ribbon turns over: it narrows to its edge and widens again. */
function Pinch() {
  return (
    <svg viewBox="0 0 26 10" preserveAspectRatio="none">
      <path d="M0 0C6 0 9 4.6 13 4.6S20 0 26 0ZM0 10C6 10 9 5.4 13 5.4S20 10 26 10Z" />
    </svg>
  );
}

interface Wait {
  /** Whole steps waited so far, in seconds: 0, 5, 10 and so on. */
  readonly seconds: number;
  readonly stopped: boolean;
  readonly stop: () => void;
  readonly again: () => void;
}

function useWait(): Wait {
  const [seconds, setSeconds] = useState(0);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (stopped) return undefined;
    const timer = setInterval(() => setSeconds((s) => s + WAIT_STEP_S), WAIT_STEP_S * 1000);
    return () => clearInterval(timer);
  }, [stopped]);
  return {
    seconds,
    stopped,
    stop: () => setStopped(true),
    again: () => {
      setSeconds(0);
      setStopped(false);
    },
  };
}

const taken = { line: false, area: false };

/**
 * Whether this one may move. Of all the lines of words on the page one moves at a time, and of all the skeletons one:
 * a screen of twelve settings each being read is twelve still loaders beside one that moves.
 */
function useTurnToMove(kind: keyof typeof taken): boolean {
  const [mine, setMine] = useState(false);
  const held = useRef(false);
  useLayoutEffect(() => {
    if (!taken[kind]) {
      taken[kind] = true;
      held.current = true;
      setMine(true);
    }
    return () => {
      if (held.current) taken[kind] = false;
      held.current = false;
    };
  }, [kind]);
  return mine;
}

const bare = (text: string): string => text.replace(/…$/, "");

/** What assistive tech hears: the text once, then once at 5 and once at 15 seconds. */
function spoken(text: string, wait: Wait): string {
  if (wait.stopped) return "Stopped waiting";
  if (wait.seconds >= WAY_OUT_S) return `${bare(text)}: this is taking a while. You can stop waiting.`;
  return wait.seconds >= WAIT_STEP_S ? `Still waiting: ${bare(text)}` : text;
}

function WayOut({ wait, onRetry }: { readonly wait: Wait; readonly onRetry: (() => void) | undefined }) {
  if (!wait.stopped && wait.seconds < WAY_OUT_S) return null;
  const retry = (): void => {
    wait.again();
    onRetry?.();
  };
  return (
    <span className="ld-out">
      {onRetry !== undefined || wait.stopped ? (
        <button type="button" className="ld-link" onClick={retry} data-testid="loader-retry">
          {onRetry === undefined ? "Wait again" : "Try again"}
        </button>
      ) : null}
      {wait.stopped ? null : (
        <button type="button" className="ld-link" onClick={wait.stop} data-testid="loader-stop">
          Stop waiting
        </button>
      )}
    </span>
  );
}

const STOPPED = "Stopped waiting. It still shows here if it arrives.";

interface WaitProps {
  /** What is being read, as a short line: "Reading the run queue…". */
  readonly text: string;
  readonly testId?: string | undefined;
  /** Starts the read again. Without it the way out is only "Stop waiting". */
  readonly onRetry?: (() => void) | undefined;
}

/** One line of words with the small loader beside it. */
export function LoadingLine({ text, testId, onRetry, className }: WaitProps & { readonly className?: string }) {
  const wait = useWait();
  const moves = useTurnToMove("line");
  return (
    <span className={className === undefined ? "ld-line" : `ld-line ${className}`} data-testid={testId} data-loading="">
      {wait.stopped ? null : <Loader turns={moves ? 3 : 0} />}
      <span aria-hidden={wait.stopped || wait.seconds > 0 ? "true" : undefined} role="status">
        {wait.stopped ? STOPPED : text}
      </span>
      {wait.seconds === 0 && !wait.stopped ? null : (
        <span className="ld-sr" role="status">
          {spoken(text, wait)}
        </span>
      )}
      {wait.stopped || wait.seconds === 0 ? null : <span className="ld-count" aria-hidden="true">{`${wait.seconds} s`}</span>}
      <WayOut wait={wait} onRetry={onRetry} />
    </span>
  );
}

/**
 * The small loader alone, in the exact place of a link or a value that has not been read yet. `children` is what will
 * land there: it holds the room, unseen, so the arrival moves nothing. The words show only if the wait gets long.
 */
export function LoadingSpot({ text, testId, onRetry, className, children }: LoadingProps) {
  const wait = useWait();
  const moves = useTurnToMove("line");
  const long = wait.stopped || wait.seconds >= WAY_OUT_S;
  return (
    <span className={className === undefined ? "ld-spot" : `ld-spot ${className}`} data-testid={testId} data-loading="">
      <span className="ld-sr" role="status">
        {spoken(text, wait)}
      </span>
      {long ? (
        <span className="ld-spot-words">
          <span aria-hidden="true">{wait.stopped ? "Stopped waiting" : bare(text)}</span>
          <WayOut wait={wait} onRetry={onRetry} />
        </span>
      ) : (
        <>
          <span className="ld-spot-room" aria-hidden="true">
            {children}
          </span>
          <Loader turns={moves ? 3 : 0} />
        </>
      )}
    </span>
  );
}

export interface LoadingProps extends WaitProps {
  readonly className?: string;
  /** The skeleton, in the shape of what will land here. */
  readonly children: ReactNode;
}

/** A section whose content has not been read yet. Remove it once there is content, even old content: a refresh never shows it. */
export function Loading({ text, testId, onRetry, className, children }: LoadingProps) {
  const wait = useWait();
  const moves = useTurnToMove("area");
  return (
    <>
      <span className="ld-sr" role="status">
        {spoken(text, wait)}
      </span>
      <div className={className === undefined ? "ld-area" : `ld-area ${className}`} data-testid={testId} data-loading="" data-moves={moves ? "" : undefined} aria-busy={wait.stopped ? undefined : "true"}>
        {wait.stopped ? <p className="ld-stopped">{STOPPED}</p> : children}
        {wait.stopped ? <WayOut wait={wait} onRetry={onRetry} /> : null}
        {wait.stopped || wait.seconds === 0 ? null : (
          // Laid over the skeleton, so the line's arrival moves nothing.
          <div className="ld-wait">
            <div className="ld-wait-line">
              <Loader turns={3} />
              <span aria-hidden="true">{bare(text)}</span>
              <span className="ld-count" aria-hidden="true">{`${wait.seconds} s`}</span>
              <WayOut wait={wait} onRetry={onRetry} />
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export type SkeletonShape = "rows" | "cards" | "text";

/** A skeleton for a section with no shape of its own: list rows, cards, or lines of text. */
export function SkeletonLines({ shape = "rows", count = 4 }: { readonly shape?: SkeletonShape; readonly count?: number }) {
  return (
    <div className="ld-shape" data-shape={shape} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="ld-shape-item">
          <Bar move={i} width={shape === "text" ? `${[92, 78, 86, 54][i % 4]}%` : `${[46, 58, 38, 52][i % 4]}%`} />
          {shape === "text" ? null : <Bar width={`${[72, 64, 80, 60][i % 4]}%`} />}
          {shape === "cards" ? <Bar width="34%" /> : null}
        </div>
      ))}
    </div>
  );
}

/** The large loader: Studio is starting, or a whole screen is loading. */
export function LargeLoader({ text, testId, onRetry, onStop }: WaitProps & { readonly onStop?: () => void }) {
  const wait = useWait();
  const leaving: Wait = { ...wait, stop: onStop ?? wait.stop };
  return (
    <div className="ld-screen" data-testid={testId} data-loading="" aria-busy={wait.stopped ? undefined : "true"}>
      <span className="ld-big" aria-hidden="true">
        {wait.stopped ? null : <span className="ld-strip" />}
      </span>
      <p className="ld-screen-text">
        {wait.stopped ? STOPPED : text}
        {wait.stopped || wait.seconds === 0 ? null : <span className="ld-count">{` ${wait.seconds} s`}</span>}
      </p>
      <span className="ld-sr" role="status">
        {spoken(text, wait)}
      </span>
      {/* The way out's row is kept from the start, so its arrival moves nothing. */}
      <span className="ld-way">
        <WayOut wait={leaving} onRetry={onRetry} />
      </span>
    </div>
  );
}
