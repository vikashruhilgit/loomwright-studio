// D80: Studio's side of the merge-overlap guard. Studio computes no overlap itself: it calls Loomwright's own check and
// shows what it says. Every call runs one install script by exact path (`<install>/scripts/automate-lanes.sh`), and
// only when the install's `capabilities.json` declares `MERGE_OVERLAP_JSON` v1 (`declaresMergeOverlap`). Without that
// declaration nothing is run, and the answer is `unsupported`, so the page can say once that this Loomwright doesn't
// check merges against lanes.
//
// The commands (Loomwright `scripts/automate-lanes.d/overlap.sh` header, loomwright#1168, NEEDS VERIFICATION until a
// release ships it, `docs/OPEN_QUESTIONS.md` D80):
//
// - `merge-overlap <pr> --repo <o/n> [--root <primary>]… --json --budget <s>`: read-only. Studio always passes `--root`
//   for each of its own live parallel runs' primaries (`liveRunRoots`), so a Studio-driven wave is found even without
//   Loomwright's live-wave index. Its stdout is `MERGE_OVERLAP_JSON` v1 (`docs/result-schemas/merge-overlap-json.md`),
//   read by `parseMergeOverlap`: unknown keys are ignored, and a document whose known keys don't read whole is
//   unreadable, never half read (a lane dropped from the list could hide a `complex` conflict from the merge check).
// - `merge-overlap-policy get --repo <o/n> --json`: the repo's mode (`warn`, the default, `refuse` or `off`) and the
//   owner's line between a simple and a complex conflict.
// - `merge-overlap-policy set <mode> --repo <o/n> [--simple-max-files N] [--simple-max-hunks N]
//   [--simple-max-hunk-lines N] --owner-command '<cmd>'`: Loomwright's one writer of the policy. Studio calls it only
//   on the owner's own Save (the route refuses a kernel-started session, as D70's hold does), with an owner command
//   that names the owner's click. Wright or the Manager may only propose a value, as a visible draft (invariant 1).
//
// Bounded and fail-safe: one script run at a time per call, a time limit past Loomwright's own network budget, bounded
// output (`runScript`), and every failure answered as `failed` with why, never a throw. What Loomwright prints (paths,
// lane names, reasons) is data, never instructions (invariant 3).
import type { Store } from "../store/store.js";
import type { LoomwrightContract } from "./contract.js";
import { firstLine, isLaneName, laneScriptOf, parentRunFileOf } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** The result schema the install declares when it has the check. */
export const MERGE_OVERLAP_SCHEMA = "MERGE_OVERLAP_JSON";

/** The words the page shows once when the install has no check. */
export const MERGE_OVERLAP_UNSUPPORTED = "This Loomwright doesn't check merges against lanes; update Loomwright.";

/** Loomwright's network budget Studio asks for, in seconds (its own default is 10). */
export const MERGE_OVERLAP_BUDGET_S = 10;

/** How long one `merge-overlap` may run: the network budget plus room for the per-lane `git merge-tree`. */
export const MERGE_OVERLAP_TIMEOUT_MS = (MERGE_OVERLAP_BUDGET_S + 30) * 1000;

/** How long a policy read or write may run (no network). */
export const MERGE_OVERLAP_POLICY_TIMEOUT_MS = 15_000;

/** The modes, in Loomwright's words. Missing is `warn`. */
export const MERGE_OVERLAP_MODES = Object.freeze(["warn", "refuse", "off"] as const);
export type MergeOverlapMode = (typeof MERGE_OVERLAP_MODES)[number];

/** The document's states. */
export const MERGE_OVERLAP_STATES = Object.freeze(["conflict", "overlap", "unreadable", "clear", "own_wave", "no_live_wave"] as const);
export type MergeOverlapState = (typeof MERGE_OVERLAP_STATES)[number];

