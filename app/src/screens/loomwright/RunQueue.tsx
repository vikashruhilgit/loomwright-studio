// lq5: the project's Queue tab. One place to start, line up and steer this project's `/automate` runs:
//
//   Start      the same plan list as the Automate runs tab's Backlogs section (same filter and counts): plan docs with
//              work still to do by default. Folder backlogs always wait behind "Show all", even with pending work
//              (Start takes a plan doc only), and so do settled plan docs; the toggle counts each kind it hides
//              (`splitBacklogs`). Searchable, each row with Start (`PageStart.tsx`): the cockpit's
//              `automate` start with exactly `{args: ["--backlog", <path>]}` (lq2, D56), never a free-text args box.
//              The kernel keeps the action's owner-set mode: Manual only shows the command, Ask raises an approval
//              card, Auto queues the Manager's run. Start is off, with the reason, while the project has no Manager.
//   Pause all  the owner's `POST /pause` / `/unpause` (the menu bar's same routes); queued runs keep their place.
//   Queue      this checkout's view of `GET /automate/run-queue` (lq1, D55): first any parked run that holds the
//              checkout (it blocks the queue until the owner acts), then the running session, then the queued runs in
//              the owner's order with Move up / Move down / Run next / Remove, each with why it waits and the
//              Manager's "run next" suggestion beside it (lq3, read only; accepting it is the owner's Run next).
//   Parked     this checkout's paused runs from `GET /automate/paused-runs`, each the Tasks board's own card
//              (`ParkedRunCard`): Resume, Reply to its last message, Retire, or why it can't. 2026-12-11: a run whose
//              plan row is on show is shown in that row instead (`PlanRunStatus.tsx`: running, parked or stranded, with
//              its wave progress, Resume and reply), and its card moves under the row's Details.
//
// Every write is an owner route the kernel refuses to a kernel-started session (invariant 3); nothing here decides
// policy. Run-file, kernel and model text renders as React text only. Positions are the kernel's, across every
// checkout, so the tab also says how many runs other projects have queued.
import { useCallback, useState } from "react";
import type { ApiResult, LaneRunView, ManagerSuggestion, PausedRunView, QueuedRunView, RosterEntry, RunQueueResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { ParkedRunCard, parkedRunKey, readPausedRuns, replyToRun, resumePausedRun, retirePausedRun } from "../tasks/ParkedRunCard";
import { avatarAgent } from "../tasks/TasksViews";
import { type Reply } from "../schedules/model";
import { BacklogsSection } from "./AutomateRunsTab";
import type { PlanRunsContext } from "./AutomateRunsTab";
import { moveQueuedRun, readAutomateRuns, readLanes, readManagerAnswers, readRunQueue, readStatus, removeQueuedRun, replyProblem, send, setPaused, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { LaneRuns } from "./LaneRuns";
import { useStartContext, waitingWords } from "./PageStart";
import { Note } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { workspaceLink } from "./route";

/**
 * The Start section: the Backlogs list with its own search box, each plan with Start, or (2026-12-11) what its
 * unfinished run is doing (`runs`, `planRun.ts`). `?plan=` opens it searched for that plan.
 */
function StartRun({ api, workspace, data, args, pollMs, queue, runs, onStarted }: TabProps & { readonly queue: RunQueueResponse | undefined; readonly runs: PlanRunsContext; readonly onStarted: () => void }) {
  const plans = usePolledRead(`plans:${workspace}`, () => readAutomateRuns(api, workspace, 0, 1), () => false, pollMs);
  const ctx = useStartContext(api, workspace, data, pollMs);
  const [query, setQuery] = useState(args.plan ?? "");
  const page = plans.read.lastOk;
  return (
    <section className="loomwright-group loomwright-queue-start" aria-label="Start a run" data-testid="loomwright-queue-start">
      <h3 className="loomwright-label">Start a run</h3>
      <div className="loomwright-search">
        <TextField
          variant="search"
          label="Search plans"
          placeholder="Search plans by name or item"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
          }}
          maxLength={200}
          data-testid="loomwright-queue-plan-search"
        />
      </div>
      {page === undefined ? (
        <Note testId="loomwright-queue-plans-state">
          {plans.read.latest === undefined || plans.read.latest.kind === "ok" ? "Reading the plan docs…" : `The plan docs can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs", plans.read.latest)}.`}
        </Note>
      ) : (
        <BacklogsSection workspace={workspace} plans={page.plans} board={data.bodies.backlog} query={query} start={{ ...ctx, ...(queue === undefined ? {} : { queue }), onStarted }} runs={runs} />
      )}
    </section>
  );
}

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

