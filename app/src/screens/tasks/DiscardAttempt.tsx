// "Discard attempt" on a Parked or stranded run card (phase 8 item 23s): start a failed run attempt over from Studio
// instead of an agent shell. `./ParkedRunCard.tsx` mounts it in the card's foot; `./TasksScreen.tsx` wires the calls.
//
// - Pressing "Discard attempt" reads the plan, `GET /automate/paused-runs/:run_id/discard-plan?agent=&checkout=`
//   (`kernel/src/gui/discard-attempt.ts`), and shows a confirm that lists, as text, every local branch, approval id,
//   janitor row, unsupported item and refused branch. Nothing is sent until the owner confirms.
// - The remote branch has its own control, "Also delete <b> on origin", unchecked. Checking it opens a second confirm;
//   only its "Delete on origin" sets `remote: true`. Unchecking it, a re-read plan, or closing clears it again.
// - "Keep it" sends nothing. The confirm sends `POST …/discard` with exactly `{agent, checkout, plan_id, remote}`,
//   and the result lists each step's outcome (`done`, `skipped`, `failed: <reason>`). A 409 `plan_changed` (the
//   kernel did nothing) reads the plan again and shows the new one for a fresh confirm.
// - Mechanism only: the kernel recomputes and re-checks everything on the POST; when to discard is the owner's click.
//   Off while the kernel is away, while the run is live or a launch of it is queued, and while a Discard of its
//   checkout is running (the card says so).
//
// Every string from the kernel here (branch names, janitor rows, untracked paths, reasons, step targets) carries
// run-file, git or janitor text: untrusted data. It passes through `printable` and is a text child only.
import { useEffect, useId, useRef, useState } from "react";
import type { ApiResult, DiscardPlan, DiscardPlanResponse, DiscardResponse, DiscardStep, PausedRunView, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { printable } from "../approvals/printable";
import { table } from "./model";
import { DISCARD_RUNNING_TEXT, blockText } from "./ParkedRunCard";

// ---- the calls ---------------------------------------------------------------------------------

const NO_ANSWER = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } } as const;

type RunRef = Pick<PausedRunView, "agent" | "checkout" | "run_id">;

/** One read of the Discard plan. A throw, or a body that is not a plan, is a failed read, never data. */
export async function readDiscardPlan(api: StudioBridge, run: RunRef): Promise<ApiResult<DiscardPlanResponse>> {
  let result: ApiResult<DiscardPlanResponse>;
  try {
    result = await api.request<DiscardPlanResponse>({
      method: "GET",
      path: "/automate/paused-runs/:run_id/discard-plan",
      params: { run_id: run.run_id },
      query: { agent: run.agent, checkout: run.checkout },
    });
  } catch {
    return NO_ANSWER;
  }
  if (result.ok && !isPlan(result.body)) return { ok: false, status: result.status, body: { error: "invalid_response" } };
  return result;
}

function isPlan(body: unknown): body is DiscardPlanResponse {
  const p = body as Partial<DiscardPlan> | null;
  return (
    typeof p === "object" &&
    p !== null &&
    typeof p.plan_id === "string" &&
    Array.isArray(p.local_branch) &&
    Array.isArray(p.approvals) &&
    Array.isArray(p.leftovers) &&
    Array.isArray(p.unsupported) &&
    Array.isArray(p.refused) &&
    (p.remote_branch === null || (typeof p.remote_branch === "object" && typeof p.remote_branch?.name === "string"))
  );
}

/** The owner's choice: the plan they confirmed, and whether they also confirmed the remote delete. */
export interface DiscardChoice {
  readonly plan_id: string;
  readonly remote: boolean;
}

/** Discard the attempt: the body is exactly `{agent, checkout, plan_id, remote}`, the run id a path param. */
export async function discardAttempt(api: StudioBridge, run: RunRef, choice: DiscardChoice): Promise<ApiResult<DiscardResponse>> {
  try {
    return await api.request<DiscardResponse>({
      method: "POST",
      path: "/automate/paused-runs/:run_id/discard",
      params: { run_id: run.run_id },
      body: { agent: run.agent, checkout: run.checkout, plan_id: choice.plan_id, remote: choice.remote === true },
    });
  } catch {
    return NO_ANSWER;
  }
}

