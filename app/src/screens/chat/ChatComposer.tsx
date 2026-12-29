// The thread's composer: Enter sends, Shift+Enter is a newline, blank text
// never sends, at most 8000 characters (`AskBody`). It sends `POST /ask` with
// the thread's agent; a `202` clears it (unless the owner kept typing while
// the ask was in flight), a refusal shows the kernel's words
// and keeps the text. A specialist's composer offers only "No workspace" and
// the workspaces its `GET /agents/:id` lists; Wright's offers none.
//
// The workspace choice is remembered per crew member for the app's lifetime,
// across leaving the thread or the Chat screen. With nothing chosen, a sole
// listed workspace is preselected; a remembered one the list no longer has
// becomes "No workspace" (and stays so) once the list has answered.
// The list is read again, as Team reads it, on each roster event in the feed
// (a charter change's `agent_settings_set`) and on each reconnect; a read that
// did not reach the kernel says it is retrying, and retries, never a final
// "not reachable".
//
// D115: beside the picker, a line says which projects the member serves now (its Manager slots, `GET /agents/:id`
// `serves`), so the picker, which lists only the charter's workspaces, is never read as "what it's working on". A
// served project the charter doesn't list is named as such, with a link to Team, where the owner can add it.
// The memory is a per-bridge map here, not in the live store: that store
// holds kernel answers only, and this is the owner's choice.
//
// Thread continuity (phase 8 item 17c): a Reply puts "Replying to: <first
// line>" above the field (× or Esc closes it) and the send carries
// `continues`; a pasted reference link becomes a chip and the send carries
// `references`, never the link in the text. A plain send is the body it always
// was. Every refusal is shown in plain words (`refusalWords`), keeping the
// text, the strip and the chip. A `202` clears only what that send carried:
// text typed, a Reply opened or a reference pasted while it was in flight
// stays for the next message. While a summary is being written, Send waits.
//
// The box itself is the shared `Composer` (D279); the send guard lives here, in
// the one handler that calls the kernel. While an answer to the owner is being
// written, Stop stands in Send's place and ends that answer's session
// (`POST /sessions/:id/stop`). Messages queue in a chat, so Enter still sends.
import { readFailureOf } from "../../components/Failure/failure-model";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AgentDetailResponse, AskReference, AskResponse, ServedProject, StudioBridge } from "../../api/contract";
import { Composer, SelectField } from "../../components/Input/Input";
import { choicesOf } from "../../components/SuggestedReply/choices";
import { useSuggestedReply } from "../../components/SuggestedReply/SuggestedReply";
import { REFETCH_THROTTLE_MS } from "../../store/store";
import { navigation, useDraft } from "../../shell/navigation";
import { placeText } from "../../shell/place";
import { TalkInBox } from "../../shell/TalkInBox";
import { talkOf, useTalk } from "../../shell/TalkView";
import { liveStoreFor, useConnectionState, useRosterEventId } from "../../store/react";
import { askBodyOf, parseReference, refusalWords } from "./continuity";
import { type CardRefusal, Refusal } from "./cardActions";
import type { ThreadRef } from "./continuity";
import { WRIGHT, write } from "./model";
import { CloseIcon, ReferenceChip } from "./ReferenceChip";
import type { ChipState } from "./ReferenceChip";
import { lastPart } from "../../platform/paths";
import type { AnsweredMessage, ReplyTarget } from "./ThreadControls";

export const MAX_ASK_LENGTH = 8000;

export interface ChatComposerProps {
  readonly api: StudioBridge;
  readonly agent: string;
  readonly agentName: string;
  readonly text: string;
  readonly onTextChange: (text: string) => void;
  readonly inputRef: RefObject<HTMLTextAreaElement | null>;
  /** The agent message an open Reply continues; its strip shows above the field. */
  readonly replyTo?: ReplyTarget | null;
  readonly onCancelReply?: () => void;
  /** The attached reference, sent as `references`. */
  readonly chip?: ChipState | null;
  /** The referenced thread's agent's name when it is another agent's. */
  readonly chipOtherAgent?: string;
  readonly onChipUse?: (use: AskReference["use"]) => void;
  readonly onChipRemove?: () => void;
  /** A pasted reference link; without it, a paste is plain text. */
  readonly onPasteReference?: (ref: ThreadRef) => void;
  /**
   * After a `202`: the strip and the chip that went out with the message are spent. `sent` is what the send read when
   * it started, so the owner of this state clears only that: a Reply or a reference set while the ask was in flight is
   * the owner's next message and stays.
   */
  readonly onSent?: (sent: SentContext) => void;
  /** The id of the line saying why Send waits (a summary is being written); `undefined` when it does not. */
  readonly waitingOn?: string;
  /** The session writing the newest answer to the owner; `undefined` while none is being written. */
  readonly answering?: number | undefined;
  /** The newest answer, when the box may suggest a reply to it. Only in Wright's chat: only Wright is asked to write choices so. */
  readonly answered?: AnsweredMessage | undefined;
  /** A card waits in this chat: its own buttons answer it, so the box suggests nothing. */
  readonly cardWaits?: boolean;
}

