// D135, D187, D193: the Loomwright project's Requirements tab, the first and default one. Every requirement item once,
// in one of five groups behind one quick filter (`requirement-groups.ts`): To do (opens first), Drafts to decide, Parked,
// Done and abandoned, Plans and notes. The Runs tab reads the same list, so both show the same items and counts. Then the
// owner's conversations with Loomwright's `/product-owner`; `?thread=<id>` opens one (`RequirementThread`).
//
// Studio reads and shows; Loomwright owns the format and the state (invariant 4). With no usable board, each row stands on
// the run files and its own file, and one line says so. Every file name, title and board value is untrusted text, rendered
// as text; a preview is `Markdown`, which never builds a link or sets HTML. "New requirement" and "Discuss" start a
// kernel-owned session in the owner's name (the kernel refuses a session's start); nothing here writes a file or the meta
// branch.
import { type ReactNode, useId, useMemo, useState } from "react";
import type { LoomwrightAutomateRun, LoomwrightBacklogPlan, RequirementFile, RequirementThreadSummary, RequirementsResponse, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import { safe } from "../settings/model";
import { FilterChip } from "../tasks/TasksFilterBar";
import { readAutomateRuns, refreshWorkspace, usePolledRead } from "./cockpit-api";
import { type BacklogView, type StaleRun, agoText, boardRuns, matchesSearch, planView, readBacklog, reportAbsence, reportNamed, searchTerms, staleWords, timeText, uncheckedVersion } from "./model";
import { About, NoMatch, Note } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { type StartContext, useStartContext } from "./PageStart";
import { PickedBar } from "./PickedStart";
import { FoldedBox, ItemBox, type ItemContext, PrLink, TickBox } from "./RequirementItems";
import { MAX_REQUIREMENT_TEXT } from "./RequirementPreview";
import { PickedDrafts } from "./PickedDrafts";
import { RequirementThread } from "./RequirementThread";
import { useOpenedByLink } from "./RunCard";
import { ITEM_GROUPS, type ItemGroup, NOTE_KINDS, type SharedItem, builtQuestion, byFolder, doneOrder, draftCount, draftGroups, folderWords, itemCount, itemMatches, noteKind, placed, runItemOrder, sendable, sharedItems, tickedWithFolder } from "./requirement-groups";
import { NO_FILES } from "./requirement-items";
import { readRequirements, startRequirementThread } from "./requirements-api";
import { useReadSoon, useWaitingCards } from "./waiting-cards";
import { otherRunsOf } from "./other-runs";
import { automateRunLink, threadLink, workspaceLink } from "./route";
import { RunReadsProblem, useRunReads } from "./run-reads";
import { type Run, itemsDone, runName } from "./runs-model";
import "../tasks/tasks.css";
import "./runs.css";
import "./requirements.css";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { readDraft, useDraft, useKept } from "../../shell/navigation";
import { findingDraft } from "./DoingAsk";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { Unreadable } from "./reads";

/** The kernel lists unfinished runs first, so this many name every run an item can be in. */
const RUN_NAMES = 10;

/** A conversation's state in the list, from its last turn and its pending cards. */
export function threadState(t: RequirementThreadSummary, waiting: boolean): { readonly words: string; readonly tone: BadgeTone } {
  if (t.status === "closed") return { words: "Closed", tone: "neutral" };
  if (waiting) return { words: "Waiting on you", tone: "attention" };
  if (t.last_turn === "running") return { words: "Working", tone: "accent" };
  if (t.last_turn === "failed" || t.last_turn === "lost") return { words: "Stopped with a problem", tone: "danger" };
  return { words: "Your turn", tone: "neutral" };
}

/**
 * A plan doc's state line. The board tracks items, never a plan doc, so a plan is counted by its checklist items'
 * board states with the Runs tab's own `planView`: "Plan · 5 of 7 items still to do". Null for any other file,
 * or from a kernel that sends no `plan_items`.
 */
export function planWords(file: RequirementFile, states: ReadonlyMap<string, string>, runs?: ReadonlyMap<string, string>): string | null {
  if (file.plan_items === undefined) return null;
  const n = file.plan_items.length;
  if (n === 0) return "Plan · no checklist items";
  const plan: LoomwrightBacklogPlan = { kind: "plan", path: file.path, origin: file.place === "meta" ? "meta" : "checkout", title: file.title, status: null, index: false, items: file.plan_items, runs: [] };
  const { pending, inRun } = planView(plan, states, runs);
  const items = n === 1 ? "item" : "items";
  // D186: items a running run holds are that run's work: neither still to do nor finished, as the Runs tab says.
  const running = inRun > 0 ? `${inRun} in a running run` : null;
  if (pending === 0) return running === null ? `Plan · nothing left to do (${n} ${items})` : `Plan · ${inRun} of ${n} ${items} in a running run`;
  return `Plan · ${pending} of ${n} ${items} still to do${running === null ? "" : ` · ${running}`}`;
}

/** The New requirement / Discuss form: the owner's words, the brainstorm switch, Start. */
function NewRequirement({ api, workspace, refines, ask, finding, onCancel, onStarted }: { readonly api: StudioBridge; readonly workspace: number; readonly refines: RequirementFile | null; readonly ask?: string; readonly finding?: string; readonly onCancel: () => void; readonly onStarted: (thread: number) => void }) {
  // A question Studio words for the owner (D194, "Check it") is its own draft, apart from a Discuss the owner began.
  const key = `new-requirement:${workspace}:${refines?.path ?? ""}${finding !== undefined ? `:finding:${finding}` : ask === undefined ? "" : ":ask"}`;
  const [text, setText] = useDraft(key, ask ?? "");
  const [brainstorm, setBrainstorm] = useDraft(`${key}:brainstorm`, ask === undefined);
  /** Sent or cancelled: nothing is left half-written. */
  const forget = (): void => {
    setText(ask ?? "");
    setBrainstorm(ask === undefined);
  };
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const textId = useId();
  const start = (): void => {
    const words = text.trim();
    if (words === "" || busy) return;
    setBusy(true);
    setProblem(null);
    void startRequirementThread(api, workspace, { text: words, brainstorm, ...(refines === null ? {} : { refines: refines.path }) }).then((r) => {
      setBusy(false);
      if (r.kind === "ok") {
        forget();
        onStarted(r.body.thread);
      } else setProblem(replyFailed(r, { action: "Start a requirement chat", request: "POST /loomwright/workspaces/:id/requirements/threads", undone: "nothing was started", check: "Look at the list of chats before you start it again." }));
    });
  };
  return (
    <form
      className="lw-req-new"
      aria-label={refines === null ? "New requirement" : `${ask === undefined ? "Discuss" : "Check"} ${refines.title}`}
      data-testid="lw-req-new"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <label htmlFor={textId} className="lw-req-new-label">
        {refines === null ? "What do you need?" : (
          <>
            {ask === undefined ? "What should change in " : "What should the product owner check in "}
            <span className="loomwright-mono">{refines.path}</span>
            {"?"}
          </>
        )}
      </label>
      <textarea
        id={textId}
        className="field-control lw-req-textarea"
        value={text}
        rows={4}
        maxLength={MAX_REQUIREMENT_TEXT}
        placeholder={refines === null ? "Describe the problem or the feature in your own words." : "Say what to add, cut or rethink."}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            start();
          }
          if (e.key === "Escape") {
            forget();
            onCancel();
          }
        }}
        disabled={busy}
        data-testid="lw-req-new-text"
        autoFocus
      />
      <label className="lw-req-check">
        <input type="checkbox" checked={brainstorm} onChange={(e) => setBrainstorm(e.target.checked)} disabled={busy} data-testid="lw-req-brainstorm" />
        <span>
          Brainstorm first <span className="loomwright-mono loomwright-quiet">--brainstorm</span>
        </span>
      </label>
      <p className="lw-req-fine">
        Runs Loomwright's <span className="loomwright-mono">/product-owner</span> in this project on Wright's model and limits. Its questions come back here as cards. Nothing is published until you approve its publish card.
      </p>
      <FailureText failure={problem} className="loomwright-problem" testId="lw-req-new-problem" />
      <div className="lw-req-new-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={text.trim() === ""} kbd="⌘⏎" data-testid="lw-req-start">
          Start the conversation
        </Button>
        <Button variant="ghost" onClick={() => {
            forget();
            onCancel();
          }} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ThreadRow({ workspace, thread, waiting }: { readonly workspace: number; readonly thread: RequirementThreadSummary; readonly waiting: boolean }) {
  const state = threadState(thread, waiting);
  return (
    <li className="lw-req-thread" data-testid="lw-req-thread" data-state={state.words}>
      <a className="lw-req-thread-link" href={threadLink(workspace, thread.id)}>
        <Icon name="chat" className="lw-req-glyph" />
        <span className="lw-req-thread-title">{thread.title}</span>
      </a>
      <Badge tone={state.tone}>{state.words}</Badge>
      <span className="loomwright-quiet lw-req-thread-meta">{`${thread.turns} ${thread.turns === 1 ? "message" : "messages"} · ${timeText(thread.updated_at)}`}</span>
    </li>
  );
}

