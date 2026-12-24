// 2026-12-11 (owner): Automate runs is the list of runs (live, parked and finished) plus Start (picking a backlog file);
// the Queue tab is the live or parked run's own queue. A plan whose run isn't finished links to Queue in place of Start.
//
// The Loomwright screen's Automate runs tab (lc-6): every `/automate` run in the workspace, live and finished,
// newest first, a page at a time (`GET /loomwright/workspaces/:id/automate-runs`). Each run opens to its Queue: each
// item's check-off or the owner's reason, the live item, its PRs and the job brief its done stamp records. Read only:
// nothing here resumes, archives or merges a run. Every value is untrusted text from a run file, shown as text; a PR
// opens only through the app's link allowlist (a plain GitHub pull URL).
//
// lq5: every plan row has Start (`PageStart.tsx`; a folder backlog says why it can't; a meta-branch plan doc can), the badges are
// explained under the heading, and an opened run lists the project Manager's answers to its questions (lq3), read only.
//
// lc-7: a checkout in Loomwright's branch mode keeps its runs on its meta branch; the kernel reads them there too, and
// each such row says so (a `running` one is never live here). A Backlogs section comes first: every plan doc joined to
// the backlog report's item states (the board stays the authority), plan docs with work only until the owner shows
// all; folders (which Start can't take) and settled plans wait behind Show all, which says how many it hides.
//
// 28r: the meta branch is read from the kernel's own mirror once a Refresh has fetched it, else from the checkout's
// refs; the note says which, and when it was fetched, and the tab reads again after a Refresh.
//
// A parallel run that has not finished lists its lanes under its row (`GET …/lanes`, the Queue tab's read): each lane's
// state, item, Loomwright's reason and its pending questions, which are answered on the Queue tab. Read only here.
//
// 2026-12-11 (owner): the runs list is two sections, In progress (this checkout's runs not done) then Done, as the
// kernel orders the pages. A lane's own run file (`<run>-L<n>`) is never a row: the kernel nests it under its parent
// (`lane_runs`), and the parent's row sums them up ("L1–L3 done · L4, L5 waiting for merge") with the lanes behind a
// disclosure. A plan row carries only its own run (the kernel's `own`); a plan that only shares items with an unfinished
// run says so and links to it.
//
// Words: a run is a run, an item is an item. "Job" means only the Launch Pad brief an item's stamp names.
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/Button/Button";
import type { LoomwrightAutomateRun, LoomwrightBacklogPlan, LoomwrightLaneRunRow, LoomwrightMetaFreshness, LoomwrightMetaState, LoomwrightReportState, LoomwrightRunDetailResponse, LoomwrightRunItem, RunQueueResponse } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { EarlierTries, foldTries, putOffWords } from "./lane-tries";
import { readAutomateRuns, readLanes, readManagerAnswers, readRunDetail, readRunQueue, replyProblem, usePolledRead } from "./cockpit-api";
import { readPausedRuns } from "../tasks/ParkedRunCard";
import { RunMetrics } from "./RunMetrics";
import type { Reply } from "../schedules/model";
import { agoText, boardAgeWords, boardStates, matchesSearch, planCountWords, planView, reportNamed, searchTerms, stateWords, timeText } from "./model";
import type { PlanItemSettledBy, PlanView } from "./model";
import { About, Chevron, Note } from "./parts";
import { AnswerItem } from "./ProjectSettings";
import { answeredByWords } from "../approvals/QuestionCard";
import { StartButton, StartNote, useStartContext } from "./PageStart";
import { allInRunWords, itemPlaceWords, planRunState, unfinishedRun, sharedRunWords, sharedUnfinishedRuns, waveProgressText } from "./planRun";
import type { PlanRunReads, PlanRunState } from "./planRun";
import type { StartContext } from "./PageStart";
import type { TabProps } from "./ProjectTabs";
import { lanesLink, workspaceLink } from "./route";
import { ClippedValue, CopyButton } from "../../components/CopyValue/CopyValue";

/** Runs per page. */
export const AUTOMATE_RUNS_PAGE = 50;

/** lc-8: how long typing must pause before the kernel is asked to search again (ms). */
export const SEARCH_DEBOUNCE_MS = 250;

const STATUS_TONE: Readonly<Record<string, BadgeTone>> = { running: "accent", paused: "attention", done: "ok" };
const STATUS_WORDS: Readonly<Record<string, string>> = { running: "Running", paused: "Paused", done: "Done" };

const CHECK_WORDS: Readonly<Record<LoomwrightRunItem["check"], string>> = { open: "Not done", done: "Done", skipped: "Skipped", abandoned: "Abandoned" };

const SOURCE_WORDS: Readonly<Record<string, string>> = { backlog: "From backlog", folder: "From folder", prompt: "From prompt" };

type Run = Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;

/**
 * Whether a run can still change under the page: this checkout's run that is not done. A paused run counts (a
 * coordinator wake or a lane resumes it, a Manager answers its question); a meta copy never changes here.
 */
export function runUnfinished(run: Pick<Run, "status" | "origin">): boolean {
  return run.origin === "checkout" && run.status !== "done";
}

/**
 * The page's runs as the two sections the owner reads (2026-12-11): In progress (this checkout's runs not done), then
 * Done (finished runs, meta copies and rows that can't be read). The kernel already orders a page that way; an empty
 * section is left out.
 */
