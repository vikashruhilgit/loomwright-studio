// The window's bottom bar, from the cockpit mockup: icons only, each one's words on hover.
// First the sidebar's fold button and Wright, who starts a talk and holds it (`TalkView.tsx`), then a divider.
// Next is System health (D70): a button that opens its page, whose words are the kernel word and the
// machine's numbers ("System health · working · load 44/12, swap 2.8 GB"). No threshold ships, so its colour is the
// kernel word's only, never a judgement of the numbers. The kernel word stays a status ("Kernel: idle") beside it.
// The kernel word stays the status name ("Kernel: idle"). Dollars, when a usage read has them,
// are today's estimate and this calendar month so far, always "at API rates" (D24), never a limit; D143 puts both on
// one icon. The month is the day of the month (1–31), inside the kernel's 1–90 day ceiling. The budget
// screen keeps its own 7-day read. D143: each budget icon opens its own section of the budget page.
// D230: while a task works in Studio's browser, a globe says so in words, with Stop.
// D310: between the bar's icons is the talk, while one is on and it isn't in a row of its own. When not everything fits, the four
// budget icons are one button with a menu (`DockBudget.tsx`).
// D222: the cup beside Pause all is keep awake (`screens/power/KeepAwakeCup.tsx`).
import { useEffect } from "react";
import type { ReactNode } from "react";
import type { BudgetUsageCapState, StatusBody, StudioBridge, ThemePreference } from "../api/contract";
import { formatEstimate } from "../components/formatEstimate";
import { Glyph } from "../components/Glyph";
import { actionEnabled, menubarActions } from "../screens/menubar/MenubarHost";
import { daySeries, newestUsageEventId, unusualBadge, utilizationPercent } from "../screens/budget/model";
import { isStale, splitAccounts } from "../screens/budget/cap";
import { prefFailureToast } from "../screens/settings/prefs-failure";
import { usePreferences } from "../screens/settings/useSettings";
import { useFeedRefetch, useUsageRead } from "../screens/budget/useUsage";
import { useLiveStore, useResource } from "../store/react";
import { DockSign } from "../screens/browser/DockSign";
import { KeepAwakeCup } from "../screens/power/KeepAwakeCup";
import { newestKeepAwakeEventId } from "../screens/power/model";
import { dockHealthTip } from "../screens/health/model";
import { useHealthSummary } from "../screens/health/useHealthSummary";
import { requestPalette } from "./palette-event";
import { kernelWord } from "./Sidebar";
import type { KernelWord } from "./Sidebar";
import { DockButton } from "./DockButton";
import { DockBudget } from "./DockBudget";
import type { BudgetItem } from "./DockBudget";
import { TalkStrip, WrightButton, talkOf } from "./TalkView";
import { useFloating } from "./floating-link";
import { reportMachineLoad } from "../components/Loader/motion";
import { showKeys } from "../platform/keys";

const THEME_ORDER: readonly ThemePreference[] = ["system", "light", "dark"];
const TOKEN_FORMAT = new Intl.NumberFormat("en-US");

const HEALTH_STATE: Readonly<Record<KernelWord, string>> = {
  idle: "idle",
  working: "working",
  paused: "paused",
  connecting: "idle",
  "kernel unreachable": "failed",
  "kernel error": "failed",
};

function tokensToday(status: StatusBody | undefined): number | undefined {
  if (status === undefined) return undefined;
  return status.tokens_today.agents.reduce((sum, agent) => sum + (Number.isFinite(agent.counted_tokens) ? agent.counted_tokens : 0), 0);
}

/**
 * D143: the in-use account's weekly window, from the usage read when there is one: "Weekly limit · 54% · resets Mon".
 * Accounts not in use and ended windows are left out. Without a usage read, the live status as before: no recorded cap
 * reads as none, a rejected limit is the cap, anything else is in use.
 */
