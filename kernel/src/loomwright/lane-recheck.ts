// D174: the owner's "Re-check this PR" on one lane parked for the owner's merge whose PR head moved on GitHub since the
// park (someone pushed to its branch: a merge of main, a fix for a review nit). Loomwright parks such a lane and never
// reviews the new head by itself; the way back into its review loop is its own declared action, run by the owner.
// Read off the installed Loomwright's contract, not its internals:
//
//   - `docs/cockpit.json` (18.32.2+) declares the guarded action `automate-lane-redrain`: `scripts/automate-lanes.sh
//     lane-launch <lane_dir> --owner-command <owner_command> --resume-run <run_id>`, `manual_only`, effect outward. Its
//     `refuses`: a dir that is not a lane, an empty owner command or a running lane launch nothing; once launched, the
//     lane's RECONCILE re-drains a parked PR whose head moved on the forge with no drain there at that head (the newest
//     review is read, findings fixed), re-parks anything else as it was, and never merges;
//   - the head the lane parked on is its run file's `## Current` `- ready_sha:` (`docs/result-schemas/automate-run.md`:
//     "the durable READY record", written when a drain ends READY), with `pause_reason: awaiting_merge`;
//   - `lane-status --json` reads the lane `awaiting_merge` and its PR (`pr`);
//   - what its RECONCILE re-drains (`automate-next-step.sh` `ns_head_moved_due`, 18.32.2): the PR open, its head moved,
//     GitHub's `mergeable` MERGEABLE, and the new head descending from the lane's (compare `ahead`, `behind_by: 0`).
//     Anything else re-parks as it was, without a word on the lane, so Studio checks the same facts before it offers
//     the press: a Re-check is never offered when Loomwright would quietly do nothing.
//
// What the kernel adds:
// - the button shows only when every fact agrees: Loomwright reads the lane `awaiting_merge`, the kernel reads it
//   stopped (no live wrapper, no question, no answer being resumed), its run file parks it `awaiting_merge` on a full
//   `ready_sha`, GitHub (`gh pr view`, `gh api …/compare`) reads the PR open and mergeable at a head that builds on the
//   parked one, and the active install declares the action. Any fact unread hides it: nothing is guessed;
// - an owner route only: the API server refuses it to a kernel-started session (`isLaneRecheckWrite`), so Wright and
//   the Manager never reach it, and no tool, wake, answer path or policy does (invariant 2);
// - never a second drain: the same checks again at the press, one Re-check per lane at a time, and Loomwright's own
//   launch lock and claim refuse a race. Studio never merges (invariant 4): the re-drain parks again for the owner;
// - the action's own args template, filled from the lane (`lane_dir` from the lane table, `run_id` the lane's run, the
//   run's recorded owner command), run under the run's lane command env without the guard opt-out (D156 is separate),
//   as D170's queue add runs `automate-queue-add`: a lane launched without that env would lack its run's auth;
// - the kill switch: engaged, nothing is launched;
// - one `lane_recheck` event per press that reached the launch, with the outcome, which the Lanes page shows on the lane.

import { readRunText } from "../fence/read-plain.js";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { stripCredentialEnv } from "../auth/credential-env.js";
import type { BaseEnv } from "../auth/types.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isRunId, parseRunFile } from "../automate/run-state.js";
import type { CockpitActionDef } from "./actions.js";
import { scriptPathOf } from "./actions.js";
import { withoutGateOptout } from "./gate-optout-env.js";
import { isLaneDirOf, isLaneName, laneScriptOf, parentRunFileOf, parseLaneStatus, psRead, readLaneTable, readLanesOf, runScript } from "./lanes.js";
import type { LaneKernelState, PsRead, ScriptRun } from "./lanes.js";
import type { LaneRunRow } from "./lane-watch.js";
import { runGh } from "./readiness.js";
import type { GhRunner } from "./readiness.js";

export const LANE_RECHECK_EVENT = "lane_recheck";
/** The guarded action Loomwright declares for it (`docs/cockpit.json`, 18.32.2+). */
export const REDRAIN_ACTION = "automate-lane-redrain";
const REDRAIN_INPUTS = ["lane_dir", "owner_command", "run_id"] as const;
type RedrainInput = Readonly<Record<(typeof REDRAIN_INPUTS)[number], string>>;

