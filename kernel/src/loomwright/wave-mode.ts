// D99: the project's wave PR switch, Loomwright's per-repo automation-profile key `wave` (`on` | `off`, Loomwright's
// default `on`, loomwright#1200). Studio adds no mechanism, value or default of its own (invariant 1): it reads the key
// only through the cockpit report `automation-profile.get` (`automation-profile.sh get --json`, loomwright#1193, 18.22.0)
// and writes it only through the cockpit action `automation-profile.set` (`set --key wave --value <v> --by studio`),
// both as the active install declares them. `off` makes a parallel run per-PR: each lane parks on its own PR and
// merges on its own, and no wave PR is built. Loomwright reads the key once, at a run's first lane-create, so a run
// already started keeps its mode.
//
// Gated on what the active install answers, not on a version number (the release with #1200 is not cut yet, and a
// version compare would also be wrong for a pinned or catch-up install): the switch shows only when
// - the resolved cockpit declares the report and the action (with `key` and `value` inputs), and
// - the report's last good body was read from the active install's own version (a body cached from an older or newer
//   install is not trusted to say what this one takes), and
// - that body lists `keys.wave` with `on` or `off`.
// Otherwise the answer is `absent` with one reason in the owner's words (the install's version named), or `reading`
// while a fresh read runs. An install that knows the key but whose profile read failed reads Loomwright's own default
// (`source: "default"`) with its advisory line: that is Loomwright's fail-toward-safe answer, shown as it is.
//
// Pure: the routes (`../console/loomwright.ts`) do the reads and the one write. What the body says is data (invariant 3).
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import type { CockpitActionDef } from "./actions.js";

/** The cockpit entries, as Loomwright names them. */
export const WAVE_PROFILE_REPORT = "automation-profile.get";
export const WAVE_PROFILE_ACTION = "automation-profile.set";
/** The profile key. */
export const WAVE_KEY = "wave";

/** The key's values, in Loomwright's words. */
export const WAVE_VALUES = Object.freeze(["on", "off"] as const);
export type WaveValue = (typeof WAVE_VALUES)[number];

export const isWaveValue = (v: unknown): v is WaveValue => v === "on" || v === "off";

/** What the report row and body say, as the route reads them. */
export interface WaveReportRead {
  /** The version the last good body was read from; null with no body. */
  readonly plugin_version: string | null;
  /** The last good body (raw), or undefined with none. */
  readonly body: unknown;
  /** A read of the report is going on now. */
  readonly running: boolean;
}

export type WaveModeView =
  | {
      readonly state: "available";
      readonly value: WaveValue;
      /** `profile`: the owner set it; `default`: nothing set (or the profile can't be read), Loomwright's default. */
      readonly source: "profile" | "default";
      /** The repo Loomwright keyed it to, or null. */
      readonly repo: string | null;
      /** Loomwright's one advisory line (an unreadable profile, no owner/repo origin), or null. */
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** Whether `actions` has the set action as this switch calls it: a guarded action taking `key` and `value`. */
export function waveSetActionOf(actions: readonly CockpitActionDef[]): CockpitActionDef | undefined {
  return actions.find((a) => a.name === WAVE_PROFILE_ACTION && a.kind === "action" && a.needs_input.includes("key") && a.needs_input.includes("value"));
}

const LATER = "Loomwright's wave PR setting comes in a release after 18.22.0; update Loomwright to set it here.";

const clip = (v: unknown, max: number): string | null => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : null);

/** One automation-profile key as a switch reads it: its name, its values, and how the absent case says "a later release". */
export interface ProfileKeySpec<V> {
  readonly key: string;
  readonly isValue: (v: unknown) => v is V;
  /** The setting in the owner's words, for the absent reasons ("wave PR setting", "merge setting"). */
  readonly noun: string;
  /** Said when the install has no such key, or no profile Studio can read and set. */
  readonly later: string;
  /** The one `--value` word the set action gets for `v` (D172: a list key's canonical JSON array); default `String(v)`. */
  readonly wordOf?: (v: V) => string;
}

