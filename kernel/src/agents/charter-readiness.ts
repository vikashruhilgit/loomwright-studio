// The charter readiness check (phase 8 item 18b): before a held charter create
// or update reaches the owner, the kernel checks that every duty names jobs the
// charter grants, and that every granted job's prerequisites (a copy of a repo
// to work in, a connector grant) exist. The result is shown first on the
// approval's display, in plain words (`ReadinessResult.lines`), and told to
// Wright as the fix to propose (`agentNote`, appended by the gate to the held
// reason); the kernel's apply names what was still open in its applied
// sentence (`openFlagsSentence`), as the owner's choice to proceed.
//
// Inputs, and nothing else (invariant 3): the charter's own `duties[].jobs` and
// `tool_policy.allowedTools`, its `workspaces`, the connectors it proposes (a
// create) or the member's stored grant (an update), the kernel's tool catalogue,
// each workspace's git config (read through `../automate/checkout.ts`'s one
// remote parse) and, for a ticket duty (phase 8 item 21b), the tracker view the
// caller read (`TrackerEnv`: is the tracker connected, which listed tools mean
// "read tickets") and the tools the owner ticked on the held card (`ownerGrant`).
// A duty's text is shown, never read for a job: text that looks like a job id or
// a JSON entry adds nothing.
//
// Mechanism only (invariant 1): which jobs a duty needs is Wright's draft and
// the owner's decision; this only compares lists and reads files. It never
// holds or refuses anything but a bare-string duty in Wright's own create
// (`wrightDutyRefusal`); every other finding is shown, and the owner decides.
//
// The `studio` CLI loads this module (through `./charter-tools.ts`), so it
// imports only `node:os`, the CLI-safe catalogue and its needs resolver
// (`../features/job-needs.js`), the leaf modules
// `../protected-paths.js`, `./settings.js` and `../automate/checkout.js`, the
// surplus check `./charter-surplus.js` (which imports this module back only as
// a type), and this feature's charter types: never the Agent SDK, the session
// manager or `kernel.ts`.
import { homedir } from "node:os";
import { readWorkspaceRepos } from "../automate/checkout.js";
import {
  CONNECTOR_LABELS,
  KERNEL_TOOL_PREFIX,
  TOOL_JOBS,
  andList,
  connectorAccessText,
  connectorNeeds,
  holdsConnector,
  jobGranted,
  jobLackingTools,
  jobNeedsTicketSource,
  jobNeedsWorkspace,
} from "../features/catalogue.js";
import type { ConnectorNeed, ToolCatalogue, ToolJob } from "../features/catalogue.js";
import { jobNeedsGaps, resolveJobNeeds } from "../features/job-needs.js";
import type { NeedsGap } from "../features/job-needs.js";
import type { ConnectorKind } from "../integrations/types.js";
import type { TrackerKind } from "../integrations/mcp/rows.js";
import { PROTECTED_FOLDER_WHY, isInsidePath, isProtectedPath, protectedLocationsText, protectsFolders } from "../protected-paths.js";
import type { Charter, DutyEntry, TicketSource } from "./charter-files.js";
import { charterSurplus } from "./charter-surplus.js";
import { parseConnectorsGrant } from "./settings.js";
import type { McpGrantKind } from "./settings.js";

// ---- The display format ------------------------------------------------------------
//
// The readiness block, right after a display's first line (a create's head line,
// an update's head line):
//
//     readiness: checked by the kernel before you see it     READINESS_HEADING (starts READINESS_HEADING_PREFIX)
//       covered: duty <n> <how>: <duty excerpt>               READINESS_COVERED_PREFIX
//       flagged: duty <n> <why>: <duty excerpt>               READINESS_FLAG_PREFIX
//       ready: <prerequisite> for <job labels>: <what it has>  READINESS_READY_PREFIX
//       flagged: <prerequisite> for <job labels>: <missing>    READINESS_FLAG_PREFIX
//       flagged: permission to <plain words> for <job label>: <why>   READINESS_FLAG_PREFIX
//       flagged: <job label> needs to <plain words>; the charter's never list forbids it   (25g, at most one per job)
//       covered: <job labels>: Studio runs <the fix and the merge> for this member   (D45, at most one)
//       flagged: permission to <plain words>: this charter holds a permission no crew member needs (…)   (AC7, at most one)
//       ready | flagged: duty <n>: <member> can read <tracker> tickets, or can't read them yet: <why>
//                        (item 21b: one per ticket duty), or: duty <n> doesn't say which tracker it reads
//       not checked: <duty n, or prerequisite …>: <why not>    READINESS_NOT_CHECKED_PREFIX
//
// A duty is quoted by an excerpt of its text (`dutyExcerpt`: the whole text when
// it is at most `READINESS_DUTY_EXCERPT_MAX` characters, else its leading words
// and one `…`), so a charter with many long duties still fits the head the
// owner must see whole; the full text is in the display's `role.md`. The duty
// number keeps two duties whose excerpts look alike apart.
//
// One line per duty, in charter order, then one line per prerequisite the
// granted jobs need, naming those jobs in `TOOL_JOBS` order: a copy of a repo
// (every granted code job), then each connector's access at each level its
// jobs need (`GitHub access`, `GitHub write access`), then one line per granted
// job and kind of permission it lacks beyond its kernel tools (Claude tools and
// shell commands: `permission to run skills for Triage PR comments`; item 20c,
// declared on the job and on the Loomwright commands it reaches, resolved by
// `../features/job-needs.ts`), in plain words only: a raw tool name or shell
// prefix is shown on the display's `enforced:` line, never on a readiness line.
// Each such job's permission lines are followed by at most one never line
// (item 25g): when its kernel-launched run's policy admits outward actions the
// charter's `never` list forbids (the run inherits the list, D45), one line
// names them all (`Hand tickets to /automate needs to push with git and open a
// PR; the charter's never list forbids it`), and every duty naming that job is
// flagged not covered; never a raw category, tool or policy constant.
// Then one covered line for the granted jobs whose Loomwright route the kernel
// starts itself (`Studio runs the fix and the merge for this member`, D45), and
// one flagged line for a `Skill`, `Agent` or Loomwright shell prefix the
// charter holds and no granted job needs (`./charter-surplus.ts`, AC7).
// A job with no prerequisite has no line. So the block grows with the duties
// and the granted jobs, never with the number of granted tools or `never`
// entries (at most one repo line, two per connector, two permission lines and
// one never line per job, one covered route line and one surplus line). Every line starts with exactly one of these prefixes; a duty's
// text is always last on its line, after the kernel's own words, so it can't
// pose as a status.

/** The block's first line starts with this. */
export const READINESS_HEADING_PREFIX = "readiness: ";
/** The block's first line, always the same (the lines below say what was found), so its length never varies. */
export const READINESS_HEADING = "readiness: checked by the kernel before you see it";
/** A duty whose every job the charter grants (or that needs no kernel tool). */
export const READINESS_COVERED_PREFIX = "  covered: ";
/** A job prerequisite that exists. */
export const READINESS_READY_PREFIX = "  ready: ";
/** A finding the owner should see before approving: a duty not covered, a job missing a prerequisite. */
export const READINESS_FLAG_PREFIX = "  flagged: ";
/** A check that could not run (a read failed, the catalogue is unavailable): never "ready". */
export const READINESS_NOT_CHECKED_PREFIX = "  not checked: ";

