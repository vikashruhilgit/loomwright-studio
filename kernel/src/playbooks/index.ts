// The `playbooks` feature (phase 3): one contribution built from one part per
// sub-file, so each phase 3 item edits only the sub-file(s) it owns: item 02
// `drafts.ts`, item 07 `dry-run.ts` and `enable.ts`, item 08 `runs.ts`.
// A part is empty until its item fills it in; today `drafts` is filled (the
// playbook tools, the `/playbooks` routes, the `list` / `show` / `set` / `off`
// verbs and the mirror resync's due work) and so is `runs` (the run-now
// route and the `run` verb). Mechanism only
// (invariant 1): no playbook ships preinstalled. `startKernel` and `runCli`
// merge it through `SHIPPED_CONTRIBUTIONS` (`../features/index.ts`).
//
// The `studio` CLI loads it, so it imports only types and zod and the feature
// seam: never the Agent SDK, the session manager or `kernel.ts`
// (`kernel/test/feature-seams.test.ts` pins the registry's module graph).
import { ContributionConflictError, InvalidContributionError } from "../features/contribution.js";
import type {
  CliApiClient,
  CliSubcommandOutput,
  ContributedRoute,
  ContributedSubcommand,
  ContributedTool,
  DueWorkFn,
  FeatureContribution,
} from "../features/contribution.js";
import type { EventHandler, EventKind } from "../loop/types.js";
import { draftsPart } from "./drafts.js";
import { dryRunPart } from "./dry-run.js";
import { enablePart } from "./enable.js";
import { runsPart } from "./runs.js";
import type { PlaybookPart, PlaybookVerb } from "./types.js";

/** The contribution's name, and the `studio playbooks` command word. */
export const PLAYBOOKS_NAME = "playbooks";

/** The verb that prints the help, whatever the parts register (a part may not claim it). */
export const PLAYBOOKS_HELP_VERB = "help";

/** Every part, in merge order: tools, routes and verbs keep this order. */
export const PLAYBOOK_PARTS: readonly PlaybookPart[] = Object.freeze([draftsPart, dryRunPart, enablePart, runsPart]);

/** The parts joined: tools, routes and due work in part order, the verbs of the one subcommand, the handlers. */
export interface MergedPlaybookParts {
  readonly tools: readonly ContributedTool[];
  readonly routes: readonly ContributedRoute[];
  readonly verbs: readonly PlaybookVerb[];
  readonly handlers: Readonly<Partial<Record<EventKind, EventHandler>>>;
  readonly dueWork: readonly DueWorkFn[];
}

/**
 * Join `parts` in order. Throws `ContributionConflictError` naming both parts
 * as owners when two parts claim one verb (`part: "subcommand"`, the name
 * `playbooks <verb>`) or one handler kind (`part: "handler"`), and
 * `InvalidContributionError` for a verb named `help` (the built-in help).
 * Tools and routes are checked by `mergeContributions`, like any feature's.
 */
export function mergePlaybookParts(parts: readonly PlaybookPart[]): MergedPlaybookParts {
  const verbOwners = new Map<string, string>();
  const handlerOwners = new Map<string, string>();
  const tools: ContributedTool[] = [];
  const routes: ContributedRoute[] = [];
  const verbs: PlaybookVerb[] = [];
  const handlers: Partial<Record<EventKind, EventHandler>> = {};
  const dueWork: DueWorkFn[] = [];
  for (const part of parts) {
    tools.push(...part.tools);
    routes.push(...part.routes);
    dueWork.push(...(part.dueWork ?? []));
    for (const verb of part.verbs) {
      if (verb.name === PLAYBOOKS_HELP_VERB) {
        throw new InvalidContributionError(PLAYBOOKS_NAME, "subcommand", `part ${part.name}: the verb "${PLAYBOOKS_HELP_VERB}" is the built-in help`);
      }
      const first = verbOwners.get(verb.name);
      if (first !== undefined) throw new ContributionConflictError("subcommand", `${PLAYBOOKS_NAME} ${verb.name}`, [first, part.name]);
      verbOwners.set(verb.name, part.name);
      verbs.push(verb);
    }
    for (const kind of Object.keys(part.handlers) as EventKind[]) {
      const first = handlerOwners.get(kind);
      if (first !== undefined) throw new ContributionConflictError("handler", kind, [first, part.name]);
      handlerOwners.set(kind, part.name);
      handlers[kind] = part.handlers[kind];
    }
  }
  return Object.freeze({
    tools: Object.freeze(tools),
    routes: Object.freeze(routes),
    verbs: Object.freeze(verbs),
    handlers: Object.freeze(handlers),
    dueWork: Object.freeze(dueWork),
  });
}

/**
 * `studio playbooks <verb>`, then each verb's help line with a leading
 * `studio playbooks ` removed (so the joined line stays within the 200
 * characters a subcommand's help may have), joined with ` | ` (one line).
 * Each verb's own `help` (its usage line) is unchanged.
 */
export function playbooksHelp(verbs: readonly PlaybookVerb[]): string {
  const prefix = `studio ${PLAYBOOKS_NAME} `;
  return [`studio ${PLAYBOOKS_NAME} <verb>`, ...verbs.map((v) => (v.help.startsWith(prefix) ? v.help.slice(prefix.length) : v.help))].join(" | ");
}

