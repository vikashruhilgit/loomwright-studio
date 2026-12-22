// D175: the owner's "Change" of how many lanes a live per-PR parallel run runs at once, from the Lanes tab. Loomwright
// owns the count and the change; Studio offers its declared action and shows what it said. Read off the installed
// Loomwright's contract (18.34.0, loomwright#1274), not its internals:
//
//   - `docs/cockpit.json` declares the guarded action `automate-lane-parallel`: `scripts/automate-lanes.sh lane-parallel
//     <runfile> --lanes <lanes> --owner-command <owner_command>`, `manual_only`, effect local-write. It takes a running
//     or paused per-PR run (`## Run Config` `- parallel: N` with N >= 2 and `- wave_mode: off`) and a count 2..10;
//   - `lane-status --json` (parent run) carries the run's current count as a top-level `parallel` (integer or null),
//     its `run_status` and its `wave_mode` (`docs/result-schemas/lane-status-json.md`);
//   - success (exit 0) prints `lane-parallel: changed <run> from <old> to <new> — raised: …` (then, on a raise, the
//     resumer's last line as `lane-parallel: auto-resume: …`), `… — lowered: …`, or `lane-parallel: unchanged — …`;
//     a refusal (exit 3, the run file byte-unchanged) prints one `lane-parallel: refused <code> — <words>` line, and a
//     blank owner command `lane-parallel: BLOCKED — no owner command — need the owner`.
//   These lines were read from the 18.34.0 source (`automate-lanes.d/fill.sh`, the resumer's line in
//   `automate-auto-resume.sh`) and probed on 2026-12-22 by running the real `lane-parallel` with the real resumer and
//   `LOOMWRIGHT_AUTO_RESUME_LAUNCHER=/usr/bin/true` in a throwaway checkout (never a live run): raise, lower,
//   unchanged, invalid_count, BLOCKED, wave_run, run_finished, not_a_run_file and in_run each printed the line pinned in
//   `test/d175-lanes-at-once.test.ts` ("lines a real 18.34.0 lane-parallel printed").
//
// What the kernel adds:
// - Change is offered only when every fact agrees (`laneParallelViewOf`): Loomwright reads the run running or paused,
//   `wave_mode: off`, a count 2..10; the run is not settled; Studio recorded its owner command; and the active install
//   declares the action as Studio can run it. Any fact unread hides it;
// - an owner route only: the API server refuses it to a kernel-started session (`isLaneParallelWrite`), so Wright and
//   the Manager never reach it (Loomwright refuses it inside a run or lane too: `in_run`);
// - the action's own args template, filled from the run (its parent run file, the count, the run's recorded owner
//   command), run under the run's lane command env with `LOOMWRIGHT_AUTO_RESUME_LAUNCHER` the kernel's host launcher, as
//   D170's queue add runs: a raise's `parallel_raised` resume never spawns a session outside the kernel; the kernel
//   queues that one resume (wake owner `lane_parallel`) when Loomwright says it resumed the coordinator;
// - one Change per run at a time; the kill switch: engaged, nothing runs;
// - one `lane_parallel` event per press that reached Loomwright, with its outcome, shown on the Lanes page.

import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isRunId } from "../automate/run-state.js";
import type { CockpitActionDef } from "./actions.js";
import { scriptPathOf } from "./actions.js";
import { COORDINATOR_WAKE_UNLAUNCHED_EVENT, HOST_LAUNCHER, wakeBlock } from "./coordinator-wake.js";
import type { CoordinatorWakeDeps } from "./coordinator-wake.js";
import { requestWake } from "./wake-supervisor.js";
import { parentRunFileOf, runScript } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";
import type { LaneRunRow } from "./lane-watch.js";

export const LANE_PARALLEL_EVENT = "lane_parallel";
/** The guarded action Loomwright declares for it (`docs/cockpit.json`, 18.34.0+). */
export const LANE_PARALLEL_ACTION = "automate-lane-parallel";
const INPUTS = ["runfile", "lanes", "owner_command"] as const;
type Input = Readonly<Record<(typeof INPUTS)[number], string>>;

