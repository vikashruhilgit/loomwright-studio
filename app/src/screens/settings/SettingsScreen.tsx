// Settings (phase 7 item 08), built to the approved mockup (`docs/design/mockups/gui-v2.html`,
// `settingsScreen`): the AI providers page (`./AiProviders.tsx`, D201: who pays for each AI, with Claude's account inside
// Claude's row), the kernel's data location, notifier and Loomwright
// install, and the app's own preferences (launch at login, notifications, theme). Phase 8 item 17c adds Threads
// (`./ThreadsSection.tsx`, `docs/design/mockups/chat-threads.html`): each agent's size hint, read-only. Phase 8 item 18c
// adds Workspaces below it (`./WorkspacesSection.tsx`, `docs/design/mockups/charter-card.html`): the kernel's saved repo
// folders, with Add folder… (the bridge's folder picker, not a text input) and remove with Undo, disabled while offline.
// wa-c adds "Wright's tools" between Kernel and This app (`WrightToolsSection`, words in `./tool-policy.ts`): the proposed
// tools Wright's `config/agents/wright.json` list lacks, read-only, with the file named as plain text (no link, no Copy)
// unless the kernel will add them itself (`upgrade_pending`). D51 adds Away after Workspaces (`./AwaySection.tsx`): the
// owner's off-by-default away setting, with its pause time and Keep running while an ask is pending.
//
// Data. `GET /settings` is read here, on mount and again when an `auth_*` or `loomwright_*`
// event arrives on the live feed (`./model.ts` lists the kinds; throttled to one read per
// `REFETCH_THROTTLE_MS`). The screen holds the contract's known fields only (`parseSettings`),
// so a body's extra field is never shown or kept, and it edits no shared store file. A refetch
// keeps the rows on screen until the answer lands (no skeleton, fixed rows), so a live update
// moves nothing already shown. A status 0 answer is "kernel unreachable", never "nothing to
// show": the screen keeps its last data and disables Reveal; the shell draws the shared band above
// it and "last known" in the title bar (`./SettingsSubtitle.tsx`). The last `ok` view outlives the
// screen (`./lastKnown.ts`), so going away and back while the kernel is down shows it again, not
// "Status unknown".
//
// The app's own preferences are the main process's (`window.api.prefs`), not the kernel's: they
// work while the kernel is down. Launch at login shows what the OS reports on every read; a
// "needs approval" or refused state is said as it is. The theme is applied by the main process
// (`nativeTheme.themeSource`), so the tokens re-theme at once with no reload.
//
// There is no sign-in control on this screen (invariants 6 and 7). The inputs are the API key field (D42) and Away's two
// whole-number fields, shown once the owner turns it on.
// Keys. Everything is reachable by Tab, Enter and Space; the ⌘K commands call the same handlers.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { StudioBridge, ThemePreference } from "../../api/contract";
import { commandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Button } from "../../components/Button/Button";
import { useHomeDir } from "../../shell/useHomeDir";
import { useLiveStore } from "../../store/react";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, isDown, untold } from "../../components/Failure/ReadFailure";
import { type Failure, type ReadStep, asSentence } from "../../components/Failure/failure-model";
import { menubarActions } from "../menubar/MenubarHost";
import { useFeedRefetch } from "../schedules/useSchedule";
import { AiProvidersPane } from "./AiProviders";
import { KernelSection } from "./AuthSection";
import { AwaySection } from "./AwaySection";
import { SETTINGS_OWNER, settingsCommands } from "./commands";
import {
  LOGIN_DESCRIPTION,
  NOTIFICATIONS_DESCRIPTION,
  SETTINGS_TEST_IDS as IDS,
  bandOf,
  loginNote,
  newestSettingsEventId,
  themeDescription,
} from "./model";
import { KernelUpdateRow } from "../../shell/KernelUpdate";
import { StuckSection } from "../health/StuckSection";
import { PowerSection } from "../power/PowerSection";
import { FenceSection } from "./FenceSection";
import { BrowserSection } from "./BrowserSection";
import { LookSection } from "./LookSection";
import { MicrophoneSection } from "./MicrophoneSection";
import { Skeleton, Switch, WarnGlyph } from "./parts";
import { TalkLimitsSection } from "./TalkLimitsSection";
import { TalkPhrasesSection } from "./TalkPhrasesSection";
import { FloatingSection } from "./FloatingSection";
import { TalkToneSection } from "./TalkToneSection";
import { VoiceApprovalSection } from "./VoiceApprovalSection";
import { TalkNotYet, TalkSection } from "./TalkSection";
import { ThreadsSection } from "./ThreadsSection";
import { WrightAccessSection } from "./WrightAccessSection";
import { MISSING_TOOLS_HEADING, WRIGHT_SETTINGS_FILE, type WrightToolsView, missingToolWords, toolPolicyStatusText, wrightToolsSummary } from "./tool-policy";
import { prefFailureToast } from "./prefs-failure";
import { useNotificationsSwitch, useSettingsRead, usePreferences } from "./useSettings";
import { UsageWindowSection } from "./UsageWindowSection";
import { WorkspacesSection } from "./WorkspacesSection";
import "./settings.css";
import { platform } from "../../platform/platform";
import { WORDS } from "../../platform/words";

