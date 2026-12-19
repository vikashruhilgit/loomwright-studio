// The Loomwright screen's Runs tab (lc-3, AC2): what runs in the workspace now (its Loomwright run state, the live
// runs and lanes, the kernel sessions in it, from the read's `running`), and its recent cockpit action runs (each
// action's last run, newest first). Run ids, outcomes and agent names are untrusted text, shown as text.
// 2026-12-19: a live run's row opens its Automate runs page (and a parallel run's Lanes page); a live lane's row
// opens its lane's block on the Lanes page. Ids reach an href only URL-encoded (`./route`).
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { RUN_STATUS_WORDS } from "./ActionCard";
import { NoMatch, Note } from "./parts";
import { laneOfRunId, matchesSearch, runningView, searchTerms, timeText } from "./model";
import type { TabProps } from "./ProjectTabs";
import { automateRunLink, laneLink, lanesLink, workspaceLink } from "./route";

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = { done: "neutral", running: "accent", awaiting_approval: "attention", failed: "danger", denied: "neutral", refused: "danger", inert: "neutral" };

export function RunsTab({ workspace, data, query = "" }: TabProps) {
  const terms = searchTerms(query);
  const all = runningView(data.running);
  // lc-8: a search keeps the live runs, lanes, sessions and recent cockpit runs that match it.
  const view = { ...all, runs: all.runs.filter((id) => matchesSearch(terms, id)), lanes: all.lanes.filter((id) => matchesSearch(terms, id)), sessions: all.sessions.filter((s) => matchesSearch(terms, s)) };
  const recent = data.actions
    .flatMap((a) => (a.last_run === null ? [] : [a.last_run]))
    .filter((run) => matchesSearch(terms, run.action, run.status, RUN_STATUS_WORDS[run.status], run.outcome))
    .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : b.id - a.id));
  // 2026-12-19: a run is parallel when a live lane belongs to it; its row then also opens its Lanes page.
  const parallel = new Set(all.lanes.flatMap((id) => laneOfRunId(id)?.runId ?? []));
  const nothing = terms.length > 0 && view.runs.length + view.lanes.length + view.sessions.length + recent.length === 0;
  return (
    <div className="loomwright-area" data-testid="loomwright-runs">
      {nothing ? <NoMatch query={query} /> : null}
      <section className="loomwright-group" aria-label="Live">
        <h3 className="loomwright-label">Live now</h3>
        {view.problem !== null ? (
          <p className="loomwright-problem" data-testid="loomwright-runs-problem">{`The run state can't be read: ${view.problem}`}</p>
        ) : (
          <p data-testid="loomwright-runs-state">{view.state === "live" ? "A Loomwright run is live." : view.state === "parked" ? "A Loomwright run is parked." : "No Loomwright run is live."}</p>
        )}
        <ul className="loomwright-items" aria-label="Runs and lanes">
          {view.runs.map((id) => (
            <li key={id} className="loomwright-item" data-testid="loomwright-live-run">
              <a className="loomwright-item-main loomwright-link" href={automateRunLink(workspace, id)} aria-label={`Open run ${id}`}>
                <Badge tone="accent">Run</Badge>
                <span className="loomwright-mono">{` ${id}`}</span>
              </a>
              {parallel.has(id) ? (
                <span className="loomwright-item-side">
                  <a className="loomwright-link" href={lanesLink(workspace, id)} aria-label={`Open the lanes of ${id}`}>
                    Open lanes
                  </a>
                </span>
              ) : null}
            </li>
          ))}
          {view.lanes.map((id) => (
            <li key={id} className="loomwright-item" data-testid="loomwright-live-lane">
              <a className="loomwright-item-main loomwright-link" href={liveLaneHref(workspace, id)} aria-label={`Open lane ${id}`}>
                <Badge tone="accent">Lane</Badge>
                <span className="loomwright-mono">{` ${id}`}</span>
              </a>
            </li>
          ))}
          {view.sessions.map((s) => (
            <li key={s} className="loomwright-item" data-testid="loomwright-live-session">
              <span className="loomwright-item-main">
                <Badge tone="neutral">Session</Badge>
                <span>{s}</span>
              </span>
              <span className="loomwright-item-side">
                <a className="loomwright-link" href="#/sessions">
                  Open in Sessions
                </a>
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="loomwright-group" aria-label="Recent">
        <h3 className="loomwright-label">Recent cockpit runs</h3>
        {recent.length === 0 && terms.length > 0 ? null : recent.length === 0 ? (
          <Note testId="loomwright-runs-none">No cockpit action has run in this workspace yet.</Note>
        ) : (
          <ul className="loomwright-items">
            {recent.map((run) => (
              <li key={run.id} className="loomwright-item" data-testid="loomwright-recent-run">
                <span className="loomwright-item-main">
                  <span className="loomwright-strong">{safe(run.action)}</span>
                  <span className="loomwright-quiet">{` · ${timeText(run.started_at)} · run ${run.id}`}</span>
                </span>
                <span className="loomwright-item-side">
                  <Badge tone={STATUS_TONE[run.status] ?? "neutral"}>{RUN_STATUS_WORDS[run.status] ?? safe(run.status)}</Badge>
                </span>
                {run.outcome === null ? null : <span className="loomwright-quiet loomwright-item-evidence">{safe(run.outcome)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** A live lane's page: its block on its parent run's Lanes page, or the Lanes tab when the id names no parent and lane. */
function liveLaneHref(workspace: number, id: string): string {
  const parts = laneOfRunId(id);
  return parts === null ? workspaceLink(workspace, "lanes") : laneLink(workspace, parts.runId, parts.lane);
}
