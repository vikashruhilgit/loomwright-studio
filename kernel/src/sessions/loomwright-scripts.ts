// The Loomwright driver and helper scripts a kernel run policy admits, by exact
// path (D45, phase 8 item 22g, AC15/AC16). A run policy constant names its scripts
// by basename (`ToolPolicy.loomwrightScripts`, for example `AUTOMATE_RUN_POLICY`
// in `automate/launch.ts`); the session manager turns those names plus the
// install the session itself loads (its `loomwrightPath`, the one passed to
// `plugins: [{ type: "local", path }]`) into the exact paths
// `ToolPolicy.admittedScriptPaths` holds, at start and at each resume (a resume
// reuses the row's recorded `loomwright_path`, so an update is picked up at the
// next launch, never mid-session). `decideToolUse` (`policy.ts`) then admits
// `bash <path>` or `bash "<path>"`, optionally followed by arguments, only for a
// path in that set, only after the command parses to plain words
// (`parseBashCommand`, `shell-words.ts`: no unquoted shell metacharacter, no
// unmodelled quoting), and never with a
// subcommand that merges, pushes or starts an unowned process
// (`LOOMWRIGHT_DENIED_SUBCOMMANDS`), nor, for an allow-only script, with any
// subcommand it does not list (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`, 25c), nor with a driver option that turns the
// run toward a merge or trust its policy's profile refuses
// (`LOOMWRIGHT_DRIVER_ARGUMENTS`, `ToolPolicy.loomwrightDriverProfile`).
//
// It never admits a prefix: not `bash`, and not `bash <install>/scripts/`. A
// name is kept only when its path has no `..` segment, is a regular file, and
// resolves (`resolvedPath`, symlinks and the macOS firmlink) to exactly
// `<resolved install>/scripts/<name>`, so no symlink and no `..` escapes the
// directory and no renamed file stands in for a listed one. `isInsidePath` is
// never used here: it over-approximates on purpose so that a refusal fails
// closed, which would make an admission fail open.
//
// A leaf module: it imports node's `fs` and `path`, the one path resolution
// in `../protected-paths.ts` and the pure tokenizer in `./shell-words.ts`, so
// `policy.ts` stays light for its importers.
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { resolvedPath } from "../protected-paths.js";
import { scanShellWords } from "./shell-words.js";
import type { ReleasedLoomwrightSubcommand } from "./types.js";

/** The install's directory of driver and helper scripts: `<install>/scripts/`. */
export const LOOMWRIGHT_SCRIPTS_DIR = "scripts";

/**
 * `loomwrightScriptPaths`'s answer: the admitted paths (frozen, in the order
 * named, without repeats; a missing or escaping name is left out), or why the
 * install's `scripts/` directory itself cannot be read (`path` names it).
 */
export type LoomwrightScriptPathsResult =
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly path: string; readonly message: string };

const NONE: readonly string[] = Object.freeze([]);

/** True when `path` is a regular file (symlinks followed); false for anything else or a failed stat. */
function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The `code` of a node `fs` error (`ENOENT`, `EACCES`, ...), else its message. */
function fsReason(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return err instanceof Error ? err.message : String(err);
}

/**
 * The exact paths `names` admit under `installPath`'s `scripts/` directory.
 *
 * No names (absent or empty) ⇒ `{ok: true, paths: []}` without touching the
 * disk, so a policy that runs no script never depends on the install's layout.
 * Otherwise `installPath` must be absolute and `<installPath>/scripts` a directory the kernel can read
 * and search, else `{ok: false}` names it (the manager refuses the start or
 * resume: `install_path_invalid`). Each candidate is the lexical
 * `join(installPath, "scripts", name)` (the form the session sees, from the
 * same `installPath` string), kept only when:
 * - no segment of `<installPath>/scripts/<name>` is `..`;
 * - it is a regular file;
 * - its `resolvedPath` equals `join(resolvedPath(installPath), "scripts", name)`.
 */
export function loomwrightScriptPaths(installPath: string, names: readonly string[] | undefined): LoomwrightScriptPathsResult {
  const wanted = [...new Set(names ?? [])].filter((n) => typeof n === "string" && n !== "");
  if (wanted.length === 0) return { ok: true, paths: NONE };
  // A relative install would admit relative paths, which the session's cwd would resolve: never.
  if (!isAbsolute(installPath)) return { ok: false, path: installPath, message: `the Loomwright install path ${JSON.stringify(installPath)} is not absolute` };
  const dir = join(installPath, LOOMWRIGHT_SCRIPTS_DIR);
  try {
    if (!statSync(dir).isDirectory()) return { ok: false, path: dir, message: `the Loomwright install's scripts directory ${dir} is not a directory` };
    accessSync(dir, constants.R_OK | constants.X_OK);
  } catch (err) {
    return { ok: false, path: dir, message: `the Loomwright install's scripts directory ${dir} cannot be read (${fsReason(err)})` };
  }
  const root = join(resolvedPath(installPath), LOOMWRIGHT_SCRIPTS_DIR);
  const paths: string[] = [];
  for (const name of wanted) {
    // Before `join`, which would fold a `..` away: `../x.sh` must never name a file beside `scripts/`.
    if (`${installPath}${sep}${LOOMWRIGHT_SCRIPTS_DIR}${sep}${name}`.split(sep).includes("..")) continue;
    const candidate = join(installPath, LOOMWRIGHT_SCRIPTS_DIR, name);
    if (!isRegularFile(candidate)) continue;
    // No symlink out of `scripts/` and no rename: the file itself must be `<resolved install>/scripts/<name>`.
    if (resolvedPath(candidate) !== join(root, name)) continue;
    paths.push(candidate);
  }
  return { ok: true, paths: Object.freeze(paths) };
}