/** Whether `method path` is the owner's Re-check of a lane's PR: refused to a marked session by the API server. */
export function isLaneRecheckWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/recheck$/.test(path);
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const SHA = /^[0-9a-f]{40}$/;
const firstOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unavailable") : "unavailable");

/** The action's args with each `<input>` placeholder filled; undefined for any placeholder it doesn't fill. Pure. */
export function redrainArgsOf(template: readonly string[], input: RedrainInput): string[] | undefined {
  const out: string[] = [];
  for (const word of template) {
    const m = /^<([a-z_]+)>$/.exec(word);
    if (m === null) {
      if (/[<>]/.test(word)) return undefined;
      out.push(word);
      continue;
    }
    const key = m[1] as string;
    if (!(REDRAIN_INPUTS as readonly string[]).includes(key)) return undefined;
    out.push(input[key as (typeof REDRAIN_INPUTS)[number]]);
  }
  return out;
}

/**
 * The active install's `automate-lane-redrain`, when it is declared as Studio can run it: a guarded action, owner-only
 * (`manual_only`), taking exactly the three inputs the lane fills, with no other placeholder in its args. Pure.
 */
export function redrainActionOf(actions: readonly CockpitActionDef[]): CockpitActionDef | undefined {
  const a = actions.find((x) => x.name === REDRAIN_ACTION && x.kind === "action");
  if (a === undefined || !a.manual_only || a.script === null) return undefined;
  if (a.needs_input.length !== REDRAIN_INPUTS.length || !REDRAIN_INPUTS.every((k) => a.needs_input.includes(k))) return undefined;
  if (redrainArgsOf(a.args_template, { lane_dir: "x", owner_command: "x", run_id: "x" }) === undefined) return undefined;
  return a;
}

/**
 * What GitHub says of a PR now: its state word (`OPEN`, `MERGED`, `CLOSED`), head commit, `mergeable` word
 * (`MERGEABLE`, `CONFLICTING`, `UNKNOWN` while GitHub still computes it) and whether that head builds on the parked one
 * (`true`: compare `ahead` with `behind_by: 0`; `false`: anything else, a rewrite; `null`: not asked or unread).
 */
export interface PrHead {
  readonly state: string;
  readonly head_sha: string;
  readonly mergeable: string;
  readonly descends: boolean | null;
}

/** A fresh read of `pr` against the head it parked on, run in `cwd`; undefined when the PR can't be read. */
export type PrHeadRead = (pr: string, parkedSha: string, cwd: string) => Promise<PrHead | undefined>;

/** `gh pr view <url> --json state,headRefOid,mergeable`'s answer, before the compare. Pure; undefined for anything else. */
export function prHeadOf(stdout: string): Omit<PrHead, "descends"> | undefined {
  let doc: Record<string, unknown>;
  try {
    doc = rec(JSON.parse(stdout));
  } catch {
    return undefined;
  }
  const head = typeof doc.headRefOid === "string" ? doc.headRefOid.toLowerCase() : "";
  const word = (v: unknown): string | undefined => (typeof v === "string" && /^[A-Z_]{1,20}$/.test(v) ? v : undefined);
  const state = word(doc.state);
  if (!SHA.test(head) || state === undefined) return undefined;
  return { state, head_sha: head, mergeable: word(doc.mergeable) ?? "UNKNOWN" };
}

/** GitHub's compare `A...B` answer: whether B builds on A (`ahead`, `behind_by: 0`). Pure; null unread. */
export function descendsOf(stdout: string): boolean | null {
  let doc: Record<string, unknown>;
  try {
    doc = rec(JSON.parse(stdout));
  } catch {
    return null;
  }
  if (typeof doc.status !== "string") return null;
  return doc.status === "ahead" && doc.behind_by === 0;
}

const GITHUB_PR = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/[1-9]\d{0,8}$/;

