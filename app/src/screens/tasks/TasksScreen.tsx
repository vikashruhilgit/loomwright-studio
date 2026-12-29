// The Tasks screen (phase 7 item 03): today's work as the mockup's four columns
// ("Waiting on you", "Working", "Parked", "Done today"), each card opening to its
// history and its session's log.
//
// - The cards are the kernel's rows (`GET /tasks`): tasks, playbook runs and the
//   sessions no task or run owns. `./model.ts` holds the one state -> column table;
//   a badge is green only for what the kernel recorded as done. A session card's
//   title is the kernel's (phase 8 item 17): `GET /tasks` sends none for it, so the
//   store's shared `sessions` resource (`GET /sessions`) is matched by id, else
//   `Session #<id>`.
// - Live: the feed's events (every kind but `session_output_appended`) refetch the
//   board, so a card moves without a reload. Cards are keyed `kind:id`, column
//   order is fixed, and nothing else re-renders wholesale, so an unchanged card
//   and the column headers keep their place.
// - The kernel going away: the screen keeps its last data under the shell's one
//   band (`KernelBand`; the screen draws its own only when its read got no answer
//   before the store noticed, `!useKernelReach(api).shellBand`) with the cards and
//   Stop / Kill off and the count line "last known", and never falls back to the
//   empty state.
// - The count line ("8 cards · 3 working") is the title bar's, not the screen's:
//   the screen writes it to `./subtitle.ts` and `index.tsx`'s `Subtitle` draws it.
// - A ticket's PR (`ticket_pr`, phase 8 item 14) is placed by `./TicketPrCard.tsx` (open / draft / ready: Working, parked:
//   Parked, merged / closed: Done today); it sits in "Waiting on you" only while a PENDING merge approval in the shared
//   `approvals` resource names its PR. The resource is the store's (never a second fetch); with none loaded, nothing waits.
// - A paused Loomwright run (`GET /automate/paused-runs`, phase 8 item 23j) is a Parked run card after the Parked
//   column's cards (`./ParkedRunCard.tsx`). `./runs-read.ts` reads the runs with every read of the board and on a timer, and
//   until a read came back whole the board says they are not known, never that there are none (D196). A run whose lanes
//   work on with nothing waiting on the owner is a Working run card after the Working column's cards instead (the kernel's `board_column`,
//   D129), and the timer keeps reading it, so it moves to Parked when a lane asks or every lane settles. A read that fails keeps the runs on
//   screen (a run never vanishes on a hiccup); Resume, Reply and Retire (27b) read both again whenever the kernel
//   answered them, so a retired run's card goes at once.
// - Any task state the board does not read (`waiting on owner`) is in the Other
//   group with its own word; it is never guessed into a column.
// - The keys: J / K and the arrows move between cards across the columns, Enter
//   opens one, Esc (or Back) returns with focus on the card that opened it.
// - One field searches and picks a kind (D126, D264, `./TasksField.tsx`, `./filter.ts`); an empty column is only a
//   heading beside it, and a press on a heading shows that column alone (`./columns.ts`, `./ColumnHeads.tsx`). One
//   `TaskFilter` the screen keeps while it is mounted, so opening a card and coming back keeps it. ⌘F focuses the
//   field. Client-side over the cards already read; the attention band still counts the whole board.
// - ⌘K: `tasks.stop` and `tasks.kill`, registered only while a card with a live
//   session is open (the Open Tasks command is the shell's `screens.tasks`).
//
// `index.tsx` hands this screen the bridge, so no store hook runs without one.
import { ReadFailure, type Unread, isDown, unreadOf } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApiResult, PausedRunRetireResponse, PausedRunView, StudioBridge, TasksResponse, UnclosedRunView } from "../../api/contract";
import { isComposingKey, isEditableTarget, matches } from "../../commands/keyboard";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Dialog } from "../../components/Dialog/Dialog";
import { Crumb } from "../../shell/Crumb";
import { KernelBand } from "../../shell/KernelStates";
import { useKernelReach, withLastKnown } from "../../shell/last-known";
import { useLiveStore, useResource } from "../../store/react";
import { printable } from "../approvals/printable";
import { TaskDetail } from "./TaskDetail";
import { discardAttempt, readDiscardPlan } from "./DiscardAttempt";
import { dismissSession } from "./DismissSession";
import type { DiscardCalls } from "./DiscardAttempt";
import { closeRetiredRun, replyToRun, resumePausedRun, retirePausedRun } from "./ParkedRunCard";
import { ticketColumnOf, waitingApprovalOf } from "./TicketPrCard";
import { KIND_LABEL, agentText, buildBoard, cardAgent, cardOrder, refetchMark, sessionTitles, skippedText, startOfDay, startOfToday } from "./model";
import type { Board, BoardCard, ColumnId } from "./model";
import { getLastBoard, setLastBoard } from "./lastKnown";
import { useRunsRead } from "./runs-read";
import { setSubtitleLine } from "./subtitle";
import { useOpenCard } from "./useOpenCard";
import { NO_FILTER, boardTally, filterBoard, isFiltering, mayHoldRuns, picksOf, trustedCount } from "./filter";
import type { BoardTally, CountTrust } from "./filter";
import type { FilterSource, TaskFilter } from "./filter";
import { TasksNoMatch } from "./TasksFilterBar";
import { TasksField } from "./TasksField";
import { ClosedHeads } from "./ColumnHeads";
import { columnsOf } from "./columns";
import { RunsNote, unknownWords } from "./RunsNote";
import type { OpenTarget } from "./useOpenCard";
import { BoardView, READ_TASKS, TasksEmpty, TasksFailure, TasksFrame, TasksLoading, avatarAgent, avatarState } from "./TasksViews";
import { navigation, useGoneAfterReturn, useKept, usePlaceName } from "../../shell/navigation";

