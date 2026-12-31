// Chat: Wright's thread at `#/chat`, a specialist's at `#/chat/<agent-id>`
// (an id not in `GET /agents` falls back to Wright's). The thread is
// `GET /threads/:agent` through the live store, oldest first: message
// bubbles, one-line event cards, the playbook and trigger cards those events
// name, and the agent's pending approvals inline at the end, then the
// composer. `#/chat?playbook=<id>` (an approval's Open playbook link) opens
// Wright's thread scrolled to that playbook's card, or says the card is not in
// what is loaded. `#/chat?reply=<id>` / `?answer=<id>` (the charter card's Go
// to the reply and View) scroll to that message row, loading earlier pages
// until it is found, and light it briefly; a row the thread cannot show is
// marked unfound, so the card says so. Every kernel string is a React text child only.
// Phase 8 item 17c: thread continuity (`ThreadControls.tsx`) draws each thread's
// header, Reply, Summarize & start fresh with its ⓘ, the preview and the
// composer's strip and chip, when the kernel's answer carries `threads`.
import type { ReadStep } from "../../components/Failure/failure-model";
import { ReadSentence, type Unread, unreadOf } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Approval, DraftOutput, RosterEntry, StudioBridge, ThreadItem, ThreadResponse } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { ChatBubble } from "../../components/ChatBubble/ChatBubble";
import { cardName, cardTitle } from "../../components/EventCard/CardHeader";
import { EventCard } from "../../components/EventCard/EventCard";
import { StatusDot } from "../../components/StatusDot/StatusDot";
import { isEditableTarget, listMove } from "../../commands/keyboard";
import { liveStoreFor, useReplyText, useResource } from "../../store/react";
import { threadResource } from "../../store/resources";
import { printable } from "../approvals/printable";
import { isCharterApproval } from "../approvals/subject";
import { sharedNames } from "../team/model";
import { ApprovalCard, CharterCard, PlaybookCard, TriggerCard } from "./cards";
import { ChatComposer } from "./ChatComposer";
import { useHash } from "./CrewSection";
import { Asked, ChainStopped, FromAgent } from "./BetweenAgents";
import { isAsked, isSentBack, joinThreads } from "./continuity";
import { takeComposerHandoff } from "./handoff";
import { AccountLinks } from "./AccountLinks";
import { ConnectorLine, DraftCard, PollQueuedLine, SkipGroupCard, groupThreadRows, useDraftList } from "./integrationCards";
import type { ThreadRow } from "./integrationCards";
import {
  WRIGHT,
  clock,
  eventKindOf,
  eventTarget,
  focusLost,
  hashAgent,
  markMessageUnfound,
  messageFromHash,
  navigate,
  onComposerFocusRequest,
  playbookFromHash,
  READ_THREAD,
  THREAD_DOWN,
  refId,
  resolveBridge,
  sentAlong,
  titleChipFor,
  newestAnswer,
  writeAnswerSeen,
  writeSeen,
} from "./model";
import type { MessagePart } from "./model";
import { OwnMessage, isTakenBack } from "./OwnMessage";
import { RowStateText, isStopped } from "./RowState";
import { useThreadContinuity } from "./ThreadControls";
import "./chat.css";
import { Bar, Loading } from "../../components/Loader/Loader";
import { useDraft, useKept, usePlaceName } from "../../shell/navigation";
import { placeText } from "../../shell/place";
import { NOT_FOR_WRIGHT, isNotForWright } from "../../shell/talk";

export const WRIGHT_EMPTY = "Ask Wright anything. It drafts playbooks and crew for you to approve.";

export interface ChatScreenProps {
  /** Defaults to `window.api`, else an inert bridge. */
  readonly api?: StudioBridge;
}

type MessageItem = Extract<ThreadItem, { readonly type: "message" }>;
type EventItem = Extract<ThreadItem, { readonly type: "event" }>;

function itemKey(item: ThreadItem): string {
  return `${item.type}:${item.id}`;
}

function nameOf(roster: readonly RosterEntry[] | undefined, id: string): string {
  if (id === WRIGHT) return roster?.find((a) => a.id === WRIGHT)?.display_name ?? "Wright";
  return roster?.find((a) => a.id === id)?.display_name ?? id;
}

function AgentAvatar({ agent, roster, size = 24 }: { readonly agent: string; readonly roster: readonly RosterEntry[] | undefined; readonly size?: number }) {
  const entry = roster?.find((a) => a.id === agent);
  return <Avatar agent={{ id: agent, name: nameOf(roster, agent), shape: entry?.avatar.shape, hue: entry?.avatar.hue }} state="idle" size={size} />;
}

/** The reply as it is written (D216): the text so far, in the bubble the finished reply will take. Nothing until the first words. */
function LiveReply({ api, item, roster, onGrow }: { readonly api: StudioBridge; readonly item: MessageItem; readonly roster: readonly RosterEntry[] | undefined; readonly onGrow: () => void }) {
  const text = useReplyText(item.id, api);
  useLayoutEffect(onGrow, [text, onGrow]);
  // Words heard in a talk that weren't for Wright: its mark is never shown, also while it arrives.
  if (text === undefined || text.trim() === "" || (item.spoken === true && NOT_FOR_WRIGHT.startsWith(text.trim()))) return null;
  return (
    <ChatBubble
      speaker={nameOf(roster, item.agent)}
      from={item.agent === WRIGHT ? "wright" : "specialist"}
      time=""
      body={text}
      streaming
      avatar={<AgentAvatar agent={item.agent} roster={roster} />}
    />
  );
}

/**
 * The session writing the newest answer to the owner's own message (`source` `ask`, as the kernel's `isOwnerSource`):
 * what Stop in the message box ends. A playbook's, a card's or another agent's work is never stopped from here.
 */