/** The real read: `gh` with the kernel's env, credentials stripped (as the readiness check reads GitHub). */
export function ghPrHead(gh: GhRunner = runGh, baseEnv: BaseEnv = process.env): PrHeadRead {
  return async (pr, parkedSha, cwd) => {
    const m = GITHUB_PR.exec(pr);
    if (m === null || !SHA.test(parkedSha)) return undefined;
    const env = stripCredentialEnv(baseEnv);
    let head: Omit<PrHead, "descends"> | undefined;
    try {
      head = prHeadOf(await gh(["pr", "view", pr, "--json", "state,headRefOid,mergeable"], cwd, env, 20_000));
    } catch {
      return undefined;
    }
    if (head === undefined) return undefined;
    if (head.state !== "OPEN" || head.head_sha === parkedSha) return { ...head, descends: null };
    let descends: boolean | null = null;
    try {
      descends = descendsOf(await gh(["api", `repos/${m[1] as string}/${m[2] as string}/compare/${parkedSha}...${head.head_sha}`], cwd, env, 20_000));
    } catch {
      descends = null;
    }
    return { ...head, descends };
  };
}

/** How long the page reuses one PR's head read: the page refreshes often, and a push is not missed for longer than this. */
export const PAGE_HEAD_TTL_MS = 30_000;
const pageHeads = new Map<string, { readonly at: number; readonly head: PrHead | undefined }>();

/** `read`, reusing an answer younger than `PAGE_HEAD_TTL_MS` for the same PR (the page only; a press always reads fresh). */
export async function cachedPrHead(read: PrHeadRead, pr: string, parkedSha: string, cwd: string, nowMs: number): Promise<PrHead | undefined> {
  const key = `${pr} ${parkedSha}`;
  const hit = pageHeads.get(key);
  if (hit !== undefined && nowMs - hit.at >= 0 && nowMs - hit.at < PAGE_HEAD_TTL_MS) return hit.head;
  const head = await read(pr, parkedSha, cwd);
  pageHeads.delete(key);
  pageHeads.set(key, { at: nowMs, head });
  if (pageHeads.size > 200) pageHeads.delete(pageHeads.keys().next().value as string);
  return head;
}

/** Test seam: forget the page's cached heads. */
export function clearPrHeadCache(): void {
  pageHeads.clear();
}

/** The head a lane parked on, from its run file: `awaiting_merge` with a full `ready_sha`, and the PR it names. */
export interface ParkedHead {
  readonly sha: string;
  readonly pr: string | null;
}

/** One lane run file's text, read as a merge park. Pure; undefined for anything else (another park, no full sha). */
export function parkedHeadOf(runId: string, text: string): ParkedHead | undefined {
  const cur = parseRunFile(runId, text)?.current;
  if (cur === undefined || cur === null) return undefined;
  const parked = cur.status === "awaiting_merge" || cur.pause_reason === "awaiting_merge";
  const sha = (cur.ready_sha ?? "").toLowerCase();
  if (!parked || !SHA.test(sha)) return undefined;
  return { sha, pr: cur.pr };
}

/** The lane's own run file (in its lane dir, while it is there), read as a merge park; undefined when unread. */
export function readParkedHead(checkout: string, parentRunId: string, row: { readonly lane: string; readonly path: string; readonly run_id: string | null }): ParkedHead | undefined {
  if (row.run_id !== `${parentRunId}-${row.lane}` || !isLaneDirOf(row.path, checkout, parentRunId)) return undefined;
  try {
    return parkedHeadOf(row.run_id, readRunText(join(row.path, ".supervisor", "automate", `${row.run_id}.md`)));
  } catch {
    return undefined;
  }
}

/** On the Lanes page: the lane's PR moved since it parked, so the owner's Re-check acts. */
export interface LaneRecheckView {
  readonly pr: string;
  /** The head the lane parked on (its `ready_sha`), and the PR's head on GitHub now. */
  readonly parked_sha: string;
  readonly head_sha: string;
}

