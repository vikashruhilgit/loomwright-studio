// D135, D187: the Loomwright project's Requirements tab, the first and default one. Every requirement item once: its file
// joined by path to the `/backlog` board's row (state, run, PR, lane; `requirement-items.ts`), under one state filter that
// starts on the unfinished ones. Then the proposed items, the plan docs and the board's stale runs, the files written in
// the checkout but not published, and the owner's conversations with Loomwright's `/product-owner`. `?thread=<id>` opens
// one conversation (`RequirementThread`).
//
// Studio reads and shows; Loomwright owns the format and the state (invariant 4): every state is the board's own word,
// and with no usable board the files still list and one line says why the states are missing. Every file name, title and
// board value is untrusted text, rendered as text; a preview is `Markdown`, which never builds a link or sets HTML.
// "New requirement" and "Discuss" start a kernel-owned session in the owner's name (the kernel refuses a session's
// start); nothing here writes a file or the meta branch.
import { useId, useMemo, useState } from "react";
import type { LoomwrightBacklogPlan, LoomwrightReportState, RequirementFile, RequirementThreadSummary, RequirementsResponse, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import { SelectField } from "../../components/Input/Input";
import { replyProblem, usePolledRead } from "./cockpit-api";
import { type BacklogView, type StaleRun, agoText, matchesSearch, planView, readBacklog, reportAbsence, reportNamed, searchTerms, staleWords, timeText, uncheckedVersion } from "./model";
import { NoMatch, Note } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { type ItemContext, ItemTable } from "./RequirementItems";
import { MAX_REQUIREMENT_TEXT } from "./RequirementPreview";
import { RequirementThread } from "./RequirementThread";
import { FILTER_ALL, FILTER_UNSETTLED, type ItemRow, NO_FILES, filterKeeps, filterOptions, itemLists, rowMatches } from "./requirement-items";
import { readPendingApprovals, readRequirements, startRequirementThread } from "./requirements-api";
import { workspaceLink } from "./route";
import "./requirements.css";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { useDraft, useKept } from "../../shell/navigation";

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
export function planWords(file: RequirementFile, states: ReadonlyMap<string, string>): string | null {
  if (file.plan_items === undefined) return null;
  const n = file.plan_items.length;
  if (n === 0) return "Plan · no checklist items";
  const plan: LoomwrightBacklogPlan = { kind: "plan", path: file.path, origin: file.place === "meta" ? "meta" : "checkout", title: file.title, status: null, index: false, items: file.plan_items, runs: [] };
  const { pending, inRun } = planView(plan, states);
  const items = n === 1 ? "item" : "items";
  // D186: items a running run holds are that run's work: neither still to do nor finished, as the Runs tab says.
  const running = inRun > 0 ? `${inRun} in a running run` : null;
  if (pending === 0) return running === null ? `Plan · nothing left to do (${n} ${items})` : `Plan · ${inRun} of ${n} ${items} in a running run`;
  return `Plan · ${pending} of ${n} ${items} still to do${running === null ? "" : ` · ${running}`}`;
}

/** D186: when the board behind the states was read, in brackets; a failed refresh's own time is never called the board's. */
export function boardReadWords(report: Pick<LoomwrightReportState, "finished_at" | "age_seconds" | "stale"> | undefined): string {
  if (report === undefined || report.finished_at === null) return "";
  if (report.stale) return ` (an earlier one: ${staleWords(report)})`;
  return ` (read at ${timeText(report.finished_at)}${report.age_seconds === null ? "" : `, ${agoText(report.age_seconds)}`})`;
}

/** A list's empty line: the true empty state, or what left it empty: the search, the Show filter, or both. */
export function emptyWords(list: { readonly total: number; readonly matching: number }, searching: boolean, empty: string, kind: string): string {
  if (list.total === 0) return empty;
  if (list.matching === 0 && searching) return `No ${kind} matches this search.`;
  return searching ? `No ${kind} that matches this search is in this state.` : `No ${kind} is in this state.`;
}

/** The deep link to a conversation. */
export function threadLink(workspace: number, thread: number): string {
  return `${workspaceLink(workspace, "requirements")}?thread=${thread}`;
}

/** The New requirement / Discuss form: the owner's words, the brainstorm switch, Start. */
function NewRequirement({ api, workspace, refines, onCancel, onStarted }: { readonly api: StudioBridge; readonly workspace: number; readonly refines: RequirementFile | null; readonly onCancel: () => void; readonly onStarted: (thread: number) => void }) {
  const key = `new-requirement:${workspace}:${refines?.path ?? ""}`;
  const [text, setText] = useDraft(key, "");
  const [brainstorm, setBrainstorm] = useDraft(`${key}:brainstorm`, true);
  /** Sent or cancelled: nothing is left half-written. */
  const forget = (): void => {
    setText("");
    setBrainstorm(true);
  };
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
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
      } else setProblem(replyProblem("POST /loomwright/workspaces/:id/requirements/threads", r));
    });
  };
  return (
    <form
      className="lw-req-new"
      aria-label={refines === null ? "New requirement" : `Discuss ${refines.title}`}
      data-testid="lw-req-new"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <label htmlFor={textId} className="lw-req-new-label">
        {refines === null ? "What do you need?" : (
          <>
            {"What should change in "}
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
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="lw-req-new-problem">
          {`Not started: ${problem}.`}
        </p>
      )}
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

/** The board's own counts, as its report gives them. */
function boardTotals(view: Extract<BacklogView, { kind: "ok" }>): string {
  return [`${view.itemCount} items`, `${view.followUp ?? "?"} follow up`, `${view.unknown ?? "?"} unknown`, `${view.staleRuns.length} stale ${view.staleRuns.length === 1 ? "run" : "runs"}`].join(" · ");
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

function RequirementsList({ api, workspace, data: project, pollMs, query = "" }: TabProps) {
  const polled = usePolledRead(`requirements:${workspace}`, () => readRequirements(api, workspace), (b) => b.threads.some((t) => t.last_turn === "running"), pollMs);
  const approvals = usePolledRead(`requirements-cards:${workspace}`, () => readPendingApprovals(api), () => polled.read.lastOk?.threads.some((t) => t.last_turn === "running") === true, pollMs);
  const [form, setForm] = useKept<{ readonly refines: RequirementFile | null } | null>(`requirements:${workspace}:form`, null);
  const [picked, setPicked] = useKept(`requirements:${workspace}:filter`, FILTER_UNSETTLED);
  // The Proposed fold: the owner's own click, else open only when every row on show is in it.
  const [proposedPick, setProposedPick] = useKept<boolean | null>(`requirements:${workspace}:proposed`, null);
  const body = project.bodies.backlog;
  const data: RequirementsResponse | undefined = polled.read.lastOk;
  const board = useMemo(() => readBacklog(body), [body]);
  const problem = boardProblem(project, board);
  const boardOk = problem === null && board.kind === "ok" ? board : null;
  const lists = useMemo(() => itemLists(data ?? NO_FILES, boardOk), [data, boardOk]);
  const latest = polled.read.latest;
  // The files' first read is on its way: rows would say "no file" of every item, so none is drawn yet.
  if (data === undefined && (latest === undefined || latest.kind === "ok")) {
    return (
      <Loading text="Reading the project's requirements…" testId="lw-req-state" onRetry={polled.reload}>
        <SkeletonLines />
      </Loading>
    );
  }
  const filesProblem = data === undefined && latest !== undefined && latest.kind !== "ok" ? replyProblem("GET /loomwright/workspaces/:id/requirements", latest) : null;

  const report = reportNamed(project.reports, "backlog");
  const waiting = waitingSessions(approvals.read.lastOk?.approvals);
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const filterable = boardOk === null ? [] : [...lists.requirements, ...lists.proposed];
  const options = filterOptions(filterable, filterable.filter((r) => rowMatches(terms, r)));
  // A state that left the board takes its option with it: the filter is then the default again.
  const filter = boardOk === null ? FILTER_ALL : options.some((o) => o.value === picked) ? picked : FILTER_UNSETTLED;
  const narrowed = (rows: readonly ItemRow[]) => {
    const matching = rows.filter((r) => rowMatches(terms, r));
    return { total: rows.length, matching: matching.length, rows: matching.filter((r) => filterKeeps(filter, r)) };
  };
  const requirements = narrowed(lists.requirements);
  const proposed = narrowed(lists.proposed);
  // Not published and Plans are not filtered by state: one waits to be published whatever its state, the other has none.
  const drafts = lists.drafts.filter((r) => rowMatches(terms, r));
  const plans = lists.plans.filter((r) => rowMatches(terms, r));
  const allThreads = data?.threads ?? [];
  const threads = allThreads.filter((t) => matchesSearch(terms, t.title, t.refines));
  const open = threads.filter((t) => t.status === "open");
  const closed = threads.filter((t) => t.status === "closed");
  const discuss = (file: RequirementFile): void => setForm({ refines: file });
  const nothing = searching && requirements.matching + proposed.matching + drafts.length + plans.length + threads.length === 0;
  const hiddenMatches = searching ? requirements.matching + proposed.matching - requirements.rows.length - proposed.rows.length : 0;
  const proposedOpen = proposedPick ?? (requirements.rows.length === 0 && proposed.rows.length > 0);
  const pick = (value: string): void => {
    setPicked(value);
    setProposedPick(null);
  };
  const states = new Map(boardOk === null ? [] : boardOk.groups.flatMap((g) => g.items.map((i): [string, string] => [i.key, i.state])));
  const ctx: ItemContext = { api, workspace, repo: project.repo, boardRead: boardOk !== null, filesRead: data !== undefined, planCount: (f) => planWords(f, states) };
  const withDiscuss: ItemContext = { ...ctx, onDiscuss: discuss };
  const where = data === undefined ? null : data.meta === null ? "this checkout's .supervisor/requirements (not in branch mode)" : `${data.meta.branch}${data.meta.freshness?.fetched_at == null ? "" : `, fetched ${timeText(data.meta.freshness.fetched_at)}`}`;
  const changed = data === undefined ? 0 : data.drafts.length - lists.drafts.length;
  return (
    <div className="loomwright-area lw-req" data-testid="lw-req">
      <div className="lw-req-head">
        <div className="lw-req-head-text">
          {data === undefined ? null : (
            <p className="lw-req-summary" data-testid="lw-req-summary">
              {[`${data.requirements.length} ${data.requirements.length === 1 ? "requirement" : "requirements"}`, `${lists.drafts.length} not published`, ...(changed === 0 ? [] : [`${changed} changed here`]), `${data.proposed.length} proposed`].join(" · ")}
            </p>
          )}
          {boardOk === null ? null : <p className="loomwright-quiet lw-req-source" data-testid="lw-req-totals">{`On the board: ${boardTotals(boardOk)}.`}</p>}
          <p className="loomwright-quiet lw-req-source">{[where === null ? null : `Read from ${where}.`, boardOk === null ? null : `States, runs, PRs and lanes are the /backlog board's${boardReadWords(report)}.`].filter((w) => w !== null).join(" ")}</p>
        </div>
        {form === null ? (
          <Button variant="primary" onClick={() => setForm({ refines: null })} data-testid="lw-req-new-open">
            New requirement
          </Button>
        ) : null}
      </div>
      {filesProblem === null ? null : (
        <p className="loomwright-problem" data-testid="lw-req-state">
          {`The requirements can't be read: ${filesProblem}.${boardOk === null ? "" : " Only the board's rows are listed."}`}
        </p>
      )}
      {problem === null ? null : <Note testId="lw-req-board-absent">{`${problem} So this tab shows no states, runs, PRs or lanes.`}</Note>}
      {boardOk !== null && (project.stale_bodies.backlog === true || report?.stale === true) ? <Note testId="lw-req-board-stale">{`Stale: ${staleWords(report)}; this is an earlier good result.`}</Note> : null}
      {data?.meta?.error == null ? null : <p className="loomwright-problem">{`The meta branch ${data.meta.branch} can't be read (${data.meta.error}), so only this checkout's files are listed.`}</p>}
      {data === undefined || data.checkout_error === null ? null : <p className="loomwright-problem">{`This checkout's requirement folder can't be read (${data.checkout_error}).`}</p>}
      {data?.truncated === true ? <Note>The checkout holds more requirement files than Studio lists; some are left out.</Note> : null}
      {form === null ? null : (
        <NewRequirement
          key={form.refines?.path ?? "new"}
          api={api}
          workspace={workspace}
          refines={form.refines}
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
          <ul className="lw-req-threads">
            {open.map((t) => (
              <ThreadRow key={t.id} workspace={workspace} thread={t} waiting={t.session_ids.some((s) => waiting.has(s))} />
            ))}
          </ul>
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
      {data === undefined || data.meta === null ? null : (
        <ItemTable
          label="Not published"
          rows={drafts}
          total={lists.drafts.length}
          empty={emptyWords({ total: lists.drafts.length, matching: drafts.length }, searching, "No new file waits to be published.", "draft")}
          ctx={withDiscuss}
        />
      )}
      {boardOk === null ? null : (
        <div className="lw-req-filter">
          <SelectField label="Show, in Requirements and Proposed" value={filter} onChange={(e) => pick(e.target.value)} data-testid="lw-req-filter">
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SelectField>
          {hiddenMatches === 0 ? null : (
            <p className="loomwright-note" data-testid="lw-req-hidden-matches">
              {`${hiddenMatches} more ${hiddenMatches === 1 ? "item matches" : "items match"} in other states. `}
              <button type="button" className="loomwright-link" onClick={() => pick(FILTER_ALL)}>
                Show every item
              </button>
            </p>
          )}
        </div>
      )}
      <ItemTable
        key={`requirements:${filter}`}
        scope={`requirements:${filter}`}
        label="Requirements"
        rows={requirements.rows}
        total={requirements.total}
        empty={emptyWords(requirements, searching, data === undefined ? "No list to show: the requirement files can't be read." : data.meta === null ? "This checkout has no requirement files yet." : `${data.meta.branch} has no requirement files yet.`, "requirement")}
        ctx={withDiscuss}
      />
      <details className="lw-req-more" data-testid="lw-req-proposed" open={proposedOpen}>
        <summary
          onClick={(e) => {
            // The fold is React's (`proposedOpen`), so the native toggle is stopped; Enter and Space click too.
            e.preventDefault();
            setProposedPick(!proposedOpen);
          }}
        >
          {`Proposed (${proposed.rows.length === proposed.total ? proposed.total : `${proposed.rows.length} of ${proposed.total}`})`}
        </summary>
        <ItemTable key={`proposed:${filter}`} scope={`proposed:${filter}`} label="Proposed" rows={proposed.rows} total={proposed.total} empty={emptyWords(proposed, searching, "No proposed items.", "proposed item")} ctx={withDiscuss} />
      </details>
      <details className="lw-req-more" data-testid="lw-req-plans">
        <summary>{`Plans (${plans.length})`}</summary>
        <ItemTable label="Plans" rows={plans} total={lists.plans.length} empty={emptyWords({ total: lists.plans.length, matching: plans.length }, searching, "No plan docs.", "plan doc")} plain ctx={ctx} />
      </details>
      {boardOk === null ? null : <StaleRuns runs={boardOk.staleRuns} />}
    </div>
  );
}

export function RequirementsTab(props: TabProps) {
  const raw = props.args.thread;
  const thread = raw !== undefined && /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : null;
  if (thread !== null) return <RequirementThread api={props.api} workspace={props.workspace} thread={thread} pollMs={props.pollMs} />;
  return <RequirementsList {...props} />;
}
