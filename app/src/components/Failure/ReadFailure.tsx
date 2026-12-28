// A page, or a part of one, that couldn't be read (D240): the reason in plain words where its content would be, and the info
// icon that opens the actual error. A page reads again and again, so the same failure is told and kept once: what the owner
// opened stays open, and its time is when it first failed.
import { type ReactNode, createContext, useContext, useEffect, useRef } from "react";
import type { ApiResult, KernelUnreachableReason } from "../../api/contract";
import { type Reply, replyOf, resultOf } from "../../screens/schedules/model";
import type { ResourceError } from "../../store/store";
import { FailureLine } from "./Failure";
import { keepFailure } from "./failure-log";
import { type FailureReport, type ReadFailure as Why, type ReadStep, asSentence, readFailureOf } from "./failure-model";

export type FailedReply = Exclude<Reply<unknown>, { readonly kind: "ok" }>;
/** An answer with nothing to show: a failed one, the store's word for one, or a yes the screen can't use. */
export type Unread = Reply<unknown> | ResourceError;

function resultOfUnread(unread: Unread): ApiResult<unknown> | undefined {
  if (unread.kind === "ok") return { ok: true, status: unread.status, body: unread.body };
  if (unread.kind === "bridge_failed") return undefined;
  if (unread.kind === "not_connected") return { ok: false, status: 0, connection: unread.connection };
  if (unread.kind === "refused") return { ok: false, status: unread.status, body: unread.body };
  return resultOf(unread);
}

/** The reasons that don't say the kernel is down: it was only too slow, or one call's connection broke off. */
const NOT_DOWN: ReadonlySet<string> = new Set<KernelUnreachableReason>(["timeout", "connection_dropped"]);

/** The kernel couldn't be reached, which the window says for every screen at once. */
export function isDown(latest: Unread | undefined): boolean {
  if (latest?.kind !== "not_connected" && latest?.kind !== "unreachable") return false;
  if (latest.kind === "unreachable" && latest.timedOut === true) return false;
  return !(latest.connection?.state === "unreachable" && NOT_DOWN.has(latest.connection.reason));
}

/** The failed read a screen tells itself: any but a kernel that is down. */
export const untold = (latest: Reply<unknown> | undefined): FailedReply | undefined => (latest === undefined || latest.kind === "ok" || isDown(latest) ? undefined : latest);

/** A bridge call's answer the screen can't use, as the failure it is. */
export const unreadOf = (result: ApiResult<unknown> | undefined): Unread => replyOf(result);

/** Another read that failed at the same time, as a line of the first one's details. */
export const alsoOf = (latest: Unread, step: ReadStep): readonly [string, string] => ["Also", `${step.action}: ${readFailureOf(resultOfUnread(latest), step).report.code}`];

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
 * read (a run, a card) where the route is read for several. It is never shown or recorded. A kernel that is down is the
 * window's own message, so the line then has its words alone: no icon and no record, on every screen.
 */
export function ReadFailure({ latest, step, of = "", more, children }: { readonly latest: Unread; readonly step: ReadStep; readonly of?: string | number; readonly more?: FailureReport["more"]; readonly children: (why: string) => ReactNode }) {
  const now = readFailureOf(resultOfUnread(latest), step);
  const key = keyOf(now, [useContext(ReadOf), of].join("\n"));
  const held = useRef<{ readonly key: string; readonly failure: Why } | undefined>(undefined);
  if (held.current?.key !== key) held.current = { key, failure: recent(key) ?? now };
  const { failure } = held.current;
  const down = isDown(latest);
  useEffect(() => {
    if (down) return;
    // One that stayed on show for longer than the limit has been told already.
    if (recent(key) === undefined && spells.get(key)?.failure !== failure) keepFailure(failure.report);
    for (const [old, { seen }] of spells) if (Date.now() - seen >= SAME_FAILURE_MS) spells.delete(old);
    spells.set(key, { failure: spells.get(key)?.failure ?? failure, seen: Date.now() });
  }, [latest, failure, key, down]);
  return <FailureLine report={down ? undefined : more === undefined ? failure.report : { ...failure.report, more }}>{children(failure.why)}</FailureLine>;
}

/**
 * A read's failure as one full sentence, a `ReadFailure`. A kernel that is down keeps the screen's own `down` words.
 */
export function ReadSentence({ latest, step, of, more, down, children }: { readonly latest: Unread; readonly step: ReadStep; readonly of?: string | number; readonly more?: FailureReport["more"]; readonly down: string; readonly children: (sentence: string) => ReactNode }) {
  if (isDown(latest)) return children(down);
  return (
    <ReadFailure latest={latest} step={step} {...(of === undefined ? {} : { of })} {...(more === undefined || more.length === 0 ? {} : { more })}>
      {(why) => children(asSentence(why))}
    </ReadFailure>
  );
}
