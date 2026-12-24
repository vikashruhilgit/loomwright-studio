// D184: a parallel run's lanes shown as one row per item. A lane Loomwright put off ("defer to the next wave") whose
// item a later lane has is an earlier try of that lane: it folds under it, closed by default. A put-off lane with no
// later lane keeps its own row and says it waits to be tried again. The kernel decides both (`put_off`,
// `kernel/src/loomwright/lane-tries.ts`); this only words and groups them. A lane with no `put_off` (a dropped one, one
// whose reason can't be read, an older kernel's) is never regrouped or renamed.
import type { LanePutOff } from "../../api/contract";
import { safe } from "../settings/model";
import { Chevron } from "./parts";

interface TryLane {
  readonly lane: string;
  readonly put_off?: LanePutOff | null;
}

/** One row: a lane and its item's earlier tries, newest first. */
export interface LaneWithTries<T extends TryLane> {
  readonly lane: T;
  readonly tries: readonly T[];
}

const laneNumber = (lane: string): number => Number(lane.slice(1));

/** `lanes` with each earlier try under the lane that replaced it, in the list's own order. A try whose newer lane is not listed keeps its row. Pure. */
export function foldTries<T extends TryLane>(lanes: readonly T[]): LaneWithTries<T>[] {
  const listed = new Set(lanes.map((l) => l.lane));
  const under = new Map<string, T[]>();
  for (const l of lanes) {
    const newer = l.put_off?.retried_as ?? null;
    if (newer !== null && listed.has(newer)) under.set(newer, [...(under.get(newer) ?? []), l]);
  }
  const folded = new Set([...under.values()].flat().map((l) => l.lane));
  return lanes.filter((l) => !folded.has(l.lane)).map((l) => ({ lane: l, tries: (under.get(l.lane) ?? []).sort((a, b) => laneNumber(b.lane) - laneNumber(a.lane)) }));
}

/** What a put-off lane's row says it is. Pure. */
export function putOffWords(p: LanePutOff): string {
  switch (p.item) {
    case "retried":
      return `deferred, retried as ${safe(p.retried_as ?? "a newer lane")}`;
    case "waiting":
      return "deferred, waiting to be tried again";
    case "done":
      return "deferred, its item is done";
    case "dropped":
      return "deferred, its item was dropped later";
    default:
      return "deferred, not tried again in this run";
  }
}

/** `1 earlier try`, `4 earlier tries`. */
export const triesWords = (n: number): string => `${n} earlier ${n === 1 ? "try" : "tries"}`;

/** Lane counts as the rows show them: the folded tries out of `total`, and only the really abandoned as `abandoned`. Pure. */
export function rowCounts(c: { readonly total: number; readonly abandoned: number; readonly retried?: number; readonly deferred?: number }): { readonly total: number; readonly abandoned: number; readonly deferred: number; readonly tries: number } {
  const tries = c.retried ?? 0;
  const deferred = c.deferred ?? 0;
  return { total: c.total - tries, abandoned: c.abandoned - tries - deferred, deferred, tries };
}

/** The earlier tries of a lane in a plain list (the Queue tab, a run's detail): closed by default, each with why it was put off. */
export function EarlierTries({ tries }: { readonly tries: readonly TryLane[] }) {
  if (tries.length === 0) return null;
  return (
    <details className="lanes-tries-list" data-testid="lane-earlier-tries">
      <summary className="loomwright-quiet">
        <Chevron />
        {triesWords(tries.length)}
      </summary>
      <ul className="loomwright-items">
        {tries.map((t) => (
          <li key={t.lane} className="loomwright-item" data-lane={t.lane}>
            <span className="loomwright-mono">{safe(t.lane)}</span>
            {t.put_off == null ? null : <span className="loomwright-quiet">{` ${putOffWords(t.put_off)}. ${safe(t.put_off.reason)}`}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
