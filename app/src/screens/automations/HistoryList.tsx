// What fired and what came of it (D326): the History tab, and one trigger's own part of it on that trigger's page. Every
// row opens all there is to know about that one time (`./FireDetail.tsx`).
import { useEffect, useRef, useState } from "react";
import type { AutomationHistoryRow, AutomationHistoryState, PlaybookListing, StudioBridge, Trigger } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { ReadFailure } from "../../components/Failure/ReadFailure";
import { FilterBar, type FilterChoice } from "../../components/FilterBar/FilterBar";
import { useKept } from "../../shell/navigation";
import { useLiveStore } from "../../store/react";
import { newestRelevantEventId } from "../playbooks/model";
import { SCHEDULES_TEST_IDS as IDS, fireTime, newestScheduleEventId, safe, triggerName } from "../schedules/model";
import { Skeleton } from "../schedules/parts";
import { useFeedRefetch } from "../schedules/useSchedule";
import { type FireRun, foldFires, resultOf, whatHappened } from "./history";
import { fireHash } from "./route";
import { useAutomationHistory } from "./useAutomationHistory";

export const READ_HISTORY = { action: "Read the history", request: "GET /automations/history" };

type Filter = "all" | "done" | "failed" | "running" | "missed";
const FILTERS: readonly FilterChoice<Filter>[] = [
  { id: "all", label: "All" },
  { id: "done", label: "Done" },
  { id: "failed", label: "Failed" },
  { id: "running", label: "Running now" },
  { id: "missed", label: "Not fired" },
];

/** What is typed, once it rests: each question walks the kernel's history. */
function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), 250);
    return () => window.clearTimeout(timer);
  }, [value, settled]);
  return settled;
}

/** The events a row here can change with: a trigger's, and those of the run or session it started. */
export const newestHistoryEventId = (log: readonly { readonly id: number; readonly kind: string }[]): number => Math.max(newestScheduleEventId(log), newestRelevantEventId(log));

export interface HistoryListProps {
  readonly api: StudioBridge;
  readonly triggers: readonly Trigger[] | undefined;
  readonly playbooks: readonly PlaybookListing[] | undefined;
  readonly offline: boolean;
  /** Only this trigger's. */
  readonly trigger?: number;
  /** Open on the "Not fired" filter, with the focus on it. */
  readonly missed?: boolean;
  /** Changes when the owner asks to read again. */
  readonly again?: number;
}

