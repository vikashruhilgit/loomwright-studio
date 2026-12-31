// Loomwright's setup review, read strictly (D225): `config-integrity.sh review --json` prints one
// `CONFIG_INTEGRITY_REVIEW` v1 document (Loomwright's `docs/result-schemas/config-integrity.md`, "The review document").
//
// Two answers come out of one document, and they never mix:
// - `SetupReview`: names, counts, reasons and the fingerprint. The kernel keeps this one.
// - `SetupLines`: the changed lines. They are untrusted text and may hold keys, so they go to the caller that asked and
//   nowhere else. No reason below quotes the document, because a JSON error message does.
//
// A document that breaks its own contract in any place is refused whole: a half-read answer could look like "nothing
// changed". New keys are allowed, as the contract says. Pure.

/** What a read found. `not_supported`: the installed Loomwright has no review. Neither it nor `unreadable` says "nothing changed". */
export type SetupReviewState = "none" | "changes" | "unreadable" | "not_supported";

/** One changed item, without its lines. `name` and `label` come from the owner's files: untrusted text. */
export interface SetupChange {
  readonly kind: string;
  readonly scope: string;
  readonly name: string;
  readonly label: string;
  readonly change: "new" | "changed" | "removed";
  /** Whether Loomwright stops an unattended run over it. */
  readonly refuses_run: boolean;
  /** Why Loomwright won't approve it as it stands, or null. */
  readonly cannot_approve: string | null;
  /** Whether an instruction file is a link: its text is where it leads. */
  readonly link: boolean;
  /** Why some of its text is not shown, or null. */
  readonly not_shown: string | null;
  /** How many files it stands for, when Loomwright gives a dependency folder's files as one change (19.5.3). */
  readonly files?: number;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly lines_omitted: number;
}

export interface SetupReview {
  readonly state: SetupReviewState;
  /** Why it is `unreadable`: one of Studio's words below, or `loomwright` (then `unreadable` lists Loomwright's own). */
  readonly reason: SetupReviewProblem | null;
  /** The fingerprint an approval names. Null unless everything was read. */
  readonly review_id: string | null;
  readonly can_approve: boolean;
  /** Whether an approved list exists (`present`, `absent`, ...). `absent`: the check is off and runs work as before. */
  readonly approved_file: string | null;
  readonly changes: readonly SetupChange[];
  /** `via_git`: the project's files that came through its own merged pull requests, so they need no yes. */
  readonly counts: { readonly changes: number; readonly cannot_approve: number; readonly first_approval: number; readonly via_git: number };
  /** What Loomwright could not read. */
  readonly unreadable: readonly { readonly kind: string; readonly name: string; readonly why: string }[];
  readonly read_at: string;
  readonly took_ms: number;
}

/**
 * Why Studio has no reading: `timeout`; `too_large`; `failed` (the script gave no answer); `bad_answer` (an answer that
 * breaks the contract); `in_session` (Studio itself runs inside a Claude session, so Loomwright hid the lines and the
 * fingerprint); `no_loomwright`; `no_folder` (the project's folder can't be opened); `loomwright` (it said so itself).
 */
export type SetupReviewProblem = "timeout" | "too_large" | "failed" | "bad_answer" | "in_session" | "no_loomwright" | "no_folder" | "loomwright";

/** One line as Loomwright prints it. `masked`: `[start, end)` in Unicode code points (`Array.from(text)`), a hint only. */
export interface SetupLine {
  readonly text: string;
  readonly masked: readonly (readonly [number, number])[];
  readonly cut: boolean;
}

/** The lines of one change; null when Loomwright shows none (`not_shown` says why). */
export interface SetupLines {
  readonly added: readonly SetupLine[] | null;
  readonly removed: readonly SetupLine[] | null;
}

/** What one document says. `lines[i]` belongs to `review.changes[i]`. */
export type ParsedReview = Omit<SetupReview, "read_at" | "took_ms">;
export interface SetupReviewRead<R = ParsedReview> {
  readonly review: R;
  readonly lines: readonly SetupLines[];
  /** The repository's key. Loomwright keeps one approval of the tracked setup for every copy of a repository. */
  readonly repo_key?: string | null;
}

type Raw = Readonly<Record<string, unknown>>;

