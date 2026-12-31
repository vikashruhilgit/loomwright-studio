// The parts of the Automations page (D326), each an address of its own: the page itself, what used to be the Playbooks
// and the Schedules & triggers screens (their old addresses still open here), and one playbook or trigger from its row.

export const HOME_HASH = "#/automations";
export const TABLE_HASH = "#/automations/table";
export const SCHEDULE_HASH = "#/automations/schedule";
export const TABLE_NAME = "All details";
export const SCHEDULE_NAME = "Coming up and past";

export type AutomationsRoute =
  | { readonly at: "home" }
  | { readonly at: "table" }
  | { readonly at: "schedule"; readonly trigger?: number }
  | { readonly at: "playbook"; readonly id: number };

export const playbookHash = (id: number): string => `${HOME_HASH}/playbook/${id}`;
export const triggerHash = (id: number): string => `${SCHEDULE_HASH}/${id}`;

/** The part `hash` names. An address this doesn't know is the page itself. */
export function parseAutomationsHash(hash: string): AutomationsRoute {
  const [, screen, part, rawId] = /^#\/([a-z]+)(?:\/([a-z]+))?(?:\/([1-9][0-9]{0,15}))?$/.exec(hash) ?? [];
  if (screen === "schedules") return { at: "schedule" };
  const id = rawId === undefined ? undefined : Number(rawId);
  if (part === "table" && id === undefined) return { at: "table" };
  if (part === "schedule") return id === undefined ? { at: "schedule" } : { at: "schedule", trigger: id };
  if (part === "playbook" && id !== undefined) return { at: "playbook", id };
  return { at: "home" };
}
