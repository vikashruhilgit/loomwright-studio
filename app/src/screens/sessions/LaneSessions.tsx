// A parallel run's lane sessions on the Sessions screen. Loomwright runs each lane (and each of its phases) as its own
// `claude -p` session outside the kernel; the lane watch records each one it sees in a lane's stream log
// (`lane_sessions`, `GET /loomwright/lane-sessions`). Each shows here as a read-only row nested under the kernel session
// that coordinates its run, and opens that session's part of the lane's stream log
// (`GET /loomwright/lane-sessions/:session/log`: display lines only, never a tool result's content).
//
// Read-only on purpose: the kernel did not start these sessions and has no Stop or Kill for them as sessions. Stopping a
// lane is the Lanes page's Stop (Loomwright's own `lane-remove --stop`), which the detail links to. While a lane row is
// open, the screen's Stop / Kill / Abandon act on nothing (the coordinator is not what is on show).
import { ReadSentence, type Unread, unreadOf } from "../../components/Failure/ReadFailure";
import { useEffect, useState } from "react";
import type { ApiRequest, ApiResult, LaneLogLine, LaneSessionLogResponse, LaneSessionRow, LaneSessionsResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { printable } from "../approvals/printable";
import { lanesLink } from "../loomwright/route";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";

/** How often the lane sessions and an open lane log are read again (ms). */
export const LANE_SESSIONS_POLL_MS = 10_000;

async function read<R>(api: StudioBridge, req: ApiRequest): Promise<ApiResult<R> | undefined> {
  try {
    return await api.request<R>(req);
  } catch {
    return undefined;
  }
}

/** A lane session's source in words: the lane's own session or one of its phases. */
export function laneSourceText(source: string): string {
  if (source === "lane") return "lane session";
  const phase = /^phase:(.+)$/.exec(source)?.[1];
  return phase === undefined ? printable(source) : `${printable(phase)} phase`;
}

/**
 * The lane sessions, read on mount, whenever `refreshKey` changes (the sessions list moved) and every
 * `LANE_SESSIONS_POLL_MS`, grouped by coordinator session. A failed read keeps the last good one; none is no rows (the
 * cockpit routes answer only inside the kernel daemon).
 */
export function useLaneSessions(api: StudioBridge, refreshKey: unknown): ReadonlyMap<number, readonly LaneSessionRow[]> {
  const [rows, setRows] = useState<readonly LaneSessionRow[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), LANE_SESSIONS_POLL_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let live = true;
    void read<LaneSessionsResponse>(api, { method: "GET", path: "/loomwright/lane-sessions" }).then((r) => {
      if (live && r?.ok === true && Array.isArray(r.body.sessions)) setRows(r.body.sessions);
    });
    return () => {
      live = false;
    };
  }, [api, refreshKey, tick]);
  const byCoordinator = new Map<number, LaneSessionRow[]>();
  for (const row of rows) {
    const list = byCoordinator.get(row.coordinator_session) ?? [];
    list.push(row);
    byCoordinator.set(row.coordinator_session, list);
  }
  for (const list of byCoordinator.values()) list.sort((a, b) => Number(a.lane.slice(1)) - Number(b.lane.slice(1)) || a.seen_at.localeCompare(b.seen_at));
  return byCoordinator;
}