/** The Reply strip and the chip a send carried, as they were when it started (`null`: none). */
export interface SentContext {
  readonly replyTo: ReplyTarget | null;
  readonly chip: ChipState | null;
}

// Per bridge (the app has one for its whole life), per agent id: the owner's
// last workspace choice, where "" is an explicit "No workspace". Never persisted.
const chosenWorkspaces = new WeakMap<StudioBridge, Map<string, string>>();

function chosenFor(api: StudioBridge): Map<string, string> {
  let chosen = chosenWorkspaces.get(api);
  if (chosen === undefined) {
    chosen = new Map();
    chosenWorkspaces.set(api, chosen);
  }
  return chosen;
}

/** What the picker shows: a remembered listed workspace, else a sole listed one when nothing was chosen, else "No workspace". */
function shownWorkspace(remembered: string | undefined, list: readonly string[]): string {
  if (remembered === undefined) return list.length === 1 ? (list[0] ?? "") : "";
  return remembered !== "" && list.includes(remembered) ? remembered : "";
}

/** A served project's name as the owner knows it: its repo's name, else its folder's. */
export function servedName(p: ServedProject): string {
  const from = p.repo !== null && p.repo !== "" ? p.repo : p.path;
  return lastPart(from) ?? from;
}

/** D115: the line beside the picker, or undefined when the member serves no project (or the kernel predates D115). */
export function servesLine(agentName: string, serves: readonly ServedProject[]): { readonly text: string; readonly unlisted: readonly string[]; readonly unread: boolean } | undefined {
  if (serves.length === 0) return undefined;
  const names = serves.map(servedName);
  // Only a known "not listed" is named; `null` (the settings file does not read ok) is unknown, never missing.
  const unlisted = serves.filter((p) => p.listed === false).map(servedName);
  return { text: `${agentName} serves ${names.join(", ")} as Manager.`, unlisted, unread: serves.some((p) => p.listed === null) };
}

interface WorkspacesState {
  readonly list: readonly string[];
  readonly serves: readonly ServedProject[];
  /** A refusal's words; "" when the last read answered ok, or did not reach the kernel (`retrying` says so). */
  readonly error: string;
  /** The last read did not reach the kernel: another is coming (a timer, the feed's reconnect), so this is not final. */
  readonly retrying: boolean;
}

/** The hint while the member's workspaces could not be read for want of the kernel: a retry is coming, so it is never final. */
export const WORKSPACES_RETRYING = "Can't reach the kernel yet, so its workspaces aren't known. Retrying…";
/** The first retry after a read that did not reach the kernel, doubled each time up to `WORKSPACES_RETRY_CAP_MS`. */
export const WORKSPACES_RETRY_MS = 1_000;
export const WORKSPACES_RETRY_CAP_MS = 10_000;

const NONE: WorkspacesState = { list: [], serves: [], error: "", retrying: false };

/**
 * The workspaces `GET /agents/:id` lists for `agent` (none for Wright, none while it has not answered), and the projects it serves.
 * Read when the member is picked and again, as Team reads it, on each roster event in the feed (an `agent_settings_set`
 * from a charter change among them; trailing, `REFETCH_THROTTLE_MS` after the last) and each time the feed comes back
 * live after it was live (a reconnect; the first connect is the pick's own read). A read that did not reach the kernel is `retrying`, and is read again after a backoff even while the
 * feed stays live. A later failure keeps the last answer's list. An answer older than the latest read is dropped.
 */
