// The Tasks screen's views (phase 7 item 03): the frame every state is drawn in,
// the loading, error, empty and no-bridge states, and the board with its
// cards. Pure drawing: the data, the keys and the palette commands are
// `TasksScreen.tsx`'s, and so is the count line, which the shell's title bar draws
// (`./subtitle.ts`). Every string a card carries (a title, an agent, a state
// word) is untrusted and passes through `./model.ts`'s escaping.
import { ReadFailure, type Unread, isDown } from "../../components/Failure/ReadFailure";
import { type ReadStep, asSentence } from "../../components/Failure/failure-model";
import { memo, useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref, RefObject } from "react";
import type { ApiResult, Approval, PausedRunRetireResponse, PausedRunView, RosterEntry, TaskBoardItem, UnclosedRunView } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarAgent, AvatarState } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import type { IconName } from "../../components/icons";
import { printable } from "../approvals/printable";
import { KIND_LABEL, NO_AGENT, cardAgent, cardLabel, cardTitle, metaText, reasonText, stateText, toneOf } from "./model";
import type { BoardCard, ColumnId, SessionTitles } from "./model";
import type { DiscardCalls } from "./DiscardAttempt";
import { ColumnName, HeadCount, PressSign } from "./ColumnHeads";
import { emptyWords, shareOf } from "./columns";
import type { ColumnView } from "./columns";
import { RunsUnknown, readingRuns } from "./RunsNote";
import type { RunsReader } from "./runs-read";
import { ParkedRunCard, UnclosedRunCard, parkedRunKey } from "./ParkedRunCard";
import { TicketPrCard, ticketAvatarState, waitingApprovalOf } from "./TicketPrCard";
import { DismissSession } from "./DismissSession";
import "./tasks.css";
import { Loading, MOVING_BARS } from "../../components/Loader/Loader";
import { SkeletonRows } from "../../components/Skeleton";

export const EMPTY_TITLE = "No tasks yet.";
export const EMPTY_NOTE =
  "A task appears here when Wright or a crew member takes on work with more than one step. Sessions and playbook runs show up beside them. Ask Wright for something and the first card lands in Working.";

/** Why the last read of the board failed: the kernel did not answer, or it refused. */
// ---- small helpers ------------------------------------------------------------------------------

/** The avatar's agent: the roster's shape and hue when the agent is on it; a neutral one otherwise. */
export function avatarAgent(agent: string | null, roster: readonly RosterEntry[] | undefined): AvatarAgent {
  if (agent === null) return { id: "unknown-agent", name: NO_AGENT };
  const entry = roster?.find((a) => a.id === agent);
  const name = entry === undefined ? printable(agent) : printable(entry.display_name);
  return entry === undefined ? { id: agent, name } : { id: agent, name, shape: entry.avatar.shape, hue: entry.avatar.hue };
}

/** The icon each kind's card starts with (the mockup's `KIND_ICON2`: list, book, terminal). */
const KIND_ICON: Readonly<Record<TaskBoardItem["kind"], IconName>> = { task: "task", playbook_run: "run", session: "session" };

const COLUMN_AVATAR: Readonly<Record<ColumnId, AvatarState>> = { wait: "waiting", work: "working", park: "parked", done: "idle", other: "idle" };

export function avatarState(item: TaskBoardItem, column: ColumnId): AvatarState {
  // A ticket's PR is done only when the kernel recorded it merged; its task's own state word says nothing more.
  if (item.ticket_pr !== null) return ticketAvatarState(item.ticket_pr, COLUMN_AVATAR[column]);
  const tone = toneOf(item.kind, item.state);
  if (tone === "danger") return "danger";
  if (tone === "ok") return "done";
  return COLUMN_AVATAR[column];
}


// ---- the frame and the states ---------------------------------------------------------------------

interface FrameProps {
  readonly state: "loading" | "error" | "empty" | "populated" | "detail";
  readonly rootRef?: Ref<HTMLDivElement>;
  readonly children: ReactNode;
}

/** The screen's root (`screen-tasks`): every state is drawn inside it. The count line is the title bar's, not the screen's. */
export function TasksFrame({ state, rootRef, children }: FrameProps) {
  return (
    <div className="tasks" data-testid="screen-tasks" data-state={state} ref={rootRef}>
      {children}
    </div>
  );
}

export function TasksEmpty() {
  return (
    <TasksFrame state="empty">
      <div className="tasks-empty" data-testid="tasks-empty">
        <h2 className="tasks-empty-title">{EMPTY_TITLE}</h2>
        <p className="tasks-empty-note">{EMPTY_NOTE}</p>
        <Button
          variant="primary"
          onClick={() => {
            window.location.hash = "#/chat";
          }}
        >
          Ask Wright
        </Button>
      </div>
    </TasksFrame>
  );
}

