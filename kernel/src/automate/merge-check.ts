// The merge check (phase 8 item 09): the decision behind `kernel_automate_merge_check`.
// It answers whether Loomwright may merge ONE parked pull request through its own
// gate, and with what. Read-only and mechanism only (invariant 1): the repo's
// policy is the owner's (`policyMet`, item 08), and the kernel never merges
// (invariant 4): nothing in `kernel/src/automate/` calls a GitHub merge endpoint,
// runs the GitHub CLI or starts a process (`kernel/test/automate-merge-check.test.ts`
// scans the sources for each).
// A `go` carries the invocation `/loomwright:automate --merge-parked <run_id>`
// (probe p14, Loomwright 17.34.2 or later), built by the launch's own
// `mergeParkedRunPrompt`; the tool queues it for the kernel to start as its own
// session (`./runner.ts`, `./launch.ts`, phase 8 item 22g), so the answer's
// invocation is for display. Loomwright's seven gate conditions still decide.
//
// It answers `go` only when, in this order:
//   1. the repo has a policy (else `park: no_policy`; GitHub is not read);
//   2. no run is live (`wait: run_live`: a live run's drain owns the PR);
//   3. a paused run file parks exactly one `awaiting_merge` item for this PR,
//      with a `ready_sha` (else `park`);
//   4. `policyMet` holds for that PR at the item's `ready_sha` (so a moved head,
//      red CI, a missing approval or review are `wait`/`park` with its reason),
//      with the calling playbook's `merge_requirement` as its `playbookRequirement`
//      (a playbook may only ask for more, never less);
//   5. when an approved merge approval exists at that head, its `ready_at` is the
//      item's `ready_at` (else `wait: ready_at_mismatch`: the approval was for an
//      earlier READY of the same head);
//   6. D80: Loomwright's merge-overlap check, when the cockpit registered its reader
//      (`setMergeOverlapReader`) and the active install declares `MERGE_OVERLAP_JSON` v1.
//      Under the repo's `refuse` policy a `complex` conflict with a live lane, or a check
//      that failed, answers `park: merge_overlap` (Loomwright's bimodal rule: fail closed
//      under refuse). Everything else answers `go` and carries the facts as `overlap`
//      (a simple conflict, a shared file, an `unknown`, a failed check under `warn`).
//      The kernel computes no overlap: it only reads Loomwright's answer. No reader
//      registered (the `studio` CLI, a test): no `overlap` key, as before D80.
// Anything unreadable answers `wait`/`park` with a reason, never `go`.
//
// GitHub is read through `policyMet`'s own client: production passes none, so it
// uses `createRepoPolicyClient()` (the stored credential, as `detectRepoPolicy`
// does). Tests inject a client through `deps.client`. This module never reads
// `ContributedToolContext.github`.
//
// The `studio` CLI loads this module through the feature registry, so it imports
// only types, the store type, the repo-policy module, `./run-state.js` and the
// launch's prompt builder (`./launch.js`): never the Agent SDK, the session
// manager or `kernel.ts`.
import { MERGE_APPROVAL_ACTION, getRepoPolicy, loomwrightMergeFlags, policyMet } from "../integrations/github/repo-policy.js";
import type { PolicyMetDeps, PolicyNotMetReason } from "../integrations/github/repo-policy.js";
import { mergeParkedRunPrompt } from "./launch.js";
import { parsePullUrl, summarizeRuns } from "./run-state.js";
import { readActiveRunState } from "./retired-runs.js";
import type { ParkedItem } from "./run-state.js";
import type { Store } from "../store/store.js";
import type { ConflictGrade, MergeOverlapCheck, MergeOverlapMode, MergeOverlapState, OverlapLane } from "../loomwright/merge-overlap.js";
import { wrapUntrusted } from "../brain/context.js";

/** The three answers: `go` (the kernel starts the invocation), `wait` (ask again later) and `park` (a person has to act). */
export const MERGE_CHECK_ANSWERS = Object.freeze(["go", "wait", "park"] as const);

/** One of `MERGE_CHECK_ANSWERS`. */
export type MergeCheckAnswerKind = (typeof MERGE_CHECK_ANSWERS)[number];

