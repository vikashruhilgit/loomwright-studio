// D208: a lane the owner stops stays stopped until the owner brings it back.
//
// Live case (run automate-2026-12-17-202218, 2026-12-25): the owner stopped L35 at 07:46:12Z. Twelve seconds later the
// lane watch (D63) woke the coordinator for `state L35 died`; it asked "do you want L35 restarted, or its item deferred
// or dropped?"; at 07:48:07Z the Manager, in auto mode, answered "Restart L35"; and at 07:49:27Z the next coordinator
// ran `lane-launch … --resume-run …-L35`. Nothing recorded that the owner had ended the lane, so every reader took it
// for a crash.
//
// So the owner's Stop on a lane also places Loomwright's own lane hold (`scripts/automate-hold.sh hold <run file> --lane
// L<n> --by owner`), with one fixed reason (`OWNER_STOP_REASON`). Loomwright refuses every launch form of a held lane
// itself (`lane-launch` answers HELD, exit 4; `phase-launch` and its resumers likewise), whoever asks. The kernel reads
// the same hold and nothing else: there is no kernel table of stops, and because the hold is a file beside the run file
// it outlives a kernel restart and a new coordinator.
//
// Only an act of the owner's on that lane releases it (`withOwnerStopReleased`): Continue, a note through "Tell this
// lane", the guard-off relaunch or the network Retry. A resume of the whole run does not. When such a launch does not
// start the lane, the hold goes back. D119's slot hold is recognised by its own reason and never mixed with this one.
import { readRunText } from "../fence/read-plain.js";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { openLaneRuns } from "./lane-watch.js";
import type { Store } from "../store/store.js";
import { resolvedPath } from "../protected-paths.js";
import { firstLine, isLaneName, parentRunFileOf, runScript } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** The hold's fixed reason: what Loomwright records and shows, and how the kernel knows the owner's stop. */
export const OWNER_STOP_REASON = "stopped by the owner (Studio)";

/** The kernel's own word for a lane the owner stopped, whatever Loomwright reads but `OWNER_STOP_KEEPS`. */
export const LANE_OWNER_STOPPED_STATE = "stopped_by_owner";

/**
 * The Loomwright states a held stop leaves as they are: the lane works or asks, its PR is ready or settled, or a
 * Continue could not bring it on. Every other one reads `LANE_OWNER_STOPPED_STATE`. The list names what stays, not what
 * turns: Loomwright reports any `pause_reason` of the lane's run file as its state (`failed`, `token_ceiling`, …), so a
 * list of those would miss one, and its lane would wake the coordinator.
 */
export const OWNER_STOP_KEEPS: readonly string[] = Object.freeze(["created", "running", "awaiting_input", "awaiting_merge", "awaiting_go", "ready_for_release", "merged", "done", "removed", "abandoned", "gone", "missing", "no_pr_stop"]);

/** One hold call's ceiling (it writes a line and notifies), and a release's that runs Loomwright's way back (D119's). */
const HOLD_TIMEOUT_MS = 60_000;
const WAY_BACK_TIMEOUT_MS = 10 * 60_000;

/** The owner command a stop's hold and its release carry: the owner's own press. Pure. */
export const ownerStopCommand = (lane: string): string => `Studio: the owner's own choice on lane ${lane}`;

/**
 * Whether a `lane-status` / `hold-json` hold record is the owner's Stop on that lane. One being released counts until it
 * is gone: no wake in between, and a release cut short leaves the lane stopped, its Continue there to finish it. Pure.
 */
export function isOwnerStopHold(h: unknown): boolean {
  if (typeof h !== "object" || h === null) return false;
  const r = h as Record<string, unknown>;
  return (r.state === "held" || r.state === "releasing") && r.by === "owner" && r.reason === OWNER_STOP_REASON && r.scope !== "run";
}

/** The state a lane reads with its hold: `LANE_OWNER_STOPPED_STATE` when the owner stopped it, else as given. Pure. */
export function withOwnerStop(state: string, hold: unknown): string {
  return isOwnerStopHold(hold) && !OWNER_STOP_KEEPS.includes(state) ? LANE_OWNER_STOPPED_STATE : state;
}

