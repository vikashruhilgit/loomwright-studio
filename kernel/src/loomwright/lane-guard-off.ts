// D156: the owner's one-shot relaunch of one stalled lane with Loomwright's test-integrity guard off ("Continue once
// with the guard off" on the Lanes page). Read off the installed Loomwright's contract, not its internals
// (`automate-lanes.sh` launch contract 3a, `automate-lanes.d/launch.sh`, `docs/HOOKS.md` "Opt-out — process env only"):
//
//   - the opt-out is LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS=1 in the environment of the process that runs `lane-launch`
//     (exactly "1"; the same predicate `guard-test-integrity.sh` applies). The spawned lane inherits it, so its own
//     session's guard allows the protected edits. Loomwright never stores it and never adds it to a resume;
//   - `lane-launch` records the `<parent>.<lane>.gate-optout` FACT only at a lane's FIRST launch. A resume (`--continue`,
//     `--resume-run`) records nothing, so the next resume without the variable runs with the guard on and is not
//     refused for lacking it. That is what makes this one-shot: the grant lives in one child's env and nowhere else;
//   - a stalled lane's `lane-status` reason names the one resume that does anything for it: `lane-launch --continue`, or
//     `lane-launch --resume-run <the lane's run id>` when its driver stopped the pass. This runs that one, never a guess;
//   - success prints `lane-launch: launched <lane> (pid …, session …) …`; HELD (exit 4) and BLOCKED (exit 3) start nothing.
//
// What the kernel adds (invariant 3: the guard is the safety kernel's; only the owner's explicit yes lifts it, once):
// - an owner route only: the API server refuses it to a kernel-started session (`isLaneGuardOffWrite`), and no Manager
//   tool, wake, answer path or policy reaches it. A Manager answer to a lane question never sets the variable;
// - the lane must read `stalled` or `died` in Loomwright's own read, with no live `_lane-run` wrapper and no pending
//   question (the kernel's `readLanesOf` reads it `stopped`), and its reason must name a resume this runs;
// - the variable is set in the ONE child's env, built fresh from the lane command env (which never carries it:
//   the session manager's base env strips it, so no kernel-started session or kernel-run lane command inherits it from the kernel's own environment), never in `process.env`, a stored setting, the lane's files or any later launch;
// - one launch per lane at a time (a second click while one runs is refused); Loomwright's own launch lock refuses a race;
// - the kill switch: engaged, nothing is launched;
// - one `lane_guard_off_relaunch` event with the outcome, which the Lanes page shows on the lane (`guardOffOf`).

import { asOwnerStart } from "../approvals/setup-state.js";
import { appendEvent } from "../loop/internal.js";
import { GATE_OPTOUT_ENV, LANE_GUARD_OFF_EVENT, OPTOUT_ANSWER_FORM, withoutGateOptout } from "./gate-optout-env.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isRunId } from "../automate/run-state.js";
import { CONTINUABLE_LANE_STATES } from "./coordinator-recovery.js";
import { withOwnerStopReleased } from "./lane-owner-stop.js";
import { isLaneDirOf, isLaneName, laneScriptOf, parentRunFileOf, parseLaneStatus, psRead, readLaneTable, readLanesOf, runScript } from "./lanes.js";
import type { PsRead, ScriptRun } from "./lanes.js";
import type { LaneRunRow } from "./lane-watch.js";

export { GATE_OPTOUT_ENV, LANE_GUARD_OFF_EVENT, withoutGateOptout };

/** Whether `method path` is the owner's guard-off relaunch of a lane: refused to a marked session by the API server. */
export function isLaneGuardOffWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/guard-off-relaunch$/.test(path);
}

/** The resume a stalled lane's Loomwright reason names. Pure; `undefined` when it names neither. */
export type GuardOffResume = { readonly form: "continue" } | { readonly form: "resume_run"; readonly runId: string };

export function resumeNamedBy(reason: string | null): GuardOffResume | undefined {
  if (reason === null) return undefined;
  const run = /lane-launch --resume-run (\S+)/.exec(reason);
  if (run !== null) {
    const id = (run[1] as string).replace(/[.,;)]+$/, "");
    return isRunId(id) ? { form: "resume_run", runId: id } : undefined;
  }
  return /lane-launch --continue\b/.test(reason) ? { form: "continue" } : undefined;
}