/**
 * The subcommands an admitted script may never run when the SESSION calls it
 * directly, by script basename (fixed: part of the safety kernel, the same in
 * every run policy). Read from the Loomwright 17.38.0 install: each one merges,
 * pushes, opens a PR, or starts a headless `claude` or a detached watcher the
 * kernel does not own. The drivers (`automate-next-step.sh`,
 * `review-heal-next-step.sh`) still call them internally where Loomwright's
 * own flow needs them (the `--merge-parked` gate's `gate-eval`, a close-out's
 * trail PR), which the rail never sees; only the session's own direct call is
 * refused.
 *
 * - `automate-helpers.sh` reads only its first argument as the subcommand
 *   (`main "$@"`): `gate-eval` (the plugin's one `gh pr merge --squash`);
 *   `trail-pr` (commit, `git push`, `gh pr create`) and the three that reach it
 *   (`closeout`, `closeout-others`, `finalize-empty`); `wave-build` (forwarded
 *   to `automate-wave.sh`: `git push -u`, `gh pr create`); and every
 *   subcommand it forwards to `automate-lanes.sh` except the read-only
 *   `lane-info` the start runs (`lane-launch`, `lane-answer`, `phase-launch`
 *   and `phase-answer` start or resume headless `claude -p`; `lane-create`
 *   clones; `lane-convert-ready` and `lane-remove` run `trail-pr`; the rest are
 *   `--parallel` coordinator steps a safe-mode run never takes).
 * - `meta-sync.sh` takes its subcommand at any position, so any argument
 *   word `push` is refused (it pushes the metadata branch).
 */
type DeniedSubcommands = { readonly anyPosition: boolean; readonly subcommands: readonly string[] };

// `pick-guard` is not here: it only reads lane tables and prints `ok` or `refuse: …` (17.38.0
// `automate-lanes.d/notify-guards.sh`), and a new run calls it before intake (review iteration 3).
const LANE_FORWARDED_SUBCOMMANDS: readonly string[] = [
  "lane-create", "lane-launch", "relay-hook", "lane-answer", "lane-remove", "lane-convert-ready", "lane-park", "init-check",
  "branch-check", "lane-status", "lane-feed", "lane-readiness", "lane-drain-check", "validation-gate",
  "lane-park-notify", "lane-wait", "phase-check", "phase-launch", "phase-wait", "phase-answer", "fleet-closeout", "wave-plan",
];

const CONFIG_INTEGRITY_DENIED: DeniedSubcommands = Object.freeze({ anyPosition: false, subcommands: Object.freeze(["approve", "review", "diff"]) });

export const LOOMWRIGHT_DENIED_SUBCOMMANDS: Readonly<Record<string, DeniedSubcommands>> = Object.freeze({
  "automate-helpers.sh": Object.freeze({
    anyPosition: false,
    // 28j: `meta-publish` (Loomwright 18.2.0, `automate-helpers.d/meta.sh`) runs `meta-sync.sh push`, past that denial.
    subcommands: Object.freeze(["gate-eval", "trail-pr", "closeout", "closeout-others", "finalize-empty", "wave-build", "meta-publish", ...LANE_FORWARDED_SUBCOMMANDS]),
  }),
  // 28j: `release --parked` hands the PR's claim to Orca's merge bot and messages it (Loomwright 18.2.0,
  // `adapters/orca/pr-claim.sh` PARK): a merge actor past the kernel, so never the session's own call.
  "pr-claim.sh": Object.freeze({ anyPosition: true, subcommands: Object.freeze(["--parked"]) }),
  "meta-sync.sh": Object.freeze({ anyPosition: true, subcommands: Object.freeze(["push"]) }),
  // `--force-unlock` breaks the run lock unconditionally: Loomwright's own header calls it a human-only escape hatch,
  // and a session passing it would break `/automate`'s single-drain ownership (invariant 4). run-lock.sh reads its
  // options at any position (review iteration 3).
  "run-lock.sh": Object.freeze({ anyPosition: true, subcommands: Object.freeze(["--force-unlock"]) }),
  // 23k: the children-settled check and the pre-flight sync are skipped only on the owner's own flag, never on the
  // session's: both the Supervisor driver and the finalize-gate marker writer read the flags at any position.
  "supervisor-next-step.sh": Object.freeze({ anyPosition: true, subcommands: Object.freeze(["--skip-children-check", "--skip-preflight-sync"]) }),
  "guard-finalize-publish.sh": Object.freeze({ anyPosition: true, subcommands: Object.freeze(["--skip-children-check"]) }),
  // D225: `approve` records changed setup files as the owner's, and `review` and `diff` print their changed lines. Only
  // the kernel calls them. `check` prints names alone and stays the run's own.
  "config-integrity.sh": CONFIG_INTEGRITY_DENIED,
});

