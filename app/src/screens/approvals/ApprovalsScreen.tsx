// The Approvals screen (phase 5 item 15): every pending approval in one
// inbox, the exact payload, and the decision in one key.
//
// - The list pane (`--list-pane-width`, 360px): pending first, oldest first
//   (`requested_at`, then id), then the ones decided here and, on request, the
//   kernel's decided ones (`GET /approvals?all=1`). The selection is an
//   approval id, never a list index, so an approval arriving or leaving never
//   moves it.
// - The detail: the action; the requesting agent and session; where it was
//   requested (`Requested by playbook <slug> v<n>`, or `Requested by Wright in
//   chat`); the cwd; a link to what it is about (`Open playbook <slug>`, `Open
//   in Team`), which only navigates; for a kernel-applied tool, what the kernel
//   will do; the display and the exact payload. Every untrusted field is escaped by
//   `printable` (the kernel's own escaping) and rendered as text in a
//   monospace `<pre>`.
// - A merge approval (`kernel_merge_approval_request`) is drawn as a merge card
//   (`MergeApprovalCard`) above the payload well, and offers only Allow once
//   and Deny: no Always button, the ⇧A command is disabled for it, and
//   `decide()` refuses `always` for it before any request.
// - A memory proposal (`kernel_memory_propose`, wa-f) is drawn by `MemoryProposalCard`
//   (the file, the entry, the evidence as untrusted text) and, like a merge, offers
//   only Allow once and Deny.
// - A skill proposal (`kernel_skill_propose`, D52) is drawn by `SkillProposalCard`
//   (new or replace, read live, with a line diff against the file saved now; the
//   body and evidence as untrusted text) and, like a memory proposal, offers only
//   Allow once and Deny.
// - A held charter create or update whose display has the kernel's plain block
//   (the granted kernel tools by job) is drawn by `CharterDisplay`: that block
//   first, the raw lines beneath in "Kernel tool names, as enforced". Any
//   other display is the escaped `<pre>` as always. On a pending one, a ticket
//   duty's tracker the member can't read yet (phase 8 item 21b) offers Choose access:
//   the tracker's capabilities in words, whose ticks ride on Allow once as
//   `owner_grant` (the same panel as Chat's card; nothing is ticked for the owner).
// - A pending playbook enable (`kernel_playbook_enable`) offers Draft / Live
//   (`EnableModeChoice`, D50), Draft preselected per approval; Allow once sends
//   `mode: "live"` only when the owner chose Live. The choice is offered only
//   when the playbooks listing reads the playbook as Draft: already Live, it says
//   so; while the listing is unread, failed or lacks it, it says the mode is
//   unknown. Neither offers a choice, and Allow once then sends no mode.
// - Decisions: Allow once (A), Always for this playbook (⇧A) and Deny (D),
//   each a registered command (so the ⌘K palette lists it). After a decision:
//   the kernel's applied or refused line, then the message the agent gets
//   (the `approval:<id>` brain message).
// - Grants: every standing grant, `current: false` marked, each with Revoke,
//   which asks first.
//
// The shell hands screens no bridge, so the exported component reads
// `window.api` itself and calls no store hook before that check: with no
// bridge (a unit test of the shell) it renders a plain state, never a throw.
import type { ReadStep } from "../../components/Failure/failure-model";
import { ReadFailure, ReadSentence, type Unread, isDown, unreadOf } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BrowserModelQuestion, SetupCardPayload, StuckCardPayload } from "../../api/contract";
import type { ReactNode, RefObject } from "react";
import type {
  ApiRequest,
  ApiResult,
  Approval,
  ApprovalDecisionResponse,
  ApprovalsResponse,
  BrainMessage,
  Grant,
  McpCapability,
  McpConnectionKind,
  OwnerGrant,
  PlaybookListing,
  RevokeGrantResponse,
  SessionSummary,
  StudioBridge,
} from "../../api/contract";
import { isComposingKey, isEditableTarget } from "../../commands/keyboard";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { cardName, cardTitle } from "../../components/EventCard/CardHeader";
import { FailureLine } from "../../components/Failure/Failure";
import type { FailureReport } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { alreadyAnswered } from "../../components/Failure/failure-model";
import { List } from "../../components/List/List";
import type { ListDataItem } from "../../components/List/List";
import { liveStoreFor, useResource } from "../../store/react";
import type { ResourceError } from "../../store/store";
import { alwaysRefusalFor, kernelWillLine, playbookText } from "./kernel-mirror";
import { CharterAsk } from "../chat/CharterAsk";
import { TrackerPanel, trackerFix } from "../chat/CharterCard";
import { CharterDisplay } from "./CharterDisplay";
import { EnableAlreadyLive, EnableModeChoice, EnableModeUnknown, heldEnableMode } from "./EnableModeChoice";
import type { EnableMode, HeldEnableMode, PlaybooksRead } from "./EnableModeChoice";
import { nextOwnerGrant, trackerLine } from "./charterBlocks";
import { actionTitle, isLimitStop, loomwrightStepWords } from "./loomwright-step";
import { MergeApprovalCard } from "./MergeApprovalCard";
import { HelpHoldLine, useCardHelp } from "./HelpMeDecide";
import { OwnerHold } from "./OwnerHold";
import { SetupApprovalCard } from "./SetupApprovalCard";
import { StopForm, StopOutcome } from "./StopCard";
import { stopCardOf, stopTitle } from "./stop-card";
import { ModelQuestionForm } from "./ModelQuestionCard";
import { memberName, modelOutcome, modelQuestionOf, modelQuestionTitle } from "./model-question";
import { setupCardOf, setupRowWord, setupTitle } from "./setup-approval";
import { MEMORY_ALWAYS_REFUSED, MemoryProposalCard, isMemoryProposal, memoryProposalOf } from "./MemoryProposalCard";
import { deliverySentence } from "./delivery";
import { StandingAnswerPanel } from "./StandingAnswer";
import { EMPTY_DRAFT, QUESTION_ALWAYS_REFUSED, incompleteText, QuestionCard, answeredBySentence, answeredElsewhereSentence, isOwnerQuestion, laneQuestionOf, ownerQuestionsOf, questionBody, questionComplete } from "./QuestionCard";
import type { QuestionDraft } from "./QuestionCard";
import { CardAdvicePanel } from "./CardAdvice";
import { AccessRequestCard, accessRequestOf } from "./AccessRequestCard";
import { EmailCard, OpenInGmail, emailApprovalOf, emailHeading, emailRowTitle, emailTitle, gmailPageIn } from "./EmailCard";
import { SKILL_ALWAYS_REFUSED, SkillProposalCard, isSkillProposal, skillProposalOf } from "./SkillProposalCard";
import { payloadText, printable } from "./printable";
import { HELD_ALWAYS_REFUSED, IN_CHAT, MERGE_ALWAYS_REFUSED, approvalLink, approvalSourceText, approvalSubject, charterDisplayParts, cockpitCardOf, cockpitStarterText, heldChoiceLabels, isCharterApproval, isMergeApproval, mergeApprovalOf } from "./subject";
import "./approvals.css";
import { timeText } from "../../components/format";
import { CopyButton } from "../../components/CopyValue/CopyValue";
import { LoadingLine } from "../../components/Loader/Loader";
import { navigation, useGoneAfterReturn, useKept, usePlaceName } from "../../shell/navigation";
import { useQuestionDrafts } from "./question-drafts";

export { MERGE_ALWAYS_REFUSED };

/** The command ids this screen registers (owner `approvals`). */
export const APPROVAL_COMMANDS = {
  approveOnce: "approvals.approve-once",
  approveAlways: "approvals.approve-always",
  deny: "approvals.deny",
  showGrants: "approvals.show-grants",
  showDecided: "approvals.show-decided",
} as const;

export const EMPTY_TITLE = "Nothing waiting on you.";

const APPROVAL_ROUTE = /^#\/approvals\/([1-9][0-9]{0,15})$/;