/** Each line's status, by its prefix. */
export type ReadinessStatus = "covered" | "ready" | "flagged" | "not_checked";

const PREFIXES: Readonly<Record<ReadinessStatus, string>> = Object.freeze({
  covered: READINESS_COVERED_PREFIX,
  ready: READINESS_READY_PREFIX,
  flagged: READINESS_FLAG_PREFIX,
  not_checked: READINESS_NOT_CHECKED_PREFIX,
});

/**
 * What a finding is about: a duty, the code jobs' copy of a repo, the jobs'
 * connector access, a granted job's Claude tool or shell permission
 * (`permission`), a ticket duty's tracker (`tracker`: its source and whether the
 * member can read it), or every job (no catalogue).
 */
export type ReadinessSubject = "duty" | "workspace" | "connector" | "permission" | "tracker" | "jobs";

/**
 * Whether a ticket duty's member can read its tracker's tickets (a closed list, mirrored as
 * `TrackerAccess.status` in `app/src/api/contract.ts`): `granted`; `no_access` (the tracker is connected
 * and the member lacks the read access, wholly or in part); `not_connected` (an MCP tracker the owner has not
 * connected on Integrations); `no_source` (the duty does not say which tracker it reads).
 */
export const TRACKER_STATUSES = Object.freeze(["granted", "no_access", "not_connected", "no_source"] as const);

/** One of `TRACKER_STATUSES`. */
export type TrackerStatus = (typeof TRACKER_STATUSES)[number];

/** What a `tracker` finding says, apart from its display line: the answer `GET /agents/:id`'s `tracker_access` gives per ticket duty. */
export interface TrackerFinding {
  /** The duty's full text (its `text`; a duty's text is shown, never read for a job). */
  readonly duty: string;
  /** The tracker the duty states; `null` when it states none (`no_source`). */
  readonly source: TicketSource | null;
  readonly status: TrackerStatus;
  /** The finding as one sentence, in plain words (no prefix): `Ticket Runner can't read ClickUp tickets yet: it has no ClickUp access`. */
  readonly sentence: string;
}

/** One finding: its display line, and a short form (no duty text) for Wright's note and the applied sentence. */
export interface ReadinessItem {
  readonly subject: ReadinessSubject;
  readonly status: ReadinessStatus;
  readonly line: string;
  readonly brief: string;
  /** The jobs a `workspace`, `connector` or `permission` finding is about, in `TOOL_JOBS` order. */
  readonly jobs?: readonly ToolJob[];
  /** A `tracker` finding's answer, when the check could say one (a grant it could not read is `not_checked` and has none). */
  readonly tracker?: TrackerFinding;
}

/** What the check found. */
export interface ReadinessResult {
  /** The heading, then one line per item, in order. */
  readonly lines: readonly string[];
  readonly items: readonly ReadinessItem[];
  /** The items still open: flagged or not checked, in order. */
  readonly open: readonly ReadinessItem[];
  /** What Wright is told after the held reason: the flags and the fix to propose. Absent when nothing is open. */
  readonly agentNote?: string;
}

/**
 * The connector grant the member would have:
 *
 * - `proposed`: a create's `charter.connectors` (each kind at its read level:
 *   a write level is only ever the owner's, set in Team);
 * - `stored`: an update's settings file `connectors` value as stored (absent:
 *   `undefined`), read with `parseConnectorsGrant`, the reader's own parse;
 * - `unread`: the grant could not be read (`reason`): its checks did not run.
 */
export type ReadinessGrant =
  | { readonly kind: "proposed"; readonly connectors: readonly ConnectorKind[] }
  | { readonly kind: "stored"; readonly raw: unknown }
  | { readonly kind: "unread"; readonly reason: string };

export interface ReadinessInput {
  /** `create` or `update`: only the wording of the fix Wright is told differs. */
  readonly action: "create" | "update";
  /** The parsed charter (for an update, the merged result: the member's stored duties and the new settings). */
  readonly charter: Charter;
  /** The kernel's tool catalogue; undefined when unavailable (then no job is guessed). */
  readonly catalogue: ToolCatalogue | undefined;
  readonly grant: ReadinessGrant;
  /** The data dir: a workspace may not be it, inside it or hold it. */
  readonly dataDir: string;
  /** The home dir the protected folders are under (default `os.homedir()`); a seam for tests. */
  readonly homeDir?: string;
  /**
   * The MCP trackers as the caller read them from the store (`trackerEnvOf` in `./charter-tools.ts`); this module
   * never reads the store. Absent: no tracker is connected (fail closed), so a ClickUp or Jira ticket duty is flagged
   * `not_connected` rather than guessed ready.
   */
  readonly trackers?: TrackerEnv;
  /** The tools the owner ticked on the held card, applied with this decision: counted as held (never drafted by Wright). */
  readonly ownerGrant?: OwnerMcpGrant;
}

/** One MCP tracker as the readiness check needs it: is its connection in use, and which of its listed tools mean "read tickets". */
export interface TrackerConnectionState {
  readonly connected: boolean;
  /** The connection's listed tools of the "read tickets" capability (`TRACKER_READ_CAPABILITY`), in the capability's order; empty when none is listed. */
  readonly readTools: readonly string[];
}

/** Every MCP tracker's state, by kind. */
export type TrackerEnv = Readonly<Record<TrackerKind, TrackerConnectionState>>;

/** No MCP tracker connected: what an absent `ReadinessInput.trackers` means. */
export const NO_TRACKERS: TrackerEnv = Object.freeze({
  jira: Object.freeze({ connected: false, readTools: Object.freeze([]) }),
  clickup: Object.freeze({ connected: false, readTools: Object.freeze([]) }),
});

/** An MCP tracker's tools the owner grants with an approval (`owner_grant` on approve): the connection's own tool names. */
export interface OwnerMcpGrant {
  readonly kind: McpGrantKind;
  readonly tools: readonly string[];
}

// ---- The plain words ------------------------------------------------------------------

/** `text` on one line: every run of whitespace as one space (every value here is already one line; defence in depth). */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The most characters a readiness line quotes of a duty's text, the cut mark included (`dutyExcerpt`). */
export const READINESS_DUTY_EXCERPT_MAX = 72;

/** The kernel's cut mark (as `clip` in `../loop/internal.ts`, not imported: this module stays CLI-safe). */
const CUT_MARK = "…";

/**
 * A duty's text as its readiness line quotes it: on one line, whole when it is
 * at most `READINESS_DUTY_EXCERPT_MAX` characters; else its leading words, cut
 * at a space, then one `CUT_MARK`, at most `READINESS_DUTY_EXCERPT_MAX` in all.
 * A first word longer than that is the one case cut inside a word (never inside
 * a surrogate pair), still with one `CUT_MARK`.
 */
