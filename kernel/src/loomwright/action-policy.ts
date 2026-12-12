// The session policy a cockpit command start runs under (lc-2, lc-5, AC9, D53), derived from what the install declares
// about the command (`cockpitStartPolicy`; owner, 2026-12-11: read what Loomwright declares, not hand-kept lists):
//
// - Its effect: the start's own (`startEffect`): the declared `effect_by` of the module or subcommand word in first
//   position and of each flag the start names (the strongest of them), else `effect_by.default`, else the command's `effect` (`outward` when nothing
//   declares one). So `setup base-branch` is `local-write` on 18.16.0, which declares `outward` for `setup` as a whole.
// - Its tools and Bash prefixes: the effect class's frozen set. `read`: the Claude read tools, `Skill` and
//   `AskUserQuestion` (held in Approvals by the rail), Bash for read-only programs and git / gh reads. `local-write`:
//   `read` plus `Write` / `Edit`, local git (no push, fetch or merge) and checkout-confined file operations; no `gh`
//   write. `outward`: the D44/D45 run policy (`REVIEW_PR_RUN_POLICY` for `review-pr`, else `AUTOMATE_RUN_POLICY`,
//   whose driver never takes a merge or trust flag). A cockpit start never runs the merge entry.
// - Its Loomwright scripts, each admitted by exact path under the session's own install (the session manager admits
//   `bash <path>` per name, never `bash` as a prefix): the declared `scripts`, plus `scripts_by` for the module the
//   start names (every module's when it names none or an unknown one), plus an outward class's run-policy scripts.
//   An install that declares no scripts falls back to the lists below, read by hand from Loomwright 18.3.0.
// - The safety kernel's fixed rules, which a declaration can only narrow (invariant 3): `NEVER_ADMITTED_SCRIPTS`
//   (eval, force-unlock, a spawned `claude`, a merge past the kernel, owner rulings) are never admitted, and a start
//   that needs one is `policy_blocked`; `HELD_LOOMWRIGHT_SCRIPTS` (`bash -c` of file-borne lines, project code,
//   persistent memory, outward posts, user-scope config) and every declared `approval_steps` entry are held by the
//   approval gate as one card per call (`heldLoomwrightSteps`), never refused and never "run it yourself".
//
// None of this changes the rail or the gate: a merge stays `merge_blocked`, a protected kernel path is denied, a fixed
// subcommand (`meta-sync.sh push`, `automate-helpers.sh trail-pr`, ...) is denied before any hold, a push is held.
//
// The fallback lists (an install that declares no scripts) were read from 18.3.0 (`grep -ohE
// 'scripts/[A-Za-z0-9_.-]+\.sh'` over each command file, then each script read for a push, a `gh` write, a spawned
// `claude`, an `eval`, a webhook or a force-unlock). A command that calls a script not listed is denied that call.
//
// Known exposure, shared with the run policies (`../automate/launch.ts`): a listed git read still has forms that
// write a file the rail does not read (`git diff --output=<path>`); the rail would have to read arguments.
//
// Imports only `../automate/launch.ts` (CLI-safe: never the Agent SDK, the session manager or `kernel.ts`) and types.
import { AUTOMATE_RUN_POLICY, MERGE_PARKED_RUN_POLICY, REVIEW_PR_RUN_POLICY } from "../automate/launch.js";
import type { HeldLoomwrightStep, ToolPolicy } from "../sessions/types.js";
import type { CockpitEffect, CommandApprovalStep, ResolvedCommandEffect } from "./cockpit-contract.js";

export { AUTOMATE_RUN_POLICY, MERGE_PARKED_RUN_POLICY, REVIEW_PR_RUN_POLICY };

/** The Claude tools a `read` command may use: reads, its skill, and a question (held in Approvals). */
const READ_TOOLS: readonly string[] = Object.freeze(["Skill", "Read", "Glob", "Grep", "Bash", "AskUserQuestion"]);

/** The Bash prefixes a `read` command may run: read-only programs and git / gh reads (never bare `git` or `gh`). */
const READ_BASH_PREFIXES: readonly string[] = Object.freeze([
  "git status", "git diff", "git log", "git show", "git rev-parse", "git ls-files", "git ls-tree", "git merge-base",
  "gh pr view", "gh pr list", "gh pr diff", "gh pr checks", "gh pr status", "gh issue view", "gh issue list",
  "gh repo view", "gh auth status", "gh run view", "gh run list",
  "ls", "cat", "pwd", "date", "test", "wc", "head", "tail", "grep", "jq", "od",
]);

