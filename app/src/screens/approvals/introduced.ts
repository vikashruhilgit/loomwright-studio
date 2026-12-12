// The "introduced by this PR" fact on an AUT-DISMISS card: which dismissed finding names a commit on the PR's own
// branch, as the kernel read it from GitHub when it recorded the lane question (`kernel/src/loomwright/dismiss-introduced.ts`,
// payload field `introduced_by_pr`). A fact only: the card picks no answer. The lines say what the Manager's wake says.
// The PR link is the lane's (Loomwright's) text and goes through `printable`; the SHAs are GitHub's, checked as hex.
import type { Approval } from "../../api/contract";
import { printable } from "./printable";

/** The payload field the kernel stores the fact in (`INTRODUCED_FIELD`, checked against the kernel's source in `kernel-mirror.test.ts`). */
export const INTRODUCED_FIELD = "introduced_by_pr";

/** GitHub lists at most this many of a PR's commits (the kernel's `GITHUB_PR_COMMITS_CAP`). */
export const GITHUB_PR_COMMITS_CAP = 250;

export type IntroducedFacts =
  | { readonly kind: "read"; readonly part: number; readonly pr: string; readonly commits: number; readonly findings: readonly { readonly finding: number | null; readonly commits: readonly string[] }[] }
  | { readonly kind: "unread"; readonly part: number; readonly pr: string | null; readonly reason: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The card's fact, or `undefined` when it has none or it does not read (never half-shown). */
export function introducedOf(a: Approval): IntroducedFacts | undefined {
  const p = a.payload;
  const f = isRecord(p) ? p[INTRODUCED_FIELD] : undefined;
  if (!isRecord(f) || typeof f.part !== "number" || !Number.isInteger(f.part) || f.part < 0) return undefined;
  if (f.kind === "unread") return typeof f.reason === "string" && (f.pr === null || typeof f.pr === "string") ? { kind: "unread", part: f.part, pr: f.pr, reason: f.reason } : undefined;
  if (f.kind !== "read" || typeof f.pr !== "string" || typeof f.commits !== "number" || !Array.isArray(f.findings)) return undefined;
  const findings: { finding: number | null; commits: string[] }[] = [];
  for (const x of f.findings) {
    if (!isRecord(x) || !(x.finding === null || (typeof x.finding === "number" && Number.isInteger(x.finding))) || !Array.isArray(x.commits)) return undefined;
    findings.push({ finding: x.finding as number | null, commits: x.commits.filter((c): c is string => typeof c === "string" && /^[0-9a-f]{40}$/.test(c)) });
  }
  return { kind: "read", part: f.part, pr: f.pr, commits: f.commits, findings };
}

/** The card's lines for `facts`: the kernel's `introducedLines`, word for word. */
export function introducedLines(facts: IntroducedFacts): string[] {
  if (facts.kind === "unread") return [`No "introduced by this PR" label: ${printable(facts.reason)}.`];
  const pr = printable(facts.pr);
  const capped = facts.commits >= GITHUB_PR_COMMITS_CAP ? ` GitHub lists at most ${GITHUB_PR_COMMITS_CAP} of a pull request's commits, so a finding naming an older one is not labelled.` : "";
  if (facts.findings.length === 0) return [`No dismissed finding names a commit on this PR (${pr}, ${facts.commits} commits read).${capped}`];
  return [
    ...facts.findings.map(
      (f) => `Introduced by this PR: ${f.finding === null ? "a dismissed finding" : `finding ${f.finding}`} names commit ${f.commits.map((c) => c.slice(0, 12)).join(", ")}, which is on the PR's own branch (${pr}).`,
    ),
    ...(capped === "" ? [] : [capped.trim()]),
  ];
}