/** A lane hold file's one line (`held | by: owner | since: … | reason: …`; a reason holds no `|`), or `undefined`. Pure. */
export function parseLaneHold(text: string): { readonly state: string; readonly by: string; readonly since: string; readonly reason: string } | undefined {
  const m = /^(held|releasing) \| by: (\w+) \| since: (\S+) \| reason: (.*)$/.exec(text.split("\n")[0] ?? "");
  return m === null ? undefined : { state: m[1] as string, by: m[2] as string, since: m[3] as string, reason: (m[4] as string).trim() };
}

const automateDir = (checkout: string): string => join(checkout, ".supervisor", "automate");

function laneHoldOf(checkout: string, parentRunId: string, lane: string): ReturnType<typeof parseLaneHold> {
  try {
    return parseLaneHold(readRunText(join(automateDir(checkout), `${parentRunId}.${lane}.hold`)));
  } catch {
    return undefined;
  }
}

/** When the owner's Stop on `lane` was placed, while it is held; else `undefined`. Reads one file. */
export function ownerStopSince(checkout: string, parentRunId: string, lane: string): string | undefined {
  const h = laneHoldOf(checkout, parentRunId, lane);
  return h !== undefined && isOwnerStopHold(h) ? h.since : undefined;
}

/** One lane the owner stopped. */
export interface OwnerStoppedLane {
  readonly lane: string;
  readonly since: string;
}

/** The lanes of `parentRunId` the owner stopped, in lane order. Reads the hold files; none when they can't be read. */
export function ownerStoppedLanes(checkout: string, parentRunId: string): OwnerStoppedLane[] {
  let names: string[];
  try {
    names = readdirSync(automateDir(checkout));
  } catch {
    return [];
  }
  return names
    .flatMap((n): OwnerStoppedLane[] => {
      if (!n.startsWith(`${parentRunId}.`) || !n.endsWith(".hold")) return [];
      const lane = n.slice(parentRunId.length + 1, -".hold".length);
      const since = isLaneName(lane) ? ownerStopSince(checkout, parentRunId, lane) : undefined;
      return since === undefined ? [] : [{ lane, since }];
    })
    .sort((a, b) => Number(a.lane.slice(1)) - Number(b.lane.slice(1)));
}

/** The lanes the owner stopped in `checkout`'s open linked runs (or run `parentRunId` alone). Reads only. */
export function ownerStoppedIn(store: Store, checkout: string, parentRunId?: string): OwnerStoppedLane[] {
  const want = resolvedPath(checkout);
  const runs = new Set(openLaneRuns(store).filter((r) => resolvedPath(r.checkout) === want && (parentRunId === undefined || r.parent_run_id === parentRunId)).map((r) => r.parent_run_id));
  return [...runs].flatMap((id) => ownerStoppedLanes(want, id));
}

/** The kernel's own words, for every coordinator it starts and every wake of the Manager; `undefined` with none stopped. Pure. */
export function ownerStoppedNote(lanes: readonly OwnerStoppedLane[]): string | undefined {
  if (lanes.length === 0) return undefined;
  const which = lanes.map((l) => `${l.lane} (at ${l.since})`).join(", ");
  const [it, is] = lanes.length === 1 ? ["it", "It is"] : ["them", "They are"];
  return `The owner stopped ${which} (the kernel's record). ${is} held, so a launch is refused. Do not restart, defer, drop or remove ${it}, and do not ask about ${it}; only the owner's own Continue on the Lanes page brings ${it} back. Go on with the run's other lanes.`;
}

/** The sentences of `text` that ask something. Pure. */
const asks = (text: string): string => (text.match(/[^.!?\n]*\?/g) ?? []).join(" ");

/**
 * The owner-stopped lane a Manager's answer would decide about, or `undefined`: the answer names it, a sentence of the
 * question that asks names it, or the question names no other lane. A question that only mentions it beside another
 * lane's is not about it. `named` finds the lanes a text names (`../automate/prior-answers.ts`). Pure.
 */
export function ownerStoppedAsked(stopped: readonly OwnerStoppedLane[], question: string, answer: string, named: (...texts: string[]) => string[]): OwnerStoppedLane | undefined {
  const direct = new Set(named(answer, asks(question)));
  const all = named(question);
  const only = all.length > 0 && all.every((l) => stopped.some((s) => s.lane === l));
  return stopped.find((s) => direct.has(s.lane) || (only && all.includes(s.lane)));
}

