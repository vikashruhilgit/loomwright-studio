// D151: the project's close-out cleanup setting, Loomwright's per-repo automation-profile key `cleanup` (`auto` | `ask`,
// Loomwright's default `ask`). Studio adds no mechanism, value or default of its own (invariant 1): it reads the key only
// through the cockpit report `automation-profile.get` and writes it only through the cockpit action
// `automation-profile.set` (`set --key cleanup --value <v> --by studio`), both as the active install declares them,
// exactly as D99 does for `wave` and D119 for `merge` (`./wave-mode.ts`, whose reader this reuses).
//
// What the key does is Loomwright's, read by Loomwright itself (`skills/automate-loop/modes-and-merge-gate.md`,
// `per-item-loop.md` §6 "Close-out leftover gate"): with `auto` every plain close-out settle cleans each `safe` leftover
// with no question; `ask` cleans nothing and asks (or parks unattended). Loomwright reads it at each close-out step, in a
// lane too (`automate-next-step.sh` `ns_cleanup`: "cleanup applies everywhere"). An `unsafe` leftover is never cleaned
// either way.
//
// Pure: the routes (`../console/loomwright.ts`) do the reads and the one write. What the body says is data (invariant 3).
import type { CockpitActionDef } from "./actions.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import { profileKeyView } from "./wave-mode.js";
import type { ProfileKeySpec, ProfileKeyView, WaveReportRead } from "./wave-mode.js";

/** The profile key. */
export const CLEANUP_KEY = "cleanup";

/** The key's values, in Loomwright's words. */
export const CLEANUP_VALUES = Object.freeze(["auto", "ask"] as const);
export type CleanupValue = (typeof CLEANUP_VALUES)[number];

export const isCleanupValue = (v: unknown): v is CleanupValue => v === "auto" || v === "ask";

const LATER = "Update Loomwright to set it here.";

/** The cleanup key as `profileKeyView` reads it. */
export const CLEANUP_SPEC: ProfileKeySpec<CleanupValue> = Object.freeze({ key: CLEANUP_KEY, isValue: isCleanupValue, noun: "cleanup setting", later: LATER });

export type CleanupModeView = ProfileKeyView<CleanupValue>;

/** The switch's state from the resolved cockpit, its action list and the report's last read. Pure. */
export function cleanupModeView(contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): CleanupModeView {
  return profileKeyView(CLEANUP_SPEC, contract, actions, read);
}

/** The owner's PUT body `{value}`, or why it is invalid. Pure. */
export function cleanupWriteOf(body: unknown): { readonly value: CleanupValue } | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "the body must be a JSON object {value}" };
  const value = (body as { value?: unknown }).value;
  return isCleanupValue(value) ? { value } : { error: "value must be auto or ask" };
}

/** Whether a request is the owner's write of the switch (the API server refuses it to a kernel-started session). */
export function isCleanupModeWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && /^\/loomwright\/workspaces\/[^/]+\/cleanup-mode\/?$/.test(path);
}