export interface GuardOffInput {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** Checks the body's shape. Pure. */
export function guardOffInputOf(body: unknown): GuardOffInput | { readonly error: string; readonly message: string } {
  const b = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  if (!isRunId(b.parent_run_id)) return { error: "invalid_input", message: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "invalid_input", message: "lane, L1 to L99" };
  return { parent_run_id: b.parent_run_id, lane: b.lane };
}

export interface GuardOffDeps {
  readonly run?: ScriptRun;
  /** The active Loomwright install's path; throws when it can't be resolved. */
  readonly activeInstall: () => string;
  /** `SessionManager.laneCommandEnv` for the run's coordinator session. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly killSwitchEngaged: () => boolean;
  readonly now: () => Date;
  readonly ps?: PsRead;
  readonly nowMs?: () => number;
  /** The client that sent it (`app`, `cli`), recorded on the event. */
  readonly client?: string;
}

export type GuardOffResult =
  | { readonly ok: true; readonly form: GuardOffResume["form"]; readonly line: string }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly line?: string };

/** The launches running now, by lane: a second click waits for nothing and is refused. */
const inFlight = new Set<string>();

function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

const firstOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unavailable") : "unavailable");

/** `lane-launch`'s outcome, in the owner's words. Pure. */
export function guardOffOutcome(lane: string, form: GuardOffResume["form"], code: number | null, stdout: string, stderr: string): GuardOffResult {
  const lines = (stdout + "\n" + stderr).split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const launchLines = lines.filter((l) => l.startsWith("lane-launch:"));
  const launched = launchLines.find((l) => l.startsWith(`lane-launch: launched ${lane} `));
  const line = (launched ?? launchLines[launchLines.length - 1] ?? lines[lines.length - 1] ?? "").slice(0, 300);
  if (code === 0 && launched !== undefined) return { ok: true, form, line };
  if (code === null) return { ok: false, error: "lane_launch_failed", message: `Loomwright's lane-launch did not finish for ${lane}; read the lane again before trying again.`, line };
  if (code === 4 || /^lane-launch: HELD — /.test(line)) return { ok: false, error: "lane_launch_held", message: `${lane} was not relaunched: Loomwright held the launch (${line.replace(/^lane-launch: /, "")}). Nothing ran with the guard off; try again once it clears.`, line };
  if (code === 3 || /^lane-launch: BLOCKED — /.test(line)) return { ok: false, error: "lane_launch_blocked", message: `${lane} was not relaunched: Loomwright blocked the launch (${line.replace(/^lane-launch: /, "")}).`, line };
  return { ok: false, error: "lane_launch_refused", message: `${lane} was not relaunched: ${line.replace(/^lane-launch: /, "") || `lane-launch exited ${String(code)}`}.`, line };
}

/**
 * The owner's guard-off relaunch of one stalled lane of linked run `input.parent_run_id` in `checkout` (see the module
 * comment). Every refusal before the launch runs nothing. Never throws.
 */
export async function relaunchLaneGuardOff(store: Store, checkout: string, input: GuardOffInput, deps: GuardOffDeps): Promise<GuardOffResult> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const key = `${r.id}\u0000${input.lane}`;
  if (inFlight.has(key)) return { ok: false, error: "relaunch_in_flight", message: `a relaunch of ${input.lane} is already running` };
  inFlight.add(key);
  try {
    return await asOwnerStart(store, r.parent_run_id, input.lane, deps.now, () => relaunchOnce(store, r, input, deps), (out) => out.ok);
  } finally {
    inFlight.delete(key);
  }
}