export function dutyExcerpt(text: string): string {
  const whole = oneLine(text);
  if (whole.length <= READINESS_DUTY_EXCERPT_MAX) return whole;
  // The first MAX characters: a space among them ends the last whole word that leaves room for the mark.
  const head = whole.slice(0, READINESS_DUTY_EXCERPT_MAX);
  const space = head.lastIndexOf(" ");
  let words = space > 0 ? whole.slice(0, space) : whole.slice(0, READINESS_DUTY_EXCERPT_MAX - 1);
  if (/[\uD800-\uDBFF]$/.test(words)) words = words.slice(0, -1);
  return `${words}${CUT_MARK}`;
}

function item(subject: ReadinessSubject, status: ReadinessStatus, text: string, brief: string, jobs?: readonly ToolJob[]): ReadinessItem {
  return { subject, status, line: `${PREFIXES[status]}${oneLine(text)}`, brief: oneLine(brief), ...(jobs === undefined ? {} : { jobs }) };
}

/** The jobs' labels as `a, b and c`. */
function labels(jobs: readonly ToolJob[]): string {
  return andList(jobs.map((j) => TOOL_JOBS[j]));
}

// ---- The duties ------------------------------------------------------------------------

interface DutyFindings {
  readonly items: ReadinessItem[];
  /** The jobs uncovered duty entries name that the charter does not grant, in `TOOL_JOBS` order. */
  readonly missingJobs: ToolJob[];
  readonly legacy: boolean;
}

/**
 * `defeated`: the jobs whose kernel-launched run needs an outward action the
 * charter's `never` list forbids (`neverConflicts`). A duty naming one that the
 * charter grants is flagged not covered, as one naming an ungranted job is.
 */
function dutyFindings(charter: Charter, catalogue: ToolCatalogue | undefined, allowed: ReadonlySet<string>, defeated: ReadonlyMap<ToolJob, readonly NeedsGap[]>): DutyFindings {
  const items: ReadinessItem[] = [];
  const missing = new Set<ToolJob>();
  let legacy = false;
  for (const [i, duty] of charter.duties.entries()) {
    const n = `duty ${i + 1}`;
    // The duty's excerpt, never its whole text past READINESS_DUTY_EXCERPT_MAX (the full text is in role.md).
    const text = dutyExcerpt(typeof duty === "string" ? duty : duty.text);
    if (typeof duty === "string") {
      // Design decision 6: a duty written before duties named their jobs is flagged, never covered.
      legacy = true;
      items.push(item("duty", "flagged", `${n} names no job (written before duties named their jobs): ${text}`, `${n} names no job`));
      continue;
    }
    if (duty.jobs.length === 0) {
      items.push(item("duty", "covered", `${n} with no tool (it needs no kernel tool): ${text}`, `${n} needs no tool`));
      continue;
    }
    if (catalogue === undefined) {
      items.push(item("duty", "not_checked", `${n} (the kernel's tool catalogue is unavailable): ${text}`, `${n} was not checked (no tool catalogue)`));
      continue;
    }
    const lacking = duty.jobs.filter((job) => !jobGranted(catalogue, job, allowed));
    const forbidden = duty.jobs.filter((job) => !lacking.includes(job) && defeated.has(job));
    for (const job of lacking) missing.add(job);
    items.push(dutyJobsItem(n, duty.jobs, lacking, forbidden, text));
  }
  const missingJobs = (Object.keys(TOOL_JOBS) as ToolJob[]).filter((j) => missing.has(j));
  return { items, missingJobs, legacy };
}

/**
 * The line of duty `n` (`duty <k>`) naming `jobs`, quoted by `text` (its
 * excerpt): covered when no job is `lacking` (not granted) or `forbidden`
 * (granted, and defeated by the never list), else not covered naming why. The
 * one place a job-naming duty line is worded, so `readinessFloorLines`' shortest
 * forms are the real lines' own text.
 */
function dutyJobsItem(n: string, jobs: readonly ToolJob[], lacking: readonly ToolJob[], forbidden: readonly ToolJob[], text: string): ReadinessItem {
  if (lacking.length === 0 && forbidden.length === 0) return item("duty", "covered", `${n} by ${labels(jobs)}: ${text}`, `${n} is covered`);
  const needs = labels(lacking);
  // Job labels only, never the forbidden actions (the job's never line names them): a duty line stays bounded.
  const neverWhy = `the charter's never list forbids what ${labels(forbidden)} ${forbidden.length === 1 ? "needs" : "need"}`;
  const why = [...(lacking.length > 0 ? [`needs ${needs}, which this charter does not grant`] : []), ...(forbidden.length > 0 ? [neverWhy] : [])].join("; ");
  const brief = [...(lacking.length > 0 ? [`needs ${needs}`] : []), ...(forbidden.length > 0 ? [neverWhy] : [])].join("; ");
  return item("duty", "flagged", `${n} not covered (${why}): ${text}`, `${n} is not covered (${brief})`);
}

// ---- The workspaces --------------------------------------------------------------------

/** What one workspace is to a code job. */
type WorkspaceFinding =
  | { readonly path: string; readonly kind: "usable"; readonly repos: readonly string[] }
  | { readonly path: string; readonly kind: "unusable"; readonly detail: string }
  | { readonly path: string; readonly kind: "unreadable"; readonly detail: string };

/** Each workspace, read once: usable (a git checkout with a GitHub remote, outside the protected folders and the data dir), unusable (why), or unreadable (why). */
function workspaceFindings(workspaces: readonly string[], dataDir: string, homeDir: string): WorkspaceFinding[] {
  return workspaces.map((path): WorkspaceFinding => {
    try {
      if (isProtectedPath(path, homeDir)) {
        return { path, kind: "unusable", detail: `${path} can't be used: it is inside a macOS-protected folder (${protectedLocationsText()}), and ${PROTECTED_FOLDER_WHY}` };
      }
      if (isInsidePath(path, dataDir) || isInsidePath(dataDir, path)) return { path, kind: "unusable", detail: `${path} can't be used: it is the kernel's data dir, inside it or holds it` };
      const read = readWorkspaceRepos(path);
      if (read.kind === "unreadable") return { path, kind: "unreadable", detail: `${path}: ${read.detail}` };
      if (read.kind === "not_checkout") return { path, kind: "unusable", detail: `${path}: ${read.detail}` };
      if (read.repos.length === 0) return { path, kind: "unusable", detail: `${path} has no GitHub remote` };
      return { path, kind: "usable", repos: [...new Set(read.repos)] };
    } catch (err) {
      return { path, kind: "unreadable", detail: `${path} can't be read (${err instanceof Error ? err.message : String(err)})` };
    }
  });
}

/** What the repo line names: the prerequisite and the jobs needing it. */
function repoSubject(jobs: readonly ToolJob[]): string {
  return `copy of a repo for ${labels(jobs)}`;
}

/** The code jobs' one workspace line: ready (the repos found and where), flagged (no copy of a repo) or not checked (a read failed). */
function workspaceItem(jobs: readonly ToolJob[], found: readonly WorkspaceFinding[]): ReadinessItem {
  const subject = repoSubject(jobs);
  const usable = found.filter((f): f is Extract<WorkspaceFinding, { kind: "usable" }> => f.kind === "usable");
  if (usable.length > 0) {
    return item("workspace", "ready", `${subject}: works in ${usable.map((f) => `${f.repos.join(", ")} at ${f.path}`).join("; ")}`, `${subject}: has one`, jobs);
  }
  const details = found.map((f) => (f.kind === "usable" ? "" : f.detail)).join("; ");
  if (found.some((f) => f.kind === "unreadable")) {
    return item("workspace", "not_checked", `${subject}: can't tell whether it has one (${details})`, `${subject}: not checked (a workspace can't be read)`, jobs);
  }
  const why = found.length === 0 ? " (no workspace is listed)" : `: ${details}`;
  return item("workspace", "flagged", `${subject}: it has no copy of a repo to work in${why}`, `no copy of a repo to work in (for ${labels(jobs)})`, jobs);
}

