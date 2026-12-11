// The Loomwright screen's Backlog tab (lc-3, AC2): the workspace's backlog report body (`/loomwright:backlog --json`)
// grouped by state with totals, the follow-up and unknown counts, and the stale runs. Done and Abandoned start
// collapsed, and a collapsed group renders its count only (a board can hold hundreds of items). A report the install
// does not declare, or with no result, says so in one line; a body this build can't read says so too.
import { useState } from "react";
import { Badge } from "../../components/Badge/Badge";
import { Chevron, NoMatch, Note } from "./parts";
import { BACKLOG_COLLAPSED, matchesSearch, readBacklog, reportAbsence, reportNamed, searchTerms, staleWords, stateWords, timeText } from "./model";
import type { TabProps } from "./ProjectTabs";

export function BacklogTab({ data, query = "" }: TabProps) {
  const report = reportNamed(data.reports, "backlog");
  const body = data.bodies.backlog;
  const [open, setOpen] = useState<ReadonlySet<string> | null>(null);
  const absence = reportAbsence(report, body, "backlog", data.loomwright);
  if (absence !== null) return <Note testId="loomwright-backlog-absent">{absence}</Note>;
  const view = readBacklog(body);
  if (view.kind !== "ok") return <Note testId="loomwright-backlog-absent">This backlog report's shape is not understood, so nothing is shown from it.</Note>;
  // lc-8: a search keeps only matching items, and opens every group that holds one (Done and Abandoned too).
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const groups = searching
    ? view.groups.map((g) => ({ ...g, matched: g.items.filter((i) => matchesSearch(terms, i.item, i.state, stateWords(i.state), i.evidence, i.pr)) })).filter((g) => g.matched.length > 0)
    : view.groups.map((g) => ({ ...g, matched: g.items }));
  const opened = searching ? new Set(groups.map((g) => g.state)) : (open ?? new Set(view.groups.map((g) => g.state).filter((s) => !BACKLOG_COLLAPSED.has(s))));
  const toggle = (state: string): void => {
    const next = new Set(opened);
    if (next.has(state)) next.delete(state);
    else next.add(state);
    setOpen(next);
  };
  const stale = data.stale_bodies.backlog === true || report?.stale === true;
  return (
    <div className="loomwright-area" data-testid="loomwright-backlog">
      <div className="loomwright-bar">
        <p className="loomwright-label" data-testid="loomwright-backlog-totals">
          {[
            `${view.itemCount} items`,
            `${view.followUp ?? "?"} follow up`,
            `${view.unknown ?? "?"} unknown`,
            `${view.staleRuns.length} stale ${view.staleRuns.length === 1 ? "run" : "runs"}`,
          ].join(" · ")}
        </p>
        {report?.finished_at === null || report?.finished_at === undefined ? null : <span className="loomwright-quiet">{`From backlog, ${timeText(report.finished_at)}`}</span>}
      </div>
      {stale ? <Note testId="loomwright-backlog-stale">{`Stale: ${staleWords(report)}; this is an earlier good result.`}</Note> : null}
      <ul className="loomwright-totals" aria-label="Totals by state">
        {view.totals.map(([state, n]) => (
          <li key={state} data-testid="loomwright-backlog-total" data-state={state}>
            <Badge tone="neutral">{`${stateWords(state)} ${n}`}</Badge>
          </li>
        ))}
      </ul>
      {searching && groups.length === 0 ? <NoMatch query={query} /> : null}
      {groups.map((group) => {
        const isOpen = opened.has(group.state);
        const listId = `loomwright-backlog-${group.state}`;
        return (
          <section key={group.state} className="loomwright-group" data-testid="loomwright-backlog-group" data-state={group.state}>
            <button type="button" className="loomwright-group-toggle" aria-expanded={isOpen} aria-controls={listId} onClick={() => toggle(group.state)}>
              <Chevron />
              {searching ? `${stateWords(group.state)} (${group.matched.length} of ${group.total})` : stateWords(group.state)}
              {searching ? null : <Badge tone="neutral">{String(group.total)}</Badge>}
            </button>
            {isOpen ? (
              <ul className="loomwright-items" id={listId}>
                {group.matched.map((item, index) => (
                  <li key={`${item.item}-${index}`} className="loomwright-item" data-testid="loomwright-backlog-item">
                    <span className="loomwright-item-main">
                      <span className="loomwright-mono">{item.item}</span>
                      {item.pr === null ? null : <Badge tone="neutral">{`PR ${item.pr}`}</Badge>}
                    </span>
                    {item.evidence === "" ? null : <span className="loomwright-quiet loomwright-item-evidence">{item.evidence}</span>}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      <section className="loomwright-group" aria-label="Stale runs">
        <h3 className="loomwright-label">Stale runs</h3>
        {view.staleRuns.length === 0 ? (
          <Note>No stale runs.</Note>
        ) : (
          <ul className="loomwright-items">
            {view.staleRuns.map((run, index) => (
              <li key={`${run.runFile}-${index}`} className="loomwright-item" data-testid="loomwright-stale-run">
                <span className="loomwright-item-main">
                  <span className="loomwright-mono">{run.runFile}</span>
                </span>
                <span className="loomwright-quiet loomwright-item-evidence">{run.reason}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
