// D188: the Runs tab's finished runs, newest first and a page at a time as the kernel orders them: two lines a run, and
// the rest (items, PRs, lanes, speed, answers, timeline) behind its row. A run read from Loomwright's meta branch says
// so, and one whose file never reached done keeps its own status: only this checkout's lock says a run is live.
import type { Ref } from "react";
import type { LoomwrightAutomateRun, LoomwrightMetaState } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { ClippedValue, CopyButton } from "../../components/CopyValue/CopyValue";
import { safe } from "../settings/model";
import type { TabProps } from "./ProjectTabs";
import { useOpenedByLink } from "./RunCard";
import { RunOpened } from "./RunDetails";
import { CLAIMED_ELSEWHERE } from "./held-elsewhere";
import type { OtherRunsOf } from "./other-runs";
import { Chevron } from "./parts";
import { itemsDone, runName, runTimes, statusBadge } from "./runs-model";

export function FinishedRow({ api, workspace, pollMs, run, meta, open, toggle, linked, otherRuns }: { readonly api: TabProps["api"]; readonly workspace: number; readonly pollMs: number; readonly run: LoomwrightAutomateRun; readonly meta: LoomwrightMetaState; readonly open: boolean; readonly toggle: () => void; readonly linked: boolean; readonly otherRuns?: OtherRunsOf }) {
  const ref = useOpenedByLink<HTMLLIElement>(linked);
  if (run.kind === "problem") {
    return (
      <li ref={ref} className="loomwright-item" data-testid="loomwright-automate-problem" data-run={run.run_id}>
        <ClippedValue value={safe(run.run_id)} what="run id" mono />
        <span className="loomwright-problem loomwright-item-evidence">{`Can't be shown: ${safe(run.message)}`}</span>
        <CopyButton value={safe(run.message)} what="error" quiet />
      </li>
    );
  }
  const listId = `loomwright-automate-${run.run_id}`;
  const lanes = run.lane_runs?.length ?? 0;
  const facts = [
    itemsDone(run),
    lanes === 0 ? null : `${lanes} ${lanes === 1 ? "lane" : "lanes"}`,
    runTimes(run),
    run.origin === "meta" ? `read from ${meta === null ? "the meta branch" : safe(meta.branch)}` : null,
  ];
  return (
    <li ref={ref} className="lw-runs-row" data-testid="loomwright-automate-run" data-run={run.run_id} data-status={run.status}>
      <button type="button" className="lw-runs-row-toggle" aria-expanded={open} aria-controls={listId} title={safe(run.run_id)} onClick={toggle}>
        <Chevron />
        <span className="lw-runs-name">{runName(run)}</span>
        {run.status === "done" ? null : <Badge tone={statusBadge(run).tone}>{statusBadge(run).words}</Badge>}
      </button>
      <div className="lw-runs-facts loomwright-quiet">
        <span data-testid="loomwright-automate-facts">{facts.filter((p) => p !== null).join(" · ")}</span>
      </div>
      {run.status !== "done" && run.pause_reason !== null ? <p className="loomwright-quiet">{run.pause_reason === CLAIMED_ELSEWHERE ? "Paused: every item left was being built in another run." : `Paused: ${safe(run.pause_reason.replace(/_/g, " "))}`}</p> : null}
      {open ? <RunOpened id={listId} api={api} workspace={workspace} run={run} pollMs={pollMs} finished otherRuns={otherRuns} /> : null}
    </li>
  );
}

/** Newer and Older, and which of the finished runs this page holds. */
export function Pager({ first, last, total, onNewer, onOlder, headingRef }: { readonly first: number; readonly last: number; readonly total: number; readonly onNewer: (() => void) | null; readonly onOlder: (() => void) | null; readonly headingRef: Ref<HTMLElement> }) {
  if (onNewer === null && onOlder === null) return null;
  const go = (act: () => void) => () => {
    act();
    // The next page starts at its top, not where the last one was left.
    if (headingRef !== null && typeof headingRef === "object") headingRef.current?.scrollIntoView?.({ block: "start" });
  };
  return (
    <nav className="lw-runs-pager" aria-label="Pages of finished runs">
      <span className="loomwright-quiet" data-testid="loomwright-automate-range">{last < first ? `None of ${total} on this page` : `${first} to ${last} of ${total}`}</span>
      {onNewer === null ? null : (
        <button type="button" className="loomwright-link" data-testid="loomwright-automate-newer" onClick={go(onNewer)}>
          Newer runs
        </button>
      )}
      {onOlder === null ? null : (
        <button type="button" className="loomwright-link" data-testid="loomwright-automate-older" onClick={go(onOlder)}>
          Older runs
        </button>
      )}
    </nav>
  );
}
