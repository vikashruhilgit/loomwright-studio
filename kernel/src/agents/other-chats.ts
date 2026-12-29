// In whose existing chats an agent may write (D273): the `other_chats` key of its settings file. Absent is Off for a crew
// member and every chat for Wright. Only the owner's Edit form writes it (`./edit.ts`): the tools a session may propose a
// change with don't know the key, and refuse it.
//
// A leaf: zod only, since the settings reader every module loads imports it.
import { z } from "zod";

/**
 * How many requests in a row agents may send each other when the caller has no `limits.delegation_depth` of its own (D268): with
 * answers coming back into the chat that asked, two agents could otherwise keep each other going for good. Part of the
 * fixed safety rules (invariant 3), far above ordinary work; the owner's own number, lower or higher, replaces it.
 */
export const MAX_AGENT_CHAIN = 20;

export const OTHER_CHATS_MAX = 200;

export const otherChatsSchema = z
  .object({
    access: z.enum(["off", "only", "every"]),
    /** Whose chats, by agent id. Counts only with `only`; kept while Off, so turning it on again starts from there. */
    agents: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "must be an agent's id")).max(OTHER_CHATS_MAX).optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.access === "only" && (o.agents ?? []).length === 0) ctx.addIssue({ code: "custom", path: ["agents"], message: "at least one agent must be ticked" });
  });
export type OtherChats = z.infer<typeof otherChatsSchema>;

/** Whose chats: nobody's (an empty list), these agents', or everybody's. */
export type WritesIn = readonly string[] | "every";

/** What the saved setting of `agent` comes to. */
export function writesIn(agent: string, saved: OtherChats | undefined): WritesIn {
  const access = saved?.access ?? (agent === "wright" ? "every" : "off");
  return access === "every" ? "every" : access === "only" ? (saved?.agents ?? []).filter((id) => id !== agent) : [];
}

/** What `next` lets `agent` do in others' chats that `old` doesn't, in the owner's words. */
export function otherChatsGains(agent: string, old: OtherChats | undefined, next: OtherChats | undefined, nameOf: (id: string) => string): string[] {
  const [from, to] = [writesIn(agent, old), writesIn(agent, next)];
  if (from === "every") return [];
  const more = to === "every" ? "every" : to.filter((id) => !from.includes(id));
  if (more.length === 0) return [];
  const one = more !== "every" && more.length === 1 ? nameOf(more[0] as string) : undefined;
  const whose = more === "every" ? "every other agent's chats, also those you add later" : `${more.map((id) => `${nameOf(id)}'s`).join(", ")} chats`;
  return [`See the names of ${whose}`, `Ask ${one ?? "them"} something in one of them, without asking you`, `Read ${one === undefined ? "the" : `${one}'s`} answer, which can hold things from that chat`];
}
