// D175: the project's "Lanes at once" default in Merging and lanes, Loomwright's owner-only automation-profile key `parallel`
// (18.34.0, loomwright#1274), and the Start page's prefill from Loomwright's own reader of it. Studio adds no value or
// default of its own (invariant 1): the key is read only through the cockpit report `automation-profile.get` and written
// only through the cockpit action `automation-profile.set` (`set --key parallel --value <N> --by studio`), both as the
// active install declares them, exactly as D172 does for its path lists (`./path-lists.ts`).
//
// What the key does is Loomwright's, read by Loomwright itself (`automate-lanes.sh parallel-resolve`):
// - `0` (Loomwright's default): no lanes-at-once default; a run without `--parallel` is sequential;
// - `2`..`10`: a NEW run without `--parallel` runs that many lanes at once, but only while the repo's `wave` key is `off`
//   (under `wave: on` the value is stored and a run without `--parallel` stays sequential);
// - `1` is refused by Loomwright (single-lane mode is a per-run `--parallel 1`), so Studio never offers it.
// Loomwright refuses the key inside a run or lane, and the kernel refuses the write to a kernel-started session (route
// and API server), so only the owner's Save sets it.
//
// Pure: the routes (`../console/loomwright.ts`) do the reads and the one write. What the body says is data (invariant 3).
import type { CockpitActionDef } from "./actions.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import type { ParallelResolve } from "./lanes.js";
import { profileKeyAnswer } from "./wave-mode.js";
import type { ProfileKeySpec, ProfileKeyView, WaveReportRead } from "./wave-mode.js";

/** The profile key. */
export const LANE_DEFAULT_KEY = "parallel";
/** Loomwright's bounds for a set default (`automation-profile.sh`: `0` or `2..10`). */
export const LANE_DEFAULT_MIN = 2;
export const LANE_DEFAULT_MAX = 10;

/** A value Loomwright stores for the key: `0` (no default) or a whole number `2..10`. */
export const isLaneDefault = (v: unknown): v is number => v === 0 || (typeof v === "number" && Number.isInteger(v) && v >= LANE_DEFAULT_MIN && v <= LANE_DEFAULT_MAX);

const LATER = "Loomwright's lanes-at-once default comes in 18.34.0; update Loomwright to set it here.";

export const LANE_DEFAULT_SPEC: ProfileKeySpec<number> = Object.freeze({ key: LANE_DEFAULT_KEY, isValue: isLaneDefault, noun: "lanes-at-once default", later: LATER });

/** The key's state: `profileKeyView`'s, plus `undeclared` when the active install doesn't declare it (no row shown). */
export type LaneDefaultView = ProfileKeyView<number> | { readonly state: "undeclared"; readonly why: string; readonly plugin_version: string | null };

/** The key's state from the resolved cockpit, its action list and the report's last read. Pure. */
export function laneDefaultView(contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): LaneDefaultView {
  const { view, undeclared } = profileKeyAnswer(LANE_DEFAULT_SPEC, contract, actions, read);
  if (undeclared && view.state === "absent") return { state: "undeclared", why: view.why, plugin_version: view.plugin_version };
  return view;
}

/** The owner's PUT body `{value: number}`, or why it is invalid. Pure. */
export function laneDefaultWriteOf(body: unknown): { readonly value: number } | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "the body must be a JSON object {value}" };
  const value = (body as { value?: unknown }).value;
  if (value === 1) return { error: "1 is single-lane mode, a per-run choice; the default is 0 (not set) or 2 to 10" };
  return isLaneDefault(value) ? { value } : { error: `value must be 0 (not set) or a whole number from ${LANE_DEFAULT_MIN} to ${LANE_DEFAULT_MAX}` };
}

const WRITE_PATH = /^\/loomwright\/workspaces\/[^/]+\/lane-default\/?$/;

/** Whether a request is the owner's write of the default (the API server refuses it to a kernel-started session). */
export function isLaneDefaultWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && WRITE_PATH.test(path);
}

/**
 * The Start page's prefill (`GET …/parallel-resolve`): what Loomwright's own reader says a new run without `--parallel`
 * takes in this checkout. `profile`: the repo's default, N lanes; `none`: no lanes (Loomwright's why); `unsupported`:
 * the install has no such reader (before 18.34.0); `unreadable`: it has one, but its answer couldn't be read now.
 */
export type ParallelPrefillView =
  | { readonly state: "profile"; readonly value: number }
  | { readonly state: "none"; readonly why: string }
  | { readonly state: "unsupported" }
  | { readonly state: "unreadable"; readonly why: string };

/** The prefill from the reader's answer and whether the install has the reader. Pure. */
export function parallelPrefillOf(resolved: ParallelResolve, supported: boolean): ParallelPrefillView {
  if (resolved.kind === "count") return resolved.source === "profile" ? { state: "profile", value: resolved.value } : { state: "none", why: "the answer named a flag, not the project's default" };
  if (resolved.kind === "none") return { state: "none", why: resolved.why };
  return supported ? { state: "unreadable", why: resolved.why } : { state: "unsupported" };
}