function QueuedRow({ api, run, last, suggestion, roster, onChanged }: { readonly api: StudioBridge; readonly run: QueuedRunView; readonly last: number; readonly suggestion: ManagerSuggestion | undefined; readonly roster: readonly RosterEntry[]; readonly onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (call: () => Promise<Reply<unknown>>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await call();
    setBusy(false);
    setConfirm(false);
    if (reply.kind === "refused") setProblem(reply.error === "starting" ? "It is starting now, so it can't be removed." : reply.error === "not_queued" ? "It is no longer queued." : safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("run queue", reply));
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
        {problem === null ? null : (
          <span className="loomwright-problem loomwright-item-evidence" role="alert" data-testid="loomwright-queue-problem">
            {problem}
          </span>
        )}
      </span>
      <span className="loomwright-queue-actions">
        <Button size="row" variant="ghost" disabled={busy || run.position <= 1} onClick={() => void act(() => moveQueuedRun(api, run.queue_id, run.position - 1))} aria-label={`Move ${what} up`} data-testid="loomwright-queue-up">
          Move up
        </Button>
        <Button size="row" variant="ghost" disabled={busy || run.position >= last} onClick={() => void act(() => moveQueuedRun(api, run.queue_id, run.position + 1))} aria-label={`Move ${what} down`} data-testid="loomwright-queue-down">
          Move down
        </Button>
        <Button size="row" variant={suggestion === undefined ? "ghost" : "secondary"} disabled={busy || run.position === 1} onClick={() => void act(() => moveQueuedRun(api, run.queue_id, 1))} data-testid="loomwright-queue-next">
          Run next
        </Button>
        {confirm ? (
          <>
            <Button size="row" variant="danger" loading={busy} onClick={() => void act(() => removeQueuedRun(api, run.queue_id))} data-testid="loomwright-queue-remove-yes">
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
  const [pauseProblem, setPauseProblem] = useState<string | null>(null);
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
    if (reply.kind !== "ok") setPauseProblem(reply.kind === "refused" ? safe(reply.message ?? reply.error) : replyProblem("pause", reply));
    reload();
  };
  const onRun = async (result: Promise<ApiResult<unknown>>): Promise<ApiResult<unknown>> => {
    const r = await result;
    reload();
    return r;
  };
  const limit = queue?.limit;
  // 2026-12-11: the runs a visible plan row shows carry their Resume, reply and Retire there, so their separate
  // parked card is dropped below; one whose row is filtered out keeps its card.
  const [inRows, setInRows] = useState<readonly string[]>([]);
  const onShown = useCallback((ids: readonly string[]) => setInRows((prev) => (prev.join("\n") === ids.join("\n") ? prev : ids)), []);
  const runs: PlanRunsContext = {
    reads: { paused: parked, lanes: view?.lanes ?? [], running: here?.running ?? null, known: view !== undefined && view.parked.ok },
    calls: {
      onResume: (r) => onRun(resumePausedRun(api, r)),
      onReply: (r, text) => onRun(replyToRun(api, r, text)),
      onRetire: (r) => onRun(retirePausedRun(api, r)),
      agentOf: (id) => avatarAgent(id, roster),
    },
    onShown,
  };
  const cards = parked.filter((r) => !inRows.includes(r.run_id));

  return (
    <div className="loomwright-area" data-testid="loomwright-queue">
      <StartRun {...props} queue={queue} runs={runs} onStarted={reload} />
      <LaneRuns api={api} workspace={workspace} pollMs={pollMs} />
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
        {pauseProblem === null ? null : (
          <p className="loomwright-problem" role="alert">
            {pauseProblem}
          </p>
        )}
        {view === undefined ? (
          <Note testId="loomwright-queue-state">{read.latest === undefined || read.latest.kind === "ok" ? "Reading the run queue…" : `The run queue can't be read: ${replyProblem("GET /automate/run-queue", read.latest)}.`}</Note>
        ) : (
          <>
            {read.latest !== undefined && read.latest.kind !== "ok" ? <Note testId="loomwright-queue-stale">{`The last read failed (${replyProblem("GET /automate/run-queue", read.latest)}); this is the earlier good one.`}</Note> : null}
            <p className="loomwright-quiet" data-testid="loomwright-queue-limit">
              {limit === undefined ? "" : limit.state === "set" ? `Runs at once across projects: ${limit.runs_at_once}.` : limit.state === "invalid" ? "The run limit file can't be read: one run at a time." : "Runs at once across projects: not set, so one at a time."}{" "}
              <a href={workspaceLink(workspace, "run-settings")} className="loomwright-link">
                Change it in Run settings
              </a>
            </p>
            {(here?.blocked_by ?? []).length === 0 ? null : (
              <div data-testid="loomwright-queue-blocked">
                <p className="loomwright-problem">A parked run holds this checkout, so no queued run starts until you Resume, Reply, Retire or merge it.</p>
                {(here?.blocked_by ?? []).map((b) => (cards.some((r) => r.run_id === b.run_id) || inRows.includes(b.run_id) ? null : (
                  <p key={b.run_id} className="loomwright-item" data-testid="loomwright-queue-blocker">
                    <span className="loomwright-mono">{safe(b.run_id)}</span>
                    {` ${b.stranded ? "stranded" : "parked"}${b.reason === null ? "" : `: ${safe(b.reason)}`}`}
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
