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

/** Whose page this is (a project's id): a refusal about another one is a failure of its own. Never shown or recorded. */
export const ReadOf = createContext("");

/** Each failure told lately, and when it was last met. */
const spells = new Map<string, { readonly failure: Why; seen: number }>();

/**
 * What makes two failures the same one: the read, the code and the reason. An outage (no answer, or a failure inside the
 * kernel) is one failure whatever was being read. A refusal is about one thing, so the thing counts too.
 */
function keyOf({ why, report }: Why, of: string): string {
  const refusal = report.status !== undefined && report.status < 500;
  return JSON.stringify([report.request, report.code, report.status, why, refusal ? of : ""]);
}

const recent = (key: string): Why | undefined => {
  const spell = spells.get(key);
  return spell !== undefined && Date.now() - spell.seen < SAME_FAILURE_MS ? spell.failure : undefined;
};

/**
 * `children` draws the line from the reason (a clause without a full stop); the icon stands at its end. `of` names what was
 * read (a run, a card) where the route is read for several. It is never shown or recorded.
 */
export function ReadFailure({ latest, step, of = "", more, children }: { readonly latest: FailedReply; readonly step: ReadStep; readonly of?: string | number; readonly more?: FailureReport["more"]; readonly children: (why: string) => ReactNode }) {
  const now = readFailureOf(resultOf(latest), step);
  const key = keyOf(now, [useContext(ReadOf), of].join("\n"));
  const held = useRef<{ readonly key: string; readonly failure: Why } | undefined>(undefined);
  if (held.current?.key !== key) held.current = { key, failure: recent(key) ?? now };
  const { failure } = held.current;
  useEffect(() => {
    // One that stayed on show for longer than the limit has been told already.
    if (recent(key) === undefined && spells.get(key)?.failure !== failure) keepFailure(failure.report);
    for (const [old, { seen }] of spells) if (Date.now() - seen >= SAME_FAILURE_MS) spells.delete(old);
    spells.set(key, { failure: spells.get(key)?.failure ?? failure, seen: Date.now() });
  }, [latest, failure, key]);
  return <FailureLine report={more === undefined ? failure.report : { ...failure.report, more }}>{children(failure.why)}</FailureLine>;
}