/** Why a check does not answer `go`: `policyMet`'s reasons, then the run-state ones. */
export const MERGE_CHECK_REASONS = Object.freeze([
  "no_policy",
  "head_moved",
  "ci_not_green",
  "awaiting_owner_approval",
  "reviews_short",
  "changes_requested",
  "unreadable",
  "run_live",
  "run_state_unreadable",
  "not_parked",
  "not_awaiting_merge",
  "ambiguous_runs",
  "ready_sha_missing",
  "ready_at_mismatch",
  "merge_overlap",
] as const);

/** One of `MERGE_CHECK_REASONS`. */
export type MergeCheckReason = (typeof MERGE_CHECK_REASONS)[number];

/**
 * D80: what Loomwright's merge-overlap check said, carried on the answer. `checked: unsupported` is an install with no
 * check; `failed` names why (`mode` is the repo's mode when Loomwright's policy read still answered, else null);
 * `read` is the check's own facts, trimmed to what a caller shows.
 */
export type MergeOverlapFacts =
  | { readonly checked: "unsupported"; readonly why: string }
  | { readonly checked: "failed"; readonly why: string; readonly mode: MergeOverlapMode | null }
  | {
      readonly checked: "read";
      readonly state: MergeOverlapState;
      readonly mode: MergeOverlapMode;
      readonly conflict_grade: ConflictGrade | null;
      readonly check_failed: boolean;
      readonly why: string | null;
      readonly lanes: readonly Pick<OverlapLane, "lane" | "run" | "pr" | "shared" | "conflict" | "conflict_grade" | "conflict_files">[];
    };

/**
 * D80, invariant 3: the lanes' file paths are pull-request authors' text, and the answer below reaches the calling
 * session's model. So a model sees them only inside the kernel's one untrusted-data wrapper (`wrapUntrusted`: an
 * embedded `untrusted-data` tag is defused, so it can't close the block), each path capped at 200 characters; their
 * control characters were already replaced when Loomwright's document was parsed (`merge-overlap.ts`).
 */
export const OVERLAP_UNTRUSTED_SOURCE = "merge-overlap";
const capPath = (p: string): string => (p.length > 200 ? `${p.slice(0, 200)}…` : p);

/** The facts as a model sees them: a read's `lanes` become one wrapped JSON text. */
export type MergeOverlapFactsForModel =
  | Exclude<MergeOverlapFacts, { readonly checked: "read" }>
  | (Omit<Extract<MergeOverlapFacts, { readonly checked: "read" }>, "lanes"> & { readonly lanes: string });

export function overlapForModel(facts: MergeOverlapFacts): MergeOverlapFactsForModel {
  if (facts.checked !== "read") return facts;
  const lanes = facts.lanes.map((l) => ({
    ...l,
    shared: l.shared.map(capPath),
    conflict_files: l.conflict_files === null ? null : l.conflict_files.map((f) => ({ ...f, path: capPath(f.path) })),
  }));
  return { ...facts, lanes: wrapUntrusted(OVERLAP_UNTRUSTED_SOURCE, JSON.stringify(lanes)) };
}

/** `kernel_automate_merge_check`'s answer. */
export type MergeCheckAnswer =
  | { readonly answer: "go"; readonly run_id: string; readonly ready_sha: string; readonly invocation: string; readonly overlap?: MergeOverlapFacts }
  | { readonly answer: "wait" | "park"; readonly reason: MergeCheckReason; readonly detail: string; readonly overlap?: MergeOverlapFacts };

/**
 * D80: reads Loomwright's merge-overlap check for `repo`#`pr` from `checkout`, and the repo's mode when the check
 * itself failed. The cockpit registers the real one (it runs Loomwright's script; this module starts no process).
 */
export interface MergeOverlapReader {
  check(repo: string, pr: number, checkout: string): Promise<{ readonly check: MergeOverlapCheck; readonly mode: MergeOverlapMode | null }>;
}

const OVERLAP_READERS = new WeakMap<Store, MergeOverlapReader>();

/** Register (or with `undefined`, forget) the merge-overlap reader for `store` (the cockpit does, once per engine). */
export function setMergeOverlapReader(store: Store, reader: MergeOverlapReader | undefined): void {
  if (reader === undefined) OVERLAP_READERS.delete(store);
  else OVERLAP_READERS.set(store, reader);
}

/** The worst grade of the document or any of its lanes. */
function worst(grades: readonly (ConflictGrade | null)[]): ConflictGrade | null {
  for (const g of ["complex", "simple", "unknown", "clean"] as const) if (grades.includes(g)) return g;
  return null;
}

