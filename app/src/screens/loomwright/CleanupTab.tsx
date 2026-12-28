// The Cleanup section of a project's Settings (D202; lc-3, AC2 and AC7): the janitor report's rows, what can be cleared
// first. Rows one click clears together (Loomwright's action takes the whole set, whichever row is picked) are one row
// with one button; old Loomwright versions fold into one line, each with its own; rows Loomwright only reports are one
// fold, with their reasons. A button starts the guarded action that acts on janitor rows (the catalogue entry whose
// `report` is `janitor`) with that row's id, in that action's mode; its answer (a Manual step, an Ask card link, an
// Auto run) shows under the row. A row whose action is `none`, and a fixed exception (a `force-unlock` row, which the
// kernel always refuses), has no button. The section says when and by which Loomwright its list was read, and
// "Nothing to clear" only after a good read. Loomwright's own words stay under each row; every string shows as text.
import { useState } from "react";
import type { ReactNode } from "react";
import type { LoomwrightCatalogueEntry, LoomwrightReportState, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { safe } from "../settings/model";
import { RunOutcome, useActionStart } from "./ActionCard";
import { refreshWorkspace } from "./cockpit-api";
import { Fold, NoMatch, Note } from "./parts";
import { type JanitorRow, type JanitorView, changeText, janitorRowRun, matchesSearch, readJanitor, reportAbsence, reportFailed, reportNamed, searchTerms, timeText, uncheckedVersion } from "./model";
import type { TabProps } from "./ProjectTabs";
import { workspaceLink } from "./route";
import { type CleanupSet, cleanupParts, rowWords, sizeWords } from "./upkeep-model";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

function RefreshCleanup({ api, workspace, running, never, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly running: boolean; readonly never: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | undefined>(undefined);
  const refresh = async (): Promise<void> => {
    if (busy || running) return;
    setBusy(true);
    const reply = await refreshWorkspace(api, workspace, ["janitor"]);
    setBusy(false);
    if (reply.kind !== "ok") {
      setProblem(replyFailed(reply, { action: "Read the cleanup report again", request: "POST /loomwright/workspaces/:id/refresh", undone: "nothing was read", check: "Look at when it was last read before you press it again." }));
      return;
    }
    setProblem(undefined);
    reload();
  };
  return (
    <div className="loomwright-setup-check">
      <Button size="row" variant="secondary" loading={busy || running} disabled={busy || running} onClick={() => void refresh()} data-testid="loomwright-refresh-cleanup">
        {never ? "Look now" : "Read again"}
      </Button>
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-refresh-cleanup-problem" />
    </div>
  );
}

/** What a row's button needs; `entry` undefined: this Loomwright has no action that acts on janitor rows, so no button. */
interface Acting {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly entry: LoomwrightCatalogueEntry | undefined;
  readonly pollMs: number;
  readonly onEnded: () => void;
}

function RowRun({ acting, entry, row, label, title }: { readonly acting: Acting; readonly entry: LoomwrightCatalogueEntry; readonly row: JanitorRow; readonly label: string; readonly title: string }) {
  const { outcome, busy, start } = useActionStart(acting.api, acting.workspace, entry.name, acting.pollMs, acting.onEnded);
  return (
    <>
      <span className="loomwright-upkeep-act">
        <Button size="row" variant="secondary" loading={busy} onClick={() => void start({ input: { ids: row.id } })} data-testid="loomwright-row-run" aria-label={title === label ? label : title}>
          {label}
        </Button>
      </span>
      <div className="loomwright-upkeep-outcome">
        <RunOutcome outcome={outcome} />
      </div>
    </>
  );
}

/** Loomwright's own words on a row, and what the kernel says pressing its button changes. */
function Said({ row, entry, reason }: { readonly row: JanitorRow; readonly entry: LoomwrightCatalogueEntry | undefined; readonly reason: boolean }) {
  return (
    <details className="loomwright-more">
      <summary>What Loomwright says</summary>
      <div className="loomwright-upkeep-detail">
        <p>{[row.what, row.state].filter((t) => t !== "").join(" · ")}</p>
        {reason ? <p>{row.reason}</p> : null}
        {row.evidence === "" ? null : <p>{row.evidence}</p>}
        {entry === undefined ? null : <p data-testid="loomwright-row-changes">{changeText(entry, [], row)}</p>}
      </div>
    </details>
  );
}

function ClearRow({ row, acting }: { readonly row: JanitorRow; readonly acting: Acting }) {
  const { title, does, run, reasonInView } = rowWords(row);
  return (
    <li className="loomwright-upkeep-row" data-testid="loomwright-janitor-row" data-id={row.id} data-action={row.action}>
      <div className="loomwright-upkeep-copy">
        <span className="loomwright-upkeep-title">{title}</span>
        {does === "" ? null : <span>{does}</span>}
        {reasonInView && row.reason !== "" ? <span data-testid="loomwright-row-reason">{row.reason}</span> : null}
        {title === row.what || row.what === "" ? null : <span className="loomwright-upkeep-detail">{row.what}</span>}
        <Said row={row} entry={acting.entry} reason={!reasonInView} />
      </div>
      {acting.entry === undefined ? null : <RowRun acting={acting} entry={acting.entry} row={row} label={run} title={`${run}: ${title}${title === row.what || row.what === "" ? "" : ` (${row.what})`}`} />}
    </li>
  );
}

/** A set one click clears: any row's id stands for all of them, so the first is sent. */
function ClearSet({ set, acting }: { readonly set: CleanupSet; readonly acting: Acting }) {
  const first = set.rows[0] as JanitorRow;
  return (
    <li className="loomwright-upkeep-row" data-testid={`loomwright-cleanup-together-${set.action}`}>
      <div className="loomwright-upkeep-copy">
        <span className="loomwright-upkeep-title">{set.title}</span>
        <span>{set.does}</span>
        <details className="loomwright-more">
          <summary>{set.rows.length === 1 ? "Which one" : "Which ones"}</summary>
          <ul className="loomwright-upkeep-detail">
            {set.rows.map((r) => (
              <li key={r.id} data-testid="loomwright-janitor-row" data-id={r.id} data-action={r.action}>
                {[r.what, r.evidence, r.reason].filter((t) => t !== "").join(" · ")}
              </li>
            ))}
          </ul>
          {acting.entry === undefined ? null : (
            <p className="loomwright-upkeep-detail" data-testid="loomwright-row-changes">
              {changeText(acting.entry, [])}
            </p>
          )}
        </details>
      </div>
      {acting.entry === undefined ? null : <RowRun acting={acting} entry={acting.entry} row={first} label={set.run} title={`${set.run}: ${set.title}`} />}
    </li>
  );
}

function VersionRow({ row, acting }: { readonly row: JanitorRow; readonly acting: Acting }) {
  const { title } = rowWords(row);
  return (
    <li className="loomwright-upkeep-row" data-testid="loomwright-janitor-row" data-id={row.id} data-action={row.action}>
      <div className="loomwright-upkeep-copy">
        <span>
          {title}
          {row.sizeMb === null ? null : <span className="loomwright-quiet"> {sizeWords(row.sizeMb)}</span>}
        </span>
        <Said row={row} entry={acting.entry} reason />
      </div>
      {acting.entry === undefined ? null : <RowRun acting={acting} entry={acting.entry} row={row} label="Clear" title={`Clear ${title}`} />}
    </li>
  );
}

/** When the list on show was made, and by which Loomwright: known only while the newest read is the one on show. */
function readLine(view: Extract<JanitorView, { readonly kind: "ok" }>, report: LoomwrightReportState): string | null {
  const at = view.generatedAt ?? (report.stale ? null : report.finished_at);
  const by = report.stale || report.plugin_version === null ? "" : `, by Loomwright ${safe(report.plugin_version)}`;
  return at === null ? null : `Read at ${timeText(at)}${by}.`;
}

const why = (report: LoomwrightReportState): string => (report.reason === null ? "" : ` (${safe(report.reason)})`);

export function CleanupTab({ api, workspace, data, pollMs, reload, query = "" }: TabProps) {
  const report = reportNamed(data.reports, "janitor");
  const body = data.bodies.janitor;
  const has = report?.has_result === true && body !== undefined && body !== null;
  const never = !has && report !== undefined && !reportFailed(report);
  const refresh = report?.declared === true ? <RefreshCleanup api={api} workspace={workspace} running={report.running} never={never} reload={reload} /> : null;
  const absent = (note: ReactNode) => (
    <div className="loomwright-area" data-testid="loomwright-cleanup">
      {note}
      {refresh}
    </div>
  );
  if (report === undefined || !report.declared) return absent(<Note testId="loomwright-cleanup-absent">{reportAbsence(report, body, "cleanup", uncheckedVersion(data)) ?? ""}</Note>);
  if (!has) {
    if (report.running)
      return absent(
        <Loading text="Looking for leftovers…" testId="loomwright-cleanup-absent">
          <SkeletonLines count={4} />
        </Loading>,
      );
    return absent(<Note testId="loomwright-cleanup-absent">{never ? "Not looked for yet, so what is left behind isn't known." : `Can't read the leftovers. There may be some.${why(report)}`}</Note>);
  }
  const view = readJanitor(body);
  if (view.kind !== "ok") return absent(<Note testId="loomwright-cleanup-absent">Can't read the leftovers. There may be some. (This Loomwright's list isn't in a shape Studio knows, so nothing is shown from it.)</Note>);

  const old = report.stale || reportFailed(report);
  const parts = cleanupParts(view);
  const acting: Acting = { api, workspace, entry: data.actions.find((a) => a.kind === "action" && a.report === "janitor"), pollMs, onEnded: reload };
  const listed = parts.single.length + parts.versions.length + parts.together.reduce((n, s) => n + s.rows.length, 0);
  const left = view.actionable ?? listed;
  // lc-8: a search keeps the rows that match it. A set stays whole: its button clears every row in it.
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const match = (r: JanitorRow, ...more: string[]): boolean => matchesSearch(terms, r.id, r.what, r.action, r.state, r.reason, ...more);
  const together = parts.together.filter((s) => s.rows.some((r) => match(r, s.title)));
  const single = parts.single.filter((r) => match(r, rowWords(r).title));
  const versions = parts.versions.filter((r) => match(r, rowWords(r).title));
  const kept = parts.kept.map((g) => ({ ...g, rows: g.rows.filter((r) => match(r, g.title)) })).filter((g) => g.rows.length > 0 || (!searching && g.notes.length > 0));
  const keptRows = kept.reduce((n, g) => n + g.rows.length, 0);
  const freed = versions.every((r) => r.sizeMb !== null) ? `${sizeWords(versions.reduce((n, r) => n + (r.sizeMb ?? 0), 0))}, ` : "";
  const read = readLine(view, report);
  return (
    <div className="loomwright-area" data-testid="loomwright-cleanup">
      <div className="loomwright-setup-head">
        <div>
          {left === 0 ? null : (
            <p className="loomwright-upkeep-line" data-testid="loomwright-cleanup-count">
              {`${left} can be cleared. ${left === 1 ? "It" : "Each"} is checked again before it goes.`}
            </p>
          )}
          {read === null ? null : (
            <p className="loomwright-upkeep-detail" data-testid="loomwright-cleanup-read">
              {report.running ? `${read} Reading it again…` : read}
            </p>
          )}
        </div>
        {refresh}
      </div>
      {old ? <Note testId="loomwright-cleanup-old">{`The last read failed. This list may be out of date.${why(report)}`}</Note> : null}
      {parts.unread === 0 ? null : (
        <Note testId="loomwright-cleanup-partial">
          {`Loomwright couldn't look at ${parts.unread} ${parts.unread === 1 ? "part" : "parts"}, so there may be more to clear than is listed. ${parts.unread === 1 ? "It is" : "They are"} under the rows only reported.`}
        </Note>
      )}
      {acting.entry === undefined ? <Note testId="loomwright-cleanup-no-action">This Loomwright declares no action that clears these, so nothing can be cleared from here.</Note> : null}
      {searching && together.length + single.length + versions.length + keptRows === 0 ? <NoMatch query={query} /> : null}
      {listed === 0 && left === 0 && !old && parts.unread === 0 ? (
        <div className="loomwright-upkeep loomwright-upkeep-empty" data-testid="loomwright-cleanup-empty">
          <h3 className="loomwright-upkeep-title">Nothing to clear</h3>
          <p>
            {"What happens to leftovers after a merge is set in "}
            <a className="loomwright-link" href={workspaceLink(workspace, "run-settings")}>
              Merging and lanes
            </a>
            .
          </p>
        </div>
      ) : null}
      {together.length + single.length + versions.length === 0 ? null : (
        <div className="loomwright-upkeep">
          <ul className="loomwright-upkeep-rows" aria-label="Can be cleared">
            {together.map((s) => (
              <ClearSet key={s.action} set={s} acting={acting} />
            ))}
            {single.map((r) => (
              <ClearRow key={r.id} row={r} acting={acting} />
            ))}
          </ul>
          {versions.length === 0 ? null : (
            <Fold title={`${versions.length} old Loomwright ${versions.length === 1 ? "version" : "versions"}`} note={`${freed}nothing uses ${versions.length === 1 ? "it" : "them"}`} side="One at a time" open={searching} testId="loomwright-cleanup-versions">
              <ul className="loomwright-upkeep-rows">
                {versions.map((r) => (
                  <VersionRow key={r.id} row={r} acting={acting} />
                ))}
              </ul>
            </Fold>
          )}
        </div>
      )}
      {kept.length === 0 ? null : (
        <div className="loomwright-upkeep">
          <Fold
            title={keptRows === 0 ? "Loomwright's notes on this list" : `${keptRows} ${keptRows === 1 ? "row" : "rows"} only reported`}
            side={keptRows === 0 ? undefined : "In use, or not Loomwright's"}
            open={searching}
            testId="loomwright-cleanup-kept"
          >
            {kept.map((g, gi) => (
              <section key={`${g.title}-${gi}`} data-testid="loomwright-cleanup-kept-group">
                <h4 className="loomwright-label">{g.title}</h4>
                {g.notes.map((n, ni) => (
                  <p key={ni} className="loomwright-upkeep-detail">
                    {n}
                  </p>
                ))}
                <ul className="loomwright-upkeep-rows">
                  {g.rows.map((row) => {
                    const run = janitorRowRun(row);
                    return (
                      <li key={row.id} className="loomwright-upkeep-row" data-testid="loomwright-janitor-row" data-id={row.id} data-action={row.action}>
                        <div className="loomwright-upkeep-copy">
                          <span>{[row.what === "" ? row.id : row.what, row.state].filter((t) => t !== "").join(" · ")}</span>
                          <span className="loomwright-quiet" data-testid="loomwright-row-reason">
                            {run.kind === "reason" ? run.text : row.reason}
                          </span>
                          {row.evidence === "" ? null : <span className="loomwright-upkeep-detail">{row.evidence}</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </Fold>
        </div>
      )}
    </div>
  );
}