/** Loomwright's bounds for a live run's count (`invalid_count`: not 2..10). */
export const LANES_MIN = 2;
export const LANES_MAX = 10;
/** Loomwright waits up to 60 s for the run lock, then writes and may run the resumer. */
export const LANE_PARALLEL_TIMEOUT_MS = 150_000;

/** Whether `method path` is the owner's Change of a run's lane count: refused to a marked session by the API server. */
export function isLaneParallelWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/parallel\/?$/.test(path);
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const firstOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unavailable") : "unavailable");
const clip = (v: string, max = 300): string => v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

/** The action's args with each `<input>` placeholder filled; undefined for any placeholder it doesn't fill. Pure. */
export function laneParallelArgsOf(template: readonly string[], input: Input): string[] | undefined {
  const out: string[] = [];
  for (const word of template) {
    const m = /^<([a-z_]+)>$/.exec(word);
    if (m === null) {
      if (/[<>]/.test(word)) return undefined;
      out.push(word);
      continue;
    }
    const key = m[1] as string;
    if (!(INPUTS as readonly string[]).includes(key)) return undefined;
    out.push(input[key as (typeof INPUTS)[number]]);
  }
  return out;
}

/**
 * The active install's `automate-lane-parallel`, when it is declared as Studio can run it: a guarded action, owner-only
 * (`manual_only`), taking exactly the three inputs the run fills, with no other placeholder in its args. Pure.
 */
export function laneParallelActionOf(actions: readonly CockpitActionDef[]): CockpitActionDef | undefined {
  const a = actions.find((x) => x.name === LANE_PARALLEL_ACTION && x.kind === "action");
  if (a === undefined || !a.manual_only || a.script === null) return undefined;
  if (a.needs_input.length !== INPUTS.length || !INPUTS.every((k) => a.needs_input.includes(k))) return undefined;
  if (laneParallelArgsOf(a.args_template, { runfile: "x", lanes: "2", owner_command: "x" }) === undefined) return undefined;
  return a;
}

/** What `lane-status --json` says of the run's count (parent level). Pure; nulls for anything unread. */
export interface RunCountRead {
  readonly parallel: number | null;
  readonly run_status: string | null;
  readonly wave_mode: string | null;
}

/** The parent-level count, status and wave mode of one `lane-status --json` document. Pure; undefined when it does not parse. */
export function runCountOf(out: string): RunCountRead | undefined {
  let doc: Record<string, unknown>;
  try {
    doc = rec(JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? ""));
  } catch {
    return undefined;
  }
  if (!Array.isArray(doc.lanes)) return undefined;
  const p = doc.parallel;
  const word = (v: unknown): string | null => (typeof v === "string" && /^[a-z_]{1,20}$/.test(v) ? v : null);
  return { parallel: typeof p === "number" && Number.isSafeInteger(p) && p >= 0 && p <= 99 ? p : null, run_status: word(doc.run_status), wave_mode: word(doc.wave_mode) };
}

/** On the Lanes page: the run's count now, and whether the owner's Change is offered (with why not, when it isn't). */
export interface LanesAtOnceView {
  /** The run's count as Loomwright reads it now (`lane-status --json` `parallel`). */
  readonly value: number;
  readonly changeable: boolean;
  /** Why Change is not offered, in the owner's words; null when it is. */
  readonly why: string | null;
  readonly min: number;
  readonly max: number;
}

/** The facts Change needs. Pure: null when the count itself is unread (nothing to show). */
export function laneParallelViewOf(f: { readonly read: RunCountRead | undefined; readonly settled: boolean; readonly declared: boolean; readonly ownerCommand: boolean }): LanesAtOnceView | null {
  const r = f.read;
  if (r === undefined || r.parallel === null || r.parallel < 1) return null;
  const view = (why: string | null): LanesAtOnceView => ({ value: r.parallel as number, changeable: why === null, why, min: LANES_MIN, max: LANES_MAX });
  if (f.settled) return view("This run has finished.");
  if (r.run_status !== "running" && r.run_status !== "paused") return view(`Loomwright reads this run ${r.run_status ?? "in a state it can't name"}; only a running or paused run's count can change.`);
  if (r.wave_mode !== "off") return view("This run builds wave PRs; Loomwright changes the count only of a run where each lane opens its own PR.");
  if (r.parallel < LANES_MIN) return view("This run runs one lane; Loomwright changes the count only of a run of 2 or more lanes.");
  if (!f.ownerCommand) return view("Studio has no command recorded for this run, and Loomwright needs it to change the count.");
  if (!f.declared) return view(`This Loomwright declares no ${LANE_PARALLEL_ACTION} action Studio can run; update Loomwright to change the count here.`);
  return view(null);
}