export function TasksLoading() {
  return (
    <TasksFrame state="loading">
      <Loading text="Loading tasks" className="tasks-scroll">
        <div className="tasks-board">
          {["Waiting on you", "Working", "Parked", "Done today"].map((label, column) => (
            <div key={label} className="tasks-col">
              <div className="tasks-col-head">
                <span className="tasks-col-label">{label}</span>
              </div>
              {/* The first card of each column moves: four in all. */}
              <SkeletonRows prefix="tasks" rows={1} from={column} />
              <SkeletonRows prefix="tasks" rows={1} from={MOVING_BARS} />
            </div>
          ))}
        </div>
      </Loading>
    </TasksFrame>
  );
}

export const READ_TASKS: ReadStep = { action: "Read the tasks", request: "GET /tasks" };

export function TasksFailure({ error, onRetry }: { readonly error: Unread; readonly onRetry: () => void }) {
  return (
    <TasksFrame state="error">
      <div className="tasks-fail" role="alert" data-testid="tasks-error">
        <h2 className="tasks-fail-title">Couldn't load tasks</h2>
        {isDown(error) ? (
          <p className="tasks-fail-note">The kernel isn't answering, so tasks can't be read until it is back. This screen reads again on its own.</p>
        ) : (
          <ReadFailure latest={error} step={READ_TASKS}>
            {(why) => <p className="tasks-fail-note" data-testid="tasks-error-detail">{`${asSentence(why)} Nothing on this screen was changed.`}</p>}
          </ReadFailure>
        )}
        <div>
          <Button size="row" onClick={onRetry}>
            Try again
          </Button>
        </div>
      </div>
    </TasksFrame>
  );
}

/** The screen the shell mounts when there is no bridge (a window without a preload). */
export function TasksNoKernel() {
  return (
    <div className="tasks tasks-single" data-testid="screen-tasks" data-state="no-bridge">
      <div className="tasks-empty">
        <h2 className="tasks-empty-title">Tasks</h2>
        <p className="tasks-empty-note">This window has no connection to the kernel, so there is nothing to show.</p>
      </div>
    </div>
  );
}

// ---- the board ---------------------------------------------------------------------------------

interface CardViewProps {
  readonly card: BoardCard;
  /** Local midnight today (`startOfDay`): dates a card time from an earlier day. Changes once a day, so cards redraw once a day. */
  readonly day: number;
  readonly agent: AvatarAgent;
  /** The store's pending approvals: a ticket card waits on one that names its PR. */
  readonly approvals: readonly Approval[] | undefined;
  /** The kernel's session titles by id (`GET /sessions`): a session card's title. */
  readonly titles: SessionTitles;
  readonly offline: boolean;
  readonly tabbable: boolean;
  readonly onOpen: (card: BoardCard) => void;
  readonly onFocused: (key: string) => void;
  readonly onFocusLost: (key: string) => void;
  /** D128: an interrupted session card's Dismiss (`./DismissSession.tsx`). Absent: no Dismiss is drawn. */
  readonly onDismissSession?: ((id: number) => Promise<ApiResult<unknown>>) | undefined;
}

/**
 * A card redraws only when what it shows changed (2026-11-17, measured): the board reads `GET /tasks` again on every
 * kernel event and rebuilds every card object, so without this a busy run session (a tool decision every few
 * seconds) redrew all of a 200-card board each time and held the renderer at 100%. Compared by value: the item, its
 * column and key, the avatar's identity, the focus and offline flags; by reference: the approvals, the titles and the
 * handlers, which the screen keeps stable between reads.
 */
function sameCard(a: CardViewProps, b: CardViewProps): boolean {
  return (
    a.card.key === b.card.key &&
    a.card.column === b.card.column &&
    a.day === b.day &&
    (a.card.item === b.card.item || JSON.stringify(a.card.item) === JSON.stringify(b.card.item)) &&
    a.agent.id === b.agent.id &&
    a.agent.name === b.agent.name &&
    a.agent.shape === b.agent.shape &&
    a.agent.hue === b.agent.hue &&
    a.approvals === b.approvals &&
    a.titles === b.titles &&
    a.offline === b.offline &&
    a.tabbable === b.tabbable &&
    a.onOpen === b.onOpen &&
    a.onFocused === b.onFocused &&
    a.onFocusLost === b.onFocusLost &&
    a.onDismissSession === b.onDismissSession
  );
}

const CardView = memo(CardViewInner, sameCard);