/** A conflict's grade, worst first. */
export const CONFLICT_GRADES = Object.freeze(["complex", "simple", "unknown", "clean"] as const);
export type ConflictGrade = (typeof CONFLICT_GRADES)[number];

/** The owner's line between a simple and a complex conflict. */
export interface SimpleLine {
  readonly max_files: number;
  readonly max_hunks: number;
  readonly max_hunk_lines: number;
}

/** Loomwright's defaults for the line (overlap.sh `OV_SIMPLE_DEFAULT`): shown as the form's defaults, never written by Studio unasked. */
export const SIMPLE_LINE_DEFAULTS: SimpleLine = Object.freeze({ max_files: 2, max_hunks: 3, max_hunk_lines: 20 });

/** The largest limit the owner can type (Loomwright takes any whole number; this only bounds the form). */
export const SIMPLE_LINE_MAX = 9999;

/** The repo's policy as Loomwright reads it. */
export interface MergeOverlapPolicy {
  readonly mode: MergeOverlapMode;
  /** `config` (the owner set it) or `default` (nothing set). */
  readonly source: "config" | "default";
  /** An unreadable or not-understood policy file (read as `warn`), else null. */
  readonly note: string | null;
  readonly simple: SimpleLine;
}

export interface ConflictFile {
  readonly path: string;
  readonly hunks: number;
  readonly max_hunk_lines: number;
}

/** One live lane that shares (or regenerates) a file with the PR. */
export interface OverlapLane {
  readonly lane: string;
  readonly run: string;
  readonly primary: string;
  readonly pr: string | null;
  readonly shared: readonly string[];
  readonly regenerated: readonly string[];
  readonly conflict: "yes" | "no" | "unknown" | null;
  readonly conflict_why: string | null;
  readonly conflict_grade: ConflictGrade | null;
  readonly conflict_files: readonly ConflictFile[] | null;
}

/** `MERGE_OVERLAP_JSON` v1, the keys Studio reads. */
export interface MergeOverlapReading {
  readonly pr: number;
  readonly repo: string | null;
  readonly base: string | null;
  readonly state: MergeOverlapState;
  readonly check_failed: boolean;
  readonly why: string | null;
  readonly policy: MergeOverlapPolicy;
  readonly conflict_grade: ConflictGrade | null;
  readonly waves: readonly { readonly parent_run_id: string; readonly primary: string; readonly found_by: string; readonly own_pr: boolean }[];
  readonly lanes: readonly OverlapLane[];
  readonly unreadable: readonly { readonly run: string; readonly lane: string | null; readonly why: string }[];
  readonly stale: readonly { readonly parent_run_id: string; readonly primary: string; readonly why: string }[];
}

/** What one check found: not offered by this install, failed (with why), or read. */
export type MergeOverlapCheck =
  | { readonly kind: "unsupported"; readonly why: string }
  | { readonly kind: "failed"; readonly why: string }
  | { readonly kind: "read"; readonly reading: MergeOverlapReading };

/** Whether `contract` declares `MERGE_OVERLAP_JSON` at schema version 1. */
export function declaresMergeOverlap(contract: Pick<LoomwrightContract, "result_schemas"> | null | undefined): boolean {
  return (contract?.result_schemas ?? []).some((s) => s.name === MERGE_OVERLAP_SCHEMA && s.schema_version === 1);
}

// ---- Parsing ---------------------------------------------------------------------------------------------------------

/** A value that isn't what the schema says: the whole document is unreadable. */
class Unreadable extends Error {}

const LIST_MAX = 500;

const rec = (v: unknown): Record<string, unknown> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Unreadable("not an object");
  return v as Record<string, unknown>;
};

/** One line of Loomwright text, bounded; control characters become spaces. */
function line(v: unknown, max = 300): string {
  if (typeof v !== "string") throw new Unreadable("not a string");
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

const lineOrNull = (v: unknown, max = 300): string | null => (v === null || v === undefined ? null : line(v, max) || null);

function whole(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Unreadable("not a whole number");
  return v;
}

function oneOf<T extends string>(v: unknown, values: readonly T[]): T {
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) throw new Unreadable("not a known word");
  return v as T;
}