/** The approval a `#/approvals/<id>` route names (a notification link, item 17), or `undefined`. */
export function approvalIdFromHash(hash: string): number | undefined {
  const match = APPROVAL_ROUTE.exec(hash);
  const id = match === null ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

type Decision = "once" | "always" | "deny";

const SETUP_NO_KEYS = "Keys don't answer this one. Press a button on the card.";

/** D206: what a list row says about the help asked for on it. */
const HELP_META: Readonly<Record<NonNullable<Approval["help"]>, string>> = { checking: " · checking", ready: " · help ready", failed: " · check didn't finish", out_of_date: " · help out of date", over: "" };

/** A line beside the decision buttons: the kernel's refusal, or why nothing was sent. */
interface Notice {
  readonly tone: "attention" | "danger";
  readonly text: string;
  /** The actual error, when a call failed. */
  readonly report?: FailureReport;
}

type GrantNotice = Pick<Notice, "text" | "report">;

export interface ApprovalsScreenProps {
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

/** The screen. Reads `window.api` defensively: the shell does not pass the bridge to screens. */
export function ApprovalsScreen({ registry = commandRegistry }: ApprovalsScreenProps) {
  const api = (window as unknown as { api?: StudioBridge }).api;
  if (api === undefined) {
    return (
      <div className="approvals approvals-single" data-testid="screen-approvals" data-state="no-bridge">
        <div className="approvals-empty">
          <h2 className="approvals-empty-title">Approvals</h2>
          <p className="approvals-empty-note">This window has no connection to the kernel, so there is nothing to show.</p>
        </div>
      </div>
    );
  }
  return <ApprovalsInbox api={api} registry={registry} />;
}

// ---- helpers ---------------------------------------------------------------------

function byRequested(a: Approval, b: Approval): number {
  return a.requested_at < b.requested_at ? -1 : a.requested_at > b.requested_at ? 1 : a.id - b.id;
}

function byDecidedNewest(a: Approval, b: Approval): number {
  const x = a.decided_at ?? "";
  const y = b.decided_at ?? "";
  return x < y ? 1 : x > y ? -1 : b.id - a.id;
}

/** `HH:MM` in the owner's locale; the raw value, escaped, when it is not a time. */
function clock(iso: string | null): string {
  if (iso === null) return "unknown time";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return printable(iso);
  return timeText(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function decisionWord(a: Approval): string {
  const setup = setupCardOf(a);
  if (setup !== undefined) return a.status !== "pending" ? setupRowWord(a) : typeof a.setup?.left_at === "string" ? "left for later" : "waiting on you";
  if (stopCardOf(a) !== undefined && a.status !== "pending") return a.status === "denied" ? "left running" : "you said yes";
  if (modelQuestionOf(a) !== undefined && a.status !== "pending") return modelOutcome(a).word;
  if (a.status === "pending") return a.owner_hold === undefined ? "waiting on you" : "held for you";
  // 23s: the kernel withdrew it when the owner discarded its run's attempt. Stored as denied, but nobody decided it.
  if (a.withdrawn_for_discard !== undefined) return "withdrawn";
  // D220: what became of the email says more than the answer.
  const email = emailApprovalOf(a);
  if (email !== undefined) return emailTitle(a, email).toLowerCase();
  // D190: answered, but the lane does not have it (yet).
  if (a.lane_delivery?.state === "waiting") return "answered, waiting for the lane";
  if (a.lane_delivery?.state === "lost") return "answer lost, asked again";
  // Item 11: a lane question answered without its card (or the coordinator's copy of one). Stored as an answer.
  if (a.answered_by?.role === "manager") return a.answered_by.mode === "auto" ? "answered by Manager (auto mode)" : "answered by Manager";
  if (a.answered_elsewhere !== undefined) return a.answered_elsewhere.studio_by === null ? "answered outside Studio" : "answered in Studio";
  if (a.status === "denied") return "denied";
  return a.decision === "always" ? "always for this playbook" : "allowed once";
}

function decisionSentence(a: Approval): string {
  const by = a.decided_by === null ? "" : ` by ${printable(a.decided_by)}${a.by_voice === true ? ", by voice" : ""}`;
  const at = a.decided_at === null ? "" : `${a.by_voice === true ? "," : ""} at ${clock(a.decided_at)}`;
  if (a.status !== "pending" && a.withdrawn_for_discard !== undefined) return `Withdrawn: its attempt was discarded${at}.`;
  // D190: a lane question whose answer Loomwright kept says where that answer stands.
  const delivery = a.status === "pending" ? undefined : deliverySentence(a);
  if (delivery !== undefined) return `${delivery}${at === "" ? "" : ` Answered${at}.`}`;
  if (a.status !== "pending" && a.answered_elsewhere !== undefined) return `${answeredElsewhereSentence(a.answered_elsewhere, a.answered_by)}${at === "" ? "" : ` Seen${at}.`}`;
  // D90: a question the Manager (or another crew member) answered says so, never just "allowed once by <name>".
  const chose = a.status === "approved" ? answeredBySentence(a) : undefined;
  if (chose !== undefined && a.answered_by?.role !== "owner") return `${chose.slice(0, -1)}${at}.`;
  if (a.status === "denied") return `Denied${by}${at}.`;
  return `${a.decision === "always" ? "Always allowed for this playbook" : "Allowed once"}${by}${at}.`;
}

/**
 * The cwd the action runs in: the payload's own `cwd`, else the requesting session's, else unknown. Escaped. A cockpit
 * card with none (one written before D171) answers `undefined`: the card shows no cwd rather than "cwd unknown".
 */
function cwdOf(a: Approval, sessions: readonly SessionSummary[] | undefined): string | undefined {
  const fromPayload = typeof a.payload === "object" && a.payload !== null ? (a.payload as { cwd?: unknown }).cwd : undefined;
  if (typeof fromPayload === "string") return printable(fromPayload);
  const session = a.requesting_session === null ? undefined : sessions?.find((s) => s.id === a.requesting_session);
  if (typeof session?.cwd === "string") return printable(session.cwd);
  return cockpitCardOf(a) === undefined && !isLimitStop(a) ? "cwd unknown" : undefined;
}

/** The list row's title: an email card's subject is the owner's to see here, never in the card's `action`. */
function rowTitle(a: Approval): string {
  const setup = setupCardOf(a);
  if (setup !== undefined) return cardTitle(a.id, setupTitle(setup));
  const stop = stopCardOf(a);
  if (stop !== undefined) return cardTitle(a.id, stopTitle(stop));
  const model = modelQuestionOf(a);
  if (model !== undefined) return cardTitle(a.id, modelQuestionTitle(model));
  const email = emailApprovalOf(a);
  return cardTitle(a.id, email === undefined ? (accessRequestOf(a)?.title ?? actionTitle(a)) : emailRowTitle(email));
}

/** The mailbox an email goes from, in the list row (D226). */
function rowFrom(a: Approval): string {
  const mailbox = emailApprovalOf(a)?.mailbox ?? "";
  return mailbox === "" ? "" : `From ${printable(mailbox)}`;
}

/** The list row's who and where: a cockpit card the owner or a signal started names that, else the agent and where it asked. */
function rowWho(a: Approval): string {
  const setup = setupCardOf(a);
  if (setup !== undefined) return printable(setup.project);
  if (stopCardOf(a) !== undefined) return "from System health";
  if (a.started_by === "owner") return "you";
  if (a.started_by === "signal") return "a report signal";
  if (isLimitStop(a)) return "Token limit";
  return `${printable(a.requesting_agent)} · ${a.playbook === null ? IN_CHAT : playbookText(a.playbook)}`;
}

/** The newest `approval:<id>` brain message: what the agent was told. */
function messageFor(id: number, messages: readonly BrainMessage[] | undefined): BrainMessage | undefined {
  const source = `approval:${id}`;
  let found: BrainMessage | undefined;
  for (const m of messages ?? []) if (m.source === source && (found === undefined || m.id > found.id)) found = m;
  return found;
}

const DOWN = "The kernel isn't answering, so nothing here can be read or decided until it is back.";
const READ_APPROVALS: ReadStep = { action: "Read the approvals", request: "GET /approvals" };
const READ_GRANTS: ReadStep = { action: "Read the standing grants", request: "GET /approvals/grants" };
const READ_MESSAGES: ReadStep = { action: "Read the agent's messages", request: "GET /messages" };

async function send<R>(api: StudioBridge, req: ApiRequest): Promise<ApiResult<R> | undefined> {
  try {
    return await api.request<R>(req);
  } catch {
    return undefined;
  }
}

// ---- the inbox -------------------------------------------------------------------------

/** The button in flight. `gmail_always`: Gmail's own lasting answer (D257), a yes with a button of its own. */
type BusyDecision = Decision | "gmail_always";

interface InFlightDecision {
  readonly id: number;
  readonly decision: BusyDecision;
}

/** Why the selected approval is no longer in the list. Only what the screen itself knows; never a guessed cause. */
type GoneReason = "left" | "hidden";

/** A read that failed after an earlier one answered: the data on screen is the older answer. Not for a kernel that is down: the shell's band says that. */
function staleError(data: unknown, error: ResourceError | undefined): ResourceError | undefined {
  return data !== undefined && error !== undefined && !isDown(error) ? error : undefined;
}

interface DecidedRead {
  readonly approvals: readonly Approval[];
  readonly loading: boolean;
  readonly error: Unread | undefined;
}

function ApprovalsInbox({ api, registry }: { readonly api: StudioBridge; readonly registry: CommandRegistry }) {
  const approvals = useResource("approvals", api);
  const grants = useResource("grants", api);
  const messages = useResource("messages", api);
  const sessions = useResource("sessions", api);
  const playbooks = useResource("playbooks", api);
  const store = liveStoreFor(api);

  const [selectedId, setSelectedId] = useKept<number | null>("approvals:selected", null);
  const [showDecided, setShowDecided] = useKept("approvals:decided", false);
  const [decided, setDecided] = useState<DecidedRead>({ approvals: [], loading: false, error: undefined });
  /** Approvals decided in this window: the kernel's answer to the decision. */
  const [outcomes, setOutcomes] = useState<ReadonlyMap<number, Approval>>(new Map());
  const [notices, setNotices] = useState<ReadonlyMap<number, Notice>>(new Map());
  /** The decision in flight: which approval and which of its three buttons, so only that one shows busy. */
  const [busy, setBusy] = useState<InFlightDecision | null>(null);
  /** The tracker access the owner ticked on a held crew charter, by approval: sent as `owner_grant` with Allow once. */
  const [ownerGrants, setOwnerGrants] = useState<ReadonlyMap<number, OwnerGrant>>(new Map());
  const ownerGrantsRef = useRef(ownerGrants);
  ownerGrantsRef.current = ownerGrants;
  const tickCapability = useCallback((id: number, kind: McpConnectionKind, capability: McpCapability, on: boolean) => {
    setOwnerGrants((current) => {
      const next = new Map(current);
      const grant = nextOwnerGrant(current.get(id), kind, capability, on);
      if (grant === undefined) next.delete(id);
      else next.set(id, grant);
      return next;
    });
  }, []);
  /** The Draft / Live the owner chose on a held enable, by approval (absent: Draft). Sent as `mode: "live"` with Allow once only when Live. */
  const [enableModes, setEnableModes] = useState<ReadonlyMap<number, EnableMode>>(new Map());
  const enableModesRef = useRef(enableModes);
  enableModesRef.current = enableModes;
  /** The playbooks read as the card and decide() see it: only a held enable the listing reads as Draft offers (and sends) a choice. */
  const playbooksRead: PlaybooksRead = {
    playbooks: playbooks?.data?.playbooks,
    loading: playbooks === undefined || playbooks.loading,
    failed: playbooks?.error !== undefined,
  };
  const playbooksReadRef = useRef(playbooksRead);
  playbooksReadRef.current = playbooksRead;
  const chooseEnableMode = useCallback((id: number, mode: EnableMode) => {
    setEnableModes((current) => new Map(current).set(id, mode));
  }, []);
  /** 28o: what the owner has picked on each question card, by approval. Sent as `answers` (and `notes`) with Answer. */
  const [questionDrafts, draftQuestion] = useQuestionDrafts();
  const questionDraftsRef = useRef(questionDrafts);
  questionDraftsRef.current = questionDrafts;
  const [revokeTarget, setRevokeTarget] = useState<Grant | null>(null);
  /** The grants with a revoke in flight. Each grant's revoke is independent; only a second one for the same grant waits. */
  const [revokeBusy, setRevokeBusy] = useState<ReadonlySet<number>>(new Set());
  const [grantNotice, setGrantNotice] = useState<GrantNotice | undefined>(undefined);
  const inFlight = useRef(new Set<number>());
  const revoking = useRef(new Set<number>());
  const mounted = useRef(true);
  const grantsHeading = useRef<HTMLHeadingElement>(null);
  /** Set when a detail-pane child unmounts holding focus; the child mounted in its place takes it. Reset each commit. */
  const paneFocusLost = useRef(false);
  useLayoutEffect(() => {
    paneFocusLost.current = false;
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ---- the rows --------------------------------------------------------------------

  // A decision only moves an approval out of `pending`, never back: one decided
  // here stays decided even if a read sent before the decision answers after it.
  const pending = useMemo(
    () => [...(approvals?.data?.approvals ?? [])].filter((a) => a.status === "pending" && !outcomes.has(a.id)).sort(byRequested),
    [approvals?.data, outcomes],
  );
  const decidedRows = useMemo(() => {
    const pendingIds = new Set(pending.map((a) => a.id));
    const rows = new Map<number, Approval>();
    for (const a of outcomes.values()) if (!pendingIds.has(a.id)) rows.set(a.id, a);
    // The kernel's own read is the newer copy of an approval decided here.
    if (showDecided) for (const a of decided.approvals) if (a.status !== "pending" && !pendingIds.has(a.id)) rows.set(a.id, a);
    return [...rows.values()].sort(byDecidedNewest);
  }, [pending, outcomes, showDecided, decided.approvals]);
  const rows = useMemo(() => [...pending, ...decidedRows], [pending, decidedRows]);

  // Selected by id. Before the owner has a selection, the oldest row is it (the screen opens on it). Once
  // one is selected, its leaving the list never hands the selection, and so A / ⇧A / D, to another
  // approval: the detail says it left, and nothing is decidable until the owner picks one.
  /** The last approval the detail showed, to name one that left the list. */
  const lastShown = useRef<Approval | undefined>(undefined);
  const found = rows.find((a) => a.id === selectedId);
  // A decision sent from here whose answer has not come back is not gone: a read landing first may drop the
  // approval, but the detail keeps showing it, busy, until the kernel answers the decision.
  const held =
    found === undefined && selectedId !== null && busy?.id === selectedId && lastShown.current?.id === selectedId ? lastShown.current : undefined;
  const selected = found ?? held ?? (selectedId === null ? rows[0] : undefined);
  const goneId = selectedId !== null && selected === undefined ? selectedId : null;
  // A decided row leaves only because the decided list is hidden or re-read; a pending one because the
  // kernel's pending list no longer has it. Why it left the kernel's list, the screen can't know.
  const goneReason: GoneReason = goneId !== null && lastShown.current?.id === goneId && lastShown.current.status !== "pending" ? "hidden" : "left";
  useEffect(() => {
    if (selectedId === null && selected !== undefined) setSelectedId(selected.id);
  }, [selected, selectedId]);
  // A `#/approvals/<id>` route (a notification link) selects that approval, on mount and on each hashchange.
  // Selection only: nothing is decided, and an id not in the list takes the gone path above.
  useEffect(() => {
    const selectFromHash = (event?: Event): void => {
      // D191: a return shows the card that was open there, which may not be the one the address opened first.
      if (event === undefined ? navigation.arrival === "return" && navigation.has("approvals:selected") : navigation.isReturn(event)) return;
      const id = approvalIdFromHash(window.location.hash);
      if (id !== undefined) setSelectedId(id);
    };
    selectFromHash();
    window.addEventListener("hashchange", selectFromHash);
    return () => window.removeEventListener("hashchange", selectFromHash);
  }, [setSelectedId]);
  // D191: Back to a card that was decided meanwhile lands on the list, and says so.
  useGoneAfterReturn(approvals?.data === undefined ? "reading" : goneId === null ? "here" : "gone", () => {
    setSelectedId(null);
    navigation.fallBack("#/approvals", `Approval #${goneId} is no longer waiting on you, so this is the list of approvals.`);
  });
  usePlaceName(selected === undefined ? undefined : `Approval #${selected.id}`, undefined, selected === undefined ? undefined : { kind: "approval", id: selected.id });
  useLayoutEffect(() => {
    if (selected !== undefined) lastShown.current = selected;
  });

  // ---- the decided read (on request) ------------------------------------------------

  const approvalsAnsweredAt = approvals?.updatedAt ?? null;
  useEffect(() => {
    if (!showDecided) return;
    let live = true;
    setDecided((d) => ({ ...d, loading: true }));
    void send<ApprovalsResponse>(api, { method: "GET", path: "/approvals", query: { all: "1" } }).then((result) => {
      if (!live) return;
      if (result?.ok === true) setDecided({ approvals: result.body.approvals, loading: false, error: undefined });
      else setDecided((d) => ({ ...d, loading: false, error: unreadOf(result) }));
    });
    return () => {
      live = false;
    };
  }, [api, showDecided, approvalsAnsweredAt]);

  // D190: a lane question whose answer Loomwright keeps leaves the pending list with its answer still on the way. Opened
  // from a notification's link, answered here, or on screen when the Manager answered it, it shows who answered and where
  // the answer stands instead of only "no longer waiting on you"; re-read with the list while that can still change.
  const settling = [...outcomes.values()].some((a) => a.status === "approved" && laneQuestionOf(a) !== undefined && (a.lane_delivery === undefined || a.lane_delivery.state === "waiting")) || [...outcomes.values()].some((a) => a.email_send === undefined && emailApprovalOf(a) !== undefined);
  // With Show decided on, that read already brings it.
  const followed = !showDecided && (goneId !== null || settling);
  useEffect(() => {
    if (!followed) return;
    let live = true;
    void send<ApprovalsResponse>(api, { method: "GET", path: "/approvals", query: { all: "1" } }).then((result) => {
      if (!live || result?.ok !== true) return;
      const answers = result.body.approvals.filter((a) => a.status !== "pending" && (a.lane_delivery !== undefined || a.email_send !== undefined));
      setOutcomes((current) => {
        const news = answers.filter((a) => (a.id === goneId || current.has(a.id)) && JSON.stringify(current.get(a.id)) !== JSON.stringify(a));
        return news.length === 0 ? current : new Map([...current, ...news.map((a) => [a.id, a] as const)]);
      });
    });
    return () => {
      live = false;
    };
  }, [api, followed, goneId, approvalsAnsweredAt]);

  // ---- actions ---------------------------------------------------------------------------

  const setNotice = useCallback((id: number, notice: Notice | undefined) => {
    setNotices((current) => {
      const next = new Map(current);
      if (notice === undefined) next.delete(id);
      else next.set(id, notice);
      return next;
    });
  }, []);

  const decide = useCallback(
    // `gmailAlways`: Gmail's own lasting answer, by its button only (D257). D169: `answer` is a draft sent in place of the form's (a click on the card's advice), `recommended` when it is the
    // card's one-click recommendation (the kernel checks it again).
    async (approval: Approval, decision: Decision, answer?: { readonly draft: QuestionDraft; readonly recommended: boolean }, gmailAlways = false): Promise<void> => {
      if (approval.status !== "pending" || inFlight.current.has(approval.id)) return;
      // D304: the card's own buttons answer it. No key and no command does: a press here must be meant.
      if (setupCardOf(approval) !== undefined) {
        setNotice(approval.id, { tone: "attention", text: SETUP_NO_KEYS });
        return;
      }
      if (stopCardOf(approval) !== undefined || (modelQuestionOf(approval) !== undefined && decision !== "deny")) {
        setNotice(approval.id, { tone: "attention", text: SETUP_NO_KEYS });
        return;
      }
      // D107: a kernel-held card takes only its own two answers, whichever way `always` got here.
      if (decision === "always" && heldChoiceLabels(approval) !== undefined) {
        setNotice(approval.id, { tone: "attention", text: HELD_ALWAYS_REFUSED });
        return;
      }
      // A merge is asked every time: nothing is sent, whichever way `always` got here (the ⇧A command or Shift+A).
      if (decision === "always" && isMergeApproval(approval)) {
        setNotice(approval.id, { tone: "attention", text: MERGE_ALWAYS_REFUSED });
        return;
      }
      // A memory entry is asked every time too (wa-f: an always-held tool).
      if (decision === "always" && isMemoryProposal(approval)) {
        setNotice(approval.id, { tone: "attention", text: MEMORY_ALWAYS_REFUSED });
        return;
      }
      // 28o: a question is answered once, and only with a pick for every question.
      const questions = ownerQuestionsOf(approval);
      if (decision === "always" && questions !== undefined) {
        setNotice(approval.id, { tone: "attention", text: QUESTION_ALWAYS_REFUSED });
        return;
      }
      const draft = answer?.draft ?? questionDraftsRef.current.get(approval.id) ?? EMPTY_DRAFT;
      if (decision === "once" && questions !== undefined && !questionComplete(questions, draft)) {
        setNotice(approval.id, { tone: "attention", text: incompleteText(questions, draft) });
        return;
      }
      // A skill is asked every time too (D52: an always-held tool).
      if (decision === "always" && isSkillProposal(approval)) {
        setNotice(approval.id, { tone: "attention", text: SKILL_ALWAYS_REFUSED });
        return;
      }
      if (decision === "always") {
        // The one refusal the app can tell before asking: nothing is sent.
        const refused = alwaysRefusalFor(approval);
        if (refused !== undefined) {
          setNotice(approval.id, { tone: "attention", text: refused });
          return;
        }
      }
      inFlight.current.add(approval.id);
      setBusy({ id: approval.id, decision: gmailAlways ? "gmail_always" : decision });
      const ownerGrant = decision === "once" && isCharterApproval(approval) ? ownerGrantsRef.current.get(approval.id) : undefined;
      // D50: the owner's Live rides on Allow once of a held enable the listing reads as Draft only; Draft (the default),
      // an already-Live playbook and a mode still being read or unreadable send no mode.
      const chosen = decision === "once" && heldEnableMode(approval, playbooksReadRef.current) === "draft" ? enableModesRef.current.get(approval.id) : undefined;
      const req: ApiRequest =
        decision === "deny"
          ? { method: "POST", path: "/approvals/:id/deny", params: { id: approval.id } }
          : {
              method: "POST",
              path: "/approvals/:id/approve",
              params: { id: approval.id },
              body: {
                ...(ownerGrant === undefined ? { decision } : { decision, owner_grant: ownerGrant }),
                ...(chosen === "live" ? { mode: chosen } : {}),
                ...(questions !== undefined && decision === "once" ? questionBody(questions, draft) : {}),
                ...(questions !== undefined && decision === "once" && answer?.recommended === true ? { recommended: true } : {}),
                ...(gmailAlways ? { gmail_always: true as const } : {}),
              },
            };
      const result = await send<ApprovalDecisionResponse>(api, req);
      inFlight.current.delete(approval.id);
      if (!mounted.current) return;
      setBusy((current) => (current?.id === approval.id ? null : current));
      if (result?.ok === true) {
        const answered = result.body.approval;
        setOutcomes((current) => new Map(current).set(answered.id, answered));
        setNotice(approval.id, undefined);
        // The feed's `approval_*` event refetches these too; asking now shows the agent's message sooner.
        store.refetch("approvals");
        store.refetch("grants");
        store.refetch("messages");
        return;
      }
      setNotice(approval.id, {
        // A card that already had its answer is no failure: the words say what became of it.
        tone: result !== undefined && !result.ok && "body" in result && result.body.error === "approval_not_pending" ? "attention" : "danger",
        ...failed(result, { action: decision === "deny" ? "Deny a card" : "Allow a card", request: `${req.method} ${req.path}`, undone: "this answer changed nothing", check: "Look at the card again before you answer it a second time.", refused: (code, _status, body) => alreadyAnswered(code, body, questions !== undefined) }),
      });
      if (result !== undefined && !result.ok && "body" in result && result.body.error === "approval_not_pending") store.refetch("approvals");
    },
    [api, store, setNotice],
  );

  const revoke = useCallback(
    async (grant: Grant): Promise<void> => {
      // A confirmed revoke is never dropped without a word: the only one not sent is a second for a grant already on its way.
      if (revoking.current.has(grant.id)) {
        setGrantNotice({ text: `Grant #${grant.id} is already being revoked; nothing more was sent.` });
        return;
      }
      revoking.current.add(grant.id);
      setRevokeBusy(new Set(revoking.current));
      const result = await send<RevokeGrantResponse>(api, { method: "POST", path: "/approvals/grants/:id/revoke", params: { id: grant.id } });
      revoking.current.delete(grant.id);
      if (!mounted.current) return;
      setRevokeBusy(new Set(revoking.current));
      // The confirm handed focus back to this grant's Revoke, and the grants refetch below can remove its row:
      // move focus to the grants heading first, unless the owner has already moved it somewhere else (another
      // grant's Revoke included). Only focus on this grant's own row, or already lost to <body>, is moved.
      const heading = grantsHeading.current;
      const focused = document.activeElement;
      const onOwnRow = focused instanceof HTMLElement && focused.closest(`[data-testid="grant-${grant.id}"]`) !== null;
      if (heading !== null && (focused === null || focused === document.body || onOwnRow)) heading.focus();
      if (result?.ok === true) {
        setGrantNotice({ text: `Revoked grant #${grant.id}. ${printable(grant.requesting_agent)} asks again next time.` });
        store.refetch("grants");
        return;
      }
      setGrantNotice(failed(result, { action: "Revoke a standing grant", request: "POST /approvals/grants/:id/revoke", undone: "nothing was revoked", check: "Look at the list again before you try a second time." }));
      store.refetch("grants");
    },
    [api, store],
  );

  const showGrants = useCallback(() => {
    const heading = grantsHeading.current;
    heading?.scrollIntoView({ block: "start" });
    heading?.focus();
  }, []);

  // ---- commands and keys -------------------------------------------------------------

  const dialogOpen = revokeTarget !== null;
  const canDecide = selected !== undefined && selected.status === "pending" && busy === null && !dialogOpen;
  /** A decision asked for while another approval's decision is in flight: say nothing was sent, never drop it silently. */
  const refuseWhileBusy = useCallback(
    (current: Approval | undefined, inFlightDecision: InFlightDecision | null) => {
      const inFlightId = inFlightDecision?.id ?? null;
      if (current === undefined || current.status !== "pending" || inFlightId === null || inFlightId === current.id) return;
      setNotice(current.id, { tone: "attention", text: `Nothing was sent for #${current.id}: the decision on #${inFlightId} was still on its way to the kernel. Decide again.` });
    },
    [setNotice],
  );
  const latest = useRef({ selected, canDecide, decide, showGrants, dialogOpen, rows, busy, refuseWhileBusy });
  useLayoutEffect(() => {
    latest.current = { selected, canDecide, decide, showGrants, dialogOpen, rows, busy, refuseWhileBusy };
  });

  useEffect(() => {
    const run = (decision: Decision) => () => {
      const { selected: current, canDecide: can, decide: act, busy: inFlightId, refuseWhileBusy: refuse } = latest.current;
      if (current !== undefined && can) void act(current, decision);
      else refuse(current, inFlightId);
    };
    return registry.register("approvals", [
      {
        id: APPROVAL_COMMANDS.approveOnce,
        title: "Allow once",
        group: "Approvals",
        shortcut: "A",
        keywords: ["approve", "allow", "once"],
        enabled: () => latest.current.canDecide,
        run: run("once"),
      },
      {
        id: APPROVAL_COMMANDS.approveAlways,
        title: "Always for this playbook",
        group: "Approvals",
        shortcut: "⇧A",
        keywords: ["approve", "always", "grant"],
        enabled: () => {
          const { selected: current, canDecide: can } = latest.current;
          return can && current !== undefined && heldChoiceLabels(current) === undefined && alwaysRefusalFor(current) === undefined && !isMergeApproval(current) && !isMemoryProposal(current) && !isSkillProposal(current);
        },
        run: run("always"),
      },
      {
        id: APPROVAL_COMMANDS.deny,
        title: "Deny",
        group: "Approvals",
        shortcut: "D",
        keywords: ["deny", "refuse", "reject"],
        enabled: () => latest.current.canDecide,
        run: run("deny"),
      },
      {
        id: APPROVAL_COMMANDS.showGrants,
        title: "Show grants",
        group: "Approvals",
        keywords: ["grants", "standing", "revoke"],
        enabled: () => !latest.current.dialogOpen,
        run: () => latest.current.showGrants(),
      },
      {
        id: APPROVAL_COMMANDS.showDecided,
        title: "Show decided approvals",
        group: "Approvals",
        keywords: ["decided", "history", "all"],
        enabled: () => !latest.current.dialogOpen,
        run: () => setShowDecided((on) => !on),
      },
    ]);
  }, [registry]);

  // The keys, for while no global keyboard map claims them. The map listens on
  // `window` in the capture phase and prevents the default of every key it runs,
  // so this bubble-phase listener never runs a key twice; it only acts on a key
  // nothing else handled (the List prevents J/K itself while it has focus).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isComposingKey(event) || isEditableTarget(event.target)) return;
      // Nothing runs behind an open dialog (this screen's confirm, the kill switch: both `aria-modal`) or the
      // ⌘K palette, which is a combobox, not `aria-modal`, and whose map hands single keys on.
      if (document.querySelector('[aria-modal="true"], [data-testid="command-palette"]') !== null) return;
      const key = event.key;
      const { selected: current, rows: list, canDecide: can, decide: act, busy: inFlightId, refuseWhileBusy: refuse } = latest.current;
      if ((key === "j" || key === "k") && !event.shiftKey) {
        if (list.length === 0) return;
        event.preventDefault();
        const at = current === undefined ? -1 : list.findIndex((a) => a.id === current.id);
        const next = list[Math.min(list.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))];
        if (next !== undefined) setSelectedId(next.id);
        return;
      }
      // D206: H presses the selected card's own "Help me decide" (or "Check again"), when it has one to press.
      if (key === "h" && !event.shiftKey) {
        const help = document.querySelector<HTMLButtonElement>('[data-testid="approval-detail"] [data-testid="help-start"]');
        if (help === null) return;
        event.preventDefault();
        if (!event.repeat) help.click();
        return;
      }
      const decision: Decision | undefined =
        key === "a" && !event.shiftKey ? "once" : key === "A" && event.shiftKey ? "always" : (key === "d" || key === "D") && !event.shiftKey ? "deny" : undefined;
      if (decision === undefined || current === undefined) return;
      event.preventDefault();
      if (event.repeat) return;
      if (!can) {
        refuse(current, inFlightId);
        return;
      }
      void act(current, decision);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // ---- render ----------------------------------------------------------------------------

  const listItems = useMemo(
    (): ListDataItem[] =>
      rows.map((a) => ({
        kind: "data",
        key: String(a.id),
        // A decided row is settled, not a live state: `idle`, with the decision in its words.
        status: a.status === "pending" ? "waiting" : "idle",
        statusLabel: decisionWord(a),
        subject: rowTitle(a),
        // While it waits the address comes first; once decided, what became of it does.
        meta: `${a.status === "pending" && rowFrom(a) !== "" ? `${rowFrom(a)} · ` : ""}${rowWho(a)}${a.status === "pending" ? `${a.help === undefined ? "" : HELP_META[a.help]}${a.owner_hold === undefined ? "" : " · held for you"}` : ` · ${decisionWord(a)}${rowFrom(a) === "" ? "" : ` · ${rowFrom(a)}`}`}`,
        aside: clock(a.requested_at),
      })),
    [rows],
  );

  let state: "loading" | "error" | "empty" | "populated";
  if (approvals?.data === undefined) state = approvals?.error === undefined ? "loading" : "error";
  else state = rows.length === 0 && held === undefined ? "empty" : "populated";
  const approvalsStale = staleError(approvals?.data, approvals?.error);
  // A refusal for the approval that left the list: the empty layout has no detail to carry it, so it shows here.
  const goneNotice = goneId === null ? undefined : notices.get(goneId);

  // The populated and the empty / error layouts are different trees: whatever had focus in the one leaving
  // (a list row, a decision button) is gone. Hand focus to the new layout's region, never to <body>.
  const singleRegion = useRef<HTMLDivElement>(null);
  const lastState = useRef(state);
  useLayoutEffect(() => {
    const was = lastState.current;
    lastState.current = state;
    if (was === state || was === "loading") return;
    if (state !== "empty" && state !== "error") return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) singleRegion.current?.focus();
  }, [state]);

  const grantsSection = (
    <GrantsSection
      grants={grants?.data?.grants}
      error={grants?.error}
      staleError={staleError(grants?.data, grants?.error)}
      loading={grants === undefined || (grants.data === undefined && grants.error === undefined)}
      headingRef={grantsHeading}
      notice={grantNotice}
      busyIds={revokeBusy}
      onRevoke={(grant) => {
        setGrantNotice(undefined);
        setRevokeTarget(grant);
      }}
    />
  );

  const bar = (
    <div className="approvals-bar">
      <span className="approvals-count" data-testid="approvals-count">
        {pending.length === 0 ? "inbox" : `${pending.length} pending`}
      </span>
      <span className="approvals-spacer" />
      {state === "error" ? null : (
        <>
          <Button size="row" variant="ghost" aria-pressed={showDecided} onClick={() => setShowDecided((on) => !on)}>
            {showDecided ? "Hide decided" : "Show decided"}
          </Button>
          <Button size="row" variant="ghost" onClick={showGrants}>
            Show grants
          </Button>
        </>
      )}
    </div>
  );

  // A refetch that failed keeps the last good list on screen; say it is the older answer, never pass it off as fresh.
  const staleNote =
    approvalsStale === undefined ? null : (
      <ReadFailure latest={approvalsStale} step={READ_APPROVALS}>
        {(why) => (
          <p className="approvals-stale" role="status" data-testid="approvals-stale">
            {`This list is from the last read that answered; the latest one failed: ${why}.`}
          </p>
        )}
      </ReadFailure>
    );

  const revokeDialog =
    revokeTarget === null ? null : (
      <Dialog
        kind="confirm"
        title="Revoke this grant?"
        description={
          <>
            {printable(revokeTarget.requesting_agent)} will ask again before every {printable(revokeTarget.action)} from {playbookText(revokeTarget.playbook)}.
          </>
        }
        action={{
          label: "Revoke",
          onAction: () => {
            const grant = revokeTarget;
            setRevokeTarget(null);
            void revoke(grant);
          },
        }}
        onCancel={() => setRevokeTarget(null)}
      />
    );

  if (state === "error" || state === "empty") {
    return (
      <div className="approvals approvals-single" data-testid="screen-approvals" data-state={state}>
        {bar}
        {staleNote}
        {state === "empty" && goneNotice !== undefined ? (
          <FailureLine report={goneNotice.report}>
            <p className="approvals-notice" data-tone={goneNotice.tone} role="status" data-testid="approval-notice" data-approval-id={goneId ?? undefined}>
              {goneNotice.text}
            </p>
          </FailureLine>
        ) : null}
        <div className="approvals-column">
          {state === "error" ? (
            <div className="approvals-empty" role="alert" data-testid="approvals-error" ref={singleRegion} tabIndex={-1}>
              <h2 className="approvals-empty-title">Couldn't load approvals.</h2>
              {approvals?.error === undefined ? null : (
                <ReadSentence latest={approvals.error} step={READ_APPROVALS} down={DOWN}>{(why) => <p className="approvals-empty-note">{why}</p>}</ReadSentence>
              )}
              <p className="approvals-empty-note">This screen reloads on its own once the kernel answers.</p>
            </div>
          ) : (
            <div className="approvals-empty" data-testid="approvals-empty" ref={singleRegion} tabIndex={-1}>
              <h2 className="approvals-empty-title">{EMPTY_TITLE}</h2>
              <p className="approvals-empty-note">
                Approvals appear here the moment an agent wants to do something outward or persistent: post, push, message, or change a hook.
                Each one shows exactly what will happen.
              </p>
              <Button
                onClick={() => {
                  window.location.hash = "#/sessions";
                }}
              >
                See what's running
              </Button>
            </div>
          )}
          {state === "empty" ? grantsSection : null}
        </div>
        {revokeDialog}
      </div>
    );
  }

  return (
    <div className="approvals" data-testid="screen-approvals" data-state={state}>
      {bar}
      {staleNote}
      <div className="approvals-inbox">
        <div className="approvals-list-pane">
          <List
            label="Approvals, pending first"
            items={listItems}
            loading={state === "loading"}
            selectedKey={selected === undefined ? null : String(selected.id)}
            onSelect={(item) => setSelectedId(Number(item.key))}
          />
          {showDecided && decided.error !== undefined ? <ReadSentence latest={decided.error} step={READ_APPROVALS} down={DOWN}>{(why) => <p className="approvals-note">{why}</p>}</ReadSentence> : null}
          {showDecided && decided.loading ? <LoadingLine text="Reading decided approvals…" className="approvals-note" /> : null}
        </div>
        <div className="approvals-detail-pane">
          {goneId !== null ? (
            <GoneDetail
              focusLost={paneFocusLost}
              id={goneId}
              reason={goneReason}
              action={lastShown.current?.id === goneId ? lastShown.current.action : undefined}
              notice={notices.get(goneId)}
            />
          ) : selected === undefined ? (
            <div className="approvals-detail" aria-hidden="true" />
          ) : (
            <Detail
              key={selected.id}
              api={api}
              focusLost={paneFocusLost}
              approval={selected}
              sessions={sessions?.data?.sessions}
              playbooks={playbooks?.data?.playbooks}
              message={messageFor(selected.id, messages?.data?.messages)}
              messagesError={messages?.error !== undefined && messages.error.kind !== "not_connected" ? messages.error : undefined}
              notice={notices.get(selected.id)}
              busyDecision={busy?.id === selected.id ? busy.decision : undefined}
              disabled={busy !== null || dialogOpen}
              ownerGrant={ownerGrants.get(selected.id)}
              onTick={(kind, capability, on) => tickCapability(selected.id, kind, capability, on)}
              heldMode={heldEnableMode(selected, playbooksRead)}
              enableMode={enableModes.get(selected.id)}
              onEnableMode={(mode) => chooseEnableMode(selected.id, mode)}
              questionDraft={questionDrafts.get(selected.id) ?? EMPTY_DRAFT}
              onQuestionDraft={(draft) => draftQuestion(selected.id, draft)}
              onDecide={(decision) => void decide(selected, decision)}
              onOutcome={(answered) => {
                setOutcomes((current) => new Map(current).set(answered.id, answered));
                store.refetch("messages");
              }}
              onGmailAlways={() => void decide(selected, "once", undefined, true)}
              onAnswer={(draft, recommended) => void decide(selected, "once", { draft, recommended })}
            />
          )}
          {state === "populated" ? grantsSection : null}
        </div>
      </div>
      {revokeDialog}
    </div>
  );
}

// ---- the detail --------------------------------------------------------------------------

interface ApprovalDetailProps {
  /** The bridge: a pending charter card's Ask or change box posts through it (phase 8 item 18d). */
  readonly api: StudioBridge;
  /** The inbox's flag for focus lost by a detail-pane child that just unmounted. */
  readonly focusLost: RefObject<boolean>;
  readonly approval: Approval;
  readonly sessions: readonly SessionSummary[] | undefined;
  /** The kernel's playbooks, for the link's slug; `undefined` while unread or refused. */
  readonly playbooks: readonly PlaybookListing[] | undefined;
  readonly message: BrainMessage | undefined;
  /** The messages read's failure, if the last one failed: the agent's message on screen may be missing or older. */
  readonly messagesError: ResourceError | undefined;
  readonly notice: Notice | undefined;
  /** The decision on this approval that is in flight: only its button shows busy. */
  readonly busyDecision: BusyDecision | undefined;
  readonly disabled: boolean;
  /** What the owner ticked on this held charter, sent with Allow once. */
  readonly ownerGrant: OwnerGrant | undefined;
  readonly onTick: (kind: McpConnectionKind, capability: McpCapability, on: boolean) => void;
  /** On a held enable, what the listing says of its playbook's mode (`undefined` for any other approval): only `draft` offers the choice. */
  readonly heldMode: HeldEnableMode | undefined;
  /** On a held enable, the Draft / Live the owner chose (`undefined` until they pick: Draft), sent with Allow once. */
  readonly enableMode: EnableMode | undefined;
  readonly onEnableMode: (mode: EnableMode) => void;
  /** 28o: on a question card, what the owner has picked so far, and its setter. */
  readonly questionDraft: QuestionDraft;
  readonly onQuestionDraft: (draft: QuestionDraft) => void;
  readonly onDecide: (decision: Decision) => void;
  /** A card that sends its own answer says how it ended. */
  readonly onOutcome: (approval: Approval) => void;
  /** D257: Gmail's own lasting answer, on its question. No key: a key pressed out of habit must never give it. */
  readonly onGmailAlways: () => void;
  /** D169: answer a question card with `draft` (a click on its advice); `recommended`: the one-click recommendation. */
  readonly onAnswer: (draft: QuestionDraft, recommended: boolean) => void;
}

/**
 * The detail pane swaps its child (one approval for another, the gone placeholder for a detail) under focus:
 * an unmounting child that holds focus says so, and the one mounted in its place takes focus, never <body>.
 * Only focus the owner had inside the pane moves; focus anywhere else (the list, a grant) stays.
 */
function usePaneFocus(focusLost: RefObject<boolean>, own: RefObject<HTMLElement | null>, target: () => HTMLElement | null): void {
  useLayoutEffect(() => {
    if (focusLost.current) {
      focusLost.current = false;
      const focused = document.activeElement;
      if (focused === null || focused === document.body) target()?.focus();
    }
    const el = own.current;
    return () => {
      // Runs before the node leaves the DOM, so a focused descendant is still `activeElement`.
      if (el !== null && el.contains(document.activeElement)) focusLost.current = true;
    };
    // Mount and unmount only: `target` is read once, when this child takes the pane.
  }, []);
}

/** Focus `target` when the element that had focus was just removed (focus is on <body>) or was inside `scope`. */
function keepFocus(target: HTMLElement | null, scope: HTMLElement | null): void {
  if (target === null) return;
  const focused = document.activeElement;
  if (focused === null || focused === document.body || (scope !== null && scope.contains(focused) && focused !== target)) target.focus();
}

/** The member a held charter is about, for the tracker panel's words. */
function charterMember(a: Approval): string {
  const subject = approvalSubject(a);
  return subject?.kind === "member" ? subject.id : "the crew member";
}

/** A setup card is read and answered by its own component (D304), as is the question about a model (D319); every other approval by `ApprovalDetail`. */
function Detail(props: ApprovalDetailProps) {
  const setup = setupCardOf(props.approval);
  if (setup !== undefined) return <SetupDetail {...props} setup={setup} />;
  const stop = stopCardOf(props.approval);
  if (stop !== undefined) return <StopDetail {...props} card={stop} />;
  const model = modelQuestionOf(props.approval);
  return model === undefined ? <ApprovalDetail {...props} /> : <ModelDetail {...props} question={model} />;
}

function StopDetail({ card, ...props }: ApprovalDetailProps & { readonly card: StuckCardPayload }) {
  const { api, approval: a, onOutcome } = props;
  return (
    <OwnDetail {...props} title={stopTitle(card)} who="You asked for this in System health">
      {a.status === "pending" ? <StopForm key={a.id} api={api} approval={a} card={card} onAnswered={onOutcome} /> : <StopOutcome api={api} approval={a} />}
    </OwnDetail>
  );
}

function ModelDetail({ question, ...props }: ApprovalDetailProps & { readonly question: BrowserModelQuestion }) {
  const { api, approval: a, onOutcome } = props;
  return (
    <OwnDetail {...props} title={modelQuestionTitle(question)} who={memberName(a.requesting_agent)}>
      {a.status === "pending" ? (
        <ModelQuestionForm key={a.id} api={api} approval={a} question={question} onAnswered={onOutcome} />
      ) : (
        <>
          <p className="approvals-note">Task: “{printable(question.task)}”</p>
          <p role="status">{modelOutcome(a).text}</p>
        </>
      )}
    </OwnDetail>
  );
}

/** The frame of a card with its own words and its own buttons. */
function OwnDetail({ approval: a, focusLost, notice, title, who, children }: ApprovalDetailProps & { readonly title: string; readonly who: string; readonly children: ReactNode }) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  usePaneFocus(focusLost, ref, () => ref.current);
  useLayoutEffect(() => {
    if (a.status !== "pending" && document.activeElement === document.body) ref.current?.focus();
  }, [a.status]);
  return (
    <section className="approvals-detail" aria-labelledby={titleId} data-testid="approval-detail" data-approval-id={a.id} ref={ref} tabIndex={-1}>
      <header className="approvals-head">
        <h2 className="approvals-title" id={titleId} data-testid="approval-action">
          {title}
        </h2>
        <div className="approvals-meta">
          <span>{who}</span>
          <span aria-hidden="true">·</span>
          <span>
            {cardName(a.id)} · requested <time dateTime={a.requested_at}>{clock(a.requested_at)}</time>
          </span>
        </div>
      </header>
      {children}
      {notice === undefined || a.status !== "pending" ? null : (
        <p className="approvals-notice" data-tone={notice.tone} role="status" data-testid="approval-notice">
          {notice.text}
        </p>
      )}
    </section>
  );
}

function SetupDetail({ api, approval: a, focusLost, notice, setup }: ApprovalDetailProps & { readonly setup: SetupCardPayload }) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);
  usePaneFocus(focusLost, ref, () => ref.current);
  // Its buttons go when it is settled: whatever had focus hands it to the card.
  useLayoutEffect(() => {
    if (a.status !== "pending" && document.activeElement === document.body) ref.current?.focus();
  }, [a.status]);
  return (
    <section className="approvals-detail" aria-labelledby={titleId} data-testid="approval-detail" data-approval-id={a.id} ref={ref} tabIndex={-1}>
      <SetupApprovalCard api={api} approval={a} card={setup} titleId={titleId} />
      {notice === undefined || a.status !== "pending" ? null : (
        <p className="approvals-notice" data-tone={notice.tone} role="status" data-testid="approval-notice">
          {notice.text}
        </p>
      )}
    </section>
  );
}

function ApprovalDetail({
  api,
  focusLost,
  approval: a,
  sessions,
  playbooks,
  message,
  messagesError,
  notice,
  busyDecision,
  disabled,
  ownerGrant,
  onTick,
  heldMode,
  enableMode,
  onEnableMode,
  questionDraft,
  onQuestionDraft,
  onDecide,
  onGmailAlways,
  onAnswer,
}: ApprovalDetailProps) {
  const titleId = useId();
  const [trackerOpen, setTrackerOpen] = useState<McpConnectionKind | null>(null);
  const willLine = kernelWillLine(a);
  const link = approvalLink(a, playbooks);
  const merge = mergeApprovalOf(a);
  const memory = memoryProposalOf(a);
  const skill = skillProposalOf(a);
  const access = accessRequestOf(a);
  const step = loomwrightStepWords(a);
  // D220: an email to send, drawn whole; its payload is the same words again.
  const email = emailApprovalOf(a);
  // 28o: a run's question to the owner, answered once with a pick per question.
  const questions = ownerQuestionsOf(a);
  const help = useCardHelp(api, questions === undefined ? undefined : a);
  // A merge or a memory proposal is asked every time: no Always button (wa-f adds the memory proposal, D52 the skill, 28o a question).
  // D107: a kernel-held card (the run-login card, the watchdog's, ...) has the kernel's own two answers and no Always.
  const held = heldChoiceLabels(a);
  // A card no playbook asked for can have no standing allowance either; ⇧A says so (`decide`).
  const noAlways = held !== undefined || isMergeApproval(a) || isMemoryProposal(a) || isSkillProposal(a) || isOwnerQuestion(a) || alwaysRefusalFor(a) !== undefined;
  // A held charter's display in plain words first; `undefined` (any other display, or one with no plain block) keeps the `<pre>`.
  const charter = a.display !== undefined && isCharterApproval(a) ? charterDisplayParts(a.display) : undefined;
  const pending = a.status === "pending";
  const starter = cockpitStarterText(a);
  const cwd = cwdOf(a, sessions);
  // D171: a cockpit card leads with the kernel's plain summary of what will happen; its display and payload fold under Details.
  const summary = cockpitCardOf(a)?.summary;
  const sectionRef = useRef<HTMLElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  // Mounted in place of a pane child that held focus: a decided one focuses its outcome, a pending one itself
  // (never a decision button, so a stray Enter decides nothing).
  usePaneFocus(focusLost, sectionRef, () => (pending ? sectionRef.current : outcomeRef.current));
  // The answer replaces the decision buttons, so the focused one is removed: focus the outcome that replaced it.
  const wasPending = useRef(pending);
  useLayoutEffect(() => {
    if (wasPending.current && !pending) keepFocus(outcomeRef.current, sectionRef.current);
    wasPending.current = pending;
  }, [pending]);
  // A held enable's mode slot swaps in place when the listing changes under it (Draft to already Live or unread, and
  // back): the slot that held focus says so on unmount, and focus goes to what replaced it (the sentence, or the
  // checked radio), never <body>. Only focus the owner had in the slot moves; a decision's swap is the effect above's.
  const modeFocusLost = useRef(false);
  const modeRootRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!modeFocusLost.current) return;
    modeFocusLost.current = false;
    if (!pending) return;
    const slot = modeRootRef.current;
    keepFocus(slot?.querySelector<HTMLElement>("input:checked") ?? slot ?? sectionRef.current, null);
  }, [heldMode, pending]);
  const busyOn = (decision: BusyDecision): boolean => busyDecision === decision;
  /** Every button but the busy one is disabled while any decision is in flight; the busy one stays focusable. */
  const off = (decision: BusyDecision): boolean => disabled && !busyOn(decision);

  // The display and payload wells: in place, or under Details when a cockpit card leads with its summary (D171).
  const displayWell = (
    <div className="approvals-well">
      <div className="approvals-well-head">
        <span>Display</span>
        <span className="approvals-spacer" />
        <span className="approvals-well-note">untrusted text</span>
        <CopyButton value={printable(a.display ?? "", true)} what="display text" tipAlign="right" />
      </div>
      <pre className="approvals-pre" data-testid="approval-display">
        {printable(a.display ?? "", true)}
      </pre>
    </div>
  );
  const payloadWell = (
    <div className="approvals-well">
      <div className="approvals-well-head">
        <span>Payload</span>
        <span className="approvals-spacer" />
        <span className="approvals-well-note">exact, untrusted</span>
        <CopyButton value={payloadText(a.payload)} what="payload" tipAlign="right" />
      </div>
      <pre className="approvals-pre" data-testid="approval-payload">
        {payloadText(a.payload)}
      </pre>
    </div>
  );

  return (
    <section className="approvals-detail" aria-labelledby={titleId} data-testid="approval-detail" data-approval-id={a.id} data-waits={pending ? "" : undefined} ref={sectionRef} tabIndex={-1}>
      <header className="approvals-head">
        <h2 className="approvals-title" id={titleId} data-testid="approval-action">
          {email === undefined ? (access?.title ?? actionTitle(a)) : emailHeading(a, email)}
        </h2>
        <div className="approvals-meta">
          {/* D171: a cockpit card the owner or a signal started names that starter alone, never an agent or "no session". */}
          {starter !== undefined || isLimitStop(a) ? null : (
            <>
              <span className="approvals-agent" data-testid="approval-agent">
                {printable(a.requesting_agent)}
              </span>
              <span aria-hidden="true">·</span>
              <span data-testid="approval-session">{a.requesting_session === null ? "no session" : `session #${a.requesting_session}`}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          {isLimitStop(a) ? null : (
            <>
              <span data-testid="approval-source">{approvalSourceText(a)}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>
            {cardName(a.id)} · requested <time dateTime={a.requested_at}>{clock(a.requested_at)}</time>
          </span>
        </div>
        {cwd === undefined || email !== undefined ? null : (
          <div className="approvals-cwd">
            <span className="approvals-label">cwd</span>
            <code className="approvals-mono" data-testid="approval-cwd">
              {cwd}
            </code>
            <CopyButton value={cwd} what="folder" />
          </div>
        )}
        {/* A link, not a button: it only navigates, and decides nothing. */}
        {link === undefined ? null : (
          <p className="approvals-link-row">
            <a className="approvals-link" href={link.href} data-testid="approval-link">{link.text}</a>
          </p>
        )}
      </header>

      {/* Once decided, what the kernel did and what the agent was told come first. */}
      {pending ? null : <Outcome approval={a} message={message} messagesError={messagesError} focusRef={outcomeRef} />}

      {willLine === undefined || !pending ? null : (
        <p className="approvals-will" data-testid="approval-kernel-will">
          {willLine}
        </p>
      )}

      {step === undefined ? null : (
        <ul className="approvals-step" data-testid="approval-step">
          {step.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}

      {summary === undefined ? null : (
        <p className="approvals-will" data-testid="approval-summary">
          {printable(summary)}
        </p>
      )}

      {merge === undefined ? null : <MergeApprovalCard merge={merge} api={api} live={pending} />}
      {memory === undefined ? null : <MemoryProposalCard proposal={memory} />}
      {skill === undefined ? null : <SkillProposalCard key={a.id} api={api} proposal={skill} live={pending} />}
      {access === undefined ? null : <AccessRequestCard request={access} />}
      {email === undefined ? null : <EmailCard api={api} approval={a} email={email} />}
      {/* Yahoo documents no address for a folder or a draft, so its cards say where to look instead (D320). */}
      {email !== undefined && email.service === "gmail" && a.email_send?.outcome === "sent" ? (
        <div className="approvals-actions">
          <OpenInGmail api={api} url={gmailPageIn(email.mailbox)}>
            Open Sent in Gmail
          </OpenInGmail>
        </div>
      ) : null}
      {questions === undefined ? null : (
        // D169: the card's advice first (summary, Use recommended, the other options), the form under Details.
        <CardAdvicePanel approval={a} questions={questions} onSend={onAnswer} draft={questionDraft} onDraft={onQuestionDraft} busy={busyDecision === "once"} disabled={disabled} help={help} shortcut>
          <QuestionCard approval={a} questions={questions} draft={questionDraft} onChange={onQuestionDraft} disabled={disabled} />
        </CardAdvicePanel>
      )}
      {/* D120: make this kind's answer standing, or let the Manager answer it; each undoable here or in Settings. */}
      {questions === undefined ? null : <StandingAnswerPanel key={`standing-${a.id}`} api={api} approval={a} questions={questions} draft={questionDraft} />}

      {/* D217: the access card above is its display, in the kernel's words. */}
      {a.display === undefined || access !== undefined || (summary !== undefined && charter === undefined) ? null : charter !== undefined ? (
        // Keyed by approval, so the details' open state never carries over to another approval. A pending one carries
        // the Ask or change box (phase 8 item 18d), posting into the thread Wright drafted it in.
        <CharterDisplay
          key={a.id}
          parts={charter}
          display={a.display}
          readinessFix={
            pending
              ? (line) => (line.status === "flagged" ? trackerFix(trackerLine(line.text), trackerOpen === trackerLine(line.text)?.kind, (kind) => setTrackerOpen((open) => (open === kind ? null : kind))) : null)
              : undefined
          }
          afterReadiness={
            pending && trackerOpen !== null ? (
              <TrackerPanel
                api={api}
                kind={trackerOpen}
                member={charterMember(a)}
                grant={ownerGrant}
                onToggle={onTick}
                verb="Allow once"
                disabled={disabled}
              />
            ) : null
          }
        >
          {pending ? <CharterAsk api={api} approval={a} linkToThread /> : null}
        </CharterDisplay>
      ) : (
        displayWell
      )}

      {summary === undefined && access === undefined && email === undefined ? (
        payloadWell
      ) : (
        // D171 (after D137/D169): what the exact lines and payload say, one click away; the plain summary is above.
        <details className="approvals-advice-details" data-testid="approval-details">
          <summary>Details: the exact lines and payload</summary>
          {a.display === undefined ? null : displayWell}
          {payloadWell}
        </details>
      )}

      {pending ? (
        <div className="approvals-decide">
          {/* D50: a held enable's Draft / Live only when the listing reads it Draft; already Live, or its mode unread, says so (no choice, no mode sent). */}
          {heldMode === undefined ? null : heldMode === "draft" ? (
            <EnableModeChoice value={enableMode} onChange={onEnableMode} disabled={disabled} focusLost={modeFocusLost} rootRef={modeRootRef} />
          ) : heldMode === "live" ? (
            <EnableAlreadyLive focusLost={modeFocusLost} rootRef={modeRootRef} />
          ) : (
            <EnableModeUnknown reading={heldMode === "reading"} focusLost={modeFocusLost} rootRef={modeRootRef} />
          )}
          <div className="approvals-actions">
            <Button
              variant="primary"
              kbd="A"
              aria-keyshortcuts="A"
              loading={busyOn("once")}
              disabled={off("once") || (questions !== undefined && !questionComplete(questions, questionDraft))}
              onClick={() => onDecide("once")}
            >
              {questions !== undefined ? "Answer" : held !== undefined ? held.once : "Allow once"}
            </Button>
            {!noAlways ? (
              <Button
                variant="secondary"
                kbd="⇧A"
                aria-keyshortcuts="Shift+A"
                loading={busyOn("always")}
                disabled={off("always")}
                onClick={() => onDecide("always")}
              >
                Always for this playbook
              </Button>
            ) : null}
            {email === undefined || a.gmail_always === undefined || a.email_needs !== undefined ? null : (
              <Button variant="secondary" loading={busyOn("gmail_always")} disabled={off("gmail_always")} onClick={onGmailAlways} data-testid="email-gmail-always">
                {printable(a.gmail_always.label)}
              </Button>
            )}
            <Button variant="danger" kbd="D" aria-keyshortcuts="D" loading={busyOn("deny")} disabled={off("deny")} onClick={() => onDecide("deny")}>
              {questions !== undefined ? "Decline" : held !== undefined ? held.deny : "Deny"}
            </Button>
            {email === undefined || email.service === "yahoo" ? null : email.stage === "unknown" ? (
              <OpenInGmail api={api} url={gmailPageIn(email.mailbox)}>
                Open Sent in Gmail
              </OpenInGmail>
            ) : email.url === undefined ? null : (
              <OpenInGmail api={api} url={gmailPageIn(email.mailbox, email.url)}>
                Open the draft in Gmail
              </OpenInGmail>
            )}
          </div>
          {/* D90: a question can be kept for the owner, out of auto mode's and the Manager's reach. D206: once help was
              asked for, one line says who may answer and when, and carries that choice. */}
          {questions === undefined ? null : help.help !== undefined ? <HelpHoldLine state={help} disabled={disabled} /> : <OwnerHold api={api} approval={a} disabled={disabled} onChanged={() => liveStoreFor(api).refetch("approvals")} />}
          {notice === undefined ? null : (
            <FailureLine report={notice.report}>
              <p className="approvals-notice" data-tone={notice.tone} role="status" data-testid="approval-notice">
                {notice.text}
              </p>
            </FailureLine>
          )}
        </div>
      ) : null}
    </section>
  );
}

interface GoneDetailProps {
  readonly focusLost: RefObject<boolean>;
  readonly id: number;
  readonly reason: GoneReason;
  readonly action: string | undefined;
  readonly notice: Notice | undefined;
}

/**
 * The selected approval left the list: nothing is decidable until the owner picks another. The words say
 * only what the screen saw (the kernel's pending list no longer has it; a decided one is no longer listed),
 * never why: it may have been decided in another window, or expired, or the decided list was hidden.
 */
function GoneDetail({ focusLost, id, reason, action, notice }: GoneDetailProps) {
  const ref = useRef<HTMLElement>(null);
  // It replaces the detail, so a focused decision button is removed with it: focus this instead of <body>.
  useLayoutEffect(() => keepFocus(ref.current, null), []);
  usePaneFocus(focusLost, ref, () => ref.current);
  return (
    <section className="approvals-detail" data-testid="approval-gone" data-approval-id={id} role="status" ref={ref} tabIndex={-1}>
      <h2 className="approvals-title">{action === undefined ? `#${id}` : printable(action)}</h2>
      <p className="approvals-note">
        {reason === "hidden" ? `#${id} is decided and no longer in the list.` : `#${id} is no longer waiting on you: the kernel's pending list doesn't have it now.`} Pick an
        approval (J / K or a click){reason === "hidden" ? "" : " to decide it"}; nothing here acts until you do.
      </p>
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="approvals-notice" data-tone={notice.tone} data-testid="approval-notice">
            {notice.text}
          </p>
        </FailureLine>
      )}
    </section>
  );
}

interface OutcomeProps {
  readonly approval: Approval;
  readonly message: BrainMessage | undefined;
  readonly messagesError: ResourceError | undefined;
  readonly focusRef: RefObject<HTMLDivElement | null>;
}

function Outcome({ approval: a, message, messagesError, focusRef }: OutcomeProps) {
  const email = emailApprovalOf(a) !== undefined;
  return (
    <div className="approvals-outcome" data-testid="approval-outcome" role="status" ref={focusRef} tabIndex={-1}>
      <p className="approvals-decision">
        <Badge tone={a.withdrawn_for_discard !== undefined || a.answered_elsewhere !== undefined || a.lane_delivery !== undefined ? "neutral" : a.status === "denied" ? "danger" : "ok"}>{decisionWord(a)}</Badge>
        <span>{decisionSentence(a)}</span>
      </p>
      {a.applied === undefined ? null : (
        <p className="approvals-applied" data-testid="approval-applied">
          <span className="approvals-label">Kernel</span>
          <span>{printable(a.applied)}</span>
        </p>
      )}
      {a.apply_refused === undefined ? null : (
        <div className="approvals-applied" data-testid="approval-refused">
          <span className="approvals-label">Not applied</span>
          <span>{printable(a.apply_refused)}</span>
          {a.apply_detail === undefined ? null : <pre className="approvals-pre approvals-pre-inline">{printable(a.apply_detail, true)}</pre>}
        </div>
      )}
      {/* An email's agent is told once it is known what became of it, so nothing is on its way before that. */}
      {email && message === undefined && messagesError === undefined ? null : <div className="approvals-well">
        <div className="approvals-well-head">
          <span>The message {printable(a.requesting_agent)} gets</span>
          <span className="approvals-spacer" />
          <span className="approvals-well-note">{message === undefined ? "" : printable(message.status)}</span>
          {message === undefined ? null : <CopyButton value={printable(message.text, true)} what="message" tipAlign="right" />}
        </div>
        {message === undefined ? (
          messagesError === undefined ? (
            <p className="approvals-note" data-testid="approval-message-pending">
              The kernel queues it with the decision; it shows here once the kernel has it.
            </p>
          ) : null
        ) : (
          <pre className="approvals-pre" data-testid="approval-message">
            {printable(message.text, true)}
          </pre>
        )}
        {messagesError === undefined ? null : (
          <ReadSentence latest={messagesError} step={READ_MESSAGES} down={DOWN}>
            {(why) => (
              <p className="approvals-note" data-testid="approval-message-error">
                {`Couldn't read the agent's messages${message === undefined ? "" : "; this one is from the last read that answered"}. ${why}`}
              </p>
            )}
          </ReadSentence>
        )}
      </div>}
    </div>
  );
}

// ---- grants ------------------------------------------------------------------------------------

interface GrantsSectionProps {
  readonly grants: readonly Grant[] | undefined;
  readonly error: ResourceError | undefined;
  /** A refetch that failed after an earlier read answered: the grants on screen are the older answer. */
  readonly staleError: ResourceError | undefined;
  readonly loading: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly notice: GrantNotice | undefined;
  readonly busyIds: ReadonlySet<number>;
  readonly onRevoke: (grant: Grant) => void;
}

function GrantsSection({ grants, error, staleError: stale, loading, headingRef, notice, busyIds, onRevoke }: GrantsSectionProps) {
  const headingId = useId();
  let body: ReactNode;
  if (grants === undefined && error !== undefined) body = <ReadSentence latest={error} step={READ_GRANTS} down={DOWN}>{(why) => <p className="approvals-note">{`Couldn't load grants. ${why}`}</p>}</ReadSentence>;
  else if (grants === undefined || loading) body = <LoadingLine text="Reading grants…" className="approvals-note" />;
  else if (grants.length === 0)
    body = <p className="approvals-note">No standing grants. "Always for this playbook" adds one; it shows here with Revoke.</p>;
  else
    body = (
      <ul className="approvals-grants" aria-labelledby={headingId}>
        {grants.map((g) => (
          <li key={g.id} className="approvals-grant" data-testid={`grant-${g.id}`}>
            <div className="approvals-grant-main">
              <div className="approvals-grant-top">
                <span className="approvals-grant-action">{printable(g.action)}</span>
                {g.current ? null : (
                  <span data-testid="grant-not-current">
                    <Badge tone="attention">not current</Badge>
                  </span>
                )}
              </div>
              <div className="approvals-grant-meta">
                {playbookText(g.playbook)} · {printable(g.requesting_agent)} · #{g.id} · granted {clock(g.granted_at)}
                {g.current ? "" : " · the playbook has a newer version, so it no longer matches"}
              </div>
              <pre className="approvals-pre approvals-pre-small">{payloadText(g.payload)}</pre>
            </div>
            <Button size="row" variant="secondary" loading={busyIds.has(g.id)} onClick={() => onRevoke(g)} aria-label={`Revoke grant #${g.id}`}>
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    );
  return (
    <section className="approvals-grants-section" aria-labelledby={headingId} data-testid="approvals-grants">
      <h2 className="approvals-section-title" id={headingId} ref={headingRef} tabIndex={-1}>
        Standing grants{grants === undefined || grants.length === 0 ? "" : ` (${grants.length})`}
      </h2>
      {stale === undefined ? null : (
        <ReadFailure latest={stale} step={READ_GRANTS}>
          {(why) => (
            <p className="approvals-note" role="status" data-testid="grants-stale">
              {`These grants are from the last read that answered; the latest one failed: ${why}.`}
            </p>
          )}
        </ReadFailure>
      )}
      {body}
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="approvals-note" role="status" data-testid="grant-notice">
            {notice.text}
          </p>
        </FailureLine>
      )}
    </section>
  );
}
