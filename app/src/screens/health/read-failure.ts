// A read of System health that failed, in the shared failure words (D240): the sentence, and the actual error behind the
// icon. A read changes nothing, so it never says "Studio can't tell if that worked". The page reads again every few
// seconds, so a failure goes in the record once, when it is first shown, and not again until something changes.
// Used on Windows; the Mac's page still has its own words.
import { useEffect, useRef } from "react";
import type { ApiResult } from "../../api/contract";
import { keepFailure } from "../../components/Failure/failure-log";
import { type FailedStep, type Failure, failureOf } from "../../components/Failure/failure-model";
import type { Reply } from "../schedules/model";

export type ReadStep = Pick<FailedStep, "action" | "request" | "refused">;

const NOTHING = "nothing new was read";

export function readFailure(result: ApiResult<unknown> | undefined, step: ReadStep): Failure {
  const failure = failureOf(result, { ...step, undone: NOTHING, check: "" });
  const text = failure.report.happened === "no" ? failure.text : failure.report.code === "timeout" ? `The kernel took too long to answer, so ${NOTHING}.` : `The kernel gave no usable answer, so ${NOTHING}.`;
  return { text, report: { ...failure.report, happened: "no", result: "Nothing new was read" } };
}

/** The answer a `Reply` was made of. */
export function answerOf(reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>): ApiResult<unknown> | undefined {
  if (reply.kind === "refused") return { ok: false, status: reply.status, body: reply.body };
  if (reply.kind === "failed") return undefined;
  return { ok: false, status: 0, connection: reply.connection ?? { state: "unreachable", reason: reply.timedOut === true ? "timeout" : "connection_failed" } };
}

/** The failure the page shows. The same one again, read after read, stays the first: its open details neither close nor change under the owner, and it is kept in the record once. */
export function useShownFailure(failure: Failure | undefined): Failure | undefined {
  const held = useRef<Failure | undefined>(undefined);
  if (failure === undefined || held.current === undefined || held.current.text !== failure.text || held.current.report.code !== failure.report.code) held.current = failure;
  const shown = held.current;
  const kept = useRef<Failure | undefined>(undefined);
  useEffect(() => {
    if (shown !== undefined && kept.current !== shown) keepFailure(shown.report);
    kept.current = shown;
  }, [shown]);
  return shown;
}
