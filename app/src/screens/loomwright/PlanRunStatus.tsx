// 2026-12-11 (owner): the Queue tab's plan row in place of Start while the plan has an unfinished run (`planRun.ts`
// says which state). Running: the run, its wave progress, its lanes by state and the coordinator session. Parked or
// stranded: Resume, the reply box and the run's last message, with the full parked card (Retire, lane rows) under
// Details. A second run of the same plan sits behind Options with a warning: the kernel queues it behind this one
// (D55, one run per checkout), so nothing here refuses or decides it (invariant 1). Every run-file, kernel and model
// value renders as React text only.
import { useState } from "react";
import type { ApiResult, LoomwrightBacklogPlan, PausedRunView } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { safe } from "../settings/model";
import { blockText, laneFraming, ParkedRunCard, parkedLanesText, resumeFailure, RunReply, SessionReport, sessionReportHead } from "../tasks/ParkedRunCard";
import type { AvatarAgent } from "../../components/Avatar/Avatar";
import { HeldElsewhereLines } from "./HeldElsewhereLines";
import { SetupStopLines } from "./SetupStopLines";
import { setupStopped } from "./setup-stop";
import { CLAIMED_ELSEWHERE } from "./held-elsewhere";
import { laneTallyText, waveProgressText } from "./planRun";
import type { PlanRunState } from "./planRun";
import { StartButton } from "./PageStart";
import type { StartContext } from "./PageStart";
import { lanesLink } from "./route";
import { useKept } from "../../shell/navigation";

/** The calls a row makes for its run: the Queue tab's own (`resumePausedRun`, `replyToRun`, `retirePausedRun`). */
export interface PlanRunCalls {
  readonly onResume: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  readonly onReply: (run: PausedRunView, text: string) => Promise<ApiResult<unknown>>;
  readonly onRetire: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  readonly agentOf: (id: string) => AvatarAgent;
}

/** The warning above a second Start of a plan whose run is not finished. */
export function secondRunWarning(runId: string): string {
  return `This plan's run ${safe(runId)} isn't finished. The kernel runs one run per checkout, so a new Start waits in the queue until this run ends or you retire it. To carry this run on, use Resume or reply to it instead.`;
}