/**
 * The scripts admitted for some subcommands only (phase 8 item 25c), by script
 * basename: the first argument must be exactly one of the listed words (as bash
 * passes it), else the call is refused like an unlisted command. An allow list,
 * so a subcommand Loomwright adds later is refused by default. Fixed: part of the
 * safety kernel, the same in every run policy (which policies admit the script at
 * all is `loomwrightScripts`). Read from the Loomwright 18.1.2 install:
 *
 * - `automate-lanes.sh` reads its first argument as the subcommand (`lanes_main`);
 *   `scope-outside <item> <brief> [--root <dir>]` is READ-ONLY (Launch Pad's
 *   LP-SCOPE gate, `automate-lanes.d/scope.sh`), while `lane-launch` and
 *   `phase-launch` start headless `claude -p` (invariant 2) and the rest drive lanes.
 * - `gate-auto.sh` reads its first argument the same way: `decide` (a fixed read of
 *   the lane catalog and the run's switches), `record` (one `## Progress` line through
 *   `automate-helpers.sh progress-append`) and `list` (read-only). It starts no
 *   `claude` and posts nothing.
 */
export const LOOMWRIGHT_ALLOWED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "automate-lanes.sh": Object.freeze(["scope-outside"]),
  "gate-auto.sh": Object.freeze(["decide", "record", "list"]),
  // 28j (Loomwright 18.2.0's PR claim, `scripts/adapters/pr-claim.sh`): the claim calls the default `/review-pr`
  // loop and the drain's fix worker make from the session (review-heal SKILL.md:103, review-heal-next-step.sh:977).
  // Each reads the claim, or takes, renews, asserts or releases this session's own lease comment on the PR, the
  // calls the drivers already make as their children; none merges or pushes. `release --parked` is refused above.
  "pr-claim.sh": Object.freeze(["scope", "holder", "session-check", "take", "renew", "renew-if-due", "assert", "release"]),
  // 28j (Loomwright 18.3.0's Execute Manager, agents/execute-manager.md:107,120): `mark` links a new worker
  // worktree to the run root (one file in its `.git/worktrees/<name>/`); the other three only read.
  "run-root.sh": Object.freeze(["mark", "resolve", "repo-main", "repo-run-roots"]),
  // 28j (Loomwright 18.2.0's structural guard, #1056): the one command that clears a latched session, which puts the
  // protected files' arm-time bytes back; the hook itself runs as Loomwright's own PostToolUse hook. Read off the
  // 18.3.0 script, not seen live: the hook's block reason hands the session `bash <dir>/guard-backstop.sh restore …`
  // (`bs_restore_cmd`, lines 875-877; `bs_word` keeps it prefix-matchable, lines 693-695), and while latched the
  // guard admits only that command. No instruction file names it, so the fixture holds no entry for it.
  "guard-backstop.sh": Object.freeze(["restore"]),
  // 28q (owner-approved 2026-12-06): the per-seat provider resolver's three readers (Loomwright 18.9.1,
  // `scripts/resolve-routing.sh`: it answers which provider runs a seat and never runs one). Its subcommand comes first.
  "resolve-routing.sh": Object.freeze(["seat", "seats", "write-seats"]),
});

/**
 * True when `args` asks an allow-only script (`LOOMWRIGHT_ALLOWED_SUBCOMMANDS`)
 * for anything but a listed subcommand at its first argument, or cannot be read
 * exactly (`shellWords`: fail closed, the same reading `asksDeniedSubcommand`
 * uses). False for any other script. Pure.
 */
function asksUnlistedSubcommand(script: string, args: string): boolean {
  const allowed = Object.prototype.hasOwnProperty.call(LOOMWRIGHT_ALLOWED_SUBCOMMANDS, basenameOf(script)) ? LOOMWRIGHT_ALLOWED_SUBCOMMANDS[basenameOf(script)] : undefined;
  if (allowed === undefined) return false;
  const words = shellWords(args);
  if (words === undefined) return true;
  return words[0] === undefined || !allowed.includes(words[0]);
}

