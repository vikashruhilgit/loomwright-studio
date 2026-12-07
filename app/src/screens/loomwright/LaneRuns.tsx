// lq8 (D60): a parallel run's lanes on the Queue tab. Loomwright runs each lane as its own `claude -p` session outside
// the kernel; the kernel links the run to its coordinator, counts every lane's real usage against the Manager, stops
// lanes on Stop all and Kill through Loomwright's own commands, and stops the run if a lane ran on a key instead
// of the CLI login (D60). This section shows that per run (`GET …/lanes`): each lane's state, item, PR and counted
// tokens, the coordinator's tokens, a lane that ran on a key, the last stop with each lane's outcome, and each pending lane question with its
// own options as buttons (`POST …/lanes/answer`, the owner's route; Loomwright's `lane-answer` resumes the lane).
// Everything read from Loomwright renders as React text only; PR links only for github.com URLs.
import { useState } from "react";
import type { LaneQuestion, LaneRunView, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { countText } from "../../components/format";
import { safe } from "../settings/model";
import { answerLane, readLanes, replyProblem, usePolledRead } from "./cockpit-api";
import { Note } from "./parts";

/** Tokens in the owner's words: `12,345 tokens`. */
export function tokenWords(n: number): string {
  return `${countText(n)} ${n === 1 ? "token" : "tokens"}`;
}

/** A lane-stop outcome in words. */
const STOP_WORDS: Readonly<Record<string, string>> = Object.freeze({
  removed: "stopped and removed by Loomwright",
  stopped: "stopped (Loomwright kept its work; it can be continued)",
  term_sent: "asked to stop, still running",
  not_running: "was not running",
  failed: "could not be stopped",
});

/** Why the last stop ran, in words. */
const WHY_WORDS: Readonly<Record<string, string>> = Object.freeze({
  owner_stop: "you stopped the run",
  owner_kill: "you killed the run",
  stop_all: "Stop all",
  lane_auth_not_cli_login: "a lane used a key instead of the CLI login",
});

/** A PR link only for a github.com pull request URL; anything else is text. */
function PrLink({ pr }: { readonly pr: string | null }) {
  if (pr === null) return null;
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr) ? (
    <a className="loomwright-link" href={pr} target="_blank" rel="noreferrer">
      {`PR #${pr.slice(pr.lastIndexOf("/") + 1)}`}
    </a>
  ) : (
    <span className="loomwright-mono">{safe(pr)}</span>
  );
}

/** One pending lane question with its options as buttons. */
function QuestionRow({ api, workspace, run, q, onAnswered }: { readonly api: StudioBridge; readonly workspace: number; readonly run: LaneRunView; readonly q: LaneQuestion; readonly onAnswered: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const answer = async (label: string): Promise<void> => {
    setBusy(label);
    setProblem(null);
    const reply = await answerLane(api, workspace, { parent_run_id: run.parent_run_id, lane: q.lane, tool_use_id: q.tool_use_id, label });
    setBusy(null);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("POST …/lanes/answer", reply));
    onAnswered();
  };
  return (
    <li className="loomwright-item" data-testid="loomwright-lane-question" data-lane={q.lane}>
      <span>
        <Badge tone="attention">{`${safe(q.lane)} asks`}</Badge>
        {q.header === null ? null : <span className="loomwright-mono">{` ${safe(q.header)}`}</span>}
        {` ${q.question === null ? "(the question can't be read)" : safe(q.question)}`}
      </span>
      <span className="loomwright-start">
        {q.options.map((label) => (
          <Button key={label} size="row" variant="secondary" loading={busy === label} disabled={busy !== null} onClick={() => void answer(label)} data-testid="loomwright-lane-answer">
            {safe(label)}
          </Button>
        ))}
        {q.options.length === 0 ? <span className="loomwright-quiet">No options can be read; answer it with Loomwright.</span> : null}
        {problem === null ? null : (
          <span className="loomwright-problem" role="alert">
            {problem}
          </span>
        )}
      </span>
    </li>
  );
}