/** The facts the button needs. Pure: null unless every one agrees. */
export function recheckViewOf(f: {
  readonly lwState: string | null;
  readonly kernelState: LaneKernelState | null;
  readonly settled: boolean;
  readonly declared: boolean;
  readonly pr: string | null;
  readonly parked: ParkedHead | undefined;
  readonly head: PrHead | undefined;
}): LaneRecheckView | null {
  if (f.settled || !f.declared || f.lwState !== "awaiting_merge" || f.kernelState !== "stopped") return null;
  if (f.pr === null || f.parked === undefined || f.head === undefined) return null;
  if (f.parked.pr !== null && f.parked.pr !== f.pr) return null;
  if (f.head.state !== "OPEN" || f.head.head_sha === f.parked.sha || f.head.mergeable !== "MERGEABLE" || f.head.descends !== true) return null;
  return { pr: f.pr, parked_sha: f.parked.sha, head_sha: f.head.head_sha };
}

/** The newest owner Re-check of a lane, for the Lanes page: when, and whether Loomwright took it. */
export interface LaneRecheckLast {
  readonly at: string;
  readonly ok: boolean;
  /** Loomwright's launch line when it started; why not, in the owner's words, when it didn't. */
  readonly said: string;
  readonly parked_sha: string;
  readonly head_sha: string;
}

/** The newest owner Re-check of each lane of linked run `laneRun`, by lane (scoped by the event's `lane_run`). */
export function recheckLastOf(store: Store, laneRun: number): Map<string, LaneRecheckLast> {
  const rows = store
    .prepare<[string, number], { payload_json: string | null; at: string }>(
      "SELECT payload_json, at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC",
    )
    .all(LANE_RECHECK_EVENT, laneRun);
  const out = new Map<string, LaneRecheckLast>();
  for (const row of rows) {
    let p: Record<string, unknown>;
    try {
      p = rec(JSON.parse(row.payload_json ?? "null"));
    } catch {
      continue;
    }
    if (p.lane_run !== laneRun || p.by !== "owner" || typeof p.lane !== "string" || out.has(p.lane) || typeof p.ok !== "boolean") continue;
    const said = p.ok ? (typeof p.line === "string" ? p.line : "") : typeof p.message === "string" ? p.message : "";
    out.set(p.lane, { at: row.at, ok: p.ok, said: said.slice(0, 300), parked_sha: typeof p.parked_sha === "string" ? p.parked_sha : "", head_sha: typeof p.head_sha === "string" ? p.head_sha : "" });
  }
  return out;
}

export interface RecheckInput {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** Checks the body's shape. Pure. */
export function recheckInputOf(body: unknown): RecheckInput | { readonly error: string; readonly message: string } {
  const b = rec(body);
  if (!isRunId(b.parent_run_id)) return { error: "invalid_input", message: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "invalid_input", message: "lane, L1 to L99" };
  return { parent_run_id: b.parent_run_id, lane: b.lane };
}

export interface RecheckDeps {
  readonly run?: ScriptRun;
  /** The workspace's active Loomwright install and its declared actions; throws when it can't be resolved. */
  readonly target: () => { readonly installPath: string; readonly actions: readonly CockpitActionDef[] };
  /** `SessionManager.laneCommandEnv` for the run's coordinator session. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly prHead: PrHeadRead;
  readonly killSwitchEngaged: () => boolean;
  readonly now: () => Date;
  readonly ps?: PsRead;
  readonly nowMs?: () => number;
  /** The client that sent it (`app`, `cli`), recorded on the event. */
  readonly client?: string;
}

export type RecheckResult =
  | { readonly ok: true; readonly line: string; readonly parked_sha: string; readonly head_sha: string }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly line?: string };

/** The Re-checks running now, by lane: a second click waits for nothing and is refused. */
const inFlight = new Set<string>();

function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

const short = (sha: string): string => sha.slice(0, 7);