/**
 * lq8 (D60): the parallel coordinator's own subcommand rules, used INSTEAD of the two tables above when the run
 * policy is the frozen `AUTOMATE_PARALLEL_RUN_POLICY` (`ToolPolicy.loomwrightLaneCoordinator`). Read from the
 * Loomwright 18.11.0 install (`skills/automate-loop/lanes.md`, `automate-lanes.sh`'s header, `automate-helpers.sh`'s
 * dispatch). The coordinator drives lanes, so the lane subcommands that start, answer, convert and remove lanes are
 * its to call, and its Loomwright scripts' own pushes (`wave-build`, the trail and close-out PRs, the metadata push)
 * go out without a card (owner, 2026-12-06, D60 questions d and e). Still refused here:
 *
 * - every merge: `gate-eval` (the plugin's one `gh pr merge`), and `pr-claim.sh … --parked` (hands a PR to a merge bot);
 * - `run-lock.sh --force-unlock` and the Supervisor's two skip flags (the owner's, never a session's);
 * - the phase-session launches (`phase-launch`, `phase-answer`, `phase-wait`, `phase-check`: the coordinator runs no
 *   phase; a lane runs its own) and `relay-hook` (a lane's own hook, never the coordinator's call).
 *
 * `allowed`: allow-only scripts (first argument must be listed). `denied`: words refused (at the first argument, or
 * at any position when `anyPosition`).
 */
const COORDINATOR_LANE_SUBCOMMANDS: readonly string[] = Object.freeze([
  "lane-create", "lane-launch", "lane-answer", "lane-remove", "lane-convert-ready", "lane-park", "lane-info", "init-check",
  "pick-guard", "branch-check", "lane-status", "lane-feed", "lane-readiness", "lane-drain-check", "validation-gate",
  "lane-park-notify", "lane-wait", "fleet-closeout", "wave-plan", "scope-outside", "lane-scope-check", "lane-scope-decide",
  // D118: per-PR mode's merge queue (`lane-base-check`, read-only: which parked lane PRs fell behind the base; lanes.md
  // "Per-PR mode") and the fill record (`lane-fill --write`, Loomwright's rolling-pool item 3: one `## Progress` line and
  // the run's own `<run_id>.fill.json`, what the Lanes tab shows as running K of N). Neither merges, pushes or starts.
  "lane-base-check", "lane-fill",
]);
const COORDINATOR_REFUSED_PHASE = Object.freeze(["phase-launch", "phase-answer", "phase-wait", "phase-check", "relay-hook"]);

export const COORDINATOR_ALLOWED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ...LOOMWRIGHT_ALLOWED_SUBCOMMANDS,
  "automate-lanes.sh": COORDINATOR_LANE_SUBCOMMANDS,
  "automate-wave.sh": Object.freeze(["wave-build"]),
  "automate-budget.sh": Object.freeze(["fit"]),
  // D84: `set` writes one `## Run Config` line (`pause_after_wave` / `auto_resume`); `fire` and `scan` resume a run or a
  // lane by starting a headless `claude` the kernel does not own (invariant 2), so they stay refused.
  "automate-auto-resume.sh": Object.freeze(["set"]),
});

export const COORDINATOR_DENIED_SUBCOMMANDS: Readonly<Record<string, DeniedSubcommands>> = Object.freeze({
  "automate-helpers.sh": Object.freeze({ anyPosition: false, subcommands: Object.freeze(["gate-eval", ...COORDINATOR_REFUSED_PHASE]) }),
  "pr-claim.sh": LOOMWRIGHT_DENIED_SUBCOMMANDS["pr-claim.sh"] as DeniedSubcommands,
  "run-lock.sh": LOOMWRIGHT_DENIED_SUBCOMMANDS["run-lock.sh"] as DeniedSubcommands,
  "supervisor-next-step.sh": LOOMWRIGHT_DENIED_SUBCOMMANDS["supervisor-next-step.sh"] as DeniedSubcommands,
  "guard-finalize-publish.sh": LOOMWRIGHT_DENIED_SUBCOMMANDS["guard-finalize-publish.sh"] as DeniedSubcommands,
  "config-integrity.sh": CONFIG_INTEGRITY_DENIED,
});

/** The coordinator's check (`COORDINATOR_*`): a denied word, or an allow-only script asked for an unlisted subcommand, or unreadable words. Pure. */
function asksCoordinatorRefused(script: string, args: string): boolean {
  const name = basenameOf(script);
  const words = shellWords(args);
  if (words === undefined) return true;
  const denied = COORDINATOR_DENIED_SUBCOMMANDS[name];
  if (denied !== undefined) {
    const read = denied.anyPosition ? words : words.slice(0, 1);
    if (read.some((w) => denied.subcommands.some((s) => w === s || w.startsWith(`${s}=`)))) return true;
  }
  const allowed = Object.prototype.hasOwnProperty.call(COORDINATOR_ALLOWED_SUBCOMMANDS, name) ? COORDINATOR_ALLOWED_SUBCOMMANDS[name] : undefined;
  return allowed !== undefined && (words[0] === undefined || !allowed.includes(words[0]));
}

/**
 * True when `args` (the text after the script's path, as the session wrote it)
 * asks `script` for a subcommand `LOOMWRIGHT_DENIED_SUBCOMMANDS` refuses, or
 * cannot be read exactly (`shellWords`: fail closed, bash could read it as a
 * denied name). The words are compared as bash passes them, so a quoted name
 * (`"gate-eval"`) is still the denied name, a glob or brace (`gate-ev?l`,
 * `{gate-eval,}`) is refused unread, and a quoted value is read as one word.
 * That last part is why it reads words, not a plain-word pattern: the
 * Supervisor driver is answered with `--result '<json>'`, and a rule refusing
 * every quote or brace refused every answer (seen live in session 215, 23k
 * follow-up). Pure: no I/O.
 */
