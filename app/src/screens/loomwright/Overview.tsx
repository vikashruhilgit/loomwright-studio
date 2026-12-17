// The Loomwright overview (lc-3, AC1 and AC3) at `#/loomwright`: one row per saved workspace, from
// `GET /loomwright/overview`. Each row shows the workspace's name and repo, the Loomwright version its reports came
// from (or why no install resolves), the last refresh time and its age, what is running now (its live Loomwright runs,
// its lanes and the kernel sessions in it), its readiness ("5 of 8 ready"), its signal hits by severity, each report's
// line, and each hit's explain line and link. Rows sort `blocked` first, then `attention`, then the rest (`model.ts`).
// A failed report, or a workspace whose Loomwright does not resolve, shows its reason, never a zero count.
//
// Refresh (per row) and Refresh all send `POST /loomwright/workspaces/:id/refresh`; the screen reads the overview again
// while a report runs. Every kernel and report string renders as a React text child.
import { useId, useState } from "react";
import type { LoomwrightOverviewResponse, LoomwrightWorkspaceOverview } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { type Read, failureDetail } from "../schedules/model";
import { safe } from "../settings/model";
import { anyRunning } from "./cockpit-api";
import { agoText, attentionCounts, catchUpNote, lastRefresh, loomwrightProblem, matchesSearch, pluginVersion, readinessText, runningText, runningView, searchTerms, sortOverview, timeText } from "./model";
import { NoMatch, Note, ReportLine, SignalList } from "./parts";
import { workspaceLink } from "./route";

/** A workspace's name: its repo, else the last folder of its path. */
export function workspaceName(row: Pick<LoomwrightWorkspaceOverview, "repo" | "path">): string {
  if (row.repo !== null) return safe(row.repo);
  const parts = row.path.split("/").filter((p) => p !== "");
  return safe(parts[parts.length - 1] ?? row.path);
}

/** "Refreshed 09:40, 3 Dec (5 min ago)", or "Never refreshed". */
export function refreshedText(row: Pick<LoomwrightWorkspaceOverview, "reports">): string {
  const last = lastRefresh(row.reports);
  if (last === null) return "Never refreshed";
  return `Refreshed ${timeText(last.at)}${last.ageSeconds === null ? "" : ` (${agoText(last.ageSeconds)})`}`;
}

/** The signal hits by severity, only the ones there are ("1 blocked · 2 attention"), or "No signals". */
export function attentionText(row: Pick<LoomwrightWorkspaceOverview, "signals">): string {
  const counts = attentionCounts(row.signals);
  const parts = (["blocked", "attention", "info"] as const).filter((k) => counts[k] > 0).map((k) => `${counts[k]} ${k}`);
  return parts.length === 0 ? "No signals" : parts.join(" · ");
}

/**
 * D130: the catch-up button's words. It re-runs the reports on the Loomwright already installed and picks up what that
 * version adds; it installs nothing, so it never reads "Catch up Loomwright <version>" (the owner took that for an
 * update). Pure.
 */
export function catchUpLabel(version: string): string {
  return `Refresh reports on ${version}`;
}

/** D130: what the catch-up does, in full, as the button's tooltip. Pure. */
export function catchUpTitle(version: string, pending: readonly { readonly name: string }[]): string {
  const names = pending.map((p) => safe(p.name)).join(", ");
  return `Loomwright ${version} is already installed. This picks up what it adds that Studio has not read yet (${names}) and re-runs the reports of every project on it. It installs nothing.`;
}

/** The cockpit's own "not here" answer (the `studio` CLI kernel runs no engine). */
function isUnavailable(read: Read<LoomwrightOverviewResponse>): boolean {
  return read.latest?.kind === "refused" && read.latest.error === "cockpit_unavailable";
}

export interface WorkspaceSummaryProps {
  readonly row: LoomwrightWorkspaceOverview;
  readonly refreshing: boolean;
  readonly catching: boolean;
  readonly offline: boolean;
  readonly onRefresh: () => void;
  readonly onCatchUp: () => void;
  /** The name links to the workspace's page (the overview); on the page itself it is plain. */
  readonly linked: boolean;
  /** The overview shows the catch-up note once per wording; the project page always shows its own. */
  readonly showCatchUpNote: boolean;
}