/** `lane-launch`'s outcome, in the owner's words. Pure. */
export function recheckOutcome(lane: string, code: number | null, stdout: string, stderr: string): { readonly ok: true; readonly line: string } | { readonly ok: false; readonly error: string; readonly message: string; readonly line: string } {
  const lines = (stdout + "\n" + stderr).split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const launchLines = lines.filter((l) => l.startsWith("lane-launch:"));
  const launched = launchLines.find((l) => l.startsWith(`lane-launch: launched ${lane} `));
  const said = (launched ?? launchLines[launchLines.length - 1] ?? lines[lines.length - 1] ?? "").slice(0, 300);
  const bare = said.replace(/^lane-launch: /, "");
  if (code === 0 && launched !== undefined) return { ok: true, line: said };
  if (code === null) return { ok: false, error: "lane_launch_failed", message: `Loomwright's launch did not finish for ${lane}; look at the lane again before trying again.`, line: said };
  if (code === 4 || /^lane-launch: HELD — /.test(said)) return { ok: false, error: "lane_launch_held", message: `${lane} was not re-checked: Loomwright held the launch (${bare}). Try again once it clears.`, line: said };
  if (code === 3 || /^lane-launch: BLOCKED — /.test(said)) return { ok: false, error: "lane_launch_blocked", message: `${lane} was not re-checked: Loomwright blocked the launch (${bare}).`, line: said };
  return { ok: false, error: "lane_launch_refused", message: `${lane} was not re-checked: ${bare || `Loomwright's launch exited ${String(code)}`}.`, line: said };
}

/**
 * The owner's Re-check of one lane of linked run `input.parent_run_id` in `checkout` (see the module comment). Every
 * refusal before the launch runs nothing and records nothing. Never throws.
 */
export async function recheckLane(store: Store, checkout: string, input: RecheckInput, deps: RecheckDeps): Promise<RecheckResult> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const key = `${r.id}\u0000${input.lane}`;
  if (inFlight.has(key)) return { ok: false, error: "recheck_in_flight", message: `a Re-check of ${input.lane} is already running` };
  inFlight.add(key);
  try {
    return await recheckOnce(store, r, input, deps);
  } finally {
    inFlight.delete(key);
  }
}

