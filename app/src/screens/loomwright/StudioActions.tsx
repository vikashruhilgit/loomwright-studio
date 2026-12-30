// D188: when each Studio action last ran here (the old "Recent cockpit runs"): one row per action, its last use only, not
// a history of runs. Folded at the bottom of the Runs tab; a search that matches a row opens it.
import { useEffect, useRef } from "react";
import type { LoomwrightActionRun, LoomwrightWorkspaceResponse } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { RUN_STATUS_WORDS, runOutcomeWords, withLeftOut } from "./ActionCard";
import { matchesSearch, plainReportName, timeText } from "./model";
import { useKept } from "../../shell/navigation";

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = { done: "neutral", running: "accent", awaiting_approval: "attention", failed: "danger", denied: "neutral", refused: "danger", inert: "neutral" };

/** Each action's last run that matches, newest first. */
export function lastActionRuns(actions: LoomwrightWorkspaceResponse["actions"], terms: readonly string[]): readonly LoomwrightActionRun[] {
  return actions
    .flatMap((a) => (a.last_run === null ? [] : [a.last_run]))
    .filter((run) => matchesSearch(terms, run.action, plainReportName(run.action), run.status, RUN_STATUS_WORDS[run.status], run.outcome))
    .sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : b.id - a.id));
}

export function StudioActions({ runs, searching }: { readonly runs: readonly LoomwrightActionRun[]; readonly searching: boolean }) {
  const [open, setOpen] = useKept("studio-actions", searching);
  const was = useRef(searching);
  useEffect(() => {
    if (was.current === searching) return;
    was.current = searching;
    setOpen(searching);
  }, [searching, setOpen]);
  if (runs.length === 0) return null;
  return (
    <details className="lw-runs-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-testid="loomwright-studio-actions">
      <summary>{`Studio actions (${runs.length})`}</summary>
      <p className="loomwright-quiet">When each Studio action last ran in this project.</p>
      <ul className="loomwright-items" aria-label="Studio actions">
        {runs.map((run) => (
          <li key={run.id} className="loomwright-item" data-testid="loomwright-recent-run">
            <span className="loomwright-item-main">
              <span className="loomwright-strong" title={safe(run.action)}>{plainReportName(run.action)}</span>
              <span className="loomwright-quiet">{timeText(run.started_at)}</span>
            </span>
            <span className="loomwright-item-side">
              <Badge tone={STATUS_TONE[run.status] ?? "neutral"}>{RUN_STATUS_WORDS[run.status] ?? safe(run.status)}</Badge>
            </span>
            {run.outcome === null ? null : <span className="loomwright-quiet loomwright-item-evidence">{withLeftOut(run, runOutcomeWords(run.outcome))}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