function CardViewInner({ card, day, agent, approvals, titles, offline, tabbable, onOpen, onFocused, onFocusLost, onDismissSession }: CardViewProps) {
  const { item, key, column } = card;
  const why = reasonText(item);
  // Reports the card leaving the DOM while it holds focus (a card that moves column is a new element), so the screen hands focus to its new one.
  const watch = useCallback(
    (node: HTMLButtonElement | null) => {
      if (node === null) return undefined;
      return () => {
        if (node.contains(document.activeElement)) onFocusLost(key);
      };
    },
    [key, onFocusLost],
  );
  // A ticket's PR is drawn by `./TicketPrCard.tsx`; a plain card is exactly the one below.
  if (item.ticket_pr !== null) {
    return (
      <TicketPrCard
        card={card}
        day={day}
        ticket={item.ticket_pr}
        agent={agent}
        avatarState={avatarState(item, column)}
        approvalId={waitingApprovalOf(item.ticket_pr, approvals)}
        offline={offline}
        tabbable={tabbable}
        buttonRef={watch}
        onOpen={onOpen}
        onFocused={onFocused}
      />
    );
  }
  return (
    <li>
      <button
        type="button"
        ref={watch}
        className={column === "wait" ? "tasks-card tasks-card-wait" : "tasks-card"}
        data-card-key={key}
        data-column={column}
        data-testid={`task-card-${key}`}
        aria-label={cardLabel(item, titles)}
        aria-disabled={offline ? true : undefined}
        tabIndex={tabbable ? 0 : -1}
        onFocus={() => onFocused(key)}
        onClick={() => {
          if (!offline) onOpen(card);
        }}
      >
        <span className="tasks-card-kind">
          <span className="tasks-card-label">
            <Icon name={KIND_ICON[item.kind]} className="tasks-glyph" />
            {`${KIND_LABEL[item.kind]} #${item.id}`}
          </span>
          <span className="tasks-card-state" data-testid="task-card-state">
            <Badge tone={toneOf(item.kind, item.state)}>{stateText(item)}</Badge>
          </span>
        </span>
        <span className="tasks-card-title">{cardTitle(item, titles)}</span>
        {why === null ? null : <span className="tasks-card-why">{why}</span>}
        <span className="tasks-card-meta">
          <Avatar agent={agent} state={avatarState(item, column)} size={20} />
          <span>
            {agent.name} · {metaText(card, day)}
          </span>
        </span>
      </button>
      {onDismissSession !== undefined && item.kind === "session" && item.state === "interrupted" ? <DismissSession id={item.id} offline={offline} onDismiss={onDismissSession} /> : null}
    </li>
  );
}

/** The board's inner width, before the first paint and on every change of it. */
function useRoom(ref: RefObject<HTMLDivElement | null>): number | undefined {
  const [room, setRoom] = useState<number | undefined>();
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || typeof ResizeObserver === "undefined") return undefined;
    const measure = (): void => {
      const style = getComputedStyle(el);
      setRoom(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return room;
}

interface BoardViewProps {
  /** Every column with what it shows (`columnsOf`); the closed ones are headings beside the field, not drawn here. */
  readonly columns: readonly ColumnView[];
  /** A press on a column's heading. */
  readonly onPress: (id: ColumnId) => void;
  /** Local midnight today (`startOfDay`), for the cards' times. */
  readonly day: number;
  readonly roster: readonly RosterEntry[] | undefined;
  /** The store's pending approvals, for the ticket cards that wait on one. */
  readonly approvals: readonly Approval[] | undefined;
  /** The kernel's session titles by id (`GET /sessions`, `sessionTitles`): a session card's title, else `Session #<id>`. */
  readonly titles: SessionTitles;
  /** How the reading of the Loomwright runs stands (D196). */
  readonly runsRead: RunsReader;
  /** A Retired run card's "Try closing again" (`TasksScreen.tsx` sends it and reads the board again). Absent: no such card. */
  readonly onCloseAgain?: (run: UnclosedRunView) => Promise<ApiResult<PausedRunRetireResponse>>;
  /** D128: an interrupted session card's Dismiss (`TasksScreen.tsx` sends it and reads the board again). Absent: none drawn. */
  readonly onDismissSession?: (id: number) => Promise<ApiResult<unknown>>;
  /** A Parked run card's Resume (`TasksScreen.tsx` sends it and reads the board again). */
  readonly onResume?: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  /** A Parked run card's reply to the run's last message (`TasksScreen.tsx` sends it and reads the board again). */
  readonly onReply?: (run: PausedRunView, text: string) => Promise<ApiResult<unknown>>;
  /** A Parked run card's Retire (27b; `TasksScreen.tsx` sends it and reads the board again). Absent: no Retire. */
  readonly onRetire?: (run: PausedRunView) => Promise<ApiResult<unknown>>;
  /** A Parked run card's Discard attempt (23s; `TasksScreen.tsx` wires the plan read and the Discard). Absent: no Discard. */
  readonly onDiscard?: DiscardCalls;
  /** 28c: the kernel's words after a Retire Loomwright did not close (already `printable`), shown atop the Parked column. */
  readonly parkNote?: string;
  /** Dismisses `parkNote`. */
  readonly onDismissParkNote?: () => void;
  readonly offline: boolean;
  readonly activeKey: string | null;
  readonly onOpen: (card: BoardCard) => void;
  readonly onFocused: (key: string) => void;
  readonly onFocusLost: (key: string) => void;
}

const NO_RESUME = async (): Promise<ApiResult<unknown>> => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } });

