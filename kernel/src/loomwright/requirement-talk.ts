// What the owner says aloud to the product owner in a requirements conversation: what the session is told about it, and words
// added while it works (the rule of D280, `../brain/join.ts`).
//
// A spoken word starts a turn, as a typed one does. It approves nothing: every held step stays a card that needs a press, and
// no route of a card reads what was said.
import { MAX_JOINS } from "../brain/join.js";
import { appendEvent } from "../loop/internal.js";
import { getWorkStep, runStep } from "../loop/steps.js";
import type { SessionManager } from "../sessions/manager.js";
import type { Store } from "../store/store.js";

/** How the product owner asks whether it may write. The app shows what to say beside it (`IS_THAT_ALL` in `app/src/shell/spoken.ts`; a test compares them). */
export const IS_THAT_ALL = "Is that everything?";

export const SPOKEN_TURN_NOTE = [
  "The owner said the message below aloud, and your answer is read out to them. The computer turned speech into words, so some may be misheard: work out what they mean from the whole conversation, and ask only when it matters.",
  "They explain the requirement in pieces. While they do, collect: write or change no file, and answer in one or two short plain sentences, with what you understood or the one question that matters most. No headings, lists, paths or code.",
  `When nothing important is missing, say in a few sentences what you will write and end with exactly: ${IS_THAT_ALL}`,
  `Write the requirement only once they said that they are done, such as "that's all" or "write it", or answered yes to that question. Then do it as you always do, and begin your answer with one to three short sentences about the result.`,
  "Ask in your answer, never with AskUserQuestion: they can't press while they talk. A spoken yes lets you write the requirement and nothing else. Publishing and every other held step need a press on their card, so never ask for a spoken approval.",
].join("\n");

export const JOINED_TURN_NOTE =
  "The owner said this in parts, one on each line, and added to it while you were at work on it. If you had begun to answer an earlier part, that was stopped and doesn't count. Answer all of it now, once, without saying that you start again. Where the parts differ, the last one wins.";

const spokenKey = (turn: number): string => `requirements:spoken:${turn}`;
const joinKey = (turn: number, n: number): string => `requirements:join:${turn}:${n}`;

/** Records that turn `turn` was said aloud: only such a turn takes added words. In the transaction that writes the turn. */
export function markSpoken(store: Store, turn: number, at: Date): void {
  runStep(store, spokenKey(turn), () => true, { now: () => at });
}

export interface JoinedTurn {
  readonly text: string;
  readonly restarts: number;
  /** The session that was stopped, and whether its conversation had begun, so the next one can go on in it. */
  readonly stopped: number;
  readonly begun: boolean;
  readonly ended: Promise<unknown>;
}
export type JoinRefusal = "not_joinable" | "not_started" | "answered" | "acted" | "limit" | "too_long";

/** Puts `text` into the running turn `turn` and stops its session, when that has done nothing but look. The caller starts the next one. */
export function joinTurn(store: Store, sessions: Pick<SessionManager, "getSession" | "replaceSession">, turn: { readonly id: number; readonly text: string; readonly status: string; readonly session_id: number | null }, text: string, max: number, at: Date): JoinedTurn | JoinRefusal {
  if (getWorkStep(store, spokenKey(turn.id))?.status !== "done") return "not_joinable";
  if (turn.status !== "running") return "answered";
  if (turn.session_id === null) return "not_started";
  let restarts = 1;
  while (getWorkStep(store, joinKey(turn.id, restarts))?.status === "done") restarts += 1;
  if (restarts > MAX_JOINS) return "limit";
  const whole = `${turn.text}\n${text}`;
  if (whole.length > max) return "too_long";
  const stopped = turn.session_id;
  const begun = sessions.getSession(stopped)?.status === "running";
  const done = sessions.replaceSession(stopped, () =>
    store.transaction(() => {
      // `started_at` moves too: a turn without a session is called lost once it is old.
      const moved = store
        .prepare<[string, string, number, number]>("UPDATE requirement_turns SET text = ?, session_id = NULL, started_at = ? WHERE id = ? AND session_id = ? AND status = 'running'")
        .run(whole, at.toISOString(), turn.id, stopped).changes;
      if (moved === 0) throw new Error(`turn ${turn.id} was no longer running`);
      runStep(store, joinKey(turn.id, restarts), () => stopped, { now: () => at });
      appendEvent(store, "requirement_joined", { sessionId: stopped, taskId: null }, { turn: turn.id, restarts }, at.toISOString());
    }),
  );
  if (!done.ok) return done.reason === "acted" ? "acted" : "answered";
  return { text: whole, restarts, stopped, begun, ended: done.ended };
}
