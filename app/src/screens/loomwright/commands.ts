// The Loomwright screen's ⌘K commands (lc-3, AC10): owner `loomwright`, group "Loomwright". They are registered while
// the Loomwright screen is mounted and unregistered when it unmounts (the shell renders only the current screen),
// through the unregister the registry's `register` returns, as Memory's and Playbooks' commands are. Each calls the
// handler its on-screen control calls, so both reach the same code. From any other screen the shell's own
// `screens.loomwright` command ("Loomwright", App.tsx) opens the screen.
//
//   loomwright.open        "Open Loomwright"                 the overview (`#/loomwright`), as the "All workspaces" link
//   loomwright.refresh     "Refresh Loomwright reports"      the page's Refresh (one workspace) or Refresh all (overview)
//   loomwright.run         "Run Loomwright action…"          the Actions tab of the workspace on show, focus on its first Run
//   loomwright.set-mode    "Set Loomwright action mode…"     the Actions tab, focus on the first card's mode control
//
// Run and Set mode need a workspace on show; Refresh needs the kernel. The palette reads `enabled` when it opens, so
// the flags and handlers come in as functions read when a command is asked, never captured.
import { useEffect, useRef } from "react";
import type { Command, CommandRegistry } from "../../commands/registry";

/** The registry owner every Loomwright command is registered under. */
export const LOOMWRIGHT_OWNER = "loomwright";

/** The palette group the commands appear under. */
export const LOOMWRIGHT_GROUP = "Loomwright";

export const LOOMWRIGHT_COMMANDS = Object.freeze({
  open: { id: "loomwright.open", title: "Open Loomwright" },
  refresh: { id: "loomwright.refresh", title: "Refresh Loomwright reports" },
  run: { id: "loomwright.run", title: "Run Loomwright action…" },
  mode: { id: "loomwright.set-mode", title: "Set Loomwright action mode…" },
});

/** What the commands are built from, read when the palette asks. */
export interface LoomwrightCommandSources {
  /** The saved workspace on show, or null on the overview. */
  readonly workspace: number | null;
  /** The kernel cannot be asked: Refresh is disabled. */
  readonly offline: boolean;
}

/** The same handlers the screen's controls call. */
export interface LoomwrightCommandHandlers {
  readonly open: () => void;
  readonly refresh: () => void;
  readonly runAction: () => void;
  readonly setMode: () => void;
}

/** The four commands over `sources` and `handlers` (both read when a command is asked). */
export function loomwrightCommands(sources: () => LoomwrightCommandSources, handlers: () => LoomwrightCommandHandlers): Command[] {
  const onWorkspace = (): boolean => sources().workspace !== null;
  return [
    { ...LOOMWRIGHT_COMMANDS.open, group: LOOMWRIGHT_GROUP, keywords: ["loomwright", "cockpit", "overview"], run: () => handlers().open() },
    { ...LOOMWRIGHT_COMMANDS.refresh, group: LOOMWRIGHT_GROUP, keywords: ["loomwright", "reports", "reload"], enabled: () => !sources().offline, run: () => handlers().refresh() },
    { ...LOOMWRIGHT_COMMANDS.run, group: LOOMWRIGHT_GROUP, keywords: ["loomwright", "action", "start"], enabled: onWorkspace, run: () => handlers().runAction() },
    { ...LOOMWRIGHT_COMMANDS.mode, group: LOOMWRIGHT_GROUP, keywords: ["loomwright", "manual", "ask", "auto"], enabled: onWorkspace, run: () => handlers().setMode() },
  ];
}

/** Register the commands with `registry` for the caller's lifetime; unregistered on unmount. */
export function useLoomwrightCommands(registry: CommandRegistry, sources: LoomwrightCommandSources, handlers: LoomwrightCommandHandlers): void {
  const latest = useRef({ sources, handlers });
  latest.current = { sources, handlers };
  useEffect(() => {
    const unregister = registry.register(
      LOOMWRIGHT_OWNER,
      loomwrightCommands(
        () => latest.current.sources,
        () => latest.current.handlers,
      ),
    );
    return () => unregister();
  }, [registry]);
}
