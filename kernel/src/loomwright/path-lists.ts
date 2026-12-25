// D172: the project's two path lists, Loomwright's owner-only automation-profile keys `risk_paths` (loomwright#1269) and
// `append_files` (loomwright#1270), shown and set in the project's Merging and lanes. Studio adds no mechanism, value or
// default of its own (invariant 1): it reads each key only through the cockpit report `automation-profile.get` and writes
// it only through the cockpit action `automation-profile.set` (`set --key <key> --value <JSON array> --by studio`), both
// as the active install declares them, exactly as D99 does for `wave` (`./wave-mode.ts`, whose reader this reuses).
//
// What each list does is Loomwright's, read by Loomwright itself:
// - `risk_paths`: which changed paths make a PR high-risk for the trusted merge gate (gate-eval condition 6,
//   `classify-risk.sh --owner-policy`). `[]` is no policy: Loomwright's built-in check. A list replaces the built-in
//   path, keyword and size classes; protected files, gate config and instruction files still always park.
// - `append_files`: exact files many items only append to. In a per-PR run (`wave: off`) the fill planner and the lane
//   scope re-gate leave them out of the overlap they compute. `[]`: every shared file waits, as before.
// Both are refused by Loomwright inside a run or lane, and the kernel refuses the write to a kernel-started session
// (route and API server), so only the owner's Save sets them.
//
// One mechanism this adds: a list value is one JSON array word, which the cockpit's closed argument character set
// (`actions.ts` SAFE_WORD) refuses (`[`, `"`, `*`). `isProfileListInput` is the one narrow exception: the set action,
// one of these two keys, and a value that is exactly the canonical JSON of a list this module accepts. It is passed as
// one argv word, never through a shell (invariant 3).
//
// Pure: the routes (`../console/loomwright.ts`) do the reads and the one write. What the body says is data (invariant 3).
import type { CockpitActionDef } from "./actions.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";
import { profileKeyAnswer, WAVE_PROFILE_ACTION } from "./wave-mode.js";
import type { ProfileKeySpec, ProfileKeyView, WaveReportRead } from "./wave-mode.js";

/** The two profile keys. */
export const RISK_PATHS_KEY = "risk_paths";
export const APPEND_FILES_KEY = "append_files";
export type PathListKey = typeof RISK_PATHS_KEY | typeof APPEND_FILES_KEY;

/** Loomwright's own bound on each list (`automation-profile.sh` `ap_valid`). */
export const PATH_LIST_MAX = 100;
/** Loomwright's own bound on one entry, in bytes (all ASCII, so characters). */
export const PATH_ENTRY_MAX = 200;

// Loomwright's entry rules (`automation-profile.sh` `ap_pattern_ok` / `ap_file_ok`), mirrored so a bad entry is named
// before anything runs. Loomwright validates again and is the authority.
const PATTERN_CHARS = /^[A-Za-z0-9._/@+*?-]{1,200}$/;
const FILE_CHARS = /^[A-Za-z0-9._/@+-]{1,200}$/;
const PATTERN_BAD = /^\/|\/\/|(^|\/)\.\.?(\/|$)/;
const FILE_BAD = /^\/|\/$|\/\/|(^|\/)\.\.?(\/|$)/;

/** Why one entry is not one Loomwright takes for `key`, in the owner's words, or `undefined`. Pure. */
export function pathEntryProblem(key: PathListKey, entry: string): string | undefined {
  const shown = JSON.stringify(entry.slice(0, 60));
  if (entry.length === 0) return "an empty line is not a path";
  if (entry.length > PATH_ENTRY_MAX) return `${shown} is longer than ${PATH_ENTRY_MAX} characters`;
  if (key === RISK_PATHS_KEY) {
    if (!PATTERN_CHARS.test(entry)) return `${shown} has a character Loomwright doesn't take (letters, digits and . _ / @ + * ? - only)`;
    if (PATTERN_BAD.test(entry)) return `${shown} starts with /, has // or has a . or .. part`;
    return undefined;
  }
  if (!FILE_CHARS.test(entry)) return `${shown} has a character Loomwright doesn't take (letters, digits and . _ / @ + - only; exact files, no * or ?)`;
  if (FILE_BAD.test(entry)) return `${shown} starts or ends with /, has // or has a . or .. part`;
  return undefined;
}

