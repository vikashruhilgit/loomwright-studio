// Which drafts Studio made (D214, migration 53): an agent may change only
// those, never one the owner wrote. An id, the mailbox it is in and when; never
// a recipient, a subject or a word of the email.
import type { Store } from "../../store/store.js";

/** Record that Studio saved draft `draftId` in `mailbox`. */
export function recordMadeDraft(store: Store, draftId: string, mailbox: string, sessionId: number, at: string): void {
  store
    .prepare("INSERT INTO email_drafts (draft_id, mailbox, session, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(mailbox, draft_id) DO NOTHING")
    .run(draftId, mailbox, sessionId, at);
}

/** Whether Studio made draft `draftId` in `mailbox`. */
export function madeByStudio(store: Store, draftId: string, mailbox: string): boolean {
  return store.prepare<[string, string], number>("SELECT 1 FROM email_drafts WHERE draft_id = ? AND mailbox = ?").pluck().get(draftId, mailbox) !== undefined;
}
