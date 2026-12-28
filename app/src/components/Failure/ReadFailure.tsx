// A page, or a part of one, that couldn't be read (D240): the reason in plain words where its content would be, and the info
// icon that opens the actual error. A page reads again and again, so the same failure is told and kept once: what the owner
// opened stays open, and its time is when it first failed.
import { type ReactNode, useEffect, useRef } from "react";
import { type Reply, resultOf } from "../../screens/schedules/model";
import { FailureLine } from "./Failure";
import { keepFailure } from "./failure-log";
import { type FailureReport, type ReadFailure as Why, type ReadStep, readFailureOf } from "./failure-model";

export type FailedReply = Exclude<Reply<unknown>, { readonly kind: "ok" }>;

/** The same failure of the same read within this long is still the one already told, also after a change of page. */
export const SAME_FAILURE_MS = 60_000;

interface Spell {
  readonly like: string;
  readonly failure: Why;
  seen: number;
}
/** The newest failure of each read, by its route. */
const spells = new Map<string, Spell>();

const likeOf = ({ why, report }: Why): string => [report.request, report.code, report.status, why].join("\n");

function told(reply: FailedReply, step: ReadStep, held: Why | undefined): Why {
  const now = readFailureOf(resultOf(reply), step);
  if (held !== undefined && likeOf(held) === likeOf(now)) return held;
  const spell = spells.get(step.request);
  return spell !== undefined && spell.like === likeOf(now) && Date.now() - spell.seen < SAME_FAILURE_MS ? spell.failure : now;
}

/** `children` draws the line from the reason (a clause without a full stop); the icon stands at its end. */
export function ReadFailure({ latest, step, more, children }: { readonly latest: FailedReply; readonly step: ReadStep; readonly more?: FailureReport["more"]; readonly children: (why: string) => ReactNode }) {
  const held = useRef<Why | undefined>(undefined);
  const failure = told(latest, step, held.current);
  held.current = failure;
  useEffect(() => {
    const like = likeOf(failure);
    const spell = spells.get(step.request);
    if (spell === undefined || spell.like !== like || Date.now() - spell.seen >= SAME_FAILURE_MS) {
      // A page that kept one failure on show for longer than the limit has told it already.
      if (spell?.failure !== failure) keepFailure(failure.report);
      spells.set(step.request, { like, failure, seen: Date.now() });
    } else spell.seen = Date.now();
  }, [latest, failure, step.request]);
  return <FailureLine report={more === undefined ? failure.report : { ...failure.report, more }}>{children(failure.why)}</FailureLine>;
}
