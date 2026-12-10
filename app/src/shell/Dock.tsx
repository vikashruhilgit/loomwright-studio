// The window's bottom bar, from the cockpit mockup: icons only, each one's words on hover.
// The first icon is System health (D70): a button that opens its page, whose words are the kernel word and the
// machine's numbers ("System health · working · load 44/12, swap 2.8 GB"). No threshold ships, so its colour is the
// kernel word's only, never a judgement of the numbers. The kernel word stays a status ("Kernel: idle") beside it.
// The kernel word stays the status name ("Kernel: idle"). Dollars, when a usage read has them,
// are today's estimate and this calendar month so far, always "at API rates" (D24), never a limit.
// The month is the day of the month (1–31), inside the kernel's 1–90 day ceiling. The budget
// screen keeps its own 7-day read.
import type { ReactNode } from "react";
import type { StatusBody, StudioBridge, ThemePreference } from "../api/contract";
import { formatEstimate } from "../components/formatEstimate";
import { Glyph } from "../components/Glyph";
import { actionEnabled, menubarActions } from "../screens/menubar/MenubarHost";
import { daySeries } from "../screens/budget/model";
import { usePreferences } from "../screens/settings/useSettings";
import { useUsageRead } from "../screens/budget/useUsage";
import { useLiveStore, useResource } from "../store/react";
import { dockHealthTip } from "../screens/health/model";
import { useHealthSummary } from "../screens/health/useHealthSummary";
import { requestPalette } from "./palette-event";
import { kernelWord } from "./Sidebar";
import type { KernelWord } from "./Sidebar";

const THEME_ORDER: readonly ThemePreference[] = ["system", "light", "dark"];
const TOKEN_FORMAT = new Intl.NumberFormat("en-US");

const HEALTH_STATE: Readonly<Record<KernelWord, string>> = {
  idle: "idle",
  working: "working",
  paused: "paused",
  connecting: "idle",
  "kernel unreachable": "failed",
};

function tokensToday(status: StatusBody | undefined): number | undefined {
  if (status === undefined) return undefined;
  return status.tokens_today.agents.reduce((sum, agent) => sum + (Number.isFinite(agent.counted_tokens) ? agent.counted_tokens : 0), 0);
}

/** No recorded subscription cap reads as none. A rejected limit is the cap. Anything else is in use. */
export function weeklyLimitTip(status: StatusBody | undefined): string {
  if (status === undefined) return "Weekly limit";
  const limits = status.cap_state.flatMap((account) => account.limits);
  if (limits.length === 0) return "Weekly limit · None";
  return limits.some((limit) => limit.status === "rejected") ? "Weekly limit · at cap" : "Weekly limit · in use";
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

export interface DockProps {
  readonly api: StudioBridge;
  readonly onGo: (id: string) => void;
}

export function Dock({ api, onGo }: DockProps) {
  const { connection, status } = useLiveStore(api);
  const approvals = useResource("approvals", api);
  const now = new Date();
  const monthDays = now.getDate();
  const usage = useUsageRead(api, monthDays);
  const preferences = usePreferences(api);
  const word = kernelWord(connection, status);
  const waiting = approvals?.data?.approvals.filter((item) => item.status === "pending").length ?? 0;
  const paused = status?.paused === true;
  const pauseAction = paused ? "unpause" : "pause-all";
  const theme = preferences.prefs?.theme ?? "system";
  const figures = usage.read.lastOk === undefined ? undefined : daySeries(usage.read.lastOk.rows, now, monthDays);
  const todayCost = figures?.[0]?.cost ?? null;
  const monthCost = figures === undefined ? null : figures.reduce<number | null>((sum, day) => (day.cost === null ? sum : (sum ?? 0) + day.cost), null);
  const todayEstimate = todayCost === null ? null : formatEstimate(todayCost);
  const monthEstimate = monthCost === null ? null : formatEstimate(monthCost);
  const tokenCount = tokensToday(status);
  const health = useHealthSummary(api, connection.state === "live");

  const nextTheme = (): void => {
    if (preferences.prefs === undefined) return;
    const index = THEME_ORDER.indexOf(preferences.prefs.theme);
    const next = THEME_ORDER[(index < 0 ? 0 : index + 1) % THEME_ORDER.length] ?? "system";
    void preferences.change("theme", { theme: next });
  };

  return (
    <footer className="dock" aria-label="Status, budget and account" data-testid="dock">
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
        <DockButton tip="Command palette  ⌘K" label="Command palette" onClick={requestPalette} icon={<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>} />
      </div>
      <div className="dock-group" role="group" aria-label="Budget">
        <DockButton tip={tokenCount === undefined ? "Tokens today" : `Tokens today · ${TOKEN_FORMAT.format(tokenCount)}`} label="Tokens today" onClick={() => onGo("budget")} icon={<><path d="M12 2 2 7l10 5 10-5-10-5Z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" /></>} />
        <DockButton tip={weeklyLimitTip(status)} label="Weekly limit" onClick={() => onGo("budget")} icon={<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>} />
        <DockButton tip={todayEstimate === null ? "API rates today" : `API rates today · ${todayEstimate}`} label="API rates today" onClick={() => onGo("budget")} icon={API_RATES_ICON} />
        <DockButton tip={monthEstimate === null ? "API rates this month" : `API rates this month · ${monthEstimate}`} label="API rates this month" onClick={() => onGo("budget")} icon={<path d="M4 20V10M10 20V4M16 20v-6M22 20H2" />} />
      </div>
      <div className="dock-end">
        <DockButton tip={`Theme · ${themeLabel(theme)}`} label={`Theme · ${themeLabel(theme)}`} disabled={preferences.prefs === undefined} onClick={nextTheme} icon={themeIcon(theme)} />
        <DockButton tip="API key" label="API key" onClick={() => { window.location.hash = "#/settings/account"; }} icon={API_KEY_ICON} />
        <DockButton tip="Settings" label="Settings" onClick={() => { window.location.hash = "#/settings/mac"; }} icon={SETTINGS_ICON} />
      </div>
    </footer>
  );
}

function DockButton({ tip, label, disabled, onClick, icon, badge }: { readonly tip: string; readonly label: string; readonly disabled?: boolean; readonly onClick: () => void; readonly icon: ReactNode; readonly badge?: number }) {
  return (
    <button type="button" className={badge === undefined ? "dock-btn" : "dock-btn dock-btn-badge"} data-tip={tip} aria-label={label} disabled={disabled} onClick={onClick}>
      <Glyph className="dock-glyph">{icon}</Glyph>
      {badge === undefined ? null : <span className="dock-badge">{badge}</span>}
    </button>
  );
}
