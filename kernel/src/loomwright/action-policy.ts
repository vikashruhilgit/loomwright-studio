// The session policies a cockpit command runs under (lc-2, AC9): one frozen `ToolPolicy` per effect class, so a
// command the contract (or Studio's pinned table) calls `read` can never write, and one it calls `local-write` can
// never push or write on GitHub. `cockpitCommandPolicy(effect, command)` picks one; nothing else does.
//
// - `read`: the Claude read tools, `Skill` and `AskUserQuestion` (an interactive command's question is held in
//   Approvals: the rail holds every `AskUserQuestion`, `ALWAYS_HELD_TOOLS`); no `Write` / `Edit` / `NotebookEdit` at
//   all; Bash only for read-only programs, the git and gh reads, and the Loomwright scripts in `COCKPIT_READ_SCRIPTS`
//   at their exact path under the session's own install (`loomwrightScripts`: the session manager admits
//   `bash <path>` per name, never `bash` as a prefix).
// - `local-write`: `read` plus `Write` / `Edit`, the local git subcommands (no `git push`, no `git fetch`, no
//   `git merge`), the checkout-confined file operations and `COCKPIT_LOCAL_WRITE_SCRIPTS`; still no `gh` write and
//   no `gh api` (matched on the prefix, `gh api -X POST` would pass).
// - `outward`: the existing D44/D45 run policies, re-exported unchanged from `../automate/launch.ts`:
//   `REVIEW_PR_RUN_POLICY` for `review-pr`, `AUTOMATE_RUN_POLICY` (safe mode: its driver never takes
//   `--merge-parked`, `--auto-merge` or the trust flag) for every other outward command. `MERGE_PARKED_RUN_POLICY`
//   is re-exported for the record and never picked: a cockpit start never runs the merge entry (the engine refuses
//   `--merge-parked`, `actions.ts`), so Loomwright's own merge gate stays reachable only through the kernel's merge
//   check.
// A command whose effect nothing declares (`effect: null`) runs as `outward`, the strongest.
//
// None of these changes the rail or the gate: a merge stays `merge_blocked`, a protected kernel path is denied, a
// push is held for the owner. The script lists were read by hand from the Loomwright 18.3.0 install
// (`grep -ohE 'scripts/[A-Za-z0-9_.-]+\.sh'` over each command file, then each script read for a push, a `gh`
// write, a spawned `claude`, an `eval`, a webhook or a force-unlock). Left out, each for its reason:
// - `janitor-report.sh`: its `act` runs any picked row, a `force-unlock` row included (fixed exception: no
//   force-unlock); the guarded `janitor-act` action runs it from the kernel instead, row by row (`actions.ts`);
// - `write-agent-memory.sh` (persistent memory, invariant 3), `run-pin-mutations.sh` (runs project code),
//   `rules-check.sh` and `prove-rule-check.sh` (`bash -c` of file-borne rule lines), `proc-registry.sh` (`eval`),
//   `run-eval.sh` (unread), `send-telemetry-core.sh` (posts outward past the gate), every `test-*.sh`, and the
//   Loomwright-repo-only `check-doc-currency.sh`, `check-command-sync.sh` and `validate-version.sh`.
// A command that calls a script not listed is denied that call: a live-run finding, never a wider grant. Revisit
// when Loomwright's contract declares per-command scripts or tools (Design decision 3).
//
// Known exposure, shared with the run policies (`../automate/launch.ts`): a listed git read still has forms that
// write a file the rail does not read (`git diff --output=<path>`); the rail would have to read arguments.
//
// Imports only `../automate/launch.ts` (CLI-safe: never the Agent SDK, the session manager or `kernel.ts`) and types.
import { AUTOMATE_RUN_POLICY, MERGE_PARKED_RUN_POLICY, REVIEW_PR_RUN_POLICY } from "../automate/launch.js";
import type { ToolPolicy } from "../sessions/types.js";
import type { CockpitEffect } from "./cockpit-contract.js";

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
 * The frozen policy a cockpit command `command` with effect `effect` runs under: `read` and `local-write` their own,
 * `outward` (or `null`: nothing declares it, so the strongest) the D44/D45 run policy for the command. Pure.
 */
export function cockpitCommandPolicy(effect: CockpitEffect | null, command: string): ToolPolicy {
  if (effect === "read") return COCKPIT_READ_POLICY;
  if (effect === "local-write") return COCKPIT_LOCAL_WRITE_POLICY;
  return command === REVIEW_PR_COMMAND ? REVIEW_PR_RUN_POLICY : AUTOMATE_RUN_POLICY;
}

