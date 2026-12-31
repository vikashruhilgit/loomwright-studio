// The thread's actionable cards: a pending approval (EventCard's approval
// variant, with a link to what it is about), the playbook card and the trigger
// card. The charter card (a held `kernel_agent_create` or `kernel_agent_update`)
// lives in `CharterCard.tsx` and is re-exported here. Each action is one contract write
// through the bridge; a refusal shows the kernel's words as text and leaves
// the card in place. Every kernel string is a React text child only.
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import type { Approval, PlaybookListing, RoutePath, StudioBridge, Trigger } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { CardHeader, cardTitle } from "../../components/EventCard/CardHeader";
import { EventCard } from "../../components/EventCard/EventCard";
import { POLICY_FIELDS, PolicyEditor, modePolicyRow, policyRows, provenance } from "../../components/PlaybookPolicy/PlaybookPolicy";
import type { PolicyField } from "../../components/PlaybookPolicy/PlaybookPolicy";
import type { ResourceName } from "../../store/resources";
import { MEMORY_ALWAYS_REFUSED, isMemoryProposal } from "../approvals/MemoryProposalCard";
import { accessRequestOf } from "../approvals/AccessRequestCard";
import { type EmailApproval, EmailCard, emailApprovalOf, emailTitle } from "../approvals/EmailCard";
import { setupCardOf, setupTitle, waitingSentence } from "../approvals/setup-approval";
import { ModelQuestionForm } from "../approvals/ModelQuestionCard";
import { StopForm } from "../approvals/StopCard";
import { stopCardOf, stopTitle } from "../approvals/stop-card";
import { modelQuestionOf, modelQuestionTitle } from "../approvals/model-question";
import { SKILL_ALWAYS_REFUSED, isSkillProposal } from "../approvals/SkillProposalCard";
import { EMPTY_DRAFT, incompleteText, waiverNoteMissing, QuestionCard, laneQuestionOf, ownerQuestionsOf, questionBody, questionComplete } from "../approvals/QuestionCard";
import type { OwnerQuestion, QuestionDraft } from "../approvals/QuestionCard";
import { CardAdvicePanel } from "../approvals/CardAdvice";
import { HelpHoldLine, useCardHelp } from "../approvals/HelpMeDecide";
import { printable } from "../approvals/printable";
import { HELD_ALWAYS_REFUSED, MERGE_ALWAYS_REFUSED, approvalLink, approvalSourceText, heldChoiceLabels, isMergeApproval } from "../approvals/subject";
import { ALWAYS_INELIGIBLE, alwaysRefusalFor } from "../approvals/kernel-mirror";
import { loomwrightStepWords } from "../approvals/loomwright-step";
import { type CardRefusal, Refusal, SettledLine, approvalChanges, settledBy, useCardAction } from "./cardActions";
import { type WriteOutcome, focusLost, navigate, rehashIfCurrent, triggerSchedule, triggerState, when, write } from "./model";

export { CharterCard } from "./CharterCard";
export type { CharterCardProps } from "./CharterCard";
import { useQuestionDraft } from "../approvals/question-drafts";

export { ALWAYS_INELIGIBLE };

export const LAST_DRY_RUN_GAP = "Last dry run: not available from the kernel yet";

export interface ApprovalCardProps {
  readonly api: StudioBridge;
  readonly approval: Approval;
  /** The agent whose thread this is. */
  readonly agent: string;
  /** The kernel's playbooks, for the link's slug; `undefined` while unread. */
  readonly playbooks: readonly PlaybookListing[] | undefined;
  /** The kernel took the owner's answer: a screen that keeps its own list drops the card now. */
  readonly onAnswered?: () => void;
}

