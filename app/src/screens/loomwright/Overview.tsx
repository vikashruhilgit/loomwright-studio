// The Loomwright overview (lc-3, AC1 and AC3) at `#/loomwright`: one row per saved workspace, from
// `GET /loomwright/overview`. Each row shows the workspace's name and repo, the Loomwright version its reports came
// from (or why no install resolves), the last refresh time and its age, what is running now (its live Loomwright runs,
// its lanes and the kernel sessions in it), its readiness ("5 of 8 ready"), its signal hits by severity, each report's
// line, and each hit's explain line and link. Rows sort `blocked` first, then `attention`, then the rest (`model.ts`).
// A failed report, or a workspace whose Loomwright does not resolve, shows its reason, never a zero count.
//
// D131: on the overview, a row is a card that leads with what runs now (each run a link to its page, in words) and what
// needs the owner (each signal with its link), keeps the version, refresh and readiness to one status line, and folds
// the reports behind a disclosure that names each by its plain name. The project page's head shares the header (its catch-up
// included) and keeps its own status line and disclosure.
//
// Refresh (per row) and Refresh all send `POST /loomwright/workspaces/:id/refresh`; the screen reads the overview again
// while a report runs. Every kernel and report string renders as a React text child.
import { useId } from "react";
import type { LoomwrightOverviewResponse, LoomwrightSignalHit, LoomwrightWorkspaceOverview } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { StatusDot } from "../../components/StatusDot/StatusDot";
import { type Read } from "../schedules/model";
import { safe } from "../settings/model";
import type { StudioBridge } from "../../api/contract";
import { anyRunning, readLanes, usePolledRead } from "./cockpit-api";
import {
  type RunningView,
  agoText,
  attentionCounts,
  catchUpNote,
  laneOf,
  lastRefresh,
  linkArgs,
  loomwrightProblem,
  matchesSearch,
  plainReportName,
  pluginVersion,
  readinessText,
  reportCount,
  reportFailed,
  reportGroups,
  reportView,
  runTitle,
  runningText,
  runningView,
  searchTerms,
  sortOverview,
  timeText,
} from "./model";
import { Chevron, NoMatch, Note, ReportLine, SignalList } from "./parts";
import { actionLink, automateRunLink, laneLink, lanesLink, workspaceLink } from "./route";
import { Loading, LoadingSpot, SkeletonLines } from "../../components/Loader/Loader";
import { lastPart } from "../../platform/paths";
import { useKept } from "../../shell/navigation";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { Unreadable } from "./reads";

/** A workspace's name: its repo, else the last folder of its path. */
export function workspaceName(row: Pick<LoomwrightWorkspaceOverview, "repo" | "path">): string {
  if (row.repo !== null) return safe(row.repo);
  return safe(lastPart(row.path) ?? row.path);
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
  /** 2026-12-23: for the card's Lanes link on a running parallel run; without it the card shows none. */
  readonly api?: StudioBridge | undefined;
  readonly pollMs?: number;
}

const SEVERITY_WORD: Readonly<Record<string, string>> = { blocked: "blocked", attention: "attention", info: "info" };

