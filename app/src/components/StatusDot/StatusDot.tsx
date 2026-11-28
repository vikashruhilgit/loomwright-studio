// StatusDot (docs/design/design-system/components/StatusDot): a mark plus a
// word, the same mark everywhere so the user learns it once. Four kernel
// states (idle, working, waiting on you, paused at cap) and two verified
// outcomes (ok, failed / killed / denied). Every mark sits in the same 16px
// slot: `working` is two rings sliding through each other (a 16×16 SVG, the
// only mark that animates); every other state is an 8px dot centred in it.
//
// Honest status: `ok` renders its dot only when the caller passes
// `verified={{ at }}`, the time the kernel verified the fact, and that time is
// shown in the meta. `state="ok"` without `verified` is a guess, so it renders
// the README's guess form: the word in `ink-tertiary`, no dot. The guess form
// always shows its word, even with `hideLabel`, since there is no dot to carry it.
//
// The state word is always present: visibly, or as the `aria-label` of the
// dot when `hideLabel` is set (the menu bar). Exported for reuse by Toast and List.
import "./StatusDot.css";

export type StatusState = "idle" | "working" | "waiting" | "paused" | "ok" | "failed";

/**
 * The README's words for each state, used when the caller passes no `label`.
 * `ok`'s word never says "verified": the guess form reuses it, and a verified
 * `ok` carries "verified <time>" in its meta instead.
 */
export const STATUS_WORDS: Readonly<Record<StatusState, string>> = {
  idle: "idle",
  working: "working",
  waiting: "waiting on you",
  paused: "paused at cap",
  ok: "ok",
  failed: "failed",
};

export interface StatusDotProps {
  readonly state: StatusState;
  /** The state word ("CI green", "killed"); defaults to the README's word for the state. */
  readonly label?: string;
  /** Move the word into the dot's `aria-label` when space forbids showing it. */
  readonly hideLabel?: boolean;
  /** What makes the state actionable, in caption: the count, the reset time. */
  readonly meta?: string;
  /** Required for `ok` to render as ok: the kernel-verified fact's verification time. */
  readonly verified?: { readonly at: string };
}

type MarkA11y = { readonly role: "img"; readonly "aria-label": string } | { readonly "aria-hidden": "true" };

/**
 * The state's mark. `working` is the two-ring SVG: Ring B is drawn first
 * (underneath), Ring A on top, both the same circle. They carry no animation
 * of their own; StatusDot.css animates two inherited custom properties on the
 * SVG (the `.status-dot` element) and the rings read them.
 */
function Mark({ state, ...a11y }: { readonly state: StatusState } & MarkA11y) {
  if (state === "working") {
    // The slot is an 8px dot's 16×8 footprint, so the row's baseline and the
    // line's height are what every other state gives (StatusDot.css).
    return (
      <span className="status-slot">
        <svg
          className="status-dot"
          data-state={state}
          viewBox="0 0 16 16"
          width="16"
          height="16"
          shapeRendering="geometricPrecision"
          focusable="false"
          {...a11y}
        >
          <circle className="status-ring status-ring-b" cx="8" cy="8" r="4.4" fill="none" strokeWidth="1.4" />
          <circle className="status-ring status-ring-a" cx="8" cy="8" r="4.4" fill="none" strokeWidth="1.4" />
        </svg>
      </span>
    );
  }
  return <span className="status-dot" data-state={state} {...a11y} />;
}

export function StatusDot({ state, label, hideLabel = false, meta, verified }: StatusDotProps) {
  const word = label ?? STATUS_WORDS[state];
  // A verification without a time is not a verification: the meta must name it.
  const verifiedAt = verified?.at.trim() ? verified.at.trim() : undefined;
  const metaParts = [meta, state === "ok" && verifiedAt ? `verified ${verifiedAt}` : undefined].filter(
    (part): part is string => Boolean(part),
  );
  const metaText = metaParts.length > 0 ? metaParts.join(" · ") : undefined;
  const metaNode = metaText ? (
    <span className="status-meta">
      <span aria-hidden="true">· </span>
      {metaText}
    </span>
  ) : null;

  if (state === "ok" && !verifiedAt) {
    return (
      <span className="status status-guess" data-state="ok" data-verified="false">
        <span className="status-label">{word}</span>
        {metaNode}
      </span>
    );
  }

  return (
    <span className="status" data-state={state} data-verified={state === "ok" ? "true" : undefined}>
      {hideLabel ? (
        <Mark state={state} role="img" aria-label={word} />
      ) : (
        <>
          <Mark state={state} aria-hidden="true" />
          <span className="status-label">{word}</span>
        </>
      )}
      {metaNode}
    </span>
  );
}