const SETTINGS_PANES = [
  ["ai-providers", "AI providers"],
  ["mac", `This ${WORDS.computer}`],
  ["talk", "Talk"],
  ["kernel", "Kernel"],
  ["threads", "Threads"],
  ["workspaces", "Workspaces"],
  ["away", "Away"],
] as const;

type SettingsPane = (typeof SETTINGS_PANES)[number][0];

/** `#/settings/<pane>` selects that pane. A bare `#/settings`, and the old `#/settings/account`, open AI providers (D201). */
export function settingsPaneFromHash(hash: string): SettingsPane {
  const id = /^#\/settings\/(ai-providers|mac|talk|kernel|threads|workspaces|away)(?:$|[/?#])/.exec(hash)?.[1];
  return SETTINGS_PANES.some((pane) => pane[0] === id) ? (id as SettingsPane) : "ai-providers";
}

function useSettingsPane(): { readonly pane: SettingsPane; readonly choose: (id: SettingsPane) => void } {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const choose = (id: SettingsPane): void => {
    const next = `#/settings/${id}`;
    if (window.location.hash !== next) window.location.hash = next;
    setHash(next);
  };
  return { pane: settingsPaneFromHash(hash), choose };
}

const THEMES: readonly { readonly theme: ThemePreference; readonly label: string; readonly testId: string }[] = [
  { theme: "system", label: "System", testId: IDS.themeSystem },
  { theme: "light", label: "Light", testId: IDS.themeLight },
  { theme: "dark", label: "Dark", testId: IDS.themeDark },
];

const READ: ReadStep = { action: "Read the settings", request: "GET /settings" };