/** One workspace's facts: the overview row, and the head of its own page. */
export function WorkspaceSummary({ row, refreshing, catching, offline, onRefresh, onCatchUp, linked, showCatchUpNote }: WorkspaceSummaryProps) {
  const catchUpWhyId = useId();
  const name = workspaceName(row);
  const problem = loomwrightProblem(row);
  const version = pluginVersion(row);
  const readiness = readinessText(row.readiness);
  const running = anyRunning(row);
  const pending = row.catch_up?.pending ?? [];
  const note = showCatchUpNote ? catchUpNote(row.catch_up) : null;
  const catchUpVersion = row.catch_up?.plugin_version;
  const view = runningView(row.running);
  const sessionLive = row.running.sessions.some((s) => s.status === "running");
  const live = running || view.state === "live" || view.runs.length > 0 || view.lanes.length > 0 || sessionLive;
  const counts = attentionCounts(row.signals);
  const detail = (
    <>
      <dl className="loomwright-facts">
        <div>
          <dt>Loomwright</dt>
          <dd data-testid="loomwright-version">{problem === null ? `Reports from Loomwright ${version ?? "unknown"}` : <span className="loomwright-problem">{problem}</span>}</dd>
        </div>
        <div>
          <dt>Last refresh</dt>
          <dd data-testid="loomwright-refreshed">{running ? `${refreshedText(row)} · reports running` : refreshedText(row)}</dd>
        </div>
        <div>
          <dt>Running now</dt>
          <dd data-testid="loomwright-running">{runningText(view)}</dd>
        </div>
        <div>
          <dt>Readiness</dt>
          <dd data-testid="loomwright-readiness">{readiness ?? (row.readiness.running ? "Checking…" : "Not checked yet")}</dd>
        </div>
        <div>
          <dt>Attention</dt>
          <dd data-testid="loomwright-attention">{problem === null ? attentionText(row) : <span className="loomwright-problem">{problem}</span>}</dd>
        </div>
      </dl>
      {row.reports.length === 0 ? null : (
        <ul className="loomwright-reports" aria-label="Reports">
          {row.reports.map((r) => (
            <ReportLine key={r.report} report={r} signals={row.signals} />
          ))}
        </ul>
      )}
      <SignalList workspace={row.workspace_id} signals={row.signals} />
    </>
  );
  return (
    <>
      <header className="loomwright-row-head">
        <h2 className="loomwright-row-name">
          {linked ? (
            <a className="loomwright-link" href={workspaceLink(row.workspace_id)}>
              {name}
            </a>
          ) : (
            name
          )}
        </h2>
        <div className="loomwright-row-actions">
          {pending.length === 0 || catchUpVersion === null || catchUpVersion === undefined ? null : (
            <Button
              size="row"
              variant="secondary"
              loading={catching}
              disabled={offline || refreshing}
              onClick={onCatchUp}
              title={catchUpTitle(catchUpVersion, pending)}
              aria-describedby={catchUpWhyId}
              data-testid="loomwright-catch-up"
            >
              {catchUpLabel(catchUpVersion)}
            </Button>
          )}
          {pending.length === 0 || catchUpVersion === null || catchUpVersion === undefined ? null : (
            <span id={catchUpWhyId} className="loomwright-sr-only" data-testid="loomwright-catch-up-why">
              {catchUpTitle(catchUpVersion, pending)}
            </span>
          )}
          <Button size="row" variant="secondary" loading={refreshing} disabled={offline || catching} onClick={onRefresh} data-testid="loomwright-refresh" aria-label={`Refresh ${name}`}>
            Refresh
          </Button>
        </div>
      </header>
      {note === null ? null : (
        <p className="loomwright-note" data-testid="loomwright-catch-up-note">
          {note}
        </p>
      )}
      <p className="loomwright-quiet loomwright-mono" data-testid="loomwright-path">
        {row.repo === null ? `${safe(row.path)} · no GitHub remote` : `${safe(row.repo)} · ${safe(row.path)}`}
      </p>
      {linked ? (
        detail
      ) : (
        <>
          <div className="loomwright-status-line" data-testid="loomwright-page-status">
            {problem !== null ? (
              <span className="loomwright-problem">{problem}</span>
            ) : live ? (
              <Badge tone="accent">Working</Badge>
            ) : view.state === "parked" ? (
              <Badge tone="parked">A run is parked</Badge>
            ) : (
              <span className="loomwright-quiet">Nothing running</span>
            )}
            {problem === null && counts.blocked > 0 ? <Badge tone="danger">{`${counts.blocked} blocked`}</Badge> : null}
            {problem === null && counts.attention > 0 ? <Badge tone="attention">{`${counts.attention} attention`}</Badge> : null}
          </div>
          <details className="loomwright-more">
            <summary>Reports and signals</summary>
            {detail}
          </details>
        </>
      )}
    </>
  );
}

