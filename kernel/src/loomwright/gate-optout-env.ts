// D156: Loomwright's test-integrity guard opt-out variable, and the strip every kernel env starts from. A leaf module
// (no imports), so the session manager can use it without pulling in the lane modules.

/** The event the owner's guard-off relaunch of one lane records (D156's manual relaunch, D158's AUT-OPTOUT answer). */
export const LANE_GUARD_OFF_EVENT = "lane_guard_off_relaunch";

/** D158: the `form` a guard-off relaunch through the owner's AUT-OPTOUT answer is recorded with. */
export const OPTOUT_ANSWER_FORM = "aut_optout";

/** Loomwright's test-integrity guard opt-out: set to exactly "1" in ONE launch's child env, never stored. */
export const GATE_OPTOUT_ENV = "LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS";

/** `env` without the guard opt-out: what every kernel-run lane command starts from. Pure; never edits `env`. */
export function withoutGateOptout<E extends Readonly<Record<string, string | undefined>>>(env: E): E {
  if (!(GATE_OPTOUT_ENV in env)) return env;
  const out: Record<string, string | undefined> = { ...env };
  delete out[GATE_OPTOUT_ENV];
  return out as E;
}

// D158: Loomwright 18.30.0's owner-only gate for that opt-out (loomwright#1255, `lane-policy.sh` catalog row AUT-OPTOUT).
// The code and the option id are Loomwright's fixed contract (`option_ids`, "never reused for another meaning"), never
// label text: Studio acts on them, and pins the code here so a catalog Studio can't read still marks it the owner's.

/** The gate code of Loomwright's question whether a launch may run with the guard's opt-out. Every option is owner-only. */
export const OPTOUT_GATE = "AUT-OPTOUT";

/** The fixed id of its option that relaunches the lane once with the opt-out in that child only (`lane-answer` does it). */
export const OPTOUT_RELAUNCH_ID = "relaunch_with_optout";

/** The first Loomwright that asks AUT-OPTOUT, carries `option_ids`, and takes `--answered-by owner` on it. */
export const OPTOUT_GATE_MIN_VERSION = "18.30.0";

/** Whether a question's header is the AUT-OPTOUT gate. Pure. */
export function isOptoutGate(header: string | null | undefined): boolean {
  return typeof header === "string" && header.trim() === OPTOUT_GATE;
}
