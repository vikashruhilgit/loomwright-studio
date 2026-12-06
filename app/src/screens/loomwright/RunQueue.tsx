// lq5: the project's Queue tab. One place to start, line up and steer this project's `/automate` runs:
//
//   Start      a picker of this checkout's listed plan docs (never a free-text args box), sent as the cockpit's
//              `automate` start `{args: ["--backlog", <path>]}` (lq2, D56). The kernel keeps the action's owner-set
//              mode: Manual shows its step, Ask raises an approval card, Auto queues the Manager's run. Start is off,
//              with the reason, while the project has no Manager.
//   Pause all  the owner's `POST /pause` / `/unpause` (the menu bar's same routes); queued runs keep their place.
//   Queue      this checkout's view of `GET /automate/run-queue` (lq1, D55): first any parked run that holds the
//              checkout (it blocks the queue until the owner acts), then the running session, then the queued runs in
//              the owner's order with Move up / Move down / Run next / Remove, each with why it waits and the
//              Manager's "run next" suggestion beside it (lq3, read only; accepting it is the owner's Run next).
//   Parked     this checkout's paused runs from `GET /automate/paused-runs`, each the Tasks board's own card
//              (`ParkedRunCard`): Resume, Reply to its last message, Retire, or why it can't.
//
// Every write is an owner route the kernel refuses to a kernel-started session (invariant 3); nothing here decides
// policy. Run-file, kernel and model text renders as React text only. Positions are the kernel's, across every
// checkout, so the tab also says how many runs other projects have queued.
import { useState } from "react";
import type { ApiResult, ManagerSuggestion, PausedRunView, QueuedRunView, RosterEntry, RunQueueResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { ParkedRunCard, parkedRunKey, readPausedRuns, replyToRun, resumePausedRun, retirePausedRun } from "../tasks/ParkedRunCard";
import { avatarAgent } from "../tasks/TasksViews";
import { type Reply } from "../schedules/model";
import {
  moveQueuedRun,
  readAutomateRuns,
  readManager,
  readManagerAnswers,
  readRunQueue,
  readStatus,
  removeQueuedRun,
  replyProblem,
  send,
  setPaused,
  startAction,
  usePolledRead,
} from "./cockpit-api";
import { effectiveMode, timeText } from "./model";
import { Note } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { workspaceLink } from "./route";

/** The cockpit action a page start sends (lq2). */
export const PAGE_RUN_ACTION = "automate";

/** A plan doc the kernel will start: one the Automate runs tab lists as this checkout's own plan (`pageRunPlan`). */
export function startablePlans(plans: readonly { readonly kind: string; readonly origin: string; readonly path: string; readonly title: string }[]): { readonly path: string; readonly label: string }[] {
  return plans
    .filter((p) => p.kind === "plan" && p.origin === "checkout")
    .map((p) => {
      const name = p.path.slice(p.path.lastIndexOf("/") + 1);
      return { path: p.path, label: p.title === "" ? safe(name) : `${safe(p.title)} (${safe(name)})` };
    });
}

/** A page start's refusal in the owner's words; an unknown code is shown escaped, never guessed. */
const START_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  no_manager_assigned: "This project has no Manager yet. Page runs are the Manager's runs: assign one first.",
  workspace_no_repo: "This folder has no GitHub repo, so a run started here could not open its PR.",
  invalid_backlog: "That plan doc is no longer one of this project's listed plans. Pick it again.",
  invalid_input: "The kernel refused the start's shape.",
  kill_switch_engaged: "Studio is stopped. Resume it first.",
  merge_refused: "The kernel never starts a merge from the page.",
  force_unlock_refused: "The kernel never forces Loomwright's run lock.",
});

export function startRefusalText(error: string, message: string | undefined): string {
  return START_REFUSALS[error] ?? `The kernel refused the start (${safe(error)})${message === undefined ? "" : `: ${safe(message)}`}.`;
}

/** What a Start answered, as the tab shows it. */
export type StartShown =
  | { readonly kind: "manual"; readonly text: string }
  | { readonly kind: "ask"; readonly approval: number | null }
  | { readonly kind: "queued"; readonly queueId: number | null; readonly text: string }
  | { readonly kind: "problem"; readonly text: string };

/** The queue id in a page start's outcome (`queued: run queue <id>, <manager>'s run`), or null. */
export function queuedIdOf(outcome: string | null): number | null {
  const m = /run queue (\d+)/.exec(outcome ?? "");
  return m === null ? null : Number(m[1]);
}

/** Where a queued run stands for the owner: its position, or that it already left the queue. */
export function queuedWords(shown: Extract<StartShown, { kind: "queued" }>, queue: RunQueueResponse | undefined): string {
  if (shown.queueId === null) return shown.text;
  const row = queue?.queued.find((q) => q.queue_id === shown.queueId);
  if (row === undefined) return "Queued; it has left the queue (started or removed). See Running and Automate runs.";
  return `Queued at position ${row.position}${row.waiting === null ? "." : `: ${waitingWords(row.waiting)}`}`;
}

/** Why a queued run waits, in words: the kernel's line without its `run_queued:` code. */
export function waitingWords(waiting: string | null): string {
  if (waiting === null) return "Waiting its turn.";
  const text = waiting.replace(/^run_queued:\s*/, "");
  return `Waiting: ${safe(text)}`;
}

const MODE_LINE: Readonly<Record<string, string>> = Object.freeze({
  manual: "Automate is Manual here: Start shows the step and nothing runs. Change it in Actions.",
  ask: "Automate is Ask here: each Start waits for your approval card, then queues.",
  auto: "Automate is Auto here: Start queues the Manager's run at once.",
});

