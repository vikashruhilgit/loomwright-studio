// The Loomwright screen's Backlog tab (2026-12-11, owner): one row per requirement item from Loomwright's `/backlog`
// board report (`/loomwright:backlog --json`), with its state, the run it belongs to, its PR and its lane, a state
// filter and the tab's search. The board is the authority: every state is the board's own word, never one Studio
// derives. A run-level backlog doc (`_BACKLOG*.md`) is a plan, not an item, so it is not a row (`readBacklog`). The
// stale runs the board names follow the rows.
//
// A report the install does not declare says so in one line; for a Loomwright version Studio has not checked by hand
// it says that instead ("Studio hasn't checked Loomwright <version> yet"), since the gap is Studio's, not Loomwright's.
// A body this build can't read says so too. Every board value is untrusted text, rendered as text; a PR opens only
// through the app's link allowlist, from its number and the saved repo, never from board text.
import { useState } from "react";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { SelectField } from "../../components/Input/Input";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { NoMatch, Note } from "./parts";
import { type BacklogItem, BACKLOG_COLLAPSED, matchesSearch, readBacklog, reportAbsence, reportNamed, runIdOf, searchTerms, staleWords, stateWords, timeText, uncheckedVersion } from "./model";
import type { TabProps } from "./ProjectTabs";
import { workspaceLink } from "./route";
import { ClippedValue } from "../../components/CopyValue/CopyValue";

/** Rows drawn at first; "Show more" adds this many again (a board can hold hundreds). */
export const BACKLOG_PAGE = 200;

/** The filter that shows every state except the settled ones (`BACKLOG_COLLAPSED`: done and abandoned). */
export const FILTER_UNSETTLED = "unsettled";
/** The filter that shows every row. */
export const FILTER_ALL = "all";

/** Each board state's badge tone; any other state is neutral. */
const STATE_TONE: Readonly<Record<string, BadgeTone>> = Object.freeze({
  done: "ok",
  in_flight: "accent",
  pr_open: "accent",
  conflict: "danger",
  unknown: "danger",
  parked: "parked",
  open: "attention",
  merged_unstamped: "attention",
});

/** Whether `item` passes the filter `filter` (a state, `unsettled` or `all`). */
export function backlogFilterKeeps(filter: string, item: Pick<BacklogItem, "state">): boolean {
  if (filter === FILTER_ALL) return true;
  if (filter === FILTER_UNSETTLED) return !BACKLOG_COLLAPSED.has(item.state);
  return item.state === filter;
}

/** A PR link from its number and the saved repo only, or null. */
function prUrl(repo: string | null, n: number | null): string | null {
  if (repo === null || n === null || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return `https://github.com/${repo}/pull/${n}`;
}

function BacklogRow({ api, workspace, repo, item }: { readonly api: TabProps["api"]; readonly workspace: number; readonly repo: string | null; readonly item: BacklogItem }) {
  const url = prUrl(repo, item.prNumber);
  const runId = item.run === null ? null : runIdOf(item.run);
  return (
    <tr data-testid="loomwright-backlog-item" data-state={item.state}>
      <td>
        <span className="loomwright-mono loomwright-backlog-name">{item.item}</span>
        {item.evidence === "" ? null : (
          <ClippedValue value={item.evidence} what="evidence" className="loomwright-quiet" />
        )}
      </td>
      <td>
        <Badge tone={STATE_TONE[item.state] ?? "neutral"}>{stateWords(item.state)}</Badge>
      </td>
      <td data-testid="loomwright-backlog-run">
        {runId === null ? (
          <span className="loomwright-quiet">None</span>
        ) : (
          <a className="loomwright-link loomwright-mono" href={`${workspaceLink(workspace, "automate-runs")}?run=${encodeURIComponent(runId)}`} title={safe(item.run ?? "")}>
            {safe(runId)}
          </a>
        )}
      </td>
      <td data-testid="loomwright-backlog-pr">
        {item.pr === null ? (
          <span className="loomwright-quiet">None</span>
        ) : url === null ? (
          <span>{item.pr}</span>
        ) : (
          <button type="button" className="loomwright-link" title={url} onClick={() => void openExternalUrl(api, url)}>
            {item.pr}
          </button>
        )}
        {item.prState === null ? null : <span className="loomwright-quiet">{` ${item.prState.toLowerCase()}`}</span>}
      </td>
      <td data-testid="loomwright-backlog-lane">{item.lane === null ? <span className="loomwright-quiet">None</span> : <span className="loomwright-mono">{item.lane}</span>}</td>
    </tr>
  );
}

export function BacklogTab({ api, workspace, data, query = "" }: TabProps) {
  const report = reportNamed(data.reports, "backlog");
  const body = data.bodies.backlog;
  const [filter, setFilter] = useState(FILTER_UNSETTLED);
  const [limit, setLimit] = useState(BACKLOG_PAGE);
  const absence = reportAbsence(report, body, "backlog", uncheckedVersion(data));
  if (absence !== null) return <Note testId="loomwright-backlog-absent">{absence}</Note>;
  const view = readBacklog(body);
  if (view.kind !== "ok") return <Note testId="loomwright-backlog-absent">This backlog report's shape is not understood, so nothing is shown from it.</Note>;
  const items = view.groups.flatMap((g) => g.items);
  const terms = searchTerms(query);
  const searched = items.filter((i) => matchesSearch(terms, i.item, i.state, stateWords(i.state), i.evidence, i.pr, i.prState, i.run, i.lane));
  const rows = searched.filter((i) => backlogFilterKeeps(filter, i));
  const shown = rows.slice(0, limit);
  const countOf = (keep: (i: BacklogItem) => boolean): number => searched.filter(keep).length;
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
      <div className="loomwright-backlog-filter">
        <SelectField
          label="Show"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setLimit(BACKLOG_PAGE);
          }}
          data-testid="loomwright-backlog-filter"
        >
          <option value={FILTER_UNSETTLED}>{`Not done or abandoned (${countOf((i) => backlogFilterKeeps(FILTER_UNSETTLED, i))})`}</option>
          <option value={FILTER_ALL}>{`Every item (${searched.length})`}</option>
          {view.groups.map((g) => (
            <option key={g.state} value={g.state}>{`${stateWords(g.state)} (${countOf((i) => i.state === g.state)})`}</option>
          ))}
        </SelectField>
      </div>
      {terms.length > 0 && rows.length === 0 ? <NoMatch query={query} /> : null}
      {terms.length === 0 && rows.length === 0 ? <Note testId="loomwright-backlog-none">No item is in this state.</Note> : null}
      {rows.length === 0 ? null : (
        <table className="loomwright-backlog-table" aria-label="Backlog items" data-testid="loomwright-backlog-table">
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col">State</th>
              <th scope="col">Run</th>
              <th scope="col">PR</th>
              <th scope="col">Lane</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item, index) => (
              <BacklogRow key={`${item.item}-${index}`} api={api} workspace={workspace} repo={data.repo} item={item} />
            ))}
          </tbody>
        </table>
      )}
      {rows.length > shown.length ? (
        <button type="button" className="loomwright-link" data-testid="loomwright-backlog-more" onClick={() => setLimit(limit + BACKLOG_PAGE)}>
          {`Show ${Math.min(BACKLOG_PAGE, rows.length - shown.length)} more of ${rows.length - shown.length}`}
        </button>
      ) : null}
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
