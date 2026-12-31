// The `triggers` feature (phase 2): agents create one-shot (`once`) and
// recurring (`cron`, in an IANA zone) triggers through kernel tools, and a
// playbook's trigger can be a `poll` (phase 6, `./poll.ts`); the
// kernel fires each scheduled instant at most once from its due work; the
// owner sees every trigger and turns any of them on or off (`studio
// triggers`, the `/triggers` routes). Mechanism only (invariant 1): no
// trigger is preinstalled, and what a trigger is for is the creator's.
// `startKernel` and `runCli` merge this contribution through
// `SHIPPED_CONTRIBUTIONS` (`../features/index.ts`).
//
// The `studio` CLI loads it, so nothing reachable from here may import the
// Agent SDK, the session manager or `kernel.ts` (pinned in
// `kernel/test/feature-seams.test.ts`): besides zod, `node:readline` and
// type-level kernel modules (`../integrations/types.js` among them, for the
// poll's `GitHubClient`), its runtime imports are its own files,
// `../features/contribution.js` (`defineTool`), `../loop/steps.js`,
// `../loop/queue.js`, `../loop/internal.js`, `../api/kill-switch.js`,
// `../console/pause.js` and `../notifications/record.js`, which import only
// each other, `../loop/types.js` and the store's types.
//
// The due work fires the time-based triggers (`fireDueTriggers`), then the
// polls (`firePollTriggers`, with the loop's `DueWorkContext.github`). Both
// run every tick even when the first throws; after both, a lone failure is
// rethrown as is and two are thrown as one error naming both, so the loop
// records one `due_work_failed` that loses neither.
import type { DueWorkFn, FeatureContribution } from "../features/contribution.js";
import { clip, errorMessage } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { triggersSubcommand } from "./cli.js";
import { triggerRoutes } from "./routes.js";
import { POLL_LANES, firePollTriggers } from "./poll.js";
import type { PollLane } from "./poll.js";
import { fireDueTriggers } from "./store.js";
import { triggerTools } from "./tools.js";

export { TRIGGER_TOOL_NAMES } from "./tools.js";
export { TRIGGERS_HELP, TRIGGERS_SUBCOMMAND, formatTriggers, triggersSubcommand } from "./cli.js";
export type { TriggersSubcommandDeps } from "./cli.js";
export { MAX_CRON_LENGTH, checkTimeZone, formatZoned, nextCronFire, parseCron } from "./cron.js";
export type { CronSchedule } from "./cron.js";
export {
  MAX_COUNTED_INSTANTS,
  MAX_TRIGGER_TEXT,
  TRIGGER_ACTIONS,
  TRIGGER_AUDIT_KINDS,
  TRIGGER_KINDS,
  TRIGGER_RESULTS,
  TRIGGER_TOGGLERS,
  TriggerError,
  fireDueTriggers,
  getTrigger,
  listTriggers,
  registerTrigger,
  removeTrigger,
  setTriggerEnabled,
  updateTriggerSpec,
} from "./store.js";
export type { TriggerErrorCode, TriggerFireOutcome, TriggerResult, TriggerSpec, TriggerView } from "./store.js";
export { MAX_POLL_ITEMS, POLL_FILTER_KEYS, POLL_SOURCES, fetchPollItems, firePollTriggers, githubConnectorState, parsePollSpec } from "./poll.js";
export type { ConnectorState, Fetched, PollFireOutcome } from "./poll.js";

/** The longest a tick waits for its polls: one that answers at once is told in that tick, a slow one never holds the loop. */
export const POLL_TICK_WAIT_MS = 200;

const pollsOut: Readonly<Record<PollLane, WeakMap<Store, { failed?: unknown }>>> = { services: new WeakMap(), pages: new WeakMap() };

/**
 * Run `poll`, one at a time per store and lane, and wait for it `POLL_TICK_WAIT_MS` at most. The rest goes on beside the loop: what
 * it finds is written in one transaction, which reads the trigger, the kill switch and the pauses again first. A failure
 * that comes later is thrown by the next tick, so it is recorded as before.
 */
export async function pollsOffTick(store: Store, poll: () => Promise<unknown>, lane: PollLane = "services"): Promise<void> {
  const outs = pollsOut[lane];
  const out = outs.get(store);
  if (out !== undefined) {
    if (!("failed" in out)) return;
    outs.delete(store);
    throw out.failed;
  }
  const mine: { failed?: unknown } = {};
  outs.set(store, mine);
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = poll().then(
    () => void outs.delete(store),
    (err: unknown) => {
      if (late) mine.failed = err;
      else {
        outs.delete(store);
        throw err;
      }
    },
  );
  try {
    await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(() => ((late = true), resolve()), POLL_TICK_WAIT_MS)))]);
  } finally {
    clearTimeout(timer);
  }
}

export const triggersContribution: FeatureContribution = Object.freeze({
  name: "triggers",
  tools: triggerTools,
  routes: triggerRoutes,
  subcommands: Object.freeze([triggersSubcommand()]),
  dueWork: Object.freeze<DueWorkFn[]>([
    async ({ store, now, github }) => {
      // A failing time-based trigger never skips a due poll in the same tick, nor the reverse.
      const failures: unknown[] = [];
      try {
        fireDueTriggers(store, now());
      } catch (err) {
        failures.push(err);
      }
      const polled = await Promise.allSettled(POLL_LANES.map((lane) => pollsOffTick(store, () => firePollTriggers(store, github, now(), undefined, undefined, [lane]), lane)));
      for (const p of polled) if (p.status === "rejected") failures.push(p.reason);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new Error(clip(failures.map(errorMessage).join("; ")));
    },
  ]),
});