async function recheckOnce(store: Store, r: LaneRunRow, input: RecheckInput, deps: RecheckDeps): Promise<RecheckResult> {
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its lanes are closed out` };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch", message: "Everything is stopped; turn the stop off to re-check a lane." };
  if (r.owner_command === "") return { ok: false, error: "owner_command_unknown", message: "Studio has no command recorded for this run, and Loomwright needs it to relaunch a lane." };
  let target: ReturnType<RecheckDeps["target"]>;
  try {
    target = deps.target();
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: `the active Loomwright install can't be resolved: ${firstOf(err)}` };
  }
  const action = redrainActionOf(target.actions);
  if (action === undefined) return { ok: false, error: "action_undeclared", message: `the installed Loomwright declares no ${REDRAIN_ACTION} action Studio can run, so it can't re-check a PR` };
  const script = scriptPathOf(target.installPath, action.script as string);
  if (script === undefined) return { ok: false, error: "script_unavailable", message: "the action's script is not a file inside the Loomwright install" };
  const table = readLaneTable(r.checkout, r.parent_run_id);
  if (table === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table can't be read now" };
  const row = table.find((t) => t.lane === input.lane);
  if (row === undefined) return { ok: false, error: "lane_unknown", message: `${input.parent_run_id} has no lane ${input.lane}` };
  if (!isLaneDirOf(row.path, r.checkout, r.parent_run_id)) return { ok: false, error: "lane_path_invalid", message: "the lane table names a path outside this run's lanes folder" };
  if (!isRunId(row.run_id)) return { ok: false, error: "lane_run_id_unknown", message: `the lane table records no run for ${input.lane}, and its resume needs one` };
  // The kernel's own read: nothing runs the lane now.
  const states = readLanesOf(r.checkout, r.parent_run_id, deps.ps ?? psRead, deps.nowMs?.() ?? Date.now());
  if (states === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table or a lane's inbox can't be read now" };
  const kernelState = states.states.find((s) => s.lane === input.lane)?.state ?? null;
  if (kernelState !== "stopped") return { ok: false, error: "lane_not_parked", message: `${input.lane} is ${kernelState === null ? "not on the table" : kernelState.replace(/_/g, " ")}: only a lane parked for your merge can be re-checked` };
  // Loomwright's own read: parked for the owner's merge, and its PR.
  const run = deps.run ?? runScript;
  let lw: { readonly state: string; readonly pr: string | null } | undefined;
  try {
    const res = await run(laneScriptOf(target.installPath), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 });
    lw = parseLaneStatus(res.stdout)?.find((l) => l.lane === input.lane);
  } catch {
    lw = undefined;
  }
  if (lw === undefined) return { ok: false, error: "lane_status_unreadable", message: `Loomwright's read of ${input.lane} can't be had now` };
  if (lw.state !== "awaiting_merge") return { ok: false, error: "lane_not_parked", message: `Loomwright reads ${input.lane} ${lw.state.replace(/_/g, " ")}, not parked for your merge` };
  const parked = readParkedHead(r.checkout, r.parent_run_id, row);
  if (parked === undefined) return { ok: false, error: "parked_head_unknown", message: `${input.lane}'s run file records no version it parked on, so Studio can't tell whether its PR changed` };
  const head = lw.pr === null ? undefined : await deps.prHead(lw.pr, parked.sha, r.checkout);
  const view = recheckViewOf({ lwState: lw.state, kernelState, settled: false, declared: true, pr: lw.pr, parked, head });
  if (view === null) {
    if (head === undefined) return { ok: false, error: "pr_unreadable", message: `GitHub's read of ${input.lane}'s PR can't be had now` };
    if (head.state !== "OPEN") return { ok: false, error: "pr_not_open", message: `${input.lane}'s PR is ${head.state.toLowerCase()} on GitHub; there is nothing to re-check` };
    if (head.head_sha === parked.sha) return { ok: false, error: "head_unchanged", message: `${input.lane}'s PR is still at ${short(parked.sha)}, the version it parked on; there is nothing new to re-check` };
    if (head.mergeable !== "MERGEABLE") return { ok: false, error: "pr_not_mergeable", message: head.mergeable === "CONFLICTING" ? `${input.lane}'s PR at ${short(head.head_sha)} conflicts with its base on GitHub; Loomwright would park it again as it is. Resolve the conflict first.` : `GitHub is still working out whether ${input.lane}'s PR at ${short(head.head_sha)} can merge; try again in a minute.` };
    if (head.descends !== true) return { ok: false, error: "head_rewritten", message: head.descends === null ? `GitHub's comparison of ${short(parked.sha)} and ${short(head.head_sha)} can't be had now; try again in a minute.` : `${input.lane}'s branch was rewritten since it parked (${short(head.head_sha)} does not build on ${short(parked.sha)}); Loomwright only re-checks a version that builds on the one it parked on.` };
    return { ok: false, error: "pr_mismatch", message: `${input.lane}'s run file and Loomwright's lane read name different PRs` };
  }
  const args = redrainArgsOf(action.args_template, { lane_dir: row.path, owner_command: r.owner_command, run_id: row.run_id });
  if (args === undefined) return { ok: false, error: "action_undeclared", message: `the installed Loomwright's ${REDRAIN_ACTION} takes an input Studio doesn't fill` };
  let env: NodeJS.ProcessEnv;
  try {
    env = withoutGateOptout(deps.envOf(r.coordinator_session));
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: firstOf(err) };
  }
  let result: RecheckResult;
  try {
    const out = await run(script, args, { cwd: r.checkout, env, timeoutMs: 180_000 });
    const o = recheckOutcome(input.lane, out.code, out.stdout, out.stderr);
    result = o.ok ? { ok: true, line: o.line, parked_sha: view.parked_sha, head_sha: view.head_sha } : o;
  } catch (err) {
    result = { ok: false, error: "lane_launch_failed", message: `the Re-check could not be handed to Loomwright: ${firstOf(err)}` };
  }
  try {
    appendEvent(
      store,
      LANE_RECHECK_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), action: REDRAIN_ACTION, lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane,
        pr: view.pr, parked_sha: view.parked_sha, head_sha: view.head_sha, ok: result.ok, ...(result.ok ? {} : { error: result.error, message: result.message }), line: result.ok ? result.line : (result.line ?? ""),
      },
      deps.now().toISOString(),
    );
  } catch {
    // The launch ran either way.
  }
  return result;
}