/**
 * The shortest the code jobs' workspace line can be, for any workspaces: its
 * ready form with the shortest repo (`a/b`) at the shortest path (`/`). Every
 * real line for `jobs` (ready, flagged or not checked) is at least this long.
 */
function shortestWorkspaceLine(jobs: readonly ToolJob[]): string {
  return `${READINESS_READY_PREFIX}${repoSubject(jobs)}: works in a/b at /`;
}

// ---- The connectors --------------------------------------------------------------------

/** What the member holds: whether a need is met (`holdsConnector`, the catalogue's one rule) and which MCP tools it holds, or why that can't be told. */
type GrantView =
  | { readonly holds: (need: Pick<ConnectorNeed, "kind" | "write">) => boolean; readonly source: string; readonly mcp: (kind: McpGrantKind) => readonly string[] }
  | { readonly unread: string };

function grantView(grant: ReadinessGrant, ownerGrant?: OwnerMcpGrant): GrantView {
  if (grant.kind === "unread") return { unread: grant.reason };
  // The tools the owner ticked with this approval count as held (a create's proposal and a stored grant alike).
  const withOwner = (kind: McpGrantKind, held: readonly string[]): readonly string[] =>
    ownerGrant?.kind === kind ? [...new Set([...held, ...ownerGrant.tools])] : held;
  if (grant.kind === "proposed") {
    // A create's proposal is a read grant; the write level is only ever set by the owner, in Team.
    return { holds: (need) => holdsConnector({ connectors: grant.connectors, githubWrite: false }, need), source: "proposed in this charter", mcp: (kind) => withOwner(kind, []) };
  }
  if (grant.raw === undefined || grant.raw === null) return { holds: () => false, source: "granted", mcp: (kind) => withOwner(kind, []) };
  const read = parseConnectorsGrant(grant.raw);
  if (!read.ok) return { unread: `the member's connectors grant can't be read: ${read.message}` };
  const g = read.grant;
  return { holds: (need) => holdsConnector(g, need), source: "granted", mcp: (kind) => withOwner(kind, g.mcp[kind] ?? []) };
}

/** One connector access line: the access (`GitHub write access`) and the jobs whose granted tools need it. */
function connectorItem(need: ConnectorNeed, jobs: readonly ToolJob[], view: GrantView): ReadinessItem {
  const subject = `${connectorAccessText(need)} for ${labels(jobs)}`;
  if ("unread" in view) return item("connector", "not_checked", `${subject}: not checked (${view.unread})`, `${subject}: not checked`, jobs);
  if (view.holds(need)) return item("connector", "ready", `${subject}: ${view.source}`, `${subject}: ${view.source}`, jobs);
  return item("connector", "flagged", `${subject}: only you can grant it (Team, in the member's inspector)`, `${subject}: the owner's step in Team`, jobs);
}

// ---- The permissions ---------------------------------------------------------------------

/** What a granted job's missing permissions come to: the plain-words lines, and what Wright may propose for them. */
interface PermissionFindings {
  readonly items: readonly ReadinessItem[];
  /** The raw Claude tools a charter change can close (for Wright's note only, never a readiness line). */
  readonly fixTools: readonly string[];
  readonly fixPrefixes: readonly string[];
  /** A connector grant the job or its command declares and the member lacks: the owner's step. */
  readonly ownerGrant: boolean;
  /** The charter holds a permission no crew member needs (`charterSurplus`). */
  readonly surplus: boolean;
  /** A granted job's run needs an outward action the charter's `never` list forbids: the owner's decision. */
  readonly neverConflict: boolean;
}

/**
 * Each job whose kernel-launched run needs an outward action `never` forbids,
 * with those `"never"` gaps (`jobNeedsGaps`, the one comparison fit shares), in
 * `TOOL_JOBS` order. Empty for an empty `never`.
 */
function neverConflicts(catalogue: ToolCatalogue, charter: Charter): ReadonlyMap<ToolJob, readonly NeedsGap[]> {
  const conflicts = new Map<ToolJob, readonly NeedsGap[]>();
  const { allowedTools, allowedBashPrefixes, never } = charter.tool_policy;
  if (never.length === 0) return conflicts;
  for (const job of Object.keys(TOOL_JOBS) as ToolJob[]) {
    const gaps = jobNeedsGaps(resolveJobNeeds(job, catalogue), { allowedTools, allowedBashPrefixes, never }).filter((g) => g.kind === "never");
    if (gaps.length > 0) conflicts.set(job, gaps);
  }
  return conflicts;
}

/** The start of a never line's reason: the line ends `<job label> needs to <actions>; ` + this. */
export const NEVER_FORBIDS = "the charter's never list forbids it";

/** A job's one never line (item 25g): every forbidden action its run needs, in plain words, on one line. */
function neverItem(job: ToolJob, gaps: readonly NeedsGap[]): ReadinessItem {
  const needs = `${TOOL_JOBS[job]} needs to ${andList(gaps.map((g) => g.label))}`;
  return item("permission", "flagged", `${needs}; ${NEVER_FORBIDS}`, `${needs}, which the charter's never list forbids`, [job]);
}

/** The kinds of missing permission that get one line per job, in line order. */
const PERMISSION_KINDS = ["claude_tool", "bash_prefix"] as const;

/**
 * The plain words for a Loomwright route the kernel starts for a crew member
 * (D45), as the card names it: `Studio runs the fix and the merge for this
 * member`. Only the two routes a crew session used to run itself are named;
 * the ticket run's job never had a permission line (D44), so it gets none.
 */
const STUDIO_RUNS_WORDS: Readonly<Record<string, string>> = Object.freeze({
  "/loomwright:review-pr": "the fix",
  "/loomwright:automate --merge-parked": "the merge",
});

/** The start of the covered line for the routes the kernel starts for this member (AC6). */
export const STUDIO_RUNS = "Studio runs";

/**
 * The covered line for the granted jobs whose Loomwright route the kernel
 * starts itself (AC6): `Triage PR comments and Ask for a merge: Studio runs
 * the fix and the merge for this member`, or none. Plain words only: never a
 * kernel tool, a policy constant or a command's name.
 */
function studioRunsItem(catalogue: ToolCatalogue, jobs: readonly ToolJob[]): ReadinessItem | undefined {
  const routed: ToolJob[] = [];
  const words: string[] = [];
  for (const job of jobs) {
    const kernel = resolveJobNeeds(job, catalogue).commands.filter((c) => c.launch === "kernel" && STUDIO_RUNS_WORDS[c.invocation] !== undefined);
    if (kernel.length === 0) continue;
    routed.push(job);
    for (const c of kernel) if (!words.includes(STUDIO_RUNS_WORDS[c.invocation] as string)) words.push(STUDIO_RUNS_WORDS[c.invocation] as string);
  }
  if (routed.length === 0) return undefined;
  const runs = `${STUDIO_RUNS} ${andList(words)} for this member`;
  return item("permission", "covered", `${labels(routed)}: ${runs}`, runs, routed);
}