async function relaunchOnce(store: Store, r: LaneRunRow, input: GuardOffInput, deps: GuardOffDeps): Promise<GuardOffResult> {
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its lanes are closed out` };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch", message: "Everything is stopped; turn the stop off to relaunch a lane." };
  if (r.owner_command === "") return { ok: false, error: "owner_command_unknown", message: "Studio has no command recorded for this run, and Loomwright needs it to relaunch a lane." };
  let install: string;
  try {
    install = deps.activeInstall();
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: `the active Loomwright install can't be resolved: ${firstOf(err)}` };
  }
  const table = readLaneTable(r.checkout, r.parent_run_id);
  if (table === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table can't be read now" };
  const row = table.find((t) => t.lane === input.lane);
  if (row === undefined) return { ok: false, error: "lane_unknown", message: `${input.parent_run_id} has no lane ${input.lane}` };
  if (!isLaneDirOf(row.path, r.checkout, r.parent_run_id)) return { ok: false, error: "lane_path_invalid", message: "the lane table names a path outside this run's lanes folder" };
  // The kernel's own read: no live wrapper, no pending question, no fresh answer being resumed.
  const states = readLanesOf(r.checkout, r.parent_run_id, deps.ps ?? psRead, deps.nowMs?.() ?? Date.now());
  if (states === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table or a lane's inbox can't be read now" };
  const kernelState = states.states.find((s) => s.lane === input.lane)?.state;
  if (kernelState !== "stopped") return { ok: false, error: "lane_not_stalled", message: `${input.lane} is ${kernelState === undefined ? "not on the table" : kernelState.replace(/_/g, " ")}: only a stalled lane can be relaunched with the guard off` };
  // Loomwright's own read: the lane is stalled, and which resume its reason names.
  const run = deps.run ?? runScript;
  let status: { readonly state: string; readonly reason: string | null } | undefined;
  try {
    const res = await run(laneScriptOf(install), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 });
    status = parseLaneStatus(res.stdout)?.find((l) => l.lane === input.lane);
  } catch {
    status = undefined;
  }
  if (status === undefined) return { ok: false, error: "lane_status_unreadable", message: `Loomwright's read of ${input.lane} can't be had now` };
  if (!CONTINUABLE_LANE_STATES.includes(status.state)) return { ok: false, error: "lane_not_stalled", message: `Loomwright reads ${input.lane} ${status.state.replace(/_/g, " ")}, not stalled` };
  const resume = resumeNamedBy(status.reason);
  if (resume === undefined) return { ok: false, error: "resume_unnamed", message: `Loomwright's reason for ${input.lane} names no resume Studio runs (lane-launch --continue or --resume-run): ${status.reason ?? "no reason"}` };
  if (resume.form === "resume_run" && resume.runId !== row.run_id) return { ok: false, error: "resume_run_mismatch", message: `Loomwright's reason names run ${resume.runId}, but the lane table records ${row.run_id ?? "none"} for ${input.lane}` };
  let env: NodeJS.ProcessEnv;
  try {
    // A fresh object for this one child: the opt-out is never written into the lane command env itself or process.env.
    env = { ...withoutGateOptout(deps.envOf(r.coordinator_session)), [GATE_OPTOUT_ENV]: "1" };
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: firstOf(err) };
  }
  const args = ["lane-launch", row.path, "--owner-command", r.owner_command, ...(resume.form === "continue" ? ["--continue"] : ["--resume-run", resume.runId])];
  let result: GuardOffResult;
  try {
    // The owner's own relaunch brings back a lane they had stopped (`./lane-owner-stop.ts`).
    const sent = await withOwnerStopReleased(
      { run, install, checkout: r.checkout, parentRunId: r.parent_run_id, lane: input.lane },
      async () => {
        const out = await run(laneScriptOf(install), args, { cwd: r.checkout, env, timeoutMs: 180_000 });
        return guardOffOutcome(input.lane, resume.form, out.code, out.stdout, out.stderr);
      },
      (out) => out.ok,
    );
    result = sent.released ? sent.result : { ok: false, error: "stop_not_released", message: `${input.lane} stays stopped: Loomwright did not release it (${sent.why}). Try again.` };
  } catch (err) {
    result = { ok: false, error: "lane_launch_failed", message: `the relaunch could not be handed to Loomwright: ${firstOf(err)}` };
  }
  try {
    appendEvent(
      store,
      LANE_GUARD_OFF_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane,
        form: resume.form, ok: result.ok, ...(result.ok ? {} : { error: result.error, message: result.message }), line: result.line ?? "",
      },
      deps.now().toISOString(),
    );
  } catch {
    // The launch ran either way.
  }
  return result;
}

/** D156: the lane's newest guard-off relaunch that started, for the Lanes page. */
export interface GuardOffView {
  readonly at: string;
  readonly by: "owner";
  /** D156's manual relaunch (`continue`, `resume_run`), or D158's answer to Loomwright's AUT-OPTOUT question (`aut_optout`). */
  readonly form: GuardOffResume["form"] | typeof OPTOUT_ANSWER_FORM;
  /** D158: Loomwright kept the answer until the run's load allows the relaunch, which then runs with the guard off once. */
  readonly kept?: boolean;
}

/**
 * The newest successful guard-off relaunch of each lane of linked run `laneRun`, by lane. A pure read. Scoped by the
 * event's `lane_run` (which never changes), never by its session: `lane_runs.coordinator_session` moves to each newer
 * coordinator session (an owner Resume, a wake, a recovery), and the note must outlive that.
 */
export function guardOffOf(store: Store, laneRun: number): Map<string, GuardOffView> {
  const rows = store
    .prepare<[string, number], { payload_json: string | null; at: string }>(
      "SELECT payload_json, at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC",
    )
    .all(LANE_GUARD_OFF_EVENT, laneRun);
  const out = new Map<string, GuardOffView>();
  for (const row of rows) {
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(row.payload_json ?? "null") as Record<string, unknown>;
    } catch {
      continue;
    }
    if (p === null || typeof p !== "object" || p.lane_run !== laneRun || p.ok !== true || p.by !== "owner" || typeof p.lane !== "string" || out.has(p.lane)) continue;
    const form = p.form === "resume_run" ? "resume_run" : p.form === OPTOUT_ANSWER_FORM ? OPTOUT_ANSWER_FORM : "continue";
    out.set(p.lane, { at: row.at, by: "owner", form, ...(p.kept === true ? { kept: true } : {}) });
  }
  return out;
}
