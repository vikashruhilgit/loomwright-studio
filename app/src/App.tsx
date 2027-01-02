// The window's shell: the approved layout (DESIGN.md "What the mockups commit
// phase 5 to"): a `--sidebar-width` vibrancy sidebar (`shell/Sidebar.tsx`), a
// `--titlebar-height` title bar (`shell/Titlebar.tsx`), and the main column,
// routing to one screen per item. Screens are discovered from
// `src/screens/<id>/index.tsx`, so no item edits this file. `shell/KeyboardHost.tsx` mounts the ⌘ keys, the
// ⌘K palette and `?`, through this file's one `go`.
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { StudioBridge } from "./api/contract";
import { getBridge } from "./api/bridge";
import { commandRegistry } from "./commands/registry";
import type { CommandRegistry } from "./commands/registry";
import type { ScreenDefinition, ScreenModule } from "./screens/types";
import { Corner } from "./screens/browser/Corner";
import { MacSetup } from "./screens/mac-setup/MacSetup";
import { WindowsSetup } from "./screens/windows-setup/WindowsSetup";
import { KernelBand, NotInstalledState } from "./shell/KernelStates";
import { KernelUpdateBand } from "./shell/KernelUpdate";
import { KeyboardHost } from "./shell/KeyboardHost";
import { useKernelReach } from "./shell/last-known";
import { NavNotice, NavStatus, useNavigationInputs } from "./shell/NavBack";
import { navigation } from "./shell/navigation";
import { ScreenBoundary } from "./shell/ScreenBoundary";
import { ScreensContext } from "./shell/ScreensContext";
import { Dock } from "./shell/Dock";
import { Sidebar } from "./shell/Sidebar";
import { Titlebar } from "./shell/Titlebar";
import { TalkControl, TalkProblemPanel, TalkStrip } from "./shell/TalkView";
import { WrightOpens } from "./shell/WrightOpens";
import { useKernelConnection } from "./store/connection";
import { useLiveStore } from "./store/react";
import { LargeLoader } from "./components/Loader/Loader";

const modules = import.meta.glob<ScreenModule>("./screens/*/index.tsx", { eager: true });

/** Every screen, its sidebar entries in `nav.order`. */
export const SCREENS: readonly ScreenDefinition[] = Object.values(modules)
  .map((m) => m.screen)
  .sort((a, b) => (a.nav?.order ?? Number.MAX_SAFE_INTEGER) - (b.nav?.order ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id));

export const DEFAULT_SCREEN = "chat";

/** The screen a `#/<id>` hash names, or the default. */
export function screenForHash(hash: string): ScreenDefinition {
  const id = /^#\/([a-z][a-z0-9-]*)/.exec(hash)?.[1];
  return SCREENS.find((s) => s.id === id || (id !== undefined && s.formerly?.includes(id) === true)) ?? (SCREENS.find((s) => s.id === DEFAULT_SCREEN) as ScreenDefinition);
}

function useHashScreen(): { readonly current: ScreenDefinition; readonly hash: string } {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return { current: screenForHash(hash), hash };
}

function go(id: string): void {
  window.location.hash = `#/${id}`;
}

/** Each screen's sidebar entry is also a palette command (the "Screens" group). */
function useScreenCommands(registry: CommandRegistry): void {
  useEffect(
    () =>
      registry.register(
        "shell",
        SCREENS.filter((s) => s.nav !== undefined).flatMap((s) => [
          {
            id: `screens.${s.id}`,
            title: s.title,
            group: "Screens",
            ...(s.nav?.shortcut === undefined ? {} : { shortcut: s.nav.shortcut }),
            run: () => go(s.id),
          },
          ...(s.parts ?? []).map((part) => ({
            id: `screens.${s.id}.${part.id}`,
            title: part.title,
            group: "Screens",
            ...(part.shortcut === undefined ? {} : { shortcut: part.shortcut }),
            run: () => {
              window.location.hash = part.hash;
            },
          })),
        ]),
      ),
    [registry],
  );
}

/** The app's start gets this long before the large loader takes the page (the loaders' own 0.2 seconds). */
const START_GRACE_MS = 200;