export function runSections(runs: readonly LoomwrightAutomateRun[]): readonly { readonly key: "in_progress" | "done"; readonly words: string; readonly runs: readonly LoomwrightAutomateRun[] }[] {
  // 2026-12-23 (owner): a running run first, then the paused ones, each in the kernel's order.
  const inProgress = runs
    .filter((r) => r.kind === "run" && runUnfinished(r))
    .map((r, i) => ({ r, i, live: r.kind === "run" && r.status === "running" ? 0 : 1 }))
    .sort((a, b) => a.live - b.live || a.i - b.i)
    .map((x) => x.r);
  const rest = runs.filter((r) => !inProgress.includes(r));
  return [
    { key: "in_progress" as const, words: "In progress", runs: inProgress },
    { key: "done" as const, words: "Done", runs: rest },
  ].filter((s) => s.runs.length > 0);
}

/** The run's one-line facts: where it was read, where its Queue came from, lanes, items done, and when it ran. */
function runFacts(run: Run, meta: LoomwrightMetaState): string {
  const parts: string[] = [];
  if (run.origin === "meta") parts.push(`Read from ${meta === null ? "the meta branch" : safe(meta.branch)}`);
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
            <span key={pr.url} className="loomwright-copyable">
              <button type="button" className="loomwright-link" data-testid="loomwright-automate-pr" title={safe(pr.url)} onClick={() => void openExternalUrl(api, pr.url)}>
                {pr.kind === "wave" ? `Wave PR #${pr.number}` : `PR #${pr.number}`}
              </button>
              <CopyButton value={pr.url} what="PR link" quiet />
            </span>
          ))}
        </span>
      )}
      <span className="loomwright-quiet loomwright-item-evidence" data-testid="loomwright-automate-brief">
        {item.brief === null ? "No job recorded" : `Job: ${safe(item.brief)}`}
      </span>
    </li>
  );
}

/** A run's badge: its status; a meta copy reading `running` says it is not live here (only this checkout's lock is). */
function statusBadge(run: Run): { readonly tone: BadgeTone; readonly words: string } {
  if (run.status === "running" && run.origin === "meta") return { tone: "neutral", words: "Running (not live here)" };
  return { tone: STATUS_TONE[run.status] ?? "neutral", words: STATUS_WORDS[run.status] ?? safe(run.status) };
}

/**
 * A parallel run's lanes as the kernel reads them (`GET …/lanes`, a kernel-started run only): one line per lane with its
 * state, item, Loomwright's reason and pending questions. Nothing when the kernel links no lanes to this run.
 */
export function RunLanes({ api, workspace, runId, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly pollMs: number }) {
  const { read } = usePolledRead(`run-lanes:${workspace}:${runId}`, () => readLanes(api, workspace), (body) => body.runs.some((r) => r.parent_run_id === runId && !r.settled), pollMs);
  const lanes = read.lastOk?.runs.find((r) => r.parent_run_id === runId)?.lanes ?? [];
  if (lanes.length === 0) return null;
  return (
    <>
    <p className="loomwright-item">
      <a className="loomwright-link" href={lanesLink(workspace, runId)} data-testid="loomwright-automate-lanes-open">
        Open the Lanes page
      </a>
      <span className="loomwright-quiet"> for each lane's steps, progress, tokens, PR, CI and who acts next.</span>
    </p>
    <ul className="loomwright-items" aria-label={`Lanes of ${safe(runId)}`} data-testid="loomwright-automate-lanes">
      {foldTries(lanes).map(({ lane: l, tries }) => (
        <li key={l.lane} className="loomwright-item" data-testid="loomwright-automate-lane" data-lane={l.lane} data-state={l.state}>
          <span className="loomwright-mono">{safe(l.lane)}</span>
          {` ${l.put_off === undefined ? safe(l.state.replace(/_/g, " ")) : putOffWords(l.put_off)}`}
          {l.item === null ? null : <span className="loomwright-quiet loomwright-mono">{` ${safe(l.item)}`}</span>}
          {l.put_off !== undefined ? <span className="loomwright-quiet">{` ${safe(l.put_off.reason)}`}</span> : l.reason === null ? null : <span className="loomwright-quiet">{` (${safe(l.reason)})`}</span>}
          <EarlierTries tries={tries} />
          {l.questions === 0 ? null : (
            <span className="loomwright-problem loomwright-item-evidence" data-testid="loomwright-automate-lane-question">
              {`${l.questions === 1 ? "A question waits" : `${l.questions} questions wait`} for your answer on the Queue tab.`}
            </span>
          )}
        </li>
      ))}
    </ul>
    </>
  );
}

/** lq5: the project Manager's answers to this run's questions (lq3), newest first; nothing when it gave none. */
function RunAnswers({ api, workspace, runId, live, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly live: boolean; readonly pollMs: number }) {
  // New answers (and waivers) land while the run is unfinished; read often then, slowly after.
  const { read } = usePolledRead(`answers:${workspace}:${runId}`, () => readManagerAnswers(api, workspace), () => live, pollMs);
  const answers = (read.lastOk?.answers ?? []).filter((a) => a.run_id === runId);
  if (answers.length === 0) return null;
  return (
    <>
      <h4 className="loomwright-label">{`The Manager's answers (${answers.length})`}</h4>
      <ul className="loomwright-items" aria-label={`The Manager's answers in ${safe(runId)}`} data-testid="loomwright-run-answers">
        {answers.map((a) => (
          <AnswerItem key={a.id} answer={a} showRun={false} />
        ))}
      </ul>
    </>
  );
}

