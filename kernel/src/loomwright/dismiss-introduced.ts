// A fact on Loomwright's AUT-DISMISS question: which dismissed finding names a commit on the PR's own branch.
//
// An AUT-DISMISS question lists the review findings a lane's drain dismissed and offers one fix-now round. Seen live on
// 2026-12-12 (card #143, lane L9 of run automate-2026-12-09-005520, vikashruhilgit/loomwright#1171): finding 2 read
// "prose_of() regression from 6352e3d0", 6352e3d0 is a commit on #1171's own branch (its heal commit), and the Manager
// answered "Fix none (follow-up all)". Nothing in the question said so. (Checked 2026-12-16: c66d4a37 on the same PR had
// already fixed that regression before the question, so the PR did not ship it; the Manager had not checked.)
//
// The kernel reads the PR's commits (`gh api repos/<o>/<r>/pulls/<n>/commits`, read-only) when it records the lane
// question, and matches every 7- to 40-hex token in each finding's quoted title against them (a prefix of a full SHA,
// case-insensitive). A match is labelled "introduced by this PR" on the card and in the Manager's wake. This is a fact,
// never a policy (invariant 1): the kernel picks no answer and changes no default; what to answer stays with the owner
// and the Manager's charter the owner wrote. The question text is untrusted data (invariant 3): it is only matched,
// never run, and stays in its own quoted place; the label names the PR's own SHA, read from GitHub, not the token.
// When the commit list can't be read, there is no label and the card says why in one line. Never a guess.
// D105 (`./dismiss-guard.ts`): a finding this fact flags is one no automatic answer may leave unfixed; the kernel holds
// such an answer for the owner. The kernel still picks no answer.

import type { GhRunner } from "./readiness.js";

/** The header of Loomwright's dismissed-findings question. */
export const DISMISS_HEADER = "AUT-DISMISS";

/** The payload field (on the lane card and its `lane_question_notified` event) that carries the fact. */
export const INTRODUCED_FIELD = "introduced_by_pr";

/**
 * GitHub lists at most this many of a PR's commits; a PR with this many may have older ones it leaves out. Read on
 * 2026-12-12 from GitHub's REST docs for `GET /repos/{owner}/{repo}/pulls/{pull_number}/commits`: "Lists a maximum of
 * 250 commits for a pull request" (docs.github.com/en/rest/pulls/pulls#list-commits-on-a-pull-request).
 */
export const GITHUB_PR_COMMITS_CAP = 250;

/** The shortest token read as a commit id. */
const MIN_SHA = 7;

/** One dismissed finding that names a commit on the PR: its number in the question (null when the list has no numbers), and the PR's matching SHAs. */
export interface IntroducedFinding {
  readonly finding: number | null;
  readonly commits: readonly string[];
}

/** What the kernel knows about the question's findings and the PR's commits. */
export type IntroducedFacts =
  | {
      readonly kind: "read";
      /** The question part (0-based) the facts are about. */
      readonly part: number;
      readonly pr: string;
      /** How many commits GitHub listed for the PR. */
      readonly commits: number;
      readonly findings: readonly IntroducedFinding[];
    }
  | { readonly kind: "unread"; readonly part: number; readonly pr: string | null; readonly reason: string };

/** One finding of the question: its number (null when the question numbers none) and its quoted title, without the draft name. */
export interface DismissedFinding {
  readonly finding: number | null;
  readonly title: string;
}

/**
 * The findings an AUT-DISMISS question lists, as Loomwright writes them: `1. "<title>" — draft <file>.md; 2. "…"`. The
 * numbers must run 1, 2, 3…; the draft name is cut off (it carries hex ids of its own). A question with no such list
 * reads as one finding with no number, its whole text. Pure.
 */
export function dismissedFindings(question: string): DismissedFinding[] {
  const marks: { n: number; start: number; body: number }[] = [];
  const re = /(?:^|[\s;:])(\d{1,3})\.\s+"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(question)) !== null) {
    const n = Number(m[1]);
    if (n !== marks.length + 1) continue;
    marks.push({ n, start: m.index, body: m.index + m[0].length });
  }
  if (marks.length === 0) return [{ finding: null, title: question }];
  return marks.map((mk, i) => {
    const end = i + 1 < marks.length ? (marks[i + 1] as { start: number }).start : question.length;
    const seg = question.slice(mk.body, end);
    // The title ends at the last closing quote before the draft name; with no draft name, at the last quote.
    const draft = seg.search(/"\s+[—–-]+\s+draft\s/);
    const close = draft >= 0 ? draft : seg.lastIndexOf('"');
    return { finding: mk.n, title: close >= 0 ? seg.slice(0, close) : seg };
  });
}

/** Every 7- to 40-hex token in `text` that stands alone (no letter or digit on either side), lower-cased, in order, once each. Pure. */
export function hexTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![0-9A-Za-z])[0-9A-Fa-f]{7,40}(?![0-9A-Za-z])/g)) {
    const t = m[0].toLowerCase();
    if (t.length >= MIN_SHA && !out.includes(t)) out.push(t);
  }
  return out;
}

/** The findings of `question` whose title names one of `prCommits` (full SHAs): a token that is a prefix of one, case-insensitive. Pure. */
export function introducedFindings(question: string, prCommits: readonly string[]): IntroducedFinding[] {
  const shas = prCommits.map((s) => s.toLowerCase()).filter((s) => /^[0-9a-f]{40}$/.test(s));
  const out: IntroducedFinding[] = [];
  for (const f of dismissedFindings(question)) {
    const commits: string[] = [];
    for (const t of hexTokens(f.title)) for (const s of shas) if (s.startsWith(t) && !commits.includes(s)) commits.push(s);
    if (commits.length > 0) out.push({ finding: f.finding, commits });
  }
  return out;
}