/** A local `HH:MM` for an ISO time, or the text as it came. */
function clock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? printable(iso) : `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** One read-only lane session row, nested under its coordinator's row. */
export function LaneSessionRowView({ row, selected, onSelect }: { readonly row: LaneSessionRow; readonly selected: boolean; readonly onSelect: (id: string) => void }) {
  return (
    <div
      className="sessions-row sessions-lane-row"
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      data-testid={`lane-session-row-${row.claude_session}`}
      onClick={() => onSelect(row.claude_session)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(row.claude_session);
        }
      }}
    >
      <span className="sessions-row-avatar" aria-hidden="true">
        ↳
      </span>
      <span className="sessions-row-text">
        <span className="sessions-row-title">
          <span className="sessions-mono">{printable(row.lane)}</span>
          <span aria-hidden="true"> · </span>
          <span>{laneSourceText(row.source)}</span>
        </span>
        <span className="sessions-row-meta">
          <span>read-only</span>
          <span aria-hidden="true"> · </span>
          <span>{`seen ${clock(row.seen_at)}`}</span>
          {row.api_key_source === null || row.api_key_source === "none" ? null : (
            <>
              {" "}
              <Badge tone="danger">{`ran on ${printable(row.api_key_source)}`}</Badge>
            </>
          )}
        </span>
      </span>
      <span className="sessions-row-aside" />
    </div>
  );
}

/** A lane log line's text. */
function lineText(l: LaneLogLine): string {
  return l.kind === "tool" ? `${printable(l.tool ?? "tool")} ${printable(l.text)}` : printable(l.text);
}

/** The open lane session: its part of the lane's stream log, read on open and again while the screen is up. */
export function LaneSessionDetail({ api, row }: { readonly api: StudioBridge; readonly row: LaneSessionRow }) {
  const [log, setLog] = useState<LaneSessionLogResponse | undefined>(undefined);
  const [problem, setProblem] = useState<Unread | null>(null);
  const [reading, setReading] = useState(false);
  const [tick, setTick] = useState(0);
  const id = row.claude_session;
  useEffect(() => {
    setLog(undefined);
    setProblem(null);
  }, [id]);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), LANE_SESSIONS_POLL_MS);
    return () => clearInterval(t);
  }, [id]);
  useEffect(() => {
    let live = true;
    setReading(true);
    void read<LaneSessionLogResponse>(api, { method: "GET", path: "/loomwright/lane-sessions/:session/log", params: { session: id } }).then((r) => {
      if (!live) return;
      setReading(false);
      if (r?.ok === true) {
        setLog(r.body);
        setProblem(null);
      } else {
        setProblem(unreadOf(r));
      }
    });
    return () => {
      live = false;
    };
  }, [api, id, tick]);
  return (
    <section className="sessions-detail" data-testid="lane-session-detail" data-lane-session={id} aria-label={`Lane ${printable(row.lane)} session`} data-focus-region="" tabIndex={-1}>
      <div className="sessions-detail-meta">
        <span className="sessions-label">lane</span>
        <span className="sessions-mono">{`${printable(row.lane)} of ${printable(row.parent_run_id)}`}</span>
        <span aria-hidden="true">·</span>
        <span>{laneSourceText(row.source)}</span>
        <span aria-hidden="true">·</span>
        <code className="sessions-mono">{printable(id)}</code>
      </div>
      <p className="sessions-note" data-testid="lane-session-readonly">
        {`Loomwright runs this session outside the kernel, so it is read-only here: under coordinator session #${row.coordinator_session}. `}
        {row.workspace_id === null ? (
          "Stop the lane from its project's Lanes page."
        ) : (
          <a href={lanesLink(row.workspace_id, row.parent_run_id)} data-testid="lane-session-lanes-link">
            Open the run's Lanes page
          </a>
        )}
      </p>
      {problem === null ? null : (
        <p className="sessions-note sessions-output-error" role="status" data-testid="lane-session-error">
          <ReadSentence latest={problem} step={{ action: "Read the lane's log", request: "GET /loomwright/lane-sessions/:session/log" }} of={id} down="Studio couldn't reach the kernel.">{(why) => <span>{`The lane's log can't be read. ${why}`}</span>}</ReadSentence>
          <Button size="row" variant="secondary" loading={reading} onClick={() => setTick((n) => n + 1)}>
            Read again
          </Button>
        </p>
      )}
      {log === undefined ? (
        problem === null ? (
          <Loading text="Reading the lane's stream log…" onRetry={() => setTick((n) => n + 1)}>
            <SkeletonLines shape="text" />
          </Loading>
        ) : null
      ) : log.lines.length === 0 ? (
        <p className="sessions-note" data-testid="lane-session-empty">{log.cut ? "No lines of this session in the end of its stream log." : "No lines of this session in its stream log yet."}</p>
      ) : (
        <ol className="sessions-lane-log" data-testid="lane-session-log" aria-label="Lane stream log">
          {log.cut ? <li className="sessions-note">Earlier lines are not shown: only the end of the log is read.</li> : null}
          {log.lines.map((l, i) => (
            <li key={i} className="sessions-lane-line" data-kind={l.kind}>
              {l.at === null ? null : <span className="sessions-lane-time">{clock(l.at)}</span>}
              <span>{lineText(l)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