/** What a card says once an answer came back: nothing, a refusal under it, or that it already had its answer (in place of its buttons). */
function useAnswer(onAnswered: (() => void) | undefined, question = false) {
  const [refusal, setRefusal] = useState<CardRefusal>("");
  const [settled, setSettled] = useState<string | undefined>(undefined);
  const land = (outcome: WriteOutcome<unknown>): void => {
    const already = settledBy(outcome, question);
    setSettled(already);
    setRefusal(outcome.ok || already !== undefined ? "" : outcome.failure);
    if (outcome.ok) onAnswered?.();
  };
  return { refusal, setRefusal, settled, land };
}

/**
 * A pending approval, inline at the end of the thread, with a link to what it is about when it names one. A question
 * (a run's `AskUserQuestion`, or a lane question the kernel holds, item 12) is answered with its own options instead.
 */
export function ApprovalCard(props: ApprovalCardProps) {
  // D304: read and answered on the Approvals screen only.
  if (setupCardOf(props.approval) !== undefined) return <SetupLinkCard approval={props.approval} />;
  if (stopCardOf(props.approval) !== undefined) return <StopApprovalCard {...props} />;
  if (modelQuestionOf(props.approval) !== undefined) return props.approval.requesting_agent === props.agent ? <ModelQuestionApprovalCard {...props} /> : null;
  const questions = ownerQuestionsOf(props.approval);
  // Another agent's approval renders nothing in this thread, a question included (EventCard's own rule).
  if (questions !== undefined) return props.approval.requesting_agent === props.agent ? <QuestionApprovalCard {...props} questions={questions} /> : null;
  const email = emailApprovalOf(props.approval);
  if (email !== undefined) return props.approval.requesting_agent === props.agent ? <EmailApprovalCard {...props} email={email} /> : null;
  return <ActionApprovalCard {...props} />;
}

