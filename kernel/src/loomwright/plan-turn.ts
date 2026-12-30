// D293: a queued run's plan, checked again when its turn comes. A run can wait for hours behind another, and by then
// that run, or one started outside Studio, may hold or have finished some of its items. The launch calls this once
// nothing else holds the start back: what another unfinished run holds, or is done, is left out by the same check as a
// start (`planReadiness`), the queued event is pointed at a list of the rest, and the owner is told. With nothing left
// the launch starts nothing.
//
// Only a page start's run (the project's Manager's): a ticket playbook decides for itself what counts as done
// (invariant 1). Changing the event before the session starts makes a redelivery read the shorter list, so it is cut
// once and a refusal of the start (a budget, a pause) repeats nothing.
import { resolve } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { MAX_NOTIFICATION_BODY, recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { readBacklogPlans } from "../automate/run-history.js";
import { removePickedList, writePickedList } from "../automate/picked-list.js";
import { metaReadOf } from "./meta-mirror.js";
import { leftOutWords, nothingLeftWords, planReadiness } from "./picked-items.js";

/** The code of a launch that starts nothing because no item is left; its words follow the colon (`page-start-outcome.ts`). */
export const NOTHING_LEFT = "nothing_left";

/** The event a queued run's turn appends when it leaves items out. */
export const PLAN_LEFT_OUT_EVENT = "automate_run_items_left_out";

/** What the launch does with a queued run's plan: start as it is, read this list instead, or start nothing. */
export type PlanAtTurn = { readonly kind: "as_is" } | { readonly kind: "list"; readonly backlog: string } | { readonly kind: "nothing"; readonly why: string };

/** The page start whose queued run is `queueId`, by its own outcome (`queuedOutcome`, `actions.ts`), or undefined. */
function startOf(store: Store, queueId: number): number | undefined {
  return store
    .prepare<[string, string], number>("SELECT id FROM loomwright_action_runs WHERE action = 'automate' AND status = 'done' AND (outcome = ? OR outcome LIKE ?) ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(`queued: run queue ${queueId}`, `queued: run queue ${queueId},%`);
}

/** Check the plan of queued page run `queueId` as its turn comes. A plan doc that can't be read starts as it always did. */
export function planAtTurn(store: Store, queueId: number, run: { readonly workspace_id: number; readonly checkout: string; readonly backlog: string }, now: Date): PlanAtTurn {
  const workspace = { id: run.workspace_id, path: run.checkout };
  const plan = readBacklogPlans(run.checkout, [], metaReadOf(store.dataDir, workspace).read).find((p) => p.kind === "plan" && resolve(run.checkout, p.path) === resolve(run.backlog));
  if (plan === undefined || plan.items.length === 0) return { kind: "as_is" };
  const ready = planReadiness(store, workspace, plan.items, { queue: false });
  if (ready.start.length === 0) {
    removePickedList(run.checkout, run.backlog);
    return { kind: "nothing", why: nothingLeftWords(ready.left_out) };
  }
  if (!ready.needs_list) return { kind: "as_is" };
  const words = leftOutWords(ready.left_out) as string;
  const backlog = writePickedList(run.checkout, ready.start, now, plan.path);
  try {
    store.transaction(() => {
      store.prepare("UPDATE event_queue SET payload_json = json_set(payload_json, '$.automate_run.backlog', ?) WHERE id = ?").run(backlog, queueId);
      const start = startOf(store, queueId);
      if (start !== undefined) store.prepare("UPDATE loomwright_action_runs SET args = json_set(args, '$.left_out', ?) WHERE id = ? AND json_valid(args)").run(words, start);
      appendEvent(store, PLAN_LEFT_OUT_EVENT, { sessionId: null, taskId: null }, { queue_id: queueId, action_run: start ?? null, workspace_id: run.workspace_id, items: ready.start, left_out: ready.left_out.map((i) => ({ path: i.path, place: i.place })) }, now.toISOString());
      recordNotification(store, { source: "kernel:run-items", title: "Your queued run starts without some items", body: `They went somewhere else while the run waited. ${words}`.slice(0, MAX_NOTIFICATION_BODY), about: { checkout: run.checkout } }, now);
    });
  } catch (err) {
    removePickedList(run.checkout, backlog);
    throw err;
  }
  // The list this run was queued with, when Studio wrote one: nothing reads it any more.
  removePickedList(run.checkout, run.backlog);
  return { kind: "list", backlog };
}
