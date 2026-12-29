// What a talk's next message needn't say again (D262). A talk is one resumed conversation, so what an earlier message of it
// said is still in front of Wright: the spoken lines and the parts of "Studio right now" that haven't changed. Sending them
// with every sentence cost more than the owner's words.
//
// Only a message that directly continues one Studio remembers is short. Everything else gets it all: the first message, one
// after a typed or a stopped message, after a replay (that conversation is a new one), after the CLI compacted the conversation, after
// `FULL_AGAIN_MS`, when the lines are different ones now, and after a restart, because this is memory only.
//
// Nothing here is what keeps a talk safe: the gate holds changes and refuses tools by the session's policy, whatever the
// prompt says (`../sessions/talk-hold.ts`).
import { SESSION_COMPACTED_EVENT } from "../sessions/context-size.js";
import type { Store } from "../store/store.js";
import { studioChanges } from "./studio-view.js";

/** The lines are sent whole again this long after they last were. */
export const FULL_AGAIN_MS = 20 * 60_000;
/** Sessions remembered: a talk needs only its newest. */
const KEPT = 20;

/** What the conversation holds after a session's prompt. */
export interface TalkSent {
  /** The spoken lines, and when they were last sent whole. */
  readonly lines: string;
  readonly at: number;
  /** "Studio right now" as Wright knows it. */
  readonly studio: string;
}

export interface TalkContext {
  /** What session `id` left in its conversation, when a message that resumes it now may be short. */
  known(store: Store, id: number | undefined, lines: string, now: Date): TalkSent | undefined;
  /** Session `id` started with this. */
  sent(id: number, what: TalkSent): void;
}

export function createTalkContext(): TalkContext {
  const kept = new Map<number, TalkSent>();
  return {
    known(store, id, lines, now) {
      const before = id === undefined ? undefined : kept.get(id);
      if (id === undefined || before === undefined || before.lines !== lines) return undefined;
      const age = now.getTime() - before.at;
      if (age < 0 || age >= FULL_AGAIN_MS) return undefined;
      // A later message on the same conversation, stopped or typed, left its own words after these.
      const newest = store.prepare<[number], number>("SELECT max(id) FROM sessions WHERE sdk_session_id = (SELECT sdk_session_id FROM sessions WHERE id = ?)").pluck().get(id);
      if (newest !== id) return undefined;
      const compacted = store.prepare<[number, string], number>("SELECT 1 FROM events WHERE session_id = ? AND kind = ? LIMIT 1").pluck().get(id, SESSION_COMPACTED_EVENT);
      return compacted === undefined ? before : undefined;
    },
    sent(id, what) {
      kept.set(id, what);
      for (const old of kept.keys()) if (kept.size > KEPT) kept.delete(old);
    },
  };
}

/** "Studio right now" for a message that follows `before`: only what changed since. */
export const studioSince = (before: TalkSent, studio: string): string => studioChanges(before.studio, studio);