/** A process that looks stuck (D318), as on the Approvals screen. */
function StopApprovalCard({ api, approval, onAnswered }: ApprovalCardProps) {
  const [settled, setSettled] = useState(false);
  const card = stopCardOf(approval);
  if (card === undefined) return null;
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <div className="eventcard-approval" role="group" aria-label={cardTitle(approval.id, stopTitle(card))}>
        <CardHeader id={approval.id} title={stopTitle(card)} settled={settled} />
        <div className="eventcard-approval-body">
          {settled ? (
            <SettledLine text="Answered." />
          ) : (
            <StopForm
              api={api}
              approval={approval}
              card={card}
              onAnswered={() => {
                setSettled(true);
                onAnswered?.();
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** The question which model reads the pages of a browser task (D319), as on the Approvals screen. */
function ModelQuestionApprovalCard({ api, approval, onAnswered }: ApprovalCardProps) {
  const [settled, setSettled] = useState(false);
  const question = modelQuestionOf(approval);
  if (question === undefined) return null;
  const title = modelQuestionTitle(question);
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <div className="eventcard-approval" role="group" aria-label={cardTitle(approval.id, title)}>
        <CardHeader id={approval.id} title={title} settled={settled} />
        <div className="eventcard-approval-body">
          {settled ? (
            <SettledLine text="Answered." />
          ) : (
            <ModelQuestionForm
              api={api}
              approval={approval}
              question={question}
              onAnswered={() => {
                setSettled(true);
                onAnswered?.();
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** A changed setup (D304): what waits, and the way to it. */
function SetupLinkCard({ approval }: { readonly approval: Approval }) {
  const card = setupCardOf(approval);
  if (card === undefined) return null;
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <div className="eventcard-approval" role="group" aria-label={cardTitle(approval.id, setupTitle(card))}>
        <CardHeader id={approval.id} title={setupTitle(card)} settled={approval.status !== "pending"} />
        <div className="eventcard-approval-body">
          <p className="eventcard-approval-reason">{waitingSentence(card)}</p>
        </div>
        <div className="eventcard-approval-actions">
          <button type="button" className="eventcard-btn eventcard-btn-primary" onClick={() => navigate(`#/approvals/${approval.id}`)}>
            Review the change
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Item 12: a question in the thread, answered as on the Approvals screen. Before this, Chat drew every approval with
 * Allow once / Always / Deny: Allow once posted no answers (the kernel refuses a question approved without them,
 * `invalid_approval`) and Always can never answer one, so card 117 ("Lane L6 asks: SUP-OVERLAP") had no answer here.
 * The Approvals screen's `QuestionCard` shows the options and the note; Submit sends the same request its Answer does
 * (`POST /approvals/:id/approve` with `decision: "once"`, `answers`, `notes`), and Decline its deny. No Always, ever.
 */
function QuestionApprovalCard({ api, approval, agent, questions, onAnswered }: ApprovalCardProps & { readonly questions: readonly OwnerQuestion[] }) {
  const { refusal, setRefusal, settled, land } = useAnswer(onAnswered, true);
  const [draft, setDraft] = useQuestionDraft(approval.id);
  const { busy, act } = useCardAction();
  const help = useCardHelp(api, approval);
  const changes = approvalChanges(agent);
  const params = { id: approval.id };
  // D169: `answer` is a draft sent in place of the form's (a click on the card's advice), `recommended` when it is the
  // card's one-click recommendation (the kernel checks it again).
  const submit = (answer?: { readonly draft: QuestionDraft; readonly recommended: boolean }): void => {
    const sent = answer?.draft ?? draft;
    if (!questionComplete(questions, sent)) {
      setRefusal(incompleteText(questions, sent));
      return;
    }
    act("once", async () => {
      const body = { decision: "once", ...questionBody(questions, sent), ...(answer?.recommended === true ? { recommended: true } : {}) };
      const outcome = await write(api, "/approvals/:id/approve", params, body, changes);
      if (outcome.ok) setDraft(EMPTY_DRAFT);
      land(outcome);
    });
  };
  const decline = (): void =>
    act("deny", async () => {
      land(await write(api, "/approvals/:id/deny", params, undefined, changes));
    });
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <div className="eventcard-approval" role="group" aria-label={cardTitle(approval.id, /^Question:/.test(approval.action) ? approval.action : `Question: ${approval.action}`)}>
        <CardHeader id={approval.id} title={approval.action} settled={settled !== undefined} />
        <div className="eventcard-approval-body">
          <CardAdvicePanel approval={approval} questions={questions} onSend={(d, recommended) => submit({ draft: d, recommended })} draft={draft} onDraft={setDraft} busy={busy === "once"} disabled={busy !== null || settled !== undefined} help={help}>
            <QuestionCard approval={approval} questions={questions} draft={draft} onChange={setDraft} disabled={busy !== null || settled !== undefined} verb="Submit" />
          </CardAdvicePanel>
          {/* A lane question has no requester in chat: the card's own line names the lane and its run. */}
          {laneQuestionOf(approval) === undefined ? <p className="eventcard-approval-reason">{approvalSourceText(approval)}</p> : null}
        </div>
        <div className="eventcard-approval-actions">
          {settled !== undefined ? (
            <SettledLine text={settled} />
          ) : (
            <>
              <button type="button" className="eventcard-btn eventcard-btn-primary" disabled={busy !== null || waiverNoteMissing(questions, draft)} onClick={() => submit()}>
                Submit
              </button>
              <button type="button" className="eventcard-btn eventcard-btn-danger" disabled={busy !== null} onClick={decline}>
                Decline
              </button>
            </>
          )}
          <button type="button" className="eventcard-btn eventcard-btn-ghost" onClick={() => navigate("#/approvals")}>
            Full payload
          </button>
        </div>
        {settled !== undefined ? null : <HelpHoldLine state={help} disabled={busy !== null} />}
      </div>
      <Refusal refusal={refusal} />
    </div>
  );
}

/** An email to send (D220): the whole email, as on the Approvals screen, with the kernel's answers. */
function EmailApprovalCard({ api, approval, agent, email, onAnswered }: ApprovalCardProps & { readonly email: EmailApproval }) {
  const { refusal, settled, land } = useAnswer(onAnswered);
  const { busy, act } = useCardAction();
  const held = heldChoiceLabels(approval);
  const answer = (path: "/approvals/:id/approve" | "/approvals/:id/deny", gmailAlways = false): void =>
    act(path, async () => {
      land(await write(api, path, { id: approval.id }, path === "/approvals/:id/approve" ? { decision: "once", ...(gmailAlways ? { gmail_always: true } : {}) } : undefined, approvalChanges(agent)));
    });
  const title = emailTitle(approval, email);
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <div className="eventcard-approval" role="group" aria-label={cardTitle(approval.id, title)}>
        <CardHeader id={approval.id} title={title} settled={settled !== undefined} />
        <div className="eventcard-approval-body">
          <EmailCard api={api} approval={approval} email={email} />
        </div>
        <div className="eventcard-approval-actions">
          {settled !== undefined ? (
            <SettledLine text={settled} />
          ) : (
            <>
              <button type="button" className="eventcard-btn eventcard-btn-primary" disabled={busy !== null || held === undefined} onClick={() => answer("/approvals/:id/approve")}>
                {held?.once ?? "Send"}
              </button>
              {approval.gmail_always === undefined || approval.email_needs !== undefined ? null : (
                <button type="button" className="eventcard-btn eventcard-btn-secondary" disabled={busy !== null} onClick={() => answer("/approvals/:id/approve", true)}>
                  {printable(approval.gmail_always.label)}
                </button>
              )}
              <button type="button" className="eventcard-btn eventcard-btn-danger" disabled={busy !== null} onClick={() => answer("/approvals/:id/deny")}>
                {held?.deny ?? "Don't send"}
              </button>
            </>
          )}
          <button type="button" className="eventcard-btn eventcard-btn-ghost" onClick={() => navigate(`#/approvals/${approval.id}`)}>
            Open in Approvals
          </button>
        </div>
      </div>
      <Refusal refusal={refusal} />
    </div>
  );
}

/** Any other pending approval: EventCard's Allow once / Always / Deny, or a kernel-held card's own two answers (D107). */
function ActionApprovalCard({ api, approval, agent, playbooks, onAnswered }: ApprovalCardProps) {
  const { refusal, setRefusal, settled, land } = useAnswer(onAnswered);
  // EventCard's approval buttons take no `loading`, so the guard only drops repeats here.
  const { act } = useCardAction();
  const changes = approvalChanges(agent);
  const params = { id: approval.id };
  const link = approvalLink(approval, playbooks);
  const merge = isMergeApproval(approval);
  const memory = isMemoryProposal(approval);
  const skill = isSkillProposal(approval);
  // D107: a kernel-held card (the run-login card's Retry / Leave it, ...) says what the kernel will do, and has no Always.
  const held = heldChoiceLabels(approval);
  const access = accessRequestOf(approval);
  const step = loomwrightStepWords(approval);
  const summary = access?.lines.map((l) => (l.label === undefined ? l.text : `${l.label}: ${l.text}`)).join("\n") ?? approval.display ?? step?.lines.join("\n");
  const decide = (decision: "once" | "always"): void =>
    act(decision, async () => {
      land(await write(api, "/approvals/:id/approve", params, { decision }, changes));
    });
  return (
    <div className="chat-approval" data-approval={approval.id}>
      <EventCard
        variant="approval"
        threadAgent={agent}
        approval={{
          id: String(approval.id),
          requestingAgent: approval.requesting_agent,
          title: access?.title ?? step?.title ?? approval.action,
          // With nothing more to say than the title, the card doesn't say it twice.
          ...(summary === undefined ? {} : { summary }),
          reason: approvalSourceText(approval),
        }}
        onAllowOnce={() => decide("once")}
        // A merge, a memory proposal or a skill proposal is asked every time, and a card no playbook asked for can't have a
        // standing allowance: no Always button, as on the Approvals screen, and ⇧A says why and sends nothing.
        offerAlways={held === undefined && !merge && !memory && !skill && alwaysRefusalFor(approval) === undefined}
        {...(settled === undefined ? {} : { settled: <SettledLine text={settled} /> })}
        {...(held === undefined ? {} : { allowLabel: held.once, denyLabel: held.deny })}
        onAlways={() => {
          if (held !== undefined) {
            setRefusal(HELD_ALWAYS_REFUSED);
            return;
          }
          if (merge) {
            setRefusal(MERGE_ALWAYS_REFUSED);
            return;
          }
          if (memory) {
            setRefusal(MEMORY_ALWAYS_REFUSED);
            return;
          }
          if (skill) {
            setRefusal(SKILL_ALWAYS_REFUSED);
            return;
          }
          // The app sees only this part of the kernel's `alwaysRefusal`; the kernel's 409 covers the rest.
          const ineligible = alwaysRefusalFor(approval);
          if (ineligible !== undefined) {
            setRefusal(ineligible);
            return;
          }
          decide("always");
        }}
        onDeny={() =>
          act("deny", async () => {
            land(await write(api, "/approvals/:id/deny", params, undefined, changes));
          })
        }
        onFullPayload={() => navigate("#/approvals")}
      />
      {/* A link, not a button: it only navigates. The same href again still scrolls to the card. */}
      {link === undefined ? null : (
        <a className="chat-approval-link" href={link.href} data-testid="chat-approval-link" onClick={() => rehashIfCurrent(link.href)}>{link.text}</a>
      )}
      <Refusal refusal={refusal} />
    </div>
  );
}

/** A value and its provenance tag, as text. */
function FieldValue({ value, setBy, mono = false }: { readonly value: string; readonly setBy?: string | null; readonly mono?: boolean }) {
  const tag = setBy === undefined ? "" : provenance(setBy);
  return (
    <span className="chat-kv-value">
      <span className={mono ? "chat-mono" : undefined}>{value}</span>
      {tag === "" ? null : <span className={tag === "proposed" ? "chat-tag proposed" : "chat-tag owner"}>{tag}</span>}
    </span>
  );
}

function Field({ label, value, setBy, mono = false }: { readonly label: string; readonly value: string; readonly setBy?: string | null; readonly mono?: boolean }) {
  return (
    <>
      <dt>{label}</dt>
      <dd data-field={label}>
        <FieldValue value={value} setBy={setBy} mono={mono} />
      </dd>
    </>
  );
}

/** The kernel has no owner route that turns a disabled playbook back on (only an approved draft is enabled). */
export const TURN_ON_GAP = "Turn on: not available from the kernel";

/** The Turn off write's path, which is also its key in the card's in-flight guard. */
const OFF = "/playbooks/:id/off";

function playbookChanges(agent: string): ResourceName[] {
  return ["playbooks", "triggers", `thread:${agent}`];
}

export interface PlaybookCardProps {
  readonly api: StudioBridge;
  readonly playbookId: number;
  readonly playbook: PlaybookListing | undefined;
  readonly trigger: Trigger | undefined;
  readonly agent: string;
  /** The name of the agent that does the playbook's work; its id when absent. */
  readonly ownerName?: string | undefined;
}

/**
 * A playbook named by a `playbook_created` / `playbook_updated` card: its
 * policy, each value's provenance (an unset value reads "not set"), an Edit on
 * each owner-settable row, and its actions. No Enable: enabling stays an
 * approval. A disabled playbook keeps its card (the list is read with
 * `all=1`) with no Run now or Turn off (the kernel runs only an enabled one),
 * and still offers each row's Set (the kernel keeps it disabled).
 */
export function PlaybookCard({ api, playbookId, playbook, trigger, agent, ownerName }: PlaybookCardProps) {
  const [refusal, setRefusal] = useState<CardRefusal>("");
  // While a write is pending, which editor is open never changes (every Edit, and the open
  // editor's Cancel and Escape, wait for the answer), so a Set's answer is always its own editor's.
  // The one exception, a Turn off whose list already says disabled, has no Set pending (`editHeld`).
  const [editing, setEditing] = useState<PolicyField | null>(null);
  const { busy, act } = useCardAction();
  const editRefs = useRef(new Map<PolicyField, HTMLButtonElement>());
  const cardRef = useRef<HTMLElement>(null);
  // Opening or closing a row's editor, or a Turn off swapping the actions for the Turn on gap,
  // unmounts the focused control: say where focus goes ("card": the first row's control).
  const focusAfterSwap = useRef<PolicyField | "card" | null>(null);
  const status = playbook?.status;
  // Keyed on the status too. A Turn off arms "card" before its write, and the target waits, still
  // armed, for the render that swaps the actions out, whichever lands first: the write's answer or
  // the refetched list that disables the playbook (the feed's playbook_disabled can beat the answer).
  useLayoutEffect(() => {
    const target = focusAfterSwap.current;
    if (target === null || (target === "card" && status !== "disabled")) return;
    focusAfterSwap.current = null;
    if (!focusLost()) return;
    if (target !== "card") {
      editRefs.current.get(target)?.focus();
      return;
    }
    // The first row's Edit, or its editor's field when that row is open: focus stays in the card.
    for (const field of POLICY_FIELDS) {
      const control =
        field === editing ? cardRef.current?.querySelector<HTMLElement>('[data-editing="true"] .field-control') : editRefs.current.get(field);
      if (control === null || control === undefined || (control instanceof HTMLButtonElement && control.disabled)) continue;
      control.focus();
      return;
    }
  }, [editing, status]);
  if (playbook === undefined) {
    return (
      <section className="chat-card" aria-label={`Playbook ${playbookId}`}>
        <p className="chat-card-meta">Playbook {playbookId} is not in the kernel's playbook list.</p>
      </section>
    );
  }
  const params = { id: playbook.id };
  const changes = playbookChanges(agent);
  const run = (path: RoutePath, body?: unknown): void =>
    act(path, async () => {
      // A disabled playbook has no actions row: the focused Turn off unmounts once the list says
      // disabled, which may be before this write answers. Armed only once the guard let the write
      // through; a refusal disarms it, so a stale target never moves focus later.
      if (path === OFF) focusAfterSwap.current = "card";
      const outcome = await write(api, path, params, body, changes);
      setRefusal(outcome.ok ? "" : outcome.failure);
      if (!outcome.ok && focusAfterSwap.current === "card") focusAfterSwap.current = null;
    });
  const confirm = (field: PolicyField, value: string): void =>
    act(`set:${field}`, async () => {
      const outcome = await write(api, "/playbooks/:id/set", params, { field, value }, changes);
      if (!outcome.ok) {
        // The row stays in edit mode with the owner's text, under the kernel's words.
        setRefusal(outcome.failure);
        return;
      }
      setRefusal("");
      focusAfterSwap.current = field;
      setEditing(null);
    });
  const cancel = (field: PolicyField): void => {
    focusAfterSwap.current = field;
    setEditing(null);
  };
  const disabled = playbook.status === "disabled";
  // A control that cannot act while another write is pending says so (the guard would drop it).
  const heldFor = (key: string): boolean => busy !== null && busy !== key;
  // Once the list says disabled, a pending Turn off has nothing left to change on this card (its
  // answer sets only the refusal line), so it no longer holds the row Edits: the one Turn off's
  // focus moves to stays focusable, whether the answer or the list landed first.
  const editHeld = (field: PolicyField): boolean => heldFor(`set:${field}`) && !(disabled && busy === OFF);
  return (
    <section ref={cardRef} className="chat-card chat-playbook" aria-label={`Playbook ${playbook.slug}`} data-playbook={playbook.id}>
      <div className="chat-card-head">
        <span className="chat-card-title">{playbook.name}</span>
        <span className="chat-card-meta chat-mono">{playbook.slug}</span>
        <span className="chat-card-meta">{playbook.status}</span>
      </div>
      <dl className="chat-kv">
        <Field label="Intent" value={playbook.intent} />
        {/* D324: when it looks, what counts and who does it, in plain words; the limits are the rows below. */}
        {trigger?.watch === undefined ? null : (
          <>
            <Field label="Starts when" value={trigger.watch.waits} />
            <Field label="What counts" value={trigger.watch.counts} />
            <Field label="When it looks" value={trigger.watch.looks} />
            <Field label="Who does it" value={ownerName ?? playbook.owning_agent} />
          </>
        )}
        <Field
          label={trigger?.watch === undefined ? "Trigger" : "Next look"}
          value={
            trigger === undefined
              ? playbook.trigger_id === null
                ? "none"
                : `trigger ${playbook.trigger_id}`
              : trigger.watch !== undefined
                ? trigger.next_fire_at === null
                  ? "not scheduled"
                  : when(trigger.next_fire_at)
                : `${trigger.kind}${trigger.next_fire_at === null ? "" : ` · next ${when(trigger.next_fire_at)}`}`
          }
        />
        {policyRows(playbook).map((row) => (
          <Fragment key={row.field}>
            <dt>{row.label}</dt>
            <dd className="chat-kv-row" data-field={row.label} data-editing={editing === row.field ? "true" : undefined}>
              {editing === row.field ? (
                <PolicyEditor
                  row={row}
                  busy={busy === `set:${row.field}`}
                  held={busy !== null}
                  onConfirm={(value) => confirm(row.field, value)}
                  onCancel={() => cancel(row.field)}
                />
              ) : (
                <>
                  <FieldValue value={row.shown} setBy={row.setBy} mono={row.mono} />
                  <Button
                    variant="ghost"
                    size="row"
                    className="chat-kv-edit"
                    aria-label={`Edit ${row.name}`}
                    // Its own Set's answer may render it before the guard clears: it stays focusable for that.
                    disabled={editHeld(row.field)}
                    ref={(el) => {
                      if (el === null) editRefs.current.delete(row.field);
                      else editRefs.current.set(row.field, el);
                    }}
                    onClick={() => setEditing(row.field)}
                  >
                    Edit
                  </Button>
                </>
              )}
            </dd>
          </Fragment>
        ))}
        {/* `mode` (READ_ONLY_POLICY_FIELDS): shown, not edited here; the Playbooks screen edits it, with the live confirm.
            The kernel's default `draft` has no `mode_set_by`, so it reads "not set" (invariant 1). */}
        <Field label="Mode" value={modePolicyRow(playbook).shown} setBy={playbook.mode_set_by} />
        {/* Not owner-settable (`PLAYBOOK_POLICY_FIELDS` has no such field): read-only. */}
        <Field label="API-key fallback" value={playbook.api_key_fallback_json ?? "not set"} setBy={playbook.api_key_fallback_set_by} mono />
      </dl>
      <p className="chat-card-dry">{LAST_DRY_RUN_GAP}</p>
      {disabled ? (
        <p className="chat-card-meta">{TURN_ON_GAP}</p>
      ) : (
        <div className="chat-card-actions">
          <Button variant="primary" size="row" loading={busy === "/playbooks/:id/run"} disabled={heldFor("/playbooks/:id/run")} onClick={() => run("/playbooks/:id/run")}>
            Run now
          </Button>
          <Button variant="secondary" size="row" loading={busy === OFF} disabled={heldFor(OFF)} onClick={() => run(OFF)}>
            Turn off
          </Button>
        </div>
      )}
      {trigger === undefined ? null : <TriggerCard api={api} trigger={trigger} agent={agent} nested />}
      <Refusal refusal={refusal} />
    </section>
  );
}

export interface TriggerCardProps {
  readonly api: StudioBridge;
  readonly trigger: Trigger;
  readonly agent: string;
  /** Shown inside a playbook card. */
  readonly nested?: boolean;
}

/**
 * A trigger: its kind, schedule, next fire, text and state (on, off, or off ·
 * spent), with On and Off. A past `once` asks the owner once before it fires.
 */
export function TriggerCard({ api, trigger, agent, nested = false }: TriggerCardProps) {
  const [refusal, setRefusal] = useState<CardRefusal>("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const { busy, act } = useCardAction();
  const onRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Swapping the actions for the confirm group (and back) unmounts the focused button: say where focus goes.
  const focusAfterSwap = useRef<"on" | "cancel" | null>(null);
  useLayoutEffect(() => {
    const target = focusAfterSwap.current;
    focusAfterSwap.current = null;
    if (target === null || !focusLost()) return;
    (target === "on" ? onRef : cancelRef).current?.focus();
  }, [confirm]);
  const params = { id: trigger.id };
  const changes: ResourceName[] = ["triggers", "playbooks", `thread:${agent}`];
  const turnOn = (confirmed: boolean): void =>
    act(confirmed ? "confirm" : "on", async () => {
      const outcome = await write(api, "/triggers/:id/on", params, confirmed ? { confirm: true } : {}, changes);
      if (!outcome.ok && outcome.code === "needs_confirmation" && !confirmed) {
        setRefusal("");
        // Cancel, not Turn on and fire: a stray Enter must not fire the trigger.
        focusAfterSwap.current = "cancel";
        setConfirm(outcome.text);
        return;
      }
      if (confirmed) focusAfterSwap.current = "on";
      setConfirm(null);
      setRefusal(outcome.ok ? "" : outcome.failure);
    });
  const state = triggerState(trigger);
  return (
    <section
      className={nested ? "chat-card chat-trigger nested" : "chat-card chat-trigger"}
      aria-label={`Trigger ${trigger.id}`}
      data-trigger={trigger.id}
      data-state={state}
    >
      <div className="chat-card-head">
        <span className="chat-card-title">Trigger {trigger.id}</span>
        <span className="chat-card-meta">{trigger.kind}</span>
        <span className={state === "on" ? "chat-tag on" : "chat-tag"}>{state === "spent" ? "off · spent" : state}</span>
      </div>
      <p className="chat-card-meta">
        <span data-field="Schedule">{triggerSchedule(trigger)}</span>
        {" · "}
        <span data-field="Next fire">
          {trigger.next_fire_at === null ? (
            "no next fire"
          ) : (
            <>
              next fire <time dateTime={trigger.next_fire_at}>{when(trigger.next_fire_at)}</time>
            </>
          )}
        </span>
      </p>
      <p className="chat-card-text">{trigger.text}</p>
      {confirm === null ? (
        <div className="chat-card-actions">
          <Button variant="secondary" size="row" ref={onRef} loading={busy === "on"} onClick={() => turnOn(false)}>
            On
          </Button>
          <Button
            variant="secondary"
            size="row"
            loading={busy === "off"}
            onClick={() =>
              act("off", async () => {
                const outcome = await write(api, "/triggers/:id/off", params, undefined, changes);
                setRefusal(outcome.ok ? "" : outcome.failure);
              })
            }
          >
            Off
          </Button>
        </div>
      ) : (
        <div className="chat-confirm" role="group" aria-label={`Confirm turning on trigger ${trigger.id}`}>
          <p className="chat-card-text">{confirm} Turn it on anyway?</p>
          <div className="chat-card-actions">
            <Button variant="primary" size="row" loading={busy === "confirm"} onClick={() => turnOn(true)}>
              Turn on and fire
            </Button>
            <Button
              variant="ghost"
              size="row"
              ref={cancelRef}
              onClick={() => {
                focusAfterSwap.current = "on";
                setConfirm(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <Refusal refusal={refusal} />
    </section>
  );
}
