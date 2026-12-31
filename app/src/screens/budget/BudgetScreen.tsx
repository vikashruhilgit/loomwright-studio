// Budget & audit (phase 7 item 07), built to the approved mockup (`docs/design/mockups/gui-v2.html`,
// `budgetScreen` and `auditScreen`): tokens counted per day, per agent and per playbook against
// each limit (tokens and sessions at once, never dollars), the subscription cap with its reset
// times, today's total with its one "≈ at API rates" estimate, the three latest audit events, and
// the full audit log (`./AuditLog.tsx`) as a sub-view of this screen.
//
// Data. `GET /budget/usage` is read on mount and again when a new event arrives on the live feed
// (at most once per `liveThrottleMs`), together with the latest three audit events on the overview,
// or the first page of the log in the audit view. Agent names and avatars come from the live store's
// `agents` resource, playbook names from its `playbooks` resource, and the cap account's label from
// its `status`; this screen edits no shared store file. A refetch keeps the rows on screen until the
// answer lands (no skeleton, rows keyed by day, agent id, playbook slug or event id, fixed row
// heights), so a live update moves nothing already shown. A status 0 answer is "kernel unreachable",
// never "no usage": the screen keeps its last data (also across a leave and return, `./last-usage.ts`),
// marks it "last known" and disables every control that needs the kernel; the shell draws the one shared
// band above it. "Status unknown" is only for a screen that has never had data. The overview's count line
// is the title bar's subtitle (`./Subtitle.tsx`), published from here (`./subtitle-state.ts`).
//
// Policy. The screen only shows limits; setting one is Team's (an agent's) and Playbooks' (a
// playbook's). "At limit" is the figure reaching its limit, nothing more.
//
// Keys. Everything is reachable by Tab, Enter and Space; J and K move between the rows of a table;
// Escape in the audit log returns to the overview and focus returns to the control that opened it.
//
// Every string from the kernel (a name, a slug, an event's kind and payload, a cap status) is
// untrusted data: a React text child, never markup.
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { BudgetUsageResponse, StudioBridge } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Button } from "../../components/Button/Button";
import { KernelBand } from "../../shell/KernelStates";
import { useKernelReach } from "../../shell/last-known";
import { useLiveStore, useResource } from "../../store/react";
import { AuditLog } from "./AuditLog";
import { BUDGET_OWNER, budgetCommands } from "./commands";
import {
  BUDGET_TEST_IDS as IDS,
  CHAT_HASH,
  LATEST_COUNT,
  LIVE_THROTTLE_MS,
  NO_FILTER,
  TEAM_HASH,
  agentLimits,
  agentName,
  auditRows,
  bandText,
  count,
  daySeries,
  filterActive,
  isEmptyUsage,
  latestQuery,
  newestEventId,
  playbookLimits,
  waitingAgents,
} from "./model";
import type { AuditFilter } from "./model";
import { BUDGET_SECTION_HEADINGS, budgetSectionFromHash } from "./model";
import { heldUsage, holdUsage } from "./last-usage";
import { HistoryGlyph, Skeleton, WarnGlyph } from "./parts";
import { setSubtitleState } from "./subtitle-state";
import { AgentTable, DayTable, Inspector, Latest, PlaybookTable, ReasonTable, lastRead } from "./Tables";
import { useAudit } from "./useAudit";
import { LimitMessages } from "./LimitMessages";
import { UnusualUse } from "./UnusualUse";
import { readUsage, send, useFeedRefetch, useUsageRead } from "./useUsage";
import type { CapReadState } from "./Tables";
import "./budget.css";
import { navigation, useKept, usePlaceName } from "../../shell/navigation";
import { replyFailed } from "../schedules/model";
import { ReadFailure, isDown, untold } from "../../components/Failure/ReadFailure";
import { type ReadStep, asSentence } from "../../components/Failure/failure-model";

type View = "overview" | "audit";

function isEditable(target: HTMLElement): boolean {
  return target.isContentEditable || target.matches("input, textarea, select");
}

