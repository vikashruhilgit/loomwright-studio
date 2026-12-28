// A page, or a part of one, that couldn't be read (D240): the reason in plain words where its content would be, and the info
// icon that opens the actual error. A page reads again and again, so the same failure is told and kept once: what the owner
// opened stays open, and its time is when it first failed.
import { type ReactNode, createContext, useContext, useEffect, useRef } from "react";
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
/** Whose page this is (a project's id), so the same read of another one is a failure of its own. Never shown or recorded. */
export const ReadOf = createContext("");

/** The newest failure of each read, by its route and what it was a read of. */
const spells = new Map<string, Spell>();

const likeOf = ({ why, report }: Why): string => [report.request, report.code, report.status, why].join("\n");

function told(reply: FailedReply, step: ReadStep, key: string, held: Why | undefined): Why {
  const now = readFailureOf(resultOf(reply), step);
  if (held !== undefined && likeOf(held) === likeOf(now)) return held;
  const spell = spells.get(key);
  return spell !== undefined && spell.like === likeOf(now) && Date.now() - spell.seen < SAME_FAILURE_MS ? spell.failure : now;
}

/**
 * `children` draws the line from the reason (a clause without a full stop); the icon stands at its end. `of` names what was
 * read (a run, a card) where the route is read for several: each has its own failure. It is never shown or recorded.
 */
export function ReadFailure({ latest, step, of = "", more, children }: { readonly latest: FailedReply; readonly step: ReadStep; readonly of?: string | number; readonly more?: FailureReport["more"]; readonly children: (why: string) => ReactNode }) {
  const key = [step.request, useContext(ReadOf), of].join("\n");
  const held = useRef<Why | undefined>(undefined);
  const failure = told(latest, step, key, held.current);
  held.current = failure;
  useEffect(() => {
    const like = likeOf(failure);
    const spell = spells.get(key);
    if (spell === undefined || spell.like !== like || Date.now() - spell.seen >= SAME_FAILURE_MS) {
      // A page that kept one failure on show for longer than the limit has told it already.
      if (spell?.failure !== failure) keepFailure(failure.report);
      spells.set(key, { like, failure, seen: Date.now() });
    } else spell.seen = Date.now();
  }, [latest, failure, key]);
  return <FailureLine report={more === undefined ? failure.report : { ...failure.report, more }}>{children(failure.why)}</FailureLine>;
}