/**
 * The `studio playbooks` subcommand over `verbs`. No verb, or `help`: the help
 * line (then `no verbs yet` when there are none) on stdout, 0. An unknown
 * verb: one line naming it, then the help, on stderr, 2. A known verb runs
 * with the remaining args. The shell itself never calls the API.
 */
export function playbooksSubcommand(verbs: readonly PlaybookVerb[]): ContributedSubcommand {
  const help = playbooksHelp(verbs);
  return Object.freeze({
    name: PLAYBOOKS_NAME,
    help,
    async run(args: readonly string[], client: CliApiClient, output: CliSubcommandOutput): Promise<number> {
      const [verb, ...rest] = args;
      if (verb === undefined || verb === PLAYBOOKS_HELP_VERB) {
        output.stdout.write(`${help}\n${verbs.length === 0 ? "no verbs yet\n" : ""}`);
        return 0;
      }
      const known = verbs.find((v) => v.name === verb);
      if (known === undefined) {
        output.stderr.write(`studio ${PLAYBOOKS_NAME}: unknown verb ${JSON.stringify(verb)}\n${help}\n`);
        return 2;
      }
      return known.run(rest, client, output);
    },
  });
}

/**
 * The contribution `parts` make: only the non-empty keys (`name` and
 * `subcommands` always; `tools`, `routes`, `handlers` and `dueWork` when a
 * part has some), like the phase 2 features. `dueWork` is the parts' due work
 * concatenated in part order.
 */
export function playbooksContributionOf(parts: readonly PlaybookPart[]): FeatureContribution {
  const merged = mergePlaybookParts(parts);
  const handlers = merged.handlers as Readonly<Record<string, EventHandler>>;
  return Object.freeze({
    name: PLAYBOOKS_NAME,
    ...(merged.tools.length > 0 ? { tools: merged.tools } : {}),
    ...(merged.routes.length > 0 ? { routes: merged.routes } : {}),
    subcommands: Object.freeze([playbooksSubcommand(merged.verbs)]),
    ...(Object.keys(handlers).length > 0 ? { handlers } : {}),
    ...(merged.dueWork.length > 0 ? { dueWork: merged.dueWork } : {}),
  });
}

/** The shipped contribution: `PLAYBOOK_PARTS` merged at module load (the parts claim distinct verbs, so it does not throw). */
export const playbooksContribution: FeatureContribution = playbooksContributionOf(PLAYBOOK_PARTS);

/** The shipped `studio playbooks` help line: `studio playbooks <verb>`, then each verb's help without its `studio playbooks ` (one line, at most 200 characters). */
export const PLAYBOOKS_HELP: string = playbooksHelp(mergePlaybookParts(PLAYBOOK_PARTS).verbs);

export { PLAYBOOK_TOOL_NAMES, PLAYBOOK_VERB_HELP, draftsPart, formatPlaybook, formatPlaybooks, playbookRoutes, playbookTools, playbookVerbs, resyncPlaybookMirrors } from "./drafts.js";
export type { PlaybookVerbDeps } from "./drafts.js";
export { PLAYBOOK_SLUG_PATTERN, PlaybookMirrorPathError, mirrorPath, mirrorRelativePath, renderPlaybookMirror, writePlaybookMirror } from "./mirror.js";
export type { MirrorTrigger } from "./mirror.js";
export {
  CLEAR_VALUE,
  MAX_PLAYBOOK_INTENT,
  MAX_PLAYBOOK_MODEL,
  MAX_PLAYBOOK_NAME,
  MAX_SLUG_BASE,
  PLAYBOOK_AUDIT_KINDS,
  PLAYBOOK_CHANGE_FIELDS,
  PLAYBOOK_POLICY_FIELDS,
  PlaybookError,
  archivePlaybook,
  checkPolicyValue,
  createPlaybook,
  disablePlaybook,
  getPlaybook,
  linkedTriggerOf,
  listPlaybookVersions,
  listPlaybooks,
  parseOwnerPolicyValue,
  refuseIfOwnerTurnedOff,
  restorePlaybook,
  setPlaybookPolicy,
  slugBase,
  updatePlaybook,
} from "./store.js";
export type {
  ArchivePlaybookParams,
  CreatePlaybookParams,
  DisablePlaybookParams,
  ListPlaybooksParams,
  PlaybookChange,
  PlaybookChangeField,
  PlaybookChanges,
  PlaybookErrorCode,
  PlaybookListing,
  PlaybookPolicyField,
  PlaybookRow,
  PlaybookTriggerInput,
  PlaybookVersion,
  SetPlaybookPolicyParams,
  UpdatePlaybookParams,
} from "./store.js";
export { dryRunPart } from "./dry-run.js";
export { enablePart } from "./enable.js";
export { runsPart } from "./runs.js";
export { DEDUPE_KEY_FIELDS, PLAYBOOK_PRIORITIES, PLAYBOOK_RUN_KINDS, PLAYBOOK_STATUSES, POLICY_SETTERS } from "./types.js";
export type { DedupeKeyField, PlaybookPart, PlaybookPriority, PlaybookRunKind, PlaybookStatus, PlaybookVerb, PolicySetter } from "./types.js";