class BadAnswer extends Error {}
const must = (ok: boolean): void => {
  if (!ok) throw new BadAnswer();
};
const record = (v: unknown): Raw => {
  must(typeof v === "object" && v !== null && !Array.isArray(v));
  return v as Raw;
};
const list = (v: unknown): readonly unknown[] => {
  must(Array.isArray(v));
  return v as readonly unknown[];
};
const text = (v: unknown): string => {
  must(typeof v === "string");
  return v as string;
};
const textOrNull = (v: unknown): string | null => (v === null ? null : text(v));
const flag = (v: unknown): boolean => {
  must(typeof v === "boolean");
  return v as boolean;
};
const count = (v: unknown): number => {
  must(Number.isSafeInteger(v) && (v as number) >= 0);
  return v as number;
};

/** An answer with no reading in it. */
export function noReview(state: "unreadable" | "not_supported", reason: SetupReviewProblem | null): SetupReviewRead {
  return {
    review: { state, reason, review_id: null, can_approve: false, approved_file: null, changes: [], counts: { changes: 0, cannot_approve: 0, first_approval: 0, via_git: 0 }, unreadable: [] },
    lines: [],
  };
}

function lineOf(value: unknown): SetupLine {
  const raw = record(value);
  const masked = list(raw.masked).map((span): readonly [number, number] => {
    const pair = list(span);
    must(pair.length === 2);
    const [start, end] = [count(pair[0]), count(pair[1])];
    must(start < end);
    return [start, end];
  });
  return { text: text(raw.text), masked, cut: raw.cut === undefined ? false : flag(raw.cut) };
}

function changeOf(value: unknown): { readonly change: SetupChange; readonly lines: SetupLines } {
  const raw = record(value);
  must(raw.change === "new" || raw.change === "changed" || raw.change === "removed");
  const lines = (v: unknown): readonly SetupLine[] | null => (v === null ? null : list(v).map(lineOf));
  return {
    change: {
      kind: text(raw.kind),
      scope: text(raw.scope),
      name: text(raw.name),
      label: text(raw.label),
      change: raw.change as SetupChange["change"],
      refuses_run: flag(raw.refuses_run),
      cannot_approve: textOrNull(raw.cannot_approve),
      link: raw.entry === "symlink",
      not_shown: textOrNull(raw.not_shown),
      ...(raw.files === undefined ? {} : { files: count(raw.files) }),
      lines_added: count(raw.lines_added),
      lines_removed: count(raw.lines_removed),
      lines_omitted: count(raw.lines_omitted),
    },
    lines: { added: lines(raw.added), removed: lines(raw.removed) },
  };
}

/**
 * One finished `review --json`: its exit `code` and stdout. Exit 2 with nothing printed is Loomwright's usage answer to a
 * word it doesn't know, so that Loomwright has no review. Never throws.
 */
export function parseSetupReview(code: number | null, stdout: string): SetupReviewRead {
  if (stdout.trim() === "") return code === 2 ? noReview("not_supported", null) : noReview("unreadable", "failed");
  try {
    return readDocument(code, record(JSON.parse(stdout)));
  } catch {
    // A JSON error quotes the document, so nothing of it is kept.
    return noReview("unreadable", "bad_answer");
  }
}

function readDocument(code: number | null, doc: Raw): SetupReviewRead {
  must(doc.schema_version === 1);
  const status = doc.status;
  must(status === "none" || status === "changes" || status === "unreadable");
  must(code === (status === "unreadable" ? 1 : 0));
  const parsed = list(doc.changes).map(changeOf);
  const rawCounts = record(doc.counts);
  const counts = { changes: count(rawCounts.changes), cannot_approve: count(rawCounts.cannot_approve), first_approval: count(rawCounts.first_approval), via_git: rawCounts.via_git === undefined ? 0 : count(rawCounts.via_git) };
  must(counts.changes === parsed.length);
  const unreadable = list(doc.unreadable).map((v) => {
    const u = record(v);
    return { kind: text(u.kind), name: text(u.name), why: text(u.why) };
  });
  must((unreadable.length > 0) === (status === "unreadable"));
  const reviewId = textOrNull(doc.review_id);
  const canApprove = flag(doc.can_approve);
  const base = { approved_file: text(doc.approved_file), changes: parsed.map((p) => p.change), counts, unreadable };
  const lines = parsed.map((p) => p.lines);
  const repo_key = doc.repo_key === undefined ? null : textOrNull(doc.repo_key);
  if (status === "unreadable") return { review: { state: "unreadable", reason: "loomwright", review_id: null, can_approve: false, ...base }, lines };
  if (doc.lines === "in_session") return { review: { state: "unreadable", reason: "in_session", review_id: null, can_approve: false, ...base }, lines };
  must(doc.lines === "shown" && reviewId !== null && /^[0-9a-f]{64}$/.test(reviewId));
  must((parsed.length > 0) === (status === "changes"));
  return { review: { state: status as "none" | "changes", reason: null, review_id: reviewId, can_approve: canApprove, ...base }, lines, repo_key };
}

