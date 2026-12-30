// The variables the kernel itself may set in a session's environment, apart
// from the auth provider's and the Loomwright host switch's: the tool deferral
// switch and the session marker (D51) in every session, and the GitHub names
// in a live, write-granted session only (`github-session-auth.ts`). Dependency-free:
// the contract validator (`loomwright/contract.ts`, loaded by the `studio`
// CLI) imports it to refuse a host switch that names one of them.
import type { ChildEnv } from "../auth/types.js";

/**
 * The Agent SDK's tool deferral, turned off on every launch (a start and
 * every resume attempt) but the ones `TOOL_DEFERRAL_ON` is for. With deferral on, the bundled CLI offers MCP tools
 * only through its `ToolSearch` meta-tool, which no policy lists, so the gate
 * denies the load and the session can call none of its kernel tools. With it
 * off, every tool is offered from the start and the gate decides each call by
 * its exact name, so the policy stays exactly the user's list. Undocumented in
 * the SDK's types: probed on 0.3.284 (docs/evidence/agent-sdk-tool-loading-probe.md).
 * Spread last, after the auth env and the host switch, so a variable inherited
 * from the daemon's environment cannot turn it back on; a contract whose host
 * switch names it is refused (`isKernelSessionEnvVar`).
 */
export const TOOL_DEFERRAL_OFF: Readonly<ChildEnv> = Object.freeze({ ENABLE_TOOL_SEARCH: "false" });

/**
 * The CLI's PowerShell tool, turned off on every launch (D238): the gate reads bash only, and refuses that tool by name
 * (`windows_shell_blocked`). The launch also lists it in `disallowedTools`. Spread last, as the deferral switch is.
 */
export const POWERSHELL_OFF: Readonly<ChildEnv> = Object.freeze({ CLAUDE_CODE_USE_POWERSHELL_TOOL: "0" });

/**
 * D301: a session that reads web pages also has the CLI's attachments turned off. Other sessions don't, because that leaves out
 * the list of their skills too; for them `./prompt.ts` is what holds. Spread last, as the switches above.
 * `test/prompt-is-text.test.ts` shows on the bundled CLI (2.1.284) that it obeys this.
 */
export const ONLY_THE_PROMPT: Readonly<ChildEnv> = Object.freeze({ CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });

/**
 * D248: the deferral on, for a session with many connection tools (`loadsOnDemand`, `./tool-list.ts`). There the gate lets
 * `ToolSearch` run, and every kernel tool but a connection's is marked `alwaysLoad`, so what the probe above found broken
 * (a session that could reach none of its kernel tools) can't come back.
 */
export const TOOL_DEFERRAL_ON: Readonly<ChildEnv> = Object.freeze({ ENABLE_TOOL_SEARCH: "true" });

/**
 * The fixed names the kernel sets in a live, write-granted session's
 * environment (phase 8 item 04), beside the `GIT_CONFIG_` family
 * (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`, `GIT_CONFIG_VALUE_n`): `gh`'s config
 * dir, where the session's token file is read from, and the switch that stops
 * git asking for a password on a terminal. Never `GH_TOKEN`.
 */
export const GITHUB_SESSION_ENV_NAMES: readonly string[] = Object.freeze(["GH_CONFIG_DIR", "GIT_TERMINAL_PROMPT"]);

/**
 * The session marker (D51): set to the session's row id in the environment of
 * every process the kernel spawns for a session (a start and every resume
 * attempt, `SessionManager`'s spawn), so the `studio` CLI run from that
 * session's tools forwards it as the `x-studio-session` header and the API
 * never counts that request as the owner being seen (`../console/away.ts`).
 * A label for the away setting's presence check, not a credential.
 */
export const STUDIO_SESSION_ENV = "STUDIO_SESSION_ID";

/**
 * Loomwright's PR claim holder (phase 8 item 28g). Loomwright 18.2.0 added a PR
 * claim: in its claim scope (a repo whose owner is in `LOOMWRIGHT_CLAIM_OWNERS`;
 * 18.x defaulted to `vikashruhilgit`, 19.0.0 has no default) an `/automate --inline-phases` run stops at PICK
 * with `claim_holder_not_in_session` unless the session's environment carries
 * this name, because its drain writes PRs from that session and the claim guard
 * admits only the holder it finds there (`scripts/automate-next-step.sh`'s
 * header; the holder is read once at PICK and recorded as the run's
 * `- claim_holder:`). A session cannot set its own environment, so the kernel,
 * which starts the session, sets it, only for the `/automate` run sessions it
 * launches (`automate/launch.ts`) and on every attempt of their resumes.
 */
export const CLAIM_HOLDER_ENV = "LOOMWRIGHT_CLAIM_HOLDER";

/**
 * Loomwright's holder rule, read off 18.3.0's `scripts/adapters/orca/pr-claim.sh` (`valid_holder`, lines 204-207, and the
 * `loomwright@*` check, lines 269-273) and probed against that script (docs/evidence/phase-8-28g-claim-holder.md): at most
 * 100 characters of `[A-Za-z0-9._:@/+-]`, starting `loomwright@`. Pinned to that version: a later Loomwright that
 * changes the rule needs the probe re-run.
 */
const CLAIM_HOLDER_RE = /^loomwright@[A-Za-z0-9._:@/+-]{1,89}$/;

/** Whether `value` is a holder Loomwright accepts. */
export function isClaimHolder(value: unknown): value is string {
  return typeof value === "string" && CLAIM_HOLDER_RE.test(value);
}

/** One holder part: the characters Loomwright allows in a label, anything else as `-`. */
function holderPart(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]/g, "-");
}