/**
 * lc-9: everything a run's file says, read when the owner opens the run: its config, its `## Current` block and its
 * whole Progress timeline (the items are the row's own, above). Read often while this checkout's run is unfinished.
 */
function RunDetails({ api, workspace, run, pollMs }: { readonly api: TabProps["api"]; readonly workspace: number; readonly run: Run; readonly pollMs: number }) {
  const { read } = usePolledRead(
    `${workspace}:${run.origin}:${run.run_id}`,
    () => readRunDetail(api, workspace, run.run_id),
    (body) => runUnfinished(body.run),
    pollMs,
  );
  const detail = read.lastOk;
  if (detail === undefined) {
    const latest = read.latest;
    return (
      <Note testId="loomwright-run-details-state">
        {latest === undefined ? "Reading this run's details…" : latest.kind === "ok" ? "" : `This run's details can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs/:run_id", latest)}.`}
      </Note>
    );
  }
  return (
    <div className="loomwright-run-details" data-testid="loomwright-run-details">
      <dl className="loomwright-facts">
        <div>
          <dt className="loomwright-label">Read from</dt>
          <dd>
            {detail.meta === null ? (
              "This checkout"
            ) : (
              <span className="loomwright-copyable">
                {`${safe(detail.meta.branch)} at `}
                <ClippedValue value={safe(detail.meta.commit)} display={safe(detail.meta.commit.slice(0, 8))} what="commit" mono />
              </span>
            )}
          </dd>
        </div>
        {detail.config.length === 0 ? null : (
          <div>
            <dt className="loomwright-label">Run config</dt>
            <dd className="loomwright-mono" data-testid="loomwright-run-config">
              {detail.config.map((line) => safe(line)).join(" · ")}
            </dd>
          </div>
        )}
        {detail.current.length === 0 ? null : (
          <div>
            <dt className="loomwright-label">Current</dt>
            <dd className="loomwright-mono" data-testid="loomwright-run-current">
              {detail.current.map((line) => safe(line)).join(" · ")}
            </dd>
          </div>
        )}
      </dl>
      <RunMetrics api={api} workspace={workspace} runId={run.run_id} />
      <RunAnswers api={api} workspace={workspace} runId={run.run_id} live={runUnfinished(detail.run)} pollMs={pollMs} />
      <h4 className="loomwright-label">{`Timeline (${detail.progress.length + detail.progress_cut} ${detail.progress.length + detail.progress_cut === 1 ? "step" : "steps"})`}</h4>
      {detail.progress_cut === 0 ? null : <Note testId="loomwright-run-progress-cut">{`The ${detail.progress_cut} oldest steps are not shown; the newest ${detail.progress.length} are.`}</Note>}
      {detail.progress.length === 0 ? (
        <Note>This run's file records no progress yet.</Note>
      ) : (
        <ol className="loomwright-items loomwright-timeline" aria-label={`Timeline of ${safe(run.run_id)}`}>
          {detail.progress.map((step, index) => (
            <li key={index} className="loomwright-item" data-testid="loomwright-run-step">
              {step.at === null ? null : <span className="loomwright-quiet loomwright-mono">{timeText(step.at)}</span>}
              <span>{` ${safe(step.text)}`}</span>
              {stepAnswerer(step) === null ? null : (
                <span className="loomwright-quiet" data-testid="loomwright-run-step-answerer">{` ${stepAnswerer(step)}`}</span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * D117: who chose a Timeline step's answer, when it is one: "Answered by you." or "Answered by Manager (auto mode)…",
 * naming a step whose own text says "owner answered" for an answer the owner did not choose. `null` otherwise.
 */
export function stepAnswerer(step: LoomwrightRunDetailResponse["progress"][number]): string | null {
  const by = step.answered_by;
  if (by === undefined) return null;
  const seen = step.answered_by_source === "studio" ? "" : " (as the run file records it)";
  const misread = by.role !== "owner" && /\bowner answered\b/.test(step.text) ? ` Not you: the run file says "owner answered" for every answer.` : "";
  return `Answered by ${answeredByWords(by)}${seen}.${misread}`;
}

/** A lane run file's state in words: `done`, `waiting for merge`, `paused (<reason>)`, `running`. */
export function laneStateWords(l: Pick<LoomwrightLaneRunRow, "status" | "pause_reason">): string {
  if (l.status === "done") return "done";
  if (l.status === "running") return "running";
  if (l.status === "paused") return l.pause_reason === "awaiting_merge" ? "waiting for merge" : l.pause_reason === null ? "paused" : `paused (${safe(l.pause_reason.replace(/_/g, " "))})`;
  return safe(l.status);
}

/** Lane names with runs of three or more in a row joined: `L1–L3`, `L4, L5`, `L1, L3`. */
export function laneNames(lanes: readonly string[]): string {
  const nums = lanes.map((l) => Number(l.slice(1)));
  if (nums.some((n) => !Number.isInteger(n))) return lanes.map((l) => safe(l)).join(", ");
  const parts: string[] = [];
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && (nums[j + 1] as number) === (nums[j] as number) + 1) j += 1;
    if (j - i >= 2) parts.push(`L${nums[i] as number}–L${nums[j] as number}`);
    else for (let k = i; k <= j; k += 1) parts.push(`L${nums[k] as number}`);
    i = j + 1;
  }
  return parts.join(", ");
}

/** A parent run's lanes in one line, by state in lane order: `L1–L3 done · L4, L5 waiting for merge`. */
export function laneSummaryText(lanes: readonly Pick<LoomwrightLaneRunRow, "lane" | "status" | "pause_reason">[]): string {
  const byWords = new Map<string, string[]>();
  for (const l of lanes) {
    const words = laneStateWords(l);
    byWords.set(words, [...(byWords.get(words) ?? []), l.lane]);
  }
  return [...byWords.entries()].map(([words, names]) => `${laneNames(names)} ${words}`).join(" · ");
}

/** A parent run's lane run files: a summary line, and each lane behind a disclosure (2026-12-11). */
function NestedLanes({ api, workspace, run }: { readonly api: TabProps["api"]; readonly workspace: number; readonly run: Run }) {
  const [open, setOpen] = useState(false);
  const lanes = run.lane_runs ?? [];
  if (lanes.length === 0) return null;
  const listId = `loomwright-automate-${run.run_id}-lane-runs`;
  return (
    <div className="loomwright-run-lanes" data-testid="loomwright-automate-lane-runs">
      <button type="button" className="loomwright-disclose" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)} data-testid="loomwright-automate-lane-summary">
        <Chevron />
        {`Lanes: ${laneSummaryText(lanes)}`}
      </button>
      {open ? (
        <ul className="loomwright-items" id={listId} aria-label={`Lane runs of ${safe(run.run_id)}`}>
          {lanes.map((l) => (
            <li key={l.run_id} className="loomwright-item" data-testid="loomwright-automate-lane-run" data-lane={l.lane} data-status={l.status}>
              <span className="loomwright-mono">{safe(l.lane)}</span>
              {` ${laneStateWords(l)}`}
              {l.item === null ? null : <span className="loomwright-quiet loomwright-mono">{` ${safe(l.item)}`}</span>}
              {l.prs.length === 0 ? null : (
                <span className="loomwright-item-evidence">
                  {l.prs.map((pr) => (
                    <button key={pr.url} type="button" className="loomwright-link" title={safe(pr.url)} onClick={() => void openExternalUrl(api, pr.url)}>
                      {`PR #${pr.number}`}
                    </button>
                  ))}
                </span>
              )}
            </li>
          ))}
          <li className="loomwright-item">
            <a className="loomwright-link" href={lanesLink(workspace, run.run_id)}>
              Open the Lanes page
            </a>
            <span className="loomwright-quiet"> for each lane's steps, tokens, CI and who acts next.</span>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

function RunRow({ api, workspace, pollMs, run, meta, open, toggle }: { readonly api: TabProps["api"]; readonly workspace: number; readonly pollMs: number; readonly run: LoomwrightAutomateRun; readonly meta: LoomwrightMetaState; readonly open: boolean; readonly toggle: () => void }) {
  if (run.kind === "problem") {
    return (
      <li className="loomwright-item" data-testid="loomwright-automate-problem" data-run={run.run_id}>
        <ClippedValue value={safe(run.run_id)} what="run id" mono />
        <span className="loomwright-problem loomwright-item-evidence">{`Can't be shown: ${safe(run.message)}`}</span>
        <CopyButton value={safe(run.message)} what="error" quiet />
      </li>
    );
  }
  const listId = `loomwright-automate-${run.run_id}`;
  return (
    <li className="loomwright-group loomwright-run" data-testid="loomwright-automate-run" data-run={run.run_id} data-status={run.status}>
      <div className="loomwright-item-main">
        <Badge tone={statusBadge(run).tone}>{statusBadge(run).words}</Badge>
        <ClippedValue value={safe(run.run_id)} what="run id" mono />
        {run.title === "" ? null : <span>{safe(run.title)}</span>}
      </div>
      <p className="loomwright-quiet" data-testid="loomwright-automate-facts">
        {runFacts(run, meta)}
      </p>
      {run.status === "paused" && run.pause_reason !== null ? <p className="loomwright-problem">{`Paused: ${safe(run.pause_reason)}`}</p> : null}
      {runUnfinished(run) ? (
        <p className="loomwright-quiet">
          <a className="loomwright-link" href={workspaceLink(workspace, "queue")} data-testid="loomwright-automate-queue">
            Open in Queue
          </a>
          {" for its items, lanes and Resume."}
        </p>
      ) : null}
      <NestedLanes api={api} workspace={workspace} run={run} />
      {run.parallel !== null && run.origin === "checkout" && run.status !== "done" ? <RunLanes api={api} workspace={workspace} runId={run.run_id} pollMs={pollMs} /> : null}
      <button type="button" className="loomwright-disclose" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <Chevron />
        Items and timeline
      </button>
      {open ? (
        <div id={listId}>
          {run.items.length === 0 ? (
            <Note>This run's Queue holds no items.</Note>
          ) : (
            <ul className="loomwright-items" aria-label={`Items of ${safe(run.run_id)}`}>
              {run.items.map((item, index) => (
                <ItemRow key={`${item.path}-${index}`} api={api} item={item} />
              ))}
            </ul>
          )}
          <RunDetails api={api} workspace={workspace} run={run} pollMs={pollMs} />
        </div>
      ) : null}
    </li>
  );
}

const PLAN_SUMMARY_SEP = " · ";

/** A plan's one-line summary: "Never run · 2 open" or its state counts and run count. */
function planSummary(plan: LoomwrightBacklogPlan, view: PlanView): string {
  const counts = view.counts.map(([state, n]) => `${n} ${planCountWords(state)}`).join(PLAN_SUMMARY_SEP);
  if (view.neverRun) return `Never run${PLAN_SUMMARY_SEP}${view.pending} still to do${PLAN_SUMMARY_SEP}${counts}`;
  const runs = plan.runs.length === 0 ? "no run" : `${plan.runs.length} ${plan.runs.length === 1 ? "run" : "runs"}`;
  // D170: items a running run holds are that run's work: no "Nothing left to do" while they are, and never "still to do".
  const todo = view.pending > 0 ? `${view.pending} still to do` : view.inRun > 0 ? null : "Nothing left to do";
  return [todo, counts, runs].filter((p): p is string => p !== null).join(PLAN_SUMMARY_SEP);
}

/** A plan's badge: never run, open, waiting (nothing to run, but parked, proposed or follow-up items remain), or settled. */
function planBadge(view: PlanView): { readonly tone: "attention" | "accent" | "neutral" | "ok"; readonly words: string } {
  if (view.neverRun) return { tone: "attention", words: "Never run" };
  if (view.pending > 0) return { tone: "accent", words: "Open" };
  // D170: nothing left to start, and a running run works on its items.
  if (view.inRun > 0) return { tone: "accent", words: "In a running run" };
  if (view.waiting > 0) return { tone: "neutral", words: "Waiting" };
  return { tone: "ok", words: "Settled" };
}

/** What each plan badge means, said once under the Backlogs heading. */
export const PLAN_BADGE_LEGEND =
  "Never run: it has items to do and no /automate run has worked on it yet. Open: a run has worked on it and items are still to do. In a running run: every item left is in a run that is working on it. Waiting: nothing left to start, but items are parked, proposed or follow-ups. Settled: every item is done or closed.";

/**
 * 2026-12-11 (owner): on the Automate runs tab a plan whose run isn't finished shows that run's state and a link to the
 * Queue tab, where its Resume and items are, in place of Start (a second run would only wait behind it).
 */
function QueueLink({ workspace, state }: { readonly workspace: number; readonly state: Exclude<PlanRunState, { kind: "start" }> }) {
  const words = state.kind === "running" ? "Running" : state.kind === "parked" ? (state.run.stranded ? "Stranded" : "Parked") : "Reading its run";
  return (
    <span className="loomwright-plan-run-head" data-testid="loomwright-plan-run" data-state={state.kind === "parked" ? (state.run.stranded ? "stranded" : "parked") : state.kind} data-run={state.runId}>
      <Badge tone={state.kind === "running" ? "accent" : state.kind === "parked" ? "attention" : "neutral"}>{words}</Badge>
      <span className="loomwright-mono loomwright-quiet">{safe(state.runId)}</span>
      <a className="loomwright-link" href={workspaceLink(workspace, "queue")} data-testid="loomwright-plan-run-queue">
        Open in Queue
      </a>
    </span>
  );
}

/**
 * D170: a plan item ticked done in the plan doc while nothing on the board says more than open. Seen live 2026-12-22:
 * such a file can carry a `## Status: done` stamp below an older `## Status: pending` line, and the board reads the first.
 */
export function tickedWords(state: string | null): string {
  if (state === "unknown") return "Done in this plan (ticked), but the board can't read its file's status line";
  if (state === null) return "Done in this plan (ticked); the board has no row for it";
  return `Done in this plan (ticked), but the board still reads it ${stateWords(state)}`;
}

/** D186: an item a run or its own file finished while the saved board still reads it open: what it is now, and that. */
export function settledWords(state: string, by: PlanItemSettledBy, board: string): string {
  const words = stateWords(state);
  const now = `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
  return `${now}${by === "run" ? " in a run" : ", its own file says"} (the saved board still says ${stateWords(board)})`;
}

/** D170: in place of Start when every item left is already in a running run: says so, links to it, starts nothing. */
function AllInRun({ workspace, runIds, words }: { readonly workspace: number; readonly runIds: readonly string[]; readonly words: string }) {
  const id = useId();
  return (
    <span className="loomwright-plan-run-head" data-testid="loomwright-plan-all-in-run">
      <Button size="row" variant="secondary" disabled title={safe(words)} aria-describedby={`${id}-why`} data-testid="loomwright-plan-start-button">
        Start
      </Button>
      <span className="loomwright-quiet" id={`${id}-why`}>{safe(words)}</span>
      {runIds.map((r) => (
        <a key={r} className="loomwright-link" href={`#/loomwright/${workspace}/automate-runs?run=${encodeURIComponent(r)}`} data-testid="loomwright-plan-all-in-run-link">
          {runIds.length === 1 ? "See that run" : `See ${safe(r)}`}
        </a>
      ))}
    </span>
  );
}

function PlanRow({ workspace, plan, view, open, toggle, start, reads }: { readonly workspace: number; readonly plan: LoomwrightBacklogPlan; readonly view: PlanView; readonly open: boolean; readonly toggle: () => void; readonly start: StartContext | undefined; readonly reads?: PlanRunReads }) {
  const listId = `loomwright-plan-${plan.path}`;
  const name = plan.path.slice(plan.path.lastIndexOf("/") + 1);
  // A plan doc's folder is the one it sits in; a folder backlog (lc-9) is its own.
  const folder = plan.kind === "folder" ? "" : plan.path.replace(/^\.supervisor\/requirements\//, "").replace(/\/?[^/]*$/, "");
  const linked = reads === undefined ? undefined : planRunState(plan, reads);
  const progress = linked !== undefined && (linked.kind === "running" || linked.kind === "parked") ? waveProgressText(linked.waves) : null;
  const shared = sharedUnfinishedRuns(plan);
  const allIn = allInRunWords(view);
  return (
    <li className="loomwright-group loomwright-run" data-testid="loomwright-plan" data-plan={plan.path} data-pending={view.pending} data-never-run={view.neverRun ? "true" : undefined}>
      <div className="loomwright-plan-head">
        <span className="loomwright-item-main">
          <Badge tone={planBadge(view).tone}>{planBadge(view).words}</Badge>
          <span>{plan.kind === "folder" ? `Folder: ${safe(plan.title)}` : plan.title === "" ? safe(name) : safe(plan.title)}</span>
        </span>
        {linked !== undefined && linked.kind !== "start" ? (
          <QueueLink workspace={workspace} state={linked} />
        ) : start === undefined ? null : allIn !== null ? (
          <AllInRun workspace={workspace} runIds={view.inRunIds} words={allIn} />
        ) : (
          <StartButton ctx={start} plan={plan} />
        )}
      </div>
      <p className="loomwright-quiet" data-testid="loomwright-plan-facts">
        {`${folder === "" ? "" : `${safe(folder)}${PLAN_SUMMARY_SEP}`}${planSummary(plan, view)}${plan.origin === "meta" ? `${PLAN_SUMMARY_SEP}read from the meta branch` : ""}`}
      </p>
      {progress === null ? null : (
        <p data-testid="loomwright-plan-run-progress">
          {progress}
        </p>
      )}
      {shared.map((r) => (
        <p key={r.runId} className="loomwright-quiet" data-testid="loomwright-plan-shared-run" data-run={r.runId}>
          {`${sharedRunWords(r.items, safe(r.runId))}, which another plan started. `}
          <a className="loomwright-link" href={`#/loomwright/${workspace}/automate-runs?run=${encodeURIComponent(r.runId)}`}>
            See that run
          </a>
        </p>
      ))}
      <button type="button" className="loomwright-disclose" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <Chevron />
        Items
      </button>
      {open ? (
        <ul className="loomwright-items" id={listId} aria-label={`Items of ${safe(name)}`}>
          {view.items.map((item, index) => (
            <li key={`${item.path}-${index}`} className="loomwright-item" data-testid="loomwright-plan-item" data-state={item.state ?? "none"} data-place={item.place ?? undefined}>
              <span className="loomwright-quiet" data-testid="loomwright-plan-item-place">
                {item.place === "in_run" && item.queued_in !== null
                  ? safe(itemPlaceWords(item.path, item.queued_in, reads?.lanes ?? []))
                  : item.place === "ticked"
                    ? tickedWords(item.state)
                    : item.settled_by !== null && item.state !== null && item.board !== null
                      ? settledWords(item.state, item.settled_by, item.board)
                    : item.state === null
                      ? "Not on the board"
                      : stateWords(item.state)}
              </span>
              <span className="loomwright-mono"> {safe(item.path)}</span>
            </li>
          ))}
          {plan.runs.length === 0 ? null : (
            <li className="loomwright-item" data-testid="loomwright-plan-runs">
              <span className="loomwright-quiet">Runs:</span>
              {plan.runs.map((r) => (
                <a key={r.run_id} className="loomwright-link loomwright-mono" href={`#/loomwright/${workspace}/automate-runs?run=${encodeURIComponent(r.run_id)}`}>
                  {` ${safe(r.run_id)}`}
                </a>
              ))}
            </li>
          )}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * Which backlogs the list shows before the owner asks for all of them: plan docs with work still to do. A folder backlog
 * (lc-9) can't be started from the page (`planStartBlock`), and a settled plan has nothing to start, so both wait behind
 * Show all, which names how many of each it hides. "Work still to do" is `planView`'s `pending`, read from the backlog
 * report's item states (the board is the authority); this only chooses rows, it never counts items itself.
 */
export function splitBacklogs<T extends { readonly plan: LoomwrightBacklogPlan; readonly view: PlanView }>(views: readonly T[]): { readonly open: readonly T[]; readonly folders: number; readonly settled: number } {
  // D170: a plan whose items a running run holds stays listed (its row says where they are), as one with work to do.
  const live = (v: T): boolean => v.view.pending > 0 || v.view.inRun > 0;
  const open = views.filter((v) => v.plan.kind === "plan" && live(v));
  return { open, folders: views.filter((v) => v.plan.kind === "folder").length, settled: views.filter((v) => v.plan.kind === "plan" && !live(v)).length };
}

/** 2026-12-23 (owner): plans whose run is running now first, the rest in their order. Pure. */
export function runningPlansFirst<T extends { readonly plan: LoomwrightBacklogPlan }>(views: readonly T[], reads: PlanRunReads): T[] {
  // The plan's own run says "running" before the paused-runs read lands ("Reading its run"), so it ranks at once.
  const rank = (v: T): number => (unfinishedRun(v.plan)?.status === "running" || planRunState(v.plan, reads).kind === "running" ? 0 : 1);
  return views
    .map((v, i) => ({ v, i, r: rank(v) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.v);
}

/** "38 folders and 23 settled plan docs": what Show all would add, or "" when it adds nothing. */
export function hiddenWords(folders: number, settled: number): string {
  const parts = [folders === 0 ? "" : `${folders} ${folders === 1 ? "folder" : "folders"}`, settled === 0 ? "" : `${settled} settled plan ${settled === 1 ? "doc" : "docs"}`].filter((w) => w !== "");
  return parts.join(" and ");
}

/**
 * The workspace's plans joined to the board. lq5: the same list on the Automate runs tab and the Queue tab (same
 * filter, same counts), each row with Start when `start` is given.
 */
export function BacklogsSection({ workspace, plans: allPlans, board, boardReport, query, start, reads }: { readonly workspace: number; readonly plans: readonly LoomwrightBacklogPlan[]; readonly board: unknown; readonly boardReport?: LoomwrightReportState | undefined; readonly query: string; readonly start?: StartContext; readonly reads?: PlanRunReads }) {
  const [all, setAll] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const states = boardStates(board);
  const boardAge = states === null ? null : boardAgeWords(boardReport);
  // lc-8: a search keeps the plans whose path, title or item paths match it.
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const plans = allPlans.filter((p) => matchesSearch(terms, p.path, p.title, ...p.items.map((i) => i.path)));
  const views = plans.map((plan) => ({ plan, view: planView(plan, states) }));
  const split = splitBacklogs(views);
  const { folders, settled } = split;
  // 2026-12-23 (owner): a plan whose run is running now leads the list, ahead of Never run and Open.
  const open = runningPlansFirst(split.open, reads ?? { paused: [], lanes: [], running: null, known: false });
  const hidden = views.length - open.length;
  // Open plan docs first, then the rest in the kernel's order. While searching, every matching backlog shows, folders
  // and settled ones too: a search must never hide its own match.
  const shown = all || searching ? [...open, ...views.filter((v) => !open.includes(v))] : open;
  const neverRun = open.filter((v) => v.view.neverRun).length;
  const withWork = views.filter((v) => v.view.pending > 0).length;
  const toggle = (path: string): void => {
    const next = new Set(opened);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setOpened(next);
  };
  const heading =
    plans.length === 0
      ? searching
        ? "Backlogs: none match."
        : "Backlogs: no plan doc in this workspace."
      : searching
        ? `Backlogs: ${withWork} of ${plans.length} matching with work still to do`
        : `Backlogs: ${open.length} plan ${open.length === 1 ? "doc" : "docs"} with work still to do${neverRun > 0 ? `${PLAN_SUMMARY_SEP}${neverRun} never run` : ""}`;
  return (
    <section className="loomwright-group" aria-label="Backlogs" data-testid="loomwright-backlogs">
      <h3 className="loomwright-label" data-testid="loomwright-backlogs-state">
        {heading}
      </h3>
      {plans.length === 0 ? null : (
        <About label="What the badges mean">
          <p data-testid="loomwright-backlogs-legend">{PLAN_BADGE_LEGEND}</p>
        </About>
      )}
      {start === undefined ? null : <StartNote ctx={start} />}
      {states === null && plans.length > 0 ? <Note testId="loomwright-backlogs-no-board">{"The backlog report hasn't been read, so items show each plan's own check marks."}</Note> : null}
      {boardAge === null || plans.length === 0 ? null : (
        <p className="loomwright-quiet" data-testid="loomwright-backlogs-board-age">
          {boardAge}
        </p>
      )}
      {!searching && !all && plans.length > 0 && open.length === 0 ? <Note testId="loomwright-backlogs-none">No plan doc has work still to do.</Note> : null}
      {shown.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Backlog plans">
          {shown.map(({ plan, view }) => (
            <PlanRow key={plan.path} workspace={workspace} plan={plan} view={view} open={opened.has(plan.path)} toggle={() => toggle(plan.path)} start={start} {...(reads === undefined ? {} : { reads })} />
          ))}
        </ul>
      )}
      {hidden > 0 && !searching ? (
        <button type="button" className="loomwright-link" aria-expanded={all} data-testid="loomwright-backlogs-all" onClick={() => setAll(!all)}>
          {all ? "Show only plan docs with work to do" : `Show all ${plans.length} backlogs (${hidden} hidden: ${hiddenWords(folders, settled)})`}
        </button>
      ) : null}
    </section>
  );
}

/** "18:04, 6 Dec (12 min ago)": an ISO time and how long ago it was, from `nowMs`. */
function whenWords(iso: string, nowMs: number): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? timeText(iso) : `${timeText(iso)} (${agoText(Math.max(0, Math.round((nowMs - at) / 1000)))})`;
}

/**
 * The page's note on the meta branch: which commit it was read at and (28r) where from and how fresh, or why it can't
 * be read. With no `freshness` (an older kernel) it reads as before.
 */
export function metaWords(meta: LoomwrightMetaState, freshness: LoomwrightMetaFreshness | null | undefined, nowMs: number = Date.now()): string | null {
  if (meta === null) return null;
  const failure = freshness?.last_failure == null ? "" : ` The last fetch failed at ${whenWords(freshness.last_failure.at, nowMs)}: ${safe(freshness.last_failure.reason)}.`;
  if ("error" in meta) return `Run history on ${safe(meta.branch)} can't be read (${safe(meta.error)}); only this checkout's own runs show.${failure}`;
  const read = `Includes runs read from ${safe(meta.branch)} at ${safe(meta.commit.slice(0, 8))}`;
  if (freshness == null) return `${read} (as last fetched).`;
  if (freshness.source === "mirror") {
    return `${read}, fetched ${freshness.fetched_at === null ? "at an unknown time" : whenWords(freshness.fetched_at, nowMs)}. Refresh fetches it again.${failure}`;
  }
  return `${read}, as this checkout last fetched it. Refresh to fetch the latest.${failure}`;
}

/**
 * 2026-12-11: what this checkout's runs are doing now (paused-runs, lanes and the running session), so a plan row whose
 * run isn't finished links to the Queue tab in place of Start (`planRunState`). Read again while any run is unfinished.
 */
function usePlanRunReads(api: TabProps["api"], workspace: number, checkout: string, pollMs: number): { readonly reads: PlanRunReads; readonly queue: RunQueueResponse | undefined; readonly reload: () => void } {
  const { read, reload } = usePolledRead(
    `plan-run-reads:${workspace}`,
    async (): Promise<Reply<{ readonly reads: PlanRunReads; readonly queue: RunQueueResponse | undefined }>> => {
      const [paused, lanes, queue] = await Promise.all([readPausedRuns(api), readLanes(api, workspace), readRunQueue(api)]);
      return {
        kind: "ok",
        status: 200,
        body: {
          reads: {
            paused: paused.ok ? paused.body.runs.filter((r) => r.checkout === checkout) : [],
            lanes: lanes.kind === "ok" ? lanes.body.runs : [],
            running: queue.kind === "ok" ? (queue.body.checkouts.find((c) => c.checkout === checkout)?.running ?? null) : null,
            known: paused.ok,
          },
          queue: queue.kind === "ok" ? queue.body : undefined,
        },
      };
    },
    (body) => body.reads.paused.length > 0 || body.reads.running !== null || body.reads.lanes.some((l) => !l.settled) || (body.queue?.queued.length ?? 0) > 0,
    pollMs,
  );
  return { reads: read.lastOk?.reads ?? { paused: [], lanes: [], running: null, known: false }, queue: read.lastOk?.queue, reload };
}

export function AutomateRunsTab({ api, workspace, data, args, pollMs, query = "" }: TabProps) {
  const [offset, setOffset] = useState(0);
  const runReads = usePlanRunReads(api, workspace, data.path, pollMs);
  // lq5: every plan row offers Start; a start's answer says its queue position.
  const startBase = useStartContext(api, workspace, data, pollMs);
  const start: StartContext = { ...startBase, ...(runReads.queue === undefined ? {} : { queue: runReads.queue }), onStarted: runReads.reload };
  // lc-8: the kernel searches every run, so the query goes to it, after typing pauses; a new search starts at page one.
  const [searched, setSearched] = useState(query.trim());
  useEffect(() => {
    const next = query.trim();
    if (next === searched) return undefined;
    const timer = setTimeout(() => {
      setSearched(next);
      setOffset(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, searched]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(args.run === undefined ? [] : [args.run]));
  // A plan's run link changes `?run=` while the tab stays mounted: open that run too.
  useEffect(() => {
    if (args.run !== undefined) setOpened((prev) => (prev.has(args.run as string) ? prev : new Set([...prev, args.run as string])));
  }, [args.run]);
  const { read, reload } = usePolledRead(
    `${workspace}:${offset}:${searched}`,
    () => readAutomateRuns(api, workspace, offset, AUTOMATE_RUNS_PAGE, searched),
    // Only this checkout's own unfinished run changes under us; a meta copy never does.
    (body) => body.runs.some((r) => r.kind === "run" && runUnfinished(r)),
    pollMs,
  );
  // 28r: a Refresh reads the workspace again once its meta fetch landed; read the runs again then too.
  const seenData = useRef(data);
  useEffect(() => {
    if (seenData.current === data) return;
    seenData.current = data;
    reload();
  }, [data, reload]);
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
        {page.total === 0
          ? searched === ""
            ? "No /automate run has run in this workspace yet."
            : `No run matches "${safe(searched)}".`
          : `${page.total} ${page.total === 1 ? "run" : "runs"}${searched === "" ? "" : " match"} · showing ${page.offset + 1} to ${last}, in progress first, then newest first`}
      </p>
      {metaWords(page.meta, page.meta_freshness) === null ? null : (
        <div className="loomwright-copyable loomwright-meta-line">
          <Note testId="loomwright-automate-meta">{metaWords(page.meta, page.meta_freshness) as string}</Note>
          {/* The line names the commit by its first 8 characters; Copy copies the whole sha. */}
          {page.meta !== null && !("error" in page.meta) ? <CopyButton value={safe(page.meta.commit)} what="full commit" testId="loomwright-automate-meta-copy" /> : null}
        </div>
      )}
      <BacklogsSection workspace={workspace} plans={page.plans} board={data.bodies.backlog} boardReport={reportNamed(data.reports, "backlog")} query={query === "" ? (args.plan ?? "") : query} start={start} reads={runReads.reads} />
      <h3 className="loomwright-label">Runs</h3>
      {latest !== undefined && latest.kind !== "ok" ? <Note testId="loomwright-automate-runs-stale">{`The last read failed (${replyProblem("GET /loomwright/workspaces/:id/automate-runs", latest)}); this is the earlier good one.`}</Note> : null}
      {runSections(page.runs).map((section) => (
        <section key={section.key} className="loomwright-group" aria-label={section.words} data-testid="loomwright-automate-section" data-section={section.key}>
          <h4 className="loomwright-label">{`${section.words} (${section.runs.length})`}</h4>
          <ul className="loomwright-items" aria-label={`${section.words} runs`}>
            {section.runs.map((run) => (
              <RunRow key={`${run.origin}:${run.run_id}`} api={api} workspace={workspace} pollMs={pollMs} run={run} meta={page.meta} open={opened.has(run.run_id)} toggle={() => toggle(run.run_id)} />
            ))}
          </ul>
        </section>
      ))}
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