/** The newest owner Change of the run's count, for the Lanes page. */
export interface LaneParallelLast {
  readonly at: string;
  readonly ok: boolean;
  readonly from: number | null;
  readonly to: number;
  /** Loomwright's words when it changed (or didn't need to); why not, in the owner's words, when it refused. */
  readonly said: string;
}

/** The newest owner Change of linked run `laneRun`, or null. */
export function laneParallelLastOf(store: Store, laneRun: number): LaneParallelLast | null {
  const row = store
    .prepare<[string, number], { payload_json: string | null; at: string }>(
      "SELECT payload_json, at FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ? AND json_extract(payload_json, '$.by') = 'owner' ORDER BY id DESC LIMIT 1",
    )
    .get(LANE_PARALLEL_EVENT, laneRun);
  if (row === undefined) return null;
  let p: Record<string, unknown>;
  try {
    p = rec(JSON.parse(row.payload_json ?? "null"));
  } catch {
    return null;
  }
  if (typeof p.ok !== "boolean" || typeof p.to !== "number") return null;
  const said = p.ok ? (typeof p.line === "string" ? p.line : "") : typeof p.message === "string" ? p.message : "";
  return { at: row.at, ok: p.ok, from: typeof p.from === "number" ? p.from : null, to: p.to, said: said.slice(0, 300) };
}

export interface LaneParallelInput {
  readonly parent_run_id: string;
  readonly lanes: number;
}

/** Checks the body's shape. Pure. */
export function laneParallelInputOf(body: unknown): LaneParallelInput | { readonly error: string; readonly message: string } {
  const b = rec(body);
  if (!isRunId(b.parent_run_id)) return { error: "invalid_input", message: "parent_run_id, a Loomwright run id" };
  const n = b.lanes;
  if (typeof n !== "number" || !Number.isInteger(n) || n < LANES_MIN || n > LANES_MAX) return { error: "invalid_input", message: `lanes, a whole number from ${LANES_MIN} to ${LANES_MAX}` };
  return { parent_run_id: b.parent_run_id, lanes: n };
}

/** Loomwright's refusal codes, in the owner's words (`lane-parallel: refused <code> — <words>`). */
const REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  in_run: "Loomwright refused: the change came from inside a run or lane, and only you change a run's lane count.",
  not_a_run_file: "Loomwright refused: that is not this run's file.",
  invalid_count: `Loomwright refused the count: it takes ${LANES_MIN} to ${LANES_MAX} lanes at once.`,
  run_finished: "Loomwright refused: the run is no longer running or paused.",
  not_lanes_run: "Loomwright refused: this run is sequential, so it has no lane count to change.",
  single_lane_run: "Loomwright refused: this run runs one lane, so its count can't change.",
  wave_run: "Loomwright refused: this run builds wave PRs; only a run where each lane opens its own PR changes its count.",
  run_busy: "Loomwright refused: the run was busy and its lock didn't free in time; nothing changed. Try again in a minute.",
});

export type LaneParallelResult =
  | { readonly ok: true; readonly line: string; readonly from: number | null; readonly to: number; readonly effect: "raised" | "lowered" | "unchanged"; readonly wake: string | null }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly line?: string };