export function weeklyLimitTip(status: StatusBody | undefined, cap?: BudgetUsageCapState, now: Date = new Date()): string {
  const weekly = cap === undefined ? undefined : liveWeekly(cap, now);
  if (weekly !== undefined) {
    const percent = utilizationPercent(weekly.utilization);
    const reset = weekly.resets_at === null ? null : resetDay(weekly.resets_at, now);
    return ["Weekly limit", weekly.status === "rejected" ? "at cap" : percent === null ? null : `${percent}%`, reset === null ? null : `resets ${reset}`].filter((p): p is string => p !== null).join(" · ");
  }
  if (status === undefined) return "Weekly limit";
  const limits = status.cap_state.flatMap((account) => account.limits);
  if (limits.length === 0) return "Weekly limit · None";
  return limits.some((limit) => limit.status === "rejected") ? "Weekly limit · at cap" : "Weekly limit · in use";
}

function liveWeekly(cap: BudgetUsageCapState, now: Date): { readonly utilization: number | null; readonly resets_at: string | null; readonly status: string | null } | undefined {
  for (const entry of splitAccounts(cap).live) {
    const row = entry.limits.find((w) => w.rate_limit_type === "seven_day" && !isStale(w, now));
    const listed = entry.windows?.list.find((w) => w.rate_limit_type === "seven_day" && !isStale(w, now));
    if (row !== undefined) return { utilization: row.utilization ?? listed?.utilization ?? null, resets_at: row.reset_source === "recheck" ? (listed?.resets_at ?? null) : row.resets_at, status: row.status };
    if (listed !== undefined) return listed;
  }
  return undefined;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The reset as a weekday, or "today"; null when it isn't a date. */
function resetDay(iso: string, now: Date): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return at.toDateString() === now.toDateString() ? "today" : (DAY_NAMES[at.getDay()] ?? null);
}

function themeLabel(theme: ThemePreference): string {
  return theme === "light" ? "Light" : theme === "dark" ? "Dark" : "System";
}

function themeIcon(theme: ThemePreference): ReactNode {
  // The rays stay clear of the disc. A disc with ticks on it is the old gear, and it matched Settings.
  if (theme === "light") {
    return (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v2.2M12 19.8V22M2 12h2.2M19.8 12H22M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M4.2 19.8l1.6-1.6M18.2 5.8 19.8 4.2" />
      </>
    );
  }
  if (theme === "dark") return <path d="M16 3.5A8.5 8.5 0 1 0 20.5 16 6.5 6.5 0 0 1 16 3.5z" />;
  return (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  );
}

/** Three knobs on three tracks. A gear at this size is another sun. */
const SETTINGS_ICON = (
  <>
    <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
    <path d="M1 14h6M9 8h6M17 16h6" />
  </>
);

/** A bow, a shaft, and two teeth. The old key's bow sat in the corner and read as another tick-circle. */
const API_KEY_ICON = (
  <>
    <circle cx="7.5" cy="15.5" r="5.5" />
    <path d="M21 2 11.4 11.6M15.5 7.5 18 10M18 5 20.5 7.5" />
  </>
);

/** Stacked coins. Today's API-rate mark was the light-theme sun. */
const API_RATES_ICON = (
  <>
    <ellipse cx="12" cy="6" rx="7" ry="3" />
    <path d="M5 6v5c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 11v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5" />
  </>
);

/** D161: a gauge with its needle far right: use running unusually high. */
const UNUSUAL_ICON = (
  <>
    <path d="M3.5 17a8.5 8.5 0 1 1 17 0" />
    <path d="m12 17 5-6" />
  </>
);

export interface DockProps {
  readonly api: StudioBridge;
  readonly onGo: (id: string) => void;
  /** The sidebar is an icon rail. */
  readonly folded?: boolean;
  readonly onToggleFold?: () => void;
}