/** The Loomwright scripts a `read` command may run (18.3.0: `agent-help`, `code-reviewer`, `red-team-reviewer`), readers only. */
export const COCKPIT_READ_SCRIPTS: readonly string[] = Object.freeze([
  "classify-risk.sh", "fix-floor.sh", "module-shape-facts.sh", "read-project-memory.sh", "read-rules.sh", "rules-gate-verdict.sh",
]);

/** What a `local-write` command adds: the file tools, local git, checkout-confined file operations. */
const LOCAL_WRITE_TOOLS: readonly string[] = Object.freeze([...READ_TOOLS, "Write", "Edit"]);

const LOCAL_WRITE_BASH_PREFIXES: readonly string[] = Object.freeze([
  ...READ_BASH_PREFIXES,
  "git add", "git commit", "git checkout", "git switch", "git branch", "git stash", "git worktree", "git rm", "git mv",
  "mkdir", "rm", "mv", "sleep",
]);

/**
 * The Loomwright scripts a `local-write` command may run (18.3.0: `handoff`, `insights`, `launch-pad`, `obsidian`,
 * `pr-postmortem`, `propose`, `rules`, `telemetry`, and the `setup` modules that write only inside the project:
 * `base-branch` and `providers` (`.supervisor/config.json`), `rules` (`.agent/rules/`); `capability-check` names none):
 * the read scripts plus the local builders and writers. Every script a command's file names is either here, in
 * `COCKPIT_COMMAND_SCRIPT_NEEDS` / `COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS` (left out on purpose), or in the test's
 * doc-only list; `kernel/test/loomwright-command-scripts.test.ts` fails on a script none of them names (lc-5).
 */
export const COCKPIT_LOCAL_WRITE_SCRIPTS: readonly string[] = Object.freeze([
  ...COCKPIT_READ_SCRIPTS,
  "build-handoff.sh", "build-feature-scorecard.sh", "build-insights.sh", "build-loop-evidence.sh", "curation-status.sh",
  "phase-timing.sh", "measure-heal-signal.sh", "emit-token-ledger.sh", "launch-pad-phase.sh", "build-vault.sh",
  "pr-postmortem-gather.sh", "propose-common.sh", "propose-domain.sh", "propose-from-verify.sh", "propose-product.sh",
  "propose-scorecard.sh", "propose-work.sh", "build-floor.sh", "read-product.sh", "add-rule.sh", "audit-rules.sh",
  "rules-audit-line.sh", "resolve-egress-config.sh",
  "setup-base-branch.sh", "setup-routing.sh", "seed-rules.sh",
]);

/** A `read` cockpit command's session policy. Frozen; never read from or written into a charter or settings file. */
export const COCKPIT_READ_POLICY: ToolPolicy = Object.freeze({
  allowedTools: READ_TOOLS,
  allowedBashPrefixes: READ_BASH_PREFIXES,
  loomwrightScripts: COCKPIT_READ_SCRIPTS,
});

/** A `local-write` cockpit command's session policy. Frozen; never read from or written into a charter or settings file. */
export const COCKPIT_LOCAL_WRITE_POLICY: ToolPolicy = Object.freeze({
  allowedTools: LOCAL_WRITE_TOOLS,
  allowedBashPrefixes: LOCAL_WRITE_BASH_PREFIXES,
  loomwrightScripts: COCKPIT_LOCAL_WRITE_SCRIPTS,
});

/** The command whose outward runs take `REVIEW_PR_RUN_POLICY` (it heals and never merges). */
const REVIEW_PR_COMMAND = "review-pr";

/**
 * The frozen policy a cockpit command `command` with effect `effect` runs under when its install declares no scripts:
 * `read` and `local-write` their own, `outward` (or `null`: nothing declares it, so the strongest) the D44/D45 run
 * policy for the command. The base `cockpitStartPolicy` builds on. Pure.
 */
