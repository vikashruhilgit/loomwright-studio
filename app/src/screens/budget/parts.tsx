// Marks and small parts the Budget & audit screen draws: the meter, the limit cell, the loading
// skeleton and two glyphs (the glyph frame, warning mark and skeleton are shared under components/;
// these wrappers pin the `budget` class prefix). The glyphs are decorative (`aria-hidden`): the text beside each one
// names the thing. Every meter is in tokens (a share of a limit, the busiest day or a cap window),
// never in dollars, and carries `role="img"` with an `aria-label` that says what it measures.
import type { CSSProperties, ReactNode } from "react";
import { Badge } from "../../components/Badge/Badge";
import { Glyph, WarnGlyph as SharedWarnGlyph } from "../../components/Glyph";
import { Skeleton as SharedSkeleton } from "../../components/Skeleton";
import type { LimitFigure } from "./model";
import { formatTokens, limitLabel, limitMeterLabel } from "./model";

const BudgetGlyph = ({ children }: { readonly children: ReactNode }) => <Glyph className="budget-glyph">{children}</Glyph>;

export const WarnGlyph = () => <SharedWarnGlyph className="budget-glyph" />;

export const HistoryGlyph = () => (
  <BudgetGlyph>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2" />
  </BudgetGlyph>
);

/** A bar: `percent` of its track, `full` when it is at a limit. The width is the only inline style; every colour is a token in the stylesheet. */
export function Meter({ percent, label, full = false }: { readonly percent: number; readonly label: string; readonly full?: boolean }) {
  return (
    <div className="budget-meter" role="img" aria-label={label} data-full={full ? "true" : undefined}>
      <i style={{ width: `${percent}%` }} />
    </div>
  );
}

/**
 * A limit window's one bar: use against time. The faint band is how much of the window has gone, cut into its days or
 * hours, with a mark at now; the solid fill is the share of the limit used. Use past the mark (ahead of an even pace)
 * is drawn in the attention colour, so being ahead reads at a glance. With no time known it is a plain meter.
 * The mark at now is outside the clipped track and runs past it top and bottom, so its ends sit on the panel's surface
 * whatever fill it crosses: ink on blue or amber is under 3:1, ink on surface is not.
 */
export function PaceMeter({ percent, time, label }: { readonly percent: number; readonly time: { readonly percent: number; readonly steps: number } | null; readonly label: string }) {
  if (time === null) return <Meter percent={percent} label={label} />;
  const ahead = percent > time.percent;
  const onPace = Math.min(percent, time.percent);
  return (
    <div className="budget-pace" role="img" aria-label={label} data-ahead={ahead ? "true" : "false"}>
      <span className="budget-meter budget-pace-track">
        <span className="budget-pace-gone" style={{ width: `${time.percent}%` }} />
        <i className="budget-pace-used" style={{ width: `${onPace}%` }} />
        {ahead ? <i className="budget-pace-over" style={{ left: `${time.percent}%`, width: `${percent - time.percent}%` }} /> : null}
        <span className="budget-pace-cells" style={{ backgroundSize: `${100 / time.steps}% 100%` } satisfies CSSProperties} />
      </span>
      <span className="budget-pace-now" style={{ left: `${time.percent}%` }} />
    </div>
  );
}

/** "61,900 of 100,000" with its meter and, at the limit, an "at limit" badge and a full meter; "no limit set" under a bare number otherwise. */
export function LimitCell({ figure, testId }: { readonly figure: LimitFigure; readonly testId: string }) {
  if (figure.limit === null) {
    return (
      <div className="budget-limit" data-testid={testId}>
        <span className="budget-tn">
          <b>{limitLabel(figure)}</b>
        </span>
        <span className="budget-cap">no limit set</span>
      </div>
    );
  }
  return (
    <div className="budget-limit" data-testid={testId} data-at-limit={figure.atLimit ? "true" : "false"}>
      <span className="budget-limit-line">
        <span className="budget-tn">
          <b>{formatTokens(figure.tokens)}</b> of {formatTokens(figure.limit)}
        </span>
        {figure.atLimit ? <Badge tone="attention">at limit</Badge> : null}
      </span>
      <Meter percent={figure.percent} label={limitMeterLabel(figure)} full={figure.atLimit} />
    </div>
  );
}

/** Four placeholder rows while a read is in flight; `what` is the status text's object ("Loading usage"). */
export const Skeleton = ({ testId, what }: { readonly testId: string; readonly what: string }) => <SharedSkeleton prefix="budget" testId={testId} what={what} />;