export function Dock({ api, onGo, folded = false, onToggleFold }: DockProps) {
  const { connection, eventLog, status } = useLiveStore(api);
  const approvals = useResource("approvals", api);
  const now = new Date();
  const monthDays = now.getDate();
  const usage = useUsageRead(api, monthDays);
  // The bar is never unmounted, so it follows the feed: only the events that move its numbers, at most one read per
  // `LIVE_THROTTLE_MS`, and none while nothing changes.
  const refetchUsage = usage.refetch;
  useFeedRefetch(newestUsageEventId(eventLog), refetchUsage);
  // A read the kernel did not answer is asked again once the feed is live, as the budget screen does.
  const live = connection.state === "live";
  const usageUnanswered = usage.read.latest?.kind === "unreachable" || usage.read.latest?.kind === "failed";
  useEffect(() => {
    if (live && usageUnanswered) refetchUsage();
  }, [live, usageUnanswered, refetchUsage]);
  const preferences = usePreferences(api);
  const word = kernelWord(connection, status);
  const waiting = approvals?.data?.approvals.filter((item) => item.status === "pending").length ?? 0;
  // During a talk Studio says when something new waits (D310). The bar is always there, so it is told here.
  const cards = approvals?.data?.approvals;
  useEffect(() => {
    if (cards === undefined || api.talk === undefined) return;
    const answer = (payload: unknown): number | null => {
      const by = (payload as { readonly asked_session?: unknown } | null)?.asked_session;
      return typeof by === "number" ? by : null;
    };
    talkOf(api).waits(cards.filter((c) => c.status === "pending").map((c) => ({ id: c.id, session: c.requesting_session, answer: answer(c.payload) })));
  }, [api, cards]);
  useFloating(api, cards);
  const paused = status?.paused === true;
  const pauseAction = paused ? "unpause" : "pause-all";
  const theme = preferences.prefs?.theme ?? "system";
  const figures = usage.read.lastOk === undefined ? undefined : daySeries(usage.read.lastOk.rows, now, monthDays);
  const todayCost = figures?.[0]?.cost ?? null;
  const monthCost = figures === undefined ? null : figures.reduce<number | null>((sum, day) => (day.cost === null ? sum : (sum ?? 0) + day.cost), null);
  // One icon for both figures, each its own "≈$… at API rates" estimate (D24): "Spend · ≈$2.63 today at API rates · …".
  const todayEstimate = todayCost === null ? null : formatEstimate(todayCost, " today");
  const monthEstimate = monthCost === null ? null : formatEstimate(monthCost, " this month");
  const costTip = todayEstimate === null && monthEstimate === null ? "Spend at API rates" : ["Spend", todayEstimate, monthEstimate].filter((p): p is string => p !== null).join(" · ");
  // D161: no badge at rest; a count while unusual-use alerts are open, red while one names a running session.
  const unusual = unusualBadge(usage.read.lastOk?.alerts);
  // D327: Studio's quiet messages about token limits, in the same place.
  const messages = usage.read.lastOk?.limit_messages ?? 0;
  const open = (unusual?.count ?? 0) + messages;
  const limitTip = messages === 0 ? undefined : `Token limits · ${messages} ${messages === 1 ? "message" : "messages"}`;
  const goBudget = (section: "tokens" | "limits" | "spend" | "unusual" | "messages") => (): void => {
    window.location.hash = `#/budget/${section}`;
  };
  const tokenCount = tokensToday(status);
  const health = useHealthSummary(api, live);
  // The one machine reading the shell already makes also stills the loaders while this Mac is overloaded.
  useEffect(() => reportMachineLoad(health), [health]);

  const foldWords = folded ? "Expand sidebar" : "Collapse sidebar";

  const nextTheme = (): void => {
    if (preferences.prefs === undefined) return;
    const index = THEME_ORDER.indexOf(preferences.prefs.theme);
    const next = THEME_ORDER[(index < 0 ? 0 : index + 1) % THEME_ORDER.length] ?? "system";
    void preferences.change("theme", { theme: next }).then((failure) => {
      if (failure !== undefined) menubarActions.toast(prefFailureToast(failure));
    });
  };

  // The messages stand right above the unusual use, so with both open the first of them shows both.
  const budget: readonly BudgetItem[] = [
    { tip: tokenCount === undefined ? "Tokens today" : `Tokens today · ${TOKEN_FORMAT.format(tokenCount)}`, label: "Tokens today", onClick: goBudget("tokens"), icon: <><path d="M12 2 2 7l10 5 10-5-10-5Z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" /></> },
    { tip: weeklyLimitTip(status, usage.read.lastOk?.cap_state, now), label: "Weekly limit", onClick: goBudget("limits"), icon: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></> },
    { tip: costTip, label: "Spend at API rates", onClick: goBudget("spend"), icon: API_RATES_ICON },
    { tip: [unusual?.tip, limitTip].filter((t) => t !== undefined).join(" · ") || (usage.read.lastOk === undefined ? "Unusual use · not read yet" : "Unusual use · nothing open"), label: [unusual === undefined ? "Unusual use" : `Unusual use, ${unusual.count} open`, limitTip?.replace(" ·", ",")].filter((t) => t !== undefined).join("; "), onClick: goBudget(messages > 0 ? "messages" : "unusual"), badge: open === 0 ? undefined : open, badgeTone: unusual?.tone ?? (messages > 0 ? "attention" : undefined), icon: UNUSUAL_ICON },
  ];

  return (
    <footer className="dock" aria-label="Status, budget and account" data-testid="dock">
      <div className="dock-start">
        <button type="button" className="dock-btn dock-fold" aria-expanded={!folded} aria-label={foldWords} data-tip={foldWords} onClick={onToggleFold}>
          <Glyph className="dock-glyph">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M9 3v18M15 9l-3 3 3 3" />
          </Glyph>
        </button>
        {api.talk === undefined ? null : <WrightButton api={api} />}
      </div>
      <button type="button" className="dock-health" aria-label="System health" data-state={HEALTH_STATE[word]} data-tip={dockHealthTip(word, health)} onClick={() => onGo("health")}>
        <Glyph className="dock-glyph">
          <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
        </Glyph>
      </button>
      <span className="vh" role="status" aria-label={`Kernel: ${word}`}>
        {word}
      </span>
      <div className="dock-group" role="group" aria-label="Quick actions">
        <DockButton tip={waiting > 0 ? `Approvals, ${waiting} waiting` : "Approvals"} label="Approvals" onClick={() => onGo("approvals")} badge={waiting > 0 ? waiting : undefined} icon={<path d="M4 6h16M4 12h10M4 18h7" />} />
        <DockButton
          tip={paused ? "Unpause" : "Pause all"}
          label={paused ? "Unpause" : "Pause all"}
          disabled={!actionEnabled(status, pauseAction)}
          onClick={() => void menubarActions.run(api, pauseAction)}
          icon={<path d="M8 5v14M16 5v14" />}
        />
        <KeepAwakeCup api={api} live={live} eventId={newestKeepAwakeEventId(eventLog)} beat={health} />
        <DockButton tip={`Command palette  ${showKeys("⌘K")}`} label="Command palette" onClick={requestPalette} icon={<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>} />
      </div>
      <DockBudget items={budget} />
      <DockSign api={api} />
      {api.talk === undefined ? null : <TalkStrip api={api} place="bar" />}
      <div className="dock-end">
        <DockButton tip={`Theme · ${themeLabel(theme)}`} label={`Theme · ${themeLabel(theme)}`} disabled={preferences.prefs === undefined} onClick={nextTheme} icon={themeIcon(theme)} />
        <DockButton tip="API key" label="API key" onClick={() => { window.location.hash = "#/settings/ai-providers"; }} icon={API_KEY_ICON} />
        <DockButton tip="Settings" label="Settings" onClick={() => { window.location.hash = "#/settings/mac"; }} icon={SETTINGS_ICON} />
      </div>
    </footer>
  );
}