/** What the card needs to discard: the plan read and the POST (the screen reads the board again after it). */
export interface DiscardCalls {
  readonly plan: (run: PausedRunView) => Promise<ApiResult<DiscardPlanResponse>>;
  readonly discard: (run: PausedRunView, choice: DiscardChoice) => Promise<ApiResult<DiscardResponse>>;
}

// ---- the words -----------------------------------------------------------------------------------

/** Why a branch is never deleted, in the owner's words. */
const REFUSAL_WORDS = table<string>({
  base_branch: "it is the base branch or main",
  checked_out: "it is checked out in this workspace",
  checked_out_worktree: "it is checked out in a worktree",
  pr_named: "the run file names a PR for it",
  pr_at_tip: "a pull request's head on origin points at it (Studio can't tell an open PR from a closed one)",
  pr_heads_unreadable: "origin's pull requests couldn't be read",
  not_run_file_branch: "it is the Supervisor state's branch, not the one the run file records",
  not_a_branch_name: "it is not a valid branch name",
  worktrees_unreadable: "the worktree list couldn't be read",
});

/** Why something is not cleared, by the reason's code (the part before the first `:`). */
const UNSUPPORTED_WORDS = table<string>({
  no_sanctioned_step: "Loomwright has no step that closes it; Studio leaves it and files a finding",
  not_acted_by_discard: "a janitor action Discard never runs (it acts on more than this run; use /janitor)",
  janitor_no_action: "janitor offers no action for it",
  untracked_not_removed: "untracked; shown, never removed",
  janitor_unreadable: "janitor's report couldn't be read",
  remote_unreadable: "origin couldn't be read",
  state_unreadable: "it couldn't be read",
  untracked_unreadable: "the untracked files couldn't be listed",
});

/** The discard-only 409 words (the run blocks are `blockText`'s). */
const DISCARD_WORDS = table<string>({
  run_state_unreadable: "Its run state can't be read",
  discard_running: DISCARD_RUNNING_TEXT,
});

/** A reason code and its detail in plain words; an unknown code is shown escaped, never guessed. */
export function unsupportedText(reason: string): string {
  const at = reason.indexOf(":");
  const code = at === -1 ? reason : reason.slice(0, at);
  const rest = at === -1 ? "" : reason.slice(at + 1).trim();
  const words = UNSUPPORTED_WORDS[code];
  if (words === undefined) return printable(reason);
  return rest === "" ? words : `${words}: ${printable(rest)}`;
}

export function refusalText(reason: string): string {
  return REFUSAL_WORDS[reason] ?? printable(reason);
}

/** A 409's or a plan's block in plain words. */
function discardBlockText(code: string): string {
  return DISCARD_WORDS[code] ?? blockText(code);
}

/** What a failed plan read says. */
export function planFailure(result: ApiResult<unknown>): Failure {
  // Reading the plan changes nothing, whatever became of the answer.
  const failure = failed(result, {
    action: "Read the discard plan",
    request: "GET /automate/paused-runs/:run_id/discard-plan",
    undone: "nothing was discarded",
    check: "",
    refused: (code, status) => (status === 404 ? "Couldn't read the plan: this run is no longer listed here." : status === 409 ? `Couldn't read the plan: ${discardBlockText(code)}.` : undefined),
  });
  return failure.report.happened === "no" ? failure : { ...failure, text: "Studio couldn't read the plan. Nothing was discarded." };
}

/** What a refused or failed Discard says (a 409 `plan_changed` is handled by reading the plan again). */
export function discardFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Discard an attempt",
    request: "POST /automate/paused-runs/:run_id/discard",
    undone: "nothing was discarded",
    check: "Press Discard attempt again to see what is left.",
    refused: (code, status) => (status === 409 ? `Nothing was discarded: ${discardBlockText(code)}.` : status === 404 ? "Nothing was discarded: this run is no longer listed here." : undefined),
  });
}

