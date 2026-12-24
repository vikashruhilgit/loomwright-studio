// Skeleton: placeholder rows while a read is in flight, for the screens whose rows are cards of a few lines. The caller
// passes its screen's class prefix and styles `<prefix>-skels` and `<prefix>-skel`; the bars, the words for assistive
// tech and the long wait's line are the loading system's (`Loader/Loader.tsx`).
import { Bar, Loading } from "./Loader/Loader";

export interface SkeletonProps {
  readonly testId: string;
  /** The status text's object ("Loading usage"). */
  readonly what: string;
  /** The screen's class prefix, for example `budget`. */
  readonly prefix: string;
  /** How many rows. Defaults to 4. */
  readonly rows?: number;
  /** How many bars a row has. Defaults to 3. */
  readonly bars?: number;
  /** Starts the read again, offered once a wait is long. */
  readonly onRetry?: (() => void) | undefined;
}

export function Skeleton({ testId, what, prefix, rows = 4, bars = 3, onRetry }: SkeletonProps) {
  return (
    <Loading text={`Loading ${what}`} testId={testId} className={`${prefix}-skels`} onRetry={onRetry}>
      <SkeletonRows prefix={prefix} rows={rows} bars={bars} />
    </Loading>
  );
}

/** The rows alone, for a screen that draws its own frame round them. `from` is how many moving bars came before. */
export function SkeletonRows({ prefix, rows, bars = 3, from = 0 }: { readonly prefix: string; readonly rows: number; readonly bars?: number; readonly from?: number }) {
  return Array.from({ length: rows }, (_, i) => (
    <div key={i} className={`${prefix}-skel`} aria-hidden="true">
      {Array.from({ length: bars }, (_, bar) => (bar === 0 ? <Bar key={bar} move={from + i} /> : <Bar key={bar} />))}
    </div>
  ));
}
