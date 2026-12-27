// Keeps every failure the owner was shown (D240): each goes to the kernel's event log (`POST /app/failures`), which Budget &
// audit lists. A kernel that doesn't answer is the most common failure of all, so an unsent record waits here and goes
// again with the next one, or once the kernel is back (`flush`). What still waits when the app quits is lost.
import type { ApiRequest, ApiResult } from "../../api/contract";
import { type FailedStep, type Failure, type FailureReport, failureOf, recordOf } from "./failure-model";

/** The most that wait; the oldest go first. */
export const MAX_WAITING = 50;

type Asks = { request(req: ApiRequest): Promise<ApiResult<unknown>> };

export interface FailureLog {
  keep(report: FailureReport): void;
  /** Send what waits. Never throws, and never reports a failure of its own. */
  flush(): Promise<void>;
}

export function createFailureLog(api: Asks): FailureLog {
  const waiting: FailureReport[] = [];
  let sending: Promise<void> | undefined;
  const send = async (): Promise<void> => {
    for (let next = waiting[0]; next !== undefined; next = waiting[0]) {
      let result: ApiResult<unknown> | undefined;
      try {
        result = await api.request({ method: "POST", path: "/app/failures", body: recordOf(next) });
      } catch {
        // As no answer: it waits.
      }
      // A refusal would be the same the next time, so only an unanswered one waits.
      if (result === undefined || "connection" in result) return;
      const at = waiting.indexOf(next);
      if (at !== -1) waiting.splice(at, 1);
    }
  };
  const flush = (): Promise<void> => (sending ??= send().finally(() => (sending = undefined)));
  return {
    keep(report) {
      waiting.push(report);
      if (waiting.length > MAX_WAITING) waiting.shift();
      void flush();
    },
    flush,
  };
}

/** The window's log; none until the app installs it, so a component drawn alone keeps nothing. */
let installed: FailureLog | undefined;

export function installFailureLog(log: FailureLog | undefined): void {
  installed = log;
}

/** Keeps a failure worded elsewhere. */
export function keepFailure(report: FailureReport): void {
  installed?.keep(report);
}

/** `failureOf`, kept as well. Every failed call the owner is told about goes through here, once, where it failed. */
export function failed(result: ApiResult<unknown> | undefined, step: FailedStep): Failure {
  const failure = failureOf(result, step);
  keepFailure(failure.report);
  return failure;
}
