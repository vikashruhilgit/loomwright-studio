// The two short Claude sessions behind making a still (D341), after D199's pattern: one fresh session on the owner's
// press, that is offered one tool and nothing else.
//
//   FRAME_PLAN_TOOL   turns the owner's idea into a sentence of parts a stranger could check
//   FRAME_SEEN_TOOL   a fresh viewer, who never saw the idea's session, answers Frame's own questions about the pictures
//
// Both are `looking` sessions (D230): no files, no shell, no plugin, no connector, and nothing they read is kept in the log.
// No contribution holds the two tools, so no other session is offered them (`../kernel.ts`). What comes back is data: the
// one who started the session checks it, and only that session's own call is taken.
import { z } from "zod";
import { KERNEL_TOOL_PREFIX } from "../features/catalogue.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedTool, ContributedToolContext } from "../features/contribution.js";
import { CARD_CHECK_MODEL } from "../loomwright/card-check.js";
import { errorMessage } from "../loop/internal.js";
import type { StopSessionOptions } from "../sessions/manager.js";
import type { SessionPicture } from "../sessions/prompt.js";
import { AdmissionRefusedError } from "../sessions/types.js";
import type { SessionHandle, SessionStatus, StartSessionParams } from "../sessions/types.js";
import type { Store } from "../store/store.js";

export const FRAME_PLAN_TOOL = "kernel_frame_plan";
export const FRAME_SEEN_TOOL = "kernel_frame_seen";
/** As the other short checks run (D199). */
export const FRAME_SESSION_MODEL = CARD_CHECK_MODEL;

const REFUSED: Readonly<Record<string, string>> = Object.freeze({
  paused: "Studio is paused. Resume it and try again",
  restarting: "Studio is restarting. Try again in a moment",
  cap_parked: "your Claude account’s usage limit is reached. Try again when it resets",
  limit_stop: "Wright used five times its number of tokens and waits for your answer",
  limit_stop_ended: "you stopped Wright for today at five times its number of tokens",
  agent_daily_limit: "Wright’s daily token limit is reached",
  agent_sessions_at_once: "Wright is already running as many sessions as you allow at once. Try again when one ends",
  settings_missing: "Wright’s settings can’t be read",
  settings_invalid: "Wright’s settings can’t be read",
});

export interface FrameSessions {
  startSession(params: StartSessionParams): Promise<SessionHandle>;
  stopSession(id: number, options?: StopSessionOptions): Promise<SessionStatus>;
}

/** Takes what the session gave, or answers what is wrong with it, so that the session can put it right. */
type Take = (given: unknown) => Promise<string | null>;

/** Who waits for which session's answer. In memory: a stopped kernel's sessions are never resumed. */
const TAKERS = new WeakMap<Store, Map<number, Take>>();
const takersOf = (store: Store): Map<number, Take> => {
  const found = TAKERS.get(store) ?? new Map<number, Take>();
  TAKERS.set(store, found);
  return found;
};

export interface ShortSession {
  readonly store: Store;
  readonly sessions: FrameSessions;
  readonly tool: typeof FRAME_PLAN_TOOL | typeof FRAME_SEEN_TOOL;
  readonly make: number;
  readonly prompt: string;
  readonly pictures?: readonly SessionPicture[];
  readonly limitMs: number;
  readonly take: Take;
  /** Told the session's id as soon as it has one. Answers false when it isn't wanted any more. */
  readonly onStarted: (session: number) => boolean;
}

/** Runs it to its end. Null when its answer was taken, and otherwise why there is none. */
export async function shortSession(s: ShortSession): Promise<string | null> {
  let handle: SessionHandle;
  try {
    handle = await s.sessions.startSession({
      agent: "wright",
      model: FRAME_SESSION_MODEL,
      permissionMode: "default",
      cwd: s.store.dataDir,
      policy: { allowedTools: [KERNEL_TOOL_PREFIX + s.tool], allowedBashPrefixes: [], onlyAllowedTools: true, looking: true },
      prompt: s.prompt,
      ...(s.pictures === undefined ? {} : { pictures: s.pictures }),
      closeInputOnResult: true,
      startReason: { kind: "other", detail: { frame: s.tool === FRAME_PLAN_TOOL ? "idea" : "viewer", make: s.make } },
    });
  } catch (err) {
    return err instanceof AdmissionRefusedError ? (REFUSED[err.reason] ?? `Studio can’t start a session now (${err.reason})`) : `its session didn’t start: ${errorMessage(err)}`;
  }
  let taken = false;
  let late = false;
  const takers = takersOf(s.store);
  takers.set(handle.id, async (given) => {
    if (taken) return "you have answered already";
    const wrong = await s.take(given);
    taken ||= wrong === null;
    return wrong;
  });
  const stop = (): void => void s.sessions.stopSession(handle.id, { mode: "stop" }).catch(() => undefined);
  const timer = setTimeout(() => {
    late = true;
    stop();
  }, s.limitMs);
  timer.unref();
  if (!s.onStarted(handle.id)) stop();
  try {
    const status = await handle.done;
    return taken ? null : late ? "it took too long" : status === "completed" ? "it gave no answer" : status === "stopped" ? "it was stopped" : `its session ended: ${status}`;
  } catch (err) {
    return taken ? null : `its session ended: ${errorMessage(err)}`;
  } finally {
    clearTimeout(timer);
    takers.delete(handle.id);
  }
}

async function give(given: unknown, ctx: ContributedToolContext): Promise<{ readonly ok: true }> {
  const take = takersOf(ctx.store).get(ctx.sessionId);
  const wrong = take === undefined ? "nobody waits for this answer" : await take(given);
  if (wrong !== null) throw new Error(wrong);
  return { ok: true };
}

const part = z.object({ text: z.string().min(1).max(200), given: z.boolean() });

export const FRAME_SESSION_TOOLS: readonly ContributedTool[] = Object.freeze([
  defineTool({
    name: FRAME_PLAN_TOOL,
    description: "Give the picture's description. Once, and final.",
    shape: { parts: z.array(part.extend({ before: z.string().max(40) })).min(2).max(12), style: part, never: z.array(part).max(6), colours: z.array(z.string().max(7)).length(3) },
    handler: give,
  }),
  defineTool({
    name: FRAME_SEEN_TOOL,
    description: "Give your answers about the pictures, as the JSON you were asked for. Once, and final.",
    shape: { answer: z.string().min(2).max(60_000) },
    handler: ({ answer }, ctx) => give(answer, ctx),
  }),
]);
