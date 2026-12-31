// How far each of Studio's Yahoo drafts is (D320). Yahoo doesn't take a draft away when it is sent, as Gmail does: Studio has
// to, and that can fail or be cut off. So "it was sent" is written down with the card that sent it, and outlives a stop.
import type { Store } from "../../../store/store.js";

export type YahooDraftState = "open" | "sending" | "sent" | "tidied";

/** `undefined`: no draft of Studio's in that mailbox. */
export const yahooDraftState = (store: Store, mailbox: string, id: string): YahooDraftState | undefined =>
  store.prepare<[string, string], YahooDraftState>("SELECT state FROM yahoo_drafts WHERE draft_id = ? AND mailbox = ?").pluck().get(id, mailbox.toLowerCase());

/** Move a draft on. One that was sent never goes back. */
export function setYahooDraftState(store: Store, mailbox: string, id: string, state: YahooDraftState): void {
  const from = state === "open" ? "state = 'sending'" : state === "tidied" ? "state = 'sent'" : "state IN ('open', 'sending')";
  store.prepare(`UPDATE yahoo_drafts SET state = ? WHERE draft_id = ? AND mailbox = ? AND ${from}`).run(state, id, mailbox.toLowerCase());
}

/** The drafts of sent emails that are still in Drafts, as far as Studio knows. */
export const untidiedYahooDrafts = (store: Store): readonly { readonly draft_id: string; readonly mailbox: string }[] => store.prepare<[], { draft_id: string; mailbox: string }>("SELECT draft_id, mailbox FROM yahoo_drafts WHERE state = 'sent'").all();
