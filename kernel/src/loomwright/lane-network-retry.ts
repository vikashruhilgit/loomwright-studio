// D163: the owner's Retry of one lane whose drain stopped because GitHub could not be reached ("Retry now" on the
// Lanes page). Read off the installed Loomwright's contract, not its internals (automate-followups/41, Loomwright
// PR #1258: `docs/result-schemas/lane-status-json.md` `escalation` / `network_retry`, `docs/result-schemas/automate-run.md`
// "The network way back", `skills/automate-loop/per-item-loop.md` "Network re-drain at RECONCILE"):
//
//   - a drain that outlasts Loomwright's own network retries parks the lane `escalated` with `escalation_cause: network`
//     (`escalation.check` names the failing GitHub call, `escalation.error` its line);
//   - `network_retry.state` says where its retries stand: `retrying` (a re-drain runs now), `waiting` (Loomwright's own
//     merge watcher re-drains it when GitHub answers), `exhausted` (no automatic retry left: the owner decides);
//   - the sanctioned way back is the lane's own resume, `lane-launch <lane> --owner-command <cmd> --resume-run <lane
//     run>`: its RECONCILE retakes the PR claim and re-drains one round at the PR head — the same single owned drain.
//     Loomwright bounds only its automatic retries; this owner route is the unbounded one it documents;
//   - success prints `lane-launch: launched <lane> (pid …, session …) …`; HELD (exit 4) and BLOCKED (exit 3) start nothing.
//
// What the kernel adds:
// - an owner route only: the API server refuses it to a kernel-started session (`isLaneNetworkRetryWrite`), and no
//   Manager tool, wake, answer path or policy reaches it (invariant 2: a session never relaunches its own lane);
// - never a second drain: the lane must read stopped in the kernel's own read (no live `_lane-run` wrapper, no
//   question, no fresh answer being resumed) AND parked `escalated` `network` in Loomwright's (never `retrying`), one
//   Retry per lane at a time, and Loomwright's own launch lock and claim refuse a race;
// - only `network`. A pre-#1258 `other` park whose drain stopped on the network is re-drainable by Loomwright's
//   `--resume` too, but nothing in Loomwright's contract tells such a park from any other `other` (that lives in the
//   drain's own state file, an internal), so Studio offers no Retry for `other`;
// - the kill switch: engaged, nothing is launched; the lane command env without the guard opt-out (D156 is separate);
// - one `lane_network_retry` event with the outcome, which the Lanes page shows on the lane (`networkRetryOf`).

import { asOwnerStart } from "../approvals/setup-state.js";
import { appendEvent } from "../loop/internal.js";
import { withoutGateOptout } from "./gate-optout-env.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isRunId } from "../automate/run-state.js";
import { withOwnerStopReleased } from "./lane-owner-stop.js";
import { isLaneDirOf, isLaneName, laneScriptOf, parentRunFileOf, psRead, readLaneTable, readLanesOf, runScript } from "./lanes.js";
import type { PsRead, ScriptRun } from "./lanes.js";
import type { LaneRunRow } from "./lane-watch.js";

export const LANE_NETWORK_RETRY_EVENT = "lane_network_retry";

/** Whether `method path` is the owner's network Retry of a lane: refused to a marked session by the API server. */
export function isLaneNetworkRetryWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/network-retry$/.test(path);
}

/**
 * Loomwright's `lane-status --json` `escalation` + `network_retry` for one lane: `retrying` — a network re-drain is
 * running; `waiting` — parked, retries left; `exhausted` — parked, none left. `step` is the GitHub call that failed,
 * `error` its one line; both are Loomwright's words (data).
 */
export interface LaneNetworkView {
  readonly state: "retrying" | "waiting" | "exhausted";
  readonly used: number;
  readonly max: number;
  readonly step: string | null;
  readonly error: string | null;
}

const NETWORK_STATES = new Set(["retrying", "waiting", "exhausted"]);
const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
function line(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" || t === "-" ? null : t.slice(0, max);
}

/**
 * One `lane-status --json` lane object's network state, feature-detected: a Loomwright without the fields (before
 * #1258), a cause other than `network` or a malformed object reads null, so nothing is shown and no Retry is offered.
 * `retrying` needs no escalation line (the lane is running its re-drain); the parked states need `cause: network`. Pure.
 */