/**
 * One permission line per granted job and kind (Claude tools, shell commands):
 * `permission to run skills and start helper agents for Triage PR comments:
 * ...`, from `jobNeedsGaps`, the one comparison fit shares. A connector need
 * the job or a command declares beyond its tools' own (those have their
 * connector lines) is a line of its own, in the connector's words. Then the
 * covered line for the routes the kernel starts for the member
 * (`studioRunsItem`), and the flagged line for what the charter holds that no
 * crew member needs (`charterSurplus`). A job in `defeated` gets one never
 * line after its permission lines (`neverItem`). Plain words only.
 */
function permissionFindings(
  catalogue: ToolCatalogue,
  jobs: readonly ToolJob[],
  charter: Charter,
  view: GrantView,
  toolNeeds: readonly { readonly need: ConnectorNeed; readonly jobs: readonly ToolJob[] }[],
  defeated: ReadonlyMap<ToolJob, readonly NeedsGap[]>,
): PermissionFindings {
  const items: ReadinessItem[] = [];
  const fixTools: string[] = [];
  const fixPrefixes: string[] = [];
  let ownerGrant = false;
  let neverConflict = false;
  const held = { allowedTools: charter.tool_policy.allowedTools, allowedBashPrefixes: charter.tool_policy.allowedBashPrefixes };
  for (const job of jobs) {
    const needs = resolveJobNeeds(job, catalogue);
    const gaps = jobNeedsGaps(needs, held);
    for (const kind of PERMISSION_KINDS) {
      const ofKind = gaps.filter((g) => g.kind === kind);
      if (ofKind.length === 0) continue;
      items.push(permissionItem(job, ofKind));
      for (const g of ofKind) if (g.closable) (kind === "claude_tool" ? fixTools : fixPrefixes).push(g.name);
    }
    // One line per job, naming every forbidden action: never one per category (the head's 4000-character cap).
    const forbidden = defeated.get(job);
    if (forbidden !== undefined) {
      neverConflict = true;
      items.push(neverItem(job, forbidden));
    }
    const extra = needs.connectors.filter((n) => n.source !== "tool" && !toolNeeds.some((t) => t.need.kind === n.kind && t.need.write === n.write && t.jobs.includes(job)));
    for (const n of extra) {
      const subject = `permission to use ${connectorAccessText(n)} for ${TOOL_JOBS[job]}`;
      if ("unread" in view) {
        items.push(item("permission", "not_checked", `${subject}: not checked (${view.unread})`, `${subject}: not checked`, [job]));
      } else if (!view.holds({ kind: n.kind, write: n.write })) {
        ownerGrant = true;
        items.push(item("permission", "flagged", `${subject}: only you can grant it (Team, in the member's inspector)`, `${subject}: the owner's step in Team`, [job]));
      }
    }
  }
  const routes = studioRunsItem(catalogue, jobs);
  if (routes !== undefined) items.push(routes);
  // A held Skill, Agent or Loomwright shell prefix no granted job needs is flagged, never counted as covering a need (AC7).
  const surplus = charterSurplus({ charter, catalogue, jobs }, (text, brief) => item("permission", "flagged", text, brief));
  items.push(...surplus);
  return { items, fixTools: [...new Set(fixTools)], fixPrefixes: [...new Set(fixPrefixes)], ownerGrant, surplus: surplus.length > 0, neverConflict };
}

/** The line for one job's missing permissions of one kind. */
function permissionItem(job: ToolJob, gaps: readonly NeedsGap[]): ReadinessItem {
  const subject = `permission to ${andList(gaps.map((g) => g.label))} for ${TOOL_JOBS[job]}`;
  const crew = gaps.filter((g) => !g.closable).length;
  const why =
    crew === 0
      ? "this charter does not grant it"
      : crew === gaps.length
        ? "no charter should grant it"
        : "this charter does not grant it; part of it is for no charter to grant";
  return item("permission", "flagged", `${subject}: ${why}`, `${subject}: ${crew === gaps.length ? "not granted, and not for a charter to grant" : "not granted"}`, [job]);
}

// ---- The ticket duties' trackers -----------------------------------------------------------

/**
 * What a ticket duty's "no read access" line says (and so what the app's held card keys its tick-to-grant row on,
 * as it keys the workspace row on `no copy of a repo to work in`): the app mirrors it as `TRACKER_ACCESS_FLAG` in
 * `app/src/screens/approvals/charterBlocks.ts`, byte for byte. Both `no_access` sentences contain it
 * (`<name> can't read <tracker> tickets yet: it has no <tracker> access` and `... it has only part of ...`), and no other line does.
 */
export const TRACKER_ACCESS_FLAG = "tickets yet: it has ";

/** What the "tracker is not connected" line says (the app offers Connect on it). */
export const TRACKER_NOT_CONNECTED_FLAG = "isn't connected on Integrations";

/** What the "duty states no tracker" line says. */
export const TRACKER_NO_SOURCE_FLAG = "doesn't say which tracker it reads";

/** One ticket duty's finding: its source, and whether the member can read that tracker's tickets (one `tracker` item per ticket duty, in charter order). */
function trackerItem(name: string, n: number, duty: DutyEntry, view: GrantView, env: TrackerEnv): ReadinessItem {
  const text = duty.text;
  const finding = (status: TrackerStatus, source: TicketSource | null, sentence: string): TrackerFinding => ({ duty: text, source, status, sentence: oneLine(sentence) });
  const source = duty.source === "none" ? undefined : duty.source;
  if (source === undefined) {
    const sentence = `duty ${n} ${TRACKER_NO_SOURCE_FLAG}`;
    return { ...item("tracker", "flagged", sentence, `duty ${n} names no ticket source`), tracker: finding("no_source", null, sentence) };
  }
  const label = CONNECTOR_LABELS[source];
  const subject = `duty ${n}`;
  const notChecked = (): ReadinessItem => item("tracker", "not_checked", `${subject}: not checked (${"unread" in view ? view.unread : ""})`, `${subject}: not checked`);
  if (source !== "github" && !env[source].connected) {
    const sentence = `${label} ${TRACKER_NOT_CONNECTED_FLAG}, so ${name} can't read its tickets yet`;
    return {
      ...item("tracker", "flagged", `${subject}: ${sentence} (connect it there first; only you can grant access)`, `${label} isn't connected, so ${name} can't read its tickets (the owner's step, on Integrations)`),
      tracker: finding("not_connected", source, sentence),
    };
  }
  if ("unread" in view) return notChecked();
  // GitHub Issues are read through the member's GitHub connector; ClickUp and Jira through the connection's "read tickets" tools it holds.
  const held = source === "github" ? [] : view.mcp(source);
  const needed = source === "github" ? [] : env[source].readTools;
  const granted = source === "github" ? view.holds({ kind: "github", write: false }) : needed.length > 0 && needed.every((t) => held.includes(t));
  if (granted) {
    const sentence = `${name} can read ${label} tickets`;
    return { ...item("tracker", "ready", `${subject}: ${sentence}`, `${subject}: ${sentence}`), tracker: finding("granted", source, sentence) };
  }
  const part = source !== "github" && needed.some((t) => held.includes(t));
  const sentence = `${name} can't read ${label} tickets yet: it has ${part ? `only part of the ${label} access to read them` : `no ${label} access`}`;
  return {
    ...item("tracker", "flagged", `${subject}: ${sentence} (only you can grant it)`, `${name} can't read ${label} tickets yet (${label} access is the owner's step)`),
    tracker: finding("no_access", source, sentence),
  };
}

