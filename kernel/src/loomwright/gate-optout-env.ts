// D156: Loomwright's test-integrity guard opt-out variable, and the strip every kernel env starts from. A leaf module
// (no imports), so the session manager can use it without pulling in the lane modules.

/** Loomwright's test-integrity guard opt-out: set to exactly "1" in ONE launch's child env, never stored. */
export const GATE_OPTOUT_ENV = "LOOMWRIGHT_ALLOW_GATE_CONFIG_EDITS";

/** `env` without the guard opt-out: what every kernel-run lane command starts from. Pure; never edits `env`. */
export function withoutGateOptout<E extends Readonly<Record<string, string | undefined>>>(env: E): E {
  if (!(GATE_OPTOUT_ENV in env)) return env;
  const out: Record<string, string | undefined> = { ...env };
  delete out[GATE_OPTOUT_ENV];
  return out as E;
}
