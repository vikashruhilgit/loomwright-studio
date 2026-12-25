// The `automate` feature (phase 8): the kernel's mechanism for driving
// Loomwright's `/automate`, tracking the pull requests it parks and routing
// what the tracker finds. One contribution built from three parts, so each
// phase 8 item edits only the part it owns: `runner` gives a live playbook's own
// session the tools to hand tickets to `/automate` and to check a merge (item
// 09; no tool starts a session itself: prepare queues an event and the kernel
// starts the run through `./launch.ts`, which the brain's handler routes to, D44),
// `tracker` follows a PR through its states, and `routing` decides where a
// finding goes (fix, reply or answer). Mechanism only
// (invariant 1): the repo's merge policy is the user's, and the kernel never
// merges (invariant 4, D40).
// `startKernel` and `runCli` merge it through `SHIPPED_CONTRIBUTIONS`
// (`../features/index.ts`), eleventh and last, after phase 7's `gui`.
//
// The `studio` CLI loads it, so it imports only types, the feature seam, the
// console's part merge and its own parts (which may read the repo policy module,
// the GitHub connector row, the agent settings and registry readers and the
// loop's store helpers, all already in the registry's graph, and node
// `fs`/`path`): never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import { consoleContributionOf } from "../console/index.js";
import type { ConsolePart } from "../console/types.js";
import type { FeatureContribution } from "../features/contribution.js";
import { healthProposeTool } from "./health-propose.js";
import { machineWatchDue } from "./machine-watch.js";
import { QUESTION_TOOLS } from "./question-routing.js";
import { helpHoldsDueWork } from "../approvals/help-hold.js";
import { CARD_ADVICE_TOOLS, adviseHeldCardsDueWork } from "./card-advice.js";
import { routingPart } from "./routing.js";
import { wakeManagersDueWork } from "./run-events.js";
import { runnerPart } from "./runner.js";
import { runTiersRoute } from "./run-tiers.js";
import { STANDING_ANSWER_ROUTES, standingAnswersDueWork } from "../approvals/standing-answers.js";
import { trackerPart } from "./tracker.js";
import { finishedRunSessionsDueWork } from "./finished-run-sessions.js";
import { pageStartOutcomeDueWork } from "./page-start-outcome.js";

/** The contribution's name. */
export const AUTOMATE_NAME = "automate";

/** One sub-part of the `automate` contribution: the console's part shape. */
export type AutomatePart = ConsolePart;

/**
 * The runner part (item 09): `kernel_automate_prepare`, `kernel_automate_state`,
 * `kernel_automate_merge_check` and the held `kernel_merge_approval_request`,
 * built in `./runner.ts`. They help a live playbook's own session hand tickets to
 * `/automate` and check a merge; no tool starts a session or merges (prepare queues
 * the event `./launch.ts` turns into the kernel-started run, D44; its merge check's `go` queues the kernel's
 * merge run the same way, D45).
 */
export { runnerPart };

/**
 * The tracker part (item 10): one due work that keeps `pr_tracks` and the linked
 * task current, with a `pr_state_changed` event per change, built in `./tracker.ts`.
 * No tool, route or subcommand; it reads GitHub only after a `trigger_fired`.
 */
export { trackerPart };

/**
 * The routing part (item 10): `kernel_pr_route(repo, pr)`, built in `./routing.ts`.
 * Read-only: it answers where a fix may go (a live run's drain, a parked item's
 * command, `/loomwright:review-pr`, or a reply only) and pushes nothing.
 */
export { routingPart };

/**
 * The questions part (lq3, D57): the project Manager's three tools (`kernel_run_question_answer`,
 * `kernel_run_question_escalate`, `kernel_run_next_suggest`, `./question-routing.ts`) and the due work that wakes a
 * Manager once per run event (`./run-events.ts`). The owner's settings and answers routes are the cockpit's
 * (`../console/loomwright.ts`).
 */