export function cockpitCommandPolicy(effect: CockpitEffect | null, command: string): ToolPolicy {
  if (effect === "read") return COCKPIT_READ_POLICY;
  if (effect === "local-write") return COCKPIT_LOCAL_WRITE_POLICY;
  return command === REVIEW_PR_COMMAND ? REVIEW_PR_RUN_POLICY : AUTOMATE_RUN_POLICY;
}

// ---- The safety kernel's fixed script rules (invariant 3) -----------------------------------------------------------

/**
 * Scripts no cockpit session is ever admitted, whatever a declaration says (the declaration narrows, never widens):
 * each is the fixed exception named, read from the run exclusions (`../automate/run-exclusions.ts`). A command that
 * cannot finish without one is `policy_blocked`.
 */
export const NEVER_ADMITTED_SCRIPTS: Readonly<Record<string, string>> = Object.freeze({
  "proc-registry.sh": "runs eval",
  // Its `act` runs any picked row, a `force-unlock` row included; the guarded `janitor-act` action runs it from the
  // kernel instead, row by row, after refusing any force-unlock row (`actions.ts`).
  "janitor-report.sh": "can break the run lock (force-unlock rows)",
  "dispatch-pr-review.sh": "starts a claude process the kernel does not own",
  "dispatch-pr-postmortem.sh": "starts a claude process the kernel does not own",
  "hook-dispatch-on-pr-create.sh": "starts a claude process the kernel does not own",
  "automate-merge-watch.sh": "merges past the kernel's merge check",
  "automate-wave.sh": "builds and merges wave PRs past the kernel's merge check",
  // Only a parallel run's coordinator runs it, as its own detached child for its own run (`AUTOMATE_PARALLEL_RUN_POLICY`).
  "lane-sampler.sh": "runs only as a parallel coordinator's own wave sampler",
  // 28q (owner, 2026-12-06): it reaches an external budget CLI and history store past the kernel.
  "automate-budget.sh": "reaches an external budget store past the kernel (owner ruling 28q)",
  "adapters/usage-budget.sh": "reaches an external budget store past the kernel (owner ruling 28q)",
});

/**
 * The never-admitted scripts that block a start when its command names them: each is the command's own engine, so a
 * session without it has nothing to run (`janitor` is its report, run by the kernel's guarded `janitor-act` instead).
 * Any other never-admitted script a declaration names is an optional path the session's call is refused on, as it is
 * on today's runs: `dispatch-pr-review.sh` (`/automate`, `/autonomous` and `/supervisor` drain through the owned
 * `/review-pr` instead) and the 28q usage-budget check (`/review-pr`, `/launch-pad`, `/autonomous`; 28q: "only the
 * session's direct call is refused"). Live evidence, Loomwright #1162 at ce8295e8 (2026-12-11).
 */
const BLOCKS_THE_START: ReadonlySet<string> = new Set(["janitor-report.sh", "proc-registry.sh"]);

/** Why `script` (relative to `scripts/`) is never admitted, matched as written and by its file name; else `undefined`. */
export function neverAdmittedWhy(script: string): string | undefined {
  const file = script.slice(script.lastIndexOf("/") + 1);
  return NEVER_ADMITTED_SCRIPTS[script] ?? (Object.hasOwn(NEVER_ADMITTED_SCRIPTS, file) ? NEVER_ADMITTED_SCRIPTS[file] : undefined);
}

/**
 * Scripts a cockpit session runs only with the owner's approval, whatever a declaration says: each call is held by
 * the approval gate as one card (`ToolPolicy.heldLoomwrightSteps`), never refused and never "run it yourself".
 */
export const HELD_LOOMWRIGHT_SCRIPTS: Readonly<Record<string, string>> = Object.freeze({
  "rules-check.sh": "runs each house rule's check line with bash -c, past the rail",
  "prove-rule-check.sh": "runs a rule's check line with bash -c, past the rail",
  "worker-rule-selfcheck.sh": "runs rules-check.sh, which runs rule check lines with bash -c",
  "run-ground-truth.sh": "runs shell lines read from the brief with bash -c",
  "run-pin-mutations.sh": "runs the project's pinned test files",
  "write-agent-memory.sh": "writes persistent agent memory",
  "write-project-memory.sh": "writes persistent project memory",
  "write-system-contract.sh": "writes the project's persistent system contract",
  "add-orientation.sh": "writes persistent orientation memory",
  "reprovenance-twin-contracts.sh": "rewrites persistent contract provenance",
  "send-webhook.sh": "posts to the configured webhook",
  "send-telemetry-core.sh": "posts telemetry outward",
  "automate-trail.sh": "pushes a run's trail and may open its trail PR",
  "setup-statusline.sh": "writes the user-scope status line setting",
  "setup-memory.sh": "sets up memory in version control (git and the metadata branch)",
  "set-otel-resource-attrs.sh": "writes the telemetry wiring",
});