/** The owner of the palette commands this screen registers. Never `screens.tasks`: that is the shell's. */
export const TASKS_OWNER = "tasks";

export const TASKS_COMMANDS = { stop: "tasks.stop", kill: "tasks.kill" } as const;

/** The board reads the newest this many rows (the kernel's largest page). */
export const TASKS_LIMIT = "200";

// ---- reading the board --------------------------------------------------------------------------

/** One read of `GET /tasks`. A throw, or a body that is not the response, is a failed read, never data. */
async function readTasks(api: StudioBridge): Promise<ApiResult<TasksResponse>> {
  let result: ApiResult<TasksResponse>;
  try {
    // Skipped runs are counted, not carded: each poll of an already-done item would otherwise be a card of its own.
    result = await api.request<TasksResponse>({ method: "GET", path: "/tasks", query: { limit: TASKS_LIMIT, skipped_since: startOfToday(Date.now()) } });
  } catch {
    return { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };
  }
  if (result.ok && !Array.isArray((result.body as Partial<TasksResponse> | null)?.groups)) {
    return { ok: false, status: result.status, body: { error: "invalid_response" } };
  }
  return result;
}

/** `value`, or the previous one when it carries the same JSON: a stable reference for memoized children. */
function useStableJson<T>(value: T): T {
  const kept = useRef<{ value: T; json: string } | undefined>(undefined);
  const json = JSON.stringify(value) ?? "undefined";
  if (kept.current === undefined || kept.current.json !== json) kept.current = { value, json };
  return kept.current.value;
}

