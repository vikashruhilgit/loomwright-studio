// `kernel_notify(title, body, idempotency_key)`: an agent records a
// notification for the owner. Its text is stored as given and only ever shown
// as plain text (invariant 3). Imports only zod, the feature seam and kernel
// modules that never load the Agent SDK (the `studio` CLI loads this module).
import { z } from "zod";
import { defineTool } from "../features/contribution.js";
import { runStep } from "../loop/steps.js";
import { MAX_NOTIFICATION_BODY, MAX_NOTIFICATION_TITLE, recordNotification } from "./record.js";
import { words } from "../host/words.js";

/** What `kernel_notify` returns (the same value on a repeat with the same key). */
export interface KernelNotifyResult {
  readonly id: number;
  readonly deep_link: string;
  readonly delivery_status: string;
}

// A NUL is refused at argument validation, before the step runs (`recordNotification` refuses it too).
const noNul = (text: string): boolean => !text.includes("\u0000");
const NO_NUL = "must not contain a NUL character";

/**
 * D123: a command the owner would have to type: a Loomwright slash command, one of its scripts or lane subcommands, or
 * a headless `claude -p`. The owner never runs kernel internals or a CLI: Studio has a control for each (Resume on a
 * run's card, Continue on a stalled lane, Stop, Tell this lane). Live 2026-12-17: Manager 715 told the owner "To
 * continue, run: /loomwright:automate --resume automate-2026-12-09-005520".
 */
const OWNER_COMMAND = /(?:^|[\s`'"(])\/loomwright:[a-z-]+|\bautomate-(?:lanes|helpers|auto-resume|next-step|wave)\.sh\b|\blane-(?:launch|answer|remove)\b|\bclaude\s+-p\b/;

/** The command in `text` the owner would have to run (`OWNER_COMMAND`), or undefined. */
export function ownerCommandIn(text: string): string | undefined {
  return OWNER_COMMAND.exec(text)?.[0].trim();
}

/**
 * Runs as one work step keyed `ctx.stepKey(idempotency_key)`
 * (`kernel_notify:session-<id>:<key>`), so a repeat in the same session (also
 * after a resume or a restart) returns the first notification instead of
 * recording another. Source `agent:<the session's agent, or "unknown">`; the
 * `notification_created` event is linked to the session.
 */
export const notifyTool = defineTool({
  name: "kernel_notify",
  job: "notify_owner",
  get description() {
    return (
      `Send the owner a notification: a native ${words().system} notification plus an entry in studio notifications. Plain text, shown as given. ` +
        "Repeating a call with the same idempotency_key in this session returns the first result, even if other arguments differ. " +
        "Never give the owner a command to run (a slash command, a script, a CLI): a notification that names one is refused. Point to Studio's controls instead."
    );
  },
  shape: {
    title: z.string().min(1).max(MAX_NOTIFICATION_TITLE).refine(noNul, NO_NUL),
    body: z.string().max(MAX_NOTIFICATION_BODY).refine(noNul, NO_NUL),
    idempotency_key: z.string().min(1).max(200),
  },
  handler: (args, ctx): KernelNotifyResult => {
    const command = ownerCommandIn(`${args.title}\n${args.body}`);
    if (command !== undefined) {
      // Refused before the step runs, so a reworded call with the same key records its notification.
      throw new Error(
        `owner_command: the notification names a command for the owner to run (${command}). The owner never runs commands: say what happened and point to Studio's control instead ` +
          "(Continue on a stalled lane in the Lanes tab, Resume on the run's card), or say the kernel will resume the run when it will.",
      );
    }
    return runStep(
      ctx.store,
      ctx.stepKey(args.idempotency_key),
      () => {
        const agent = ctx.sessions.getSession(ctx.sessionId)?.agent;
        const source = `agent:${agent === undefined || agent === null || agent === "" ? "unknown" : agent}`;
        const row = recordNotification(ctx.store, { source, title: args.title, body: args.body, sessionId: ctx.sessionId }, ctx.now());
        return { id: row.id, deep_link: row.deep_link, delivery_status: row.delivery_status };
      },
      { now: ctx.now },
    );
  },
});