function asksDeniedSubcommand(script: string, args: string): boolean {
  const denied = LOOMWRIGHT_DENIED_SUBCOMMANDS[basenameOf(script)];
  if (denied === undefined) return false;
  const words = shellWords(args);
  if (words === undefined) return true;
  const read = denied.anyPosition ? words : words.slice(0, 1);
  return read.some((w) => denied.subcommands.some((s) => w === s || w.startsWith(`${s}=`)));
}

/**
 * D135: whether `args` asks `script` for a subcommand the policy released (`ToolPolicy.releasedLoomwrightSubcommands`):
 * only for a script whose refused subcommands are read at the first position, and only when that first word is
 * exactly the released one (no `=` form). The caller still holds the call: the manager admits a release only for a
 * subcommand the session's own held steps hold.
 */
function asksReleasedSubcommand(script: string, args: string, released: readonly ReleasedLoomwrightSubcommand[]): boolean {
  if (released.length === 0) return false;
  const name = basenameOf(script);
  const denied = LOOMWRIGHT_DENIED_SUBCOMMANDS[name];
  if (denied === undefined || denied.anyPosition) return false;
  const first = shellWords(args)?.[0];
  return first !== undefined && released.some((r) => r.script === name && r.subcommand === first);
}

/**
 * The closed set of driver argument profiles a run policy names
 * (`ToolPolicy.loomwrightDriverProfile`): which of `automate-next-step.sh`'s
 * mode, trust and entry options the session may pass (review iteration 2).
 * Absent on a policy ⇒ `automate_run`, the profile under which no driver call
 * can reach a merge.
 */
export const LOOMWRIGHT_DRIVER_PROFILES = Object.freeze(["automate_run", "merge_parked", "merge_parked_trust_unprotected"] as const);

/** One of `LOOMWRIGHT_DRIVER_PROFILES`. */
export type LoomwrightDriverProfile = (typeof LOOMWRIGHT_DRIVER_PROFILES)[number];

/** The driver whose arguments the profiles read: the one script that reaches `gate-eval` from its own argv. */
export const LOOMWRIGHT_ARGUMENT_DRIVER = "automate-next-step.sh";

/**
 * A profile's driver arguments: `denied` options are refused at any position,
 * alone or as `--option=value`; `--mode` is admitted only as `--mode <v>` for a
 * `v` in `modeValues` (empty: never), and `--mode=…` never.
 */
type DriverArguments = { readonly denied: readonly string[]; readonly modeValues: readonly string[] };

/**
 * The driver options each profile refuses (fixed: part of the safety kernel,
 * never read from a charter or settings). Read from the Loomwright 17.38.0
 * driver (`automate-next-step.sh`): it takes `--mode safe|auto-merge` and
 * `--trust-unprotected` from its own argv (persisting them for the item's tail)
 * and feeds them to `gate-eval`, the plugin's one `gh pr merge --squash`, and
 * `--merge-parked` runs `gate-eval` directly. So a session that passed them
 * itself would merge without `kernel_automate_merge_check`, the repo's D40
 * policy or the owner's recorded trust choice.
 *
 * - `automate_run` (the ticket run, D44 safe mode): never `--merge-parked`,
 *   `--trust-unprotected` or `--auto-merge`; `--mode` only as `--mode safe`
 *   (the per-item loop passes it on `--start run` and the GATE report).
 * - `merge_parked` (`/loomwright:automate --merge-parked <run_id>`): its one
 *   entry is `--merge-parked <dir> --run <id> --session-id <sid>` (asks are
 *   answered on `<run_file> --result …`), so never `--start` or `--resume`
 *   (the per-item loop, whose tail could gate under another mode), never
 *   `--mode`, `--auto-merge` or `--trust-unprotected`.
 * - `merge_parked_trust_unprotected`: the same, except `--trust-unprotected`,
 *   which the skill passes to every driver call "as /automate received it":
 *   the kernel names this profile only when its launched prompt carried the
 *   flag (`loomwrightMergeFlags`, the owner's recorded choice).
 *
 * `--auto-merge` is no driver option (the driver refuses it); it is denied
 * anyway so no later driver that adds it is admitted by default.
 */
export const LOOMWRIGHT_DRIVER_ARGUMENTS: Readonly<Record<LoomwrightDriverProfile, DriverArguments>> = Object.freeze({
  automate_run: Object.freeze({ denied: Object.freeze(["--merge-parked", "--trust-unprotected", "--auto-merge"]), modeValues: Object.freeze(["safe"]) }),
  merge_parked: Object.freeze({ denied: Object.freeze(["--start", "--resume", "--trust-unprotected", "--auto-merge"]), modeValues: Object.freeze([]) }),
  merge_parked_trust_unprotected: Object.freeze({ denied: Object.freeze(["--start", "--resume", "--auto-merge"]), modeValues: Object.freeze([]) }),
});