export function answeringSession(items: readonly ThreadItem[]): number | undefined {
  const row = items.findLast((i): i is MessageItem => i.type === "message" && i.source === "ask" && i.status === "running" && i.session_id !== null);
  return row?.session_id ?? undefined;
}

/** Under a page that the owner sent (D296, D299), until what came of it stands below. That comes however the task ends. */
function SentPage({ api, message, after }: { readonly api: StudioBridge; readonly message: number; readonly after: string }) {
  const tasks = useResource("browserTasks", api)?.data;
  const working = tasks?.tasks.some((task) => task.asked_message === message && task.status === "running") === true;
  return working ? (
    <p className="chat-state pending" role="status">
      Wright is reading the page
    </p>
  ) : (
    <p className="chat-state">{after}</p>
  );
}

interface MessageViewProps {
  readonly api: StudioBridge;
  /** Called when the reply being written grows: keeps the end in view. */
  readonly onGrow: () => void;
  readonly item: MessageItem;
  readonly agent: string;
  readonly roster: readonly RosterEntry[] | undefined;
  /** "Reply to <agent> · <time>" over an owner message that continues a thread. */
  readonly replyLabel?: string | undefined;
  /** How the reply continued its thread. */
  readonly note?: ReactNode;
  /** Reply, Summarize & start fresh and its ⓘ, under the reply. */
  readonly actions?: ReactNode;
  /** Take back or Send again, under the owner's own message (D322). */
  readonly own?: ReactNode;
  /** The part a `#/chat?reply=<id>` / `?answer=<id>` route just scrolled to: lit briefly (chat.css). */
  readonly lit?: MessagePart | undefined;
  /** Where the owner's own mailbox addresses in a reply link to (D226). */
  readonly links: ReadonlyMap<string, string>;
}

/** One message row: the owner's turn (or a quoted delegation), then the agent's reply or the row's state. */
function MessageView({ api, onGrow, item, agent, roster, replyLabel, note, actions, own, lit, links }: MessageViewProps) {
  const name = nameOf(roster, item.agent);
  const named = (id: string): string => nameOf(roster, id);
  const page = sentAlong(item);
  // What this agent asked another one: a line of the kernel's. The other one's chat has the rest.
  if (isAsked(item, agent)) {
    return (
      <div className="chat-message" data-message={item.id} data-status={item.status} data-highlight={lit}>
        <Asked item={item} nameOf={named} />
      </div>
    );
  }
  let outcome: ReactNode = null;
  if (item.status === "replied" && item.spoken === true && isNotForWright(item.reply_text)) {
    outcome = <p className="chat-state">This didn't sound meant for Wright, so it stayed quiet.</p>;
  } else if (page !== undefined) {
    // A page the owner sent (D296, D299): no session answers the question itself, what came of the task does, further down.
    outcome = <SentPage api={api} message={item.id} after={page.after} />;
  } else if (item.status === "replied") {
    outcome = (
      <ChatBubble
        speaker={name}
        from={item.agent === WRIGHT ? "wright" : "specialist"}
        time={item.from_agent !== null && item.reply_to === null && item.between !== undefined ? `${clock(item.updated_at)} · sent back to ${nameOf(roster, item.from_agent)}` : clock(item.updated_at)}
        body={item.reply_text ?? ""}
        links={links}
        avatar={<AgentAvatar agent={item.agent} roster={roster} />}
      />
    );
  } else if (item.status === "queued" || item.status === "running") {
    // "{name} is working on it", "Failed: <detail>", "Paused: retries at <time>": `RowStateText` holds the words
    // (the charter card's Reply line reads the same row state through it).
    outcome = (
      <>
        {item.status === "running" ? <LiveReply api={api} item={item} roster={roster} onGrow={onGrow} /> : null}
        <p className="chat-state pending" role="status">
          {item.status === "queued" && item.between?.into != null ? "Waiting for its turn in this chat" : <RowStateText item={item} name={name} />}
        </p>
      </>
    );
  } else if (item.status === "failed") {
    outcome = (
      <p className={isStopped(item) ? "chat-state" : "chat-state failed"}>
        <RowStateText item={item} name={name} />
      </p>
    );
  } else if (item.status === "parked") {
    outcome = (
      <p className="chat-state parked">
        <RowStateText item={item} name={name} />
      </p>
    );
  } else {
    outcome = <p className="chat-state">{String(item.status)}</p>;
  }

  // A kernel approval decision is queued with `source` `approval:<id>` (kernel/src/approvals/store.ts): the
  // kernel's words, never the owner's. Decided by `source` alone, never by the text.
  const decision = item.from_agent === null && item.source.startsWith("approval:") ? item.source.slice("approval:".length) : null;
  // What came of a browser task (D230, `tellMember` in kernel/src/browser/looking.ts): the kernel's line, then the report,
  // whose words may be a web page's. Plain text, closed until the owner opens it, and never the owner's bubble either.
  const browsed = item.from_agent === null && item.source.startsWith("browser:");
  const [line = "", ...report] = browsed ? item.text.split("\n\n") : [];
  return (
    <div className="chat-message" data-message={item.id} data-status={item.status} data-highlight={lit}>
      {browsed ? (
        <section className="chat-kernel" aria-label="Browser task" data-source={item.source}>
          <p className="chat-kernel-label">
            Kernel · Browser task · <time dateTime={item.created_at}>{clock(item.created_at)}</time>
          </p>
          <p className="chat-kernel-text">{report.length === 0 ? line : line.replace(/ Its report:$/, "").replace("the page the owner sent", "the page you sent").replace("what the owner sent of a page", "what you sent of a page")}</p>
          {report.length === 0 ? null : (
            <details className="chat-kernel-report">
              <summary>What {name} was told</summary>
              <p className="chat-kernel-text">{report.join("\n\n")}</p>
            </details>
          )}
        </section>
      ) : decision !== null ? (
        <section className="chat-kernel" aria-label={cardTitle(decision, "Kernel decision")} data-source={item.source}>
          <p className="chat-kernel-label">
            Kernel · {cardName(decision)} · <time dateTime={item.created_at}>{clock(item.created_at)}</time>
          </p>
          <p className="chat-kernel-text">{item.text}</p>
        </section>
      ) : item.from_agent === null ? (
        <>
          {replyLabel === undefined ? null : <p className="chat-thread-replyto">{replyLabel}</p>}
          <ChatBubble speaker="You" from="user" time={item.spoken === true ? `Spoken, ${clock(item.created_at)}` : clock(item.created_at)} body={page === undefined ? item.text : `${item.text}\n\n${page.line}`} />
          {item.place == null ? null : (
            <p className="chat-thread-replyto" data-testid="chat-sent-place">
              Wright was told you had open: {placeText(item.place)}
            </p>
          )}
        </>
      ) : (
        <FromAgent item={item} agent={agent} roster={roster} nameOf={named} />
      )}
      {note}
      {outcome}
      {own}
      {actions}
    </div>
  );
}

