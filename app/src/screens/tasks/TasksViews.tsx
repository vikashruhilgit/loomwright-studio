// The Tasks screen's views (phase 7 item 03): the frame every state is drawn in,
// the loading, error, empty and no-bridge states, and the board with its
// cards. Pure drawing: the data, the keys and the palette commands are
// `TasksScreen.tsx`'s, and so is the count line, which the shell's title bar draws
// (`./subtitle.ts`). Every string a card carries (a title, an agent, a state
// word) is untrusted and passes through `./model.ts`'s escaping.
import { memo, useCallback, useId } from "react";
import type { ReactNode, Ref } from "react";
import type { ApiResult, Approval, PausedRunRetireResponse, PausedRunView, RosterEntry, TaskBoardItem, UnclosedRunView } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarAgent, AvatarState } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Icon } from "../../components/icons";
import type { IconName } from "../../components/icons";
import { printable } from "../approvals/printable";
import { KIND_LABEL, NO_AGENT, cardAgent, cardLabel, cardOrder, cardTitle, metaText, pausedRunColumn, reasonText, stateText, toneOf } from "./model";
import type { Board, BoardCard, ColumnId, SessionTitles } from "./model";
import type { DiscardCalls } from "./DiscardAttempt";
import { trustedCount } from "./filter";
import type { CountTrust } from "./filter";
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
export type ReadError = { readonly kind: "connection" } | { readonly kind: "refused"; readonly status: number; readonly code: string; readonly message: string | undefined };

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

export function TasksFailure({ error, onRetry }: { readonly error: ReadError | undefined; readonly onRetry: () => void }) {
  const connection = error?.kind === "connection";
  return (
    <TasksFrame state="error">
      <div className="tasks-fail" role="alert" data-testid="tasks-error">
        <h2 className="tasks-fail-title">Couldn't load tasks</h2>
        <p className="tasks-fail-note">
          {connection
            ? "The kernel isn't answering, so tasks can't be read until it is back. This screen reads again on its own."
            : "The kernel answered, but the tasks request failed. Nothing on this screen was changed."}
        </p>
        {error === undefined || error.kind === "connection" ? null : (
          <p className="tasks-fail-detail" data-testid="tasks-error-detail">
            GET /tasks · {error.status} · {error.code}
            {error.message === undefined ? "" : ` · ${error.message}`}
          </p>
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

interface BoardViewProps {
  readonly board: Board;
  /** Local midnight today (`startOfDay`), for the cards' times. */
  readonly day: number;
  readonly roster: readonly RosterEntry[] | undefined;
  /** The store's pending approvals, for the ticket cards that wait on one. */
  readonly approvals: readonly Approval[] | undefined;
  /** The kernel's session titles by id (`GET /sessions`, `sessionTitles`): a session card's title, else `Session #<id>`. */
  readonly titles: SessionTitles;
  /**
   * The kernel's listed Loomwright runs (`GET /automate/paused-runs`): each a run card after its column's cards, in the
   * column the kernel put it in (`board_column`, D129): Working for a run whose lanes work on, else Parked.
   */
  readonly pausedRuns?: readonly PausedRunView[];
  /** Retired runs Loomwright did not close (`GET /automate/paused-runs`'s `unclosed`): each a Retired run card in the Parked column. */
  readonly unclosedRuns?: readonly UnclosedRunView[];
  /** How the reading of those runs stands (D196). Absent: the runs handed in are all there are. */
  readonly runsRead?: RunsReader;
  readonly trust?: CountTrust;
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

export function BoardView({ board, day, roster, approvals, titles, pausedRuns = [], unclosedRuns = [], runsRead, trust = "known", onCloseAgain, onDismissSession, onResume = NO_RESUME, onReply, onRetire, onDiscard, parkNote, onDismissParkNote, offline, activeKey, onOpen, onFocused, onFocusLost }: BoardViewProps) {
  const idBase = useId();
  const order = cardOrder(board);
  const tabKey = order.some((c) => c.key === activeKey) ? activeKey : (order[0]?.key ?? null);
  return (
    <div className="tasks-scroll">
      <div className="tasks-board" data-testid="tasks-board">
        {board.columns.map(({ column, cards }) => {
          const labelId = `${idBase}-${column.id}`;
          // D129: each run in the column the kernel put it in: Working while its lanes work on, else Parked.
          const runs = column.id === "work" || column.id === "park" ? pausedRuns.filter((r) => pausedRunColumn(r) === column.id) : [];
          const unclosed = column.id === "park" && onCloseAgain !== undefined ? unclosedRuns : [];
          const count = cards.length + runs.length + unclosed.length;
          // While the runs are not known, an empty column one could be in says that, never that nothing is there (D196).
          const unknown = runsRead !== undefined && runsRead.state !== "known" && (column.id === "wait" || column.id === "work" || column.id === "park") ? <RunsUnknown read={runsRead} column={column.id} /> : null;
          return (
            <section
              key={column.id}
              className={column.id === "wait" && cards.length > 0 ? "tasks-col tasks-col-wait" : "tasks-col"}
              aria-labelledby={labelId}
              data-column={column.id}
              data-testid={`tasks-col-${column.id}`}
            >
              <div className="tasks-col-head">
                <span className="tasks-dot" data-column={column.id} aria-hidden="true" />
                <h2 className="tasks-col-label" id={labelId}>
                  {column.label}
                </h2>
                <Badge>{column.id === "done" || column.id === "other" ? String(count) : trustedCount(count, trust)}</Badge>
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
                <p className="tasks-none">{unknown ?? column.none}</p>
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
                {unknown === null || runsRead === undefined || column.id !== "work" || !readingRuns(runsRead) ? null : <p className="tasks-none">{unknown}</p>}
                </>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

