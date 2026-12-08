// D61: the project's Ready check, one panel above the project tabs. It reads `GET /loomwright/workspaces/:id/ready-check`
// (base branch, the checkout's branch, local base against GitHub's, open run files, unsettled parallel runs) and reads it
// again while GitHub is being asked. "Check again" is the owner's `POST`, which asks GitHub now. It fixes nothing: a row
// with a fix links to the tab that has it, and nothing here blocks Start. Kernel text renders as React text only.
import { useState } from "react";
import type { ReadyCheckResponse, ReadyCheckRow, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";
import { readReadyCheck, recheckReady, replyProblem, usePolledRead } from "./cockpit-api";
import { CheckMark } from "./parts";
import { workspaceLink } from "./route";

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
  const [problem, setProblem] = useState<string | null>(null);
  const body = read.lastOk;
  if (body === undefined) {
    const latest = read.latest;
    if (latest === undefined || latest.kind === "ok") return null;
    return (
      <p className="loomwright-ready loomwright-quiet" data-testid="loomwright-ready">
        Ready check: {replyProblem("GET /loomwright/workspaces/:id/ready-check", latest)}
      </p>
    );
  }
  const recheck = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await recheckReady(api, workspace);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(reply.kind === "refused" ? (reply.message ?? reply.error) : replyProblem("POST /loomwright/workspaces/:id/ready-check", reply));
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
            {row.fix_tab === null ? (
              <span />
            ) : (
              <a className="loomwright-link" href={workspaceLink(workspace, row.fix_tab)} data-testid="loomwright-ready-fix">
                {FIX_WORDS[row.fix_tab]}
              </a>
            )}
          </li>
        ))}
      </ol>
      <div className="loomwright-ready-foot">
        <Button size="row" variant="secondary" loading={busy || body.remote_running} onClick={() => void recheck()} data-testid="loomwright-ready-recheck">
          Check again
        </Button>
        <span className="loomwright-quiet" data-testid="loomwright-ready-remote">
          {body.remote === null ? "GitHub not read yet." : `GitHub read at ${timeText(new Date(body.remote.checked_at), { hour: "numeric", minute: "2-digit" })}.`} Read only: nothing here changes the checkout.
        </span>
        {problem !== null ? (
          <span role="alert" className="loomwright-problem" data-testid="loomwright-ready-problem">
            {problem}
          </span>
        ) : null}
      </div>
    </details>
  );
}