function EventView({ item }: { readonly item: EventItem }) {
  const kind = eventKindOf(item.kind);
  return (
    <EventCard
      variant="event"
      event={{ kind, subject: item.summary, time: clock(item.at), dateTime: item.at, target: eventTarget(kind) }}
      onOpen={(target) => navigate(target)}
    />
  );
}

/** The phase 6 kinds as cards; every other kind (and a draft event with no usable id) stays a one-line `EventView`. */
function IntegrationEvent({ api, item, drafts }: { readonly api: StudioBridge; readonly item: EventItem; readonly drafts: ReadonlyMap<number, DraftOutput> | undefined }) {
  if (item.kind === "draft_output_recorded") {
    const draftId = refId(item.ref, "draft_output_id");
    if (draftId !== undefined) return <DraftCard api={api} draftId={draftId} at={item.at} listed={drafts?.get(draftId)} />;
  } else if (item.kind === "poll_item_queued") {
    return <PollQueuedLine api={api} item={item} />;
  } else if (item.kind === "connector_status") {
    return <ConnectorLine api={api} item={item} />;
  }
  return <EventView item={item} />;
}

/** How long a revealed row stays lit: chat.css's `chat-reveal` runs over the same span. */
const REVEAL_LIT_MS = 1600;

/**
 * Where a reveal scrolls in a message row: the owner's bubble for `reply`, the agent's answer bubble for `answer`;
 * the row itself when it has no such bubble. A long answer below never pushes the Reply out of view.
 */
function revealTarget(row: HTMLElement, part: MessagePart): HTMLElement {
  const bubble = part === "reply" ? ':scope > .chat-bubble[data-from="user"]' : ':scope > .chat-bubble:not([data-from="user"])';
  return row.querySelector<HTMLElement>(bubble) ?? row;
}

/** The controls J and K move between: the phase 6 cards' toggles, and the phase 5 event lines' subjects. */
const CARD_STOPS = "[data-thread-card], .eventcard-event .eventcard-subject";

