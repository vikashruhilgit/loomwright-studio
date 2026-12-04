// The Loomwright screen's Runs tab (lc-3, AC2): what runs in the workspace now (its Loomwright run state, the live
// runs and lanes, the kernel sessions in it, from the read's `running`), and its recent cockpit action runs (each
// action's last run, newest first). Run ids, outcomes and agent names are untrusted text, shown as text.
import { safe } from "../settings/model";
import { RUN_STATUS_WORDS } from "./ActionCard";
import { Note } from "./parts";
import { runningView, timeText } from "./model";
import type { TabProps } from "./ProjectTabs";

export function RunsTab({ data }: TabProps) {
  const view = runningView(data.running);
  const recent = data.actions
    .flatMap((a) => (a.last_run === null ? [] : [a.last_run]))
    .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : b.id - a.id));
  return (
    <div className="loomwright-area" data-testid="loomwright-runs">
      <section className="loomwright-group" aria-label="Live">
        <h3 className="loomwright-label">Live now</h3>
        {view.problem !== null ? (
          <p className="loomwright-problem" data-testid="loomwright-runs-problem">{`The run state can't be read: ${view.problem}`}</p>
        ) : (
          <p data-testid="loomwright-runs-state">{view.state === "live" ? "A Loomwright run is live." : view.state === "parked" ? "A Loomwright run is parked." : "No Loomwright run is live."}</p>
        )}
        <ul className="loomwright-items" aria-label="Runs and lanes">
          {view.runs.map((id) => (
            <li key={id} className="loomwright-item loomwright-mono" data-testid="loomwright-live-run">{`Run ${id}`}</li>
          ))}
          {view.lanes.map((id) => (
            <li key={id} className="loomwright-item loomwright-mono" data-testid="loomwright-live-lane">{`Lane ${id}`}</li>
          ))}
          {view.sessions.map((s) => (
            <li key={s} className="loomwright-item" data-testid="loomwright-live-session">
              {s}
            </li>
          ))}
        </ul>
      </section>
      <section className="loomwright-group" aria-label="Recent">
        <h3 className="loomwright-label">Recent cockpit runs</h3>
        {recent.length === 0 ? (
          <Note testId="loomwright-runs-none">No cockpit action has run in this workspace yet.</Note>
        ) : (
          <ul className="loomwright-items">
            {recent.map((run) => (
              <li key={run.id} className="loomwright-item" data-testid="loomwright-recent-run">
                {`${safe(run.action)} · ${timeText(run.started_at)} · ${RUN_STATUS_WORDS[run.status] ?? safe(run.status)}`}
                {run.outcome === null ? null : <span className="loomwright-quiet loomwright-item-evidence">{safe(run.outcome)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