function useWorkspaces(api: StudioBridge, agent: string): WorkspacesState {
  const [state, setState] = useState<WorkspacesState & { readonly agent: string }>({ agent, ...NONE });
  const rosterEventId = useRosterEventId(api);
  const connection = useConnectionState(api);
  const generation = useRef(0);
  const retry = useRef<{ timer: number | undefined; delay: number }>({ timer: undefined, delay: WORKSPACES_RETRY_MS });

  const fetchOnce = useCallback(() => {
    if (agent === WRIGHT) return;
    generation.current += 1;
    const mine = generation.current;
    window.clearTimeout(retry.current.timer);
    retry.current.timer = undefined;
    const unreached = () => {
      setState((prev) => (prev.agent === agent ? { ...prev, error: "", retrying: true } : { agent, ...NONE, retrying: true }));
      const delay = retry.current.delay;
      retry.current.delay = Math.min(delay * 2, WORKSPACES_RETRY_CAP_MS);
      retry.current.timer = window.setTimeout(fetchOnce, delay);
    };
    api
      .request<AgentDetailResponse>({ method: "GET", path: "/agents/:id", params: { id: agent } })
      .then(
        (result) => {
          if (generation.current !== mine) return;
          if (result.ok) {
            retry.current.delay = WORKSPACES_RETRY_MS;
            const list = Array.isArray(result.body.workspaces) ? result.body.workspaces.filter((w) => typeof w === "string") : [];
            // A remembered workspace the kernel no longer lists is dropped to an explicit "No workspace",
            // never deleted (a sole remaining one must not be preselected). A refusal leaves it: the list is unknown.
            const chosen = chosenFor(api);
            const remembered = chosen.get(agent);
            if (remembered !== undefined && remembered !== "" && !list.includes(remembered)) chosen.set(agent, "");
            const serves = Array.isArray(result.body.serves) ? result.body.serves : [];
            setState({ agent, list, serves, error: "", retrying: false });
          } else if ("connection" in result) {
            unreached();
          } else {
            retry.current.delay = WORKSPACES_RETRY_MS;
            const error = `Its workspaces couldn't be read: ${readFailureOf(result, { action: "Read the crew member", request: "GET /agents/:id" }).why}.`;
            setState((prev) => (prev.agent === agent ? { ...prev, error, retrying: false } : { agent, ...NONE, error }));
          }
        },
        () => {
          if (generation.current === mine) unreached();
        },
      );
  }, [api, agent]);

  useEffect(() => {
    retry.current.delay = WORKSPACES_RETRY_MS;
    fetchOnce();
    return () => {
      // The read in flight, and any retry, are dropped once the member changes or the composer unmounts.
      generation.current += 1;
      window.clearTimeout(retry.current.timer);
      retry.current.timer = undefined;
    };
  }, [fetchOnce]);

  // Only a roster event newer than the last one seen reads again: picking a member (a new `fetchOnce`) reruns this
  // effect too, and that pick's own read above is the only one it owes.
  const seenRosterEvent = useRef(rosterEventId);
  useEffect(() => {
    if (rosterEventId === seenRosterEvent.current) return;
    seenRosterEvent.current = rosterEventId;
    const timer = window.setTimeout(fetchOnce, REFETCH_THROTTLE_MS);
    return () => window.clearTimeout(timer);
  }, [rosterEventId, fetchOnce]);

  // A reconnect: the feed was not following, so the charter may have changed unseen (and a read that failed with it is owed).
  // `reconnecting` -> `live` only: the store's first `connecting` -> `live` owes nothing beyond the pick's own read
  // (a read that did not reach the kernel before it has the retry timer).
  const lastConnection = useRef(connection);
  useEffect(() => {
    const before = lastConnection.current;
    lastConnection.current = connection;
    if (connection === "live" && before === "reconnecting") fetchOnce();
  }, [connection, fetchOnce]);

  return state.agent === agent ? state : NONE;
}

/** D115: which projects the member serves, and which of them its charter doesn't list (so the picker can't offer them). */
function ServesLine({ agent, agentName, serves }: { readonly agent: string; readonly agentName: string; readonly serves: readonly ServedProject[] }) {
  const line = servesLine(agentName, serves);
  if (line === undefined) return null;
  return (
    <p className="chat-serves" data-testid="chat-serves">
      {line.text}
      {line.unread ? (
        <>
          {" "}
          <span data-testid="chat-serves-unread">Its charter's workspaces couldn't be read.</span>
        </>
      ) : null}
      {line.unlisted.length === 0 ? null : (
        <>
          {" "}
          <span data-testid="chat-serves-unlisted">
            Not in its charter, so not offered here: {line.unlisted.join(", ")}.
          </span>{" "}
          <a href={`#/team/${encodeURIComponent(agent)}`} data-testid="chat-serves-team">
            Add in Team
          </a>
        </>
      )}
    </p>
  );
}