/** Why a call of `script` is always held, matched as written and by its file name; else `undefined`. */
function heldWhy(script: string): string | undefined {
  const file = script.slice(script.lastIndexOf("/") + 1);
  return Object.hasOwn(HELD_LOOMWRIGHT_SCRIPTS, script) ? HELD_LOOMWRIGHT_SCRIPTS[script] : Object.hasOwn(HELD_LOOMWRIGHT_SCRIPTS, file) ? HELD_LOOMWRIGHT_SCRIPTS[file] : undefined;
}

const ORDER: readonly CockpitEffect[] = ["read", "local-write", "outward"];
const stronger = (a: CockpitEffect, b: CockpitEffect): CockpitEffect => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

/** What a command's start reads from its declaration (`ResolvedCommandEffect`'s fields). */
export type CommandDeclaration = Pick<ResolvedCommandEffect, "name" | "effect" | "effect_by" | "subcommands" | "scripts" | "scripts_by" | "approval_steps">;

/** A command with nothing declared but its effect: the pinned fallback's input. */
export function undeclaredCommand(name: string, effect: CockpitEffect | null): CommandDeclaration {
  return { name, effect, effect_by: {}, subcommands: [], scripts: null, scripts_by: {}, approval_steps: [] };
}

/**
 * The scripts a command cannot run without, read by hand from the 18.3.0 install, for the fallback (an install that
 * declares no scripts). `janitor` reads and acts only through `janitor-report.sh`, which calls `proc-registry.sh`;
 * both are never admitted (`NEVER_ADMITTED_SCRIPTS`), so the kernel runs its work through `janitor-act` instead.
 */
export const COCKPIT_COMMAND_SCRIPT_NEEDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  janitor: Object.freeze(["janitor-report.sh", "proc-registry.sh"]),
});

/**
 * Per module, the scripts a module-taking command needs, for the fallback, keyed by the module word its first arg
 * names (lc-5; 18.3.0's `commands/setup.md` names its scripts bare). `statusline`, `memory`, `webhook` and
 * `observability` write outside the project or outward: their scripts are held for approval
 * (`HELD_LOOMWRIGHT_SCRIPTS`). A start naming no module, or one not listed, needs every module's scripts.
 */
export const COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = Object.freeze({
  setup: Object.freeze({
    "base-branch": Object.freeze(["setup-base-branch.sh"]),
    providers: Object.freeze(["setup-routing.sh"]),
    rules: Object.freeze(["seed-rules.sh", "add-rule.sh"]),
    statusline: Object.freeze(["setup-statusline.sh"]),
    memory: Object.freeze(["setup-memory.sh"]),
    webhook: Object.freeze(["send-webhook.sh"]),
    observability: Object.freeze(["set-otel-resource-attrs.sh"]),
  }),
});

/** Readiness names some modules by their checklist id; the module word `setup` takes for each. */
export const SETUP_MODULE_ALIASES: Readonly<Record<string, string>> = Object.freeze({ "providers-routing": "providers" });

/** The module word a start's first arg names (an alias read as its module), or `undefined`. */
function moduleWord(args: readonly string[]): string | undefined {
  const first = args[0];
  if (first === undefined) return undefined;
  return Object.hasOwn(SETUP_MODULE_ALIASES, first) ? SETUP_MODULE_ALIASES[first] : first;
}

