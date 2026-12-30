// lq8 (D60): a parallel run's lanes on the Queue tab. Loomwright runs each lane as its own `claude -p` session outside
// the kernel; the kernel links the run to its coordinator, counts every lane's real usage against the Manager, stops
// lanes on Stop all and Kill through Loomwright's own commands, and stops the run if a lane ran on a key instead
// of the CLI login (D60). This section shows that per run (`GET …/lanes`): each lane's state, item, PR and counted
// tokens, the coordinator's tokens, a lane that ran on a key, the last stop with each lane's outcome, and each pending lane question with its
// own options as buttons and an optional note (`POST …/lanes/answer`, the owner's route; Loomwright's `lane-answer`
// records the note and resumes the lane).
// A lane held before it writes code (Loomwright's scope re-gate, `scope_hold`) is shown with Loomwright's own question,
// its re-check and its own options as buttons (Loomwright 18.15.0+: `lane-answer … scope_hold`, which decides it), and
// the answer's outcome in words. On an older Loomwright it is shown read-only. The same question is an Approvals card.
// 2026-12-12: a question with a pending kernel-held card on a run the Queue tab shows as a run card (`onCard`) is
// answered on that card's "Waiting on you" form; here it is one line pointing there, so the Queue tab has one control
// per question. Scope holds, a question with no pending card, and a run with no card keep their row here.
// A question with several parts (S10) is one card: one choice per part, one Submit that sends every part together.
// Everything read from Loomwright renders as React text only; PR links only for github.com URLs, opened in the browser
// through the allowlisted `openExternal` channel (S11: the window itself opens no new window).
import { useId, useRef, useState } from "react";
import type { LaneAnswerResponse, LaneQuestion, LaneQuestionPart, LaneRunView, ScopeHoldView, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { countText } from "../../components/format";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { EarlierTries, foldTries, putOffWords } from "./lane-tries";
import { answerLane, readLanes, usePolledRead } from "./cockpit-api";
import { Note } from "./parts";
import { waitingSentence } from "../approvals/delivery";
import { pendingLaneCards } from "../approvals/LaneQuestionAnswer";
import { WAIVER_NOTE_LABEL, WAIVER_NOTE_WHY, hasWords, isWaiver } from "../approvals/waiver";
import { useResource } from "../../store/react";
import { lanesLink } from "./route";
import { CopyButton } from "../../components/CopyValue/CopyValue";
import { useDraft } from "../../shell/navigation";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { Unreadable } from "./reads";

const NO_PICKS: readonly (string | undefined)[] = [];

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
  started_again: "was started again after the stop, and left running",
});

/** Why the last stop ran, in words. */
const WHY_WORDS: Readonly<Record<string, string>> = Object.freeze({
  owner_stop: "you stopped the run",
  owner_kill: "you killed the run",
  stop_all: "Stop all",
  lane_auth_not_cli_login: "a lane used a key instead of the CLI login",
});

/**
 * A PR link only for a github.com pull request URL; anything else is text. S11: a click opens it in the browser through
 * `openExternalUrl` (the main process's allowlisted channel), as `integrations/parts.tsx` `ExternalLink` does: the window
 * denies every new window and navigation (`lockDown`), so a plain new-window anchor did nothing.
 */
export function PrLink({ api, pr }: { readonly api: StudioBridge; readonly pr: string | null }) {
  if (pr === null) return null;
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pr) ? (
    <span className="loomwright-copyable">
      <a
        className="loomwright-link"
        href={pr}
        onClick={(event) => {
          event.preventDefault();
          void openExternalUrl(api, pr);
        }}
      >
        {`PR #${pr.slice(pr.lastIndexOf("/") + 1)}`}
      </a>
      <CopyButton value={pr} what="PR link" quiet />
    </span>
  ) : (
    <span className="loomwright-mono">{safe(pr)}</span>
  );
}

/** The longest note the kernel takes with a lane answer (an approval card's own bound). */
export const LANE_NOTE_MAX = 2000;

/** D158: Loomwright's gate whether a launch runs with the test-integrity guard's opt-out. Every option is the owner's. */
export const OPTOUT_GATE = "AUT-OPTOUT";

