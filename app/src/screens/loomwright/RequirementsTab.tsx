// D135: the Loomwright project's Requirements tab. The project's requirement files with the `/backlog` board's word
// on each, the drafts the product-owner has written in the checkout but not published, the proposed items and plan
// docs, and the owner's conversations with Loomwright's `/product-owner`. `?thread=<id>` opens one conversation
// (`RequirementThread`).
//
// Studio reads and shows; Loomwright owns the format and the state (invariant 4). Every file name, title and board
// word is untrusted text, rendered as text; a preview is `Markdown`, which never builds a link or sets HTML.
// "New requirement" and "Discuss" start a kernel-owned session in the owner's name (the kernel refuses a session's
// start); nothing here writes a file or the meta branch.
import { useId, useState } from "react";
import type { LoomwrightBacklogPlan, LoomwrightReportState, RequirementFile, RequirementThreadSummary, RequirementsResponse, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import { replyProblem, usePolledRead } from "./cockpit-api";
import { agoText, boardKey, matchesSearch, planView, reportNamed, searchTerms, staleWords, stateWords, timeText } from "./model";
import { NoMatch, Note } from "./parts";
import type { TabProps } from "./ProjectTabs";
import { MAX_REQUIREMENT_TEXT, RequirementPreview } from "./RequirementPreview";
import { RequirementThread } from "./RequirementThread";
import { readPendingApprovals, readRequirements, startRequirementThread } from "./requirements-api";
import { workspaceLink } from "./route";
import "./requirements.css";

/** The board states' badge tones, as the Backlog tab draws them; any other state is neutral. */
export const BOARD_TONE: Readonly<Record<string, BadgeTone>> = Object.freeze({
  done: "ok",
  in_flight: "accent",
  pr_open: "accent",
  conflict: "danger",
  unknown: "danger",
  parked: "parked",
  open: "attention",
  pending: "attention",
  merged_unstamped: "attention",
});

/** A conversation's state in the list, from its last turn and its pending cards. */
export function threadState(t: RequirementThreadSummary, waiting: boolean): { readonly words: string; readonly tone: BadgeTone } {
  if (t.status === "closed") return { words: "Closed", tone: "neutral" };
  if (waiting) return { words: "Waiting on you", tone: "attention" };
  if (t.last_turn === "running") return { words: "Working", tone: "accent" };
  if (t.last_turn === "failed" || t.last_turn === "lost") return { words: "Stopped with a problem", tone: "danger" };
  return { words: "Your turn", tone: "neutral" };
}

/** What the checkout's copy is, in words, or null when there is nothing to say. */
export function localWords(f: RequirementFile): string | null {
  if (f.local === "only_here") return f.place === "checkout" ? "Not published" : null;
  if (f.local === "changed_here") return "Changed here, not published";
  return null;
}

/**
 * A plan doc's state line. The board tracks items, never a plan doc, so a plan is counted by its checklist items'
 * board states with the Automate runs tab's own `planView`: "Plan · 5 of 7 items still to do". Null for any other file,
 * or from a kernel that sends no `plan_items`.
 */
export function planWords(file: RequirementFile, states: ReadonlyMap<string, string>): string | null {
  if (file.plan_items === undefined) return null;
  const n = file.plan_items.length;
  if (n === 0) return "Plan · no checklist items";
  const plan: LoomwrightBacklogPlan = { kind: "plan", path: file.path, origin: file.place === "meta" ? "meta" : "checkout", title: file.title, status: null, index: false, items: file.plan_items, runs: [] };
  const { pending, inRun } = planView(plan, states);
  const items = n === 1 ? "item" : "items";
  // D186: items a running run holds are that run's work: neither still to do nor finished, as the Automate runs tab says.
  const running = inRun > 0 ? `${inRun} in a running run` : null;
  if (pending === 0) return running === null ? `Plan · nothing left to do (${n} ${items})` : `Plan · ${inRun} of ${n} ${items} in a running run`;
  return `Plan · ${pending} of ${n} ${items} still to do${running === null ? "" : ` · ${running}`}`;
}

/** Each listed file's board state by the board's item name (`boardKey`), the map `planView` reads. */
export function itemStates(files: readonly RequirementFile[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const f of files) if (f.board !== null) out.set(boardKey(f.path), f.board.state);
  return out;
}

/** D186: when the board behind the states was read, in brackets; a failed refresh's own time is never called the board's. */
export function boardReadWords(read: boolean, report: Pick<LoomwrightReportState, "finished_at" | "age_seconds" | "stale"> | undefined): string {
  if (!read) return " (no board read yet: refresh the project)";
  if (report === undefined || report.finished_at === null) return "";
  if (report.stale) return ` (an earlier one: ${staleWords(report)})`;
  return ` (read at ${timeText(report.finished_at)}${report.age_seconds === null ? "" : `, ${agoText(report.age_seconds)}`})`;
}

/** A list's empty line: the true empty state, or, when a search left it empty, that nothing matches. */
export function emptyWords(searching: boolean, total: number, empty: string, kind: string): string {
  return searching && total > 0 ? `No ${kind} matches this search.` : empty;
}

/** The deep link to a conversation. */
export function threadLink(workspace: number, thread: number): string {
  return `${workspaceLink(workspace, "requirements")}?thread=${thread}`;
}


interface FileRowProps {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly file: RequirementFile;
  readonly onDiscuss?: (file: RequirementFile) => void;
  /** The board's item states (`itemStates`), for a plan doc's count. */
  readonly states?: ReadonlyMap<string, string>;
}

function FileRow({ api, workspace, file, onDiscuss, states }: FileRowProps) {
  const [open, setOpen] = useState(false);
  const previewId = useId();
  const local = localWords(file);
  const plan = planWords(file, states ?? new Map());
  return (
    <li className="lw-req-file" data-testid="lw-req-file" data-path={file.path} data-open={open ? "true" : undefined}>
      <div className="lw-req-file-row">
        <div className="lw-req-file-name">
          <span className="lw-req-file-title">{file.title}</span>
          <span className="loomwright-mono loomwright-quiet">{file.path}</span>
        </div>
        <div className="lw-req-file-state">
          {plan !== null && file.board === null ? (
            <span className="loomwright-quiet" data-testid="lw-req-plan-count" title="The /backlog board tracks items, not plan docs: this counts the plan's checklist items by their board states">
              {plan}
            </span>
          ) : file.board === null ? (
            <span className="loomwright-quiet" title="The /backlog board has no row for this file">
              Not on the board
            </span>
          ) : (
            <span title={file.board.evidence === "" ? undefined : file.board.evidence}>
              <Badge tone={BOARD_TONE[file.board.state] ?? "neutral"}>{stateWords(file.board.state)}</Badge>
              {file.board.pr === null ? null : <span className="loomwright-quiet">{` #${file.board.pr}${file.board.pr_state === null ? "" : ` ${file.board.pr_state.toLowerCase()}`}`}</span>}
            </span>
          )}
          {local === null ? null : <span className="lw-req-local">{local}</span>}
        </div>
        <div className="lw-req-file-actions">
          <Button size="row" variant="ghost" aria-expanded={open} aria-controls={previewId} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Preview"}
          </Button>
          {onDiscuss === undefined ? null : (
            <Button size="row" variant="secondary" onClick={() => onDiscuss(file)}>
              Discuss
            </Button>
          )}
        </div>
      </div>
      <div id={previewId} className="lw-req-preview" hidden={!open}>
        {open ? <RequirementPreview api={api} workspace={workspace} file={file} /> : null}
      </div>
    </li>
  );
}

function FileList({ label, files, empty, ...rest }: { readonly label: string; readonly files: readonly RequirementFile[]; readonly empty: string } & Omit<FileRowProps, "file">) {
  return (
    <section className="lw-req-section" aria-label={label}>
      <h3 className="lw-req-heading">
        {label}
        <span className="lw-req-count">{files.length}</span>
      </h3>
      {files.length === 0 ? (
        <Note>{empty}</Note>
      ) : (
        <ul className="lw-req-files">
          {files.map((f) => (
            <FileRow key={`${f.place}:${f.path}`} file={f} {...rest} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The New requirement / Discuss form: the owner's words, the brainstorm switch, Start. */
function NewRequirement({ api, workspace, refines, onCancel, onStarted }: { readonly api: StudioBridge; readonly workspace: number; readonly refines: RequirementFile | null; readonly onCancel: () => void; readonly onStarted: (thread: number) => void }) {
  const [text, setText] = useState("");
  const [brainstorm, setBrainstorm] = useState(true);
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
      if (r.kind === "ok") onStarted(r.body.thread);
      else setProblem(replyProblem("POST /loomwright/workspaces/:id/requirements/threads", r));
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
          if (e.key === "Escape") onCancel();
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
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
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

function RequirementsList({ api, workspace, data: project, pollMs, query = "" }: TabProps) {
  const polled = usePolledRead(`requirements:${workspace}`, () => readRequirements(api, workspace), (b) => b.threads.some((t) => t.last_turn === "running"), pollMs);
  const approvals = usePolledRead(`requirements-cards:${workspace}`, () => readPendingApprovals(api), () => polled.read.lastOk?.threads.some((t) => t.last_turn === "running") === true, pollMs);
  const [form, setForm] = useState<{ readonly refines: RequirementFile | null } | null>(null);
  const data: RequirementsResponse | undefined = polled.read.lastOk;
  if (data === undefined) {
    const latest = polled.read.latest;
    return <Note testId="lw-req-state">{latest === undefined || latest.kind === "ok" ? "Reading the project's requirements…" : `The requirements can't be read: ${replyProblem("GET /loomwright/workspaces/:id/requirements", latest)}.`}</Note>;
  }
  const waiting = waitingSessions(approvals.read.lastOk?.approvals);
  const terms = searchTerms(query);
  const keep = (f: RequirementFile): boolean => matchesSearch(terms, f.title, f.path, f.board?.state ?? null, f.board === null ? null : stateWords(f.board.state));
  const requirements = data.requirements.filter(keep);
  const drafts = data.drafts.filter(keep);
  const proposed = data.proposed.filter(keep);
  const plans = data.plans.filter(keep);
  const threads = data.threads.filter((t) => matchesSearch(terms, t.title, t.refines));
  const open = threads.filter((t) => t.status === "open");
  const closed = threads.filter((t) => t.status === "closed");
  const discuss = (file: RequirementFile): void => setForm({ refines: file });
  const where = data.meta === null ? "this checkout's .supervisor/requirements (not in branch mode)" : `${data.meta.branch}${data.meta.freshness?.fetched_at == null ? "" : `, fetched ${timeText(data.meta.freshness.fetched_at)}`}`;
  const searching = terms.length > 0;
  const states = itemStates([...data.requirements, ...data.drafts, ...data.proposed]);
  const nothing = terms.length > 0 && requirements.length + drafts.length + proposed.length + plans.length + threads.length === 0;
  return (
    <div className="loomwright-area lw-req" data-testid="lw-req">
      <div className="lw-req-head">
        <div className="lw-req-head-text">
          <p className="lw-req-summary" data-testid="lw-req-summary">
            {[`${data.requirements.length} ${data.requirements.length === 1 ? "requirement" : "requirements"}`, `${data.drafts.length} not published`, `${data.proposed.length} proposed`].join(" · ")}
          </p>
          <p className="loomwright-quiet lw-req-source">{`Read from ${where}. States are the /backlog board's${boardReadWords(data.board_read, reportNamed(project.reports, "backlog"))}.`}</p>
        </div>
        {form === null ? (
          <Button variant="primary" onClick={() => setForm({ refines: null })} data-testid="lw-req-new-open">
            New requirement
          </Button>
        ) : null}
      </div>
      {data.meta?.error == null ? null : <p className="loomwright-problem">{`The meta branch ${data.meta.branch} can't be read (${data.meta.error}), so only this checkout's files are listed.`}</p>}
      {data.checkout_error === null ? null : <p className="loomwright-problem">{`This checkout's requirement folder can't be read (${data.checkout_error}).`}</p>}
      {data.truncated ? <Note>The checkout holds more requirement files than Studio lists; some are left out.</Note> : null}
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
      {data.meta === null ? null : <FileList label="Not published" files={drafts} empty={emptyWords(searching, data.drafts.length, "Nothing here waits to be published.", "draft")} api={api} workspace={workspace} onDiscuss={discuss} states={states} />}
      <FileList label="Requirements" files={requirements} empty={emptyWords(searching, data.requirements.length, data.meta === null ? "This checkout has no requirement files yet." : `${data.meta.branch} has no requirement files yet.`, "requirement")} api={api} workspace={workspace} onDiscuss={discuss} />
      <details className="lw-req-more" data-testid="lw-req-proposed">
        <summary>{`Proposed (${proposed.length})`}</summary>
        <FileList label="Proposed" files={proposed} empty={emptyWords(searching, data.proposed.length, "No proposed items.", "proposed item")} api={api} workspace={workspace} onDiscuss={discuss} />
      </details>
      <details className="lw-req-more" data-testid="lw-req-plans">
        <summary>{`Plans (${plans.length})`}</summary>
        <FileList label="Plans" files={plans} empty={emptyWords(searching, data.plans.length, "No plan docs.", "plan doc")} api={api} workspace={workspace} states={states} />
      </details>
    </div>
  );
}

export function RequirementsTab(props: TabProps) {
  const raw = props.args.thread;
  const thread = raw !== undefined && /^[1-9][0-9]{0,15}$/.test(raw) ? Number(raw) : null;
  if (thread !== null) return <RequirementThread api={props.api} workspace={props.workspace} thread={thread} pollMs={props.pollMs} />;
  return <RequirementsList {...props} />;
}