/** `lane-parallel`'s outcome, in the owner's words. Pure. */
export function laneParallelOutcome(code: number | null, stdout: string, stderr: string): { readonly ok: true; readonly line: string; readonly from: number | null; readonly effect: "raised" | "lowered" | "unchanged"; readonly woke: string | null } | { readonly ok: false; readonly error: string; readonly message: string; readonly line: string } {
  const lines = `${stdout}\n${stderr}`.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("lane-parallel: "));
  const said = clip(lines.find((l) => /^lane-parallel: (changed|unchanged|refused|BLOCKED)\b/.test(l)) ?? lines[lines.length - 1] ?? firstOfText(stdout, stderr));
  const changed = /^lane-parallel: changed \S+ from (\d+) to (\d+) — (raised|lowered):/.exec(said);
  if (code === 0 && changed !== null) {
    const woke = lines.find((l) => l.startsWith("lane-parallel: auto-resume: "));
    return { ok: true, line: said, from: Number(changed[1]), effect: changed[3] as "raised" | "lowered", woke: woke === undefined ? null : clip(woke.slice("lane-parallel: ".length)) };
  }
  if (code === 0 && said.startsWith("lane-parallel: unchanged — ")) return { ok: true, line: said, from: null, effect: "unchanged", woke: null };
  if (code === null) return { ok: false, error: "lane_parallel_failed", message: "Loomwright's change did not finish; look at the run again before trying again.", line: said };
  const refused = /^lane-parallel: refused ([a-z_]+) — (.*)$/.exec(said);
  if (refused !== null) {
    const c = refused[1] as string;
    return { ok: false, error: `lane_parallel_${c}`, message: REFUSALS[c] ?? `Loomwright refused (${c}): ${clip(refused[2] as string)}.`, line: said };
  }
  if (said.startsWith("lane-parallel: BLOCKED — ")) return { ok: false, error: "lane_parallel_blocked", message: `Loomwright blocked the change: ${clip(said.slice("lane-parallel: BLOCKED — ".length))}.`, line: said };
  return { ok: false, error: "lane_parallel_refused", message: `Loomwright didn't change the count: ${said.replace(/^lane-parallel: /, "") || `its change exited ${String(code)}`}.`, line: said };
}

function firstOfText(stdout: string, stderr: string): string {
  return (stdout.split("\n").find((l) => l.trim() !== "") ?? stderr.split("\n").find((l) => l.trim() !== "") ?? "").trim();
}

/** Loomwright's `parallel_raised` fire resumed the run's coordinator under its claim, with the kernel as host launcher. Pure. */
export function parallelRaisedResumed(woke: string | null): boolean {
  return woke !== null && /^auto-resume: parallel_raised — resumed the coordinator \(pid \d+\)/.test(woke);
}

/**
 * After a raise whose `parallel_raised` fire resumed the coordinator under Loomwright's claim with the kernel as host
 * launcher: the kernel queues that one resume (wake owner `lane_parallel`), unless a wake block stands, when it records
 * the unused claim (as D170's `wakeAfterAdd` does). Answers what it did, for the event.
 */
export function wakeAfterRaise(store: Store, run: LaneRunRow, woke: string, deps: Pick<CoordinatorWakeDeps, "getSession" | "killSwitchEngaged"> & { readonly now: () => Date }): string {
  return store.transaction((): string => {
    const block = wakeBlock(store, run, { run_status: "running", lanes: [], waves: [] }, deps);
    if (block !== undefined) {
      appendEvent(store, COORDINATOR_WAKE_UNLAUNCHED_EVENT, { sessionId: run.coordinator_session, taskId: null }, { lane_run: run.id, parent_run_id: run.parent_run_id, checkout: run.checkout, why: block, lines: [woke] }, deps.now().toISOString());
      return `blocked: ${block}`;
    }
    const at = deps.now().toISOString();
    const w = requestWake(store, run, { owner: "lane_parallel", transition: `lane-parallel ${at}`, reasons: ["the owner raised this run's lanes at once; Loomwright's parallel_raised fire resumed the coordinator to start lanes in the new free slots at its next fill"], now: deps.now(), extra: { via: "loomwright_auto_resume", lines: [woke] } });
    return w.woke ? `woke: queue ${w.queue_id}` : w.why;
  });
}

export interface LaneParallelDeps {
  readonly run?: ScriptRun;
  /** The workspace's active Loomwright install and its declared actions; throws when it can't be resolved. */
  readonly target: () => { readonly installPath: string; readonly actions: readonly CockpitActionDef[] };
  /** `SessionManager.laneCommandEnv` for the run's coordinator session. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly killSwitchEngaged: () => boolean;
  readonly now: () => Date;
  /** Queue the coordinator's resume after Loomwright's `parallel_raised` fire resumed it (the wake supervisor's one door). */
  readonly wake: (run: LaneRunRow, woke: string) => string;
  /** The client that sent it (`app`, `cli`), recorded on the event. */
  readonly client?: string;
}