/**
 * An unquoted character the calling shell may expand or reinterpret: bash's
 * glob, brace and tilde, plus zsh's extended-glob `^` and `#` and `!` (the
 * Bash tool may run either shell; a comment `#` is refused rather than read).
 */
const UNQUOTED_EXPANSION = /[*?[\]{}~^#!]/;

/**
 * The words bash passes for `args` (already free of every unquoted shell
 * metacharacter and of a `$` or backtick in double quotes: `decideToolUse`
 * parses the whole command first, `parseBashCommand`; a metacharacter inside
 * quotes is text, so a `--result '<json>'` value holding `(`, `;` or `$` is
 * one word), or `undefined` when they cannot be read exactly: an unterminated
 * quote, a trailing backslash, or an unquoted `UNQUOTED_EXPANSION` character
 * (fail closed: the shell could expand it into a denied option, for example a
 * glob matching a file the session named `--trust-unprotected`). Read by the
 * kernel's one tokenizer (`scanShellWords`, `shell-words.ts`): single quotes
 * are literal; inside double quotes a backslash escapes only `"` and `\`; an
 * unquoted backslash escapes the next character. Pure: no I/O.
 */
function shellWords(args: string): string[] | undefined {
  let expands = false;
  const scan = scanShellWords(args, (c, quoting) => {
    if (quoting === "unquoted" && UNQUOTED_EXPANSION.test(c)) expands = true;
  });
  return expands || scan.open !== "none" ? undefined : scan.words;
}

/**
 * True when `args` asks `automate-next-step.sh` for an option `profile`
 * refuses (`LOOMWRIGHT_DRIVER_ARGUMENTS`), or cannot be read exactly
 * (`shellWords`). Every word is compared, values included: a denied option
 * spelled as another option's value is refused too (never needed). Pure.
 */
function asksDeniedDriverArgument(args: string, profile: LoomwrightDriverProfile, runId?: string): boolean {
  const words = shellWords(args);
  if (words === undefined) return true;
  if (isMergeProfile(profile) && namesOtherRun(words, runId)) return true;
  const rules = LOOMWRIGHT_DRIVER_ARGUMENTS[profile];
  return words.some((w, i) => {
    if (rules.denied.some((d) => w === d || w.startsWith(`${d}=`))) return true;
    if (w.startsWith("--mode=")) return true;
    return w === "--mode" && !rules.modeValues.includes(words[i + 1] ?? "");
  });
}

/**
 * A Loomwright run id as the kernel accepts one (the same shape as
 * `isRunId`, `automate/run-state.ts`, kept here so `sessions/` does not import
 * `automate/`): a letter or digit, then up to 127 of letters, digits, `.`, `_`, `-`.
 */
export const LOOMWRIGHT_RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Whether a profile is one of the two merge profiles, whose driver calls are pinned to one run (`ToolPolicy.loomwrightRunId`). */
function isMergeProfile(profile: LoomwrightDriverProfile): boolean {
  return profile === "merge_parked" || profile === "merge_parked_trust_unprotected";
}

/**
 * `automate-next-step.sh`'s options that take the next word as their value,
 * read from the Loomwright 17.38.0 driver's argument loop. Every other option
 * it knows is a bare flag (`DRIVER_FLAG_OPTIONS`).
 */
const DRIVER_VALUE_OPTIONS: readonly string[] = [
  "--owner-command", "--start", "--resume", "--merge-parked", "--run", "--max-tokens", "--result", "--result-file", "--mode", "--root", "--session-id",
];

/** `automate-next-step.sh`'s bare flag options (17.38.0). */
const DRIVER_FLAG_OPTIONS: readonly string[] = ["--inline-phases", "--notify", "--cheap", "--no-cheap", "--non-interactive", "--trust-unprotected", "-h", "--help"];

/**
 * True when a merge-profile driver call (`args`, already read by `shellWords`)
 * could act on a run other than `runId`, or on any run while no run is pinned
 * (fail closed). The words are walked as the 17.38.0 driver walks them: an
 * option in `DRIVER_VALUE_OPTIONS` takes the next word as its value, one in
 * `DRIVER_FLAG_OPTIONS` takes none, and any other word that does not start
 * with `-` is the run file, which the driver accepts at ANY position (one run
 * file only). So every `--run` value must equal `runId`, and every run-file
 * word must be a path whose last segment is exactly `<runId>.md`. An option
 * the driver does not know (also `--option=value`, which the driver does not
 * parse) is refused, so a later driver option that takes a value cannot hide
 * a run file. Without the pin, a merge run launched for one parked item could
 * answer or merge another run's item, past `kernel_automate_merge_check`'s
 * `go` for this one. Pure.
 */
function namesOtherRun(words: readonly string[], runId: string | undefined): boolean {
  const pinned = runId !== undefined && LOOMWRIGHT_RUN_ID.test(runId) ? runId : undefined;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i] as string;
    if (DRIVER_VALUE_OPTIONS.includes(w)) {
      const value = words[i + 1];
      if (value === undefined) return true;
      if (w === "--run" && (pinned === undefined || value !== pinned)) return true;
      i += 1;
    } else if (DRIVER_FLAG_OPTIONS.includes(w)) {
      continue;
    } else if (w.startsWith("-")) {
      return true;
    } else if (pinned === undefined || basenameOf(w) !== `${pinned}.md`) {
      return true;
    }
  }
  return false;
}

