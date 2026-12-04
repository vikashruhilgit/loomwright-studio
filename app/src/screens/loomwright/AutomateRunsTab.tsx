// The Loomwright screen's Automate runs tab (lc-6): every `/automate` run in the workspace, live and finished,
// newest first, a page at a time (`GET /loomwright/workspaces/:id/automate-runs`). Each run opens to its Queue: each
// item's check-off or the owner's reason, the live item, its PRs and the job brief its done stamp records. Read only:
// nothing here resumes, archives or merges a run. Every value is untrusted text from a run file, shown as text; a PR
// opens only through the app's link allowlist (a plain GitHub pull URL).
//
// Words: a run is a run, an item is an item. "Job" means only the Launch Pad brief an item's stamp names.
import { useState } from "react";
import type { LoomwrightAutomateRun, LoomwrightRunItem } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { readAutomateRuns, replyProblem, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { Note } from "./parts";
import type { TabProps } from "./ProjectTabs";

/** Runs per page. */
export const AUTOMATE_RUNS_PAGE = 50;

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = { running: "accent", paused: "attention", done: "ok" };
const STATUS_WORDS: Readonly<Record<string, string>> = { running: "Running", paused: "Paused", done: "Done" };

const CHECK_WORDS: Readonly<Record<LoomwrightRunItem["check"], string>> = { open: "Not done", done: "Done", skipped: "Skipped", abandoned: "Abandoned" };

const SOURCE_WORDS: Readonly<Record<string, string>> = { backlog: "From backlog", folder: "From folder", prompt: "From prompt" };

type Run = Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;

/** The run's one-line facts: where its Queue came from, lanes, items done, and when it ran. */
function runFacts(run: Run): string {
  const parts: string[] = [];
  if (run.source !== null) parts.push(`${SOURCE_WORDS[run.source.kind] ?? "From"} ${safe(run.source.value)}`);
  if (run.parallel !== null) parts.push(`${run.parallel} lanes at once`);
  parts.push(`${run.checked} of ${run.items.length} ${run.items.length === 1 ? "item" : "items"} checked off`);
  if (run.first_at !== null) parts.push(run.last_at !== null && run.last_at !== run.first_at ? `${timeText(run.first_at)} to ${timeText(run.last_at)}` : timeText(run.first_at));
  return parts.join(" · ");
}

function ItemRow({ api, item }: { readonly api: TabProps["api"]; readonly item: LoomwrightRunItem }) {
  return (
    <li className="loomwright-item" data-testid="loomwright-automate-item" data-check={item.check} data-current={item.current ? "true" : undefined}>
      <span className="loomwright-quiet">{item.reason === null ? CHECK_WORDS[item.check] : `${CHECK_WORDS[item.check]}: ${safe(item.reason)}`}</span>
      <span className="loomwright-mono"> {safe(item.path)}</span>
      {item.current ? (
        <span className="loomwright-item-evidence" data-testid="loomwright-automate-current">
          {`Now: ${safe(item.current_status ?? "")}${item.branch === null ? "" : ` on ${safe(item.branch)}`}`}
        </span>
      ) : null}
      {item.prs.length === 0 ? null : (
        <span className="loomwright-item-evidence">
          {item.prs.map((pr) => (
            <button
              key={pr.url}
              type="button"
              className="loomwright-link"
              data-testid="loomwright-automate-pr"
              title={safe(pr.url)}
              onClick={() => void openExternalUrl(api, pr.url)}
            >
              {pr.kind === "wave" ? `Wave PR #${pr.number}` : `PR #${pr.number}`}
            </button>
          ))}
        </span>
      )}
      <span className="loomwright-quiet loomwright-item-evidence" data-testid="loomwright-automate-brief">
        {item.brief === null ? "No job recorded" : `Job: ${safe(item.brief)}`}
      </span>
    </li>
  );
}

function RunRow({ api, run, open, toggle }: { readonly api: TabProps["api"]; readonly run: LoomwrightAutomateRun; readonly open: boolean; readonly toggle: () => void }) {
  if (run.kind === "problem") {
    return (
      <li className="loomwright-item" data-testid="loomwright-automate-problem" data-run={run.run_id}>
        <span className="loomwright-mono">{safe(run.run_id)}</span>
        <span className="loomwright-problem loomwright-item-evidence">{`Can't be shown: ${safe(run.message)}`}</span>
      </li>
    );
  }
  const listId = `loomwright-automate-${run.run_id}`;
  return (
    <li className="loomwright-group loomwright-run" data-testid="loomwright-automate-run" data-run={run.run_id} data-status={run.status}>
      <button type="button" className="loomwright-group-toggle" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <Badge tone={STATUS_TONE[run.status] ?? "neutral"}>{STATUS_WORDS[run.status] ?? safe(run.status)}</Badge>
        <span className="loomwright-mono"> {safe(run.run_id)}</span>
        {run.title === "" ? null : <span>{` ${safe(run.title)}`}</span>}
      </button>
      <p className="loomwright-quiet" data-testid="loomwright-automate-facts">
        {runFacts(run)}
      </p>
      {run.status === "paused" && run.pause_reason !== null ? <p className="loomwright-problem">{`Paused: ${safe(run.pause_reason)}`}</p> : null}
      {open ? (
        run.items.length === 0 ? (
          <Note>This run's Queue holds no items.</Note>
        ) : (
          <ul className="loomwright-items" id={listId} aria-label={`Items of ${safe(run.run_id)}`}>
            {run.items.map((item, index) => (
              <ItemRow key={`${item.path}-${index}`} api={api} item={item} />
            ))}
          </ul>
        )
      ) : null}
    </li>
  );
}

export function AutomateRunsTab({ api, workspace, args, pollMs }: TabProps) {
  const [offset, setOffset] = useState(0);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(args.run === undefined ? [] : [args.run]));
  const { read } = usePolledRead(
    `${workspace}:${offset}`,
    () => readAutomateRuns(api, workspace, offset, AUTOMATE_RUNS_PAGE),
    (body) => body.runs.some((r) => r.kind === "run" && r.status === "running"),
    pollMs,
  );
  const page = read.lastOk;
  const latest = read.latest;
  if (page === undefined) {
    const words = latest === undefined ? "Reading this workspace's runs…" : latest.kind === "ok" ? "" : `The runs can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs", latest)}.`;
    return <Note testId="loomwright-automate-runs-state">{words}</Note>;
  }
  const toggle = (id: string): void => {
    const next = new Set(opened);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpened(next);
  };
  const last = Math.min(page.offset + page.runs.length, page.total);
  return (
    <div className="loomwright-area" data-testid="loomwright-automate-runs">
      <p className="loomwright-label" data-testid="loomwright-automate-runs-state">
        {page.total === 0 ? "No /automate run has run in this workspace yet." : `${page.total} ${page.total === 1 ? "run" : "runs"} · showing ${page.offset + 1} to ${last}, newest first`}
      </p>
      {latest !== undefined && latest.kind !== "ok" ? <Note testId="loomwright-automate-runs-stale">{`The last read failed (${replyProblem("GET /loomwright/workspaces/:id/automate-runs", latest)}); this is the earlier good one.`}</Note> : null}
      <ul className="loomwright-items" aria-label="Automate runs">
        {page.runs.map((run) => (
          <RunRow key={run.run_id} api={api} run={run} open={opened.has(run.run_id)} toggle={() => toggle(run.run_id)} />
        ))}
      </ul>
      {page.offset > 0 || last < page.total ? (
        <div className="loomwright-bar">
          {page.offset > 0 ? (
            <button type="button" className="loomwright-link" data-testid="loomwright-automate-newer" onClick={() => setOffset(Math.max(0, page.offset - AUTOMATE_RUNS_PAGE))}>
              Newer runs
            </button>
          ) : null}
          {last < page.total ? (
            <button type="button" className="loomwright-link" data-testid="loomwright-automate-older" onClick={() => setOffset(page.offset + AUTOMATE_RUNS_PAGE)}>
              Older runs
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