/** One step of the result, as one line. */
export function stepText(step: DiscardStep): string {
  const target = printable(step.target);
  const what =
    step.step === "withdraw"
      ? `Withdraw approval #${target}`
      : step.step === "janitor"
        ? `Janitor row ${target}`
        : step.step === "local_branch"
          ? `Delete local branch ${target}`
          : step.step === "remote_branch"
            ? `Delete ${target} on origin`
            : step.step === "finding"
              ? `File a Loomwright finding at ${target}`
              : `${printable(String(step.step))} ${target}`;
  return `${what}: ${printable(String(step.outcome))}`;
}

// ---- drawing -------------------------------------------------------------------------------------

export interface DiscardAttemptProps {
  readonly run: PausedRunView;
  readonly calls: DiscardCalls;
  /**
   * The kernel is away, the run is live or a launch of it is queued, or a Discard of its checkout is running (the
   * list's `blocked: "discard_running"`; the kernel refuses a second one 409 too): the button is off.
   */
  readonly off: boolean;
}

type Stage =
  | { readonly kind: "closed" }
  | { readonly kind: "reading" }
  | { readonly kind: "confirm"; readonly plan: DiscardPlanResponse; readonly note?: string }
  | { readonly kind: "sending"; readonly plan: DiscardPlanResponse }
  | { readonly kind: "done"; readonly steps: readonly DiscardStep[] };

/** A labelled list of text lines (each a text child), or nothing when it is empty. Drawn in the card's foot. */
function Section({ title, lines, testId }: { readonly title: string; readonly lines: readonly string[]; readonly testId: string }) {
  if (lines.length === 0) return null;
  return (
    <div className="ticket-foot-note ticket-foot-full parked-run-text" data-testid={testId}>
      <div className="parked-run-last-head">{title}</div>
      {lines.map((line, i) => (
        <div key={i} data-testid={`${testId}-line`}>
          {line}
        </div>
      ))}
    </div>
  );
}

/**
 * The "Discard attempt" button, its itemised confirm, the separate remote confirm and the outcome list. Its parts are
 * children of the card's foot (a fragment), laid out by the foot's own classes.
 */