function StartRun({ api, workspace, data, args, pollMs, queue, onStarted }: TabProps & { readonly queue: RunQueueResponse | undefined; readonly onStarted: () => void }) {
  const plans = usePolledRead(`plans:${workspace}`, () => readAutomateRuns(api, workspace, 0, 1), () => false, pollMs);
  const manager = usePolledRead(`queue-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const [picked, setPicked] = useState<string | null>(args.plan ?? null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState<StartShown | null>(null);
  const entry = data.actions.find((a) => a.name === PAGE_RUN_ACTION);
  const listed = plans.read.lastOk === undefined ? undefined : startablePlans(plans.read.lastOk.plans);
  const choice = listed?.find((p) => p.path === picked) ?? listed?.[0];
  const assigned = manager.read.lastOk?.manager ?? null;

  let why: string | null = null;
  if (entry === undefined) why = "This project's Loomwright install lists no /automate command.";
  else if (manager.read.lastOk === undefined) why = manager.read.latest === undefined || manager.read.latest.kind === "ok" ? "Reading the Manager…" : `The Manager can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager", manager.read.latest)}.`;
  else if (assigned === null) why = "Assign a Manager first (Run settings): a page run is the Manager's run.";
  else if (listed === undefined) why = plans.read.latest === undefined || plans.read.latest.kind === "ok" ? "Reading the plan docs…" : `The plan docs can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs", plans.read.latest)}.`;
  else if (listed.length === 0) why = "No plan doc is listed in this checkout (a _BACKLOG*.md under .supervisor/requirements/).";

  const start = async (): Promise<void> => {
    if (choice === undefined) return;
    setBusy(true);
    setShown(null);
    const reply = await startAction(api, workspace, PAGE_RUN_ACTION, { args: ["--backlog", choice.path] });
    setBusy(false);
    if (reply.kind === "refused") setShown({ kind: "problem", text: startRefusalText(reply.error, reply.message) });
    else if (reply.kind !== "ok") setShown({ kind: "problem", text: `Nothing started: ${replyProblem("POST …/actions/automate/start", reply)}.` });
    else if (reply.body.mode === "manual") setShown({ kind: "manual", text: safe(reply.body.step) });
    else if (reply.body.run.status === "awaiting_approval") setShown({ kind: "ask", approval: reply.body.run.approval_id });
    else if (reply.body.run.status === "done") setShown({ kind: "queued", queueId: queuedIdOf(reply.body.run.outcome), text: safe(reply.body.run.outcome ?? "Queued.") });
    else setShown({ kind: "problem", text: `The start ended ${safe(reply.body.run.status)}${reply.body.run.outcome === null ? "" : `: ${safe(reply.body.run.outcome)}`}.` });
    onStarted();
  };

  return (
    <section className="loomwright-group loomwright-queue-start" aria-label="Start a run" data-testid="loomwright-queue-start">
      <h3 className="loomwright-label">Start a run</h3>
      {entry === undefined ? null : <p className="loomwright-quiet" data-testid="loomwright-queue-mode">{MODE_LINE[effectiveMode(entry)] ?? ""}</p>}
      <div className="loomwright-queue-start-row">
        <SelectField
          label="Plan doc"
          value={choice?.path ?? ""}
          disabled={listed === undefined || listed.length === 0 || busy}
          onChange={(e) => setPicked(e.target.value)}
          data-testid="loomwright-queue-plan"
        >
          {(listed ?? []).map((p) => (
            <option key={p.path} value={p.path}>
              {p.label}
            </option>
          ))}
        </SelectField>
        <Button size="row" variant="primary" loading={busy} disabled={why !== null || choice === undefined} onClick={() => void start()} data-testid="loomwright-queue-start-button">
          Start
        </Button>
      </div>
      {why === null ? null : <Note testId="loomwright-queue-start-why">{why}</Note>}
      {shown === null ? null : (
        <p className={shown.kind === "problem" ? "loomwright-problem" : "loomwright-note"} role="status" data-testid="loomwright-queue-start-outcome" data-kind={shown.kind}>
          {shown.kind === "manual" ? `Nothing ran (Manual): ${shown.text}` : null}
          {shown.kind === "ask" ? (
            shown.approval === null ? (
              "Waiting on your approval card."
            ) : (
              <a href={`#/approvals/${shown.approval}`} data-testid="loomwright-queue-start-approval">{`Waiting on your approval (#${shown.approval}); once approved it queues here.`}</a>
            )
          ) : null}
          {shown.kind === "queued" ? queuedWords(shown, queue) : null}
          {shown.kind === "problem" ? shown.text : null}
        </p>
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
}

async function readQueueView(api: StudioBridge, workspace: number): Promise<Reply<QueueRead>> {
  const [queue, parked, status, roster, answers] = await Promise.all([
    readRunQueue(api),
    readPausedRuns(api),
    readStatus(api),
    send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }),
    readManagerAnswers(api, workspace),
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

  return (
    <div className="loomwright-area" data-testid="loomwright-queue">
      <StartRun {...props} queue={queue} onStarted={reload} />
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
                <p className="loomwright-problem">A parked run holds this checkout, so nothing below starts until you Resume, Reply, Retire or merge it.</p>
                {(here?.blocked_by ?? []).map((b) => (parked.some((r) => r.run_id === b.run_id) ? null : (
                  <p key={b.run_id} className="loomwright-item" data-testid="loomwright-queue-blocker">
                    <span className="loomwright-mono">{safe(b.run_id)}</span>
                    {` ${b.stranded ? "stranded" : "parked"}${b.reason === null ? "" : `: ${safe(b.reason)}`}`}
                  </p>
                )))}
              </div>
            )}
            {parked.length === 0 ? null : (
              <div className="loomwright-queue-parked" aria-label="Parked runs" data-testid="loomwright-queue-parked">
                {parked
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
