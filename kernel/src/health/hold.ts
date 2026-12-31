// Hold and Release of a Loomwright run from System health (D70). Studio never holds, signals or relaunches a lane
// itself: it calls Loomwright's `scripts/automate-hold.sh` (`hold`, `release`, `status --json`), and only when the
// active install has that script. Until then none of this is offered. The interface is the one D70's requirement draft
// pins (`docs/proposals/2026-12-10-system-health-and-load-hold.md` §Host interface), as Loomwright pinned it in
// AUTOMATE_HOLD_JSON v1 (`docs/result-schemas/automate-hold-json.md`, not yet released on 2026-12-10): `hold <rf>
// --reason <t> --owner-command <cmd>`, `release <rf> --owner-command <cmd>`, and `status <rf> --json` whose `hold` is
// null or `{state: held|releasing, by: owner|rule, since, reason, scope}`. A status it can't read shows "not read".
//
// The runs offered are the parallel runs Studio linked (`lane_runs` not settled): `<checkout>/.supervisor/automate/
// <parent_run_id>.md`. A sequential run is not listed (Studio has no run row for it): an honest limit the page says.
// Hold and Release are owner commands (`--owner-command`): the route refuses a request from a kernel session.
import { join } from "node:path";
import type { Store } from "../store/store.js";
import type { ExecFn } from "./sample.js";

export interface HoldState {
  readonly state: string;
  readonly by: string | null;
  readonly since: string | null;
  readonly reason: string | null;
}

export interface HoldRun {
  readonly lane_run: number;
  readonly checkout: string;
  readonly run_id: string;
  readonly run_file: string;
  /** The run's hold, `null` when none; `undefined` when `status --json` could not be read. */
  readonly hold: HoldState | null | undefined;
  readonly status_note: string | null;
}

interface LaneRunRow {
  readonly id: number;
  readonly checkout: string;
  readonly parent_run_id: string;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export function holdScriptOf(installPath: string): string {
  return join(installPath, "scripts", "automate-hold.sh");
}

function liveRuns(store: Store): LaneRunRow[] {
  return store
    .prepare<[], LaneRunRow>("SELECT id, checkout, parent_run_id FROM lane_runs WHERE settled_at IS NULL ORDER BY id")
    .all()
    .filter((r) => RUN_ID.test(r.parent_run_id));
}

export function runFileOf(checkout: string, runId: string): string {
  return join(checkout, ".supervisor", "automate", `${runId}.md`);
}

function readHoldState(stdout: string): { hold: HoldState | null | undefined; note: string | null } {
  try {
    const j = JSON.parse(stdout) as { hold?: unknown };
    if (j.hold === null) return { hold: null, note: null };
    if (typeof j.hold !== "object" || j.hold === undefined) return { hold: undefined, note: "Loomwright's hold status has no hold field." };
    const h = j.hold as Record<string, unknown>;
    if (typeof h.state !== "string") return { hold: undefined, note: "Loomwright's hold status has no state." };
    const s = (k: string): string | null => (typeof h[k] === "string" ? (h[k] as string) : null);
    return { hold: { state: h.state, by: s("by"), since: s("since"), reason: s("reason") }, note: null };
  } catch {
    return { hold: undefined, note: "Loomwright's hold status printed no JSON." };
  }
}

/** Each linked parallel run with its hold, read through `automate-hold.sh status --json`. */
export async function readHolds(store: Store, installPath: string, exec: ExecFn): Promise<HoldRun[]> {
  const script = holdScriptOf(installPath);
  return Promise.all(
    liveRuns(store).map(async (r) => {
      const runFile = runFileOf(r.checkout, r.parent_run_id);
      const status = await exec("/bin/bash", [script, "status", runFile, "--json"], { cwd: r.checkout });
      const read = readHoldState(status.stdout);
      return { lane_run: r.id, checkout: r.checkout, run_id: r.parent_run_id, run_file: runFile, hold: read.hold, status_note: read.note ?? (status.ok ? null : status.message.slice(0, 200) || null) };
    }),
  );
}

export type HoldVerb = "hold" | "release";

export type HoldAnswer = { readonly ok: true; readonly output: string } | { readonly ok: false; readonly error: "no_such_run" | "refused"; readonly message: string };

/** The owner's Hold or Release of one linked run, through Loomwright's one writer. */
export async function runHold(store: Store, installPath: string, exec: ExecFn, laneRun: number, verb: HoldVerb, reason: string): Promise<HoldAnswer> {
  const run = liveRuns(store).find((r) => r.id === laneRun);
  if (run === undefined) return { ok: false, error: "no_such_run", message: `No running Loomwright run ${laneRun} is linked in Studio.` };
  const runFile = runFileOf(run.checkout, run.parent_run_id);
  const ownerCommand = `${verb === "hold" ? "Hold" : "Release"} run ${run.parent_run_id} (Studio, System health)`;
  const args = verb === "hold" ? ["hold", runFile, "--reason", reason, "--owner-command", ownerCommand] : ["release", runFile, "--owner-command", ownerCommand];
  const out = await exec("/bin/bash", [holdScriptOf(installPath), ...args], { cwd: run.checkout });
  if (!out.ok) return { ok: false, error: "refused", message: (out.message || out.stdout).trim().slice(0, 500) || `Loomwright's automate-hold.sh ${verb} failed.` };
  return { ok: true, output: out.stdout.trim().slice(0, 500) };
}