/** The row's control where Start was: the run's badge and id, Resume for a parked run, or Start. */
export function PlanRunHead({ state, plan, start, calls }: { readonly state: PlanRunState; readonly plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items">; readonly start: StartContext | undefined; readonly calls: PlanRunCalls }) {
  if (state.kind === "start") return start === undefined ? null : <StartButton ctx={start} plan={plan} />;
  if (state.kind === "reading") {
    return (
      <span className="loomwright-plan-run-head" data-testid="loomwright-plan-run" data-state="reading" data-run={state.runId}>
        <Badge tone="neutral">Reading its run</Badge>
        <span className="loomwright-mono loomwright-quiet">{safe(state.runId)}</span>
      </span>
    );
  }
  return (
    <span className="loomwright-plan-run-head" data-testid="loomwright-plan-run" data-state={state.kind === "parked" ? (state.run.stranded ? "stranded" : "parked") : "running"} data-run={state.runId}>
      {state.kind === "running" ? <Badge tone="accent">Running</Badge> : <Badge tone="attention">{state.run.stranded ? "Stranded" : "Parked"}</Badge>}
      <span className="loomwright-mono loomwright-quiet">{safe(state.runId)}</span>
      {state.kind === "parked" ? <ResumeButton run={state.run} onResume={calls.onResume} /> : null}
    </span>
  );
}

function ResumeButton({ run, onResume }: { readonly run: PausedRunView; readonly onResume: PlanRunCalls["onResume"] }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure | undefined>();
  const resume = async (): Promise<void> => {
    if (run.blocked !== null || pending) return;
    setPending(true);
    setError(undefined);
    const result = await onResume(run);
    setPending(false);
    if (!result.ok) setError(resumeFailure(result));
  };
  return (
    <span className="loomwright-start-actions">
      <Button size="row" variant="primary" loading={pending} disabled={run.blocked !== null} onClick={() => void resume()} aria-label={`Resume ${safe(run.run_id)}`} data-testid="loomwright-plan-run-resume">
        Resume
      </Button>
      {run.blocked === null ? null : (
        <span className="loomwright-quiet" data-testid="loomwright-plan-run-blocked">
          {blockText(run.blocked)}
        </span>
      )}
      {error === undefined ? null : (
        <FailureLine report={error.report}>
          <span className="loomwright-problem" role="status" data-testid="loomwright-plan-run-error">
            {error.text}
          </span>
        </FailureLine>
      )}
    </span>
  );
}

/** The row's body under its facts: progress, lanes, the coordinator session or last message, the reply box, Details, and a second Start behind Options. */
export function PlanRunBody({ state, plan, start, calls, workspace }: { readonly state: PlanRunState; readonly plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items">; readonly start: StartContext | undefined; readonly calls: PlanRunCalls; readonly workspace: number }) {
  const [details, setDetails] = useKept(`plan-run:${workspace}:${plan.path}:details`, false);
  const [another, setAnother] = useKept(`plan-run:${workspace}:${plan.path}:another`, false);
  if (state.kind === "start") return null;
  if (state.kind === "reading") {
    return (
      <p className="loomwright-quiet" data-testid="loomwright-plan-run-body">
        {`This plan's run ${safe(state.runId)} isn't finished; its state hasn't been read yet, so Start is off until it is.`}
      </p>
    );
  }
  const progress = waveProgressText(state.waves);
  const listed = state.kind === "parked" ? state.run : state.paused;
  const message = listed?.last_session?.message ?? null;
  const setupStop = listed === undefined || listed === null ? undefined : setupStopped(listed);
  const whole = setupStop?.whole === true;
  return (
    <div className="loomwright-plan-run" data-testid="loomwright-plan-run-body">
      {progress === null ? null : (
        <p data-testid="loomwright-plan-run-progress">
          {progress}
        </p>
      )}
      {setupStop === undefined ? null : (
        <p data-testid="loomwright-plan-run-setup">
          <SetupStopLines stopped={setupStop} />
        </p>
      )}
      {whole ? null : state.kind === "parked" && !state.run.stranded && state.run.pause_reason === CLAIMED_ELSEWHERE ? (
        <p data-testid="loomwright-plan-run-reason">
          <HeldElsewhereLines held={state.run.held_elsewhere} />
        </p>
      ) : state.kind === "parked" && state.run.pause_reason !== null ? <p className="loomwright-problem" data-testid="loomwright-plan-run-reason">{`${state.run.stranded ? "Stranded" : "Paused"}: ${safe(state.run.pause_reason)}`}</p> : null}
      {state.kind === "parked" && !state.run.stranded && state.run.pause_reason === null && laneFraming(state.run) === "parked" ? (
        <p className="loomwright-quiet" data-testid="loomwright-plan-run-reason">{`Its coordinator ended while its lanes wait for it: ${parkedLanesText(state.run.parked_lanes ?? [])}. Resume wakes the coordinator.`}</p>
      ) : null}
      {!whole && state.kind === "parked" && state.run.stranded && state.run.pause_reason === null ? (
        <p className="loomwright-quiet" data-testid="loomwright-plan-run-reason">Stranded: its session ended mid-run and nothing is running it. Resume carries it on.</p>
      ) : null}
      {state.kind === "running" ? (
        <p data-testid="loomwright-plan-run-lanes">
          {state.lanes.length === 0 ? "No lane read yet." : `Lanes: ${laneTallyText(state.lanes)}.`}{" "}
          <a className="loomwright-link" href={lanesLink(workspace, state.runId)}>
            Open the Lanes page
          </a>
          {state.session === null ? null : (
            <>
              <span className="loomwright-quiet">{" · Coordinator: "}</span>
              <a className="loomwright-link" href="#/sessions" data-testid="loomwright-plan-run-session">{`session ${state.session} in Sessions`}</a>
            </>
          )}
        </p>
      ) : null}
      {message === null ? null : (
        <p className="loomwright-quiet loomwright-plan-run-last" data-testid="loomwright-plan-run-last">
          {`${sessionReportHead(listed?.last_session?.id ?? "?", false)}: `}
          <SessionReport run={listed ?? { run_id: state.runId, blocked: null }} message={message} testId="loomwright-plan-run-last-text" className="loomwright-plan-run-last-text" lines={false} />
        </p>
      )}
      {listed === null ? null : <RunReply run={listed} offline={false} onReply={calls.onReply} />}
      <span className="loomwright-start-actions">
        {state.kind === "parked" ? (
          <Button size="row" variant="ghost" aria-expanded={details} onClick={() => setDetails(!details)} data-testid="loomwright-plan-run-details">
            {details ? "Hide details" : "Details, lanes and Retire"}
          </Button>
        ) : null}
        {start === undefined ? null : (
          <Button size="row" variant="ghost" aria-expanded={another} onClick={() => setAnother(!another)} data-testid="loomwright-plan-run-another">
            {another ? "Hide options" : "Options"}
          </Button>
        )}
      </span>
      {state.kind === "parked" && details ? (
        <ul className="loomwright-items" aria-label={`Details of ${safe(state.runId)}`}>
          <ParkedRunCard run={state.run} agent={calls.agentOf(state.run.agent)} offline={false} onResume={calls.onResume} onRetire={calls.onRetire} />
        </ul>
      ) : null}
      {another && start !== undefined ? (
        <div className="loomwright-plan-run-another" data-testid="loomwright-plan-run-another-start">
          <p className="loomwright-note" data-testid="loomwright-plan-run-another-warning">
            {secondRunWarning(state.runId)}
          </p>
          <StartButton ctx={start} plan={plan} label="Start another run" />
        </div>
      ) : null}
    </div>
  );
}