export interface SettingsScreenProps {
  readonly api: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

/** A change of this row that didn't stick. */
function NotSaved({ failure }: { readonly failure: Failure | undefined }) {
  return failure === undefined ? null : (
    <FailureLine report={failure.report}>
      <span className="settings-cap" data-tone="danger" role="alert" data-testid={IDS.notSaved}>
        {failure.text}
      </span>
    </FailureLine>
  );
}

/** A change made from the palette, where the row may not be in sight. */
async function said(change: Promise<Failure | undefined>): Promise<void> {
  const failure = await change;
  if (failure !== undefined) menubarActions.toast(prefFailureToast(failure));
}

export function SettingsScreen({ api, registry = commandRegistry }: SettingsScreenProps) {
  const { connection, eventLog } = useLiveStore(api);
  const { read, refetch } = useSettingsRead(api);
  const preferences = usePreferences(api);
  const home = useHomeDir(api);
  const [revealFailed, setRevealFailed] = useState(false);

  const connectionDown = connection.state === "reconnecting" || connection.state === "unreachable" || connection.state === "not_installed";
  const latest = read.latest;
  const offline = connectionDown || isDown(latest);
  const view = read.lastOk;
  const failed = untold(latest);

  // A live event refetches the view; the feed's own baseline at mount is not one.
  useFeedRefetch(newestSettingsEventId(eventLog), refetch);

  // "It may be restarting; this window reconnects on its own": once the feed is live again, ask again.
  const live = connection.state === "live";
  const unanswered = latest?.kind === "unreachable" || latest?.kind === "failed";
  useEffect(() => {
    if (live && unanswered) refetch();
  }, [live, unanswered, refetch]);

  const { prefs, change, reveal: revealFolder } = preferences;
  const notifications = useNotificationsSwitch(api, view?.notificationsOn, refetch);
  const prefsReady = preferences.available && prefs !== undefined;
  const reveal = useCallback(async () => {
    if (offline) return;
    setRevealFailed(!(await revealFolder()));
  }, [offline, revealFolder]);

  // Palette commands: registered while mounted, read through a ref so a handler is never stale. The two toggles'
  // titles name the action they would take, so the screen registers again when a switch changes.
  const state = useRef({ offline, prefsReady, prefs, reveal, change, notifications });
  state.current = { offline, prefsReady, prefs, reveal, change, notifications };
  const loginOn = prefs?.launchAtLogin.enabled;
  const notificationsOn = notifications.on;
  useEffect(
    () =>
      registry.register(
        SETTINGS_OWNER,
        settingsCommands(
          () => ({ offline: state.current.offline, prefsReady: state.current.prefsReady, notificationsReady: state.current.notifications.on !== undefined }),
          () => ({
            setTheme: (theme) => said(state.current.change("theme", { theme })),
            reveal: () => state.current.reveal(),
            toggleLogin: () => said(state.current.change("login", { launchAtLogin: state.current.prefs?.launchAtLogin.enabled !== true })),
            toggleNotifications: () => said(state.current.notifications.set(state.current.notifications.on !== true)),
          }),
          { launchAtLogin: loginOn, notifications: notificationsOn },
        ),
      ),
    [registry, loginOn, notificationsOn],
  );

  const now = new Date();
  const band = view === undefined ? undefined : bandOf(view, now);
  const { pane, choose } = useSettingsPane();
  const show = (id: SettingsPane): boolean => pane === id;

  // What the auth section draws while it holds no view.
  let placeholder: ReactNode;
  if (failed !== undefined) {
    placeholder = (
      <div className="settings-fail" role="alert" data-testid={IDS.error}>
        <div className="settings-fail-head">
          <WarnGlyph />
          <h3 className="settings-title">Couldn't load how Claude is paid for</h3>
        </div>
        <ReadFailure latest={failed} step={READ}>{(why) => <p data-testid={IDS.errorDetail}>{`${asSentence(why)} Nothing on this screen was changed.`}</p>}</ReadFailure>
        <div>
          <Button size="row" variant="secondary" disabled={offline} onClick={refetch} data-testid={IDS.retry}>
            Try again
          </Button>
        </div>
      </div>
    );
  } else if (isDown(latest) || (latest === undefined && connectionDown)) {
    placeholder = (
      <div className="settings-unknown" data-testid={IDS.unknown}>
        <h3 className="settings-title">Status unknown</h3>
        <p>Studio can't tell how Claude is paid for until the kernel answers.</p>
      </div>
    );
  } else placeholder = <Skeleton testId={IDS.loading} what="how Claude is paid for" rows={2} />;

  const showKernelSection = view !== undefined;
  const showKernelSkeleton = view === undefined && failed === undefined && !(isDown(latest) || (latest === undefined && connectionDown));

  const login = prefs?.launchAtLogin;
  const note = login === undefined ? undefined : loginNote(login, preferences.loginRefused);
  const unavailable = !preferences.available || (prefs === undefined && preferences.failed);
  const controlsOff = !prefsReady;

  return (
    <div className="settings" data-testid={IDS.screen} data-offline={offline ? "true" : undefined}>
      {band === undefined ? null : (
        <div className="settings-band" data-tone={band.tone} role={band.role} data-testid={IDS.band}>
          <WarnGlyph />
          <span>{band.text}</span>
        </div>
      )}
      {view !== undefined && failed !== undefined ? (
        <ReadFailure latest={failed} step={READ}>
          {(why) => (
            <p className="settings-notice" data-tone="danger" role="alert" data-testid={IDS.notice}>
              {`Couldn't refresh the settings: ${why}. What is shown is the last read.`}
            </p>
          )}
        </ReadFailure>
      ) : null}
      <nav className="settings-nav" aria-label="Settings">
        {SETTINGS_PANES.map(([id, label]) => (
          <button key={id} type="button" aria-current={pane === id ? "page" : undefined} onClick={() => choose(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="settings-pad">
        <div hidden={!show("ai-providers")}>
          <AiProvidersPane api={api} view={view} placeholder={placeholder} now={now} offline={offline} active={show("ai-providers")} onChanged={refetch} />
        </div>
        <div hidden={!show("kernel")}>
        {showKernelSection ? (
          <KernelSection view={view} home={home} offline={offline} canReveal={preferences.available} onReveal={() => void reveal()} revealFailed={revealFailed} />
        ) : showKernelSkeleton ? (
          <section className="settings-blk" aria-labelledby="settings-h-kern">
            <div className="settings-sech">
              <h2 className="settings-label" id="settings-h-kern">
                Kernel
              </h2>
            </div>
            <Skeleton testId={`${IDS.loading}-kernel`} what="the kernel" rows={1} />
          </section>
        ) : null}
        {view?.wrightTools !== undefined && view.wrightTools !== null ? <WrightToolsSection tools={view.wrightTools} /> : null}
        {view === undefined ? null : <WrightAccessSection api={api} offline={offline} />}
        {view === undefined ? null : <FenceSection api={api} offline={offline} />}
        </div>

        <div hidden={!show("mac")}>
        <section className="settings-blk" aria-labelledby="settings-h-app" data-testid={IDS.app}>
          <div className="settings-sech">
            <h2 className="settings-label" id="settings-h-app">
              This app
            </h2>
          </div>
          {unavailable ? (
            <p className="settings-notice" data-tone={preferences.available ? "danger" : "neutral"} role={preferences.available ? "alert" : undefined} data-testid={preferences.available ? IDS.prefsError : IDS.prefsUnavailable}>
              {preferences.available ? "Couldn't read this app's settings." : "This window has no access to the app's own settings."}
            </p>
          ) : null}
          <ul className="settings-box" aria-label="This app">
            <li>
              <span className="settings-ttext">
                <b>Launch at login</b>
                <FailureLine report={preferences.loginRefused ? preferences.failures.login?.report : undefined}>
                  <span className="settings-cap" data-tone={note === undefined ? undefined : "attention"} data-testid={IDS.loginNote}>
                    {note ?? LOGIN_DESCRIPTION}
                  </span>
                </FailureLine>
                {preferences.loginRefused ? null : <NotSaved failure={preferences.failures.login} />}
              </span>
              <Switch
                checked={login?.enabled === true}
                label={`Launch at login is ${login?.enabled === true ? "on" : "off"}`}
                busy={preferences.busy.has("login")}
                disabled={controlsOff}
                testId={IDS.login}
                onToggle={() => void change("login", { launchAtLogin: login?.enabled !== true })}
              />
            </li>
            <li>
              <span className="settings-ttext">
                <b>Notifications</b>
                <span className="settings-cap">{NOTIFICATIONS_DESCRIPTION}</span>
                <NotSaved failure={notifications.failure} />
              </span>
              <Switch
                checked={notifications.on === true}
                label={`Notifications is ${notifications.on === true ? "on" : "off"}`}
                busy={notifications.busy}
                disabled={offline || notifications.on === undefined}
                testId={IDS.notifications}
                onToggle={() => void notifications.set(notifications.on !== true)}
              />
            </li>
            <li>
              <span className="settings-ttext">
                <b id="settings-theme-label">Theme</b>
                <span className="settings-cap">{themeDescription(prefs?.theme)}</span>
                <NotSaved failure={preferences.failures.theme} />
              </span>
              <span className="settings-chips" role="group" aria-labelledby="settings-theme-label" data-testid={IDS.themeGroup}>
                {THEMES.map(({ theme, label, testId }) => (
                  <button
                    key={theme}
                    type="button"
                    className="settings-chip"
                    aria-pressed={prefs?.theme === theme}
                    aria-busy={preferences.busy.has("theme") ? "true" : undefined}
                    disabled={controlsOff}
                    data-testid={testId}
                    onClick={() => void change("theme", { theme })}
                  >
                    {label}
                  </button>
                ))}
              </span>
            </li>
            <KernelUpdateRow api={api} />
          </ul>
        </section>
        <BrowserSection api={api} preferences={preferences} />
        <PowerSection api={api} offline={offline} active={show("mac")} />
        <StuckSection api={api} offline={offline} active={show("mac")} />
        <UsageWindowSection api={api} offline={offline} active={show("mac")} />
        </div>
        <div hidden={!show("talk")}>
          {platform() === "windows" ? (
            <TalkNotYet />
          ) : (
            <>
              <TalkSection api={api} active={show("talk")} />
              <TalkToneSection api={api} active={show("talk")} />
              <FloatingSection api={api} active={show("talk")} />
              <TalkPhrasesSection api={api} active={show("talk")} />
              <TalkLimitsSection api={api} active={show("talk")} />
              <VoiceApprovalSection api={api} active={show("talk")} />
              <MicrophoneSection api={api} active={show("talk")} />
            </>
          )}
          <LookSection api={api} />
        </div>
        {/* Last, so its rows landing after the reads above move nothing already shown. */}
        <div hidden={!show("threads")}><ThreadsSection api={api} offline={offline} /></div>
        <div hidden={!show("workspaces")}><WorkspacesSection api={api} offline={offline} /></div>
        <div hidden={!show("away")}><AwaySection api={api} offline={offline} /></div>
      </div>
    </div>
  );
}

/**
 * wa-c's "Wright's tools": the file's tool policy status, a sentence, and, only when the list lacks a proposed tool, a
 * list of each in plain words (its purpose line and job label, or its name when the catalogue has no entry) with the
 * file to add it in, unless the kernel will add them itself (`upgradePending`). Every value is already inert
 * (`wrightToolsOf`) and renders as a React text child.
 */
export function WrightToolsSection({ tools }: { readonly tools: WrightToolsView }) {
  return (
    <section className="settings-blk" aria-labelledby="settings-h-wright-tools" data-testid={IDS.wrightTools}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-wright-tools">
          Wright's tools
        </h2>
        <span className="settings-cap" data-testid={IDS.wrightToolsStatus}>
          {toolPolicyStatusText(tools.status)}
        </span>
      </div>
      <p className="settings-text" data-testid={IDS.wrightToolsSummary}>
        {wrightToolsSummary(tools)}
      </p>
      {tools.missing.length === 0 ? null : (
        <>
          <h3 className="settings-title" id="settings-h-wright-tools-missing" data-testid={IDS.wrightToolsListHead}>
            {MISSING_TOOLS_HEADING}
          </h3>
          <ul className="settings-box" aria-labelledby="settings-h-wright-tools-missing" data-testid={IDS.wrightToolsList}>
            {tools.missing.map((tool, i) => {
              const words = missingToolWords(tool);
              return (
                <li key={`${i}-${tool.name}`} data-testid={IDS.wrightToolsItem}>
                  <span className="settings-ttext">
                    <b>{words.line}</b>
                    {words.job === undefined && words.name === undefined ? null : (
                      <span className="settings-cap">
                        {words.job ?? null}
                        {words.job !== undefined && words.name !== undefined ? " · " : null}
                        {words.name === undefined ? null : <span className="settings-mono">{words.name}</span>}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          {/* The kernel adds them itself when the upgrade is pending (the summary says so): no file to edit then. */}
          {tools.upgradePending ? null : (
            <p className="settings-cap" data-testid={IDS.wrightToolsFile}>
              Studio doesn't change the list. To give Wright one of these, add its name to <span className="settings-mono">allowedTools</span> in{" "}
              <span className="settings-mono">{WRIGHT_SETTINGS_FILE}</span> in the kernel's data folder.
            </p>
          )}
        </>
      )}
    </section>
  );
}