/** A profile key's switch state (D99's shape for any key), for value type `V`. */
export type ProfileKeyView<V> =
  | {
      readonly state: "available";
      readonly value: V;
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/**
 * A profile key's switch state from the resolved cockpit, its action list and the report's last read (D99, D119). `null`
 * contract: no install resolves. Pure.
 */
export function profileKeyView<V>(spec: ProfileKeySpec<V>, contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): ProfileKeyView<V> {
  return profileKeyAnswer(spec, contract, actions, read).view;
}

/**
 * `profileKeyView` with whether the active install declares the key at all (D172): `undeclared` when it has no profile
 * report and set action Studio can use, or its own current body lists no such key. A read that failed or is still
 * running is not "undeclared": the install has not answered yet. Pure.
 */
export function profileKeyAnswer<V>(spec: ProfileKeySpec<V>, contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): { readonly view: ProfileKeyView<V>; readonly undeclared: boolean } {
  const no = (view: ProfileKeyView<V>) => ({ view, undeclared: true });
  const yes = (view: ProfileKeyView<V>) => ({ view, undeclared: false });
  if (contract === null) return yes({ state: "absent", why: "No active Loomwright install resolves for this project.", plugin_version: null });
  const version = contract.plugin_version;
  const named = `This Loomwright (${clip(version, 40) ?? "unknown version"})`;
  const report = contract.reports.find((r) => r.name === WAVE_PROFILE_REPORT);
  if (report === undefined || waveSetActionOf(actions) === undefined) return no({ state: "absent", why: `${named} has no automation profile Studio can read and set. ${spec.later}`, plugin_version: version });
  const current = read.body !== undefined && read.plugin_version === version;
  if (!current) {
    if (read.running) return yes({ state: "reading", plugin_version: version });
    return yes({ state: "absent", why: `${named} hasn't answered its automation profile yet.`, plugin_version: version });
  }
  const body = read.body as { keys?: unknown; repo?: unknown; advisory?: unknown; error?: unknown } | null;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return yes({ state: "absent", why: `${named} answered its automation profile in a form Studio can't read.`, plugin_version: version });
  if (typeof body.error === "string") return yes({ state: "absent", why: `${named} can't read its automation profile: ${clip(body.error, 200) ?? "error"}.`, plugin_version: version });
  const keys = body.keys;
  const entry = typeof keys === "object" && keys !== null && !Array.isArray(keys) && Object.hasOwn(keys, spec.key) ? (keys as Record<string, unknown>)[spec.key] : undefined;
  if (entry === undefined) return no({ state: "absent", why: `${named} has no ${spec.noun}. ${spec.later}`, plugin_version: version });
  const e = entry as { value?: unknown; source?: unknown } | null;
  if (typeof e !== "object" || e === null || !spec.isValue(e.value)) return yes({ state: "absent", why: `${named} answered a ${spec.key} value Studio doesn't know, so it shows no switch.`, plugin_version: version });
  return yes({
    state: "available",
    value: e.value,
    source: e.source === "profile" ? "profile" : "default",
    repo: clip(body.repo, 200),
    advisory: clip(body.advisory, 300),
    plugin_version: version,
  });
}

/** The wave key as `profileKeyView` reads it. */
export const WAVE_SPEC: ProfileKeySpec<WaveValue> = Object.freeze({ key: WAVE_KEY, isValue: isWaveValue, noun: "wave PR setting", later: LATER });

/**
 * The switch's state from the resolved cockpit, its action list and the report's last read. `null` contract: no
 * install resolves. Pure.
 */
export function waveModeView(contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): WaveModeView {
  return profileKeyView(WAVE_SPEC, contract, actions, read);
}

/** The owner's PUT body `{value}`, or why it is invalid. Pure. */
export function waveWriteOf(body: unknown): { readonly value: WaveValue } | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "the body must be a JSON object {value}" };
  const value = (body as { value?: unknown }).value;
  return isWaveValue(value) ? { value } : { error: "value must be on or off" };
}

/** Whether a request is the owner's write of the switch (the API server refuses it to a kernel-started session). */
export function isWaveModeWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && /^\/loomwright\/workspaces\/[^/]+\/wave-mode\/?$/.test(path);
}