/** Why a whole list is not one Loomwright takes for `key`, or `undefined`. Pure. */
export function pathListProblem(key: PathListKey, list: readonly string[]): string | undefined {
  if (list.length > PATH_LIST_MAX) return `at most ${PATH_LIST_MAX} entries (this list has ${list.length})`;
  for (const e of list) {
    const why = pathEntryProblem(key, e);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** A stored value as Studio shows it: a list of strings within Loomwright's bounds (Loomwright validates the rest). */
const isShownList = (v: unknown): v is readonly string[] => Array.isArray(v) && v.length <= PATH_LIST_MAX && v.every((e) => typeof e === "string" && e.length <= PATH_ENTRY_MAX);

const LATER = "Update Loomwright to set it here.";

/** The set action's one `--value` word for a list: its canonical JSON. */
export const pathListWord = (list: readonly string[]): string => JSON.stringify(list);

export const RISK_PATHS_SPEC: ProfileKeySpec<readonly string[]> = Object.freeze({ key: RISK_PATHS_KEY, isValue: isShownList, noun: "risk path list", later: LATER, wordOf: pathListWord });
export const APPEND_FILES_SPEC: ProfileKeySpec<readonly string[]> = Object.freeze({ key: APPEND_FILES_KEY, isValue: isShownList, noun: "append-only file list", later: LATER, wordOf: pathListWord });

export const pathListSpecOf = (key: PathListKey): ProfileKeySpec<readonly string[]> => (key === RISK_PATHS_KEY ? RISK_PATHS_SPEC : APPEND_FILES_SPEC);

/**
 * A list's state: `profileKeyView`'s, plus `undeclared` when the active install doesn't declare the key, so the row is
 * not shown at all (the owner has nothing to set on an install that wouldn't read it).
 */
export type PathListView = ProfileKeyView<readonly string[]> | { readonly state: "undeclared"; readonly why: string; readonly plugin_version: string | null };

/** The list's state from the resolved cockpit, its action list and the report's last read. Pure. */
export function pathListView(key: PathListKey, contract: ResolvedCockpitContract | null, actions: readonly CockpitActionDef[], read: WaveReportRead): PathListView {
  const { view, undeclared } = profileKeyAnswer(pathListSpecOf(key), contract, actions, read);
  if (undeclared && view.state === "absent") return { state: "undeclared", why: view.why, plugin_version: view.plugin_version };
  return view;
}

/** The owner's PUT body `{value: string[]}`, or why it is invalid. Pure. */
export function pathListWriteOf(key: PathListKey, body: unknown): { readonly value: readonly string[] } | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "the body must be a JSON object {value}" };
  const value = (body as { value?: unknown }).value;
  if (!Array.isArray(value) || !value.every((e) => typeof e === "string")) return { error: "value must be a list of paths" };
  const why = pathListProblem(key, value as string[]);
  return why === undefined ? { value: [...(value as string[])] } : { error: why };
}

/**
 * Whether a start of the set action carries one of these list values (`input.key` a list key, `input.value` exactly the
 * canonical JSON of a list `pathListProblem` passes), so `actions.ts` takes the one word its character set would refuse.
 * Pure.
 */
export function isProfileListInput(action: string, input: Readonly<Record<string, string>>): boolean {
  if (action !== WAVE_PROFILE_ACTION) return false;
  const key = input.key;
  if (key !== RISK_PATHS_KEY && key !== APPEND_FILES_KEY) return false;
  const word = input.value;
  if (typeof word !== "string") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(word);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed) || !parsed.every((e) => typeof e === "string")) return false;
  return pathListProblem(key, parsed as string[]) === undefined && pathListWord(parsed as string[]) === word;
}

const WRITE_PATH = /^\/loomwright\/workspaces\/[^/]+\/(risk-paths|append-files)\/?$/;

/** Whether a request is the owner's write of either list (the API server refuses it to a kernel-started session). */
export function isPathListWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && WRITE_PATH.test(path);
}