export function laneNetworkOf(lane: unknown): LaneNetworkView | null {
  const r = rec(lane);
  const nr = rec(r.network_retry);
  const esc = rec(r.escalation);
  const used = count(nr.used);
  const max = count(nr.max);
  if (typeof nr.state !== "string" || !NETWORK_STATES.has(nr.state) || used === null || max === null) return null;
  const state = nr.state as LaneNetworkView["state"];
  const network = esc.cause === "network";
  if (state !== "retrying" && !network) return null;
  return { state, used, max, step: network ? line(esc.check, 120) : null, error: network ? line(esc.error, 300) : null };
}

/** One lane of a `lane-status --json` document: Loomwright's state word and its network view. Pure; undefined unread. */
export function laneNetworkRead(out: string, lane: string): { readonly state: string | null; readonly network: LaneNetworkView | null } | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
  } catch {
    return undefined;
  }
  const lanes = rec(doc).lanes;
  if (!Array.isArray(lanes)) return undefined;
  const r = lanes.map(rec).find((x) => x.lane === lane);
  if (r === undefined) return undefined;
  return { state: line(r.state, 60), network: laneNetworkOf(r) };
}

export interface NetworkRetryInput {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** Checks the body's shape. Pure. */
export function networkRetryInputOf(body: unknown): NetworkRetryInput | { readonly error: string; readonly message: string } {
  const b = rec(body);
  if (!isRunId(b.parent_run_id)) return { error: "invalid_input", message: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "invalid_input", message: "lane, L1 to L99" };
  return { parent_run_id: b.parent_run_id, lane: b.lane };
}

export interface NetworkRetryDeps {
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

export type NetworkRetryResult = { readonly ok: true; readonly line: string } | { readonly ok: false; readonly error: string; readonly message: string; readonly line?: string };

/** The Retries running now, by lane: a second click waits for nothing and is refused. */
const inFlight = new Set<string>();

function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

const firstOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unavailable") : "unavailable");

/** `lane-launch`'s outcome, in the owner's words. Pure. */
export function networkRetryOutcome(lane: string, code: number | null, stdout: string, stderr: string): NetworkRetryResult {
  const lines = (stdout + "\n" + stderr).split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const launchLines = lines.filter((l) => l.startsWith("lane-launch:"));
  const launched = launchLines.find((l) => l.startsWith(`lane-launch: launched ${lane} `));
  const said = (launched ?? launchLines[launchLines.length - 1] ?? lines[lines.length - 1] ?? "").slice(0, 300);
  if (code === 0 && launched !== undefined) return { ok: true, line: said };
  if (code === null) return { ok: false, error: "lane_launch_failed", message: `Loomwright's lane-launch did not finish for ${lane}; read the lane again before trying again.`, line: said };
  if (code === 4 || /^lane-launch: HELD — /.test(said)) return { ok: false, error: "lane_launch_held", message: `${lane} was not retried: Loomwright held the launch (${said.replace(/^lane-launch: /, "")}). Try again once it clears.`, line: said };
  if (code === 3 || /^lane-launch: BLOCKED — /.test(said)) return { ok: false, error: "lane_launch_blocked", message: `${lane} was not retried: Loomwright blocked the launch (${said.replace(/^lane-launch: /, "")}).`, line: said };
  return { ok: false, error: "lane_launch_refused", message: `${lane} was not retried: ${said.replace(/^lane-launch: /, "") || `lane-launch exited ${String(code)}`}.`, line: said };
}

/**
 * The owner's Retry of one lane of linked run `input.parent_run_id` in `checkout` parked on the network (see the module
 * comment). Every refusal before the launch runs nothing. Never throws.
 */
export async function retryLaneNetwork(store: Store, checkout: string, input: NetworkRetryInput, deps: NetworkRetryDeps): Promise<NetworkRetryResult> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const key = `${r.id}\u0000${input.lane}`;
  if (inFlight.has(key)) return { ok: false, error: "retry_in_flight", message: `a Retry of ${input.lane} is already running` };
  inFlight.add(key);
  try {
    return await asOwnerStart(store, r.parent_run_id, input.lane, deps.now, () => retryOnce(store, r, input, deps), (out) => out.ok);
  } finally {
    inFlight.delete(key);
  }
}

async function retryOnce(store: Store, r: LaneRunRow, input: NetworkRetryInput, deps: NetworkRetryDeps): Promise<NetworkRetryResult> {
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its lanes are closed out` };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch", message: "Everything is stopped; turn the stop off to retry a lane." };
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
  if (!isRunId(row.run_id)) return { ok: false, error: "lane_run_id_unknown", message: `the lane table records no run for ${input.lane}, and its resume needs one` };
  // The kernel's own read: nothing runs the lane now — no live wrapper, no pending question, no fresh answer resuming it.
  const states = readLanesOf(r.checkout, r.parent_run_id, deps.ps ?? psRead, deps.nowMs?.() ?? Date.now());
  if (states === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table or a lane's inbox can't be read now" };
  const kernelState = states.states.find((s) => s.lane === input.lane)?.state;
  if (kernelState !== "stopped") return { ok: false, error: "lane_not_parked", message: `${input.lane} is ${kernelState === undefined ? "not on the table" : kernelState.replace(/_/g, " ")}: only a parked lane can be retried` };
  // Loomwright's own read: parked escalated on the network, and not already re-draining.
  const run = deps.run ?? runScript;
  let read: ReturnType<typeof laneNetworkRead>;
  try {
    const res = await run(laneScriptOf(install), ["lane-status", parentRunFileOf(r.parent_run_id), "--json"], { cwd: r.checkout, timeoutMs: 30_000 });
    read = laneNetworkRead(res.stdout, input.lane);
  } catch {
    read = undefined;
  }
  if (read === undefined) return { ok: false, error: "lane_status_unreadable", message: `Loomwright's read of ${input.lane} can't be had now` };
  if (read.network === null) return { ok: false, error: "not_network", message: `Loomwright does not read ${input.lane} as stopped on the network${read.state === null ? "" : ` (it reads ${read.state.replace(/_/g, " ")})`}; Retry is only for a lane GitHub could not be reached for` };
  if (read.network.state === "retrying" || read.state !== "escalated") return { ok: false, error: "lane_not_parked", message: `Loomwright reads ${input.lane} ${read.network.state === "retrying" ? "re-draining already" : (read.state ?? "unread").replace(/_/g, " ")}, not parked` };
  let env: NodeJS.ProcessEnv;
  try {
    env = withoutGateOptout(deps.envOf(r.coordinator_session));
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: firstOf(err) };
  }
  let result: NetworkRetryResult;
  try {
    // The owner's own Retry brings back a lane they had stopped (`./lane-owner-stop.ts`).
    const args = ["lane-launch", row.path, "--owner-command", r.owner_command, "--resume-run", row.run_id];
    const sent = await withOwnerStopReleased(
      { run, install, checkout: r.checkout, parentRunId: r.parent_run_id, lane: input.lane },
      async () => {
        const out = await run(laneScriptOf(install), args, { cwd: r.checkout, env, timeoutMs: 180_000 });
        return networkRetryOutcome(input.lane, out.code, out.stdout, out.stderr);
      },
      (out) => out.ok,
    );
    result = sent.released ? sent.result : { ok: false, error: "stop_not_released", message: `${input.lane} stays stopped: Loomwright did not release it (${sent.why}). Try again.` };
  } catch (err) {
    result = { ok: false, error: "lane_launch_failed", message: `the Retry could not be handed to Loomwright: ${firstOf(err)}` };
  }
  try {
    appendEvent(
      store,
      LANE_NETWORK_RETRY_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane,
        state: read.network.state, used: read.network.used, max: read.network.max, ok: result.ok, ...(result.ok ? {} : { error: result.error, message: result.message }), line: result.line ?? "",
      },
      deps.now().toISOString(),
    );
  } catch {
    // The launch ran either way.
  }
  return result;
}

/** The lane's newest owner Retry that started, for the Lanes page. */
export interface NetworkRetryView {
  readonly at: string;
  readonly by: "owner";
}

/**
 * The newest successful owner Retry of each lane of linked run `laneRun`, by lane. A pure read, scoped by the event's
 * `lane_run` (never its session: `lane_runs.coordinator_session` moves to each newer coordinator session).
 */
export function networkRetryOf(store: Store, laneRun: number): Map<string, NetworkRetryView> {
  const rows = store
    .prepare<[string, number], { payload_json: string | null; at: string }>(
      "SELECT payload_json, at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC",
    )
    .all(LANE_NETWORK_RETRY_EVENT, laneRun);
  const out = new Map<string, NetworkRetryView>();
  for (const row of rows) {
    let p: Record<string, unknown>;
    try {
      p = rec(JSON.parse(row.payload_json ?? "null"));
    } catch {
      continue;
    }
    if (p.lane_run !== laneRun || p.ok !== true || p.by !== "owner" || typeof p.lane !== "string" || out.has(p.lane)) continue;
    out.set(p.lane, { at: row.at, by: "owner" });
  }
  return out;
}