const latestBuild = (): Record<string, string> => latestQuery(LATEST_COUNT);

/** How long a Read now whose end was not heard is waited for. */
const READ_NOW_WAIT_MS = 120_000;

/** When `provider`'s account was last read, as the usage says it. */
function lastReadOf(usage: BudgetUsageResponse | undefined, provider: string): string | null {
  const entry = usage?.cap_state.find((c) => c.provider === provider);
  return entry === undefined ? null : lastRead(entry);
}

const READ: ReadStep = { action: "Read the usage", request: "GET /budget/usage" };

export interface BudgetScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
  /** The clock (the screen's "today"); tests pass a fixed one. */
  readonly now?: () => Date;
  /** At most one live refetch per this many ms. */
  readonly liveThrottleMs?: number;
}

export function BudgetScreen({ api, registry = commandRegistry, now = () => new Date(), liveThrottleMs = LIVE_THROTTLE_MS }: BudgetScreenProps) {
  const { connection, eventLog, status } = useLiveStore(api);
  const reach = useKernelReach(api);
  const agentsRes = useResource("agents", api);
  const playbooksRes = useResource("playbooks", api);
  const { read, refetch: refetchUsage } = useUsageRead(api);
  const roster = agentsRes?.data?.agents;
  const playbooks = playbooksRes?.data?.playbooks;

  const [view, setView] = useKept<View>("budget:view", "overview");
  // D166: the owner's Read now of the usage limits; its session's end reaches the feed, which reads the usage again.
  // The read is of the account it was pressed for (its provider): each account keeps its own in-flight state and note,
  // so a read of one login never changes what the other's row shows.
  const [capReads, setCapReads] = useState<Readonly<Record<string, CapReadState>>>({});
  const readCapNow = useCallback(
    (provider: string) => {
      const put = (state: CapReadState): void => setCapReads((prev) => ({ ...prev, [provider]: state }));
      const before = lastReadOf(read.lastOk, provider);
      put({ busy: true, note: null });
      void send<{ session: number }>(api, { method: "POST", path: "/budget/usage/read-now", body: { provider } }).then((reply) => {
        if (reply.kind === "ok") put({ busy: true, note: "Reading now. It takes about half a minute.", session: reply.body.session, before, until: Date.now() + READ_NOW_WAIT_MS });
        else {
          const failure = replyFailed(reply, { action: "Read the usage limits now", request: "POST /budget/usage/read-now", undone: "no read started", check: "Look at when it was last read before you press it again." });
          put({ busy: false, note: failure.text, report: failure.report });
        }
      });
    },
    [api, read.lastOk],
  );
  // A started read says how it went: when its session ended, or after two minutes if that was never heard, the usage is
  // read once more, and either it is newer than before or the read brought nothing.
  const settling = useRef(new Set<number>());
  const settle = useCallback(
    (provider: string, session: number, before: string | null): void => {
      if (settling.current.has(session)) return;
      settling.current.add(session);
      void readUsage(api).then((reply) => {
        const now = reply.kind === "ok" ? lastReadOf(reply.body, provider) : null;
        const note = reply.kind !== "ok" ? "Studio couldn't tell if the read worked. Look at when it was last read." : now !== null && now !== before ? "The read worked: these are the new figures." : "The read ended without new figures. Try Read now again.";
        setCapReads((prev) => (prev[provider]?.session === session ? { ...prev, [provider]: { busy: false, note } } : prev));
        refetchUsage();
      });
    },
    [api, refetchUsage],
  );
  useEffect(() => {
    const timers = Object.entries(capReads).flatMap(([provider, { session, before, until }]) => {
      if (session === undefined) return [];
      const ended = eventLog.some((e) => e.kind === "session_status" && "payload" in e && e.session_id === session && !["starting", "running", "stopping"].includes(String((e.payload as { readonly to?: unknown } | null)?.to)));
      if (ended) settle(provider, session, before ?? null);
      return ended ? [] : [window.setTimeout(() => settle(provider, session, before ?? null), Math.max(0, (until ?? 0) - Date.now()))];
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [capReads, eventLog, settle]);
  const [filter, setFilter] = useKept<AuditFilter>("budget:filter", NO_FILTER);
  const latestView = useAudit(api, { enabled: view === "overview", key: "latest", build: latestBuild });

  const root = useRef<HTMLDivElement>(null);
  const kindSelect = useRef<HTMLSelectElement>(null);
  // Which control opened the audit log ("toolbar" or "latest"): focus goes back to it when the overview returns.
  const openedBy = useRef<string | undefined>(undefined);
  const retried = useRef(false);

  const live = connection.state === "live";
  const connectionDown = reach.offline;
  const offline = connectionDown || isDown(read.latest) || (view === "overview" && isDown(latestView.latest));

  // A live event reads the usage again, and what the current view shows of the log (the overview's three events; the audit view follows itself).
  const refetchLatest = latestView.refetch;
  const liveRefetch = useCallback(() => {
    refetchUsage();
    if (view === "overview") refetchLatest();
  }, [refetchUsage, refetchLatest, view]);
  useFeedRefetch(newestEventId(eventLog), liveRefetch, liveThrottleMs);

  // "It may be restarting; this window reconnects on its own": once the feed is live again, ask again.
  const usageUnanswered = read.latest?.kind === "unreachable" || read.latest?.kind === "failed";
  useEffect(() => {
    if (live && usageUnanswered) refetchUsage();
  }, [live, usageUnanswered, refetchUsage]);
  const latestUnanswered = latestView.latest?.kind === "unreachable" || latestView.latest?.kind === "failed";
  useEffect(() => {
    if (live && latestUnanswered && view === "overview") refetchLatest();
  }, [live, latestUnanswered, view, refetchLatest]);

  const openAudit = useCallback((patch?: Partial<AuditFilter>) => {
    const focused = document.activeElement;
    openedBy.current = (focused instanceof HTMLElement ? focused.closest<HTMLElement>("[data-opener]")?.dataset.opener : undefined) ?? "toolbar";
    // D191: the audit log is a step of its own, so the window's Back leaves it for the overview.
    navigation.open("audit");
    setFilter({ ...NO_FILTER, ...patch });
    setView("audit");
  }, [setFilter, setView]);
  const closeAudit = useCallback(() => {
    if (!navigation.up("")) setView("overview");
  }, [setView]);
  usePlaceName(view === "audit" ? "the audit log" : undefined);
  // Clearing the filters leaves focus on the Kind select, the first filter (the Clear button disables itself).
  const clearFilters = useCallback(() => {
    setFilter(NO_FILTER);
    kindSelect.current?.focus({ preventScroll: true });
  }, [setFilter]);

  // The overview is back: focus returns to the control that opened the log (or, if it is gone, the screen).
  useEffect(() => {
    if (view !== "overview" || openedBy.current === undefined) return;
    const opener = openedBy.current;
    openedBy.current = undefined;
    (root.current?.querySelector<HTMLElement>(`[data-opener="${opener}"]`) ?? root.current)?.focus({ preventScroll: true });
  }, [view]);

  // Palette commands: registered while mounted, read through a ref so they are registered once.
  const commandState = useRef({ offline, filtered: view === "audit" && filterActive(filter) });
  commandState.current = { offline, filtered: view === "audit" && filterActive(filter) };
  const handlers = useRef({ openAudit, clearFilters });
  handlers.current = { openAudit, clearFilters };
  useEffect(
    () =>
      registry.register(
        BUDGET_OWNER,
        budgetCommands(
          () => commandState.current,
          () => ({
            openAudit: () => handlers.current.openAudit(),
            showKind: (kind) => handlers.current.openAudit({ kind }),
            clearFilters: () => handlers.current.clearFilters(),
          }),
        ),
      ),
    [registry],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && view === "audit") {
      event.preventDefault();
      closeAudit();
      return;
    }
    if (event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key !== "j" && key !== "k") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || isEditable(target)) return;
    const group = target.closest<HTMLElement>("[data-nav-group]");
    if (group === null) return;
    const rows = [...group.querySelectorAll<HTMLElement>("[data-nav-row]")];
    const at = rows.findIndex((row) => row.contains(target));
    if (at < 0) return;
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)))];
    event.preventDefault();
    next?.focus();
  };

  const nowDate = now();
  // What was last read: this mount's own answer, else the one an earlier mount of this window held.
  const lastRead = read.lastOk ?? heldUsage(api);
  const hasData = lastRead !== undefined;
  // The shell's band is up: the screen keeps what it last read, marked "last known", and "Status unknown" is
  // for a screen that has never had data.
  const keepLastData = hasData && reach.shellBand;
  const usage = read.lastOk ?? (keepLastData ? lastRead : undefined);
  const shown = usage !== undefined;
  // While the shell's band explains the outage, a failed read's request text is not shown.
  const failed = reach.shellBand ? undefined : untold(read.latest);
  const empty = usage !== undefined && isEmptyUsage(usage);

  const answered = read.lastOk;
  useEffect(() => {
    if (answered !== undefined) holdUsage(api, answered);
  }, [api, answered]);

  useEffect(() => {
    if (!retried.current || !shown) return;
    retried.current = false;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) root.current?.focus({ preventScroll: true });
  }, [shown]);

  // D143: `#/budget/<section>` (the Dock's icons) scrolls that section into view and focuses its heading, once the
  // overview has data to show; a hash change while the page is open does the same.
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const section = budgetSectionFromHash(hash);
  useEffect(() => {
    if (section === undefined || !shown || view !== "overview") return;
    const heading = document.getElementById(BUDGET_SECTION_HEADINGS[section]);
    if (heading === null) return;
    if (typeof heading.scrollIntoView === "function") heading.scrollIntoView({ block: "start" });
    heading.focus({ preventScroll: true });
  }, [section, shown, view]);

  // The title bar's count line: the overview's figure for today (once there is usage to count), or the audit view's name.
  const todayTokens = usage === undefined ? null : (daySeries(usage.rows, nowDate)[0]?.counted ?? 0);
  const subtitleView = view === "audit" ? "audit" : shown && !empty ? "overview" : undefined;
  useEffect(() => {
    setSubtitleState(subtitleView === undefined ? null : { view: subtitleView, todayTokens: subtitleView === "audit" ? null : todayTokens, lastKnown: subtitleView === "overview" && offline });
  }, [subtitleView, todayTokens, offline]);
  useEffect(() => () => setSubtitleState(null), []);

  let content: ReactNode;
  if (view === "audit") {
    content = (
      <AuditLog
        api={api}
        filter={filter}
        onFilter={setFilter}
        onClear={clearFilters}
        roster={roster}
        playbooks={playbooks}
        offline={offline}
        live={live}
        eventId={newestEventId(eventLog)}
        throttleMs={liveThrottleMs}
        now={nowDate}
        onBack={closeAudit}
        kindRef={kindSelect}
      />
    );
  } else if (usage === undefined) {
    if (failed !== undefined) {
      content = (
        <div className="budget-fail" role="alert" data-testid={IDS.error}>
          <div className="budget-fail-head">
            <WarnGlyph />
            <h2 className="budget-title">Couldn't load usage</h2>
          </div>
          <ReadFailure latest={failed} step={READ}>{(why) => <p data-testid={IDS.errorDetail}>{`${asSentence(why)} Nothing on this screen was changed.`}</p>}</ReadFailure>
          <div>
            <Button
              size="row"
              variant="secondary"
              disabled={offline}
              onClick={() => {
                retried.current = true;
                refetchUsage();
              }}
              data-testid={IDS.retry}
            >
              Try again
            </Button>
          </div>
        </div>
      );
    } else if (isDown(read.latest) || reach.shellBand || (read.latest === undefined && connectionDown)) {
      content = (
        <div className="budget-empty" data-testid={IDS.unknown}>
          <h2 className="budget-title">Status unknown</h2>
          <p>Studio can't tell what was used until the kernel answers.</p>
        </div>
      );
    } else content = <Skeleton testId={IDS.loading} what="usage" />;
  } else if (empty) {
    content = (
      <div className="budget-empty" data-testid={IDS.empty}>
        <h2 className="budget-title">No tokens used yet.</h2>
        <p>
          Usage appears here once a session ends: tokens per day, per agent and per playbook, against the limits you set. Limits are in tokens and sessions at once, never dollars. Set an agent's in Team
          and a playbook's in Automations.
        </p>
        <Button
          variant="primary"
          onClick={() => {
            window.location.hash = CHAT_HASH;
          }}
          data-testid={IDS.emptyAsk}
        >
          Ask Wright
        </Button>
      </div>
    );
  } else {
    const days = daySeries(usage.rows, nowDate);
    const today = days[0];
    const waiting = waitingAgents(usage).map((l) => ({ id: l.id, name: agentName(l.id, roster), used: count(l.tokens_today), limit: l.tokens_per_day ?? 0 }));
    content = (
      <>
        {waiting.length === 0 ? null : (
          <div className="budget-band" role="status" data-testid={IDS.band}>
            <WarnGlyph />
            <span>{bandText(waiting)}</span>
            <Button
              size="row"
              variant="ghost"
              onClick={() => {
                window.location.hash = TEAM_HASH;
              }}
              data-testid={IDS.openTeam}
            >
              Open Team
            </Button>
          </div>
        )}
        {failed === undefined ? null : (
          <ReadFailure latest={failed} step={READ}>
            {(why) => (
              <p className="budget-notice" data-tone="danger" role="alert" data-testid={IDS.notice}>
                {`Couldn't refresh the usage: ${why}. What is shown is the last read.`}
              </p>
            )}
          </ReadFailure>
        )}
        <div className="budget-content">
          <div className="budget-scroll">
            <div className="budget-pad">
              {/* D327: a number that was reached, and a better one. */}
              <LimitMessages api={api} refreshKey={usage} />
              {/* D161: the kernel's open usage alerts, first: they are what may need the owner now. */}
              <UnusualUse api={api} refreshKey={usage} />
              <DayTable days={days} />
              {usage.start_reasons === undefined ? null : <ReasonTable windows={usage.start_reasons} />}
              <AgentTable limits={agentLimits(usage)} roster={roster} />
              <PlaybookTable limits={playbookLimits(usage)} playbooks={playbooks} roster={roster} />
              <Latest rows={auditRows(latestView.shown?.page, playbooks, roster, nowDate).slice(0, LATEST_COUNT)} loading={latestView.shown === undefined} failed={latestView.latest === undefined || latestView.latest.kind === "ok" ? undefined : latestView.latest} onRetry={refetchLatest} offline={offline} now={nowDate} onOpen={() => openAudit()} />
            </div>
          </div>
          <Inspector
            cap={usage.cap_state}
            statusCap={status?.cap_state}
            todayTokens={today?.counted ?? 0}
            todayCost={today?.cost ?? null}
            todayCacheReads={today?.cacheReads ?? 0}
            lastKnown={offline}
            now={nowDate}
            onReadNow={readCapNow}
            reads={capReads}
          />
        </div>
      </>
    );
  }

  const showTools = view === "overview" && shown && !empty;
  return (
    <div className="budget" ref={root} tabIndex={-1} data-testid={IDS.screen} data-offline={offline ? "true" : undefined} data-view={view} onKeyDown={onKeyDown}>
      {offline && !reach.shellBand ? <KernelBand testId={IDS.kernelBand} /> : null}
      {view === "overview" ? (
        <div className="budget-tbar">
          <span className="budget-spacer" />
          {showTools ? (
            <Button size="row" variant="secondary" icon={<HistoryGlyph />} disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={() => openAudit()} data-opener="toolbar" data-testid={IDS.auditButton}>
              Audit log
            </Button>
          ) : null}
        </div>
      ) : null}
      {content}
    </div>
  );
}