/** D131: the arrow a card's "open" link ends with. */
function Arrow() {
  return (
    <svg className="loomwright-ws-arrow" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * D131: what runs in the workspace now, first on the card. Each run is a link to its page (the Runs tab,
 * opened on it) titled in words, with its start and its id; each lane links to its block on the Lanes page; each
 * kernel session is a line. A parked run links to the Queue tab. Nothing renders when nothing runs: the status
 * line says so instead.
 */
/**
 * 2026-12-23 (owner): a running parallel run's Lanes link on the card, opening its Lanes tab on the working lanes
 * (`&focus=working`). Shown only when the kernel lists the run as one of its unsettled parallel runs, so a sequential
 * run never gets a link to an empty page. Until the first read a small loader stands in its place. The lanes list is read on the slow timer: it names runs, not lane states.
 */
export function RunLanesLink({ api, workspace, runId, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly runId: string; readonly pollMs: number }) {
  const { read, reload } = usePolledRead(`overview-lanes:${workspace}`, () => readLanes(api, workspace), () => false, pollMs);
  if (read.lastOk === undefined) {
    // Not read yet and can't be read are said (2026-12-24, owner): an empty end means only that this run has no lanes.
    if (read.latest !== undefined && read.latest.kind !== "ok") {
      return (
        <Unreadable latest={read.latest} route="GET /loomwright/workspaces/:id/lanes" of={workspace}>
          {() => (
            <span className="loomwright-quiet loomwright-ws-lanes-link" data-testid="loomwright-running-lanes-failed">
              Lanes can't be read
            </span>
          )}
        </Unreadable>
      );
    }
    return (
      <LoadingSpot text="Reading lanes…" className="loomwright-ws-lanes-link" testId="loomwright-running-lanes-reading" onRetry={reload}>
        <span className="loomwright-ws-open">
          Lanes
          <Arrow />
        </span>
      </LoadingSpot>
    );
  }
  const run = read.lastOk.runs.find((r) => r.parent_run_id === runId && !r.settled);
  if (run === undefined) return null;
  const asks = run.lanes.reduce((n, l) => n + l.questions, 0);
  return (
    <a className="loomwright-link loomwright-ws-open loomwright-ws-lanes-link" href={`${lanesLink(workspace, runId)}&focus=working`} data-testid="loomwright-running-lanes-link">
      Lanes
      {asks > 0 ? <span className="loomwright-ws-lanes-asks">{` · ${asks === 1 ? "a question waits" : `${asks} questions wait`}`}</span> : null}
      <Arrow />
    </a>
  );
}

function RunningNow({ workspace, view, live, api, pollMs }: { readonly workspace: number; readonly view: RunningView; readonly live: boolean; readonly api?: StudioBridge | undefined; readonly pollMs: number }) {
  if (view.problem !== null) {
    return (
      <section className="loomwright-ws-now" data-state="problem" aria-label="Running now" data-testid="loomwright-running">
        <p className="loomwright-problem">{runningText(view)}</p>
      </section>
    );
  }
  if (!live) return null;
  const lanes = view.lanes.map((id) => ({ id, at: laneOf(id) }));
  return (
    <section className="loomwright-ws-now" aria-label="Running now" data-testid="loomwright-running">
      <StatusDot state="working" label="Running now" />
      <ul className="loomwright-ws-now-list">
        {view.runs.map((id) => {
          const run = runTitle(id);
          return (
            <li key={id} className="loomwright-ws-run" data-testid="loomwright-running-run">
              <a className="loomwright-link loomwright-ws-run-title" href={automateRunLink(workspace, id)}>
                {run.title}
              </a>
              {run.started === null ? null : <span className="loomwright-quiet">{`started ${run.started}`}</span>}
              {run.title === safe(id) ? null : <span className="loomwright-quiet loomwright-mono loomwright-ws-run-id">{safe(id)}</span>}
              {api === undefined ? null : <RunLanesLink api={api} workspace={workspace} runId={id} pollMs={pollMs} />}
            </li>
          );
        })}
        {lanes.length === 0 ? null : (
          <li className="loomwright-ws-lanes" data-testid="loomwright-running-lanes">
            <span className="loomwright-quiet">{lanes.length === 1 ? "Lane" : "Lanes"}</span>
            {lanes.map(({ id, at }) =>
              at === null ? (
                <span key={id} className="loomwright-mono">
                  {safe(id)}
                </span>
              ) : (
                <a key={id} className="loomwright-link loomwright-mono" href={laneLink(workspace, at.run, at.lane)} title={safe(id)}>
                  {at.lane}
                </a>
              ),
            )}
          </li>
        )}
        {view.sessions.map((text) => (
          <li key={text} className="loomwright-quiet" data-testid="loomwright-running-session">
            {text.charAt(0).toUpperCase() + text.slice(1)}
          </li>
        ))}
        {view.runs.length === 0 && view.lanes.length === 0 && view.sessions.length === 0 ? <li className="loomwright-quiet">Reports are running</li> : null}
      </ul>
    </section>
  );
}

/** D131: the signals as rows the owner acts on: a severity mark, the explain line and its link, right-aligned. */
function NeedsYou({ workspace, signals }: { readonly workspace: number; readonly signals: readonly LoomwrightSignalHit[] }) {
  if (signals.length === 0) return null;
  const counts = attentionCounts(signals);
  return (
    <section className="loomwright-ws-needs" aria-labelledby={`loomwright-ws-needs-${workspace}`}>
      <div className="loomwright-ws-section-head">
        <h3 className="loomwright-ws-section-title" id={`loomwright-ws-needs-${workspace}`}>
          {counts.blocked + counts.attention > 0 ? "Needs you" : "Signals"}
        </h3>
        <span className="loomwright-quiet" data-testid="loomwright-attention">
          {attentionText({ signals })}
        </span>
      </div>
      <ul className="loomwright-ws-signals" aria-label="Signals">
        {signals.map((s) => {
          const target = s.resolve.action ?? s.resolve.command;
          const word = SEVERITY_WORD[s.severity] ?? "info";
          return (
            <li key={s.id} className="loomwright-ws-signal" data-testid="loomwright-signal" data-signal={s.id} data-severity={word}>
              <span className="loomwright-ws-sev" data-severity={word} role="img" aria-label={word} title={word} />
              <span className="loomwright-ws-signal-text">
                {s.explain === null ? (
                  <span className="loomwright-quiet">{`${plainReportName(s.report)}: ${safe(s.id)}`}</span>
                ) : (
                  <span data-testid="loomwright-explain">{safe(s.explain)}</span>
                )}
                {s.stale ? <span className="loomwright-quiet"> (on an earlier good result)</span> : null}
              </span>
              {target === undefined ? null : (
                <a className="loomwright-link loomwright-ws-open" href={actionLink(workspace, target, linkArgs(s.resolve.args))} data-testid="loomwright-signal-link">
                  {`Open ${safe(target)}`}
                  <Arrow />
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * D131: every report, folded. The summary counts what is worth a look; inside, the reports with signals, a failure,
 * a stale body or a run going get a line each, those with no result yet follow, and the ones that ran fine and found
 * nothing fold into one line per age. Each name is its plain name; the kernel's name and the full line are its
 * tooltip. It opens by itself when a report failed or is stale.
 */
function ReportsFold({ row }: { readonly row: LoomwrightWorkspaceOverview }) {
  if (row.reports.length === 0) return null;
  const groups = reportGroups(row.reports, row.signals);
  // Counted by what each line shows: a stale body that still carries signals counts "with signals" (its line notes
  // the staleness); only a failure, or a stale body with nothing found, counts "failed or stale".
  const going = groups.surfaced.filter((r) => r.running).length;
  const found = groups.surfaced.filter((r) => !r.running && !reportFailed(r) && (reportCount(r, row.signals) ?? 0) > 0).length;
  const failed = groups.surfaced.length - going - found;
  const opens = groups.surfaced.some((r) => !r.running && (reportFailed(r) || r.stale));
  const parts = [
    going > 0 ? `${going} running` : null,
    found > 0 ? `${found} with signals` : null,
    failed > 0 ? `${failed} failed or stale` : null,
    groups.never.length > 0 ? `${groups.never.length} with no result yet` : null,
    groups.quiet.length > 0 ? `${groups.quiet.reduce((n, g) => n + g.reports.length, 0)} found nothing` : null,
  ].filter((p): p is string => p !== null);
  return (
    <details className="loomwright-ws-reports" open={opens ? true : undefined} data-testid="loomwright-reports">
      <summary>
        <Chevron />
        <span className="loomwright-ws-section-title">Reports</span>
        <span className="loomwright-quiet" data-testid="loomwright-reports-summary">
          {`${row.reports.length} · ${parts.join(" · ")}`}
        </span>
      </summary>
      <div className="loomwright-ws-reports-body">
        {groups.surfaced.length + groups.never.length === 0 ? null : (
          <ul className="loomwright-ws-report-lines" aria-label="Reports">
            {[...groups.surfaced, ...groups.never].map((r) => (
              <ReportLine key={r.report} report={r} signals={row.signals} label={plainReportName(r.report)} />
            ))}
          </ul>
        )}
        {groups.quiet.map((g) => (
          <div key={g.age} className="loomwright-ws-quiet-group">
            <span className="loomwright-quiet">{g.age === "" ? "Found nothing" : `Found nothing, ${g.age}`}</span>
            <ul className="loomwright-ws-quiet-names" aria-label={g.age === "" ? "Found nothing" : `Found nothing, ${g.age}`}>
              {g.reports.map((r) => (
                <li key={r.report} data-testid="loomwright-report" data-report={r.report} data-kind="ok" title={reportView(r, row.signals).text}>
                  {plainReportName(r.report)}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

/** D131: the overview card's status line: the version, the last refresh, readiness, and the quiet states. */
function StatusLine({ row, problem, version, reportsRunning, live, view }: { readonly row: LoomwrightWorkspaceOverview; readonly problem: string | null; readonly version: string | null; readonly reportsRunning: boolean; readonly live: boolean; readonly view: RunningView }) {
  const readiness = readinessText(row.readiness);
  return (
    <ul className="loomwright-ws-status" aria-label="Status">
      <li data-testid="loomwright-version" data-tone={problem === null ? undefined : "danger"}>
        {problem === null ? `Loomwright ${version ?? "unknown"}` : problem}
      </li>
      <li data-testid="loomwright-refreshed" title="When a report last finished">
        {reportsRunning ? `${refreshedText(row)} · reports running` : refreshedText(row)}
      </li>
      <li data-testid="loomwright-readiness">{readiness ?? (row.readiness.running ? "Checking readiness…" : "Readiness not checked yet")}</li>
      {live || view.problem !== null ? null : (
        <li data-testid="loomwright-running">
          {view.state === "parked" ? (
            <a className="loomwright-link" href={workspaceLink(row.workspace_id, "queue")}>
              A run is parked
            </a>
          ) : (
            "Nothing running"
          )}
        </li>
      )}
      {problem === null && row.signals.length === 0 ? (
        <li data-testid="loomwright-attention" data-tone="ok">
          No signals
        </li>
      ) : null}
    </ul>
  );
}

/** One workspace's facts: the overview row, and the head of its own page. */
export function WorkspaceSummary({ row, refreshing, catching, offline, onRefresh, onCatchUp, linked, showCatchUpNote, api, pollMs = 5000 }: WorkspaceSummaryProps) {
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
  // A `starting` session is as live as a `running` one: the kernel lists both as what runs in the workspace.
  const sessionLive = row.running.sessions.some((s) => s.status === "running" || s.status === "starting");
  const live = running || view.state === "live" || view.runs.length > 0 || view.lanes.length > 0 || sessionLive;
  const counts = attentionCounts(row.signals);
  const head = (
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
  );
  const noteLine =
    note === null ? null : (
      <p className="loomwright-note" data-testid="loomwright-catch-up-note">
        {note}
      </p>
    );
  if (linked) {
    // D131: the overview card. What runs and what needs the owner lead; the state is one line; the reports fold.
    return (
      <>
        {head}
        <p className="loomwright-quiet loomwright-mono loomwright-ws-path" data-testid="loomwright-path">
          {row.repo === null ? `${safe(row.path)} · no GitHub remote` : safe(row.path)}
        </p>
        <StatusLine row={row} problem={problem} version={version} reportsRunning={running} live={live} view={view} />
        {noteLine}
        <RunningNow workspace={row.workspace_id} view={view} live={live} api={api} pollMs={pollMs} />
        <NeedsYou workspace={row.workspace_id} signals={row.signals} />
        <ReportsFold row={row} />
      </>
    );
  }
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
      {head}
      {noteLine}
      <p className="loomwright-quiet loomwright-mono" data-testid="loomwright-path">
        {row.repo === null ? `${safe(row.path)} · no GitHub remote` : `${safe(row.repo)} · ${safe(row.path)}`}
      </p>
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
  readonly notice?: Told;
  /** `note` for a catch-up that landed; `problem` for a refusal. */
  readonly noticeTone?: "problem" | "note";
  /** 2026-12-23: reads each running parallel run's lanes for its card's Lanes link. */
  readonly api?: StudioBridge;
  readonly pollMs?: number;
}

export function Overview({ read, refreshing, catching, offline, onRefresh, onCatchUp, onRefreshAll, notice, noticeTone = "problem", api, pollMs }: OverviewProps) {
  const body = read.lastOk;
  const latest = read.latest;
  // lc-8: a search keeps the saved workspaces whose repo or path matches it.
  const [query, setQuery] = useKept("loomwright:search", "");
  const terms = searchTerms(query);
  let content;
  if (body === undefined) {
    if (isUnavailable(read)) content = <Note testId="loomwright-overview-state">This kernel runs no Loomwright cockpit, so there is nothing to show.</Note>;
    else if (latest === undefined) content = (
        <Loading text="Reading your saved workspaces…" testId="loomwright-overview-state">
          <SkeletonLines shape="cards" count={3} />
        </Loading>
      );
    else if (latest.kind !== "ok") content = <Unreadable latest={latest} route="GET /loomwright/overview">{(why) => <Note testId="loomwright-overview-state">{`Your projects can't be read: ${why}.`}</Note>}</Unreadable>;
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
                api={api}
                {...(pollMs === undefined ? {} : { pollMs })}
              />
            </li>
          );
        })}
      </ol>
    );
  }
  const stale = body !== undefined && latest !== undefined && latest.kind !== "ok" ? latest : undefined;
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
      {stale === undefined ? null : <Unreadable latest={stale} route="GET /loomwright/overview">{(why) => <Note testId="loomwright-overview-stale">{`The last read failed (${why}); what is shown is the one before it.`}</Note>}</Unreadable>}
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className={noticeTone === "note" ? "loomwright-note" : "loomwright-problem"} role="alert" data-testid="loomwright-notice">
            {notice.text}
          </p>
        </FailureLine>
      )}
      {content}
    </div>
  );
}
