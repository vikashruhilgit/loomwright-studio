// D188: what a run on the Runs tab opens to, for a live card and a finished row alike: its items (check-off or the
// owner's reason, PRs, the job brief its stamp names), its lanes, its config, speed figures (D121), the Manager's
// answers (lq3) and its timeline. Read only: nothing here resumes, archives or merges a run. Every value is untrusted
// text shown as text; a PR opens only through the app's link allowlist (a plain GitHub pull URL).
//
// Words: a run is a run, an item is an item. "Job" means only the Launch Pad brief an item's stamp names.
import type { LoomwrightRunItem } from "../../api/contract";
import { ClippedValue, CopyButton } from "../../components/CopyValue/CopyValue";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { AnswerItem } from "./ProjectSettings";
import type { TabProps } from "./ProjectTabs";
import { RunMetrics } from "./RunMetrics";
import type { OtherRun, OtherRunsOf } from "./other-runs";
import { OtherRunsMark } from "./OtherRunsMark";
import { ItemReviewers, useRunReviewers } from "./RunReviewers";
import type { ReviewersRead } from "./RunReviewers";
import { readManagerAnswers, readRunDetail, usePolledRead } from "./cockpit-api";
import { plainPause } from "./held-elsewhere";
import { timeText } from "./model";
import { Note, ReadNote } from "./parts";
import { lanesLink } from "./route";
import { laneStateWords, laneSummaryText, runUnfinished, sourceWords, stepAnswerer } from "./runs-model";
import type { Run } from "./runs-model";

const CHECK_WORDS: Readonly<Record<LoomwrightRunItem["check"], string>> = { open: "Not done", done: "Done", skipped: "Skipped", abandoned: "Abandoned" };

function ItemRow({ api, workspace, item, reviewers, others }: { readonly api: TabProps["api"]; readonly workspace: number; readonly item: LoomwrightRunItem; readonly reviewers: ReviewersRead; readonly others: readonly OtherRun[] }) {
  const own = item.prs.filter((pr) => pr.kind === "item");
  return (
    <li className="loomwright-item" data-testid="loomwright-automate-item" data-check={item.check} data-current={item.current ? "true" : undefined}>
      <span className="loomwright-quiet">{item.reason === null ? CHECK_WORDS[item.check] : `${CHECK_WORDS[item.check]}: ${safe(item.reason)}`}</span>
      <span className="loomwright-mono"> {safe(item.path)}</span>
      <OtherRunsMark api={api} runs={others} />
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
      {own.map((pr) => (
        <ItemReviewers key={pr.url} read={reviewers} workspace={workspace} pr={pr.number} only={own.length === 1} />
      ))}
    </li>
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
      <ReadNote testId="loomwright-run-details-state" latest={latest} reading="Reading this run's details…" failed="This run's details can't be read" route="GET /loomwright/workspaces/:id/automate-runs/:run_id" of={run.run_id} shape="text" count={3} />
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
              {detail.current.map((line) => safe(plainPause(line))).join(" · ")}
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
              <span>{` ${safe(plainPause(step.text))}`}</span>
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

/** A finished run's lane run files, each with its item and PRs, under one line that sums them up (2026-12-11). */
function LaneRuns({ api, workspace, run }: { readonly api: TabProps["api"]; readonly workspace: number; readonly run: Run }) {
  const lanes = run.lane_runs ?? [];
  if (lanes.length === 0) return null;
  return (
    <section className="loomwright-group" data-testid="loomwright-automate-lane-runs">
      <h4 className="loomwright-label" data-testid="loomwright-automate-lane-summary">{`Lanes: ${laneSummaryText(lanes)}`}</h4>
      <ul className="loomwright-items" aria-label={`Lane runs of ${safe(run.run_id)}`}>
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
          <span className="loomwright-quiet"> for each lane's steps, earlier tries, tokens and CI.</span>
        </li>
      </ul>
    </section>
  );
}

/** Everything a run opens to. A live card already shows its id and lanes, so it leaves them out here. */
export function RunOpened({ api, workspace, run, pollMs, finished, id, otherRuns }: { readonly api: TabProps["api"]; readonly workspace: number; readonly run: Run; readonly pollMs: number; readonly finished: boolean; readonly id: string; /** D295: the other runs an item is in. */ readonly otherRuns?: OtherRunsOf }) {
  const reviewers = useRunReviewers(api, workspace, run);
  return (
    <div className="lw-runs-opened" id={id}>
      <div className="lw-runs-facts loomwright-quiet">
        {/* A card names its run id in its head; a finished row only here. */}
        {finished ? <ClippedValue value={safe(run.run_id)} what="run id" mono /> : null}
        {sourceWords(run) === null ? null : <span data-testid="loomwright-automate-source">{sourceWords(run)}</span>}
      </div>
      {run.items.length === 0 ? (
        <Note>This run's Queue holds no items.</Note>
      ) : (
        <ul className="loomwright-items" aria-label={`Items of ${safe(run.run_id)}`}>
          {run.items.map((item, index) => (
            <ItemRow key={`${item.path}-${index}`} api={api} workspace={workspace} item={item} reviewers={reviewers} others={otherRuns?.({ path: item.path, run: run.run_id, open: item.check === "open" }) ?? []} />
          ))}
        </ul>
      )}
      {finished ? <LaneRuns api={api} workspace={workspace} run={run} /> : null}
      <RunDetails api={api} workspace={workspace} run={run} pollMs={pollMs} />
    </div>
  );
}