/** The sessions with a pending card, from the approvals the kernel holds (polled with the list). */
export function waitingSessions(approvals: readonly { readonly status: string; readonly requesting_session: number | null }[] | undefined): ReadonlySet<number> {
  return new Set((approvals ?? []).filter((a) => a.status === "pending" && a.requesting_session !== null).map((a) => a.requesting_session as number));
}

/** Why the board gives no states, in one line, or null when it was read. */
function boardProblem(project: TabProps["data"], view: BacklogView): string | null {
  const absence = reportAbsence(reportNamed(project.reports, "backlog"), project.bodies.backlog, "backlog", uncheckedVersion(project));
  if (absence !== null) return absence;
  return view.kind === "ok" ? null : "This backlog report's shape is not understood, so nothing is shown from it.";
}

function StaleRuns({ runs }: { readonly runs: readonly StaleRun[] }) {
  return (
    <section className="lw-req-section" aria-label="Stale runs">
      <h3 className="lw-req-heading">
        Stale runs
        <span className="lw-req-count">{runs.length}</span>
      </h3>
      {runs.length === 0 ? (
        <Note>No stale runs.</Note>
      ) : (
        <ul className="loomwright-items">
          {runs.map((run, index) => (
            <li key={`${run.runFile}-${index}`} className="loomwright-item" data-testid="loomwright-stale-run">
              <span className="loomwright-item-main">
                <span className="loomwright-mono">{run.runFile}</span>
              </span>
              <span className="loomwright-quiet loomwright-item-evidence">{run.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How old the item list must be before the page says so by itself; until then the age is behind the quiet line. */
const OLD_LIST_S = 12 * 3600;

/** What the page says about the item list it stands on: that it can't be read, that it is an earlier one, or that it is old. */
function ListBand({ api, workspace, data: project, problem, reload }: Pick<TabProps, "api" | "workspace" | "data" | "reload"> & { readonly problem: string | null }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failure | null>(null);
  const report = reportNamed(project.reports, "backlog");
  const stale = project.stale_bodies.backlog === true || report?.stale === true;
  const old = report?.age_seconds != null && report.age_seconds >= OLD_LIST_S;
  if (problem === null && !stale && !old && failed === null) return null;
  const again = (): void => {
    setBusy(true);
    setFailed(null);
    void refreshWorkspace(api, workspace, ["backlog"]).then((r) => {
      setBusy(false);
      if (r.kind !== "ok") setFailed(replyFailed(r, { action: "Read the backlog again", request: "POST /loomwright/workspaces/:id/refresh", undone: "nothing was read", check: "Look at when it was last read before you press it again." }));
      reload();
    });
  };
  return (
    <div className="lw-req-band" data-problem={problem === null && !stale ? undefined : "true"} data-testid="lw-req-band">
      <p>
        {problem !== null ? (
          <>
            <strong>{problem}</strong> Each item stands on its own file and the run files, so one whose PR merged outside a run may still show as to do.
          </>
        ) : stale ? (
          <>
            <strong>{`This is an earlier item list: ${staleWords(report)}.`}</strong> Items finished since then already show as done.
          </>
        ) : (
          <>
            <strong>{`Item states were read ${agoText(report?.age_seconds ?? 0)}${report?.finished_at == null ? "" : `, at ${timeText(report.finished_at)}`}.`}</strong> Items finished since then already show as done, and new files are listed.
          </>
        )}
        <FailureText failure={failed} className="loomwright-problem" />
      </p>
      {report?.declared === true ? (
        <Button size="row" variant="secondary" loading={busy || report.running} onClick={again} data-testid="lw-req-read-again">
          {problem === null ? "Read again" : "Try again"}
        </Button>
      ) : null}
    </div>
  );
}

/** One section of To do: its heading with the count, one line, then its boxes. */
function Section({ title, count, note, testId, children }: { readonly title: string; readonly count: number; readonly note?: ReactNode; readonly testId: string; readonly children: ReactNode }) {
  return (
    <section className="lw-runs-section" aria-label={title} data-testid={testId}>
      <h3 className="lw-runs-heading">
        {title} <span className="lw-runs-count">{count}</span>
      </h3>
      {note === undefined ? null : <p className="loomwright-quiet">{note}</p>}
      {children}
    </section>
  );
}

/** A folder's own tick: all of its items but the ones that look built, which the owner ticks one by one. */
function FolderTick({ folder, items, ctx }: { readonly folder: string; readonly items: readonly SharedItem[]; readonly ctx: ItemContext }) {
  const { ticks } = ctx;
  if (ticks === undefined) return null;
  const paths = (of: readonly SharedItem[]): string[] => of.flatMap((i) => (i.file === null ? [] : [i.file.path]));
  const all = paths(items);
  const whole = paths(items.filter(tickedWithFolder));
  const on = whole.length > 0 && whole.every((p) => ticks.has(p));
  return <TickBox label={`Every item in ${folderWords(folder)}`} checked={on} some={all.some((p) => ticks.has(p))} disabled={whole.length === 0} onChange={(yes) => ticks.set(yes ? whole : all, yes)} />;
}

function TodoGroup({ items, runs, ctx, folder }: { readonly items: readonly SharedItem[]; readonly runs: readonly LoomwrightAutomateRun[]; readonly ctx: ItemContext; readonly folder: string | undefined }) {
  const ready = placed(items, "ready");
  const queued = placed(items, "queued");
  const blocked = placed(items, "blocked");
  const inRun = placed(items, "in_run");
  const linked = useOpenedByLink<HTMLDivElement>(folder !== undefined);
  const runIds = [...new Set(inRun.map((i) => i.run ?? ""))];
  return (
    <>
      {ready.length === 0 ? null : (
        <Section title="Ready to start" count={ready.length} note={`Not in any run. Tick items, or a whole folder.${ready.every(tickedWithFolder) ? "" : " One that looks already built stays out of its folder's tick until you tick it yourself."}`} testId="lw-req-ready">
          {byFolder(ready).map((g) => (
            <div key={g.folder} ref={g.folder === folder ? linked : undefined} className="lw-req-anchor" data-testid="lw-req-folder" data-folder={g.folder}>
              <ItemBox
                label={folderWords(g.folder)}
                items={g.items}
                ctx={ctx}
                head={
                  <>
                    <FolderTick folder={g.folder} items={g.items} ctx={ctx} />
                    <span className="lw-req-box-title loomwright-mono">{folderWords(g.folder)}</span>
                    <span className="loomwright-quiet">{itemCount(g.items.length)}</span>
                  </>
                }
              />
            </div>
          ))}
        </Section>
      )}
      {queued.length === 0 ? null : (
        <Section
          title="Waiting to start"
          count={queued.length}
          note={
            <>
              {"In a run that waits its turn. "}
              <a className="loomwright-link" href={workspaceLink(ctx.workspace, "queue")}>
                Open the queue
              </a>
            </>
          }
          testId="lw-req-queued"
        >
          <ItemBox label="Waiting to start" items={queued} ctx={ctx} />
        </Section>
      )}
      {blocked.length === 0 ? null : (
        <Section title="Can't start yet" count={blocked.length} testId="lw-req-blocked">
          <ItemBox label="Can't start yet" items={blocked} ctx={ctx} />
        </Section>
      )}
      {inRun.length === 0 ? null : (
        <Section title="In a run" count={inRun.length} testId="lw-req-in-run">
          {runIds.map((id) => {
            const run = runs.find((r): r is Run => r.kind === "run" && r.run_id === id);
            return (
              <ItemBox
                key={id}
                label={`In run ${id}`}
                items={runItemOrder(inRun.filter((i) => (i.run ?? "") === id), id, ctx.lanes)}
                ctx={ctx}
                head={
                  <>
                    <span className="lw-req-box-title">{run === undefined ? safe(id) : runName(run)}</span>
                    <span className="lw-req-row-side">
                      {run === undefined ? null : <span className="loomwright-quiet">{itemsDone(run)}</span>}
                      <a className="loomwright-link" href={automateRunLink(ctx.workspace, id)}>
                        See the run
                      </a>
                    </span>
                  </>
                }
              />
            );
          })}
        </Section>
      )}
    </>
  );
}

/** D195: a group of drafts' own tick: all it can send, but the ones already in an open conversation. */
function DraftsTick({ title, items, ctx }: { readonly title: string; readonly items: readonly SharedItem[]; readonly ctx: ItemContext }) {
  const { ticks } = ctx;
  if (ticks === undefined) return null;
  const all = items.filter(sendable).flatMap((i) => (i.file === null ? [] : [i.file.path]));
  const whole = all.filter((p) => ctx.sentIn?.(p) == null);
  const on = whole.length > 0 && whole.every((p) => ticks.has(p));
  return <TickBox label={`Every draft ${title.replace(/^From: /, "from ")}`} checked={on} some={all.some((p) => ticks.has(p))} disabled={whole.length === 0} onChange={(yes) => ticks.set(yes ? whole : all, yes)} />;
}

function DraftsGroup({ items, ctx, searching }: { readonly items: readonly SharedItem[]; readonly ctx: ItemContext; readonly searching: boolean }) {
  return (
    <>
      <p className="loomwright-quiet">Findings from finished reviews, and ideas nobody has decided on. None of them runs until it is a requirement. Tick the ones that belong together.</p>
      {draftGroups(items).map((g, i) => (
        <FoldedBox
          key={`${g.id}:${String(searching)}`}
          label={g.title}
          title={safe(g.title)}
          tick={<DraftsTick title={safe(g.title)} items={g.items} ctx={ctx} />}
          note={
            <>
              {g.pr === null ? null : <PrLink api={ctx.api} repo={ctx.repo} pr={g.pr} />}
              <span className="loomwright-quiet">{draftCount(g.items.length)}</span>
            </>
          }
          items={g.items}
          ctx={ctx}
          open={i === 0 || searching}
        />
      ))}
    </>
  );
}

function NotesGroup({ items, ctx, searching, stale }: { readonly items: readonly SharedItem[]; readonly ctx: ItemContext; readonly searching: boolean; readonly stale: readonly StaleRun[] }) {
  return (
    <>
      <p className="loomwright-quiet">Read only, and never counted as work.</p>
      {NOTE_KINDS.map((k) => {
        const of = items.filter((i) => noteKind(i) === k.id);
        return of.length === 0 ? null : <FoldedBox key={`${k.id}:${String(searching)}`} label={k.label} title={k.label} note={<span className="loomwright-quiet">{of.length}</span>} items={of} ctx={ctx} open={searching} />;
      })}
      {stale.length === 0 || searching ? null : <StaleRuns runs={stale} />}
    </>
  );
}

const EMPTY: Readonly<Record<Exclude<ItemGroup, "todo">, string>> = { drafts: "No draft waits for a decision.", parked: "Nothing is parked.", done: "Nothing is done or abandoned yet.", notes: "No plan doc or note." };

const isGroup = (v: string | undefined): v is ItemGroup => ITEM_GROUPS.some((g) => g.id === v);

/** What the quiet line under the filter holds: where the files and states come from. */
function AboutList({ project, view }: { readonly project: TabProps["data"]; readonly view: RequirementsResponse | undefined }) {
  const report = reportNamed(project.reports, "backlog");
  const where = view === undefined ? null : view.meta === null ? "this checkout's .supervisor/requirements" : `${view.meta.branch}${view.meta.freshness?.fetched_at == null ? "" : `, fetched ${timeText(view.meta.freshness.fetched_at)}`}, and this checkout`;
  const read = report === undefined || report.finished_at === null || report.stale || report.age_seconds === null || report.age_seconds >= OLD_LIST_S ? null : agoText(report.age_seconds);
  return (
    <About label={read === null ? "About this list" : `About this list: item states read ${read}`} testId="lw-req-about">
      {where === null ? null : <p>{`The files are read from ${where}.`}</p>}
      <p>An item's state is Loomwright's own: its saved item list, plus what runs and the items' own files say since. An item in a run is that run's until the run finishes it.</p>
      <p>"Looks already built" is a warning, not a state: a merged PR says it builds the item, or Loomwright lists a possible match. Nobody has checked it yet. "Check it" opens a conversation where the product owner compares the code with the requirement and tells you what is missing. It changes nothing unless you approve it.</p>
      <p>
        Studio can read the item list again by itself after a change.{" "}
        <a className="loomwright-link" href={workspaceLink(project.workspace_id, "run-settings")}>
          Turn that on in Settings
        </a>
      </p>
    </About>
  );
}

function RequirementsList({ api, workspace, data: project, args, pollMs, reload, query = "" }: TabProps) {
  const soon = useReadSoon();
  const polled = usePolledRead(`requirements:${workspace}`, () => readRequirements(api, workspace), (b) => b.threads.some((t) => t.last_turn === "running") || soon.due(), pollMs);
  const cards = useWaitingCards(api, (polled.read.lastOk?.threads ?? []).flatMap((t) => t.session_ids), polled.lastOkSeq, () => {
    soon.start();
    polled.reload();
  });
  const runReads = useRunReads(api, workspace, project.path, pollMs);
  const runsRead = usePolledRead(`requirements-runs:${workspace}`, () => readAutomateRuns(api, workspace, 0, RUN_NAMES), () => runReads.reads.lanes.some((l) => !l.settled), pollMs);
  const startBase = useStartContext(api, workspace, project, pollMs);
  const [ticked, setTicked] = useKept<readonly string[]>(`requirements:${workspace}:ticked`, []);
  const [tickedDrafts, setTickedDrafts] = useKept<readonly string[]>(`requirements:${workspace}:ticked-drafts`, []);
  const [form, setForm] = useKept<{ readonly refines: RequirementFile | null; readonly ask?: string; readonly finding?: string } | null>(`requirements:${workspace}:form:${args.finding ?? ""}`, () => {
    // D287: a finding from "How Loomwright is doing" opens the form filled in. Nothing is sent until the owner starts it.
    const words = args.finding === undefined ? undefined : readDraft<string>(findingDraft(workspace, args.finding));
    return words === undefined || args.finding === undefined ? null : { refines: null, ask: words, finding: args.finding };
  });
  // A link names the group it opens on (`?show=`, or To do for `?folder=`), so each link starts from its own.
  const [group, setGroup] = useKept<ItemGroup>(`requirements:${workspace}:group:${args.show ?? ""}:${args.folder ?? ""}`, isGroup(args.show) ? args.show : "todo");
  const body = project.bodies.backlog;
  const data: RequirementsResponse | undefined = polled.read.lastOk;
  const board = useMemo(() => readBacklog(body), [body]);
  const problem = boardProblem(project, board);
  const boardOk = problem === null && board.kind === "ok" ? board : null;
  const { lanes } = runReads.reads;
  const shared = useMemo(() => sharedItems(data ?? NO_FILES, boardOk, lanes), [data, boardOk, lanes]);
  const latest = polled.read.latest;
  // Until the files and the lanes have been read once, a row could only guess where its item stands, so none is drawn.
  if (!runReads.landed || (data === undefined && (latest === undefined || latest.kind === "ok"))) {
    return (
      <Loading
        text="Reading the project's requirements…"
        testId="lw-req-state"
        onRetry={() => {
          polled.reload();
          runReads.reload();
        }}
      >
        <SkeletonLines />
      </Loading>
    );
  }
  const filesProblem = data === undefined && latest !== undefined && latest.kind !== "ok" ? latest : null;

  const waiting = waitingSessions(cards.cards);
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const matching = shared.all.filter((i) => itemMatches(terms, i));
  const of = (g: ItemGroup): readonly SharedItem[] => matching.filter((i) => i.group === g);
  const items = of(group);
  const threads = (data?.threads ?? []).filter((t) => matchesSearch(terms, t.title, t.refines));
  const open = threads.filter((t) => t.status === "open");
  const closed = threads.filter((t) => t.status === "closed");
  const nothing = searching && matching.length + threads.length === 0;
  const elsewhere = searching && items.length === 0 ? ITEM_GROUPS.filter((g) => g.id !== group && of(g.id).length > 0) : [];
  const states = new Map(boardOk === null ? [] : boardOk.groups.flatMap((g) => g.items.map((i): [string, string] => [i.key, i.state])));
  const runs = boardRuns(body);
  const ctx: ItemContext = { api, workspace, repo: project.repo, lanes, otherRuns: otherRunsOf(workspace, data, runReads.reads), onDiscuss: (file) => setForm({ refines: file }), onCheckBuilt: (file, sign) => setForm({ refines: file, ask: builtQuestion(sign) }), onMarkedDone: () => polled.reload(), pushesMarks: (data?.meta ?? null) !== null, planCount: (f) => planWords(f, states, runs) };
  const plain: ItemContext = { ...ctx, onDiscuss: undefined, onMarkedDone: undefined };
  // A tick stands only while its item can start: one a run took, or that finished, drops out of the count by itself.
  const startable = new Set(placed(shared.all, "ready").flatMap((i) => (i.file === null ? [] : [i.file.path])));
  const picked = ticked.filter((p) => startable.has(p));
  const ticks: ItemContext["ticks"] = {
    has: (path) => picked.includes(path),
    set: (paths, on) => setTicked((was) => (on ? [...new Set([...was, ...paths])] : was.filter((p) => !paths.includes(p)))),
  };
  // D195: ticked drafts are kept apart from ticked items, since each has its own button.
  const canSend = new Set(shared.all.filter(sendable).flatMap((i) => (i.file === null ? [] : [i.file.path])));
  const pickedDrafts = tickedDrafts.filter((p) => canSend.has(p));
  const draftTicks: ItemContext["ticks"] = {
    has: (path) => pickedDrafts.includes(path),
    set: (paths, on) => setTickedDrafts((was) => (on ? [...new Set([...was, ...paths])] : was.filter((p) => !paths.includes(p)))),
  };
  const sentTo = new Map((data?.threads ?? []).filter((t) => t.status === "open").flatMap((t) => (t.draft_paths ?? []).map((p) => [p, { title: t.title, href: threadLink(workspace, t.id) }] as const)));
  const start: StartContext = {
    ...startBase,
    ...(runReads.queue === undefined ? {} : { queue: runReads.queue }),
    onStarted: () => {
      polled.reload();
      runReads.reload();
    },
  };
  const drafts = shared.all.filter((i) => i.group === "drafts").length;
  return (
    <div className="lw-runs lw-req" data-testid="lw-req">
      <div className="lw-req-head">
        <div className="tasks-chips" role="group" aria-label="Filter requirements" data-testid="lw-req-filter">
          {ITEM_GROUPS.map((g) => (
            <FilterChip key={g.id} group="state" pressed={group === g.id} label={g.label} count={of(g.id).length} testId={`lw-req-filter-${g.id}`} onPress={() => setGroup(g.id)} />
          ))}
        </div>
        {form === null ? (
          <Button variant="primary" onClick={() => setForm({ refines: null })} data-testid="lw-req-new-open">
            New requirement
          </Button>
        ) : null}
      </div>
      <AboutList project={project} view={data} />
      {filesProblem === null ? null : (
        <Unreadable latest={filesProblem} route="GET /loomwright/workspaces/:id/requirements">
          {(why) => (
            <p className="loomwright-problem" data-testid="lw-req-state">
              {`The requirement files can't be read: ${why}.${boardOk === null ? "" : " Only the items in Loomwright's list are shown."}`}
            </p>
          )}
        </Unreadable>
      )}
      <ListBand api={api} workspace={workspace} data={project} problem={problem} reload={reload} />
      <RunReadsProblem problem={runReads.problem} testId="lw-req-reads-problem" />
      {data?.meta?.error == null ? null : <p className="loomwright-problem">{`The meta branch ${data.meta.branch} can't be read (${data.meta.error}), so only this checkout's files are listed.`}</p>}
      {data === undefined || data.checkout_error === null ? null : <p className="loomwright-problem">{`This checkout's requirement folder can't be read (${data.checkout_error}).`}</p>}
      {data?.truncated === true ? <Note>The checkout holds more requirement files than Studio lists; some are left out.</Note> : null}
      {form === null ? null : (
        <NewRequirement
          key={`${form.refines?.path ?? "new"}:${form.finding ?? (form.ask === undefined ? "" : "ask")}`}
          api={api}
          workspace={workspace}
          refines={form.refines}
          {...(form.ask === undefined ? {} : { ask: form.ask })}
          {...(form.finding === undefined ? {} : { finding: form.finding })}
          onCancel={() => setForm(null)}
          onStarted={(thread) => {
            setForm(null);
            window.location.hash = threadLink(workspace, thread);
          }}
        />
      )}
      {nothing ? <NoMatch query={query} /> : null}
      {open.length === 0 && closed.length === 0 ? null : (
        <section className="lw-req-section" aria-label="Conversations">
          <h3 className="lw-req-heading">
            Conversations
            <span className="lw-req-count">{open.length}</span>
          </h3>
          {open.length === 0 ? null : (
            <ul className="lw-req-threads">
              {open.map((t) => (
                <ThreadRow key={t.id} workspace={workspace} thread={t} waiting={t.session_ids.some((s) => waiting.has(s))} />
              ))}
            </ul>
          )}
          {closed.length === 0 ? null : (
            <details className="lw-req-more">
              <summary>{`${closed.length} closed`}</summary>
              <ul className="lw-req-threads">
                {closed.map((t) => (
                  <ThreadRow key={t.id} workspace={workspace} thread={t} waiting={false} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      <p className="loomwright-sr-only" role="status" data-testid="lw-req-status">
        {`${items.length} listed under ${ITEM_GROUPS.find((g) => g.id === group)?.label ?? ""}`}
      </p>
      {items.length > 0 ? (
        group === "todo" ? (
          <TodoGroup items={items} runs={runsRead.read.lastOk?.runs ?? []} ctx={{ ...ctx, ticks }} folder={args.folder} />
        ) : group === "drafts" ? (
          <DraftsGroup items={items} ctx={{ ...ctx, ticks: draftTicks, sentIn: (p) => sentTo.get(p) ?? null }} searching={searching} />
        ) : group === "notes" ? (
          <NotesGroup items={items} ctx={plain} searching={searching} stale={boardOk?.staleRuns ?? []} />
        ) : (
          <ItemBox key={group} label={group === "parked" ? "Parked" : "Done and abandoned"} items={group === "done" ? doneOrder(items) : items} ctx={ctx} />
        )
      ) : nothing ? null : searching ? (
        <p className="loomwright-note" data-testid="lw-req-none">
          {`Nothing here matches "${safe(query.trim())}".`}
          {elsewhere.map((g) => (
            <span key={g.id}>
              {" "}
              <button type="button" className="loomwright-link" onClick={() => setGroup(g.id)}>
                {`${of(g.id).length} under ${g.label}`}
              </button>
            </span>
          ))}
        </p>
      ) : group !== "todo" ? (
        <p className="loomwright-quiet" data-testid="lw-req-none">
          {EMPTY[group]}
        </p>
      ) : (
        <div className="lw-req-empty" data-testid="lw-req-none">
          <h3 className="lw-runs-heading">Nothing to do</h3>
          <p className="loomwright-quiet">{shared.all.length === 0 ? "This project has no requirement yet." : `Every requirement is done, abandoned or parked.${drafts === 0 ? "" : ` ${drafts} ${drafts === 1 ? "draft" : "drafts"} from earlier reviews still ${drafts === 1 ? "waits" : "wait"} for a decision.`}`}</p>
          {drafts === 0 ? null : (
            <Button variant="secondary" onClick={() => setGroup("drafts")}>
              Look at the drafts
            </Button>
          )}
        </div>
      )}
      {group === "todo" ? <PickedBar ctx={start} picked={picked} start={data?.start} onClear={() => setTicked([])} onTaken={() => setTicked([])} /> : null}
      {group === "drafts" ? (
        <PickedDrafts
          api={api}
          workspace={workspace}
          picked={pickedDrafts}
          onClear={() => setTickedDrafts([])}
          onStarted={(thread) => {
            setTickedDrafts([]);
            window.location.hash = threadLink(workspace, thread);
          }}
        />
      ) : null}
    </div>
  );
}

export function RequirementsTab(props: TabProps) {
  const raw = props.args.thread;
  const thread = raw !== undefined && /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : null;
  if (thread !== null) return <RequirementThread api={props.api} workspace={props.workspace} thread={thread} pollMs={props.pollMs} />;
  return <RequirementsList {...props} />;
}
