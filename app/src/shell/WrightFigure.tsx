// Wright, large (D216): the same animal the owner picked for the small icon, drawn for a talk. The drawings and the
// thread's shapes are the approved mockup's (`docs/design/mockups/voice-mode.html`, `BODY`, `SEA` and `THREAD`).
// It is still. A change of state gives one short gesture (`talk.css`), and none with reduced motion.
import type { WrightLook } from "../components/Avatar/creatures";
import { useWrightLook } from "../components/Avatar/look";
import { Glyph } from "../components/Glyph";

export type WrightPose = "idle" | "listen" | "work" | "speak" | "muted";

interface Drawing {
  /** The filled shape, its outline and its light lines. */
  readonly fill: string;
  readonly outline: string;
  readonly lines: string;
  /** Jellyfish is the small icon's drawing, enlarged. */
  readonly enlarged?: string;
  readonly crown: string;
  readonly eyes: readonly (readonly [number, number])[];
  /** Where the thread starts, and where the sound marks stand. */
  readonly thread: string;
  readonly sound: readonly [number, number];
}

const CROWN = "M0 0l3-14 8 7 6-12 5 12 8-6 1 15z";
const BODY: Readonly<Record<WrightLook, Drawing>> = {
  whale: {
    fill: "M22 54c0-20 16-30 36-30s34 11 34 28-15 28-36 28S22 72 22 54zM26 46C14 44 7 36 5 24c8 1 13 5 16 11 4-6 10-9 17-8-2 9-6 15-12 19z",
    outline: "M22 54c0-20 16-30 36-30s34 11 34 28-15 28-36 28S22 72 22 54zM26 46C14 44 7 36 5 24c8 1 13 5 16 11 4-6 10-9 17-8",
    lines: "M40 70c14 6 32 5 44-3M44 62c12 4 28 3 40-3M52 80c-2 6-7 9-12 9",
    crown: "translate(56 25)",
    eyes: [[77, 48]],
    thread: "20 60",
    sound: [95, 50],
  },
  spool: {
    fill: "M26 14h44a5 5 0 0 1 0 12H26a5 5 0 0 1 0-12zM26 72h44a5 5 0 0 1 0 12H26a5 5 0 0 1 0-12zM32 26h32c7 15 7 31 0 46H32c-7-15-7-31 0-46z",
    outline: "M26 14h44a5 5 0 0 1 0 12H26a5 5 0 0 1 0-12zM26 72h44a5 5 0 0 1 0 12H26a5 5 0 0 1 0-12zM32 26c-7 15-7 31 0 46M64 26c7 15 7 31 0 46",
    lines: "M30 33h36M28 40h11M57 40h11M28 56h40M29 63h38",
    crown: "translate(37 15) scale(.7)",
    eyes: [[57, 48], [41, 48]],
    thread: "27 66",
    sound: [76, 48],
  },
  jellyfish: {
    fill: "M6 15a10 8 0 0 1 20 0c-3 2-7 3-10 3s-7-1-10-3z",
    outline: "M6 15a10 8 0 0 1 20 0c-3 2-7 3-10 3s-7-1-10-3z",
    lines: "M10 18c-1 4 1 7 0 11M14 19c-1 4 1 7 0 10M18 19c1 4-1 7 0 10M22 18c1 4-1 7 0 11M10 12c2-2 10-2 12 0",
    enlarged: "translate(15 8) scale(2.8)",
    crown: "translate(44 31)",
    eyes: [[51.4, 47], [68.2, 47]],
    thread: "32 52",
    sound: [92, 46],
  },
};
const THREAD: Readonly<Record<WrightPose, string>> = {
  idle: "c-9 3-12 12-6 20",
  listen: "c-9 3-12 12-6 20",
  speak: "c-9 3-12 12-6 20",
  muted: "c-4 6-3 14-2 24",
  work: "c-14-2-18 13-8 17s18-9 7-12-15 10-4 14",
};