/**
 * Whether a duty entry works tickets: it names a tracker as its source (with or without a kernel job: reading and
 * commenting need only the member's connector access), or one of its jobs works tickets (`jobNeedsTicketSource`;
 * such a duty with no tracker named is flagged `no_source`). A bare line, or `source: "none"` with no ticket job, is not.
 */
function worksTickets(duty: DutyEntry): boolean {
  return (duty.source !== undefined && duty.source !== "none") || duty.jobs.some(jobNeedsTicketSource);
}

/** One item per ticket duty (`worksTickets`), in charter order. */
function trackerFindings(charter: Pick<Charter, "display_name" | "duties">, view: GrantView, env: TrackerEnv): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  for (const [i, duty] of charter.duties.entries()) {
    if (typeof duty === "string" || !worksTickets(duty)) continue;
    items.push(trackerItem(charter.display_name, i + 1, duty, view, env));
  }
  return items;
}

/**
 * The tracker finding of every ticket duty of `input.charter`: the one rule `charterReadiness` adds to its
 * lines and `GET /agents/:id`'s `tracker_access` answers from, so the card and the inspector never disagree.
 * Reads nothing and writes nothing; a `tracker` item with no `tracker` field is `not_checked` (the grant could not be read).
 */
export function trackerReadiness(input: { readonly charter: Pick<Charter, "display_name" | "duties"> } & Pick<ReadinessInput, "grant" | "trackers" | "ownerGrant">): ReadinessItem[] {
  return trackerFindings(input.charter, grantView(input.grant, input.ownerGrant), input.trackers ?? NO_TRACKERS);
}

// ---- The check ---------------------------------------------------------------------------

/**
 * The readiness of `input.charter`: one line per duty, then one per
 * prerequisite of each job the charter grants a tool of (a code job's copy of a
 * repo, a connector grant its granted tools need), and the note Wright is told
 * when anything is open. Reads each workspace's git config; writes nothing;
 * never throws (a read that fails is "not checked", never "ready").
 */
export function charterReadiness(input: ReadinessInput): ReadinessResult {
  const { charter, catalogue } = input;
  const allowed = new Set(charter.tool_policy.allowedTools);
  // The jobs a `never` entry defeats (item 25g): read once, for the duty lines and the never lines alike.
  const defeated = catalogue === undefined ? new Map<ToolJob, readonly NeedsGap[]>() : neverConflicts(catalogue, charter);
  const duties = dutyFindings(charter, catalogue, allowed, defeated);
  const items: ReadinessItem[] = [...duties.items];
  const view = grantView(input.grant, input.ownerGrant);
  let noRepo = false;
  let unreadableRepo = false;
  let ownerGrant = false;
  let permissions: PermissionFindings | undefined;
  if (catalogue === undefined) {
    if (allowed.size > 0 && [...allowed].some((t) => t.startsWith(KERNEL_TOOL_PREFIX))) {
      items.push(item("jobs", "not_checked", "jobs: the kernel's tool catalogue is unavailable, so the jobs' needs were not checked", "the jobs' needs were not checked (no tool catalogue)"));
    }
  } else {
    // The jobs the charter grants a tool of, in TOOL_JOBS order, each with its granted tools' grant needs.
    const codeJobs: ToolJob[] = [];
    const grantedJobs: ToolJob[] = [];
    const needs: { readonly need: ConnectorNeed; readonly jobs: ToolJob[] }[] = [];
    for (const job of catalogue.jobs) {
      const granted = job.tools.filter((t) => allowed.has(`${KERNEL_TOOL_PREFIX}${t.name}`));
      if (granted.length === 0) continue;
      grantedJobs.push(job.id);
      if (jobNeedsWorkspace(job.id)) codeJobs.push(job.id);
      for (const need of connectorNeeds(granted)) {
        const same = needs.find((n) => n.need.kind === need.kind && n.need.write === need.write);
        if (same === undefined) needs.push({ need, jobs: [job.id] });
        else same.jobs.push(job.id);
      }
    }
    if (codeJobs.length > 0) {
      const line = workspaceItem(codeJobs, workspaceFindings(charter.workspaces, input.dataDir, input.homeDir ?? homedir()));
      if (line.status === "flagged") noRepo = true;
      if (line.status === "not_checked") unreadableRepo = true;
      items.push(line);
    }
    // Each connector's read line before its write line.
    for (const { need, jobs } of [...needs].sort((a, b) => Number(a.need.write) - Number(b.need.write))) {
      const line = connectorItem(need, jobs, view);
      if (line.status === "flagged") ownerGrant = true;
      items.push(line);
    }
    // Then each granted job's Claude tool and shell permissions (item 20c), one line per job and kind.
    permissions = permissionFindings(catalogue, grantedJobs, charter, view, needs, defeated);
    items.push(...permissions.items);
    if (permissions.ownerGrant) ownerGrant = true;
  }
  // Last, one line per ticket duty: its tracker, and whether the member can read it (item 21b). The tracker is the duty's
  // own word and needs no catalogue, so it is checked whatever the catalogue says.
  const trackers = trackerFindings(charter, view, input.trackers ?? NO_TRACKERS);
  items.push(...trackers);
  const open = items.filter((i) => i.status === "flagged" || i.status === "not_checked");
  const lines = [READINESS_HEADING, ...items.map((i) => i.line)];
  if (open.length === 0) return { lines, items, open };
  // A missing job the catalogue has no tool for is still missing (`jobGranted` fails closed), but no tool can be
  // added for it: it is named apart, never in the fix (as `../playbooks/fit.ts` does).
  const lackingTools = catalogue === undefined ? [] : duties.missingJobs.map((job) => ({ job, tools: jobLackingTools(catalogue, job, allowed) }));
  const fixableJobs = lackingTools.filter((m) => m.tools.length > 0);
  const openTracker = open.filter((i) => i.subject === "tracker");
  const agentNote = noteText({
    action: input.action,
    open,
    fixableJobs: fixableJobs.map((m) => m.job),
    missingTools: fixableJobs.flatMap((m) => m.tools),
    toollessJobs: lackingTools.filter((m) => m.tools.length === 0).map((m) => m.job),
    noRepo,
    unreadableRepo,
    ownerGrant,
    trackerOwner: openTracker.some((i) => i.tracker !== undefined && i.tracker.status !== "no_source"),
    trackerNotConnected: openTracker.some((i) => i.tracker?.status === "not_connected"),
    trackerNoSource: openTracker.some((i) => i.tracker?.status === "no_source"),
    legacy: duties.legacy,
    fixTools: permissions?.fixTools ?? [],
    fixPrefixes: permissions?.fixPrefixes ?? [],
    surplus: permissions?.surplus ?? false,
    neverConflict: permissions?.neverConflict ?? false,
  });
  return { lines, items, open, agentNote };
}