/**
 * The holder the kernel gives every `/automate` run session for `repo` on this
 * machine: `loomwright@<short host>/studio-<owner>-<repo>`, the shape Loomwright
 * itself generates (`loomwright@<hostname -s>/<label>`). One holder per repo, not
 * per run: the run id is Loomwright's and unknown before the session starts, and a
 * resumed or merge session of the same run must carry the holder its run file
 * recorded at PICK. One drain per checkout at a time (invariant 4) keeps two Studio
 * runs from sharing it; a run the owner starts in a terminal holds its own.
 * Truncated to Loomwright's 100 characters.
 */
export function studioClaimHolder(repo: string, hostname: string): string {
  const host = holderPart(hostname.split(".")[0] ?? "") || "localhost";
  return `loomwright@${host}/studio-${holderPart(repo.replace("/", "-"))}`.slice(0, 100);
}

/**
 * Loomwright's PR claim scope (phase 8 item 28l). Loomwright's `pr-claim.sh scope` answers `skipped
 * reason=out_of_scope`, before any GitHub call, for a repo whose owner is not in `LOOMWRIGHT_CLAIM_OWNERS`, and both
 * its drivers ask that same scope before the take. Since Loomwright 19.0.0 the claim is opt-in: unset or blank lists
 * no owner, so every repo is out of scope (18.x read unset as its default `vikashruhilgit`; probed on both:
 * `docs/evidence/phase-8-28l-claim-off-probe.md`). So the kernel sets the value on every kernel session of a
 * playbook's runs (a start, each resume attempt and every continuation, `automate/launch.ts`), in its lanes' commands
 * (`SessionManager.laneCommandEnv`) and in the retire close runner when it knows the playbook
 * (`loomwright/run-close.ts`), from `claimOwnersFor`: `CLAIM_OFF_OWNERS` when the playbook's `pr_claim` is `off` (the
 * default, `../playbooks/types.ts`), and the run's repo owner (its `owner/name`, the GitHub remote of the workspace the
 * run works in) when it is `on`. A page run (no playbook) gets no value, which Loomwright 19 reads as out of scope. An
 * inherited value is always dropped, as the holder is, so only the playbook's policy decides. Why off is the default:
 * Studio's GitHub App bot comments as `CONTRIBUTOR`, which Loomwright's claim counts only for a bot login the owner
 * trusts, so with the claim on and no trusted bot its drains park `claim_unreadable`.
 */
export const CLAIM_OWNERS_ENV = "LOOMWRIGHT_CLAIM_OWNERS";

/**
 * The kernel's off value for `CLAIM_OWNERS_ENV`: a name no GitHub owner can have (a login has no `.`), so it puts every
 * repo out of scope whatever Loomwright reads an unset name as. Probed on 18.16.1 and 19.0.0
 * (`docs/evidence/phase-8-28l-claim-off-probe.md`: exact, case-insensitive token match, no substring or glob); a later
 * Loomwright that changes the scope rule needs the probe re-run (`docs/OPEN_QUESTIONS.md`).
 */
export const CLAIM_OFF_OWNERS = "studio.claim-off";

/** A GitHub login: 1-39 letters, digits and single inner hyphens. One token of Loomwright's comma/space-split list. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Whether `value` is a claim scope the kernel sets: `CLAIM_OFF_OWNERS`, or one GitHub login (a run's repo owner, `on`). */
export function isClaimOwnersValue(value: unknown): value is string {
  return value === CLAIM_OFF_OWNERS || (typeof value === "string" && GITHUB_LOGIN.test(value));
}

/**
 * The `CLAIM_OWNERS_ENV` value for a playbook run's kernel sessions (28l): `CLAIM_OFF_OWNERS` for `off`; for `on`, the
 * owner of `repo` (`owner/name`), the one owner that puts the run's own PRs in scope. `on` with no repo, or one whose
 * owner is not a GitHub login, is `undefined`: no value, which Loomwright 19 reads as out of scope, so the claim is
 * skipped rather than widened to an owner the run does not work in.
 */
export function claimOwnersFor(prClaim: "off" | "on", repo: string | null | undefined): string | undefined {
  if (prClaim === "off") return CLAIM_OFF_OWNERS;
  const parts = typeof repo === "string" ? repo.split("/") : [];
  const owner = parts.length === 2 && parts[1] !== "" ? parts[0] : undefined;
  return owner !== undefined && GITHUB_LOGIN.test(owner) ? owner : undefined;
}

/** The prefix of the git config-from-env family the kernel sets in a live, write-granted session. */
const GIT_CONFIG_ENV_PREFIX = "GIT_CONFIG_";

/** Every name the kernel may set in a session's environment. A contract may never name one. */
const KERNEL_SESSION_ENV_NAMES: ReadonlySet<string> = new Set([...Object.keys(TOOL_DEFERRAL_OFF), ...Object.keys(POWERSHELL_OFF), ...Object.keys(ONLY_THE_PROMPT), ...GITHUB_SESSION_ENV_NAMES, STUDIO_SESSION_ENV, CLAIM_HOLDER_ENV, CLAIM_OWNERS_ENV]);

/** Whether the kernel may set `name` in a session's environment (the tool deferral switch and the session marker everywhere, the GitHub names in a live, write-granted session, the claim holder and the claim scope in an `/automate` run session). */
export function isKernelSessionEnvVar(name: string): boolean {
  return KERNEL_SESSION_ENV_NAMES.has(name) || name.startsWith(GIT_CONFIG_ENV_PREFIX);
}