/** Decorative: the words beside it say the state. */
export function WrightFigure({ pose }: { readonly pose: WrightPose }) {
  const look = useWrightLook();
  const { fill, outline, lines, enlarged, crown, eyes, thread, sound } = BODY[look];
  const [x, y] = sound;
  return (
    <span className="wright-figure" data-pose={pose} data-look={look} aria-hidden="true">
      <svg viewBox="0 0 120 96">
        <g className="wright-figure-body">
          <g transform={enlarged} className={enlarged === undefined ? undefined : "wright-figure-enlarged"}>
            <path className="wright-figure-fill" d={fill} />
            <path className="wright-figure-outline" d={outline} />
            <path className="wright-figure-lines" d={lines} />
          </g>
          <path className="wright-figure-crown" transform={crown} d={CROWN} />
          {eyes.map(([cx, cy]) =>
            pose === "muted" ? (
              <path key={cx} className="wright-figure-thread" d={`M${cx - 4} ${cy}h8`} />
            ) : (
              <circle key={cx} className="wright-figure-eye" cx={cx} cy={cy} r={pose === "listen" ? 4.6 : 3.8} />
            ),
          )}
          <path className="wright-figure-thread" d={`M${thread} ${THREAD[pose]}`} />
        </g>
        {pose === "listen" ? <path className="wright-figure-thread" d={`M${x + 4} ${y - 7}c5 4 5 10 0 14M${x + 11} ${y - 13}c9 8 9 18 0 26`} /> : null}
        {pose === "muted" ? <path className="wright-figure-thread" d={`M${x + 5} ${y - 5}l10 10M${x + 15} ${y - 5}l-10 10`} /> : null}
        {pose === "speak" ? <path className="wright-figure-thread wright-figure-mouth" d={`M${x + 3} ${y}q3-9 6 0t6 0 6 0`} /> : null}
      </svg>
    </span>
  );
}

/** The same animals in the bottom bar's 24px line-icon frame: the avatar's stitches and thread blur at that size. */
const MARK: Readonly<Record<WrightLook, { readonly body: string; readonly eyes: readonly (readonly [number, number])[] }>> = {
  whale: { body: "M6.5 15.5a7.5 5.7 0 0 1 15 0a7.5 5.7 0 0 1-15 0c-2-.6-3.4-2-4-4.5v9c.6-2.5 2-3.9 4-4.5", eyes: [[17.6, 14.4]] },
  spool: { body: "M5.5 8.5h13v2.5h-13zM5.5 19.5h13v2.5h-13zM8 11c-1 3-1 5.5 0 8.5M16 11c1 3 1 5.5 0 8.5", eyes: [[10.2, 15.2], [13.8, 15.2]] },
  jellyfish: { body: "M4 15a8 6.3 0 0 1 16 0c-2 1.2-5 1.7-8 1.7s-6-.5-8-1.7zM7.5 17.2c-.7 1.9.7 3.3 0 5.3M12 17.5v5M16.5 17.2c.7 1.9-.7 3.3 0 5.3", eyes: [[9.5, 13], [14.5, 13]] },
};
/** Where the crown's middle stands: over the whale's head, not over the drawing's middle. */
const MARK_CROWN: Readonly<Record<WrightLook, number>> = { whale: 14, spool: 12, jellyfish: 12 };

/** Wright as one of the bottom bar's icons. Decorative: the button names it. */
export function WrightMark() {
  const look = useWrightLook();
  const { body, eyes } = MARK[look];
  return (
    <Glyph className={`wright-mark wright-mark-${look}`}>
      <path d={body} />
      <path className="wright-mark-solid" d={`M${MARK_CROWN[look] - 3.5} 6.5l-1-4.5 2.5 1.7 2-2.7 2 2.7 2.5-1.7-1 4.5z`} />
      {eyes.map(([x, y]) => (
        <circle key={x} className="wright-mark-solid" cx={x} cy={y} r="1.2" />
      ))}
    </Glyph>
  );
}
