// lq5: the project's Queue tab. 2026-12-11 (owner): the Queue is the live or parked run's own queue; Start and the
// list of every run live on the Runs tab, so the two no longer list the same backlogs.
//
//   Runs       this checkout's live or parked runs (`QueueRuns.tsx`): each run's state and Resume in its head (#429's
//              `PlanRunHead`/`PlanRunBody`: running, parked or stranded, its wave progress, the reply box), then its
//              items as Done, In progress, Next and Parked, each with its lane and PRs.
//   Lanes      a parallel run's lanes and their pending questions, answered here (`LaneRuns.tsx`); a question with a
//              kernel-held card on a run shown as a card above is answered on that card instead, so the tab has one
//              control per question.
//   Pause all  the owner's `POST /pause` / `/unpause` (the menu bar's same routes); queued runs keep their place.
//   Queue      this checkout's view of `GET /automate/run-queue` (lq1, D55): first any parked run that holds the
//              checkout (it blocks the queue until the owner acts), then the running session, then the queued runs in
//              the owner's order with Move up / Move down / Run next / Remove, each with why it waits and the
//              Manager's "run next" suggestion beside it (lq3, read only; accepting it is the owner's Run next).
//   Parked     this checkout's paused runs from `GET /automate/paused-runs` that no run card above shows, each the
//              Tasks board's own card (`ParkedRunCard`): Resume, Reply to its last message, Retire, or why it can't.
//
// Every write is an owner route the kernel refuses to a kernel-started session (invariant 3); nothing here decides
// policy. Run-file, kernel and model text renders as React text only. Positions are the kernel's, across every
// checkout, so the tab also says how many runs other projects have queued.
import { useCallback, useState } from "react";
import type { ApiResult, LaneRunView, ManagerSuggestion, PausedRunView, QueuedRunView, RosterEntry, RunQueueResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { ParkedRunCard, parkedRunKey, readPausedRuns, replyToRun, resumePausedRun, retirePausedRun } from "../tasks/ParkedRunCard";
import { avatarAgent } from "../tasks/TasksViews";
import { type Reply, replyFailed } from "../schedules/model";
import { moveQueuedRun, readLanes, readManagerAnswers, readRunQueue, readStatus, removeQueuedRun, send, setPaused, usePolledRead } from "./cockpit-api";
import { plainPause } from "./held-elsewhere";
import { timeText } from "./model";
import { LaneRuns } from "./LaneRuns";
import { waitingWords } from "./PageStart";
import type { PlanRunCalls } from "./PlanRunStatus";
import type { PlanRunReads } from "./planRun";
import { QueueRuns } from "./QueueRuns";
import { Note, ReadNote } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { RUN_LIMIT_LINK, runLimitLine } from "./RunLimit";
import { ClippedValue, CopyButton } from "../../components/CopyValue/CopyValue";
import { FailureText } from "../../components/Failure/Failure";
import type { FailedStep, Failure } from "../../components/Failure/failure-model";
import { Unreadable } from "./reads";

/** One read of everything the queue view shows: the queue, the parked runs, whether work is paused, the roster and the Manager's suggestions. */
interface QueueRead {
  readonly queue: Reply<RunQueueResponse>;
  readonly parked: ApiResult<{ readonly runs: readonly PausedRunView[] }>;
  readonly paused: boolean | null;
  readonly roster: readonly RosterEntry[];
  readonly suggestions: readonly ManagerSuggestion[];
  /** The workspace's kernel-started parallel runs (`GET …/lanes`), for the plan rows; `[]` when unread. */
  readonly lanes: readonly LaneRunView[];
}

async function readQueueView(api: StudioBridge, workspace: number): Promise<Reply<QueueRead>> {
  const [queue, parked, status, roster, answers, lanes] = await Promise.all([
    readRunQueue(api),
    readPausedRuns(api),
    readStatus(api),
    send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }),
    readManagerAnswers(api, workspace),
    readLanes(api, workspace),
  ]);
  if (queue.kind !== "ok") return queue;
  return {
    kind: "ok",
    status: 200,
    body: {
      queue,
      parked,
      paused: status.kind === "ok" ? status.body.paused === true : null,
      roster: roster.kind === "ok" ? roster.body.agents : [],
      suggestions: answers.kind === "ok" ? (answers.body.suggestions ?? []) : [],
      lanes: lanes.kind === "ok" ? lanes.body.runs : [],
    },
  };
}