interface NoteParts {
  readonly action: "create" | "update";
  readonly open: readonly ReadinessItem[];
  /** The missing jobs the catalogue has at least one tool for, in `TOOL_JOBS` order. */
  readonly fixableJobs: readonly ToolJob[];
  /** The fixable jobs' ungranted tools (their exact `mcp__kernel__` names). */
  readonly missingTools: readonly string[];
  /** The missing jobs the catalogue has no tool for: no charter change can give them. */
  readonly toollessJobs: readonly ToolJob[];
  readonly noRepo: boolean;
  readonly unreadableRepo: boolean;
  readonly ownerGrant: boolean;
  /** A ticket duty's tracker the member can't read (or that isn't connected): the owner's step, ticked on the held card. */
  readonly trackerOwner: boolean;
  readonly trackerNotConnected: boolean;
  /** A ticket duty states no source. */
  readonly trackerNoSource: boolean;
  readonly legacy: boolean;
  /** The Claude tools and shell prefixes (exact names) a charter change can add to close a declared job need. */
  readonly fixTools: readonly string[];
  readonly fixPrefixes: readonly string[];
  /** The charter holds a permission no crew member needs (`charterSurplus`, AC7). */
  readonly surplus: boolean;
  /** A granted job's run needs an action the charter's `never` list forbids (item 25g): the owner's decision. */
  readonly neverConflict: boolean;
}

/**
 * Wright's note: the open findings in short form, then the fix to propose. The
 * only change it proposes to the charter is adding the missing jobs' tools
 * (their exact `mcp__kernel__` names), and a missing job with no catalogue tool
 * is named apart, with no change; a copy of a repo is asked of the owner;
 * a connector grant and a duty are the owner's own, never drafted by Wright.
 */
function noteText(p: NoteParts): string {
  const how =
    p.action === "create"
      ? "draft the charter again with kernel_agent_create and a new idempotency_key"
      : "propose a kernel_agent_update with a new idempotency_key";
  const sentences = [
    `The kernel checked this charter before the owner sees it; open: ${p.open.map((i) => i.brief).join("; ")}.`,
    "Tell the owner these in plain words, in the thread.",
  ];
  if (p.missingTools.length > 0) {
    sentences.push(
      `The fix to propose: add ${labels(p.fixableJobs)} to tool_policy.allowedTools (${p.missingTools.join(", ")}); if the owner agrees, ${how}.`,
    );
  }
  if (p.fixTools.length > 0 || p.fixPrefixes.length > 0) {
    const adds = [
      ...(p.fixTools.length > 0 ? [`${p.fixTools.join(", ")} to tool_policy.allowedTools`] : []),
      ...(p.fixPrefixes.length > 0 ? [`${p.fixPrefixes.join(", ")} to tool_policy.allowedBashPrefixes`] : []),
    ];
    sentences.push(`Also add ${adds.join(" and ")}, which the granted jobs declare they need; if the owner agrees, ${how}.`);
  }
  if (p.surplus) {
    sentences.push(
      "The charter holds Skill, Agent or a Loomwright shell prefix that no crew member needs: the kernel starts Loomwright's commands itself. " +
        "Never draft one or copy one from another member; propose taking it out only if the owner agrees, and the owner decides whether to approve the charter as it is.",
    );
  }
  if (p.neverConflict) {
    sentences.push(
      "A granted job's run needs an action this charter's never list forbids, so a real run would be refused it: " +
        "whether to drop that job or that never entry is the owner's decision, never a change you make to the never list; tell the owner and let them choose.",
    );
  }
  if (p.toollessJobs.length > 0) {
    const them = p.toollessJobs.length === 1 ? "it" : "them";
    sentences.push(`This charter needs ${labels(p.toollessJobs)}; the kernel has no tool for ${them}, so no charter change can give ${them} to this member: propose no tool change for ${them}.`);
  }
  if (p.noRepo) {
    sentences.push(
      `Ask the owner where their copy of the repo is (a git checkout with a GitHub remote, outside ${protectsFolders() ? `${protectedLocationsText()} and ` : ""}the kernel's data dir), to list it in workspaces.`,
    );
  }
  if (p.unreadableRepo) sentences.push("Ask the owner to check that the kernel can read the workspace named above.");
  if (p.ownerGrant) sentences.push("Connector access is the owner's own step, in Team: tell the owner what is needed; it is never a change you draft.");
  if (p.trackerOwner) {
    sentences.push(
      "ClickUp and Jira access is the owner's own step, never a change you draft (a charter's connectors may only propose GitHub): tell the owner the member can't read that tracker's tickets yet; " +
        "the owner can tick the access on the held card, and it is granted when they approve.",
    );
  }
  if (p.trackerNotConnected) sentences.push("A tracker that is not connected can't be granted: the owner connects it on Integrations first, which is their step too.");
  if (p.trackerNoSource) {
    sentences.push(
      p.action === "create"
        ? "A ticket duty names no source: draft the charter again with that duty's source set to github, clickup or jira (your proposal for the owner to change; it grants nothing)."
        : "A ticket duty names no source, and an update never changes duties: only the owner changes them, so propose no change to it; tell the owner.",
    );
  }
  if (p.legacy) sentences.push("A duty that names no job was written before duties named their jobs; only the owner changes duties, so propose no change to it.");
  return sentences.join(" ");
}

/** What a request to the same fields may change: the granted tools (`tool_policy`), the workspaces, the `never` list. */
export interface ReadinessFloorSets {
  readonly tools: boolean;
  readonly workspaces: boolean;
  /** The request sets `never` (item 25g): which granted jobs it defeats can change, so the duty lines and the never lines can. */
  readonly never: boolean;
}

/** Whether `it` is a job's never line (`neverItem`, the only line ending `NEVER_FORBIDS`). */
function isNeverLine(it: ReadinessItem): boolean {
  return it.subject === "permission" && it.line.endsWith(NEVER_FORBIDS);
}

/**
 * Whether `readiness` has a never line: the charter's `never` list defeats at
 * least one granted job (item 25g). The one signal a message naming a blocked
 * job as its reason is conditional on, never a second matcher.
 */
export function readinessNeverConflict(readiness: Pick<ReadinessResult, "items">): boolean {
  return readiness.items.some(isNeverLine);
}

/** The job of `jobs` with the shortest label (the first of the shortest). */
function shortestLabelled(jobs: readonly ToolJob[]): ToolJob {
  return jobs.reduce((a, b) => (TOOL_JOBS[b].length < TOOL_JOBS[a].length ? b : a));
}

/** The shorter of two lines (the first when they are as long). */
function shorterLine(a: string, b: string): string {
  return b.length < a.length ? b : a;
}

/**
 * The shortest duty line a request setting `tool_policy` can give `duty`
 * (number `n`), from its real line `actual`, whatever the `never` list: the
 * shortest of covered by all its jobs, not covered for its shortest job label
 * alone as ungranted, and not covered for its shortest job label alone as
 * defeated by the never list. Every real form names at least one label in one
 * of those reasons (two reasons, or more labels in one, only lengthen it), so
 * none is shorter.
 */