export function DiscardAttempt({ run, calls, off }: DiscardAttemptProps) {
  const [stage, setStage] = useState<Stage>({ kind: "closed" });
  const [error, setError] = useState<Failure | undefined>();
  const [askRemote, setAskRemote] = useState(false);
  const [remoteConfirmed, setRemoteConfirmed] = useState(false);
  const [planReads, setPlanReads] = useState(0);
  const remoteId = useId();
  const openRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const yesRef = useRef<HTMLButtonElement>(null);
  const remoteBoxRef = useRef<HTMLInputElement>(null);
  const remoteYesRef = useRef<HTMLButtonElement>(null);
  const remoteNoRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const confirming = stage.kind === "confirm" || stage.kind === "sending";
  // What the foot shows: the button (closed, reading), the confirm (confirm, sending) or the result (done). Each change
  // of view unmounts the control the owner pressed, so focus moves with it.
  const view: "button" | "confirm" | "done" = confirming ? "confirm" : stage.kind === "done" ? "done" : "button";
  // Each plan read that opens the confirm counts once: a re-read one (plan_changed) is a fresh confirm, so focus goes
  // to "Keep it" again even when the plan arrived before the reading stage was drawn, never staying on the danger button.
  const wasView = useRef(view);
  const wasRead = useRef(planReads);
  const wasAsk = useRef(false);
  // Focus follows the view (as the card's Retire does): to the safe "Keep it" when the confirm opens, to "Close" on the
  // result, back to "Discard attempt" when either closes (Keep it, Close, a plan_changed re-read); within the confirm,
  // to "Keep it on origin" when the remote confirm opens and back to its checkbox when it closes. A change of view
  // wins over the remote confirm's (Keep it while the remote confirm is open removes both). Only when focus was dropped
  // (the focused control was removed) or is still on one of these controls, never away from where the owner moved it.
  useEffect(() => {
    const was = wasView.current;
    wasView.current = view;
    const wasR = wasRead.current;
    wasRead.current = planReads;
    const wasA = wasAsk.current;
    wasAsk.current = askRemote;
    const active = document.activeElement;
    const ours = [openRef, keepRef, yesRef, remoteBoxRef, remoteYesRef, remoteNoRef, closeRef].some((r) => r.current !== null && r.current === active);
    if (active !== null && active !== document.body && !ours) return;
    if (view !== was || (view === "confirm" && planReads !== wasR)) (view === "confirm" ? keepRef : view === "done" ? closeRef : openRef).current?.focus();
    else if (askRemote !== wasA) (askRemote ? remoteNoRef : remoteBoxRef).current?.focus();
  }, [view, planReads, askRemote]);

  const close = (): void => {
    setStage({ kind: "closed" });
    setAskRemote(false);
    setRemoteConfirmed(false);
  };

  const readPlan = async (note?: string): Promise<void> => {
    setError(undefined);
    setAskRemote(false);
    setRemoteConfirmed(false);
    setStage({ kind: "reading" });
    const result = await calls.plan(run);
    if (!result.ok) {
      setStage({ kind: "closed" });
      setError(planFailure(result));
      return;
    }
    setPlanReads((n) => n + 1);
    setStage(note === undefined ? { kind: "confirm", plan: result.body } : { kind: "confirm", plan: result.body, note });
  };

  const send = async (plan: DiscardPlanResponse): Promise<void> => {
    if (off || plan.blocked !== null) return;
    setStage({ kind: "sending", plan });
    setError(undefined);
    // `remoteConfirmed` is true only after the second confirm's "Delete on origin", and only while this plan names a
    // remote branch (a re-read plan, unchecking, or closing clears it).
    const result = await calls.discard(run, { plan_id: plan.plan_id, remote: remoteConfirmed });
    if (result.ok) {
      setAskRemote(false);
      setRemoteConfirmed(false);
      setStage({ kind: "done", steps: Array.isArray(result.body?.steps) ? result.body.steps : [] });
      return;
    }
    if (!("connection" in result) && result.status === 409 && result.body.error === "plan_changed") {
      await readPlan("The plan changed since it was read, and nothing was done. Here is the plan now: check it again.");
      return;
    }
    setStage({ kind: "confirm", plan });
    setError(discardFailure(result));
  };

  const errorNote =
    error === undefined ? null : (
      <FailureLine report={error.report}>
        <span className="ticket-foot-note ticket-foot-full" role="status" data-tone="danger" data-testid="discard-attempt-error">
          {error.text}
        </span>
      </FailureLine>
    );

  if (stage.kind === "closed" || stage.kind === "reading") {
    return (
      <>
        <Button variant="ghost" size="row" disabled={off} loading={stage.kind === "reading"} ref={openRef} data-testid="discard-attempt-open" onClick={() => void readPlan()}>
          Discard attempt
        </Button>
        {stage.kind !== "reading" ? null : (
          <span className="ticket-foot-note" role="status" data-testid="discard-attempt-wait">
            Reading what a Discard would remove. Loomwright's janitor report can take a minute.
          </span>
        )}
        {errorNote}
      </>
    );
  }

  if (stage.kind === "done") {
    return (
      <>
        <div className="ticket-foot-note ticket-foot-full parked-run-text" role="status" data-testid="discard-attempt-result">
          <div className="parked-run-last-head">{stage.steps.length === 0 ? "Discarded: there was nothing to remove." : "Discarded. Each step:"}</div>
          {stage.steps.map((step, i) => (
            <div key={i} data-testid="discard-attempt-step" data-outcome={String(step.outcome).startsWith("failed") ? "failed" : String(step.outcome)}>
              {stepText(step)}
            </div>
          ))}
        </div>
        <Button variant="ghost" size="row" ref={closeRef} data-testid="discard-attempt-close" onClick={close}>
          Close
        </Button>
      </>
    );
  }

  const { plan } = stage;
  const sending = stage.kind === "sending";
  const remote = plan.remote_branch;
  const remoteName = remote === null ? "" : printable(remote.name);
  const blocked = plan.blocked;
  const nothing = plan.local_branch.length === 0 && plan.approvals.length === 0 && plan.leftovers.length === 0 && remote === null;
  return (
    <>
      <span className="ticket-foot-note ticket-foot-full" data-testid="discard-attempt-confirm">
        Discard this attempt? Studio removes exactly what is listed here, then the next Resume runs the item fresh. Loomwright's run file is left as it is.
      </span>
      {stage.kind === "confirm" && stage.note !== undefined ? (
        <span className="ticket-foot-note ticket-foot-full" role="status" data-testid="discard-attempt-note">
          {stage.note}
        </span>
      ) : null}
      <Section title="Local branches deleted" testId="discard-plan-local" lines={plan.local_branch.map((b) => printable(b))} />
      <Section title="Approvals withdrawn (no session starts)" testId="discard-plan-approvals" lines={plan.approvals.map((id) => `#${id}`)} />
      <Section title="Loomwright leftovers cleared by its janitor" testId="discard-plan-leftovers" lines={plan.leftovers.map((l) => `${printable(l.id)} (${printable(l.action)}): ${printable(l.what)}`)} />
      <Section title="Not cleared" testId="discard-plan-unsupported" lines={plan.unsupported.map((u) => `${printable(u.what)}: ${unsupportedText(u.reason)}`)} />
      <Section title="Never deleted" testId="discard-plan-refused" lines={plan.refused.map((r) => `${printable(r.name)}: ${refusalText(r.reason)}`)} />
      {nothing ? (
        <span className="ticket-foot-note ticket-foot-full" data-testid="discard-plan-empty">
          Nothing of this attempt is left to remove.
        </span>
      ) : null}
      {remote === null ? null : (
        <label className="ticket-foot-note ticket-foot-full parked-run-text" htmlFor={remoteId}>
          <input
            id={remoteId}
            type="checkbox"
            ref={remoteBoxRef}
            checked={remoteConfirmed}
            disabled={sending}
            data-testid="discard-remote-toggle"
            onChange={(event) => {
              if (event.currentTarget.checked) setAskRemote(true);
              else setRemoteConfirmed(false);
            }}
          />{" "}
          {`Also delete ${remoteName} on origin`}
        </label>
      )}
      {remote === null || !askRemote ? null : (
        <>
          <span className="ticket-foot-note ticket-foot-full" role="alert" data-testid="discard-remote-confirm">
            {`Delete ${remoteName} on origin too? Anyone else using that branch loses it, and Studio can't put it back.`}
          </span>
          <Button
            variant="danger"
            size="row"
            ref={remoteYesRef}
            data-testid="discard-remote-confirm-yes"
            onClick={() => {
              setRemoteConfirmed(true);
              setAskRemote(false);
            }}
          >
            Delete on origin
          </Button>
          <Button variant="ghost" size="row" ref={remoteNoRef} data-testid="discard-remote-confirm-no" onClick={() => setAskRemote(false)}>
            Keep it on origin
          </Button>
        </>
      )}
      {blocked === null ? null : (
        <span className="ticket-foot-note ticket-foot-full" data-testid="discard-attempt-blocked">
          {`Can't discard now: ${discardBlockText(blocked)}.`}
        </span>
      )}
      <Button variant="danger" size="row" disabled={off || blocked !== null || askRemote} loading={sending} ref={yesRef} data-testid="discard-attempt-confirm-yes" onClick={() => void send(plan)}>
        {remoteConfirmed && remote !== null ? "Discard, and delete on origin" : "Discard attempt"}
      </Button>
      <Button variant="ghost" size="row" disabled={sending} ref={keepRef} data-testid="discard-attempt-cancel" onClick={close}>
        Keep it
      </Button>
      {!sending ? null : (
        <span className="ticket-foot-note ticket-foot-full" role="status" data-testid="discard-attempt-wait">
          Discarding. Loomwright's janitor runs first, so this can take a few minutes.
        </span>
      )}
      {errorNote}
    </>
  );
}