/**
 * The effect a start of `cmd` with `args` runs with. The first arg counts when it is a declared `effect_by` word, a
 * declared subcommand or a flag (`-…`); a later arg counts only when it is a flag (`--x` or `--x=v`), since a module or
 * subcommand word names the start only in first position. Each counting arg gives its `effect_by` effect, else the
 * command's own (`outward` when undeclared); the start takes the strongest of them. A start where none counts takes
 * `effect_by.default`, else the command's own. A later plain value (`main`, or a branch literally named `memory`,
 * after `base-branch`) never counts, so it can never narrow or widen. Pure.
 */
export function startEffect(cmd: CommandDeclaration, args: readonly string[]): CockpitEffect {
  const own: CockpitEffect = cmd.effect ?? "outward";
  const by = cmd.effect_by;
  const words = args.map((a, i) => (i === 0 ? (moduleWord(args) as string) : a)).map((a) => (a.includes("=") && a.startsWith("-") ? a.slice(0, a.indexOf("=")) : a));
  let effect: CockpitEffect | undefined;
  words.forEach((w, i) => {
    const flag = w.startsWith("-");
    const counts = flag || (i === 0 && (Object.hasOwn(by, w) || cmd.subcommands.includes(w)));
    if (!counts || w === "default") return;
    const e = Object.hasOwn(by, w) ? (by[w] as CockpitEffect) : own;
    effect = effect === undefined ? e : stronger(effect, e);
  });
  return effect ?? (Object.hasOwn(by, "default") ? (by.default as CockpitEffect) : own);
}

/** One start's session policy and what it cannot run. */
export interface CockpitStartPolicy {
  /** The effect the start runs with (`startEffect`). */
  readonly effect: CockpitEffect;
  readonly policy: ToolPolicy;
  /** Scripts the start needs that the safety kernel never admits (`NEVER_ADMITTED_SCRIPTS`); non-empty means `policy_blocked`. */
  readonly blocked: readonly string[];
  /** Whether the scripts came from the install's declaration (`true`) or Studio's pinned fallback lists. */
  readonly declared: boolean;
}

/** The scripts a start needs: the declared ones (module-scoped), or the fallback's for its effect and needs. */
function startScripts(cmd: CommandDeclaration, args: readonly string[], effect: CockpitEffect): { readonly scripts: readonly string[]; readonly declared: boolean } {
  const word = moduleWord(args);
  if (cmd.scripts !== null) {
    const byWord = word !== undefined && Object.hasOwn(cmd.scripts_by, word) ? (cmd.scripts_by[word] ?? []) : Object.values(cmd.scripts_by).flat();
    // An approval step only holds a script the start already runs; it never admits one.
    return { scripts: [...new Set([...cmd.scripts, ...byWord])], declared: true };
  }
  // Fallback: the class policy's scripts (an outward command's is exactly its run policy's, as before #432) plus the
  // pinned per-command and per-module needs. Nothing else, so an undeclared command is never widened.
  const base = cockpitCommandPolicy(effect, cmd.name).loomwrightScripts ?? [];
  const needs = Object.hasOwn(COCKPIT_COMMAND_SCRIPT_NEEDS, cmd.name) ? (COCKPIT_COMMAND_SCRIPT_NEEDS[cmd.name] ?? []) : [];
  const modules = Object.hasOwn(COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS, cmd.name) ? COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS[cmd.name] : undefined;
  const moduleNeeds = modules === undefined ? [] : word !== undefined && Object.hasOwn(modules, word) ? (modules[word] ?? []) : Object.values(modules).flat();
  return { scripts: [...new Set([...base, ...needs, ...moduleNeeds])], declared: false };
}

/**
 * The session policy a start of `cmd` with `args` runs under (lc-5, D53): the tools and Bash prefixes of its start
 * effect's class, and as Loomwright scripts the declared ones (`scripts` plus the named module's `scripts_by`; every
 * module's when it names none or an unknown one), or the pinned fallback lists when the install declares none. An
 * outward start keeps its D44/D45 run policy's own scripts and driver profile too. Then the safety kernel's fixed
 * rules, which a declaration can only narrow: a `NEVER_ADMITTED_SCRIPTS` script is dropped (and reported `blocked`),
 * and every `HELD_LOOMWRIGHT_SCRIPTS` script, with every declared `approval_steps` entry, is held for the owner's
 * approval (`heldLoomwrightSteps`). The rail and the gate are unchanged: a merge is still `merge_blocked`, a fixed
 * subcommand still denied, a push still held. Pure; the policy is frozen.
 */