/**
 * The Loomwright scripts a command cannot run without, read by hand from the 18.3.0 install
 * (`grep -ohE 'scripts/[A-Za-z0-9_.-]+\.sh' commands/<name>.md`), for the commands whose needs a cockpit policy leaves
 * out on purpose (the list above). `janitor` (commands/janitor.md) reads and acts only through `janitor-report.sh`,
 * which calls `proc-registry.sh`; both are left out of every cockpit policy (force-unlock rows, `eval`), so a session
 * of it is denied its first script call and can never complete.
 */
export const COCKPIT_COMMAND_SCRIPT_NEEDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  janitor: Object.freeze(["janitor-report.sh", "proc-registry.sh"]),
});

/**
 * Per module, the scripts a module-taking command needs, keyed by the module word its first arg names (lc-5). 18.3.0's
 * `commands/setup.md` names its scripts bare (`setup-base-branch.sh`, not `scripts/setup-base-branch.sh`), which a
 * `scripts/`-path grep misses: that is how `setup` once read as needing none, and every readiness fix ran a session
 * denied its first script call. The modules left out of every cockpit policy on purpose: `statusline` writes the
 * host's user-scope settings (outside the project), `memory` runs git and the metadata branch, `webhook` sends
 * outward, `observability` writes telemetry wiring. A start of one of those answers a Manual step (`policy_blocked`).
 * A start naming no module, or one not listed here, runs the whole dashboard and so needs every module's scripts.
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
const SETUP_MODULE_ALIASES: Readonly<Record<string, string>> = Object.freeze({ "providers-routing": "providers", routing: "providers" });

/**
 * The scripts a start of command `command` with `args` needs that its policy does not admit: the command-wide needs
 * (`cockpitBlockedScripts`) plus, for a module-taking command, the needs of the module its first arg names, or of
 * every module when it names none or an unknown one. Empty means a session of it can complete. Pure.
 */
export function cockpitBlockedScriptsForStart(effect: CockpitEffect | null, command: string, args: readonly string[]): readonly string[] {
  const blocked = new Set(cockpitBlockedScripts(effect, command));
  const modules = Object.hasOwn(COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS, command) ? COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS[command] : undefined;
  if (modules !== undefined) {
    const admitted = cockpitCommandPolicy(effect, command).loomwrightScripts ?? [];
    const first = args[0];
    const word = first === undefined ? undefined : Object.hasOwn(SETUP_MODULE_ALIASES, first) ? SETUP_MODULE_ALIASES[first] : first;
    const needs = word !== undefined && Object.hasOwn(modules, word) ? (modules[word] ?? []) : Object.values(modules).flat();
    for (const s of needs) if (!admitted.includes(s)) blocked.add(s);
  }
  return [...blocked];
}

/**
 * The scripts command `command` needs (`COCKPIT_COMMAND_SCRIPT_NEEDS`) that its policy (`cockpitCommandPolicy(effect,
 * command)`) does not admit; empty when it admits them all or nothing is recorded. A non-empty answer means a session
 * of it cannot complete, so the engine never starts one (`policy_blocked`, `./actions.ts`). Admitting the scripts in
 * the policy, or Loomwright declaring a guarded action the kernel runs itself, empties it. Pure.
 */
export function cockpitBlockedScripts(effect: CockpitEffect | null, command: string): readonly string[] {
  if (!Object.hasOwn(COCKPIT_COMMAND_SCRIPT_NEEDS, command)) return [];
  const admitted = cockpitCommandPolicy(effect, command).loomwrightScripts ?? [];
  return (COCKPIT_COMMAND_SCRIPT_NEEDS[command] ?? []).filter((s) => !admitted.includes(s));
}

/** Every policy `cockpitCommandPolicy` can answer, plus the re-exported merge policy (each pinned by the tests). */
export const COCKPIT_POLICIES: Readonly<Record<string, ToolPolicy>> = Object.freeze({
  read: COCKPIT_READ_POLICY,
  "local-write": COCKPIT_LOCAL_WRITE_POLICY,
  "outward:automate": AUTOMATE_RUN_POLICY,
  "outward:review-pr": REVIEW_PR_RUN_POLICY,
  "outward:merge-parked": MERGE_PARKED_RUN_POLICY,
});
