// The board's reading of the Loomwright runs (D196). The runs live outside the kernel, so the board knows of one only
// from `GET /automate/paused-runs`, and "no runs" is a fact only once that read came back whole. Until then, and after a
// read that failed or left a project out, the board says what it does not know instead of counting zero.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult, PausedRunUnreadable, PausedRunView, PausedRunsResponse, StudioBridge, UnclosedRunView } from "../../api/contract";
import { getLastRuns, setLastRuns } from "./lastKnown";
import { readPausedRuns } from "./ParkedRunCard";

/** How often the runs are read again while a run card shows, or while the last read was not whole. */
export const PAUSED_RUNS_POLL_MS = 10_000;
/** How often they are read again while none is listed: how long a run no kernel event announced can stay unseen. */
export const QUIET_RUNS_POLL_MS = 30_000;

export type RunsProblem =
  | { readonly kind: "no_answer" }
  | { readonly kind: "refused"; readonly status: number; readonly code: string }
  /** The kernel answered, but could not read these projects. */
  | { readonly kind: "unreadable"; readonly where: readonly PausedRunUnreadable[] };

export interface RunsRead {
  readonly runs: readonly PausedRunView[];
  readonly unclosed: readonly UnclosedRunView[];
  /** When a read last came back whole; absent when none has. */
  readonly at?: number;
  /** `reading`: no answer since the screen opened (or since Try again). `known`: the newest answer was whole. */
  readonly state: "reading" | "known" | "failed";
  readonly problem?: RunsProblem;
}

export const NO_RUNS_READ: RunsRead = { runs: [], unclosed: [], state: "reading" };

/** The value kept when it carries the same JSON, so an unchanged run's card does not redraw. */
const kept = <T>(last: T, next: T): T => (JSON.stringify(last) === JSON.stringify(next) ? last : next);

/** The reading after one more answer. A failed read keeps every run, and one that left a project out keeps that project's. */
export function afterAnswer(last: RunsRead, answer: ApiResult<PausedRunsResponse>, now: number): RunsRead {
  if (!answer.ok) {
    const problem: RunsProblem = "connection" in answer ? { kind: "no_answer" } : { kind: "refused", status: answer.status, code: String(answer.body.error) };
    return { ...last, state: "failed", problem };
  }
  const { runs, going = [], unclosed = [], unreadable = [] } = answer.body;
  const unread = (run: { readonly checkout: string }): boolean => unreadable.some((u) => u.checkout === run.checkout);
  const next = {
    runs: kept(last.runs, [...runs, ...going, ...last.runs.filter(unread)]),
    unclosed: kept(last.unclosed, [...unclosed, ...last.unclosed.filter(unread)]),
  };
  if (unreadable.length > 0) return { ...last, ...next, state: "failed", problem: { kind: "unreadable", where: unreadable } };
  return { ...next, at: now, state: "known" };
}

export interface RunsReader extends RunsRead {
  /** Reads the runs again; while a read is under way, once more after it. */
  readonly read: () => void;
  /** The owner's Try again: says "reading" until the answer. */
  readonly retry: () => void;
}

/**
 * The runs, read by one request at a time. An answer is always used, so a burst of kernel events can't keep the board
 * from ever hearing one. Nothing is read on the timer while the window is hidden; showing it reads at once.
 */
export function useRunsRead(api: StudioBridge): RunsReader {
  const [reading, setReading] = useState<RunsRead>(() => getLastRuns(api) ?? NO_RUNS_READ);
  const flight = useRef({ busy: false, again: false, mounted: true });

  const read = useCallback((): void => {
    const f = flight.current;
    if (f.busy) {
      f.again = true;
      return;
    }
    f.busy = true;
    void readPausedRuns(api).then((answer) => {
      f.busy = false;
      if (!f.mounted) return;
      setReading((last) => afterAnswer(last, answer, Date.now()));
      if (f.again) {
        f.again = false;
        read();
      }
    });
  }, [api]);

  useEffect(() => {
    const f = flight.current;
    f.mounted = true;
    return () => {
      f.mounted = false;
    };
  }, []);

  // Only a whole reading is kept for the next time the screen opens.
  useEffect(() => {
    if (reading.state === "known") setLastRuns(api, reading);
  }, [api, reading]);

  const quiet = reading.state === "known" && reading.runs.length === 0;
  useEffect(() => {
    const timer = window.setInterval(
      () => {
        if (!document.hidden && !flight.current.busy) read();
      },
      quiet ? QUIET_RUNS_POLL_MS : PAUSED_RUNS_POLL_MS,
    );
    const shown = (): void => {
      if (!document.hidden) read();
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [quiet, read]);

  const retry = useCallback((): void => {
    setReading(({ problem: _, ...last }) => ({ ...last, state: "reading" }));
    read();
  }, [read]);

  return { ...reading, read, retry };
}