/** Why Loomwright approved nothing, in its own words (`docs/result-schemas/config-integrity.md`, "The approval document"). */
const REFUSALS = ["in_session", "claude_ancestor", "not_studio", "caller_unreadable", "review_moved", "file_moved", "busy", "source_unreadable", "approved_file_unreadable", "cli_unreadable", "no_repo_key", "tool_unavailable", "lock_unavailable", "write_failed", "failed"] as const;
/** `turned_off` is Studio's own: the check was turned off before this approval's turn came, so Loomwright wasn't asked (D334). */
export type SetupRefusal = (typeof REFUSALS)[number] | "turned_off";

/**
 * How one approve ended. `recorded`: Loomwright wrote it, or had it already; `left` counts what it can't approve as it
 * stands, and `repo` is the repository it was recorded for, with all its copies. `refused`: nothing was written. `unknown`: no answer that keeps its contract, so only a new read can tell.
 */
export type SetupApproval = { readonly outcome: "recorded"; readonly left: number; readonly repo?: string } | { readonly outcome: "refused"; readonly why: SetupRefusal } | { readonly outcome: "unknown" };

/** One finished `approve … --expect <reviewId>`: its exit `code` and stdout. Never throws. */
export function parseSetupApproval(code: number | null, stdout: string, reviewId: string): SetupApproval {
  try {
    const doc = record(JSON.parse(stdout));
    must(doc.schema_version === 1);
    const left = list(doc.cannot_approve).map((v) => text(record(v).name)).length;
    if (doc.status === "refused") {
      must(code === 1);
      return { outcome: "refused", why: REFUSALS.find((w) => w === doc.why) ?? "failed" };
    }
    must((doc.status === "approved" || doc.status === "unchanged") && code === 0 && doc.review_id === reviewId);
    return { outcome: "recorded", left, ...(typeof doc.repo_key === "string" ? { repo: doc.repo_key } : {}) };
  } catch {
    return { outcome: "unknown" };
  }
}

/** Why Loomwright left the approval as it is (D334). `not_offered` is Studio's own: the installed Loomwright has no such command. */
const REVOKE_REFUSALS = ["in_session", "claude_ancestor", "not_studio", "caller_unreadable", "approved_file_not_regular", "approved_file_unreadable", "busy", "lock_unavailable", "tool_unavailable", "move_failed", "failed"] as const;
export type SetupRevokeRefusal = (typeof REVOKE_REFUSALS)[number] | "not_offered";

/** How one `revoke` ended. `off`: nothing is approved any more, or nothing was. `unknown`: no answer that keeps its contract. */
export type SetupRevoke = { readonly outcome: "off" } | { readonly outcome: "refused"; readonly why: SetupRevokeRefusal } | { readonly outcome: "unknown" };

/** One finished `revoke --confirm`: its exit `code` and stdout. Never throws. */
export function parseSetupRevoke(code: number | null, stdout: string): SetupRevoke {
  try {
    const doc = record(JSON.parse(stdout));
    must(doc.schema_version === 1);
    if (doc.status === "refused") {
      must(code === 1);
      return { outcome: "refused", why: REVOKE_REFUSALS.find((w) => w === doc.why) ?? "failed" };
    }
    must((doc.status === "revoked" || doc.status === "nothing_to_revoke") && code === 0);
    return { outcome: "off" };
  } catch {
    return { outcome: "unknown" };
  }
}