/** Merge pages oldest first, each item once; an item in both keeps `current`'s copy (it is the fresher read). */
function mergeItems(older: readonly ThreadItem[], current: readonly ThreadItem[]): ThreadItem[] {
  const seen = new Set<string>(current.map(itemKey));
  const out: ThreadItem[] = [];
  for (const item of older) {
    const key = itemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  seen.clear();
  for (const item of current) {
    const key = itemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const READ_ARCHIVED: ReadStep = { action: "Read the archived crew", request: "GET /agents" };

function ThreadUnavailable({ error, step, of }: { readonly error: Unread; readonly step: ReadStep; readonly of?: string }) {
  return (
    <div className="chat-empty chat-error" data-testid="chat-error">
      <p className="chat-empty-title">The thread is unavailable.</p>
      <ReadSentence latest={error} step={step} of={of} down={THREAD_DOWN}>
        {(why) => <p className="chat-empty-note">{why}</p>}
      </ReadSentence>
    </div>
  );
}

function Skeleton() {
  return (
    <Loading text="Loading the thread" testId="chat-loading" className="chat-skeleton">
      {[60, 80, 45].map((w, i) => (
        <div key={w} className="chat-skeleton-row" aria-hidden="true">
          <Bar className="chat-skeleton-dot" />
          <Bar className="chat-skeleton-line" width={`${w}%`} move={i} />
        </div>
      ))}
    </Loading>
  );
}

const NO_LINKS: ReadonlyMap<string, string> = new Map();

interface AgentThreadProps {
  readonly api: StudioBridge;
  readonly agent: string;
  readonly roster: readonly RosterEntry[] | undefined;
  readonly approvals: readonly Approval[] | undefined;
  /** An archived member (D312): its chat is only read. */
  readonly archived?: boolean;
}

function AgentThread({ api, agent, roster, approvals, archived = false }: AgentThreadProps) {
  const thread = useResource(threadResource(agent), api);
  const playbooks = useResource("playbooks", api);
  const triggers = useResource("triggers", api);
  const [older, setOlder] = useState<{ readonly items: readonly ThreadItem[]; readonly next: string | null } | null>(null);
  const [pageError, setPageError] = useState<Unread | undefined>(undefined);
  const [paging, setPaging] = useState(false);
  // A ref, not state: two clicks in one tick must not both send the same cursor.
  const pagingNow = useRef(false);
  const [text, setText] = useDraft(`chat:${agent}`, "");
  // Skip ids of the groups the owner opened. A group is open if any of its skips is here, so it stays open when
  // Load earlier or a live skip extends the run (its first skip, and so its key, can change). Per thread: this
  // component is keyed by agent, so a thread switch starts empty; ids are never reused, so none go stale.
  const [openSkips, setOpenSkips] = useKept<ReadonlySet<number>>(`chat:${agent}:skips`, () => new Set());
  const toggleSkips = (ids: readonly number[]): void =>
    setOpenSkips((prev) => {
      const next = new Set(prev);
      if (ids.some((id) => prev.has(id))) for (const id of ids) next.delete(id);
      else for (const id of ids) next.add(id);
      return next;
    });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  /** The view follows the thread's end. Only the owner scrolling up stops it (`onScroll`). */
  const atEnd = useRef(true);
  /** `scrollTop` as last seen: a scroll event that finds it no higher up was not the owner leaving the end. */
  const lastTop = useRef(0);
  const toEnd = useCallback((): void => {
    const el = scrollRef.current;
    if (el === null || !atEnd.current) return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, []);
  /** The last control focused inside the thread, and which part of it held the control. */
  const lastFocus = useRef<{ readonly el: HTMLElement; readonly zone: "approval" | "earlier" | "other" } | null>(null);
  /** The live first page as last read, to catch items that slide off it. */
  const lastLive = useRef<readonly ThreadItem[]>([]);
  /** Items that slid off the live page while a Load earlier was in flight, merged in when it answers. */
  const slid = useRef<readonly ThreadItem[]>([]);
  // `#/chat?playbook=<id>`: the card to scroll to, once per hash value (a refetch never scrolls again).
  const hash = useHash();
  const wantedCard = playbookFromHash(hash);
  /** The `#/chat?playbook=<id>` hash already scrolled to; cleared off the route and by a repeated hashchange. */
  const handledHash = useRef<string | null>(null);
  /** The `#/chat?playbook=<id>` hash whose card could not be shown, already given focus; cleared like `handledHash`. */
  const missingHash = useRef<string | null>(null);
  const missingRef = useRef<HTMLParagraphElement>(null);
  /** How many times a wanted card was scrolled to: a Load earlier's restore stands aside if one ran after it measured. */
  const cardScrolls = useRef(0);
  const [, setHashTick] = useState(0);
  // `#/chat?reply=<id>` / `?answer=<id>` (the charter card's Go to the reply and View): the row to reveal.
  const wantedMessage = messageFromHash(hash);
  /** The message route already revealed (or given up on); cleared off the route and by a repeated hashchange. */
  const handledMessage = useRef<string | null>(null);
  const [lit, setLit] = useState<{ readonly id: number; readonly part: MessagePart } | null>(null);
  /** The read a reveal waits for: the thread as it stood when the route was followed (`updatedAt`, `error`), and whether a read has been in flight since. */
  const revealRead = useRef<{ readonly hash: string; readonly at: number | null; readonly error: unknown; sawLoading: boolean } | null>(null);
  useEffect(() => {
    // The same link followed again dispatches a hashchange with no new hash (`rehashIfCurrent`): scroll again.
    // A browser never fires one with `oldURL === newURL` itself, so a navigation that did change the hash
    // (whose new value the handled-hash check already tells apart) never clears it.
    const onHashChange = (event: HashChangeEvent): void => {
      if (event.oldURL !== event.newURL) return;
      handledHash.current = null;
      missingHash.current = null;
      handledMessage.current = null;
      revealRead.current = null;
      setHashTick((n) => n + 1);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const [links, setLinks] = useState<ReadonlyMap<string, string>>(NO_LINKS);
  const isWright = agent === WRIGHT;
  const name = nameOf(roster, agent);
  usePlaceName(isWright ? undefined : `Chat with ${name}`);
  const entry = roster?.find((a) => a.id === agent);
  // A running session wins the title row; pending approvals ride along as the meta (`titleChipFor`).
  // A browser task counts as working at once: no roster event comes with its start.
  const browsing = useResource("browserTasks", api)?.data?.tasks.some((task) => task.agent === agent && task.status === "running") === true;
  const chip = titleChipFor(entry === undefined || !browsing ? entry : { ...entry, sessions_running: Math.max(1, entry.sessions_running) }, approvals);
  // Two agents of the same name: the header shows which one this thread is with.
  const idShown = sharedNames(roster ?? []).has(agent);
  const data: ThreadResponse | undefined = thread?.data;
  const items = useMemo(() => mergeItems(older?.items ?? [], data?.items ?? []).filter((item) => !isTakenBack(item)), [older, data]);
  // Only a reply with an address in it needs to know which are the owner's.
  const addressed = useMemo(() => items.some((item) => item.type === "message" && item.reply_text?.includes("@") === true), [items]);
  const cursor = older === null ? (data?.next_before ?? null) : older.next;
  const pending = (data?.pending_approvals ?? []).filter((a) => a.requesting_agent === agent);
  const continuity = useThreadContinuity({ api, agent, nameOf: (id) => nameOf(roster, id), data, items, focusComposer: () => inputRef.current?.focus(), readOnly: archived });
  const { threadIdOf } = continuity;
  // With threads on, each thread's messages sit together on one rail (a reply joins the thread it continues).
  const rows = useMemo(() => joinThreads(groupThreadRows(items.filter((item) => !isSentBack(item, agent))), (row) => (row.type === "skips" ? undefined : threadIdOf(row))), [items, agent, threadIdOf]);
  // The first row of each thread: its header goes there; every later row of it is joined to the rail above.
  const firstRows = useMemo(() => {
    const seen = new Set<number>();
    const firsts = new Set<number>();
    for (const row of rows) {
      const thread = row.type === "message" ? threadIdOf(row) : undefined;
      if (row.type !== "message" || thread === undefined || seen.has(thread)) continue;
      seen.add(thread);
      firsts.add(row.id);
    }
    return firsts;
  }, [rows, threadIdOf]);
  const draftIds = useMemo(() => {
    const ids: number[] = [];
    for (const item of items) {
      const id = item.type === "event" && item.kind === "draft_output_recorded" ? refId(item.ref, "draft_output_id") : undefined;
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }, [items]);
  const drafts = useDraftList(api, agent, draftIds);

  const focusComposer = useCallback(() => inputRef.current?.focus(), []);
  useEffect(() => onComposerFocusRequest(agent, focusComposer), [agent, focusComposer]);
  // A line another screen handed off for this agent (Playbooks' Edit in English) fills the composer once, on
  // mount, and takes focus. Sends nothing. An effect, not a state initializer: StrictMode runs initializers twice,
  // and the second would find the line already taken; the state it sets survives StrictMode's effect re-run.
  useLayoutEffect(() => {
    const handedOff = takeComposerHandoff(agent);
    if (handedOff === undefined) return;
    setText(handedOff);
    focusComposer();
  }, [agent, focusComposer, setText]);

  // The live store refetches only the newest page. Once older pages are loaded, an item that slides
  // off that page (a newer one pushed it out) would be in neither list: keep it with the older ones.
  // Before then the cursor still reaches it, unless a Load earlier is in flight: its page ends at the
  // cursor sent, before the item, and may be the last. So while one is in flight, hold dropped items
  // until it answers.
  useLayoutEffect(() => {
    const previous = lastLive.current;
    const live = data?.items ?? [];
    lastLive.current = live;
    const still = new Set(live.map(itemKey));
    const dropped = previous.filter((item) => !still.has(itemKey(item)));
    if (dropped.length === 0) return;
    if (pagingNow.current) slid.current = mergeItems(slid.current, dropped);
    setOlder((prev) => (prev === null ? prev : { items: mergeItems(prev.items, dropped), next: prev.next }));
  }, [data]);

  // A focused control that unmounted (a decided approval's card, the last Load earlier) leaves focus
  // on <body>: move it to the next thing the owner would act on. Runs after every render of the thread.
  useLayoutEffect(() => {
    const last = lastFocus.current;
    if (last === null || last.el.isConnected || !focusLost()) return;
    lastFocus.current = null;
    if (last.zone === "approval") {
      const next = scrollRef.current?.querySelector<HTMLElement>('[data-testid="chat-pending-approval"] button');
      if (next) {
        next.focus();
        return;
      }
    } else if (last.zone === "earlier" && listRef.current !== null) {
      listRef.current.focus({ preventScroll: true });
      return;
    }
    focusComposer();
  });

  // The thread is open: its newest message is seen, and so is every answer in it. An answer to a message too old for
  // this page is one of them (it would mark the thread for good), so they are read off the messages, once the thread is up.
  const sent = useResource("messages", api)?.data?.messages;
  const up = data !== undefined;
  useEffect(() => {
    let newest = 0;
    for (const item of items) if (item.type === "message" && item.id > newest) newest = item.id;
    if (newest > 0) writeSeen(agent, newest);
    if (up) writeAnswerSeen(agent, newestAnswer(sent, agent));
  }, [agent, items, sent, up]);

  // Keep the end in view when new items land or a row changes (a queued row turning into a taller
  // reply bubble keeps the count), only if the owner was already there.
  const shape = items.map((item) => (item.type === "message" ? `${item.id}:${item.status}` : `e${item.id}`)).join(",");
  const pendingShape = pending.map((a) => a.id).join(",");
  useLayoutEffect(toEnd, [shape, pendingShape, toEnd]);

  // The composer below grows when its workspace answer lands (a "serves" line, a hint), which makes this box shorter
  // and would hide the thread's last lines: keep the end in view then too.
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toEnd);
    observer.observe(el);
    return () => observer.disconnect();
  }, [toEnd]);

  // Scroll to the wanted playbook's card once it is rendered: after the keep-the-end-in-view effect, which
  // then stands aside (`atEnd` false) until the owner scrolls back to the end. Runs after every render.
  useLayoutEffect(() => {
    if (wantedCard === undefined) {
      // Off the route: coming back to the same `#/chat?playbook=<id>` scrolls again.
      handledHash.current = null;
      missingHash.current = null;
      return;
    }
    if (handledHash.current === hash) return;
    const card = listRef.current?.querySelector<HTMLElement>(`[data-playbook="${wantedCard}"]`);
    if (card === null || card === undefined) return;
    handledHash.current = hash;
    atEnd.current = false;
    card.scrollIntoView({ block: "center" });
    cardScrolls.current += 1;
    // Start the keyboard in the card, so a Tab reaches Run now, when a link led here: one that unmounted with its
    // screen (focus fell to <body>), or the thread's own inline link, still focused, whose href is this hash. Focus
    // anywhere else is there on purpose and stays, so a refetch that renders the card later never takes it.
    const active = document.activeElement;
    const followed = active instanceof HTMLAnchorElement && active.getAttribute("href") === hash && listRef.current?.contains(active) === true;
    if (focusLost() || followed) card.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  });

  const loadEarlier = async (): Promise<void> => {
    if (cursor === null || pagingNow.current) return;
    pagingNow.current = true;
    slid.current = [];
    setPaging(true);
    const el = scrollRef.current;
    const fromBottom = el === null ? 0 : el.scrollHeight - el.scrollTop;
    // A scroll to the wanted card after this measure (the page brought it, or a refetch did) is the newer intent.
    const scrollsAtMeasure = cardScrolls.current;
    let result;
    try {
      result = await api.request<ThreadResponse>({ method: "GET", path: "/threads/:agent", params: { agent }, query: { before: cursor } });
    } catch {
      result = undefined;
    } finally {
      pagingNow.current = false;
    }
    // Read and cleared in the same tick the guard drops: no refetch's effect runs in between.
    const held = slid.current;
    slid.current = [];
    setPaging(false);
    if (result?.ok !== true) {
      // Nothing was added: the cursor shown is still the live page's, which reaches the held items.
      setPageError(unreadOf(result));
      return;
    }
    const page = result.body;
    setPageError(undefined);
    atEnd.current = false;
    // Held items are newer than every older page (they left the live page's oldest end).
    setOlder((prev) => ({ items: mergeItems(mergeItems(page.items, prev?.items ?? []), held), next: page.next_before }));
    // Keep what the owner was reading where it was, unless the view has since moved to the wanted card.
    requestAnimationFrame(() => {
      if (el !== null && cardScrolls.current === scrollsAtMeasure) el.scrollTop = el.scrollHeight - fromBottom;
    });
  };

  // Reveal the wanted message row once per hash value: Load earlier page by page until it is rendered (the single-flight
  // guard holds one page at a time; a refused page stops the walk and shows its refusal), then scroll to it as the
  // playbook card's effect does (`atEnd` false, and a page's position restore stands aside) and light it briefly.
  // A row the thread cannot show (the kernel says the thread is gone, or the cursor ran out) is marked unfound: the
  // link becomes words. Before paging or marking, the loaded thread must postdate the send: a message newer than the
  // wanted one is loaded (message ids only grow), or a read asked for when the route was followed has settled (a
  // Reply just sent may not be in the live page yet). Asked once per hash, so it never loops.
  useLayoutEffect(() => {
    if (wantedMessage === undefined) {
      handledMessage.current = null;
      revealRead.current = null;
      return;
    }
    if (handledMessage.current === hash) return;
    if (data === undefined) {
      if (thread?.error?.kind !== "refused" || thread.error.status !== 404) return;
      handledMessage.current = hash;
      markMessageUnfound(api, wantedMessage.id);
      // The link's screen unmounted and there is no row to land on: start the keyboard in the composer.
      if (focusLost()) focusComposer();
      return;
    }
    const row = listRef.current?.querySelector<HTMLElement>(`[data-message="${wantedMessage.id}"]`);
    if (row === null || row === undefined) {
      if (!items.some((item) => item.type === "message" && item.id > wantedMessage.id)) {
        const asked = revealRead.current;
        if (asked === null || asked.hash !== hash) {
          revealRead.current = { hash, at: thread?.updatedAt ?? null, error: thread?.error, sawLoading: thread?.loading === true };
          liveStoreFor(api).refetch(threadResource(agent));
          return;
        }
        if (thread?.loading === true) {
          asked.sawLoading = true;
          return;
        }
        if (!asked.sawLoading && thread?.updatedAt === asked.at && thread?.error === asked.error) return;
      }
      if (cursor === null) {
        handledMessage.current = hash;
        markMessageUnfound(api, wantedMessage.id);
        if (focusLost()) focusComposer();
      } else if (pageError === undefined) void loadEarlier();
      return;
    }
    handledMessage.current = hash;
    atEnd.current = false;
    const target = revealTarget(row, wantedMessage.part);
    target.scrollIntoView({ block: "center" });
    cardScrolls.current += 1;
    setLit({ id: wantedMessage.id, part: wantedMessage.part });
    // A link that unmounted with its screen (Approvals' Go to the reply, View) left focus on <body>: start the keyboard
    // at the revealed bubble. Focus anywhere else is there on purpose and stays.
    if (focusLost()) {
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    if (lit === null) return;
    const timer = window.setTimeout(() => setLit(null), REVEAL_LIT_MS);
    return () => window.clearTimeout(timer);
  }, [lit]);

  // Cards: each playbook once, after its newest created/updated event; each trigger once, after its newest registered or fired event.
  const playbookList = playbooks?.data?.playbooks;
  const playbooksAnswered = playbookList !== undefined || playbooks?.error !== undefined;
  const triggerList = triggers?.data?.triggers;
  const playbookAt = new Map<number, number>();
  const triggerAt = new Map<number, number>();
  items.forEach((item, index) => {
    if (item.type !== "event") return;
    if (item.kind === "playbook_created" || item.kind === "playbook_updated") {
      const id = refId(item.ref, "playbook_id");
      if (id !== undefined) playbookAt.set(id, index);
    } else if (item.kind === "trigger_fired" || item.kind === "trigger_registered") {
      const id = refId(item.ref, "trigger_id");
      if (id !== undefined) triggerAt.set(id, index);
    }
  });
  // The wanted card is not rendered: its event is older than the loaded pages, or the playbook is not this thread's.
  const wantedListed = wantedCard === undefined ? undefined : playbookList?.find((p) => p.id === wantedCard);
  const cardMissing = wantedCard !== undefined && data !== undefined && playbooksAnswered && !(playbookAt.has(wantedCard) && wantedListed !== undefined);
  const wantedName = wantedListed === undefined ? `#${wantedCard ?? ""}` : printable(wantedListed.slug);
  let missingText: string;
  if (playbookList === undefined) missingText = `Playbook ${wantedName}'s card can't be shown: the kernel's playbook list didn't load.`;
  else if (wantedListed === undefined) missingText = `Playbook ${wantedName} isn't in the kernel's playbook list.`;
  else if (cursor === null) missingText = `Playbook ${wantedName}'s card isn't in this thread.`;
  else missingText = `Playbook ${wantedName}'s card isn't in the part of this thread that's loaded. Load earlier to find it.`;
  const loadEarlierNext = playbookList !== undefined && wantedListed !== undefined && cursor !== null;
  const threadFailed = data === undefined && thread?.error !== undefined;
  // No card takes focus (`chat-card-missing` is shown, or the thread did not load): when focus fell to <body> with
  // the link's screen, start the keyboard on the next thing to do (the composer when the thread did not load, Load
  // earlier when the line points at it, else the line itself), once per hash, so a refetch or a Load earlier never takes it.
  useLayoutEffect(() => {
    if (wantedCard === undefined || !(cardMissing || threadFailed) || missingHash.current === hash) return;
    missingHash.current = hash;
    if (!focusLost()) return;
    if (threadFailed) focusComposer();
    else if (loadEarlierNext) scrollRef.current?.querySelector<HTMLElement>(".chat-earlier button")?.focus();
    else missingRef.current?.focus();
  });
  const shownInPlaybook = new Set<number>();
  for (const id of playbookAt.keys()) {
    const tid = playbookList?.find((p) => p.id === id)?.trigger_id;
    if (tid !== null && tid !== undefined) shownInPlaybook.add(tid);
  }
  // Each card is keyed by what it shows (one playbook, one trigger: both maps hold an id once), never
  // by its position: Load earlier prepends items, and a positional key would remount every card,
  // dropping its refusal, a row's open editor, an open confirm and the in-flight guard of a pending write.
  const cardsAfter = (index: number): { readonly key: string; readonly node: ReactNode }[] => {
    const out: { readonly key: string; readonly node: ReactNode }[] = [];
    for (const [id, at] of playbookAt) {
      if (at !== index) continue;
      const playbook = playbookList?.find((p) => p.id === id);
      const trigger = playbook?.trigger_id === null || playbook === undefined ? undefined : triggerList?.find((t) => t.id === playbook.trigger_id);
      out.push({ key: `card:pb:${id}`, node: <PlaybookCard api={api} playbookId={id} playbook={playbook} trigger={trigger} agent={agent} ownerName={playbook === undefined ? undefined : nameOf(roster, playbook.owning_agent)} /> });
    }
    for (const [id, at] of triggerAt) {
      if (at !== index || shownInPlaybook.has(id)) continue;
      const trigger = triggerList?.find((t) => t.id === id);
      if (trigger !== undefined) out.push({ key: `card:tr:${id}`, node: <TriggerCard api={api} trigger={trigger} agent={agent} /> });
    }
    return out;
  };

  const rowView = (row: ThreadRow): ReactNode => {
    if (row.type === "skips") {
      const ids = row.items.map((i) => i.id);
      return (
        <SkipGroupCard
          api={api}
          items={row.items}
          playbook={row.playbookId === undefined ? undefined : playbookList?.find((p) => p.id === row.playbookId)}
          open={ids.some((id) => openSkips.has(id))}
          onToggle={() => toggleSkips(ids)}
        />
      );
    }
    if (row.type === "message") {
      return (
        <>
          {continuity.header(row, firstRows.has(row.id))}
          <MessageView
            api={api}
            onGrow={toEnd}
            item={row}
            agent={agent}
            roster={roster}
            replyLabel={continuity.replyLabel(row)}
            note={continuity.note(row)}
            actions={continuity.actions(row)}
            own={
              archived ? null : (
                <OwnMessage
                  api={api}
                  item={row}
                  sentAgain={items.some((later) => later.type === "message" && later.source === "ask" && later.continues === row.id && later.text === row.text)}
                  onTakenBack={(back) => {
                    // In front of what was typed since: nothing of the owner's is lost.
                    setText((typed) => (typed.trim() === "" ? back.text : `${back.text}\n\n${typed}`));
                    continuity.takenBack(back);
                    focusComposer();
                  }}
                />
              )
            }
            lit={lit?.id === row.id ? lit.part : undefined}
            links={links}
          />
        </>
      );
    }
    if (row.kind === "agent_chain_stopped") return <ChainStopped summary={row.summary} at={row.at} agent={agent} name={name} />;
    return <IntegrationEvent api={api} item={row} drafts={drafts} />;
  };

  // J and K move focus between the cards and event lines in display order. The thread list owns the keys, so the
  // composer (outside it) is never taken; arrows keep their native scroll; a key typed in a field, or one a nested
  // handler already took (an approval's A/D, an editor's Escape), is left alone.
  const onListKeyDown = (event: KeyboardEvent<HTMLOListElement>): void => {
    if (event.defaultPrevented) return;
    if (isEditableTarget(event.target)) return;
    const letter = event.key.toLowerCase();
    if (letter !== "j" && letter !== "k") return;
    // The field check is made above, on the real target; `listMove` here reads the key and modifiers only.
    const step = listMove({
      key: event.key,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      isComposing: event.nativeEvent.isComposing,
      keyCode: event.keyCode,
      target: event.currentTarget,
    });
    if (step === 0 || !(event.target instanceof Node)) return;
    const from = event.target;
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(CARD_STOPS)];
    const next =
      step === 1
        ? stops.find((el) => (from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0)
        : stops.findLast((el) => (from.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) !== 0 && !el.contains(from));
    if (next === undefined) return;
    event.preventDefault();
    next.focus();
  };

  let body: ReactNode;
  if (data === undefined && thread?.error !== undefined) {
    body = <ThreadUnavailable error={thread.error} step={READ_THREAD} of={agent} />;
  } else if (data === undefined) {
    body = <Skeleton />;
  } else if (items.length === 0 && pending.length === 0) {
    body = (
      <div className="chat-empty" data-testid="chat-empty">
        <p className="chat-empty-title">{isWright ? WRIGHT_EMPTY : `Nothing yet with ${name}.`}</p>
        {isWright ? null : <p className="chat-empty-note">Message {name} directly to steer one task. Wright delegates to it for you.</p>}
      </div>
    );
  } else {
    body = (
      <ol className="chat-items" aria-label={`Thread with ${name}`} ref={listRef} tabIndex={-1} onKeyDown={onListKeyDown}>
        {/* One flat keyed list (no Fragment per item), so a card whose newest event moves keeps its state. */}
        {rows.flatMap((row) => {
          const last: ThreadItem = row.type === "skips" ? (row.items[row.items.length - 1] as ThreadItem) : row;
          // A skip group is keyed by its first skip's item key, which Load earlier can change (an older page of the same
          // run). Its open state lives in `openSkips` (any member id), so it survives that remount, not the key.
          const key = itemKey(row.type === "skips" ? (row.items[0] as ThreadItem) : row);
          return [
            <li key={key} className={row.type === "message" && continuity.on ? `chat-item chat-thread-item${continuity.joined(row, firstRows.has(row.id)) ? " chat-thread-joined" : ""}` : "chat-item"} data-item={key}>
              {rowView(row)}
            </li>,
            ...cardsAfter(items.indexOf(last)).map((card) => (
              <li key={card.key} className="chat-item chat-item-card">
                {card.node}
              </li>
            )),
          ];
        })}
        {pending.map((approval) => (
          <li key={`approval:${approval.id}`} className="chat-item chat-item-approval" data-testid="chat-pending-approval">
            {isCharterApproval(approval) ? (
              // The charter card's Ask or change box posts into the thread it was drafted in, read from every loaded page.
              <CharterCard api={api} approval={approval} agent={agent} items={items} threads={data?.threads} />
            ) : (
              <ApprovalCard api={api} approval={approval} agent={agent} playbooks={playbookList} />
            )}
          </li>
        ))}
      </ol>
    );
  }

  return (
    <div
      className="chat"
      data-testid="screen-chat"
      data-agent={agent}
      onFocus={(event) => {
        const el = event.target;
        const zone = el.closest('[data-testid="chat-pending-approval"]') !== null ? "approval" : el.closest(".chat-earlier") !== null ? "earlier" : "other";
        lastFocus.current = { el, zone };
      }}
      onBlur={(event) => {
        // Focus left for somewhere else on purpose: nothing to restore.
        const to = event.relatedTarget;
        if (to instanceof Node && !event.currentTarget.contains(to)) lastFocus.current = null;
      }}
      onKeyDown={continuity.onKeyDown}
    >
      {addressed ? <AccountLinks api={api} onLinks={setLinks} /> : null}
      <div className="chat-titlerow">
        <span className="chat-with" title={agent}>
          with {name}
        </span>
        {idShown ? <span className="chat-with-id" data-testid="thread-id">{agent}</span> : null}
        <StatusDot state={chip.dot} label={chip.word} {...(chip.meta === undefined ? {} : { meta: chip.meta })} />
        <span className="chat-spacer" />
        {isWright ? null : (
          <Button variant="ghost" size="row" onClick={() => navigate("#/team")}>
            Open in Team
          </Button>
        )}
      </div>
      {/* Outside the scroll: the thread opens at its end, and this line must be seen wherever the view is. */}
      {cardMissing ? (
        <p className="chat-card-missing" role="status" data-testid="chat-card-missing" ref={missingRef} tabIndex={-1}>
          {missingText}
        </p>
      ) : null}
      <div
        className="chat-scroll"
        data-follows-end
        ref={scrollRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          // The event of `toEnd`'s own scroll fires a frame later. If the composer grew in between, the end is already
          // some way below, though the owner never scrolled: only a move up leaves the end.
          const movedUp = el.scrollTop < lastTop.current;
          lastTop.current = el.scrollTop;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8 || (atEnd.current && !movedUp);
        }}
      >
        {cursor !== null && data !== undefined ? (
          <div className="chat-earlier">
            <Button variant="ghost" size="row" onClick={() => void loadEarlier()} loading={paging}>
              Load earlier
            </Button>
          </div>
        ) : null}
        {pageError === undefined ? null : (
          <ReadSentence latest={pageError} step={READ_THREAD} of={agent} down="The kernel is not reachable.">
            {(why) => (
              <p className="chat-card-refusal" role="alert">
                {`The earlier messages couldn't be read. ${why}`}
              </p>
            )}
          </ReadSentence>
        )}
        {body}
      </div>
      {continuity.overlay}
      {archived ? (
        <p className="chat-archived" data-testid="chat-archived">
          {name} is archived, so this chat is only to read. To bring {name} back, tick Show archived in Team, pick {name} and press Restore.
        </p>
      ) : (
        <ChatComposer api={api} agent={agent} agentName={name} text={text} onTextChange={setText} inputRef={inputRef} answering={answeringSession(items)} cardWaits={pending.length > 0} {...continuity.composer} />
      )}
    </div>
  );
}

/** The Chat screen: resolves the thread's agent from the hash and the roster. */
export function ChatScreen({ api: apiProp }: ChatScreenProps) {
  const api = useMemo(() => resolveBridge(apiProp), [apiProp]);
  const agents = useResource("agents", api);
  const approvals = useResource("approvals", api);
  const hash = useHash();
  const roster = agents?.data?.agents;
  const wanted = hashAgent(hash);
  // The roster leaves archived members out: one it doesn't know is looked for among them before it is anything else (D312).
  const missing = roster !== undefined && wanted !== undefined && wanted !== WRIGHT && !roster.some((a) => a.id === wanted);
  const everyone = useResource(missing ? "archivedAgents" : "agents", api);
  if (missing) {
    const past = everyone?.data?.agents.find((a) => a.id === wanted && typeof a.archived_at === "string");
    if (past !== undefined) return <AgentThread key={past.id} api={api} agent={past.id} roster={[...roster, past]} approvals={approvals?.data?.approvals} archived />;
    if (everyone?.data === undefined) {
      return (
        <div className="chat" data-testid="screen-chat">
          <div className="chat-scroll">{everyone?.error === undefined ? <Skeleton /> : <ThreadUnavailable error={everyone.error} step={READ_ARCHIVED} />}</div>
        </div>
      );
    }
  }
  // Only a roster id opens a specialist's thread; anything else is Wright's.
  const agent = wanted !== undefined && wanted !== WRIGHT && (roster ?? []).some((a) => a.id === wanted) ? wanted : WRIGHT;
  return <AgentThread key={agent} api={api} agent={agent} roster={roster} approvals={approvals?.data?.approvals} />;
}