/** The Changes running now, by linked run: a second click waits for nothing and is refused. */
const inFlight = new Set<number>();

function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

/**
 * The owner's Change of linked run `input.parent_run_id`'s lane count in `checkout` (see the module comment). Every
 * refusal before Loomwright runs records nothing. Loomwright checks the run again under its run lock. Never throws.
 */
export async function changeLaneParallel(store: Store, checkout: string, input: LaneParallelInput, deps: LaneParallelDeps): Promise<LaneParallelResult> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  if (inFlight.has(r.id)) return { ok: false, error: "change_in_flight", message: "a change of this run's lane count is already running" };
  inFlight.add(r.id);
  try {
    return await changeOnce(store, r, input, deps);
  } finally {
    inFlight.delete(r.id);
  }
}

async function changeOnce(store: Store, r: LaneRunRow, input: LaneParallelInput, deps: LaneParallelDeps): Promise<LaneParallelResult> {
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its count can't change` };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch", message: "Everything is stopped; turn the stop off to change a run's lane count." };
  if (r.owner_command === "") return { ok: false, error: "owner_command_unknown", message: "Studio has no command recorded for this run, and Loomwright needs it to change the count." };
  let target: ReturnType<LaneParallelDeps["target"]>;
  try {
    target = deps.target();
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: `the active Loomwright install can't be resolved: ${firstOf(err)}` };
  }
  const action = laneParallelActionOf(target.actions);
  if (action === undefined) return { ok: false, error: "action_undeclared", message: `the installed Loomwright declares no ${LANE_PARALLEL_ACTION} action Studio can run, so it can't change the count` };
  const script = scriptPathOf(target.installPath, action.script as string);
  if (script === undefined) return { ok: false, error: "script_unavailable", message: "the action's script is not a file inside the Loomwright install" };
  const args = laneParallelArgsOf(action.args_template, { runfile: join(r.checkout, parentRunFileOf(r.parent_run_id)), lanes: String(input.lanes), owner_command: r.owner_command });
  if (args === undefined) return { ok: false, error: "action_undeclared", message: `the installed Loomwright's ${LANE_PARALLEL_ACTION} takes an input Studio doesn't fill` };
  let env: NodeJS.ProcessEnv;
  try {
    env = { ...deps.envOf(r.coordinator_session), LOOMWRIGHT_AUTO_RESUME_LAUNCHER: HOST_LAUNCHER };
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: firstOf(err) };
  }
  let result: LaneParallelResult;
  let woke: string | null = null;
  try {
    const out = await (deps.run ?? runScript)(script, args, { cwd: r.checkout, env, timeoutMs: LANE_PARALLEL_TIMEOUT_MS });
    const o = laneParallelOutcome(out.code, out.stdout, out.stderr);
    if (o.ok) {
      woke = o.woke;
      let wake: string | null = null;
      if (o.effect === "raised") {
        try {
          wake = parallelRaisedResumed(o.woke) ? deps.wake(r, o.woke as string) : o.woke === null ? "no_fire" : "loomwright_held";
        } catch (err) {
          wake = `wake_failed: ${firstOf(err)}`;
        }
      }
      result = { ok: true, line: o.line, from: o.from, to: input.lanes, effect: o.effect, wake };
    } else result = o;
  } catch (err) {
    result = { ok: false, error: "lane_parallel_failed", message: `the change could not be handed to Loomwright: ${firstOf(err)}` };
  }
  try {
    appendEvent(
      store,
      LANE_PARALLEL_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), action: LANE_PARALLEL_ACTION, lane_run: r.id, parent_run_id: r.parent_run_id,
        from: result.ok ? result.from : null, to: input.lanes, ok: result.ok,
        ...(result.ok ? { effect: result.effect, wake: result.wake, woke } : { error: result.error, message: result.message }),
        line: result.ok ? result.line : (result.line ?? ""),
      },
      deps.now().toISOString(),
    );
  } catch {
    // The change ran either way.
  }
  return result;
}