/** D158: whether a lane question's header is that gate. Pure. */
export const isOptoutGate = (header: string | null | undefined): boolean => typeof header === "string" && header.trim() === OPTOUT_GATE;

/** D158: the line under an AUT-OPTOUT question: it is the owner's alone, and what relaunching with the opt-out does. */
export function OptoutOwnerLine() {
  return (
    <p className="lanes-guard-off" role="note" data-testid="lanes-optout-owner-only">
      Only you answer this: the Manager never does. Relaunching with the opt-out runs this lane once with the test-integrity guard off. Its later launches run with the guard on.
    </p>
  );
}

/** D190: an answer Loomwright keeps until it can start the lane again: who gave it, what it is, and nothing to answer. */
export function HeldAnswerLine({ lane, held }: { readonly lane: string; readonly held: NonNullable<LaneQuestion["held_answer"]> }) {
  return (
    <span className="loomwright-item-evidence" data-testid="loomwright-lane-held-answer">
      {waitingSentence(lane, held)}
    </span>
  );
}

/**
 * One pending lane question with its options as buttons: the one answer path (the Queue tab and the Lanes page).
 * S2: an optional note, typed before an option is chosen, goes with the answer to Loomwright's `lane-answer`, which
 * records it word for word and gives it to the lane. An AUT-WAIVE waiver needs it (D215): without one the first press
 * asks for it, and the waiver's button stays off until it has words.
 */
export function QuestionRow(props: { readonly api: StudioBridge; readonly workspace: number; readonly parentRunId: string; readonly q: LaneQuestion; readonly onAnswered: () => void }) {
  const { q } = props;
  if (q.held_answer !== undefined) {
    return (
      <li className="loomwright-item" data-testid="loomwright-lane-question-held" data-lane={q.lane}>
        <Badge tone="neutral">{`${safe(q.lane)} answered`}</Badge>
        {q.header === null ? null : <span className="loomwright-mono">{` ${safe(q.header)}`}</span>}
        {q.question === null ? null : ` ${safe(q.question)}`}
        <HeldAnswerLine lane={q.lane} held={q.held_answer} />
      </li>
    );
  }
  return (props.q.parts?.length ?? 1) > 1 ? <PartsQuestionRow {...props} parts={props.q.parts ?? []} /> : <OnePartQuestionRow {...props} />;
}

