// What a place is called on the Back control ("Back to Lane L31"), read from its address alone. A screen that knows
// better (a crew member's name, a playbook's) says so with `usePlaceName`. Each name is the one the owner already sees:
// the sidebar's, the tab's, or the row's id. An address this file does not know is its screen's name.
import { parseLoomwrightHash } from "../screens/loomwright/route";
import type { LoomwrightTab } from "../screens/loomwright/route";
import { WORDS } from "../platform/words";

const SCREENS: Readonly<Record<string, string>> = {
  chat: "Chat",
  browser: "Browser",
  team: "Team",
  approvals: "Approvals",
  sessions: "Sessions",
  integrations: "Integrations",
  tasks: "Tasks",
  loomwright: "Loomwright",
  frame: "Frame",
  automations: "Automations",
  playbooks: "Automations",
  schedules: "Schedules & triggers",
  memory: "Memory",
  budget: "Budget & audit",
  settings: "Settings",
  health: "System health",
  keymap: "Keyboard map",
};

export const TAB_NAMES: Readonly<Record<LoomwrightTab, string>> = {
  requirements: "Requirements",
  runs: "Runs",
  queue: "Queue",
  lanes: "Lanes",
  "run-settings": "Merging and lanes",
  manager: "Manager and questions",
  "ai-routing": "AI for each step",
  cleanup: "Cleanup",
  setup: "Setup checks",
  insights: "Insights",
  actions: "Actions",
};

const PANES: Readonly<Record<string, string>> = { "ai-providers": "AI providers", account: "AI providers", mac: `This ${WORDS.computer}`, kernel: "Kernel", threads: "Threads", workspaces: "Workspaces", away: "Away" };

/** A lane's id as Loomwright writes one; anything else in a hand-made link is not repeated on the control. */
const LANE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,23}$/;

export function placeName(hash: string): string {
  const [, id = "chat", rest = ""] = /^#\/([a-z][a-z0-9-]*)(.*)$/.exec(hash) ?? [];
  if (id === "loomwright") {
    const route = parseLoomwrightHash(hash);
    if (route.kind === "overview") return "Loomwright";
    if (route.kind === "doing") return "How Loomwright is doing";
    if (route.kind === "approved-setup") return "Approved setup";
    const { lane, thread } = route.args;
    if (route.tab === "lanes" && lane !== undefined && LANE.test(lane)) return `Lane ${lane}`;
    if (route.tab === "requirements" && thread !== undefined) return "Requirement conversation";
    return TAB_NAMES[route.tab];
  }
  const item = /^\/([1-9][0-9]{0,15})$/.exec(rest)?.[1];
  if (id === "approvals" && item !== undefined) return `Approval #${item}`;
  if (id === "sessions" && item !== undefined) return `Session #${item}`;
  if (id === "health" && /^\/disk(?:$|[/?])/.test(rest)) return "Disk";
  if (id === "automations" && /^\/schedule(?:$|\/)/.test(rest)) return SCREENS.schedules as string;
  const pane = id === "settings" ? /^\/([a-z-]+)/.exec(rest)?.[1] : undefined;
  if (pane !== undefined && Object.hasOwn(PANES, pane)) return `${PANES[pane]} settings`;
  return Object.hasOwn(SCREENS, id) ? (SCREENS[id] as string) : "Chat";
}