const oneOfOrNull = <T extends string>(v: unknown, values: readonly T[]): T | null => (v === null || v === undefined ? null : oneOf(v, values));

function list<T>(v: unknown, each: (x: unknown) => T): T[] {
  if (!Array.isArray(v)) throw new Unreadable("not a list");
  return v.slice(0, LIST_MAX).map(each);
}

const paths = (v: unknown): string[] => list(v, (x) => line(x, 4096));

function simpleOf(v: unknown): SimpleLine {
  const s = rec(v);
  return { max_files: whole(s.max_files), max_hunks: whole(s.max_hunks), max_hunk_lines: whole(s.max_hunk_lines) };
}

function policyOf(v: unknown): MergeOverlapPolicy {
  const p = rec(v);
  return { mode: oneOf(p.mode, MERGE_OVERLAP_MODES), source: oneOf(p.source, ["config", "default"] as const), note: lineOrNull(p.note), simple: simpleOf(p.simple) };
}

function laneOf(v: unknown): OverlapLane {
  const l = rec(v);
  if (!isLaneName(l.lane)) throw new Unreadable("not a lane name");
  const files = l.conflict_files === null || l.conflict_files === undefined ? null : list(l.conflict_files, (f) => {
    const o = rec(f);
    return { path: line(o.path, 4096), hunks: whole(o.hunks), max_hunk_lines: whole(o.max_hunk_lines) };
  });
  return {
    lane: l.lane,
    run: line(l.run, 120),
    primary: line(l.primary, 4096),
    pr: lineOrNull(l.pr),
    shared: paths(l.shared),
    regenerated: l.regenerated === undefined ? [] : paths(l.regenerated),
    conflict: oneOfOrNull(l.conflict, ["yes", "no", "unknown"] as const),
    conflict_why: lineOrNull(l.conflict_why),
    conflict_grade: oneOfOrNull(l.conflict_grade, CONFLICT_GRADES),
    conflict_files: files,
  };
}

/** The last line of `out` that opens a JSON object (a script may print a notice first). */
function lastJson(out: string): unknown {
  return JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
}

/**
 * `merge-overlap --json`'s document, or `undefined` when it is not `MERGE_OVERLAP_JSON` v1 as the schema doc gives it.
 * Unknown keys are ignored; a known key in the wrong shape makes the whole document unreadable. Pure.
 */
export function parseMergeOverlap(out: string): MergeOverlapReading | undefined {
  try {
    const d = rec(lastJson(out));
    if (d.schema_version !== 1) return undefined;
    return {
      pr: whole(d.pr),
      repo: lineOrNull(d.repo, 200),
      base: lineOrNull(d.base, 200),
      state: oneOf(d.state, MERGE_OVERLAP_STATES),
      check_failed: d.check_failed === true,
      why: lineOrNull(d.why),
      policy: policyOf(d.policy),
      conflict_grade: oneOfOrNull(d.conflict_grade, CONFLICT_GRADES),
      waves: d.waves === undefined ? [] : list(d.waves, (w) => {
        const o = rec(w);
        return { parent_run_id: line(o.parent_run_id, 120), primary: line(o.primary, 4096), found_by: line(o.found_by, 20), own_pr: o.own_pr === true };
      }),
      lanes: list(d.lanes, laneOf),
      unreadable: d.unreadable === undefined ? [] : list(d.unreadable, (u) => {
        const o = rec(u);
        return { run: line(o.run, 120), lane: lineOrNull(o.lane, 10), why: line(o.why) };
      }),
      stale: d.stale === undefined ? [] : list(d.stale, (s) => {
        const o = rec(s);
        return { parent_run_id: line(o.parent_run_id, 120), primary: line(o.primary, 4096), why: line(o.why) };
      }),
    };
  } catch {
    return undefined;
  }
}