export function HistoryList({ api, triggers, playbooks, offline, trigger, missed = false, again = 0 }: HistoryListProps) {
  const at = `history:${trigger ?? "all"}`;
  const [query, setQuery] = useKept(`${at}:find`, "");
  const [filter, setFilter] = useKept<Filter>(`${at}:filter`, missed ? "missed" : "all");
  const [open, setOpen] = useKept<readonly number[]>(`${at}:open`, []);
  const q = useSettled(query.trim());
  const { connection, eventLog } = useLiveStore(api);
  const view = useAutomationHistory(api, { ...(trigger === undefined ? {} : { trigger }), ...(filter === "all" ? {} : { state: filter satisfies AutomationHistoryState }), q });
  const { refetch } = view;
  useFeedRefetch(newestHistoryEventId(eventLog), refetch);
  const unanswered = view.down || view.failure !== undefined;
  const live = connection.state === "live";
  useEffect(() => {
    if (live && unanswered) refetch();
  }, [live, unanswered, refetch]);
  const asked = useRef(again);
  useEffect(() => {
    if (asked.current === again) return;
    asked.current = again;
    refetch();
  }, [again, refetch]);

  const pressed = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (missed) pressed.current?.focus();
  }, [missed]);

  // "Load older" goes with the last page: the focus then is on the first row it brought, not on the page.
  const table = useRef<HTMLTableElement>(null);
  const older = useRef<{ readonly from: number; begun: boolean } | undefined>(undefined);
  useEffect(() => {
    if (older.current === undefined) return;
    // Until the reading has begun this is an earlier drawing's turn: a fast press can come before it.
    if (view.reading === "older") older.current.begun = true;
    if (view.reading !== undefined || !older.current.begun) return;
    const { from } = older.current;
    older.current = undefined;
    const active = document.activeElement;
    if (view.more || (active !== null && active !== document.body)) return;
    (table.current?.querySelectorAll<HTMLElement>("[data-nav]")[from] ?? pressed.current)?.focus();
  }, [view.reading, view.more]);

  const now = new Date();
  const { rows } = view;
  const runs = foldFires(rows ?? []);
  const triggerOf = (row: AutomationHistoryRow): Trigger | undefined => triggers?.find((t) => t.id === row.trigger_id);
  const nameOf = (row: AutomationHistoryRow): string => {
    if (row.playbook !== null) return safe(row.playbook.name);
    const mine = triggerOf(row);
    return mine === undefined ? (row.name === "" ? "Deleted" : safe(row.name)) : triggerName(mine, playbooks);
  };

  const line = (row: AutomationHistoryRow, run?: FireRun) => {
    const result = resultOf(row);
    const many = run !== undefined && run.rows.length > 1;
    const unfolded = many && open.includes(run.key);
    const last = run?.rows.at(-1);
    return (
      <tr key={many ? `run-${run.key}` : row.id} data-nav-row="" data-testid={IDS.fire} data-id={row.id} data-kind={row.kind} data-state={row.state} data-reason={row.reason ?? ""} data-count={run?.rows.length ?? 1}>
        <td className="schedules-tn">
          <time dateTime={row.at}>{fireTime(row.at, now)}</time>
        </td>
        <td>
          <a className="auto-fire" href={fireHash(row.id)} data-nav="" data-nav-focus="">
            {whatHappened(row, triggerOf(row), now)}
          </a>
          {many && last !== undefined ? (
            <button
              type="button"
              className="auto-fold"
              aria-expanded={unfolded}
              onClick={() => setOpen((were) => (were.includes(run.key) ? were.filter((k) => k !== run.key) : [...were, run.key]))}
            >
              {`${run.rows.length} times since ${fireTime(last.at, now)}`}
            </button>
          ) : null}
        </td>
        {trigger === undefined ? (
          <td className="auto-fire-name" title={nameOf(row)}>
            {nameOf(row)}
          </td>
        ) : null}
        <td data-testid={IDS.fireBadge}>
          <Badge tone={result.tone}>{result.text}</Badge>
        </td>
      </tr>
    );
  };

  const bare = filter === "all" && q === "";
  return (
    <section className="auto-history" aria-label="History" data-testid={IDS.history}>
      <FilterBar find={trigger === undefined ? "Find in the history" : "Find in its history"} query={query} onQuery={setQuery} filters={FILTERS} filter={filter} onFilter={setFilter} testId="schedules-filter" pressedRef={pressed} />
      {view.failure === undefined ? null : (
        <ReadFailure latest={view.failure} step={READ_HISTORY} of={trigger}>
          {(why) => (
            <p className="pb-notice" data-tone="danger" role="alert" data-testid={IDS.historyError}>
              {rows === undefined ? `Couldn't load the history: ${why}.` : `Couldn't read the history again: ${why}. The rows below are the last read.`}
            </p>
          )}
        </ReadFailure>
      )}
      {rows === undefined ? (
        view.down ? (
          <p className="auto-none" data-testid={IDS.historyError}>
            The history can't be read while the kernel is unreachable.
          </p>
        ) : view.failure === undefined ? (
          <Skeleton testId={IDS.historyLoading} what="the history" />
        ) : null
      ) : rows.length === 0 ? (
        view.reading === undefined ? (
          <p className="auto-none" role="status" data-testid={IDS.historyEmpty}>
            {bare ? "Nothing has fired yet." : "Nothing in the history matches."}
          </p>
        ) : null
      ) : (
        <table ref={table} className="auto-table" data-testid={IDS.table} data-nav-group="history">
          <caption className="schedules-sr-only">History</caption>
          <thead>
            <tr>
              <th scope="col" className="auto-col-when">When</th>
              <th scope="col">What happened</th>
              {trigger === undefined ? <th scope="col">Playbook</th> : null}
              <th scope="col" className="auto-col-result">Result</th>
            </tr>
          </thead>
          <tbody>
            {runs.flatMap((run) => {
              const [first] = run.rows;
              if (first === undefined) return [];
              return open.includes(run.key) && run.rows.length > 1 ? [line(first, run), ...run.rows.slice(1).map((r) => line(r))] : [line(first, run)];
            })}
          </tbody>
        </table>
      )}
      {rows !== undefined && view.reading !== undefined && (view.reading === "older" || rows.length === 0) ? (
        <p className="auto-none" role="status">
          Looking further back…
        </p>
      ) : null}
      {view.more && rows !== undefined ? (
        <div className="auto-buttons">
          <Button
            size="row"
            variant="secondary"
            loading={view.reading === "older"}
            disabled={offline || view.reading === "first"}
            title={offline ? "Needs the kernel" : undefined}
            onClick={() => {
              older.current = { from: runs.length, begun: false };
              view.loadOlder();
            }}
            data-testid={IDS.loadOlder}
          >
            Load older
          </Button>
          {view.olderError === undefined ? null : (
            <ReadFailure latest={view.olderError} step={READ_HISTORY} of={trigger}>
              {(why) => <span role="alert">{`Couldn't load older ones: ${why}.`}</span>}
            </ReadFailure>
          )}
        </div>
      ) : null}
      {trigger === undefined && bare && rows !== undefined ? <p className="auto-quiet">Press one for what came of it. What you start yourself is under Runs on that playbook.</p> : null}
    </section>
  );
}