/**
 * Whether Studio itself is still starting: the kernel has not answered once. The screen under it is already mounted, so
 * its reads run and nothing is slower; `.content[data-starting]` keeps it out of sight, skeletons included. Over at the
 * first answer, good or bad, or when the owner stops waiting, and never back: a kernel lost later is the red band's.
 */
function useStarting(api: StudioBridge, connecting: boolean): { readonly on: boolean; readonly stop: () => void } {
  const answered = useLiveStore(api).status !== undefined || !connecting;
  const [phase, setPhase] = useState<"grace" | "starting" | "over">("grace");
  useEffect(() => {
    if (answered) setPhase("over");
  }, [answered]);
  useEffect(() => {
    if (phase !== "grace") return undefined;
    const timer = setTimeout(() => setPhase("starting"), START_GRACE_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return { on: phase === "starting" && !answered, stop: () => setPhase("over") };
}

export interface AppProps {
  /** Defaults to `window.api`. */
  readonly api?: StudioBridge;
  /** Defaults to the app's one registry. */
  readonly registry?: CommandRegistry;
}

const SIDEBAR_FOLDED = "loomwright-studio.sidebar-folded";

export function App({ api, registry = commandRegistry }: AppProps) {
  const bridge = useMemo(() => api ?? getBridge(), [api]);
  return (
    <WindowsSetup api={bridge}>
      <MacSetup api={bridge}>
        <ScreenBoundary at="">
          <Studio bridge={bridge} registry={registry} />
        </ScreenBoundary>
      </MacSetup>
    </WindowsSetup>
  );
}

function Studio({ bridge, registry }: { readonly bridge: StudioBridge; readonly registry: CommandRegistry }) {
  const connection = useKernelConnection(bridge);
  const reach = useKernelReach(bridge);
  const { current, hash } = useHashScreen();
  const [folded, setFolded] = useState(() => window.localStorage.getItem(SIDEBAR_FOLDED) === "1");
  useScreenCommands(registry);
  const starting = useStarting(bridge, connection.state === "connecting");
  useLayoutEffect(() => navigation.install(), []);
  useNavigationInputs(bridge, registry);
  const { Component: Screen, Row } = current;
  const talk = bridge.talk === undefined ? undefined : <TalkControl api={bridge} registry={registry} />;
  const toggleFold = (): void => {
    const next = !folded;
    window.localStorage.setItem(SIDEBAR_FOLDED, next ? "1" : "0");
    setFolded(next);
  };

  return (
    <ScreensContext.Provider value={SCREENS}>
      <div className={folded ? "window folded" : "window"}>
        <Sidebar screens={SCREENS} currentId={current.id} onGo={go} />
        <main className={Row === undefined ? "main" : "main with-row"}>
          {Row === undefined ? (
            <Titlebar screen={current} talk={talk} />
          ) : (
            <ScreenBoundary at={hash} instead={<Titlebar screen={current} talk={talk} />}>
              <Row talk={talk} />
            </ScreenBoundary>
          )}
          <NavStatus />
          <div className="content" data-starting={starting.on ? "" : undefined}>
            {starting.on ? <LargeLoader text="Connecting to the kernel…" testId="studio-starting" onStop={starting.stop} /> : null}
            <KernelUpdateBand api={bridge} otherwise={reach.shellBand ? <KernelBand answer={"answer" in connection ? connection.answer : undefined} /> : null} />
            <NavNotice />
            <WrightOpens api={bridge} />
            {connection.state === "not_installed" ? <NotInstalledState dataDir={connection.dataDir} /> : (
              <ScreenBoundary key={current.id} at={hash}>
                <Screen />
              </ScreenBoundary>
            )}
          </div>
          {bridge.talk === undefined ? null : (
            <>
              <TalkStrip api={bridge} place="row" />
              <TalkProblemPanel api={bridge} />
            </>
          )}
        </main>
        <Dock api={bridge} onGo={go} folded={folded} onToggleFold={toggleFold} />
        {bridge.ownTabs === undefined ? null : (
          <ScreenBoundary at={hash} instead={null}>
            <Corner api={bridge} screen={current.id} />
          </ScreenBoundary>
        )}
      </div>
      <KeyboardHost registry={registry} onGo={go} />
    </ScreensContext.Provider>
  );
}
