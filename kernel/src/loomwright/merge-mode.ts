// D119: the project's one merge setting, Loomwright's per-repo automation-profile key `merge` (`auto` | `ask` | `never`,
// Loomwright's default `ask`). Studio adds no mechanism, value or default of its own (invariant 1), and never merges
// (invariant 4): it reads the key only through the cockpit report `automation-profile.get` and writes it only through
// the cockpit action `automation-profile.set` (`set --key merge --value <v> --by studio`), both as the active install
// declares them, exactly as D99 does for `wave` (`./wave-mode.ts`, whose reader this reuses).
//
// What the key does is Loomwright's, read by Loomwright itself (`skills/automate-loop/modes-and-merge-gate.md` "Which
// mode"): with `auto` a run's PICK runs the item in auto-merge mode `(source: profile)`, and the trusted-merge gate
// (`gate-eval`, inside Loomwright's driver, every condition) merges or parks each PR; `never` refuses an auto-merge run
// and `--merge-parked`, and the owner merges by hand; `ask` is safe mode, the PR parked ready. So a page run, a
// parallel run and a playbook run all follow it with no Studio flag: the kernel's driver profile still refuses
// `--auto-merge`, `--mode auto-merge`, `--trust-unprotected` and `--merge-parked` on a session's own driver call
// (`../sessions/loomwright-scripts.ts`), and a session's own `gate-eval` and `gh pr merge` stay refused.
//
// Pure: the routes (`../console/loomwright.ts`) do the reads and the one write. What the body says is data (invariant 3).
import type { CockpitActionDef } from "./actions.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import { profileKeyView } from "./wave-mode.js";
import type { ProfileKeySpec, ProfileKeyView, WaveReportRead } from "./wave-mode.js";

/** The profile key. */
export const MERGE_KEY = "merge";

/** The key's values, in Loomwright's words. */
export const MERGE_VALUES = Object.freeze(["auto", "ask", "never"] as const);
export type MergeValue = (typeof MERGE_VALUES)[number];

export const isMergeValue = (v: unknown): v is MergeValue => v === "auto" || v === "ask" || v === "never";

const LATER = "Update Loomwright to set it here.";

/** The merge key as `profileKeyView` reads it. */
export const MERGE_SPEC: ProfileKeySpec<MergeValue> = Object.freeze({ key: MERGE_KEY, isValue: isMergeValue, noun: "merge setting", later: LATER });

export type MergeModeView = ProfileKeyView<MergeValue>;

/** The switch's state from the resolved cockpit, its action list and the report's last read. Pure. */
export function mergeModeView(contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): MergeModeView {
  return profileKeyView(MERGE_SPEC, contract, actions, read);
}

/** The owner's PUT body `{value}`, or why it is invalid. Pure. */
export function mergeWriteOf(body: unknown): { readonly value: MergeValue } | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "the body must be a JSON object {value}" };
  const value = (body as { value?: unknown }).value;
  return isMergeValue(value) ? { value } : { error: "value must be auto, ask or never" };
}

/** Whether a request is the owner's write of the switch (the API server refuses it to a kernel-started session). */
export function isMergeModeWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && /^\/loomwright\/workspaces\/[^/]+\/merge-mode\/?$/.test(path);
}