/** The facts carried on an answer, and whether they park the merge (`refuse` with a complex conflict or a failed check). */
export function overlapVerdict(read: { readonly check: MergeOverlapCheck; readonly mode: MergeOverlapMode | null }): { readonly facts: MergeOverlapFacts; readonly park: string | null } {
  const { check } = read;
  if (check.kind === "unsupported") return { facts: { checked: "unsupported", why: check.why }, park: null };
  if (check.kind === "failed") {
    const facts: MergeOverlapFacts = { checked: "failed", why: check.why, mode: read.mode };
    return { facts, park: read.mode === "refuse" ? `the repo's merge-overlap policy is refuse and Loomwright's check failed (${check.why}); it fails closed` : null };
  }
  const r = check.reading;
  const grade = worst([r.conflict_grade, ...r.lanes.map((l) => l.conflict_grade)]);
  const lanes = r.lanes.map((l) => ({ lane: l.lane, run: l.run, pr: l.pr, shared: l.shared, conflict: l.conflict, conflict_grade: l.conflict_grade, conflict_files: l.conflict_files }));
  const facts: MergeOverlapFacts = { checked: "read", state: r.state, mode: r.policy.mode, conflict_grade: grade, check_failed: r.check_failed, why: r.why, lanes };
  if (r.policy.mode !== "refuse") return { facts, park: null };
  if (r.check_failed) return { facts, park: `the repo's merge-overlap policy is refuse and Loomwright's check failed (${r.why ?? "no reason given"}); it fails closed` };
  const complex = r.lanes.filter((l) => l.conflict_grade === "complex");
  if (complex.length === 0 && grade !== "complex") return { facts, park: null };
  const named = complex.map((l) => `${l.lane} of ${l.run} (${l.conflict_files?.length ?? l.shared.length} files: ${(l.conflict_files?.map((f) => f.path) ?? l.shared).slice(0, 5).map(capPath).join(", ")})`).join("; ");
  return {
    facts,
    // the lane list is PR authors' text and this detail reaches the model: inside the one wrapper (invariant 3)
    park: `the repo's merge-overlap policy is refuse and this pull request has a complex conflict with a live lane${named === "" ? "" : `:\n${wrapUntrusted(OVERLAP_UNTRUSTED_SOURCE, named)}\n`}. The owner waits for the lane, or sets this project's policy to Warn`,
  };
}

/** What a check is asked. */
export interface MergeCheckInput {
  readonly repo: string;
  readonly pr: number;
  /** The repo's checkout (the calling agent's workspace for it). */
  readonly checkout: string;
  /** The calling playbook's `merge_requirement` (`none`, `studio_approval`, `reviews:<N>`), or `null` for none. */
  readonly playbookRequirement: string | null;
}

const wait = (reason: MergeCheckReason, detail: string): MergeCheckAnswer => ({ answer: "wait", reason, detail });
const park = (reason: MergeCheckReason, detail: string): MergeCheckAnswer => ({ answer: "park", reason, detail });

/**
 * How each `policyMet` reason reads: `park` where a person has to act (no policy
 * is set, a reviewer asked for changes), `wait` where time or a push resolves it
 * (a moved head, CI running or red, an approval or review still to come, a read
 * that failed).
 */
function fromPolicy(reason: PolicyNotMetReason): MergeCheckAnswer {
  switch (reason) {
    case "no_policy":
      return park("no_policy", "the repo has no merge policy; the owner sets one first, and until then its pull requests park");
    case "changes_requested":
      return park("changes_requested", "a reviewer's latest review asks for changes");
    case "head_moved":
      return wait("head_moved", "the pull request's head is not the head Loomwright marked READY; Loomwright's run decides what comes next");
    case "ci_not_green":
      return wait("ci_not_green", "CI is not green at the head");
    case "awaiting_owner_approval":
      return wait("awaiting_owner_approval", "the policy needs the owner's merge approval at this head; ask for it with kernel_merge_approval_request");
    case "reviews_short":
      return wait("reviews_short", "fewer approving reviews at the head than the policy needs");
    case "unreadable":
      return wait("unreadable", "the repo's policy or the pull request's state could not be read; ask again later");
  }
}