export function ChatComposer({
  api,
  agent,
  agentName,
  text,
  onTextChange,
  inputRef,
  replyTo = null,
  onCancelReply,
  chip = null,
  chipOtherAgent,
  onChipUse,
  onChipRemove,
  onPasteReference,
  onSent,
  waitingOn,
  answering,
  answered,
  cardWaits = false,
}: ChatComposerProps) {
  const isWright = agent === WRIGHT;
  const workspaces = useWorkspaces(api, agent);
  // The memory is the source of truth across mounts; choosing writes it and re-renders.
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const workspace = isWright ? "" : shownWorkspace(chosenFor(api).get(agent), workspaces.list);
  const choose = (value: string): void => {
    chosenFor(api).set(agent, value);
    rerender();
  };
  // D216: what the owner had open before Chat goes with a message to Wright, in sight here and theirs to remove. The
  // steps before this one don't change while Chat is on show, so it is read as the composer draws.
  const [removedPlace, setRemovedPlace] = useDraft("chat:place-removed", "");
  const from = isWright ? navigation.cameFrom() : undefined;
  const open = from === undefined || from.key === removedPlace ? undefined : from;
  const [refusal, setRefusal] = useState<CardRefusal>("");
  // A ref, not state: two Enters in one tick must not both pass the guard.
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  // The text as it is now, read after the ask answers (the closure's `text` is the text sent).
  const latest = useRef(text);
  useLayoutEffect(() => {
    latest.current = text;
  }, [text]);

  // D272: the choice the newest answer recommends, in grey. A press fills the box and opens the Reply to that answer, in
  // sight above it, so that Wright knows what is chosen; the owner sends. Quiet during a talk, and once it was answered.
  const talking = useTalk(talkOf(api), (s) => s.phase !== "off");
  const [repliedTo, setRepliedTo] = useState<number | null>(null);
  const offered = !isWright || talking || cardWaits || sending || answered?.message === repliedTo ? undefined : answered;
  const offeredText = offered?.answer;
  const choices = useMemo(() => (offeredText === undefined ? undefined : choicesOf(offeredText)), [offeredText]);
  const suggested = useSuggestedReply({
    choices,
    about: offered?.message ?? 0,
    text,
    onFill: (words) => {
      onTextChange(words);
      offered?.reply();
    },
    box: inputRef,
  });

  const send = async (): Promise<void> => {
    if (inFlight.current || waitingOn !== undefined) return;
    // Blank text never reaches the kernel (it would answer 400 invalid_body).
    if (text.trim() === "" || text.length > MAX_ASK_LENGTH) return;
    // Only a listed workspace is ever sent.
    const chosen = !isWright && workspace !== "" && workspaces.list.includes(workspace) ? workspace : undefined;
    const sent = text;
    const sentContext: SentContext = { replyTo, chip };
    const continues = replyTo === null ? undefined : replyTo.message;
    const references: AskReference[] | undefined = chip === null ? undefined : [{ thread: chip.thread, use: chip.use }];
    inFlight.current = true;
    setSending(true);
    let outcome;
    try {
      outcome = await write<AskResponse>(api, "/ask", undefined, askBodyOf({ text: sent, agent, workspace: chosen, continues, references, ...(open === undefined ? {} : { place: open.place }) }), [`thread:${agent}`, "messages"]);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
    if (outcome.ok) {
      setRefusal("");
      setRepliedTo(answered?.message ?? null);
      // Clear only what was sent: anything typed meanwhile is the owner's next message.
      if (latest.current === sent) onTextChange("");
      onSent?.(sentContext);
    } else {
      // The text, the strip and the chip all stay: the owner fixes what the words say and sends again.
      setRefusal({ text: refusalWords(outcome, "send"), report: outcome.failure.report });
    }
  };

  // The session Stop was pressed for: pressed until its answer has ended.
  const [stopping, setStopping] = useState<number | null>(null);
  const stopSent = useRef<number | null>(null);
  const stop = async (session: number): Promise<void> => {
    if (stopSent.current === session) return;
    stopSent.current = session;
    setStopping(session);
    const outcome = await write(api, "/sessions/:id/stop", { id: session }, undefined, [`thread:${agent}`, "messages"]);
    if (outcome.ok) return;
    stopSent.current = null;
    setStopping(null);
    // It had ended by itself: the thread says how.
    if (outcome.code === "not_running") liveStoreFor(api).refetch(`thread:${agent}`);
    else setRefusal({ text: outcome.failure.text, report: outcome.failure.report });
  };

  return (
    <div className="chat-composer">
      {replyTo === null ? null : (
        <div className="chat-reply-strip" role="group" aria-label="Reply">
          <svg className="chat-thread-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
          </svg>
          <span className="chat-reply-text">
            Replying to: <b>{replyTo.firstLine}</b>
          </span>
          <kbd className="btn-kbd" aria-hidden="true">
            Esc
          </kbd>
          <button type="button" className="chat-x" aria-label="Cancel reply" onClick={() => onCancelReply?.()}>
            <CloseIcon />
          </button>
        </div>
      )}
      {chip === null ? null : (
        <ReferenceChip chip={chip} {...(chipOtherAgent === undefined ? {} : { otherAgent: chipOtherAgent })} onUse={(use) => onChipUse?.(use)} onRemove={() => onChipRemove?.()} />
      )}
      {open === undefined ? null : (
        <div className="chat-ref-chips">
          <div className="chat-ref-chip" role="group" aria-label="What Wright is told you had open" data-testid="chat-place">
            <span className="chat-ref-title">
              You had open: <b>{placeText(open.place)}</b>
            </span>
            <button
              type="button"
              className="chat-x"
              aria-label={`Don't tell Wright about ${placeText(open.place)}`}
              title="Don't tell Wright"
              onClick={(event) => {
                // The control goes with the chip: focus returns to the field.
                event.currentTarget.closest(".chat-composer")?.querySelector("textarea")?.focus();
                setRemovedPlace(open.key);
              }}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      )}
      {isWright ? null : (
        <div className="chat-workspace">
          <SelectField label="Workspace" value={workspace} onChange={(event) => choose(event.target.value)} hint={workspaces.retrying ? WORKSPACES_RETRYING : workspaces.error === "" ? undefined : workspaces.error}>
            <option value="">No workspace</option>
            {workspaces.list.map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </SelectField>
          <ServesLine agent={agent} agentName={agentName} serves={workspaces.serves} />
        </div>
      )}
      <Composer
        ref={inputRef}
        aria-label={replyTo === null ? `Message ${agentName}` : `Reply to ${agentName}`}
        placeholder={suggested.grey !== undefined ? suggested.grey : replyTo !== null ? `Reply to ${agentName}` : answering !== undefined ? `${agentName} is working. Write your next message…` : isWright ? "Ask Wright anything, or tell it a duty…" : `Message ${agentName}…`}
        aria-describedby={suggested.describedBy}
        onKeyDown={(event) => void suggested.onKeyDown(event)}
        suggested={{ shown: suggested.grey !== undefined, hint: suggested.hint }}
        maxLength={MAX_ASK_LENGTH}
        value={text}
        onValueChange={onTextChange}
        onSend={() => void send()}
        sending={sending}
        send={{ disabled: waitingOn !== undefined, title: waitingOn === undefined ? undefined : "Waits for the summary", describedBy: waitingOn }}
        stop={answering === undefined ? undefined : { onStop: () => void stop(answering), stopping: stopping === answering, label: `Stop ${agentName}'s answer` }}
        sendsMeanwhile
        note={waitingOn === undefined ? "Enter sends this too, without stopping the answer." : undefined}
        tool={isWright ? <TalkInBox api={api} /> : undefined}
        onPaste={(event) => {
          if (onPasteReference === undefined) return;
          // Only a whole pasted reference link becomes a chip; any other paste is the owner's text.
          const ref = parseReference(event.clipboardData.getData("text/plain") || event.clipboardData.getData("text"));
          if (ref === undefined) return;
          event.preventDefault();
          onPasteReference(ref);
        }}
      />
      {suggested.others}
      <Refusal refusal={refusal} />
    </div>
  );
}