export function BoardView({ columns, onPress, day, roster, approvals, titles, runsRead, onCloseAgain, onDismissSession, onResume = NO_RESUME, onReply, onRetire, onDiscard, parkNote, onDismissParkNote, offline, activeKey, onOpen, onFocused, onFocusLost }: BoardViewProps) {
  const idBase = useId();
  const open = columns.filter((c) => c.open);
  const order = open.flatMap((c) => c.cards);
  const tabKey = order.some((c) => c.key === activeKey) ? activeKey : (order[0]?.key ?? null);
  const board = useRef<HTMLDivElement>(null);
  const room = useRoom(board);
  return (
    <div className="tasks-scroll">
      <div className="tasks-board" data-testid="tasks-board" ref={board}>
        {open.map((view) => {
          const { column, cards, runs, count } = view;
          const labelId = `${idBase}-${column.id}`;
          const unclosed = onCloseAgain === undefined ? [] : view.unclosed;
          const { grow, maxWidth } = shareOf(view, open, room);
          return (
            <section
              key={column.id}
              className={column.id === "wait" && cards.length > 0 ? "tasks-col tasks-col-wait" : "tasks-col"}
              style={{ flexGrow: grow, maxWidth }}
              aria-labelledby={labelId}
              data-column={column.id}
              data-testid={`tasks-col-${column.id}`}
            >
              <div className="tasks-col-head" data-pressable={view.press ? "" : undefined}>
                <span className="tasks-dot" data-column={column.id} aria-hidden="true" />
                <h2 className="tasks-col-label" id={labelId}>
                  <ColumnName view={view} onPress={onPress} />
                </h2>
                <HeadCount view={view} />
                <PressSign view={view} />
              </div>
              {column.id !== "park" || parkNote === undefined ? null : (
                <p className="tasks-park-note" role="status" data-tone="warn" data-testid="parked-run-retire-note">
                  {parkNote}
                  {onDismissParkNote === undefined ? null : (
                    <Button variant="ghost" size="row" data-testid="parked-run-retire-note-dismiss" onClick={onDismissParkNote}>
                      Dismiss
                    </Button>
                  )}
                </p>
              )}
              {count === 0 ? (
                <p className="tasks-none">{emptyWords(view, <RunsUnknown read={runsRead} column={column.id} />)}</p>
              ) : (
                <>
                <ul className="tasks-cards">
                  {cards.map((card) => (
                    <CardView
                      key={card.key}
                      card={card}
                      day={day}
                      agent={avatarAgent(cardAgent(card.item), roster)}
                      approvals={approvals}
                      titles={titles}
                      offline={offline}
                      tabbable={card.key === tabKey}
                      onOpen={onOpen}
                      onFocused={onFocused}
                      onFocusLost={onFocusLost}
                      onDismissSession={onDismissSession}
                    />
                  ))}
                  {runs.map((run) => (
                    <ParkedRunCard key={parkedRunKey(run)} run={run} agent={avatarAgent(run.agent, roster)} offline={offline} onResume={onResume} {...(onReply === undefined ? {} : { onReply })} {...(onRetire === undefined ? {} : { onRetire })} {...(onDiscard === undefined ? {} : { onDiscard })} onFocusLost={onFocusLost} />
                  ))}
                  {onCloseAgain === undefined
                    ? null
                    : unclosed.map((run) => <UnclosedRunCard key={`unclosed:${parkedRunKey(run)}`} run={run} offline={offline} onCloseAgain={onCloseAgain} />)}
                </ul>
                {column.id !== "work" || view.trust === "known" || !readingRuns(runsRead) ? null : (
                  <p className="tasks-none">
                    <RunsUnknown read={runsRead} column={column.id} />
                  </p>
                )}
                </>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

