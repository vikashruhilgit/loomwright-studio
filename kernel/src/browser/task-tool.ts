// The tool a member starts a browser task with, from Chat (D230, step 6):
//
//   tool  kernel_browser_task(task, model?)
//
// - It gives a sentence and at most a wish for a model. The agent, the session and the message come from the kernel, the
//   sites, limits and permission from the owner's Edit form (`./start.ts`).
// - Only in answer to the owner's own message, and once for each. So a page that got into a report, a trigger, a playbook or
//   another agent can't start one, and no task leads to the next by itself.
// - It answers at once. What came of the task is a message of its own later (`tellMember`, `./looking.ts`), so no chat
//   waits for a page.
//
// It is in no contribution, so in no tool list the owner grants from. The message handler adds it to the turn that answers
// the owner, in memory only, while the browser is on for that agent (`../brain/handler.ts`), and only such a turn lists it.
import { z } from "zod";
import { readAgentSettings } from "../agents/settings.js";
import { isOwnerSource } from "../brain/context.js";
import type { ModelRow } from "../detect/models.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedTool, ContributedToolContext } from "../features/contribution.js";
import { TASK_MAX, cleanLine } from "./looking.js";
import { askModel, askedFor } from "./model-question.js";
import { startBrowserTask } from "./start.js";

export const BROWSER_TASK_TOOL_NAME = "kernel_browser_task";
export const BROWSER_TASK_FULL_NAME = `mcp__kernel__${BROWSER_TASK_TOOL_NAME}`;

/** Whether the owner has turned the browser on for `agent`, read now. False when its settings can't be read. */
export function mayBrowse(dataDir: string, agent: string): boolean {
  try {
    const read = readAgentSettings(dataDir, agent);
    return read.ok && read.settings.browser !== undefined && read.settings.browser.access !== "off";
  } catch {
    return false;
  }
}

type Refusal = { readonly started: false; readonly error: string; readonly message: string };
const no = (error: string, message: string): Refusal => ({ started: false, error, message: `${message} Nothing was opened.` });

/** The owner's message this session answers, or undefined when it answers anything else. */
function ownerMessageOf({ store, sessionId }: ContributedToolContext, agent: string): number | undefined {
  const row = store.prepare<[number, string], { id: number; source: string }>("SELECT id, source FROM brain_messages WHERE session_id = ? AND agent = ? ORDER BY id DESC LIMIT 1").get(sessionId, agent);
  return row !== undefined && isOwnerSource(row.source) ? row.id : undefined;
}

/** `models`: what Studio's provider offers, for the names in the owner's message. */
export const browserTaskTool = (models: () => Promise<readonly ModelRow[]>): ContributedTool =>
  defineTool({
    name: BROWSER_TASK_TOOL_NAME,
    description:
      "Look something up on public web pages in Studio's own browser. A separate session opens the pages, signed in to nothing, and only reads: it presses no button and sends no form. " +
      "Use it when the owner asks for something that needs the web, or names a public page. First tell the owner in one sentence that you open it in your own page, signed out. " +
      "task: one sentence with all that session needs, addresses included, because it is told nothing else. The sites it opens can see what it looks for, so put nothing private in it: no names from the owner's files or mail, no numbers, no secrets. " +
      "A page only the owner can see, because they are signed in, can't be read this way: say so instead of trying. " +
      "model: only if the owner's settings let you choose and the task needs it. " +
      "It returns at once with {started, id}. The report comes later as a new message to you: don't wait or poll for it, end your turn. " +
      "One task for each message of the owner's, and one at a time. The owner may have to pick the model first, on a card: then nothing has started yet. If it is refused, tell the owner why in plain words. A site that forbids this stays closed: never suggest a way round.",
    shape: { task: z.string().min(1).max(TASK_MAX), model: z.string().min(1).max(200).optional() },
    handler: async ({ task, model }, ctx) => {
      const { store, sessions, sessionId, now } = ctx;
      const agent = sessions.getSession(sessionId)?.agent ?? null;
      if (agent === null || sessions.startSession === undefined) return no("not_available", "A browser task can't be started from here.");
      const askedIn = ownerMessageOf(ctx, agent);
      if (askedIn === undefined) return no("owner_did_not_ask", "A browser task starts only in answer to the owner's own message.");
      const before = store.prepare<[number], number>("SELECT id FROM browser_tasks WHERE asked_message = ? AND session_id IS NOT NULL LIMIT 1").pluck().get(askedIn);
      if (before !== undefined) return { started: false, error: "one_per_message", message: `Task ${before} was already started for this message. Its report comes as a new message.` };
      if (askedFor(store, askedIn) !== undefined) return { started: false, error: "one_per_message", message: "The owner was already asked which model to use for this message. End your turn." };
      const rows = await models();
      const answer = await startBrowserTask({ store, sessions: { startSession: sessions.startSession.bind(sessions), stopSession: (id) => sessions.stopSession(id) }, now }, { agent, session: sessionId, task: cleanLine(task), wanted: model, models: rows, askedIn });
      if (answer.ok) return { started: true, id: answer.id, message: "It works in the background, and the owner can stop it. The report comes as a new message to you, so end your turn." };
      if (answer.error === "ask_model") {
        const { suggested, saved, running } = answer as Extract<typeof answer, { error: "ask_model"; running: string }>;
        // Two calls at once: the check above came before a wait.
        if (askedFor(store, askedIn) === undefined) askModel(store, { agent, task: cleanLine(task), session: sessionId, message: askedIn, suggested, saved, running, rows }, now());
        return no("waits_for_owner", "The owner picks the model for this task first. A card in Studio asks them, and it starts when they answer. You get a new message: the report, or that it did not start. Tell the owner that the card waits, then end your turn.");
      }
      return no(answer.error, answer.message);
    },
  });