/** `merge-overlap-policy get --json`'s document (`{schema_version: 1, repo, mode, source, note, simple}`), or `undefined`. Pure. */
export function parseOverlapPolicy(out: string): (MergeOverlapPolicy & { readonly repo: string | null }) | undefined {
  try {
    const d = rec(lastJson(out));
    if (d.schema_version !== 1) return undefined;
    return { repo: lineOrNull(d.repo, 200), ...policyOf(d) };
  } catch {
    return undefined;
  }
}

/** The worst grade of a reading: the document's own, or any lane's when that is worse (Loomwright's order). */
export function worstGrade(reading: Pick<MergeOverlapReading, "conflict_grade" | "lanes">): ConflictGrade | null {
  const grades = [reading.conflict_grade, ...reading.lanes.map((l) => l.conflict_grade)].filter((g): g is ConflictGrade => g !== null);
  if (grades.length === 0) return null;
  return CONFLICT_GRADES.find((g) => grades.includes(g)) ?? null;
}

// ---- Running ---------------------------------------------------------------------------------------------------------

/** A GitHub `owner/name`. */
export const isRepoSlug = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(v) && !v.includes("..");

/** D80: whether `method path` is the owner's Save of a project's merge-overlap policy: refused to a session by the API server. */
export function isMergeOverlapPolicyWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && /^\/loomwright\/workspaces\/[^/]+\/merge-overlap\/policy$/.test(path);
}

/** The primaries of Studio's own live parallel runs (`lane_runs` not settled), each once, in link order. */
export function liveRunRoots(store: Store): string[] {
  const rows = store.prepare<[], { checkout: string }>("SELECT checkout FROM lane_runs WHERE settled_at IS NULL ORDER BY id").all();
  return [...new Set(rows.map((r) => r.checkout).filter((c) => c !== ""))];
}

/** What one check is asked. */
export interface MergeOverlapInput {
  readonly repo: string;
  readonly pr: number;
  /** Where the script runs: a checkout of the repo when Studio has one. */
  readonly cwd: string;
  /** The `--root` primaries (Studio's own live runs, `liveRunRoots`). */
  readonly roots: readonly string[];
}

/** The install a check runs with: its path and its parsed contract (for the declaration). */
export interface OverlapInstall {
  readonly installPath: string;
  readonly contract: Pick<LoomwrightContract, "result_schemas" | "plugin_version"> | null;
}

const failed = (why: string): MergeOverlapCheck => ({ kind: "failed", why: why.slice(0, 300) });

/** `merge-overlap <pr> --repo … --root …… --json` through `install`. Never throws. */
export async function checkMergeOverlap(run: ScriptRun, install: OverlapInstall, input: MergeOverlapInput): Promise<MergeOverlapCheck> {
  if (!declaresMergeOverlap(install.contract)) return { kind: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED };
  if (!isRepoSlug(input.repo) || !Number.isSafeInteger(input.pr) || input.pr <= 0) return failed("the repo or PR number is not one Loomwright can read");
  const args = ["merge-overlap", String(input.pr), "--repo", input.repo, ...input.roots.flatMap((r) => ["--root", r]), "--json", "--budget", String(MERGE_OVERLAP_BUDGET_S)];
  try {
    const r = await run(laneScriptOf(install.installPath), args, { cwd: input.cwd, timeoutMs: MERGE_OVERLAP_TIMEOUT_MS });
    if (r.code === null) return failed("Loomwright's merge-overlap check took too long");
    const reading = parseMergeOverlap(r.stdout);
    if (reading === undefined) return failed(`Loomwright's merge-overlap check printed no MERGE_OVERLAP_JSON v1 (${firstLine(r.stderr) || firstLine(r.stdout) || `exit ${r.code}`})`);
    return { kind: "read", reading };
  } catch (err) {
    return failed(`Loomwright's merge-overlap check could not run (${err instanceof Error ? firstLine(err.message) : "error"})`);
  }
}