/** The `ready_at` values of every approved merge approval filed for `repo`#`pr` at `headSha` (the rail's `{tool, input, cwd}` payload). */
function approvedReadyAts(deps: PolicyMetDeps, repo: string, pr: number, headSha: string): readonly (string | null)[] {
  const rows = deps.store
    .prepare<[string, string, string, number, string], { readonly ready_at: string | null }>(
      `SELECT json_extract(payload_json, '$.input.ready_at') AS ready_at FROM approvals
       WHERE action = ? AND status = 'approved'
         AND CASE WHEN json_valid(payload_json)
               THEN json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.repo') = ?
                AND json_extract(payload_json, '$.input.pr') = ? AND json_extract(payload_json, '$.input.head_sha') = ?
               ELSE 0 END`,
    )
    .all(MERGE_APPROVAL_ACTION, `mcp__kernel__${MERGE_APPROVAL_ACTION}`, repo, pr, headSha);
  return rows.map((r) => (typeof r.ready_at === "string" ? r.ready_at : null));
}

/** The one parked item for `repo`#`pr`, else the answer to give. */
function parkedFor(items: readonly ParkedItem[], repo: string, pr: number): ParkedItem | MergeCheckAnswer {
  const mine = items.filter((i) => {
    const at = parsePullUrl(i.pr);
    return at !== undefined && at.number === pr && at.repo.toLowerCase() === repo.toLowerCase();
  });
  if (mine.length === 0) return park("not_parked", `no paused /automate run in this checkout has ${repo}#${pr} as its current item`);
  const waiting = mine.filter((i) => i.status === "awaiting_merge");
  if (waiting.length > 1) return park("ambiguous_runs", `${waiting.length} paused runs park ${repo}#${pr} awaiting_merge; a person resolves which one stands`);
  const item = waiting[0];
  if (item === undefined) {
    const first = mine[0] as ParkedItem;
    return park("not_awaiting_merge", `${repo}#${pr} is parked as ${first.status}${first.reason === null ? "" : ` (${first.reason})`}, not awaiting_merge`);
  }
  return item;
}

/** Whether `parked` is an answer (not an item). */
function isAnswer(parked: ParkedItem | MergeCheckAnswer): parked is MergeCheckAnswer {
  return "answer" in parked;
}

/**
 * Whether Loomwright may merge `repo`#`pr` now. Read-only: it reads the checkout's run
 * state, the store and GitHub (through `policyMet`), and writes nothing. Never throws.
 */
export async function mergeCheck(input: MergeCheckInput, deps: PolicyMetDeps & { readonly overlap?: MergeOverlapReader }): Promise<MergeCheckAnswer> {
  try {
    const { repo, pr } = input;
    if (getRepoPolicy(deps.store, repo).kind === null) return fromPolicy("no_policy");
    const read = readActiveRunState(deps.store, input.checkout);
    if (!read.ok) return wait("run_state_unreadable", `Loomwright's run state could not be read (${read.reason})`);
    const summary = summarizeRuns(read);
    if (summary.state === "live") return wait("run_live", "an /automate run is live in this checkout; its drain owns the pull request");
    const parked = parkedFor(summary.parked, repo, pr);
    if (isAnswer(parked)) return parked;
    if (parked.ready_sha === null || !/^[0-9a-f]{40}$/.test(parked.ready_sha)) return park("ready_sha_missing", "the parked item records no READY head (ready_sha); a person decides");
    const met = await policyMet(repo, pr, parked.ready_sha, deps, input.playbookRequirement);
    if (!met.met) return fromPolicy(met.reason);
    const approved = approvedReadyAts(deps, repo, pr, parked.ready_sha);
    if (approved.length > 0 && !approved.includes(parked.ready_at)) return wait("ready_at_mismatch", "the merge approval at this head was for an earlier READY time; ask for it again with the current ready_at");
    const reader = deps.overlap ?? OVERLAP_READERS.get(deps.store);
    let overlap: MergeOverlapFacts | undefined;
    if (reader !== undefined) {
      const verdict = overlapVerdict(await reader.check(repo, pr, input.checkout));
      if (verdict.park !== null) return { answer: "park", reason: "merge_overlap", detail: verdict.park, overlap: verdict.facts };
      overlap = verdict.facts;
    }
    const invocation = mergeParkedRunPrompt(parked.run_id, [...loomwrightMergeFlags(deps.store, repo)]);
    return { answer: "go", run_id: parked.run_id, ready_sha: parked.ready_sha, invocation, ...(overlap === undefined ? {} : { overlap }) };
  } catch {
    return wait("unreadable", "the check could not be completed; ask again later");
  }
}