/** The last `/`-separated segment of an absolute path (pure; `node:path`'s `basename` reads the same here). */
function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The program word a driver call starts with, and the one space after it. */
const BASH_WORD = "bash ";

/**
 * Loomwright's fleet sampler for a `--parallel` wave (`skills/automate-loop/lanes.md` step 7, Loomwright 18.16.1): the
 * coordinator starts it as its own detached child (`run_in_background`; a `&` is a metacharacter, refused before this),
 * and it runs the owner's machine hold rule each sample (`automate-hold.sh tick-run`, D70). Admitted to the coordinator
 * only (`ToolPolicy.loomwrightLaneCoordinator`), and only in the shape `laneSamplerArgsRunId` reads, for the run the
 * call is pinned to.
 */
export const LANE_SAMPLER = "lane-sampler.sh";

/** A process id as the sampler's `--parent-pid` must be written: digits, no leading zero (never `$PPID`, never 0). */
const SAMPLER_PID = /^[1-9][0-9]{0,9}$/;

/**
 * The run id a sampler call's arguments name, or `undefined` unless they are exactly `--parent-run-id <run id>
 * --parent-pid <pid>` (the two pairs in either order, each once, nothing else: no `--root`, `--fleet-log`,
 * `--interval`, `--max-samples` or `--once`, which would move what it reads or writes). Read as bash passes the words
 * (`shellWords`, fail closed). Pure.
 */
function laneSamplerArgsRunId(args: string): string | undefined {
  const words = shellWords(args);
  if (words === undefined || words.length !== 4) return undefined;
  const pairs = new Map<string, string>();
  for (let i = 0; i < 4; i += 2) pairs.set(words[i] as string, words[i + 1] as string);
  const runId = pairs.get("--parent-run-id");
  const pid = pairs.get("--parent-pid");
  if (pairs.size !== 2 || runId === undefined || pid === undefined) return undefined;
  return LOOMWRIGHT_RUN_ID.test(runId) && SAMPLER_PID.test(pid) ? runId : undefined;
}

/**
 * The run id a Bash `command` asks the sampler to watch when it is an admitted path to `lane-sampler.sh` in its one
 * shape (`laneSamplerArgsRunId`), else `undefined`. The gate uses it to pin an unpinned coordinator (a new parallel
 * run, whose id Loomwright makes after launch) to its checkout's one running parallel run before it decides. Pure.
 */
export function laneSamplerRunId(command: string, admitted: readonly string[]): string | undefined {
  const sampler = admitted.find((p) => basenameOf(p) === LANE_SAMPLER);
  if (sampler === undefined) return undefined;
  for (const head of [`${BASH_WORD}${sampler} `, `${BASH_WORD}"${sampler}" `]) {
    if (command.startsWith(head)) return laneSamplerArgsRunId(command.slice(head.length - 1));
  }
  return undefined;
}

/**
 * An unquoted path word bash reads as written: absolute, and only characters
 * that no expansion touches (no quote, backslash, glob, brace, tilde, `!`,
 * `#`, space or tab).
 */
const PLAIN_PATH = /^\/[A-Za-z0-9_./@%+=:,-]*$/;

/**
 * The admitted path `command` runs, or `undefined`. Pure: no I/O.
 *
 * `command` is `bash <path>` or `bash "<path>"`, then nothing or a space and
 * arguments (read as the prefix rule reads them), where `<path>` equals one of
 * `admitted` exactly. An unquoted path must be a `PLAIN_PATH` word; a
 * double-quoted one is absolute too (the session's cwd never picks the file)
 * and holds no backslash, `$` or backtick. A single-quoted path,
 * another program, a flag before the path (`bash -c`, `bash -x`), a second
 * space, or anything glued to the closing quote is no match. Nor is a call
 * that asks the script for a subcommand `LOOMWRIGHT_DENIED_SUBCOMMANDS`
 * refuses, nor a call of an allow-only script whose first argument is not one
 * `LOOMWRIGHT_ALLOWED_SUBCOMMANDS` lists, nor a call of `automate-next-step.sh` with an option `profile`
 * refuses (`LOOMWRIGHT_DRIVER_ARGUMENTS`; absent ⇒ `automate_run`). The caller
 * then denies it `bash_prefix_not_allowed`, as for any unlisted command. The
 * caller runs the parsed check first (`decideToolUse`, `parseBashCommand`: an
 * unquoted metacharacter is `bash_shell_metacharacter`, an unmodelled form
 * `bash_unparsed`, so a metacharacter reaching here is quoted text); beyond
 * those two checks this does not read the arguments.
 */