export const questionsPart: AutomatePart = Object.freeze({
  name: "questions",
  // D169: plus the advise wake's own tool and the due work that wakes the Manager once to advise a card held for the owner.
  tools: Object.freeze([...QUESTION_TOOLS, ...CARD_ADVICE_TOOLS]),
  routes: Object.freeze([]),
  handlers: Object.freeze({}),
  // A help hold past its end goes first, so the same tick offers its card again (`../approvals/help-hold.ts`).
  dueWork: Object.freeze([helpHoldsDueWork, wakeManagersDueWork, adviseHeldCardsDueWork]),
});

/**
 * The standing-answers part (D120, `./standing-answers.ts`): the owner's "always answer this kind this way", made from a
 * question card, listed and undone in the project's settings, and the due work that answers a pending card with them
 * before the Manager's wake (merged before `questionsPart`, so its due work runs first in a tick). Also the read-only
 * tier figure (`./run-tiers.ts`): phases Loomwright's tier routing skipped per item of a run.
 */
export const standingAnswersPart: AutomatePart = Object.freeze({
  name: "standing-answers",
  tools: Object.freeze([]),
  routes: Object.freeze([...STANDING_ANSWER_ROUTES, { method: "GET" as const, path: "/automate/tiers/:run_id", handler: runTiersRoute }]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([(ctx: Parameters<typeof wakeManagersDueWork>[0]) => standingAnswersDueWork(ctx)]),
});

/**
 * The machine-watch part (D70): the machine watcher's always-held `kernel_health_propose` (`./health-propose.ts`) and
 * the due work that wakes it once per crossing of the owner's hold rule (`./machine-watch.ts`). The owner's switch route
 * is the cockpit's (`../console/loomwright.ts`).
 */
export const machineWatchPart: AutomatePart = Object.freeze({
  name: "machine-watch",
  tools: Object.freeze([healthProposeTool]),
  routes: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([(ctx: Parameters<typeof wakeManagersDueWork>[0]) => machineWatchDue(ctx.store, ctx.now)]),
});

/**
 * The finished-run sessions part (D128, `./finished-run-sessions.ts`): the due work that settles an `interrupted` run
 * session whose run is done, retired or gone to `abandoned`, so the Tasks board stops parking it.
 */
export const finishedRunSessionsPart: AutomatePart = Object.freeze({
  name: "finished-run-sessions",
  tools: Object.freeze([]),
  routes: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([finishedRunSessionsDueWork]),
});

/**
 * The page-start outcome part (D136, `./page-start-outcome.ts`): the due work that settles a page-started `/automate`
 * from what its session did, failing the start's card with one owner notification when the run never began.
 */
export const pageStartOutcomePart: AutomatePart = Object.freeze({
  name: "page-start-outcome",
  tools: Object.freeze([]),
  routes: Object.freeze([]),
  handlers: Object.freeze({}),
  dueWork: Object.freeze([pageStartOutcomeDueWork]),
});

/** Every part, in merge order: tools, routes, subcommands and due work keep this order. */
export const AUTOMATE_PARTS: readonly AutomatePart[] = Object.freeze([runnerPart, trackerPart, routingPart, standingAnswersPart, questionsPart, machineWatchPart, finishedRunSessionsPart, pageStartOutcomePart]);

/**
 * The contribution `parts` make: `name` always, and only the non-empty keys
 * beside it. The console's merge, reused as it is (one merge for every
 * feature's parts): it throws `ContributionConflictError` naming both parts
 * when two claim one handler kind, and leaves tool, route and subcommand
 * collisions to `mergeContributions`.
 */
export function automateContributionOf(parts: readonly AutomatePart[]): FeatureContribution {
  return Object.freeze({ ...consoleContributionOf(parts), name: AUTOMATE_NAME });
}

/** The shipped contribution: `AUTOMATE_PARTS` merged at module load (no part claims a handler kind, so it does not throw). */
export const automateContribution: FeatureContribution = automateContributionOf(AUTOMATE_PARTS);