export function cockpitStartPolicy(cmd: CommandDeclaration, args: readonly string[]): CockpitStartPolicy {
  const effect = startEffect(cmd, args);
  const base = cockpitCommandPolicy(effect, cmd.name);
  const { scripts, declared } = startScripts(cmd, args, effect);
  // A declared read or local-write start runs exactly its declared scripts, over a floor of the read-only helpers
  // (`COCKPIT_READ_SCRIPTS`): the floor keeps the list non-empty, which is what switches on the run policy's run-state
  // guard and checkout confinement (`decideToolUse`'s `runPolicy`), so a start declaring no script never loses them. An
  // outward start keeps its run policy's own scripts (the driver profile needs them); a fallback start keeps its class's.
  const floor = declared && effect !== "outward" ? COCKPIT_READ_SCRIPTS : (base.loomwrightScripts ?? []);
  const all = [...new Set([...floor, ...scripts])];
  const admitted = all.filter((s) => neverAdmittedWhy(s) === undefined);
  const blocked = scripts.filter((s) => neverAdmittedWhy(s) !== undefined && BLOCKS_THE_START.has(s.slice(s.lastIndexOf("/") + 1)));
  const held: HeldLoomwrightStep[] = [];
  const hold = (step: CommandApprovalStep): void => {
    if (!admitted.includes(step.script)) return;
    // A fixed hold and a declared one on the same script merge: exempt only where both exempt, so a declaration
    // never loosens a fixed hold (invariant 3).
    const at = held.findIndex((h) => h.script === step.script);
    if (at === -1) {
      held.push(Object.freeze({ script: step.script, except: Object.freeze([...step.except]), why: step.why }));
      return;
    }
    const prior = held[at] as HeldLoomwrightStep;
    held[at] = Object.freeze({ script: step.script, except: Object.freeze(prior.except.filter((w) => step.except.includes(w))), why: prior.why === step.why ? prior.why : `${prior.why}; ${step.why}` });
  };
  for (const s of admitted) {
    const why = heldWhy(s);
    if (why !== undefined) hold({ script: s, except: [], why });
  }
  for (const step of cmd.approval_steps) hold(step);
  const policy: ToolPolicy = Object.freeze({
    ...base,
    loomwrightScripts: Object.freeze(admitted),
    ...(held.length === 0 ? {} : { heldLoomwrightSteps: Object.freeze(held) }),
  });
  return { effect, policy, blocked: Object.freeze(blocked), declared };
}

/**
 * The scripts a start of `cmd` with `args` needs that the safety kernel never admits (`cockpitStartPolicy`'s
 * `blocked`). Non-empty means a session of it could not finish, so none is started (`policy_blocked`). Pure.
 */
export function cockpitBlockedScriptsForStart(cmd: CommandDeclaration, args: readonly string[]): readonly string[] {
  return cockpitStartPolicy(cmd, args).blocked;
}

/** The scripts command `cmd` needs whatever its args (a start naming no module) that are never admitted. Pure. */
export function cockpitBlockedScripts(cmd: CommandDeclaration): readonly string[] {
  // A command-wide block is one every start hits: the scripts outside every module's.
  const anyStart = cockpitStartPolicy(cmd, []).blocked;
  if (cmd.scripts !== null) return anyStart.filter((s) => (cmd.scripts as readonly string[]).includes(s));
  const needs = Object.hasOwn(COCKPIT_COMMAND_SCRIPT_NEEDS, cmd.name) ? (COCKPIT_COMMAND_SCRIPT_NEEDS[cmd.name] ?? []) : [];
  return anyStart.filter((s) => needs.includes(s));
}

/** Every policy `cockpitCommandPolicy` can answer, plus the re-exported merge policy (each pinned by the tests). */
export const COCKPIT_POLICIES: Readonly<Record<string, ToolPolicy>> = Object.freeze({
  read: COCKPIT_READ_POLICY,
  "local-write": COCKPIT_LOCAL_WRITE_POLICY,
  "outward:automate": AUTOMATE_RUN_POLICY,
  "outward:review-pr": REVIEW_PR_RUN_POLICY,
  "outward:merge-parked": MERGE_PARKED_RUN_POLICY,
});
