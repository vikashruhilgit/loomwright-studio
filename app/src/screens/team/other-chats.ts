// In whose existing chats an agent may write (D273), as the form and the inspector hold and say it. Plain TypeScript. The
// rules are the kernel's (`kernel/src/agents/other-chats.ts`).
import type { AgentEditValues, RosterEntry } from "../../api/contract";

export type OtherChatsAccess = "off" | "only" | "every";

export interface OtherChatsForm {
  /** The choice and the ticked agents' ids: `only mason ada`. The ticks are kept with every choice, so it can be turned on again. */
  readonly otherChats: string;
}

export interface OtherChats {
  readonly access: OtherChatsAccess;
  readonly agents: readonly string[];
}

export function otherChatsOf(form: OtherChatsForm): OtherChats {
  const [access, ...agents] = form.otherChats.split(" ");
  return { access: access === "only" || access === "every" ? access : "off", agents };
}
export const otherChatsText = ({ access, agents }: OtherChats): string => [access, ...agents].join(" ");

/** The saved value; null is Off for a crew member and every chat for Wright. */
export const otherChatsFormOf = (saved: AgentEditValues["other_chats"], lead: boolean): OtherChatsForm => ({
  otherChats: saved == null ? (lead ? "every" : "off") : otherChatsText({ access: saved.access, agents: saved.agents ?? [] }),
});

/** What the choice comes to, whatever is ticked behind it, so two of them can be compared. */
export function otherChatsReach(form: OtherChatsForm): string {
  const { access, agents } = otherChatsOf(form);
  return access === "only" ? otherChatsText({ access, agents: [...agents].sort() }) : access;
}

/** Whether `now` reaches a chat that `was` doesn't. */
export function reachesMore(was: OtherChatsForm, now: OtherChatsForm): boolean {
  const [from, to] = [otherChatsOf(was), otherChatsOf(now)];
  if (to.access === "off" || from.access === "every") return false;
  return to.access === "every" || from.access === "off" || to.agents.some((id) => !from.agents.includes(id));
}

export function otherChatsWords(form: OtherChatsForm, nameOf: (id: string) => string): string {
  const { access, agents } = otherChatsOf(form);
  if (access !== "only") return access === "every" ? "In every chat" : "Off";
  return agents.length === 0 ? "nobody ticked" : `Only ${agents.map((id) => `${nameOf(id)}'s`).join(", ")}`;
}

/** Why the choice can't be saved yet. */
export function otherChatsProblem(form: OtherChatsForm): string | undefined {
  const { access, agents } = otherChatsOf(form);
  return access === "only" && agents.length === 0 ? "Tick at least one agent, or pick Off." : undefined;
}

export function otherChatsBody(form: OtherChatsForm): { readonly access: OtherChatsAccess; readonly agents?: readonly string[] } {
  const { access, agents } = otherChatsOf(form);
  return { access, ...(agents.length === 0 ? {} : { agents }) };
}

/** "nobody", names, or "everybody"; undefined when the kernel didn't say. */
export function writesInWords(agent: RosterEntry, nameOf: (id: string) => string): string | undefined {
  if (agent.writes_in == null) return undefined;
  if (agent.writes_in === "every") return "everybody";
  return agent.writes_in.map(nameOf).join(", ") || "nobody";
}

/** Who may write in `agent`'s chats. One whose settings can't be read may not. */
export function writtenToWords(agent: RosterEntry, crew: readonly RosterEntry[]): string | undefined {
  if (crew.every((a) => a.writes_in === undefined)) return undefined;
  return crew.filter((a) => a.id !== agent.id && (a.writes_in === "every" || a.writes_in?.includes(agent.id) === true)).map((a) => a.display_name).join(", ") || "nobody";
}
