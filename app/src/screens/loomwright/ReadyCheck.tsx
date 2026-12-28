// D61: the project's Ready check, one panel above the project tabs. It reads `GET /loomwright/workspaces/:id/ready-check`
// (base branch, the checkout's branch, local base against GitHub's, open run files, unsettled parallel runs) and reads it
// again while GitHub is being asked. "Check again" is the owner's `POST`, which asks GitHub now. A row with a fix links to
// the tab that has it, and nothing here blocks Start. D72: a GitHub row that is only behind offers Pull in place, a
// guarded fast-forward the kernel refuses while anything runs in the checkout; the owner confirms it first, naming what
// it does. Kernel text renders as React text only.
import { useState } from "react";
import type { ReadyCheckResponse, ReadyCheckRow, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";
import { pullReady, readReadyCheck, recheckReady, usePolledRead } from "./cockpit-api";
import { CheckMark } from "./parts";
import { workspaceLink } from "./route";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { Unreadable } from "./reads";

const TONE: Readonly<Record<ReadyCheckRow["state"], BadgeTone>> = Object.freeze({ ok: "ok", warn: "attention", unknown: "neutral" });
const STATE_WORDS: Readonly<Record<ReadyCheckRow["state"], string>> = Object.freeze({ ok: "OK", warn: "Check", unknown: "Unknown" });
const FIX_WORDS: Readonly<Record<NonNullable<ReadyCheckRow["fix_tab"]>, string>> = Object.freeze({ queue: "Open Queue", setup: "Open Setup" });

/** The panel's one-line summary. Pure. */
export function readySummary(body: Pick<ReadyCheckResponse, "attention" | "remote_running">): string {
  if (body.attention === 0) return body.remote_running ? "Ready to run (asking GitHub…)." : "Ready to run.";
  return `${body.attention} thing${body.attention === 1 ? "" : "s"} to check before a run.`;
}

export interface ReadyCheckProps {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly pollMs: number;
}

export function ReadyCheck({ api, workspace, pollMs }: ReadyCheckProps) {
  const { read, reload } = usePolledRead(`ready:${workspace}`, () => readReadyCheck(api, workspace), (body) => body.remote_running, pollMs);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [pulled, setPulled] = useState<string | null>(null);
  const body = read.lastOk;
  if (body === undefined) {
    const latest = read.latest;
    if (latest === undefined || latest.kind === "ok") return null;
    return (
      <Unreadable latest={latest} route="GET /loomwright/workspaces/:id/ready-check">
        {(why) => (
          <p className="loomwright-ready loomwright-quiet" data-testid="loomwright-ready">
            {`The ready check can't be read: ${why}.`}
          </p>
        )}
      </Unreadable>
    );
  }
  const recheck = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await recheckReady(api, workspace);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Run the ready check again", request: "POST /loomwright/workspaces/:id/ready-check", undone: "nothing was checked", check: "Look at the list before you press it again." }));
    reload();
  };
  const pull = async (): Promise<void> => {
    setPulling(true);
    setProblem(null);
    setPulled(null);
    const reply = await pullReady(api, workspace);
    setPulling(false);
    setConfirming(false);
    if (reply.kind === "ok") setPulled(reply.body.pull.message);
    else setProblem(replyFailed(reply, { action: "Update the checkout from GitHub", request: "POST /loomwright/workspaces/:id/ready-check/pull", undone: "nothing was pulled", check: "Look at the list before you press it again." }));
    reload();
  };
  return (
    <details className="loomwright-ready" data-testid="loomwright-ready" data-attention={body.attention} open={body.attention > 0}>
      <summary>
        <span className="loomwright-ready-title">Ready check</span> <span data-testid="loomwright-ready-summary">{readySummary(body)}</span>
      </summary>
      <ol className="loomwright-checks loomwright-ready-rows" aria-label="Ready check">
        {body.rows.map((row) => (
          <li key={row.id} data-state={row.state} data-testid="loomwright-ready-row" data-id={row.id}>
            <CheckMark state={row.state} />
            <span className="loomwright-check-copy">
              <Badge tone={TONE[row.state]}>{STATE_WORDS[row.state]}</Badge>
              <span>{row.text}</span>
            </span>
            {row.action === "pull" ? (
              <Button size="row" variant="secondary" disabled={confirming || pulling} onClick={() => setConfirming(true)} data-testid="loomwright-ready-pull">
                Pull
              </Button>
            ) : row.fix_tab === null ? (
              <span />
            ) : (
              <a className="loomwright-link" href={workspaceLink(workspace, row.fix_tab)} data-testid="loomwright-ready-fix">
                {FIX_WORDS[row.fix_tab]}
              </a>
            )}
          </li>
        ))}
      </ol>
      {confirming ? (
        <div className="loomwright-ready-confirm" role="group" aria-label="Confirm pull" data-testid="loomwright-ready-pull-confirm">
          <p>
            Fast-forward this checkout&apos;s {body.base_branch} to GitHub&apos;s ({`git pull --ff-only`}). Studio refuses while a run, lane or session
            is working here, never merges or resets, and leaves local changes alone: git stops if a file would be overwritten.
          </p>
          <Button size="row" variant="primary" loading={pulling} onClick={() => void pull()} data-testid="loomwright-ready-pull-now">
            Pull now
          </Button>
          <Button size="row" variant="ghost" disabled={pulling} onClick={() => setConfirming(false)} data-testid="loomwright-ready-pull-cancel">
            Cancel
          </Button>
        </div>
      ) : null}
      <div className="loomwright-ready-foot">
        <Button size="row" variant="secondary" loading={busy || body.remote_running} onClick={() => void recheck()} data-testid="loomwright-ready-recheck">
          Check again
        </Button>
        <span className="loomwright-quiet" data-testid="loomwright-ready-remote">
          {body.remote === null ? "GitHub not read yet." : `GitHub read at ${timeText(new Date(body.remote.checked_at), { hour: "numeric", minute: "2-digit" })}.`} Only Pull changes the checkout, and only on your click.
        </span>
        {pulled !== null ? (
          <span role="status" data-testid="loomwright-ready-pulled">
            {pulled}
          </span>
        ) : null}
        <FailureText failure={problem} className="loomwright-problem" testId="loomwright-ready-problem" />
      </div>
    </details>
  );
}