/** A one-part question: each option is a button that answers it. */
function OnePartQuestionRow({ api, workspace, parentRunId, q, onAnswered }: { readonly api: StudioBridge; readonly workspace: number; readonly parentRunId: string; readonly q: LaneQuestion; readonly onAnswered: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [note, setNote] = useDraft(`lane-answer:${parentRunId}:${q.lane}:${q.tool_use_id}:note`, "");
  const [waiving, setWaiving] = useState(false);
  const noteBox = useRef<HTMLSpanElement>(null);
  const answer = async (label: string): Promise<void> => {
    if (isWaiver(q.header, label) && !hasWords(note)) {
      setWaiving(true);
      noteBox.current?.querySelector("input")?.focus();
      return;
    }
    setBusy(label);
    setProblem(null);
    const reply = await answerLane(api, workspace, { parent_run_id: parentRunId, lane: q.lane, tool_use_id: q.tool_use_id, label, ...(note.trim() === "" ? {} : { note }) });
    setBusy(null);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Answer a lane's question", request: "POST /loomwright/workspaces/:id/lanes/answer", undone: "nothing was sent", check: "Read the lane before you answer it again." }));
    else setNote("");
    onAnswered();
  };
  return (
    <li className="loomwright-item" data-testid="loomwright-lane-question" data-lane={q.lane}>
      <span>
        <Badge tone="attention">{`${safe(q.lane)} asks`}</Badge>
        {q.header === null ? null : <span className="loomwright-mono">{` ${safe(q.header)}`}</span>}
        {` ${q.question === null ? "(the question can't be read)" : safe(q.question)}`}
      </span>
      {isOptoutGate(q.header) ? <OptoutOwnerLine /> : null}
      <span className="loomwright-start">
        {q.options.length === 0 ? null : (
          <span className="loomwright-lane-note" ref={noteBox}>
            <TextField
              label={waiving ? WAIVER_NOTE_LABEL : "Note (optional)"}
              hint={waiving ? WAIVER_NOTE_WHY : "Goes to the lane with the option you choose, word for word."}
              required={waiving}
              maxLength={LANE_NOTE_MAX}
              value={note}
              disabled={busy !== null}
              onChange={(e) => setNote(e.currentTarget.value)}
              data-testid="loomwright-lane-note"
            />
          </span>
        )}
        {q.options.map((label) => (
          <Button key={label} size="row" variant="secondary" loading={busy === label} disabled={busy !== null || (waiving && isWaiver(q.header, label) && !hasWords(note))} onClick={() => void answer(label)} data-testid="loomwright-lane-answer">
            {waiving && isWaiver(q.header, label) ? `Send: ${safe(label)}` : safe(label)}
          </Button>
        ))}
        {q.options.length === 0 ? <span className="loomwright-quiet">No options can be read; answer it with Loomwright.</span> : null}
        <FailureText failure={problem} className="loomwright-problem" />
      </span>
    </li>
  );
}

/**
 * S10: a question with several parts, as one card. Each part is its own group of choices; Submit stays off until every
 * part has one, then sends them all together with the optional note (`labels`, in order: Loomwright's `lane-answer`
 * takes one answer per part and refuses anything less).
 */
function PartsQuestionRow({ api, workspace, parentRunId, q, parts, onAnswered }: { readonly api: StudioBridge; readonly workspace: number; readonly parentRunId: string; readonly q: LaneQuestion; readonly parts: readonly LaneQuestionPart[]; readonly onAnswered: () => void }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const key = `lane-answer:${parentRunId}:${q.lane}:${q.tool_use_id}`;
  const [note, setNote] = useDraft(`${key}:note`, "");
  const [picks, setChosen] = useDraft<readonly (string | undefined)[]>(`${key}:picks`, NO_PICKS);
  const chosen = parts.map((_, i) => picks[i]);
  const answerable = parts.every((p) => p.options.length > 0);
  const labels = chosen.filter((c): c is string => c !== undefined);
  const waiving = parts.some((p, i) => isWaiver(p.header, chosen[i] ?? ""));
  const noteMissing = waiving && !hasWords(note);
  const complete = labels.length === parts.length && !noteMissing;
  const submit = async (): Promise<void> => {
    if (!complete) return;
    setBusy(true);
    setProblem(null);
    const reply = await answerLane(api, workspace, { parent_run_id: parentRunId, lane: q.lane, tool_use_id: q.tool_use_id, label: labels[0] as string, labels, ...(note.trim() === "" ? {} : { note }) });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Answer a lane's question", request: "POST /loomwright/workspaces/:id/lanes/answer", undone: "nothing was sent", check: "Read the lane before you answer it again." }));
    else {
      setNote("");
      setChosen(NO_PICKS);
    }
    onAnswered();
  };
  return (
    <li className="loomwright-item" data-testid="loomwright-lane-question" data-lane={q.lane}>
      <span>
        <Badge tone="attention">{`${safe(q.lane)} asks`}</Badge>
        {` ${parts.length} questions, answered together.`}
      </span>
      {parts.map((p, i) => (
        <fieldset key={i} className="loomwright-lane-part" data-testid="loomwright-lane-part" disabled={busy || !answerable}>
          <legend>
            {`${i + 1}.`}
            {p.header === null ? null : <span className="loomwright-mono">{` ${safe(p.header)}`}</span>}
            {` ${p.question === null ? "(the question can't be read)" : safe(p.question)}`}
          </legend>
          <span className="loomwright-lane-part-options">
            {p.options.map((label) => (
              <label key={label} className="loomwright-lane-part-option">
                <input type="radio" name={`${id}-part${i}`} value={label} checked={chosen[i] === label} onChange={() => setChosen(chosen.map((x, j) => (j === i ? label : x)))} />
                {safe(label)}
              </label>
            ))}
          </span>
        </fieldset>
      ))}
      <span className="loomwright-start">
        {answerable ? (
          <span className="loomwright-lane-note">
            <TextField
              label={waiving ? WAIVER_NOTE_LABEL : "Note (optional)"}
              hint={waiving ? WAIVER_NOTE_WHY : "Goes to the lane with your answers, word for word."}
              required={waiving}
              maxLength={LANE_NOTE_MAX}
              value={note}
              disabled={busy}
              onChange={(e) => setNote(e.currentTarget.value)}
              data-testid="loomwright-lane-note"
            />
          </span>
        ) : null}
        {answerable ? (
          <Button size="row" variant="secondary" loading={busy} disabled={busy || !complete} onClick={() => void submit()} data-testid="loomwright-lane-submit">
            Submit
          </Button>
        ) : (
          <span className="loomwright-quiet">Some parts have no options Studio can read; answer it with Loomwright.</span>
        )}
        {answerable && labels.length < parts.length ? <span className="loomwright-quiet">{`Choose one option for each of the ${parts.length} parts, then Submit.`}</span> : null}
        <FailureText failure={problem} className="loomwright-problem" />
      </span>
    </li>
  );
}

/** What the owner's last scope answer came to: kept on the run, since the held lane's row may be gone after it. */
export interface ScopeOutcome {
  readonly lane: string;
  readonly answer: LaneAnswerResponse;
}

/** The Loomwright version from which Studio answers a held lane (the kernel's `SCOPE_QUESTION_MIN_VERSION`). */
const SCOPE_QUESTION_MIN_VERSION = "18.15.0";

/** What a held lane is held for, in the owner's words. */
function scopeHoldWords(q: LaneQuestion, scope: ScopeHoldView): string {
  if (scope.waits_for !== null) return `${q.lane} waits for ${scope.waits_for} (you chose Serialize). Loomwright brings its work into ${q.lane} once ${scope.waits_for} is ready for release.`;
  if (scope.gate === "scope_clear") return `${q.lane} is held before it writes code, and its scope check is clear: the run's coordinator continues it. Nothing to decide.`;
  if (scope.gate === "LP-SCOPE") return `${q.lane} saved a plan that reaches files outside its item's Touches, and is held before it writes code.`;
  if (scope.gate === "AUT-OVERLAP") return `${q.lane} saved its plan and is held before it writes code: its files may overlap another lane of this run.`;
  return `${q.lane} saved its plan and is held before it writes code.`;
}

/** A held lane's question that takes no answer: the run's coordinator continues it, or it waits for another lane. */
const SCOPE_NO_ANSWER: ReadonlySet<string> = new Set(["scope_clear", "scope_wait"]);

/**
 * Whether a lane's inbox entry asks the owner anything (the kernel's `asksOwner`): every lane question does, and so does
 * a held lane's, except one whose answer Loomwright already keeps (D190) or a hold that takes no answer (`scope_clear`, or a decided Serialize waiting for another lane).
 * Live 2026-12-19: L6 waited for L5 after a Serialize answer and the Lanes tab said "A question waits".
 */
export function asksOwner(q: LaneQuestion): boolean {
  // D190: answered; Loomwright keeps the answer until it can start the lane again.
  if (q.held_answer !== undefined) return false;
  if (q.tool_use_id !== "scope_hold") return true;
  if (q.scope !== undefined && q.scope.waits_for !== null) return false;
  const gate = q.scope?.gate ?? q.header;
  return gate === null || !SCOPE_NO_ANSWER.has(gate);
}

/** The lane a held lane waits for after a Serialize answer (`waits_for`), or `null` when it waits for none. */
export function laneWaitsFor(questions: readonly LaneQuestion[]): string | null {
  for (const q of questions) if (q.scope !== undefined && q.scope.waits_for !== null) return q.scope.waits_for;
  return null;
}

/** Why a held lane shows no buttons, or `null` when it does. */
function scopeReadOnlyWords(q: LaneQuestion, scope: ScopeHoldView): string | null {
  if (scope.answerable) return null;
  if (scope.waits_for !== null || scope.gate === "scope_clear" || scope.gate === "scope_wait") return null;
  if (q.options.length === 0) return "Loomwright can't read this lane's scope now, so it offers nothing to choose. Decide it with Loomwright.";
  return `Deciding a held lane here needs Loomwright ${SCOPE_QUESTION_MIN_VERSION} or later. Update Loomwright, or decide it with Loomwright.`;
}

/** A lane held before it writes code: Loomwright's question, its re-check and its own options (the Queue tab and the Lanes page). */
export function ScopeHoldRow({ api, workspace, parentRunId, q, scope, onAnswered }: { readonly api: StudioBridge; readonly workspace: number; readonly parentRunId: string; readonly q: LaneQuestion; readonly scope: ScopeHoldView; readonly onAnswered: (outcome: ScopeOutcome | null) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const answer = async (label: string): Promise<void> => {
    setBusy(label);
    setProblem(null);
    const reply = await answerLane(api, workspace, { parent_run_id: parentRunId, lane: q.lane, tool_use_id: q.tool_use_id, label });
    setBusy(null);
    if (reply.kind === "ok") onAnswered({ lane: q.lane, answer: reply.body });
    else {
      setProblem(replyFailed(reply, { action: "Answer a lane's question", request: "POST /loomwright/workspaces/:id/lanes/answer", undone: "nothing was sent", check: "Read the lane before you answer it again." }));
      onAnswered(null);
    }
  };
  const options = scope.answerable ? q.options : [];
  const readOnly = scopeReadOnlyWords(q, scope);
  return (
    <li className="loomwright-item loomwright-scope-hold" data-testid="loomwright-lane-scope-hold" data-lane={q.lane} data-answerable={scope.answerable ? "true" : "false"}>
      <span>
        <Badge tone="attention">{`${safe(q.lane)} held`}</Badge>
        {scope.gate === null ? null : <span className="loomwright-mono">{` ${safe(scope.gate)}`}</span>}
        {` ${safe(scopeHoldWords(q, scope))}`}
      </span>
      {scope.answerable && q.question !== null ? (
        <span className="loomwright-quiet" data-testid="loomwright-lane-scope-question">
          {safe(q.question)}
        </span>
      ) : null}
      {scope.check === null || scope.check.length === 0 ? null : (
        <ul className="loomwright-items" aria-label={`What ${safe(q.lane)} shares`} data-testid="loomwright-lane-scope-check">
          {scope.check.map((l, i) => (
            <li key={i} className="loomwright-quiet loomwright-mono">
              {safe(l)}
            </li>
          ))}
        </ul>
      )}
      <span className="loomwright-start">
        {readOnly === null ? null : (
          <span className="loomwright-quiet" data-testid="loomwright-lane-scope-readonly">
            {readOnly}
          </span>
        )}
        {options.map((label) => (
          <Button key={label} size="row" variant="secondary" loading={busy === label} disabled={busy !== null} onClick={() => void answer(label)} data-testid="loomwright-lane-answer">
            {safe(label)}
          </Button>
        ))}
        {scope.answerable && scope.in_approvals === true ? <span className="loomwright-quiet">Also in Approvals.</span> : null}
        <FailureText failure={problem} className="loomwright-problem" />
      </span>
    </li>
  );
}

/** The owner's last scope answer: its outcome in words, and Loomwright's own lines (a merge to run, for one). */
export function ScopeOutcomeNote({ outcome }: { readonly outcome: ScopeOutcome }) {
  const lines = outcome.answer.status === "integrate" ? (outcome.answer.lines ?? []) : [];
  return (
    <div className="loomwright-item" role="status" data-testid="loomwright-lane-scope-outcome" data-status={outcome.answer.status ?? "done"}>
      <span>{safe(outcome.answer.line)}</span>
      {lines.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Loomwright's answer">
          {lines.map((l, i) => (
            <li key={i} className="loomwright-mono">
              {safe(l)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A question of a run the Queue tab shows as a run card: while it has a pending kernel-held card, the run card's
 * "Waiting on you" form answers it, so this is one line pointing there; otherwise its own row.
 */
function OnCardQuestion(props: { readonly api: StudioBridge; readonly workspace: number; readonly parentRunId: string; readonly q: LaneQuestion; readonly onAnswered: () => void }) {
  const approvals = useResource("approvals", props.api);
  if (pendingLaneCards(approvals?.data?.approvals, props.parentRunId, props.q.lane).length === 0) return <QuestionRow {...props} />;
  return (
    <li className="loomwright-item" data-testid="loomwright-lane-question-on-card" data-lane={props.q.lane}>
      {`${safe(props.q.lane)} asks: answer it under "Waiting on you" on the run's card above.`}
    </li>
  );
}

/** One parallel run: its lanes, tokens, last stop and questions. */
function LaneRunCard({ api, workspace, run, onCard, onChanged }: { readonly api: StudioBridge; readonly workspace: number; readonly run: LaneRunView; readonly onCard: boolean; readonly onChanged: () => void }) {
  const [outcome, setOutcome] = useState<ScopeOutcome | null>(null);
  return (
    <div className="loomwright-lane-run" data-testid="loomwright-lane-run" data-run={run.parent_run_id}>
      <p className="loomwright-item">
        <span className="loomwright-mono">{safe(run.parent_run_id)}</span>
        {run.settled ? <Badge tone="neutral">Finished</Badge> : <Badge tone="accent">Lanes</Badge>}{" "}
        <a className="loomwright-link" href={lanesLink(workspace, run.parent_run_id)} data-testid="loomwright-lane-run-open">
          Open the Lanes page
        </a>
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
          {foldTries(run.lanes).map(({ lane: l, tries }) => (
            <li key={l.lane} className="loomwright-item" data-testid="loomwright-lane" data-lane={l.lane} data-state={l.state}>
              <span className="loomwright-mono">{safe(l.lane)}</span>
              {` ${l.put_off === undefined ? safe(l.state) : putOffWords(l.put_off)}`}
              {l.item === null ? null : <span className="loomwright-quiet">{` ${safe(l.item)}`}</span>}
              {" "}
              <PrLink api={api} pr={l.pr} />
              <span className="loomwright-quiet">{` ${tokenWords(l.counted_tokens)}${l.partial ? " or more (a session ended with no result)" : ""}`}</span>
              {l.put_off !== undefined ? <span className="loomwright-quiet">{` ${safe(l.put_off.reason)}`}</span> : l.reason === null ? null : <span className="loomwright-quiet">{` (${safe(l.reason)})`}</span>}
              <EarlierTries tries={tries} />
            </li>
          ))}
        </ul>
      )}
      {run.questions.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Lane questions" data-testid="loomwright-lane-questions">
          {run.questions.map((q) =>
            q.scope === undefined ? (
              onCard ? (
                <OnCardQuestion key={`${q.lane}:${q.tool_use_id}`} api={api} workspace={workspace} parentRunId={run.parent_run_id} q={q} onAnswered={onChanged} />
              ) : (
                <QuestionRow key={`${q.lane}:${q.tool_use_id}`} api={api} workspace={workspace} parentRunId={run.parent_run_id} q={q} onAnswered={onChanged} />
              )
            ) : (
              <ScopeHoldRow
                key={`${q.lane}:${q.tool_use_id}`}
                api={api}
                workspace={workspace}
                parentRunId={run.parent_run_id}
                q={q}
                scope={q.scope}
                onAnswered={(o) => {
                  setOutcome(o);
                  onChanged();
                }}
              />
            ),
          )}
        </ul>
      )}
      {outcome === null ? null : <ScopeOutcomeNote outcome={outcome} />}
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

/**
 * The Queue tab's lanes section: nothing while no kernel-started parallel run exists in this checkout. `onCard` is the
 * runs the tab shows as run cards (their questions with a pending card are answered there).
 */
export function LaneRuns({ api, workspace, pollMs, onCard = [] }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number; readonly onCard?: readonly string[] }) {
  const { read, reload } = usePolledRead(`lanes:${workspace}`, () => readLanes(api, workspace), (body) => body.runs.some((r) => !r.settled), pollMs);
  const runs = read.lastOk?.runs ?? [];
  if (runs.length === 0 && (read.latest === undefined || read.latest.kind === "ok")) return null;
  return (
    <section className="loomwright-group" aria-label="Parallel lanes" data-testid="loomwright-lane-runs">
      <h3 className="loomwright-label">Parallel lanes</h3>
      {read.latest !== undefined && read.latest.kind !== "ok" ? <Unreadable latest={read.latest} route="GET /loomwright/workspaces/:id/lanes">{(why) => <Note testId="loomwright-lanes-stale">{`The lanes can't be read: ${why}.`}</Note>}</Unreadable> : null}
      {runs.map((run) => (
        <LaneRunCard key={run.lane_run} api={api} workspace={workspace} run={run} onCard={onCard.includes(run.parent_run_id)} onChanged={reload} />
      ))}
    </section>
  );
}