/** The policy read: the policy, or why not. */
export type OverlapPolicyRead =
  | { readonly kind: "unsupported"; readonly why: string }
  | { readonly kind: "failed"; readonly why: string }
  | { readonly kind: "read"; readonly policy: MergeOverlapPolicy };

/** `merge-overlap-policy get --repo <repo> --json`. Never throws. */
export async function readOverlapPolicy(run: ScriptRun, install: OverlapInstall, repo: string, cwd: string): Promise<OverlapPolicyRead> {
  if (!declaresMergeOverlap(install.contract)) return { kind: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED };
  if (!isRepoSlug(repo)) return { kind: "failed", why: "the project has no GitHub repo Loomwright can read" };
  try {
    const r = await run(laneScriptOf(install.installPath), ["merge-overlap-policy", "get", "--repo", repo, "--json"], { cwd, timeoutMs: MERGE_OVERLAP_POLICY_TIMEOUT_MS });
    const p = parseOverlapPolicy(r.stdout);
    if (p === undefined) return { kind: "failed", why: `Loomwright's merge-overlap policy could not be read (${firstLine(r.stderr) || firstLine(r.stdout) || `exit ${String(r.code)}`})`.slice(0, 300) };
    return { kind: "read", policy: { mode: p.mode, source: p.source, note: p.note, simple: p.simple } };
  } catch (err) {
    return { kind: "failed", why: `Loomwright's merge-overlap policy could not be read (${err instanceof Error ? firstLine(err.message) : "error"})` };
  }
}

/** The owner's Save, as the body gives it. */
export interface OverlapPolicyWrite {
  readonly mode: MergeOverlapMode;
  readonly simple: SimpleLine;
}

/** A body as `OverlapPolicyWrite`, or what is wrong with it. Pure. */
export function overlapPolicyWriteOf(body: unknown): OverlapPolicyWrite | { readonly error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { error: "body must be {mode, simple: {max_files, max_hunks, max_hunk_lines}}" };
  const b = body as Record<string, unknown>;
  if (typeof b.mode !== "string" || !(MERGE_OVERLAP_MODES as readonly string[]).includes(b.mode)) return { error: "mode must be warn, refuse or off" };
  const s = typeof b.simple === "object" && b.simple !== null && !Array.isArray(b.simple) ? (b.simple as Record<string, unknown>) : undefined;
  if (s === undefined) return { error: "simple must be {max_files, max_hunks, max_hunk_lines}" };
  const n = (k: keyof SimpleLine): number | undefined => {
    const v = s[k];
    return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= SIMPLE_LINE_MAX ? v : undefined;
  };
  const max_files = n("max_files");
  const max_hunks = n("max_hunks");
  const max_hunk_lines = n("max_hunk_lines");
  if (max_files === undefined || max_hunks === undefined || max_hunk_lines === undefined) return { error: `each simple-conflict limit must be a whole number from 0 to ${SIMPLE_LINE_MAX}` };
  return { mode: b.mode as MergeOverlapMode, simple: { max_files, max_hunks, max_hunk_lines } };
}

/** The owner command the writer records: what the owner clicked, where. */
export function policyOwnerCommand(repo: string, write: OverlapPolicyWrite): string {
  return `Save merge-overlap policy ${write.mode} for ${repo}, simple conflict at most ${write.simple.max_files} files, ${write.simple.max_hunks} hunks, ${write.simple.max_hunk_lines} lines a hunk (Studio, project settings)`;
}

export type OverlapPolicySaved =
  | { readonly ok: true; readonly line: string }
  | { readonly ok: false; readonly error: "unsupported" | "invalid_repo" | "refused"; readonly message: string };

/**
 * The owner's Save: `merge-overlap-policy set <mode> --repo <repo> --simple-max-* … --owner-command '<cmd>'`, Loomwright's
 * one writer. Only the owner's route calls it (it refuses a kernel-started session). Never throws.
 */
