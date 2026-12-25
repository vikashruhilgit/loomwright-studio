// The Cleanup section of a project's Settings (D202; lc-3, AC2 and AC7): the janitor report's rows by group, each with its action
// and reason. A row that declares an action has its own Run, which starts the guarded action that acts on janitor rows
// (the catalogue entry whose `report` is `janitor`) with that row's id, in that action's mode; its answer (a Manual
// step, an Ask card link, an Auto run) shows under the row. A row whose action is `none`, and a fixed exception (a
// `force-unlock` row, which the kernel always refuses), shows its reason instead of Run.
import { useState } from "react";
import type { LoomwrightCatalogueEntry, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { RunOutcome, useActionStart } from "./ActionCard";
import { refreshWorkspace, replyProblem } from "./cockpit-api";
import { NoMatch, Note } from "./parts";
import { type JanitorRow, changeText, janitorRowRun, matchesSearch, readJanitor, reportAbsence, reportNamed, searchTerms, uncheckedVersion } from "./model";
import type { TabProps } from "./ProjectTabs";

interface RowRunProps {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly entry: LoomwrightCatalogueEntry;
  readonly row: JanitorRow;
  readonly pollMs: number;
  readonly onEnded: () => void;
}

function RefreshCleanup({ api, workspace, running, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly running: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const refresh = async (): Promise<void> => {
    if (busy || running) return;
    setBusy(true);
    const reply = await refreshWorkspace(api, workspace, ["janitor"]);
    setBusy(false);
    if (reply.kind !== "ok") {
      setProblem(`Refresh failed: ${replyProblem("POST /loomwright/workspaces/:id/refresh", reply)}.`);
      return;
    }
    setProblem(undefined);
    reload();
  };
  return (
    <div className="loomwright-setup-check">
      <Button size="row" variant="primary" loading={busy || running} disabled={busy || running} onClick={() => void refresh()} data-testid="loomwright-refresh-cleanup">
        Refresh
      </Button>
      {problem === undefined ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-refresh-cleanup-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

function RowRun({ api, workspace, entry, row, pollMs, onEnded }: RowRunProps) {
  const { outcome, busy, start } = useActionStart(api, workspace, entry.name, pollMs, onEnded);
  return (
    <>
      <span className="loomwright-item-side">
        <Button size="row" variant="secondary" loading={busy} onClick={() => void start({ input: { ids: row.id } })} data-testid="loomwright-row-run" aria-label={`Run ${safe(entry.name)} on ${row.id}`}>
          {`Run ${row.action}`}
        </Button>
      </span>
      <div className="loomwright-row-run">
        <p className="loomwright-quiet" data-testid="loomwright-row-changes">
          {changeText(entry, [], row)}
        </p>
        <RunOutcome outcome={outcome} />
      </div>
    </>
  );
}

export function CleanupTab({ api, workspace, data, pollMs, reload, query = "" }: TabProps) {
  const report = reportNamed(data.reports, "janitor");
  const body = data.bodies.janitor;
  const absence = reportAbsence(report, body, "janitor", uncheckedVersion(data));
  const refresh = report?.declared === true ? <RefreshCleanup api={api} workspace={workspace} running={report.running} reload={reload} /> : null;
  if (absence !== null) {
    return (
      <div className="loomwright-area" data-testid="loomwright-cleanup">
        <Note testId="loomwright-cleanup-absent">{absence}</Note>
        {refresh}
      </div>
    );
  }
  const view = readJanitor(body);
  if (view.kind !== "ok") {
    return (
      <div className="loomwright-area" data-testid="loomwright-cleanup">
        <Note testId="loomwright-cleanup-absent">This janitor report's shape is not understood, so nothing is shown from it.</Note>
        {refresh}
      </div>
    );
  }
  const actor = data.actions.find((a) => a.kind === "action" && a.report === "janitor");
  // lc-8: a search keeps the janitor rows that match it, and the groups that still hold one.
  const terms = searchTerms(query);
  const groups =
    terms.length === 0
      ? view.groups
      : view.groups.map((g) => ({ ...g, rows: g.rows.filter((r) => matchesSearch(terms, r.id, r.what, r.action, r.state, r.reason, g.title)) })).filter((g) => g.rows.length > 0);
  return (
    <div className="loomwright-area" data-testid="loomwright-cleanup">
      <div className="loomwright-setup-head">
        <p className="loomwright-label">{view.actionable === null ? "Janitor's rows" : `${view.actionable} ${view.actionable === 1 ? "row" : "rows"} janitor can clear`}</p>
        {refresh}
      </div>
      {actor === undefined ? <Note testId="loomwright-cleanup-no-action">This Loomwright declares no action that acts on janitor rows, so no row can be run from here.</Note> : null}
      {terms.length > 0 && groups.length === 0 ? <NoMatch query={query} /> : null}
      {groups.map((group, gi) => (
        <section key={`${group.group}-${gi}`} className="loomwright-group" aria-label={group.title} data-testid="loomwright-janitor-group" data-group={group.group}>
          <h3 className="loomwright-label">{`${group.title} (${group.rows.length})`}</h3>
          {group.notes.map((n, ni) => (
            <p key={ni} className="loomwright-quiet">
              {n}
            </p>
          ))}
          {group.rows.length === 0 ? null : (
            <ul className="loomwright-items">
              {group.rows.map((row) => {
                const run = janitorRowRun(row);
                return (
                  <li key={row.id} className="loomwright-item" data-testid="loomwright-janitor-row" data-id={row.id} data-action={row.action}>
                    <span className="loomwright-item-main">
                      <span className="loomwright-mono">{row.what === "" ? row.id : row.what}</span>
                      <Badge tone={row.action === "force-unlock" ? "danger" : row.action === "none" ? "neutral" : "attention"}>{row.action}</Badge>
                      {row.state === "" ? null : <span className="loomwright-quiet">{row.state}</span>}
                    </span>
                    {run.kind === "reason" || actor === undefined ? (
                      <span className="loomwright-item-evidence" data-testid="loomwright-row-reason">
                        {run.kind === "reason" ? run.text : row.reason}
                      </span>
                    ) : (
                      <>
                        <span className="loomwright-item-evidence">{row.reason}</span>
                        <RowRun api={api} workspace={workspace} entry={actor} row={row} pollMs={pollMs} onEnded={reload} />
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
