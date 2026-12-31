// The addresses of Automations (D326): its four tabs, and one playbook, trigger or past fire from its row. The two old
// screens' addresses open their tabs, and so do the names an earlier version of the page gave them.

export const HOME_HASH = "#/automations";
export const PLAYBOOKS_HASH = "#/automations/playbooks";
export const SCHEDULES_HASH = "#/automations/schedules";
export const HISTORY_HASH = "#/automations/history";
/** The history on its "Not fired" filter. */
export const MISSED_HASH = "#/automations/history/missed";

export const HOME_NAME = "Overview";
export const PLAYBOOKS_NAME = "Playbooks";
export const SCHEDULES_NAME = "Schedules & triggers";
export const HISTORY_NAME = "History";

export type AutomationsTab = "home" | "playbooks" | "schedules" | "history";

/** A tab, and the one thing opened in it. */
export interface AutomationsRoute {
  readonly tab: AutomationsTab;
  readonly id?: number;
  readonly missed?: true;
}

export const playbookHash = (id: number): string => `${HOME_HASH}/playbook/${id}`;
export const triggerHash = (id: number): string => `${HOME_HASH}/schedule/${id}`;
export const fireHash = (id: number): string => `${HISTORY_HASH}/${id}`;

const PARTS: Readonly<Record<string, AutomationsTab>> = { playbooks: "playbooks", playbook: "playbooks", table: "playbooks", schedules: "schedules", schedule: "schedules", history: "history" };

/** What `hash` names. An address this doesn't know is the first tab. */
export function parseAutomationsHash(hash: string): AutomationsRoute {
  const [, screen = "", part = "", rest] = /^#\/([a-z]+)(?:\/([a-z]+))?(?:\/([a-z0-9]+))?$/.exec(hash) ?? [];
  if (screen === "playbooks" || screen === "schedules") return { tab: screen };
  const tab = Object.hasOwn(PARTS, part) ? PARTS[part] : undefined;
  if (tab === undefined) return { tab: "home" };
  if (tab === "history" && rest === "missed") return { tab, missed: true };
  return rest !== undefined && /^[1-9][0-9]{0,15}$/.test(rest) ? { tab, id: Number(rest) } : { tab };
}
