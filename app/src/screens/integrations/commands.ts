// Integrations' ⌘K commands (phase 6 item 11, AC8): owner `integrations`, ids
// prefixed `integrations.`. Registered while the Integrations screen is mounted
// and unregistered on unmount (the shell renders only the current screen),
// through the registry's own unregister. Each command calls the same handler as
// its button, so both reach the same route.
//
// The palette reads `enabled` when it opens, so the flags are read through a
// ref that every render refreshes: the commands are registered once,
// never again when the connector changes state.
//   Connect GitHub          disabled while the kernel is unreachable, and while a GitHub App is
//                           connected (the mockup's "disconnect first": one connection at a time);
//                           opens the choice when nothing is connected, and the sheet in replace
//                           mode when a token exists (the mockup's palette entry)
//   Disconnect GitHub       enabled only while a non-disconnected token row exists
//   Refresh reachable repos enabled while a token is in use (expired too), the
//                           same as the detail pane's Refresh button
//   Switch GitHub to the GitHub App
//                           enabled only while a token is in use, the kernel is reachable and no App is
//                           connected (the detail pane's "Switch to GitHub App"): it opens the App setup
//                           dialog over the token, which stays in use until the install succeeds
//   Connect Gmail / Connect Yahoo Mail / Connect Google Calendar / Connect Jira / Connect ClickUp / Connect Slack
//                           (phase 8) disabled only while the kernel is unreachable; they select the connector and press
//                           its Connect, the same handler as the pane's button (a connected one just shows its pane)
//   Choose who approves a merge  disabled while the kernel is unreachable; shows GitHub's repos and each one's rule
import { useEffect, useRef } from "react";
import type { Command, CommandRegistry } from "../../commands/registry";

/** The registry owner every Integrations command is registered under. */
export const INTEGRATIONS_OWNER = "integrations";

/** The palette group Integrations' commands appear under. */
export const INTEGRATIONS_GROUP = "Integrations";

/** What each command does: the same handlers the screen's buttons call. */
export interface IntegrationsCommandHandlers {
  /** The choice when nothing is connected; the token sheet in replace mode when a token exists. */
  readonly connect: () => void;
  readonly disconnect: () => void;
  readonly refreshRepos: () => void | Promise<void>;
  /** The App setup dialog over the token in use (the detail pane's "Switch to GitHub App"). */
  readonly switchToApp: () => void;
  /** The Jira pane, and its Connect when Jira is not connected. */
  readonly connectJira: () => void;
  /** The ClickUp pane, and its Connect when ClickUp is not connected. */
  readonly connectClickup: () => void;
  /** The Slack pane, and its one-click Connect when Slack is not connected (D76: the build carries the app's client ID). */
  readonly connectSlack: () => void;
  /** The Gmail pane, and its Connect when Gmail is not connected: the setup steps when Studio has no key yet (D212). */
  readonly connectGmail: () => void;
  /** Yahoo Mail's setup, in the Email pane (D320). */
  readonly connectYahoo: () => void;
  /** The Google Calendar pane, which asks what to connect with (D265); a sign-in that ended or was left is taken up again. */
  readonly connectCalendar: () => void;
  /** GitHub's repos and who approves a merge in each. */
  readonly mergeRules: () => void;
}

/** What decides `enabled`, read at the moment the palette asks. */
export interface IntegrationsCommandFlags {
  /** The kernel cannot be asked (status 0). */
  readonly offline: boolean;
  /** A token is in use: connected, expiring or expired. */
  readonly hasToken: boolean;
  /** The connection in use is a GitHub App (connected or revoked): Connect GitHub waits for a disconnect. */
  readonly appConnected: boolean;
}

/** Integrations' commands over `flags` and `handlers` (both read when a command is asked, never captured). */
export function integrationsCommands(flags: () => IntegrationsCommandFlags, handlers: () => IntegrationsCommandHandlers): Command[] {
  return [
    {
      id: "integrations.connect-github",
      title: "Connect GitHub",
      group: INTEGRATIONS_GROUP,
      keywords: ["token", "replace", "integration", "connector"],
      enabled: () => {
        const f = flags();
        return !f.offline && !f.appConnected;
      },
      run: () => handlers().connect(),
    },
    {
      id: "integrations.disconnect-github",
      title: "Disconnect GitHub",
      group: INTEGRATIONS_GROUP,
      keywords: ["token", "remove", "integration", "connector"],
      enabled: () => {
        const f = flags();
        return f.hasToken && !f.offline;
      },
      run: () => handlers().disconnect(),
    },
    {
      id: "integrations.refresh-repos",
      title: "Refresh reachable repos",
      group: INTEGRATIONS_GROUP,
      keywords: ["github", "repositories", "reload"],
      enabled: () => {
        const f = flags();
        return f.hasToken && !f.offline;
      },
      run: () => handlers().refreshRepos(),
    },
    {
      id: "integrations.switch-to-app",
      title: "Switch GitHub to the GitHub App",
      group: INTEGRATIONS_GROUP,
      keywords: ["token", "app", "install", "integration", "connector"],
      enabled: () => {
        const f = flags();
        return f.hasToken && !f.offline && !f.appConnected;
      },
      run: () => handlers().switchToApp(),
    },
    {
      id: "integrations.connect-jira",
      title: "Connect Jira",
      group: INTEGRATIONS_GROUP,
      keywords: ["atlassian", "mcp", "tickets", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectJira(),
    },
    {
      id: "integrations.connect-clickup",
      title: "Connect ClickUp",
      group: INTEGRATIONS_GROUP,
      keywords: ["mcp", "tickets", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectClickup(),
    },
    {
      id: "integrations.connect-slack",
      title: "Connect Slack",
      group: INTEGRATIONS_GROUP,
      keywords: ["mcp", "messages", "channels", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectSlack(),
    },
    {
      id: "integrations.connect-gmail",
      title: "Connect Gmail",
      group: INTEGRATIONS_GROUP,
      keywords: ["google", "email", "mail", "mailbox", "drafts", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectGmail(),
    },
    {
      id: "integrations.connect-yahoo",
      title: "Connect Yahoo Mail",
      group: INTEGRATIONS_GROUP,
      keywords: ["yahoo", "email", "mail", "mailbox", "drafts", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectYahoo(),
    },
    {
      id: "integrations.connect-google-calendar",
      title: "Connect Google Calendar",
      group: INTEGRATIONS_GROUP,
      keywords: ["google", "calendar", "events", "appointments", "integration", "connector"],
      enabled: () => !flags().offline,
      run: () => handlers().connectCalendar(),
    },
    {
      id: "integrations.merge-rules",
      title: "Choose who approves a merge",
      group: INTEGRATIONS_GROUP,
      keywords: ["repo policy", "merge", "protection", "reviews", "solo", "repos", "github"],
      enabled: () => !flags().offline,
      run: () => handlers().mergeRules(),
    },
  ];
}

/** Register Integrations' commands with `registry` for the caller's lifetime. The latest flags and handlers are read through a ref. */
export function useIntegrationsCommands(registry: CommandRegistry, flags: IntegrationsCommandFlags, handlers: IntegrationsCommandHandlers): void {
  const latest = useRef({ flags, handlers });
  latest.current = { flags, handlers };
  useEffect(() => registry.register(INTEGRATIONS_OWNER, integrationsCommands(() => latest.current.flags, () => latest.current.handlers)), [registry]);
}