/** The index of the first part of a question whose header is AUT-DISMISS, or -1. Pure. */
export function dismissPartOf(parts: readonly { readonly header: string | null }[]): number {
  return parts.findIndex((p) => p.header === DISMISS_HEADER);
}

/** A GitHub pull request URL's owner, repo and number, or `undefined`. Pure. */
export function githubPrOf(pr: string): { readonly owner: string; readonly repo: string; readonly number: number } | undefined {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})\/pull\/(\d{1,9})(?:[/?#].*)?$/.exec(pr.trim());
  if (m === null) return undefined;
  return { owner: m[1] as string, repo: m[2] as string, number: Number(m[3]) };
}

/** Reads a PR's commit SHAs; rejects when it can't. */
export type PrCommitsReader = (pr: { readonly owner: string; readonly repo: string; readonly number: number }) => Promise<readonly string[]>;

const PR_COMMITS_TIMEOUT_MS = 20_000;

/** The real reader: `gh api repos/<o>/<r>/pulls/<n>/commits --paginate --jq '.[].sha'` (read-only), with `env`. */
export function ghPrCommits(gh: GhRunner, cwd: string, env: NodeJS.ProcessEnv): PrCommitsReader {
  return async ({ owner, repo, number }) => {
    const out = await gh(["api", `repos/${owner}/${repo}/pulls/${String(number)}/commits`, "--paginate", "--jq", ".[].sha"], cwd, env, PR_COMMITS_TIMEOUT_MS);
    const shas = out.split("\n").map((l) => l.trim()).filter((l) => l !== "");
    if (shas.length === 0 || !shas.every((s) => /^[0-9a-f]{40}$/i.test(s))) throw new Error("gh listed no commit ids");
    return shas;
  };
}

/** One line, bounded, for a reason built from an error. */
function reasonOf(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return (msg.split("\n").find((l) => l.trim() !== "") ?? "unreadable").trim().slice(0, 200);
}

/**
 * The facts for part `part` of a question (its text `question`) on the PR the lane reports (`pr`, `null` when it reports
 * none, `undefined` with `prUnread` when its status could not be read). Never throws: anything it can't read is `unread`
 * with the reason.
 */
export async function introducedFacts(
  question: string,
  part: number,
  pr: string | null,
  read: PrCommitsReader,
  prUnread?: string,
): Promise<IntroducedFacts> {
  if (prUnread !== undefined) return { kind: "unread", part, pr: null, reason: `the lane's status could not be read (${prUnread.slice(0, 200)})` };
  if (pr === null) return { kind: "unread", part, pr: null, reason: "the lane reports no pull request yet" };
  const gh = githubPrOf(pr);
  // The lane's text is Loomwright's and untrusted (invariant 3): nothing of it is kept. A PR that doesn't read is stored
  // as `null`, and one that does is rebuilt from its matched owner, repo and number, so the line the Manager's wake shows
  // outside its fence holds only characters the kernel wrote.
  if (gh === undefined) return { kind: "unread", part, pr: null, reason: "the lane's pull request is not a GitHub pull request URL" };
  const url = `https://github.com/${gh.owner}/${gh.repo}/pull/${String(gh.number)}`;
  let commits: readonly string[];
  try {
    commits = await read(gh);
  } catch (err) {
    return { kind: "unread", part, pr: url, reason: `the pull request's commit list could not be read from GitHub (${reasonOf(err)})` };
  }
  return { kind: "read", part, pr: url, commits: commits.length, findings: introducedFindings(question, commits) };
}

/** `facts` from a stored payload field, or `undefined` when it does not read. Pure. */
export function introducedFactsOf(v: unknown): IntroducedFacts | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const f = v as Record<string, unknown>;
  if (typeof f.part !== "number" || !Number.isInteger(f.part) || f.part < 0) return undefined;
  if (f.kind === "unread" && typeof f.reason === "string" && (f.pr === null || typeof f.pr === "string")) return { kind: "unread", part: f.part, pr: f.pr, reason: f.reason };
  if (f.kind !== "read" || typeof f.pr !== "string" || typeof f.commits !== "number" || !Array.isArray(f.findings)) return undefined;
  const findings: IntroducedFinding[] = [];
  for (const x of f.findings) {
    if (typeof x !== "object" || x === null) return undefined;
    const r = x as Record<string, unknown>;
    if (!(r.finding === null || (typeof r.finding === "number" && Number.isInteger(r.finding))) || !Array.isArray(r.commits)) return undefined;
    const commits = r.commits.filter((c): c is string => typeof c === "string" && /^[0-9a-f]{40}$/.test(c));
    findings.push({ finding: r.finding as number | null, commits });
  }
  return { kind: "read", part: f.part, pr: f.pr, commits: f.commits, findings };
}

/** The label lines for `facts`, as the Manager's wake shows them (the app's card says the same). Pure. */
export function introducedLines(facts: IntroducedFacts): string[] {
  if (facts.kind === "unread") return [`No "introduced by this PR" label: ${facts.reason}.`];
  const capped = facts.commits >= GITHUB_PR_COMMITS_CAP ? ` GitHub lists at most ${GITHUB_PR_COMMITS_CAP} of a pull request's commits, so a finding naming an older one is not labelled.` : "";
  if (facts.findings.length === 0) return [`No dismissed finding names a commit on this PR (${facts.pr}, ${facts.commits} commits read).${capped}`];
  return [
    ...facts.findings.map(
      (f) => `Introduced by this PR: ${f.finding === null ? "a dismissed finding" : `finding ${f.finding}`} names commit ${f.commits.map((c) => c.slice(0, 12)).join(", ")}, which is on the PR's own branch (${facts.pr}).`,
    ),
    ...(capped === "" ? [] : [capped.trim()]),
  ];
}