/** Whether two kernel answers carry the same data (they are plain JSON, so this is exact). */
function sameJson(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function useNow(): [number, () => void] {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return [now, useCallback(() => setNow(Date.now()), [])];
}

// ---- the count line ---------------------------------------------------------------------------------

interface SubtitleInput {
  /** The first read answered: there is a board. */
  readonly loaded: boolean;
  readonly failed: boolean;
  readonly offline: boolean;
  /** The open card (or, before its row is known, its target). */
  readonly open: { readonly kind: keyof typeof KIND_LABEL; readonly id: number } | undefined;
  readonly board: Board | undefined;
  /** The board's counts with its run cards (`boardTally`): what the headings count, unnarrowed. */
  readonly tally: BoardTally | undefined;
  /** How sure the counts are of the Loomwright runs (D196). */
  readonly trust: CountTrust;
  /** How many cards show while something narrows the board, already in words (`shownOf`). */
  readonly narrowed: string | undefined;
}

/** "4 of 23 cards": what a search, a pick or a pressed heading leaves. A count that isn't known says so (D196). */
function shownOf(shown: number, total: number, sure: CountTrust, trust: CountTrust): string {
  return `${shown === 0 && sure !== "known" ? "none yet" : trustedCount(shown, sure)} of ${trustedCount(total, trust)} ${total === 1 && trust !== "partial" ? "card" : "cards"}`;
}

/** The line the title bar shows: the mockup's count line, or the open card's name; " · last known" while the kernel is away. */
function subtitleOf({ loaded, failed, offline, open, board, tally, trust, narrowed }: SubtitleInput): string {
  if (!loaded || board === undefined || tally === undefined) return failed ? "tasks" : "";
  if (open !== undefined) return withLastKnown(`${KIND_LABEL[open.kind]} #${open.id}`, offline);
  if (narrowed !== undefined) return withLastKnown(narrowed, offline);
  if (tally.total === 0) return trust === "known" ? "0 tasks" : "runs not known yet";
  const working = tally.working === 0 && trust !== "known" ? "runs not known yet" : `${trustedCount(tally.working, trust)} working`;
  return withLastKnown(`${trustedCount(tally.total, trust)} ${tally.total === 1 && trust !== "partial" ? "card" : "cards"} · ${working}`, offline);
}

// ---- the screen -----------------------------------------------------------------------------------

export interface TasksScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

export function TasksScreen({ api, registry = commandRegistry }: TasksScreenProps) {
  const { connection, eventLog } = useLiveStore(api);
  const agents = useResource("agents", api);
  const roster = agents?.data?.agents;
  // The store's one `approvals` resource (as the Approvals screen reads it): a ticket's PR waits on the pending merge approval that names it.
  const approvalsResource = useResource("approvals", api);
  // Kept by value: a re-read with the same approvals keeps the same array, so the memoized cards do not redraw.
  const approvals = useStableJson(approvalsResource?.data?.approvals);
  // The store's one `sessions` resource (as the Sessions screen reads it): a session card's title, matched by id.
  const sessionsResource = useResource("sessions", api);
  const sessionList = sessionsResource?.data?.sessions;
  // Built from the session titles only (by value), so a re-read of the sessions that changes no title keeps the map.
  const titleSource = useStableJson(sessionList?.map((x) => [x.id, x.title ?? null]));
  const titles = useMemo(() => sessionTitles(sessionList), [titleSource]);
  const [now, touchNow] = useNow();

  // A remount starts from the last board this window read (`./lastKnown.ts`); the first read still replaces it.
  const [data, setData] = useState<TasksResponse | undefined>(() => getLastBoard(api));
  const [readError, setReadError] = useState<Unread | undefined>();
  // The Loomwright runs are read and known on their own (D196), so a slow or failed read of them never holds the cards
  // back, and never reads as "no runs". `unclosedRuns`: retired runs Loomwright did not close, each with "Try closing again".
  const runsRead = useRunsRead(api);
  const { runs: pausedRuns, unclosed: unclosedRuns, read: readRuns } = runsRead;
  const trust: CountTrust = runsRead.state === "known" ? "known" : runsRead.at === undefined ? "partial" : "earlier";
  // 28c: the kernel's plain words after a Retire Loomwright did not close; the retired run's card has gone, so the
  // Parked column shows them until the owner dismisses them or retires another run.
  const [retireNote, setRetireNote] = useState<string | undefined>();
  const [open, setOpen] = useKept<OpenTarget | null>("tasks:open", null);
  const [activeKey, setActiveKey] = useKept<string | null>("tasks:active", null);
  const [confirmKill, setConfirmKill] = useState(false);
  const [filter, setFilter] = useKept<TaskFilter>("tasks:filter", NO_FILTER);
  const searchRef = useRef<HTMLInputElement>(null);
  /** Focus the screen hands to the field itself opens no list. */
  const quiet = useRef(false);
  /** The columns that held a card since the owner came to the page: they stay open when it leaves. */
  const held = useRef(new Set<ColumnId>());
  /** The heading focus goes to once its column has moved between the row and the board. */
  const pendingHead = useRef<ColumnId | null>(null);
  const mounted = useRef(true);
  const seq = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  /** The card key focus goes to once the board is drawn: the card that opened the detail, or one that moved column. */
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // ---- reads -----------------------------------------------------------------------------------

  const refetch = useCallback(async (): Promise<void> => {
    seq.current += 1;
    const mine = seq.current;
    readRuns();
    const result = await readTasks(api);
    if (!mounted.current || mine !== seq.current) return;
    // Only an answered board is remembered for the next mount.
    if (result.ok) setLastBoard(api, result.body);
    // A read the kernel did not answer (or refused) never replaces what is on screen; an answer equal to what is on
    // screen keeps the same object, so nothing redraws (most kernel events change no card).
    setData((last) => (result.status === 0 || !result.ok ? last : last !== undefined && sameJson(last, result.body) ? last : result.body));
    setReadError(result.ok ? undefined : unreadOf(result));
    touchNow();
  }, [api, readRuns, touchNow]);

  // Any feed event but new session output (and a change of connection) reads the board again.
  const feedMark = `${refetchMark(eventLog)}:${connection.state}`;
  useEffect(() => { void refetch(); }, [refetch, feedMark]);

  const board = useMemo(() => (data === undefined ? undefined : buildBoard(data.groups, now, (item) => ticketColumnOf(item, approvals))), [data, now, approvals]);
  // The shell's contract for a kernel that does not answer (`shell/last-known.ts`): keep the last data, writes off.
  const reach = useKernelReach(api);
  const offline = reach.offline || isDown(readError);
  const filterSource = useMemo((): FilterSource | undefined => (board === undefined ? undefined : { board, pausedRuns, unclosedRuns, titles, roster }), [board, pausedRuns, unclosedRuns, titles, roster]);
  const filtered = useMemo(() => (filterSource === undefined ? undefined : filterBoard(filterSource, filter)), [filterSource, filter]);
  // One tally for the title bar's line and the attention band, from the same card sets the headings count (`boardTally`).
  const tally = useMemo(() => (filterSource === undefined ? undefined : boardTally(filterSource)), [filterSource]);
  const picks = useMemo(() => (filterSource === undefined ? [] : picksOf(filterSource, filter.query, trust)), [filterSource, filter.query, trust]);
  const boardItem = open === null ? undefined : board === undefined ? undefined : cardOrder(board).find((c) => c.item.kind === open.kind && c.item.id === open.id)?.item;
  const card = useOpenCard(api, open, boardItem, eventLog, feedMark, refetch);
  const openItem = card.history?.item ?? boardItem;

  // A Parked run card's Resume: sent, then the board (and the runs) read again whenever the kernel answered (queued,
  // or refused because the run moved on), so the card shows the kernel's current word.
  const resumeRun = useCallback(
    async (run: PausedRunView): Promise<ApiResult<unknown>> => {
      const result = await resumePausedRun(api, run);
      if (result.status !== 0 && mounted.current) void refetch();
      return result;
    },
    [api, refetch],
  );

  const replyRun = useCallback(
    async (run: PausedRunView, text: string): Promise<ApiResult<unknown>> => {
      const result = await replyToRun(api, run, text);
      if (result.status !== 0 && mounted.current) void refetch();
      return result;
    },
    [api, refetch],
  );

  // 27b: a Parked run card's Retire, then the board read again so a retired run's card goes. 28c: when Loomwright did
  // not close the run, the kernel's `note` is kept for the Parked column.
  const retireRun = useCallback(
    async (run: PausedRunView): Promise<ApiResult<unknown>> => {
      const result = await retirePausedRun(api, run);
      if (mounted.current && result.ok) setRetireNote(typeof result.body.note === "string" && result.body.note !== "" ? printable(result.body.note) : undefined);
      if (result.status !== 0 && mounted.current) void refetch();
      return result;
    },
    [api, refetch],
  );
  const dismissRetireNote = useCallback((): void => setRetireNote(undefined), []);

  // D128: an interrupted session card's Dismiss, then the board read again so the dismissed card leaves Parked.
  const dismissInterrupted = useCallback(
    async (id: number): Promise<ApiResult<unknown>> => {
      const result = await dismissSession(api, id);
      if (result.status !== 0 && mounted.current) void refetch();
      return result;
    },
    [api, refetch],
  );

  // A Retired run card's "Try closing again": the close runs again, then the board is read again so a run Loomwright
  // has now closed leaves; the card itself shows the kernel's words when it still did not.
  const closeAgain = useCallback(
    async (run: UnclosedRunView): Promise<ApiResult<PausedRunRetireResponse>> => {
      const result = await closeRetiredRun(api, run);
      if (result.ok && result.body.loomwright_closed && mounted.current) setRetireNote(undefined);
      if (result.status !== 0 && mounted.current) void refetch();
      return result;
    },
    [api, refetch],
  );

  // 23s: a Parked run card's Discard attempt: the plan read, and the Discard, then the board read again.
  const discardRun = useMemo(
    (): DiscardCalls => ({
      plan: (run) => readDiscardPlan(api, run),
      discard: async (run, choice) => {
        const result = await discardAttempt(api, run, choice);
        if (result.status !== 0 && mounted.current) void refetch();
        return result;
      },
    }),
    [api, refetch],
  );

  // ---- opening and closing a card -----------------------------------------------------------------

  const open$ = useRef(open);
  useLayoutEffect(() => {
    open$.current = open;
  });
  usePlaceName(open === null ? undefined : `${KIND_LABEL[open.kind]} #${open.id}`, undefined, open ?? undefined);
  // D191: Back or Forward to a card the kernel no longer has lands on the board, and says so.
  useGoneAfterReturn(open === null || card.history !== undefined ? "here" : card.gone ? "gone" : "reading", () => {
    if (open !== null) navigation.fallBack("#/tasks", `${KIND_LABEL[open.kind]} #${open.id} is no longer in the kernel's history, so this is the board.`);
    setOpen(null);
  });

  const openCard = useCallback((c: BoardCard): void => {
    pendingFocus.current = c.key;
    // D191: a card is a step of its own, so the window's Back leaves it for the board as it was.
    navigation.open(`${c.item.kind}:${c.item.id}`);
    setOpen({ kind: c.item.kind, id: c.item.id });
  }, [setOpen]);
  const closeCard = useCallback((): void => {
    const current = open$.current;
    if (current !== null) pendingFocus.current = `${current.kind}:${current.id}`;
    setConfirmKill(false);
    if (!navigation.up("")) setOpen(null);
  }, [setOpen]);
  const onFocusLost = useCallback((key: string): void => {
    pendingFocus.current ??= key;
  }, []);

  // Focus goes back to the card that opened the detail (or the card that moved column) once the board is drawn.
  useLayoutEffect(() => {
    const key = pendingFocus.current;
    if (key === null || open !== null) return;
    const root = rootRef.current;
    // Not on a board (loading, error, empty): there is no card to hand focus to, and it is not owed later.
    const el = root === null ? null : (root.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(key)}"]`) ?? root.querySelector<HTMLElement>("[data-card-key]"));
    pendingFocus.current = null;
    el?.focus();
  });

  // ---- the field and the headings --------------------------------------------------------------------

  const focusField = useCallback((): void => {
    quiet.current = true;
    searchRef.current?.focus();
    quiet.current = false;
  }, []);
  /** Takes out everything that narrows the board; focus goes to the field, since the button pressed is gone. */
  const clearFilter = useCallback((): void => {
    setFilter(NO_FILTER);
    focusField();
  }, [setFilter, focusField]);
  const pressHead = useCallback(
    (id: ColumnId): void => {
      pendingHead.current = id;
      setFilter((last) => ({ ...last, only: last.only === id ? undefined : id }));
    },
    [setFilter],
  );
  // A pressed heading's button moves between the row and the board, so the new one takes the focus.
  useLayoutEffect(() => {
    const id = pendingHead.current;
    if (id === null || open !== null) return;
    pendingHead.current = null;
    const head = rootRef.current?.querySelector<HTMLElement>(`[data-head="${id}"]`);
    if (head === null || head === undefined) focusField();
    else head.focus();
  });

  // ---- Stop and Kill ------------------------------------------------------------------------------

  const stopApplies = card.live && !offline && !card.pending;
  const requestKill = useCallback((): void => {
    if (stopApplies) setConfirmKill(true);
  }, [stopApplies]);
  // A confirm lives only while its target does.
  const killOpen = confirmKill && stopApplies;
  useEffect(() => {
    if (confirmKill && !stopApplies) setConfirmKill(false);
  }, [confirmKill, stopApplies]);

  const latest = useRef({ stopApplies, stop: card.stop, requestKill, kill: card.kill, killOpen });
  useLayoutEffect(() => {
    latest.current = { stopApplies, stop: card.stop, requestKill, kill: card.kill, killOpen };
  });

  const liveOpen = open !== null && card.live;
  useEffect(() => {
    if (!liveOpen) return undefined;
    const unregister = registry.register(TASKS_OWNER, [
      {
        id: TASKS_COMMANDS.stop,
        title: "Stop the open card's session",
        group: "Tasks",
        keywords: ["stop", "session", "task", "graceful"],
        enabled: () => latest.current.stopApplies && !latest.current.killOpen,
        run: () => latest.current.stop(),
      },
      {
        id: TASKS_COMMANDS.kill,
        title: "Kill the open card's session",
        group: "Tasks",
        keywords: ["kill", "session", "task", "abort"],
        enabled: () => latest.current.stopApplies && !latest.current.killOpen,
        run: () => latest.current.requestKill(),
      },
    ]);
    return () => unregister();
  }, [registry, liveOpen]);

  // ---- the keys ----------------------------------------------------------------------------------------

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isComposingKey(event)) return;
      // Nothing runs behind an open dialog (the kill confirm, the kill switch: both `aria-modal`) or the ⌘K palette.
      const blocked = (): boolean => document.querySelector('[aria-modal="true"], [data-testid="command-palette"]') !== null;
      // ⌘F: the board's field with its short list, from anywhere on the board (never from an open card, which has none).
      if (matches("⌘F", event)) {
        const search = searchRef.current;
        if (open$.current !== null || search === null || blocked()) return;
        event.preventDefault();
        search.focus();
        search.select();
        search.click();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isEditableTarget(event.target)) return;
      if (blocked()) return;
      if (open$.current !== null) {
        if (event.key === "Escape") {
          event.preventDefault();
          closeCard();
        }
        return;
      }
      let delta: 1 | -1;
      switch (event.key) {
        case "j":
        case "ArrowDown":
          delta = 1;
          break;
        case "k":
        case "ArrowUp":
          delta = -1;
          break;
        default:
          return;
      }
      const root = rootRef.current;
      if (root === null) return;
      const cards = [...root.querySelectorAll<HTMLElement>("[data-card-key]")];
      if (cards.length === 0) return;
      event.preventDefault();
      const at = cards.findIndex((el) => el === document.activeElement);
      const next = at === -1 ? cards[0] : cards[Math.min(cards.length - 1, Math.max(0, at + delta))];
      next?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeCard]);

  // ---- the title bar's count line -------------------------------------------------------------------------

  const view = filtered;
  const columns = filterSource === undefined || view === undefined ? [] : columnsOf({ source: filterSource, view, filter, runs: runsRead, trust, held: held.current, parkNote: retireNote !== undefined });
  const alone = columns.find((c) => c.pressed);
  const shown = alone === undefined ? (view?.shown ?? 0) : alone.count;
  const sure = mayHoldRuns({ ...filter, only: alone?.column.id }) ? trust : "known";
  const narrowed = view !== undefined && isFiltering({ ...filter, only: alone?.column.id }) ? shownOf(shown, view.total, sure, trust) : undefined;
  const noMatch = view !== undefined && narrowed !== undefined && view.shown === 0 && (trust === "known" || !mayHoldRuns({ ...filter, only: undefined }));
  const subtitle = subtitleOf({ loaded: data !== undefined && board !== undefined, failed: readError !== undefined, offline, open: open === null ? undefined : (openItem ?? open), board, tally, trust, narrowed });
  // With no match the board's own Clear is there, so the title bar's goes.
  const clear = open === null && narrowed !== undefined && !noMatch ? clearFilter : undefined;
  useLayoutEffect(() => {
    setSubtitleLine(subtitle, clear);
  }, [subtitle, clear]);
  // The line belongs to this screen: it goes with it.
  useLayoutEffect(() => () => setSubtitleLine(""), []);

  // ---- render --------------------------------------------------------------------------------------------

  if (data === undefined || board === undefined) {
    if (readError === undefined) return <TasksLoading />;
    return <TasksFailure error={readError} onRetry={() => void refetch()} />;
  }

  const band = offline && !reach.shellBand ? <KernelBand testId="tasks-kernel-band" /> : null;
  const stale =
    readError === undefined || isDown(readError) ? null : (
      <ReadFailure latest={readError} step={READ_TASKS}>
        {(why) => (
          <p className="tasks-stale" role="status" data-testid="tasks-stale">
            {`This board is from the last read that answered; the latest one failed: ${why}.`}
          </p>
        )}
      </ReadFailure>
    );

  if (open !== null && openItem === undefined) {
    // The card left the board before its history answered: nothing to show but the way back.
    return (
      <TasksFrame state="detail" rootRef={rootRef}>
        {band}
        <div className="tasks-detail" data-testid="task-detail" data-card-key={`${open.kind}:${open.id}`}>
          <Crumb className="tasks-crumb" parent="Tasks" current={`${KIND_LABEL[open.kind]} #${open.id}`} onBack={closeCard} testId="task-back" />
          <p className="tasks-note" role="status" data-testid="task-gone">
            {KIND_LABEL[open.kind]} #{open.id} is no longer on the board. Tasks, above, returns to it.
          </p>
        </div>
      </TasksFrame>
    );
  }

  if (open !== null && openItem !== undefined) {
    const column = board.columns.find((c) => c.cards.some((k) => k.item.kind === openItem.kind && k.item.id === openItem.id))?.column.id ?? "work";
    // The task's creator session opens its own card when that card is on the board. It is only a link: this task's
    // log, Stop and Kill stay keyed on the task's own session (`card.sessionId`), never on the creator's.
    const creatorId = openItem.kind === "task" ? openItem.creator_session : null;
    const creatorCard = creatorId === null ? undefined : cardOrder(board).find((c) => c.item.kind === "session" && c.item.id === creatorId);
    const creator = creatorCard === undefined || offline ? undefined : () => openCard(creatorCard);
    return (
      <TasksFrame state="detail" rootRef={rootRef}>
        {band}
        {stale}
        <TaskDetail
          key={`${openItem.kind}:${openItem.id}`}
          item={openItem}
          card={card}
          now={now}
          offline={offline}
          avatar={avatarAgent(cardAgent(openItem), roster)}
          avatarState={avatarState(openItem, column)}
          approvalId={openItem.ticket_pr === null ? undefined : waitingApprovalOf(openItem.ticket_pr, approvals)}
          titles={titles}
          onBack={closeCard}
          onOpenCreator={creator}
          onKillRequest={requestKill}
        />
        {killOpen && card.sessionId !== null ? (
          <Dialog
            kind="confirm"
            title={`Kill session #${card.sessionId}?`}
            description={
              <>
                Kills {agentText(card.session?.agent ?? openItem.agent)}'s session at once: its process group and every tool it started, with no grace. The current
                step is lost. Stop is gentler: it lets the session end its turn first.
              </>
            }
            action={{
              label: "Kill",
              onAction: () => {
                setConfirmKill(false);
                latest.current.kill();
              },
            }}
            onCancel={() => setConfirmKill(false)}
          />
        ) : null}
      </TasksFrame>
    );
  }

  const skipped = skippedText(data.skipped);
  if (trust === "known" && board.total === 0 && pausedRuns.length === 0 && unclosedRuns.length === 0) return <TasksEmpty />;
  const failed = picks.find((p) => p.id === "failed");
  const capped = data.next_before !== null && board.total >= Number(TASKS_LIMIT);

  return (
    <TasksFrame state="populated" rootRef={rootRef}>
      {band}
      {tally !== undefined && tally.waiting > 0 ? (
        <div className="tasks-band" role="status" data-testid="tasks-attention-band">
          <span className="tasks-band-dot" aria-hidden="true" />
          <span>{tally.waiting === 1 ? "1 thing waits on you." : `${tally.waiting} things wait on you.`}</span>
        </div>
      ) : null}
      {stale}
      {!capped ? null : (
        <p className="tasks-stale" data-testid="tasks-more">
          Showing the newest {TASKS_LIMIT} cards; older ones are not shown.
        </p>
      )}
      {skipped === null ? null : (
        <p className="tasks-stale" data-testid="tasks-skipped">
          {skipped}
        </p>
      )}
      <div className="tasks-find" data-testid="tasks-filter">
        <TasksField filter={filter} onFilter={setFilter} picks={picks} filtering={narrowed !== undefined} onClear={clearFilter} inputRef={searchRef} quiet={quiet} onLeave={() => rootRef.current?.querySelector<HTMLElement>("[data-card-key]")?.focus()} />
        {noMatch ? null : (
          <ClosedHeads columns={columns} unknown={unknownWords(runsRead)} onPress={pressHead}>
            {failed === undefined || filter.kind !== "all" || filter.state !== "all" || alone !== undefined ? null : (
              <button
                type="button"
                className="tasks-failed"
                data-testid="tasks-failed"
                onClick={() => {
                  setFilter({ ...filter, ...failed.filter });
                  focusField();
                }}
              >
                {failed.count} failed
              </button>
            )}
          </ClosedHeads>
        )}
        <span className="tasks-vh" role="status" data-testid="tasks-filter-status">
          {narrowed === undefined ? "" : `Showing ${narrowed}.`}
        </span>
      </div>
      <div className="tasks-runs-line">{offline && runsRead.at !== undefined ? null : <RunsNote read={runsRead} />}</div>
      {noMatch ? (
        <TasksNoMatch filter={filter} capped={capped} onClear={clearFilter} />
      ) : (
        <BoardView columns={columns} onPress={pressHead} day={startOfDay(now)} roster={roster} approvals={approvals} titles={titles} runsRead={runsRead} onCloseAgain={closeAgain} onDismissSession={dismissInterrupted} onResume={resumeRun} onReply={replyRun} onRetire={retireRun} onDiscard={discardRun} {...(retireNote === undefined ? {} : { parkNote: retireNote, onDismissParkNote: dismissRetireNote })} offline={offline} activeKey={activeKey} onOpen={openCard} onFocused={setActiveKey} onFocusLost={onFocusLost} />
      )}
    </TasksFrame>
  );
}