/** One parallel run: its lanes, tokens, last stop and questions. */
function LaneRunCard({ api, workspace, run, onChanged }: { readonly api: StudioBridge; readonly workspace: number; readonly run: LaneRunView; readonly onChanged: () => void }) {
  return (
    <div className="loomwright-lane-run" data-testid="loomwright-lane-run" data-run={run.parent_run_id}>
      <p className="loomwright-item">
        <span className="loomwright-mono">{safe(run.parent_run_id)}</span>
        {run.settled ? <Badge tone="neutral">Finished</Badge> : <Badge tone="accent">Lanes</Badge>}
        <span className="loomwright-quiet" data-testid="loomwright-lane-tokens">{` Lanes ${tokenWords(run.lane_tokens)}, coordinator ${tokenWords(run.coordinator_tokens)}; both count against ${safe(run.agent)}.`}</span>
      </p>
      {run.not_cli_login.length === 0 ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-lane-auth">
          {`${run.not_cli_login.map((s) => `${safe(s.lane)} (${safe(s.api_key_source ?? "unknown")})`).join(", ")} ran on a key, not the CLI login, so Studio stopped this run.`}
        </p>
      )}
      {run.read_error === null ? null : <Note testId="loomwright-lane-read-error">{`Loomwright's lane state can't be read now (${safe(run.read_error)}); the token counts are the kernel's own.`}</Note>}
      {run.lanes.length === 0 ? (
        <Note testId="loomwright-lanes-none">No lane has started yet.</Note>
      ) : (
        <ul className="loomwright-items" aria-label={`Lanes of ${safe(run.parent_run_id)}`} data-testid="loomwright-lanes">
          {run.lanes.map((l) => (
            <li key={l.lane} className="loomwright-item" data-testid="loomwright-lane" data-lane={l.lane} data-state={l.state}>
              <span className="loomwright-mono">{safe(l.lane)}</span>
              {` ${safe(l.state)}`}
              {l.item === null ? null : <span className="loomwright-quiet">{` ${safe(l.item)}`}</span>}
              {" "}
              <PrLink pr={l.pr} />
              <span className="loomwright-quiet">{` ${tokenWords(l.counted_tokens)}${l.partial ? " or more (a session ended with no result)" : ""}`}</span>
              {l.reason === null ? null : <span className="loomwright-quiet">{` (${safe(l.reason)})`}</span>}
            </li>
          ))}
        </ul>
      )}
      {run.questions.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Lane questions" data-testid="loomwright-lane-questions">
          {run.questions.map((q) => (
            <QuestionRow key={`${q.lane}:${q.tool_use_id}`} api={api} workspace={workspace} run={run} q={q} onAnswered={onChanged} />
          ))}
        </ul>
      )}
      {run.last_stop === null ? null : (
        <div data-testid="loomwright-lane-stop">
          <p className="loomwright-quiet">{`Last stop (${WHY_WORDS[run.last_stop.why] ?? safe(run.last_stop.why)}):`}</p>
          <ul className="loomwright-items">
            {run.last_stop.lanes.map((s) => (
              <li key={s.lane} className="loomwright-item" data-testid="loomwright-lane-stop-outcome" data-outcome={s.outcome}>
                <span className="loomwright-mono">{safe(s.lane)}</span>
                {` ${STOP_WORDS[s.outcome] ?? safe(s.outcome)}`}
                {s.detail === "" ? null : <span className="loomwright-quiet">{` — ${safe(s.detail)}`}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The Queue tab's lanes section: nothing while no kernel-started parallel run exists in this checkout. */
export function LaneRuns({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const { read, reload } = usePolledRead(`lanes:${workspace}`, () => readLanes(api, workspace), (body) => body.runs.some((r) => !r.settled), pollMs);
  const runs = read.lastOk?.runs ?? [];
  if (runs.length === 0 && (read.latest === undefined || read.latest.kind === "ok")) return null;
  return (
    <section className="loomwright-group" aria-label="Parallel lanes" data-testid="loomwright-lane-runs">
      <h3 className="loomwright-label">Parallel lanes</h3>
      {read.latest !== undefined && read.latest.kind !== "ok" ? <Note testId="loomwright-lanes-stale">{`The lanes can't be read: ${replyProblem("GET …/lanes", read.latest)}.`}</Note> : null}
      {runs.map((run) => (
        <LaneRunCard key={run.lane_run} api={api} workspace={workspace} run={run} onChanged={reload} />
      ))}
    </section>
  );
}