export function matchLoomwrightScript(
  command: string,
  admitted: readonly string[],
  profile: LoomwrightDriverProfile = "automate_run",
  runId?: string,
  laneCoordinator = false,
  released: readonly ReleasedLoomwrightSubcommand[] = [],
): string | undefined {
  if (admitted.length === 0 || !command.startsWith(BASH_WORD)) return undefined;
  const rest = command.slice(BASH_WORD.length);
  let path: string;
  let after: string;
  if (rest.startsWith('"')) {
    const close = rest.indexOf('"', 1);
    if (close === -1) return undefined;
    path = rest.slice(1, close);
    if (!path.startsWith("/") || /[\\$`]/.test(path)) return undefined;
    after = rest.slice(close + 1);
  } else {
    const space = rest.indexOf(" ");
    path = space === -1 ? rest : rest.slice(0, space);
    if (!PLAIN_PATH.test(path)) return undefined;
    after = space === -1 ? "" : rest.slice(space);
  }
  if (after !== "" && !after.startsWith(" ")) return undefined;
  if (!admitted.includes(path)) return undefined;
  if (basenameOf(path) === LANE_SAMPLER) {
    // The coordinator's own sampler only, at its one shape, for the run this call is pinned to (`laneSamplerRunId`).
    if (!laneCoordinator) return undefined;
    const sampled = laneSamplerArgsRunId(after);
    return sampled !== undefined && runId !== undefined && sampled === runId ? path : undefined;
  }
  if (laneCoordinator) {
    if (asksCoordinatorRefused(path, after)) return undefined;
  } else {
    if (asksDeniedSubcommand(path, after) && !asksReleasedSubcommand(path, after, released)) return undefined;
    if (asksUnlistedSubcommand(path, after)) return undefined;
  }
  if (basenameOf(path) === LOOMWRIGHT_ARGUMENT_DRIVER && asksDeniedDriverArgument(after, profile, runId)) return undefined;
  return path;
}

/** `s` with every regular-expression metacharacter escaped (pure). */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The admitted form of a Loomwright script that a refused Bash `command` names, as text for the deny reason, or
 * `undefined` when the command names none of `admitted` (pure; no I/O; it admits nothing and never changes a decision).
 *
 * Why (run automate-2026-12-09-005520, sessions 455 to 457, 2026-12-11): a coordinator tried `P=<dir>; $P/<script>`
 * (`bash_shell_metacharacter`), the bare absolute path, and `bash loomwright/scripts/<script>` (both
 * `bash_prefix_not_allowed`), never the one form `matchLoomwrightScript` admits, and gave up. A bare reason code does
 * not say what would run. The script is named by its file name anywhere in the command (after a `/`, a space, a quote
 * or `=`); the first admitted path whose file name appears wins. A command that already starts with that exact
 * `bash <path>` was refused for its arguments or for something chained after it, and the text says so instead.
 */
export function admittedScriptForm(command: string, admitted: readonly string[]): string | undefined {
  for (const path of admitted) {
    const name = basenameOf(path);
    if (name === "" || !new RegExp(`(?:^|[\\s/"'=])${escapeRegExp(name)}(?=$|[\\s"';|&)])`).test(command)) continue;
    const exact = command.startsWith(`${BASH_WORD}${path}`) || command.startsWith(`${BASH_WORD}"${path}"`);
    const form = `bash ${path} <arguments>`;
    if (exact) {
      return `${name} was called in its admitted form, but this session may not run it with these arguments or with anything chained after it; the admitted form is exactly \`${form}\`, one command per call (no ;, &&, |, $(…) or redirect).`;
    }
    return `Loomwright's ${name} runs only as exactly \`${form}\`: "bash" first, the full path written out, one command per call (no variable such as $P, no relative or bare path, no ;, &&, | or $(…)).`;
  }
  return undefined;
}

/**
 * The run system prompt's paragraph naming the admitted script form (D60 coordinator resume, 2026-12-11), or
 * `undefined` for no admitted scripts. Kernel text only: the paths are the session's own, read from the install it loads
 * (`loomwright_path`). Pure.
 */
export function admittedScriptsNote(admitted: readonly string[]): string | undefined {
  const first = admitted[0];
  if (first === undefined) return undefined;
  const dir = first.slice(0, first.lastIndexOf("/"));
  const names = admitted.map(basenameOf);
  const example = names.includes("automate-helpers.sh") ? `bash ${dir}/automate-helpers.sh lane-info` : `bash ${first}`;
  return [
    `Loomwright's scripts in this session are under ${dir}/ and the kernel admits each only as exactly \`bash ${dir}/<script> <arguments>\`: "bash" first, the full path written out, one command per call. A variable (\`P=…; $P/<script>\`), a bare or relative path, or \`;\`, \`&&\`, \`|\` or \`$(…)\` in the same call is refused. For example: \`${example}\`.`,
    `Admitted scripts: ${names.join(", ")}.`,
  ].join(" ");
}