/** The refusal of a Manager answer about an owner-stopped lane. Pure. */
export const ownerStoppedRefusal = (l: OwnerStoppedLane): string =>
  `the owner stopped ${l.lane} at ${l.since}. It is held: do not restart, defer or drop it, and only the owner's Continue brings it back. Leave this question to the owner`;

// ---- Placing and releasing the hold ---------------------------------------------------------------------------------

/** The lane a hold call is for, and how to run it. */
export interface OwnerStopTarget {
  readonly run: ScriptRun;
  /** The Loomwright install whose `automate-hold.sh` is used. */
  readonly install: string;
  readonly checkout: string;
  readonly parentRunId: string;
  readonly lane: string;
}

export type HoldResult = { readonly ok: true; readonly line: string } | { readonly ok: false; readonly why: string };

async function holdCall(t: OwnerStopTarget, verb: "hold" | "release", args: readonly string[], want: RegExp, timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<HoldResult> {
  const script = join(t.install, "scripts", "automate-hold.sh");
  if (!existsSync(script)) return { ok: false, why: "this Loomwright has no lane hold" };
  try {
    const res = await t.run(script, [verb, parentRunFileOf(t.parentRunId), "--lane", t.lane, ...args, "--owner-command", ownerStopCommand(t.lane)], { cwd: t.checkout, ...(env === undefined ? {} : { env }), timeoutMs });
    const lines = res.stdout.split("\n").filter((l) => l.startsWith("automate-hold:")).map((l) => l.trim().slice(0, 300));
    const good = lines.find((l) => want.test(l));
    if (res.code === 0 && good !== undefined) return { ok: true, line: good };
    return { ok: false, why: (lines[lines.length - 1] ?? (firstLine(res.stderr) || `automate-hold.sh ${verb} exited ${String(res.code)}`)).slice(0, 300) };
  } catch (err) {
    return { ok: false, why: firstLine(err instanceof Error ? err.message : String(err)) };
  }
}

/**
 * Release the lane's hold. With no `wayBack`, nothing starts: Loomwright's way back is its documented seam
 * `LOOMWRIGHT_HOLD_AUTO_RESUME`, here an empty script. With `wayBack` (the lane command env), Loomwright's own way back
 * runs: it delivers an answer it kept for the lane.
 */
export function releaseOwnerStop(t: OwnerStopTarget, wayBack?: NodeJS.ProcessEnv): Promise<HoldResult> {
  return holdCall(t, "release", [], /^automate-hold: (released|not held) — /, wayBack === undefined ? HOLD_TIMEOUT_MS : WAY_BACK_TIMEOUT_MS, wayBack ?? { ...process.env, LOOMWRIGHT_HOLD_AUTO_RESUME: "/dev/null" });
}

/**
 * Place the owner's stop on the lane. Loomwright keeps an existing hold's reason ("already held"), so another hold on
 * this lane (D119's slot hold) is released first, starting nothing; the owner's stop then stands in its place.
 */
export async function placeOwnerStop(t: OwnerStopTarget): Promise<HoldResult> {
  const now = laneHoldOf(t.checkout, t.parentRunId, t.lane);
  if (now?.state === "held" && isOwnerStopHold(now)) return { ok: true, line: `already held since ${now?.since ?? ""}` };
  if (now?.state === "held" && now.by === "owner") {
    const freed = await releaseOwnerStop(t);
    if (!freed.ok) return freed;
  }
  return holdCall(t, "hold", ["--by", "owner", "--reason", OWNER_STOP_REASON], /^automate-hold: held — /, HOLD_TIMEOUT_MS);
}

/**
 * Run the owner's own `launch` of a lane they may have stopped: the stop is released first, and put back when the launch
 * did not take (`took` false). A lane with no owner's stop is launched as it is. Answers `released: false` with why when
 * Loomwright refuses the release; nothing was launched then.
 */
export async function withOwnerStopReleased<T>(t: OwnerStopTarget, launch: () => Promise<T>, took: (result: T) => boolean): Promise<{ readonly released: true; readonly result: T } | { readonly released: false; readonly why: string }> {
  if (ownerStopSince(t.checkout, t.parentRunId, t.lane) === undefined) return { released: true, result: await launch() };
  const freed = await releaseOwnerStop(t);
  if (!freed.ok) return { released: false, why: freed.why };
  const result = await launch();
  if (!took(result)) await placeOwnerStop(t);
  return { released: true, result };
}