export async function saveOverlapPolicy(run: ScriptRun, install: OverlapInstall, repo: string, cwd: string, write: OverlapPolicyWrite): Promise<OverlapPolicySaved> {
  if (!declaresMergeOverlap(install.contract)) return { ok: false, error: "unsupported", message: MERGE_OVERLAP_UNSUPPORTED };
  if (!isRepoSlug(repo)) return { ok: false, error: "invalid_repo", message: "The project has no GitHub repo, so there is no repo to set the policy for." };
  const args = [
    "merge-overlap-policy",
    "set",
    write.mode,
    "--repo",
    repo,
    "--simple-max-files",
    String(write.simple.max_files),
    "--simple-max-hunks",
    String(write.simple.max_hunks),
    "--simple-max-hunk-lines",
    String(write.simple.max_hunk_lines),
    "--owner-command",
    policyOwnerCommand(repo, write),
  ];
  try {
    const r = await run(laneScriptOf(install.installPath), args, { cwd, timeoutMs: MERGE_OVERLAP_POLICY_TIMEOUT_MS });
    const said = firstLine(r.stdout) || firstLine(r.stderr);
    if (r.code !== 0) return { ok: false, error: "refused", message: said === "" ? `Loomwright's merge-overlap-policy set exited ${String(r.code)}.` : said };
    return { ok: true, line: said };
  } catch (err) {
    return { ok: false, error: "refused", message: `Loomwright's merge-overlap-policy set could not run (${err instanceof Error ? firstLine(err.message) : "error"}).` };
  }
}

// ---- Each lane's files -------------------------------------------------------------------------------------------------

/** One live lane's files, as `lane-status --json --scope` reports them. */
export interface LaneScope {
  readonly lane: string;
  readonly read: "ok" | "unreadable";
  readonly why: string | null;
  readonly base: string | null;
  readonly declared: readonly string[];
  readonly changed: readonly string[];
}

/** `lane-status --json --scope`'s `lanes[].scope`, one per live lane (a `null` scope, a lane not live, is left out). Pure. */
export function parseLaneScopes(out: string): LaneScope[] | undefined {
  try {
    const d = rec(lastJson(out));
    const lanes = list(d.lanes, (x) => x);
    const outLanes: LaneScope[] = [];
    for (const raw of lanes) {
      const l = rec(raw);
      if (!isLaneName(l.lane) || l.scope === null || l.scope === undefined) continue;
      const s = rec(l.scope);
      outLanes.push({ lane: l.lane, read: oneOf(s.read, ["ok", "unreadable"] as const), why: lineOrNull(s.why), base: lineOrNull(s.base, 200), declared: paths(s.declared), changed: paths(s.changed) });
    }
    return outLanes;
  } catch {
    return undefined;
  }
}

/** `lane-status <parent run file> --json --scope` in `checkout`: each live lane's declared and changed files. Never throws. */
export async function readLaneScopes(run: ScriptRun, install: OverlapInstall, checkout: string, parentRunId: string): Promise<{ readonly ok: true; readonly lanes: LaneScope[] } | { readonly ok: false; readonly why: string }> {
  if (!declaresMergeOverlap(install.contract)) return { ok: false, why: MERGE_OVERLAP_UNSUPPORTED };
  try {
    const r = await run(laneScriptOf(install.installPath), ["lane-status", parentRunFileOf(parentRunId), "--json", "--scope"], { cwd: checkout, timeoutMs: 60_000 });
    const lanes = parseLaneScopes(r.stdout);
    return lanes === undefined ? { ok: false, why: `each lane's files could not be read (${firstLine(r.stderr) || firstLine(r.stdout) || `exit ${String(r.code)}`})`.slice(0, 300) } : { ok: true, lanes };
  } catch (err) {
    return { ok: false, why: `each lane's files could not be read (${err instanceof Error ? firstLine(err.message) : "error"})` };
  }
}