export interface OverviewProps {
  readonly read: Read<LoomwrightOverviewResponse>;
  /** The workspaces with a refresh in flight. */
  readonly refreshing: ReadonlySet<number>;
  /** The workspaces with a catch-up in flight. */
  readonly catching: ReadonlySet<number>;
  readonly offline: boolean;
  readonly onRefresh: (workspace: number) => void;
  readonly onCatchUp: (workspace: number) => void;
  readonly onRefreshAll: () => void;
  /** A refresh that failed, or the catch-up result, in words. */
  readonly notice?: string;
  /** `note` for a catch-up that landed; `problem` for a refusal. */
  readonly noticeTone?: "problem" | "note";
}

export function Overview({ read, refreshing, catching, offline, onRefresh, onCatchUp, onRefreshAll, notice, noticeTone = "problem" }: OverviewProps) {
  const body = read.lastOk;
  const latest = read.latest;
  // lc-8: a search keeps the saved workspaces whose repo or path matches it.
  const [query, setQuery] = useState("");
  const terms = searchTerms(query);
  let content;
  if (body === undefined) {
    if (isUnavailable(read)) content = <Note testId="loomwright-overview-state">This kernel runs no Loomwright cockpit, so there is nothing to show.</Note>;
    else if (latest === undefined) content = <Note testId="loomwright-overview-state">Reading your saved workspaces…</Note>;
    else if (latest.kind === "unreachable") content = <Note testId="loomwright-overview-state">Unknown until the kernel answers.</Note>;
    else if (latest.kind !== "ok") content = <Note testId="loomwright-overview-state">{`Couldn't read the overview: ${failureDetail("GET /loomwright/overview", latest)}.`}</Note>;
  } else if (body.workspaces.length === 0) {
    content = (
      <p className="loomwright-note" data-testid="loomwright-overview-state">
        No saved workspaces yet.{" "}
        <a className="loomwright-link" href="#/settings/workspaces" data-testid="loomwright-overview-save">
          Save one in Settings → Workspaces
        </a>
      </p>
    );
  } else if (!body.workspaces.some((row) => matchesSearch(terms, row.repo, row.path))) {
    content = <NoMatch query={query} />;
  } else {
    const shownNotes = new Set<string>();
    content = (
      <ol className="loomwright-rows" aria-label="Workspaces">
        {sortOverview(body.workspaces.filter((row) => matchesSearch(terms, row.repo, row.path))).map((row) => {
          const note = catchUpNote(row.catch_up);
          const showCatchUpNote = note !== null && !shownNotes.has(note);
          if (note !== null) shownNotes.add(note);
          return (
            <li key={row.workspace_id} className="loomwright-row" data-testid="loomwright-row" data-id={row.workspace_id}>
              <WorkspaceSummary
                row={row}
                refreshing={refreshing.has(row.workspace_id)}
                catching={catching.has(row.workspace_id)}
                offline={offline}
                onRefresh={() => onRefresh(row.workspace_id)}
                onCatchUp={() => onCatchUp(row.workspace_id)}
                linked
                showCatchUpNote={showCatchUpNote}
              />
            </li>
          );
        })}
      </ol>
    );
  }
  const stale = body !== undefined && latest !== undefined && latest.kind !== "ok";
  return (
    <div className="loomwright-overview" data-testid="loomwright-overview">
      <div className="loomwright-bar">
        <span className="loomwright-label">Saved workspaces</span>
        {body === undefined ? null : <Badge>{String(body.workspaces.length)}</Badge>}
        <Button size="row" variant="secondary" disabled={offline || body === undefined || body.workspaces.length === 0} loading={refreshing.size > 0} onClick={onRefreshAll} data-testid="loomwright-refresh-all">
          Refresh all
        </Button>
      </div>
      {body === undefined || body.workspaces.length < 2 ? null : (
        <div className="loomwright-search" data-testid="loomwright-search">
          <TextField
            variant="search"
            label="Search workspaces"
            placeholder="Search workspaces"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            maxLength={200}
            data-testid="loomwright-search-input"
          />
        </div>
      )}
      {stale ? <Note testId="loomwright-overview-stale">The kernel did not answer the last read; what is shown is the one before it.</Note> : null}
      {notice === undefined ? null : (
        <p className={noticeTone === "note" ? "loomwright-note" : "loomwright-problem"} role="alert" data-testid="loomwright-notice">
          {notice}
        </p>
      )}
      {content}
    </div>
  );
}