const MOVE = { action: "Move a queued run", request: "POST /automate/run-queue/:queue_id/move", undone: "nothing was moved" } as const;
const REMOVE = { action: "Remove a queued run", request: "POST /automate/run-queue/:queue_id/remove", undone: "nothing was removed" } as const;

function QueuedRow({ api, run, last, suggestion, roster, onChanged }: { readonly api: StudioBridge; readonly run: QueuedRunView; readonly last: number; readonly suggestion: ManagerSuggestion | undefined; readonly roster: readonly RosterEntry[]; readonly onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const act = async (step: Pick<FailedStep, "action" | "request" | "undone">, call: () => Promise<Reply<unknown>>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await call();
    setBusy(false);
    setConfirm(false);
    if (reply.kind !== "ok") {
      const refused = (code: string): string | undefined => (code === "starting" ? "It is starting now, so it can't be removed." : code === "not_queued" ? "It is no longer queued." : undefined);
      setProblem(replyFailed(reply, { ...step, check: "Look at the queue before you press it again.", refused }));
    }
    onChanged();
  };
  const name = avatarAgent(run.agent, roster).name;
  const what = run.kind === "resume" ? `Resume ${safe(run.run_id ?? "a run")}` : run.backlog === null ? "A run" : safe(run.backlog.slice(run.backlog.lastIndexOf("/") + 1));
  return (
    <li className="loomwright-item loomwright-queue-row" data-testid="loomwright-queue-run" data-queue={run.queue_id} data-position={run.position}>
      <span className="loomwright-queue-pos" aria-label={`Position ${run.position}`}>
        {run.position}
      </span>
      <span className="loomwright-queue-text">
        <span>{what}</span>
        <span className="loomwright-quiet">{` · ${name}'s run · queued ${timeText(run.enqueued_at)}`}</span>
        <span className="loomwright-item-evidence loomwright-quiet" data-testid="loomwright-queue-waiting">
          {waitingWords(run.waiting)}
        </span>
        {suggestion === undefined ? null : (
          <span className="loomwright-item-evidence" data-testid="loomwright-queue-suggestion">
            <Badge tone="accent">Suggested next</Badge>
            {` ${avatarAgent(suggestion.by, roster).name}: ${safe(suggestion.reason)}`}
          </span>
        )}
        <FailureText failure={problem} className="loomwright-problem loomwright-item-evidence" testId="loomwright-queue-problem" />
      </span>
      <span className="loomwright-queue-actions">
        <Button size="row" variant="ghost" disabled={busy || run.position <= 1} onClick={() => void act(MOVE, () => moveQueuedRun(api, run.queue_id, run.position - 1))} aria-label={`Move ${what} up`} data-testid="loomwright-queue-up">
          Move up
        </Button>
        <Button size="row" variant="ghost" disabled={busy || run.position >= last} onClick={() => void act(MOVE, () => moveQueuedRun(api, run.queue_id, run.position + 1))} aria-label={`Move ${what} down`} data-testid="loomwright-queue-down">
          Move down
        </Button>
        <Button size="row" variant={suggestion === undefined ? "ghost" : "secondary"} disabled={busy || run.position === 1} onClick={() => void act(MOVE, () => moveQueuedRun(api, run.queue_id, 1))} data-testid="loomwright-queue-next">
          Run next
        </Button>
        {confirm ? (
          <>
            <Button size="row" variant="danger" loading={busy} onClick={() => void act(REMOVE, () => removeQueuedRun(api, run.queue_id))} data-testid="loomwright-queue-remove-yes">
              Remove it
            </Button>
            <Button size="row" variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>
              Keep it
            </Button>
          </>
        ) : (
          <Button size="row" variant="ghost" disabled={busy} onClick={() => setConfirm(true)} data-testid="loomwright-queue-remove">
            Remove
          </Button>
        )}
      </span>
    </li>
  );
}

export function RunQueueTab(props: TabProps) {
  const { api, workspace, data, pollMs } = props;
  const { read, reload } = usePolledRead(
    `queue:${workspace}`,
    () => readQueueView(api, workspace),
    // Read again while anything here can change without the owner: a queued, running or parked run.
    (body) => body.queue.kind !== "ok" || body.queue.body.queued.length > 0 || body.queue.body.running.length > 0 || (body.parked.ok && body.parked.body.runs.length > 0),
    pollMs,
  );
  const [pausing, setPausing] = useState(false);
  const [pauseProblem, setPauseProblem] = useState<Failure | null>(null);
  const view = read.lastOk;
  const queue = view?.queue.kind === "ok" ? view.queue.body : undefined;
  const checkout = data.path;
  const here = queue?.checkouts.find((c) => c.checkout === checkout);
  const mine = (queue?.queued ?? []).filter((q) => q.checkout === checkout).sort((a, b) => a.position - b.position);
  const others = (queue?.queued.length ?? 0) - mine.length;
  const last = queue?.queued.reduce((m, q) => Math.max(m, q.position), 0) ?? 0;
  const parked = view !== undefined && view.parked.ok ? view.parked.body.runs.filter((r) => r.checkout === checkout) : [];
  const blocking = new Set((here?.blocked_by ?? []).map((b) => b.run_id));
  const roster = view?.roster ?? [];
  const suggestionFor = (id: number): ManagerSuggestion | undefined => view?.suggestions.find((s) => s.queue_id === id);

  const togglePause = async (): Promise<void> => {
    if (view === undefined || view.paused === null) return;
    setPausing(true);
    setPauseProblem(null);
    const reply = await setPaused(api, !view.paused);
    setPausing(false);
    if (reply.kind !== "ok") setPauseProblem(replyFailed(reply, { action: view.paused ? "Unpause all work" : "Pause all work", request: view.paused ? "POST /unpause" : "POST /pause", undone: "nothing was changed", check: "Look at the queue before you press it again." }));
    reload();
  };
  const onRun = async (result: Promise<ApiResult<unknown>>): Promise<ApiResult<unknown>> => {
    const r = await result;
    reload();
    return r;
  };
  const limit = queue?.limit;
  // 2026-12-11: the runs a run card shows carry their Resume, reply and Retire there, so their separate parked card is
  // dropped below; one with no card keeps its card.
  const [inRows, setInRows] = useState<readonly string[]>([]);
  const onShown = useCallback((ids: readonly string[]) => setInRows((prev) => (prev.join("\n") === ids.join("\n") ? prev : ids)), []);
  const reads: PlanRunReads = { paused: parked, lanes: view?.lanes ?? [], running: here?.running ?? null, known: view !== undefined && view.parked.ok };
  const calls: PlanRunCalls = {
    onResume: (r) => onRun(resumePausedRun(api, r)),
    onReply: (r, text) => onRun(replyToRun(api, r, text)),
    onRetire: (r) => onRun(retirePausedRun(api, r)),
    agentOf: (id) => avatarAgent(id, roster),
  };
  const cards = parked.filter((r) => !inRows.includes(r.run_id));

  return (
    <div className="loomwright-area" data-testid="loomwright-queue">
      <QueueRuns api={api} workspace={workspace} pollMs={pollMs} reads={reads} calls={calls} onShown={onShown} />
      <LaneRuns api={api} workspace={workspace} pollMs={pollMs} onCard={inRows} />
      <section className="loomwright-group" aria-label="Run queue" data-testid="loomwright-queue-view">
        <div className="loomwright-bar loomwright-queue-head">
          <h3 className="loomwright-label">Queue</h3>
          {view === undefined || view.paused === null ? null : (
            <Button size="row" variant={view.paused ? "primary" : "secondary"} loading={pausing} onClick={() => void togglePause()} data-testid="loomwright-queue-pause">
              {view.paused ? "Unpause" : "Pause all"}
            </Button>
          )}
        </div>
        {view?.paused === true ? <Note testId="loomwright-queue-paused">New work is paused: queued runs keep their place and start once you unpause.</Note> : null}
        <FailureText failure={pauseProblem} className="loomwright-problem" />
        {view === undefined ? (
          <ReadNote testId="loomwright-queue-state" latest={read.latest} reading="Reading the run queue…" failed="The run queue can't be read" route="GET /automate/run-queue" shape="rows" count={3} onRetry={reload} />
        ) : (
          <>
            {read.latest !== undefined && read.latest.kind !== "ok" ? <Unreadable latest={read.latest} route="GET /automate/run-queue">{(why) => <Note testId="loomwright-queue-stale">{`The last read failed (${why}); this is the earlier good one.`}</Note>}</Unreadable> : null}
            <p className="loomwright-quiet" data-testid="loomwright-queue-limit">
              {limit === undefined ? "" : `${runLimitLine(limit)} `}
              <a href={RUN_LIMIT_LINK} className="loomwright-link" data-testid="loomwright-queue-limit-link">
                Change it on the Loomwright page
              </a>
            </p>
            {(here?.blocked_by ?? []).length === 0 ? null : (
              <div data-testid="loomwright-queue-blocked">
                <p className="loomwright-problem">A parked run holds this checkout, so no queued run starts until you Resume, Reply, Retire or merge it.</p>
                {(here?.blocked_by ?? []).map((b) => (cards.some((r) => r.run_id === b.run_id) || inRows.includes(b.run_id) ? null : (
                  <p key={b.run_id} className="loomwright-item" data-testid="loomwright-queue-blocker">
                    <ClippedValue value={safe(b.run_id)} what="run id" mono />
                    {` ${b.stranded ? "stranded" : "parked"}${b.reason === null ? "" : `: ${safe(plainPause(b.reason))}`}`}
                  </p>
                )))}
              </div>
            )}
            {cards.length === 0 ? null : (
              <div className="loomwright-queue-parked" aria-label="Parked runs" data-testid="loomwright-queue-parked">
                {cards
                  .slice()
                  .sort((a, b) => Number(blocking.has(b.run_id)) - Number(blocking.has(a.run_id)))
                  .map((run) => (
                    <div key={parkedRunKey(run)} data-testid="loomwright-queue-parked-run" data-run={run.run_id} data-blocking={blocking.has(run.run_id) ? "true" : undefined}>
                      {blocking.has(run.run_id) ? <Badge tone="danger">Blocks the queue</Badge> : null}
                      <ParkedRunCard
                        run={run}
                        agent={avatarAgent(run.agent, roster)}
                        offline={false}
                        onResume={(r) => onRun(resumePausedRun(api, r))}
                        onReply={(r, text) => onRun(replyToRun(api, r, text))}
                        onRetire={(r) => onRun(retirePausedRun(api, r))}
                      />
                    </div>
                  ))}
              </div>
            )}
            {here?.running === null || here === undefined ? null : (
              <p className="loomwright-item" data-testid="loomwright-queue-running">
                <Badge tone="accent">Running</Badge>
                {` ${avatarAgent(here.running.agent, roster).name}'s run, `}
                <a href="#/sessions" className="loomwright-link">{`session ${here.running.session_id} in Sessions`}</a>
                <CopyButton value={String(here.running.session_id)} what="session id" />
              </p>
            )}
            {mine.length === 0 ? (
              <Note testId="loomwright-queue-empty">{`Nothing is queued in this project.${others > 0 ? ` ${others} ${others === 1 ? "run is" : "runs are"} queued in other projects.` : ""}`}</Note>
            ) : (
              <>
                {here?.busy === null || here === undefined ? null : <p className="loomwright-quiet" data-testid="loomwright-queue-busy">{`Next one waits because: ${safe(here.busy)}`}</p>}
                <ol className="loomwright-items" aria-label="Queued runs" data-testid="loomwright-queue-list">
                  {mine.map((run) => (
                    <QueuedRow key={run.queue_id} api={api} run={run} last={last} suggestion={suggestionFor(run.queue_id)} roster={roster} onChanged={reload} />
                  ))}
                </ol>
                {others > 0 ? <Note testId="loomwright-queue-others">{`Positions count every project's queue: ${others} more ${others === 1 ? "run is" : "runs are"} queued in other projects.`}</Note> : null}
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