function shortestDutyLine(duty: Charter["duties"][number], n: number, actual: string, catalogue: ToolCatalogue | undefined): string {
  // A bare line, a duty needing no tool, or no catalogue: the line does not depend on the tools.
  if (typeof duty === "string" || duty.jobs.length === 0 || catalogue === undefined) return actual;
  // The same excerpt and wording `dutyFindings` gives, so this stays a lower bound of the real line.
  const n2 = `duty ${n}`;
  const excerpt = dutyExcerpt(duty.text);
  const short = [shortestLabelled(duty.jobs)];
  return [dutyJobsItem(n2, duty.jobs, [], [], excerpt), dutyJobsItem(n2, duty.jobs, short, [], excerpt), dutyJobsItem(n2, duty.jobs, [], short, excerpt)]
    .map((i) => i.line)
    .reduce(shorterLine);
}

/**
 * The shortest duty line a request setting `never` but not `tool_policy` can
 * give `duty` (number `n`), from the line an empty `never` gives it
 * (`emptyNever`, no job defeated). A duty naming a job the tools leave
 * ungranted keeps that reason whatever `never` is, and a never reason only
 * lengthens it, so its `emptyNever` line is its shortest. A duty whose jobs are
 * all granted is covered under an empty `never`, or not covered for any granted
 * job some `never` list can defeat (its kernel run admits an outward action,
 * `resolveJobNeeds(...).commands[].outward`): the shorter of the covered line
 * and the not-covered line for the shortest such label alone (a longer covered
 * line, naming every job, can be the longer one).
 */
function shortestNeverDutyLine(duty: Charter["duties"][number], n: number, emptyNever: string, catalogue: ToolCatalogue | undefined, allowed: ReadonlySet<string>): string {
  if (typeof duty === "string" || duty.jobs.length === 0 || catalogue === undefined) return emptyNever;
  if (duty.jobs.some((job) => !jobGranted(catalogue, job, allowed))) return emptyNever;
  const defeatable = duty.jobs.filter((job) => resolveJobNeeds(job, catalogue).commands.some((c) => c.outward.length > 0));
  if (defeatable.length === 0) return emptyNever;
  return shorterLine(emptyNever, dutyJobsItem(`duty ${n}`, duty.jobs, [], [shortestLabelled(defeatable)], dutyExcerpt(duty.text)).line);
}

/**
 * A lower bound on the readiness lines of any update to the same fields as
 * the one whose readiness is `actual` (`updateFloor`): the lines themselves
 * when the request sets none of the tools, the workspaces and the `never` list
 * (nothing else changes them: since item 25g the never list decides which
 * granted jobs it defeats, so it is an input too); otherwise the heading
 * (always the same), each duty's line at its shortest: when the tools change,
 * `shortestDutyLine` (exact when it can't vary, a bare line, a duty needing no
 * tool, no catalogue; else the shortest of covered by all its jobs and not
 * covered for its shortest job label, as ungranted or as defeated); when the
 * `never` list changes and the tools do not, `shortestNeverDutyLine` (the line
 * an empty `never` gives, or, for a duty whose jobs are all granted, the
 * not-covered line for its shortest job label a `never` list can defeat when
 * that is shorter: a covered line names every job, so it can be the longer);
 * else as it is. And, unless the
 * tools change (a request can grant no kernel tool, so no job line), each
 * prerequisite and permission line: a connector or permission line as it is
 * (the grant and the tools stay), the code jobs' workspace line at its
 * shortest ready form (`shortestWorkspaceLine`) when the workspaces change, and
 * no never line when the `never` list changes (an empty one has none). A ticket
 * duty's tracker line (`subject: "tracker"`) is the same whatever the request
 * sets, so it is always counted as it is.
 */
export function readinessFloorLines(charter: Charter, catalogue: ToolCatalogue | undefined, actual: ReadinessResult, sets: ReadinessFloorSets): string[] {
  if (!sets.tools && !sets.workspaces && !sets.never) return [...actual.lines];
  const lines = [READINESS_HEADING];
  // The tools stay but the never list may change: each duty line from the one an empty never list gives it (no job defeated).
  const allowed = new Set(charter.tool_policy.allowedTools);
  const neverOnly = !sets.tools && sets.never;
  const duties = (neverOnly ? dutyFindings(charter, catalogue, allowed, new Map()).items : actual.items).filter((i) => i.subject === "duty");
  for (const [i, duty] of charter.duties.entries()) {
    const real = duties[i]?.line ?? "";
    lines.push(sets.tools ? shortestDutyLine(duty, i + 1, real, catalogue) : neverOnly ? shortestNeverDutyLine(duty, i + 1, real, catalogue, allowed) : real);
  }
  // A ticket duty's tracker line depends on the duty, the grant and the connection, never on the tools: it stays as it is.
  if (sets.tools) return [...lines, ...actual.items.filter((i) => i.subject === "tracker").map((i) => i.line)];
  for (const it of actual.items) {
    if (it.subject === "duty") continue;
    if (sets.never && isNeverLine(it)) continue;
    lines.push(sets.workspaces && it.subject === "workspace" && it.jobs !== undefined ? shortestWorkspaceLine(it.jobs) : it.line);
  }
  return lines;
}

/**
 * The clause the kernel's apply adds to its applied sentence when the owner
 * approved with findings still open (AC8): ` The owner chose to proceed with
 * these still open: <brief>; <brief>.`, or `""` when nothing is open.
 */
export function openFlagsSentence(readiness: ReadinessResult): string {
  return readiness.open.length === 0 ? "" : ` The owner chose to proceed with these still open: ${readiness.open.map((i) => i.brief).join("; ")}.`;
}

// ---- Wright's create ------------------------------------------------------------------

/**
 * Why Wright's create is refused (`invalid_input`): a bare-string duty, which
 * names no job, so the kernel could not check the charter covers it. Only
 * Wright's `kernel_agent_create` asks this; the owner's own create, stored
 * charters and updates keep bare strings. Undefined when every duty is an entry.
 */
export function wrightDutyRefusal(charter: Charter): string | undefined {
  const i = charter.duties.findIndex((d) => typeof d === "string");
  if (i >= 0) {
    return (
      `duties.${i}: write each duty as {"text": "<the duty>", "jobs": [<the catalogue job ids that do it>], "source": "github" | "clickup" | "jira" | "none"} ` +
      "([] for a duty that needs no kernel tool), so the kernel can check that the charter grants every job a duty needs"
    );
  }
  // The tracker is stated on every duty, never left to a tag the drafter may skip: an unstated one would let a ticket
  // duty with no kernel job pass as needing nothing, and the owner would never be told the member can't read its tickets.
  const unstated = charter.duties.findIndex((d) => typeof d !== "string" && d.source === undefined);
  if (unstated < 0) return undefined;
  return (
    `duties.${unstated}: state the duty's "source": the tracker it works tickets from ("github" for GitHub Issues, "clickup" or "jira"), ` +
    'whether it does so through a kernel job or only by reading and commenting through the member\'s connector access, or "none" when it works no tickets'
  );
}
