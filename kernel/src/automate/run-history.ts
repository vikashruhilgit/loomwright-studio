// Every `/automate` run in a checkout, newest first, with each run's Queue items (lc-6), and since lc-7 the runs on its
// Loomwright meta branch and every backlog plan doc. Read only: nothing here writes a run file, starts a run or touches
// the lock; `./run-state.ts` stays the answer to "is a run live", and it never reads the meta branch, so a stale
// `running` file there can't make a workspace live.
//
// What a run file holds (Loomwright 18.3.0, `skills/automate-loop/run-file.md`; the title rule is `./run-state.ts`'s):
//   - `# Automate Run: <title>` first, `## Status: running | paused | done`;
//   - `## Source` (`- backlog <path>` / `- folder <dir>` / `- prompt <text>`), `## Run Config` (`- parallel: N` when
//     the run had lanes);
//   - `## Queue`: one `- [ ] <path>` / `- [x] <path>` line per item, a check-off the owner wrote carrying
//     `  # skipped: <reason>` or `  # abandoned: <reason>`;
//   - `## Current` (`./run-state.ts`'s `parseRunFile` reads it) and `## Progress`, one `- <ISO time> <event>` line
//     per step. The PRs an item got are the GitHub pull URLs on the Progress lines that name its path; a wave line
//     (`wave built: … — PR <url> (lanes: L1 PR #348; …)`) gives its wave PR to the items its lanes ran, a lane read
//     from a line naming both (`fleet closeout: L1 <path> done …`).
// An item's job brief is the one its requirement file's done stamp records (`- **Brief:** .supervisor/jobs/…`, which
// Loomwright's close-out writes). Nothing else is read for it, and nothing is guessed from `.supervisor/jobs/` by name.
//
// Fail closed per run: a run file that can't be read, is too large or has no `## Status:` / `## Queue` is one row that
// says so, and the other runs still show. A folder that can't be listed is `{ok: false}`. Every value read is
// untrusted data, cut to one line (`clean`), and a URL is kept only when it is a plain GitHub pull URL.
//
// The meta branch is read through `MetaRunSource`, which `../loomwright/run-state-checkout.ts` builds with git: this module
// starts no process. Parsed files are cached by identity (a checkout file's path, mtime and size; a blob's id), so a
// repeated read parses only what changed.
//
// CLI-safe: `node:` builtins and `./run-state.ts` / `./text-rules.ts` only.
import { openRunFile, readRunText } from "../fence/read-plain.js";
import { closeSync, lstatSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MAX_RUN_FILE_BYTES, RUN_FILE_TITLE, isRunId, parsePullUrl, parseRunFile } from "./run-state.js";
import type { RunStatus } from "./run-state.js";
import { oneLine } from "./text-rules.js";

/** The page size when none is asked for, and the most one page may hold. */
export const RUN_HISTORY_DEFAULT_LIMIT = 50;
export const RUN_HISTORY_MAX_LIMIT = 200;

/** A requirement file larger than this is not read for its brief. */
const MAX_REQUIREMENT_BYTES = 256 * 1024;
const MAX_VALUE = 300;
/** At most this many PRs are kept per item (a long-running item's Progress can name many). */
const MAX_PRS = 12;

/** How a Queue line reads: not yet checked off, checked off, or checked off with the owner's reason. */
export type RunItemCheck = "open" | "done" | "skipped" | "abandoned";

export interface RunHistoryPr {
  readonly url: string;
  readonly number: number;
  /** `item`: the item's own (lane) PR; `wave`: the wave PR that carried its lane. */
  readonly kind: "item" | "wave";
}

export interface RunHistoryItem {
  readonly path: string;
  readonly check: RunItemCheck;
  /** The `# skipped:` / `# abandoned:` reason, else null. */
  readonly reason: string | null;
  /** This is the item `## Current` names. */
  readonly current: boolean;
  /** `## Current`'s item status (`running`, `awaiting_merge`, …) when `current`, else null. */
  readonly current_status: string | null;
  readonly branch: string | null;
  readonly prs: readonly RunHistoryPr[];
  /** The job brief the item's done stamp records, else null ("no job recorded"). */
  readonly brief: string | null;
}

/** Where a run file was read: the checkout's `.supervisor/automate/`, or its Loomwright meta branch (lc-7). */
export type RunOrigin = "checkout" | "meta";

export interface RunHistoryRun {
  readonly kind: "run";
  readonly origin: RunOrigin;
  readonly run_id: string;
  readonly title: string;
  readonly status: RunStatus;
  readonly pause_reason: string | null;
  /** `## Source`'s first line: what the Queue came from. */
  readonly source: { readonly kind: "backlog" | "folder" | "prompt" | "other"; readonly value: string } | null;
  /** `--parallel N` when the run had lanes, else null. */
  readonly parallel: number | null;
  readonly items: readonly RunHistoryItem[];
  /** Items checked off (`done`, `skipped` or `abandoned`). */
  readonly checked: number;
  /** The earliest and latest timestamps in `## Progress`, or null. */
  readonly first_at: string | null;
  readonly last_at: string | null;
  /** A parallel run's waves as its run file records them (`wavesOf`), or null for a run with no `- parallel: N`. */
  readonly waves: RunWaves | null;
  /**
   * 2026-12-11: a lane's own run file (`laneOf`: named `<parent run id>-L<n>`) is one lane of its parent run, never a run
   * of its own: its parent's id and its lane name. Null for every other run.
   */
  readonly lane: RunLaneOf | null;
}

/** A lane run file's parent run and lane name (`laneOf`). */
export interface RunLaneOf {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** A parent run's lane run file as the Automate runs page nests it under its parent (`readAutomateHistory`). */
export interface RunLaneRow {
  readonly run_id: string;
  readonly lane: string;
  readonly status: RunStatus;
  readonly pause_reason: string | null;
  /** The lane's item (its Queue's first line), its check-off and `## Current`'s status for it, and its PRs. */
  readonly item: string | null;
  readonly check: RunItemCheck | null;
  readonly current_status: string | null;
  readonly prs: readonly RunHistoryPr[];
}

/** A run of the Automate runs page: a run with the lane run files of its own that this checkout or meta branch holds. */
export type RunPageRun = RunHistoryRun & { readonly lane_runs: readonly RunLaneRow[] };

/**
 * A lane run file's parent and lane, from its name alone: Loomwright's `lane-create` names a lane's run file
 * `<parent run id>-L<n>` (`automate-2026-12-09-005520-L5`). Null when the name is not of that shape or what precedes
 * `-L<n>` is not a run id.
 */
export function laneOf(runId: string): RunLaneOf | null {
  const m = /^(.+)-(L[1-9]\d{0,2})$/.exec(runId);
  if (m === null || !isRunId(m[1])) return null;
  return { parent_run_id: m[1] as string, lane: m[2] as string };
}

/**
 * A parallel run's waves, read only from its run file (2026-12-11, the Queue row's progress line, "wave 1 done"):
 * `## Current`'s `- wave: N | items: …` and the `## Progress` lines Loomwright writes as a wave goes:
 * `wave built: wave/<run>-w<N>-r<R> — PR <url> (…)`, `auto-resume: wave_closed — <url> merged — …` and
 * `fleet closeout: L<n> <item> <outcome> …`. Every value is derived from run-file text; nothing here is a guess.
 */
export interface RunWaves {
  /** `## Current`'s `wave: N`, or null when the line is absent. */
  readonly current: number | null;
  /**
   * Each wave PR a `wave built:` line names, in file order (a rebuilt round is its own entry): the wave and round its
   * branch name carries (null when the name carries none), the PR number, and whether a later `auto-resume: wave_closed`
   * line reads that PR `merged`.
   */
  readonly built: readonly { readonly wave: number | null; readonly round: number | null; readonly pr: number; readonly merged: boolean }[];
  /** Distinct lanes a `fleet closeout: L<n> …` line closed out. */
  readonly closed_out: number;
  /**
   * D99: `## Run Config`'s `- wave_mode: off|on` (Loomwright 18.23+, loomwright#1200, written by the run's first
   * lane-create when the automation profile's `wave` key reads `off`): `off` is per-PR mode, each lane parked on its own
   * PR and no wave PR built. Null when the run carries no such line: a wave run, as every run before it.
   */
  readonly mode: "on" | "off" | null;
}

/** A run file this reader could not read: one row that says why. */
export interface RunHistoryProblem {
  readonly kind: "problem";
  readonly origin: RunOrigin;
  readonly run_id: string;
  readonly error: "run_file_unreadable" | "run_file_too_large" | "run_file_malformed" | "run_file_name_unusable";
  readonly message: string;
}

export type RunHistoryRow = RunHistoryRun | RunHistoryProblem;

export interface RunHistoryPage {
  /** Run files in the checkout and on its meta branch (rows on every page together). */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly runs: readonly RunHistoryRow[];
}

export type RunHistoryRead = { readonly ok: true; readonly page: RunHistoryPage } | { readonly ok: false; readonly reason: string };

/** One regular file on a meta branch: its repo path, blob id and size. */
export interface MetaRunEntry {
  readonly path: string;
  readonly id: string;
  readonly size: number;
}

/**
 * A checkout's Loomwright meta branch as read at one commit (`../loomwright/run-state-checkout.ts`, `readMetaBranch`,
 * builds it: this module starts no process). `read` answers the text of each named object (a blob id, or
 * `<commit>:<path>`) that is a blob no larger than `maxBytes`, and throws when git fails.
 */
export interface MetaRunSource {
  readonly branch: string;
  readonly ref: string;
  readonly commit: string;
  readonly automate: readonly MetaRunEntry[];
  readonly planDocs: readonly MetaRunEntry[];
  /** lc-9: every `.md` under `.supervisor/requirements/` (for folder backlogs and each item's own status). */
  readonly requirements: readonly MetaRunEntry[];
  readonly read: (objects: readonly string[], maxBytes: number) => ReadonlyMap<string, string>;
}

/** The meta branch read, or why it can't be read. */
export type MetaRunRead = { readonly ok: true; readonly meta: MetaRunSource } | { readonly ok: false; readonly branch: string; readonly reason: string };

/** What the page says about the meta branch: none, the one read, or why it can't be read. */
export type MetaRunState = null | { readonly branch: string; readonly commit: string } | { readonly branch: string; readonly error: string };

/** One checklist item of a plan doc: its path and how the plan's own checklist marks it. */
export interface BacklogPlanItem {
  readonly path: string;
  readonly checked: boolean;
  /** How the newest run that queued it checked it off (`done`, `skipped`, `abandoned`, or `open`), else null. */
  readonly run_check?: RunItemCheck | null;
  /** D193: the run `run_check` was read from, else null. */
  readonly run_checked_in?: string | null;
  /** lc-9: the item file's own status (checkout first, else the meta branch; `itemStatusOf`), else null (no file, no line). */
  readonly status?: ItemStatus | null;
  /**
   * D170: the newest unfinished run in this checkout (not a lane's run file, not `done`) whose Queue still holds the item
   * unchecked, else null. A page Start that joined a live run, or any run that queued it, shows here: the plan row says
   * the item is in that run instead of calling it open, and Start adds nothing twice.
   */
  readonly queued_in?: string | null;
}

/**
 * What an item file's own `## Status:` stamps say, named as Loomwright's `/backlog` names them (`itemStatusOf`): the
 * stamp-only part of its closed state set. Merge evidence, conflicts and live claims need runs, lanes and PRs, which
 * the board report carries.
 */
export type ItemStatus = "done" | "abandoned" | "parked" | "proposed" | "brief_shipped" | "open" | "unknown";

/** One `_BACKLOG*.md` plan doc (lc-7), or a requirement folder with none (lc-9): its items and the runs on it. */
export interface BacklogPlan {
  /** `plan`: a `_BACKLOG*.md` doc (`path` is its file); `folder`: a requirement folder with no plan doc (`path` is the folder). */
  readonly kind: "plan" | "folder";
  readonly path: string;
  readonly origin: RunOrigin;
  readonly title: string;
  /** Its first `## Status:` line, else null. */
  readonly status: string | null;
  /** Its status says it is an index document (nothing to implement in the doc itself). */
  readonly index: boolean;
  readonly items: readonly BacklogPlanItem[];
  /**
   * Runs whose `## Source` names this doc (`own`), or whose Queue names one of its items (`own: false`), newest first.
   * A lane's run file (`RunHistoryRun.lane`) is never one: it is its parent's. `shared_items` counts this plan's items
   * the run's Queue names.
   */
  readonly runs: readonly BacklogPlanRun[];
}

/** One run on a plan (`BacklogPlan.runs`). */
export interface BacklogPlanRun {
  readonly run_id: string;
  readonly status: RunStatus;
  readonly origin: RunOrigin;
  readonly parallel: number | null;
  readonly waves: RunWaves | null;
  /** 2026-12-11: the run's `## Source` is this plan (its backlog doc, or its folder): this plan started it. */
  readonly own: boolean;
  /** How many of this plan's items the run's Queue names. */
  readonly shared_items: number;
}

function clean(text: string): string {
  const line = oneLine(text);
  return line.length > MAX_VALUE ? `${line.slice(0, MAX_VALUE - 1)}…` : line;
}

/** The lines of section `## <name>` (up to the next `## `), or null when the file has no such section. */
function section(lines: readonly string[], name: string): string[] | null {
  const start = lines.findIndex((l) => l.trim() === `## ${name}`);
  if (start < 0) return null;
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    out.push(line);
  }
  return out;
}

const QUEUE_LINE = /^- \[( |x|X)\] (\S+)(?:\s+#\s*(skipped|abandoned):\s*(.*))?$/;
const PROGRESS_TIME = /^- (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/;
const PULL_URL = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9]\d{0,9}/g;
const LANE_OF = /\b(L[1-9]\d{0,2})\b/g;
const WAVE_LANE_PR = /\b(L[1-9]\d{0,2}) PR #([1-9]\d{0,9})\b/g;

/**
 * Whether `line` names `path` as a whole path (not a longer one it is the start of, such as `…/01-a.md5` or
 * `…/01-a.md.orig`). Shared with the run metrics (D121), so both read a run's lines alike.
 */
export function namesPath(line: string, path: string): boolean {
  let from = 0;
  for (;;) {
    const at = line.indexOf(path, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : line.charAt(at - 1);
    const after = line.charAt(at + path.length);
    if (!/[A-Za-z0-9_./-]/.test(before) && !/[A-Za-z0-9_/-]/.test(after) && !(after === "." && /[A-Za-z0-9]/.test(line.charAt(at + path.length + 1)))) return true;
    from = at + 1;
  }
}

function sourceOf(lines: readonly string[]): RunHistoryRun["source"] {
  const first = (section(lines, "Source") ?? []).find((l) => l.startsWith("- "));
  if (first === undefined) return null;
  const body = clean(first.slice(2));
  const m = /^(backlog|folder|prompt)\b:?\s*(.*)$/.exec(body);
  return m === null ? { kind: "other", value: body } : { kind: m[1] as "backlog" | "folder" | "prompt", value: m[2] ?? "" };
}

/** `wave/<run>-w<N>[-r<R>]`: the wave and round a wave branch name carries. */
const WAVE_BRANCH = /\bwave\/\S*?-w([1-9]\d{0,3})(?:-r([1-9]\d{0,3}))?\b/;
/** `auto-resume: wave_closed — <pr url> merged`. */
const WAVE_CLOSED_MERGED = /\bauto-resume: wave_closed\b.*?(https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/([1-9]\d{0,9}))\s+merged\b/;
/** `fleet closeout: L<n> …` (not `fleet closeout leaks:`). */
const FLEET_CLOSEOUT_LANE = /\bfleet closeout: (L[1-9]\d{0,2})\b/;
/** `## Run Config`'s `- wave_mode: off (source: profile)`, as Loomwright's `_lanes_wave_mode` reads it (`automate-lanes.d/wave-mode.sh`). */
const WAVE_MODE = /^-\s*wave_mode:\s*(\S*)/;
/** `## Current`'s `- wave: N | …`. */
const CURRENT_WAVE = /^- wave:\s*([1-9]\d{0,3})\b/;

/** A parallel run's waves (`RunWaves`) from its `## Current` and `## Progress` lines (pure). */
export function wavesOf(lines: readonly string[], progress: readonly string[]): RunWaves {
  let current: number | null = null;
  for (const line of section(lines, "Current") ?? []) {
    const m = CURRENT_WAVE.exec(line.trim());
    if (m !== null) current = Number(m[1]);
  }
  const built: { wave: number | null; round: number | null; pr: number; merged: boolean }[] = [];
  const lanes = new Set<string>();
  for (const line of progress) {
    if (/\bwave built:/.test(line)) {
      const url = (line.match(PULL_URL) ?? [])[0];
      const pull = url === undefined ? undefined : parsePullUrl(url);
      if (pull === undefined) continue;
      const branch = WAVE_BRANCH.exec(line);
      built.push({ wave: branch === null ? null : Number(branch[1]), round: branch?.[2] === undefined ? null : Number(branch[2]), pr: pull.number, merged: false });
      continue;
    }
    const closed = WAVE_CLOSED_MERGED.exec(line);
    if (closed !== null) {
      const pr = Number(closed[2]);
      for (const b of built) if (b.pr === pr) b.merged = true;
      continue;
    }
    const lane = FLEET_CLOSEOUT_LANE.exec(line);
    if (lane !== null) lanes.add(lane[1] as string);
  }
  // Loomwright's own rule: the first `wave_mode` line wins, and any value but `off` reads `on`.
  let mode: "on" | "off" | null = null;
  for (const line of section(lines, "Run Config") ?? []) {
    const m = WAVE_MODE.exec(line);
    if (m === null) continue;
    mode = m[1] === "off" ? "off" : "on";
    break;
  }
  return { current, built, closed_out: lanes.size, mode };
}

function parallelOf(lines: readonly string[]): number | null {
  for (const line of section(lines, "Run Config") ?? []) {
    const m = /^- parallel:\s*([1-9]\d{0,1})\s*$/.exec(line);
    if (m !== null) return Number(m[1]);
  }
  return null;
}

/** A plain relative path inside the checkout: no absolute root, no `..` segment. */
function insidePath(path: string): boolean {
  return path !== "" && !path.startsWith("/") && !path.includes("\\") && !path.split("/").some((s) => s === ".." || s === "");
}

/** The last `- **Brief:** <path>` line of a requirement file's text, kept only when it is a `.supervisor/jobs/…md` path. */
function briefIn(text: string): string | null {
  let brief: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^- \*\*Brief:\*\*\s*(\S+)\s*$/.exec(line);
    if (m !== null) brief = m[1] as string;
  }
  return brief !== null && insidePath(brief) && /^\.supervisor\/jobs\/[A-Za-z0-9._/-]+\.md$/.test(brief) ? brief : null;
}

/** The brief an item's done stamp records (`- **Brief:** .supervisor/jobs/…md`), read once per path. */
function briefOf(checkout: string, path: string, cache: Map<string, string | null>): string | null {
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  const text = requirementText(checkout, path);
  const brief = text === undefined ? null : briefIn(text);
  cache.set(path, brief);
  return brief;
}

/** A requirement file's text in the checkout, or `undefined` (absent, not a regular file, too large, outside it). */
function requirementText(checkout: string, path: string): string | undefined {
  try {
    if (!insidePath(path) || !path.endsWith(".md")) return undefined;
    const file = join(checkout, path);
    const st = lstatSync(file);
    return st.isFile() && st.size <= MAX_REQUIREMENT_BYTES ? readRunText(file) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One run file's text as a history row (`checkout` is read only for each item's brief). A text with no title is
 * `undefined` (not a run file); one with no `## Status:` or `## Queue` is a `run_file_malformed` problem row.
 */
export function parseRunHistory(
  runId: string,
  text: string,
  checkout: string | null,
  briefs: Map<string, string | null> = new Map(),
  origin: RunOrigin = "checkout",
): RunHistoryRow | undefined {
  const run = parseRunFile(runId, text);
  if (run === undefined) return undefined;
  const lines = text.split(/\r?\n/);
  const queue = section(lines, "Queue");
  if (queue === null || !lines.some((l) => l.startsWith("## Status:"))) {
    return { kind: "problem", origin, run_id: runId, error: "run_file_malformed", message: "this run file has no `## Status:` or `## Queue` section" };
  }
  const progress = (section(lines, "Progress") ?? []).filter((l) => l.startsWith("- "));
  // Earliest and latest, not first and last: Progress lines are not always in time order (seen live: a Studio run
  // file opens with two 18:00 lines, then continues from 16:59). Same-format UTC ISO times sort as text.
  const times = progress.map((l) => PROGRESS_TIME.exec(l)?.[1]).filter((t): t is string => t !== undefined).sort();

  const queued: { path: string; check: RunItemCheck; reason: string | null }[] = [];
  for (const line of queue) {
    const m = QUEUE_LINE.exec(line.trimEnd());
    if (m === null) continue;
    const path = clean(m[2] as string);
    const mark = m[3] as "skipped" | "abandoned" | undefined;
    queued.push({ path, check: m[1] === " " ? "open" : (mark ?? "done"), reason: mark === undefined ? null : clean(m[4] ?? "") });
  }

  // Lanes: a Progress line naming a lane id and an item's path ties the lane to the item.
  const laneItem = new Map<string, string>();
  for (const line of progress) {
    const lanes = [...line.matchAll(LANE_OF)].map((m) => m[1] as string);
    if (lanes.length !== 1) continue;
    const item = queued.find((q) => namesPath(line, q.path));
    if (item !== undefined && !laneItem.has(lanes[0] as string)) laneItem.set(lanes[0] as string, item.path);
  }
  const prs = new Map<string, Map<string, RunHistoryPr>>();
  const add = (path: string, url: string, kind: RunHistoryPr["kind"]): void => {
    const pull = parsePullUrl(url);
    if (pull === undefined) return;
    const own = prs.get(path) ?? new Map<string, RunHistoryPr>();
    if (!own.has(url) && own.size < MAX_PRS) own.set(url, { url, number: pull.number, kind });
    prs.set(path, own);
  };
  for (const line of progress) {
    const urls = line.match(PULL_URL) ?? [];
    if (urls.length === 0) continue;
    if (/\bwave built\b/.test(line)) {
      const wave = urls[0] as string;
      for (const m of line.matchAll(WAVE_LANE_PR)) {
        const item = laneItem.get(m[1] as string);
        if (item === undefined) continue;
        const lanePr = urls.find((u) => u.endsWith(`/pull/${m[2] as string}`));
        if (lanePr !== undefined) add(item, lanePr, "item");
        add(item, wave, "wave");
      }
      continue;
    }
    for (const q of queued) if (namesPath(line, q.path)) for (const u of urls) add(q.path, u, "item");
  }
  const cur = run.current;
  if (cur !== null && cur.pr !== null) add(cur.item, cur.pr, "item");

  const items: RunHistoryItem[] = queued.map((q) => {
    const isCurrent = cur !== null && cur.item === q.path;
    return {
      path: q.path,
      check: q.check,
      reason: q.reason,
      current: isCurrent,
      current_status: isCurrent ? cur.status : null,
      branch: isCurrent ? cur.branch : null,
      // The item's own PRs first, then the wave PRs that carried them.
      prs: [...(prs.get(q.path)?.values() ?? [])].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "item" ? -1 : 1)),
      brief: checkout === null ? null : briefOf(checkout, q.path, briefs),
    };
  });
  return {
    kind: "run",
    origin,
    run_id: runId,
    title: run.title,
    status: run.status,
    pause_reason: run.pause_reason,
    source: sourceOf(lines),
    parallel: parallelOf(lines),
    items,
    checked: items.filter((i) => i.check !== "open").length,
    first_at: times[0] ?? null,
    last_at: times[times.length - 1] ?? null,
    waves: parallelOf(lines) === null ? null : wavesOf(lines, progress),
    lane: laneOf(runId),
  };
}

/**
 * The date and time a run id carries, as `YYYYMMDDHHMMSS` (a missing time is `000000`), or `""` when it carries no
 * date. Loomwright and Studio name runs `automate-2026-12-03-162227`, `20261203-163153` and
 * `2026-12-03-230008-<slug>`; all three read here.
 */
export function timeKey(name: string): string {
  const m = /(?:^|[^0-9])(20\d{2})-?(\d{2})-?(\d{2})(?:[-T]?(\d{6}))?(?![0-9])/.exec(name);
  return m === null ? "" : `${m[1] as string}${m[2] as string}${m[3] as string}${m[4] ?? "000000"}`;
}

function head(path: string, bytes: number): string {
  const fd = openRunFile(path);
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Parsed run files by file identity (`f:<path>:<mtime>:<size>` or `b:<blob id>`); `null` is "not a run file". */
const PARSED = new Map<string, RunHistoryRow | null>();
/** Parsed plan docs by the same identity. */
const PLANS = new Map<string, Omit<BacklogPlan, "runs"> | null>();
/** Beyond this many entries a cache starts over (a checkout holds hundreds of run files, not tens of thousands). */
const MAX_CACHED = 20_000;

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(key, value);
  return value;
}

/** Every run of a checkout and its meta branch, briefs not yet read, newest first; or why the folder can't be listed. */
export type RunCollection = { readonly ok: true; readonly rows: readonly RunHistoryRow[]; readonly meta: MetaRunState } | { readonly ok: false; readonly reason: string };

const problem = (origin: RunOrigin, runId: string, error: RunHistoryProblem["error"], message: string): RunHistoryProblem => ({ kind: "problem", origin, run_id: clean(runId), error, message });

/** `name` with its `.md` cut off. */
const stem = (name: string): string => name.slice(0, -".md".length);

/** The checkout's own run files, parsed (each read once per change). */
function checkoutRuns(checkout: string): RunHistoryRow[] | undefined {
  const dir = join(checkout, ".supervisor", "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
    names = [];
  }
  const rows: RunHistoryRow[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const id = stem(name);
    try {
      const st = lstatSync(path);
      if (!st.isFile()) continue;
      const key = `f:${path}:${st.mtimeMs}:${st.size}`;
      let row = PARSED.get(key);
      if (row === undefined) {
        if (!head(path, RUN_FILE_TITLE.length + 1).startsWith(RUN_FILE_TITLE)) row = null;
        else if (!isRunId(id)) row = problem("checkout", id, "run_file_name_unusable", "this run file's name is not a run id");
        else if (st.size > MAX_RUN_FILE_BYTES) row = problem("checkout", id, "run_file_too_large", `this run file is larger than ${MAX_RUN_FILE_BYTES} bytes`);
        else row = parseRunHistory(id, readRunText(path), null) ?? null;
        remember(PARSED, key, row);
      }
      if (row !== null) rows.push(row);
    } catch {
      rows.push(problem("checkout", id, "run_file_unreadable", "this run file can't be read"));
    }
  }
  return rows;
}

/**
 * The meta branch's run files that the checkout has no file for, parsed. Unparsed blobs are read in one batch. A file
 * over the size limit is not read, so its title is unknown: it is a problem row only when its name could be a run's
 * (a sidecar's has a second `.`, as in `<run id>.supervisor-result.md`), and is skipped otherwise.
 */
function metaRuns(meta: MetaRunSource, shadowed: ReadonlySet<string>): RunHistoryRow[] {
  const entries = meta.automate.map((e) => ({ ...e, id: e.id, name: e.path.slice(e.path.lastIndexOf("/") + 1) })).filter((e) => !shadowed.has(stem(e.name)));
  const unread = entries.filter((e) => e.size <= MAX_RUN_FILE_BYTES && !PARSED.has(`b:${e.id}`)).map((e) => e.id);
  const texts = unread.length === 0 ? new Map<string, string>() : meta.read(unread, MAX_RUN_FILE_BYTES);
  const rows: RunHistoryRow[] = [];
  for (const e of entries) {
    const id = stem(e.name);
    if (e.size > MAX_RUN_FILE_BYTES) {
      if (!id.includes(".")) rows.push(problem("meta", id, "run_file_too_large", `this run file on ${meta.branch} is larger than ${MAX_RUN_FILE_BYTES} bytes`));
      continue;
    }
    let row = PARSED.get(`b:${e.id}`);
    if (row === undefined) {
      const text = texts.get(e.id);
      if (text === undefined) {
        rows.push(problem("meta", id, "run_file_unreadable", `this run file on ${meta.branch} can't be read`));
        continue;
      }
      if (!text.startsWith(RUN_FILE_TITLE)) row = null;
      else if (!isRunId(id)) row = problem("meta", id, "run_file_name_unusable", "this run file's name is not a run id");
      else row = parseRunHistory(id, text, null, new Map(), "meta") ?? null;
      remember(PARSED, `b:${e.id}`, row);
    }
    if (row !== null) rows.push(row);
  }
  return rows;
}

/** Newest first by the date and time in the run id (`timeKey`), whatever its format; ties and undated ids by id. */
function newestFirst(a: { readonly run_id: string }, b: { readonly run_id: string }): number {
  const ka = timeKey(a.run_id);
  const kb = timeKey(b.run_id);
  if (ka !== kb) return ka < kb ? 1 : -1;
  return a.run_id < b.run_id ? 1 : a.run_id > b.run_id ? -1 : 0;
}

/**
 * Every run of `checkout`: its own `.supervisor/automate/` files and, when `meta` is given, its meta branch's (lc-7),
 * each run once (the checkout's file wins), newest first (`timeKey`). Plain name order is wrong across id formats:
 * `automate-…` sorts above `2026…`, and `2026-12-03-…` below `20261124-…`. A checkout folder that can't be listed is
 * `{ok: false}`; a meta branch that can't be read leaves the checkout's runs and says why in `meta`.
 */
export function collectRuns(checkout: string, meta?: MetaRunRead): RunCollection {
  const own = checkoutRuns(checkout);
  if (own === undefined) return { ok: false, reason: "run_folder_unreadable" };
  let state: MetaRunState = null;
  let fromMeta: RunHistoryRow[] = [];
  if (meta !== undefined && !meta.ok) state = { branch: meta.branch, error: meta.reason };
  if (meta !== undefined && meta.ok) {
    try {
      fromMeta = metaRuns(meta.meta, new Set(own.map((r) => r.run_id)));
      state = { branch: meta.meta.branch, commit: meta.meta.commit };
    } catch {
      state = { branch: meta.meta.branch, error: "git_failed" };
    }
  }
  return { ok: true, rows: [...own, ...fromMeta].sort(newestFirst), meta: state };
}

/** `rows` with each item's brief: the checkout's requirement file first, else the meta branch's at its commit. */
function withBriefs<R extends RunHistoryRow>(checkout: string, rows: readonly R[], meta: MetaRunRead | undefined): R[] {
  const briefs = new Map<string, string | null>();
  const paths = new Set<string>();
  for (const row of rows) if (row.kind === "run") for (const item of row.items) paths.add(item.path);
  const missing: string[] = [];
  for (const path of paths) {
    const text = requirementText(checkout, path);
    if (text !== undefined) briefs.set(path, briefIn(text));
    else if (insidePath(path) && path.endsWith(".md")) missing.push(path);
  }
  if (meta !== undefined && meta.ok && missing.length > 0) {
    try {
      const texts = meta.meta.read(missing.map((p) => `${meta.meta.commit}:${p}`), MAX_REQUIREMENT_BYTES);
      for (const path of missing) {
        const text = texts.get(`${meta.meta.commit}:${path}`);
        if (text !== undefined) briefs.set(path, briefIn(text));
      }
    } catch {
      // The meta branch can't be read now: those items show no brief, as the page's meta note says.
    }
  }
  return rows.map((row) => (row.kind === "run" ? { ...row, items: row.items.map((i) => ({ ...i, brief: briefs.get(i.path) ?? null })) } : row));
}

/** A run of the Automate runs page, or a row saying why a run file can't be read. */
export type RunPageRow = RunPageRun | RunHistoryProblem;

/** This checkout's run that is not done: it can still change (`running` or `paused`). A meta copy never changes here. */
export function runInProgress(row: RunHistoryRow): boolean {
  return row.kind === "run" && row.origin === "checkout" && row.status !== "done";
}

function laneRow(r: RunHistoryRun): RunLaneRow {
  const first = r.items[0];
  const current = r.items.find((i) => i.current);
  return {
    run_id: r.run_id,
    lane: r.lane?.lane ?? r.run_id,
    status: r.status,
    pause_reason: r.pause_reason,
    item: first?.path ?? null,
    check: first?.check ?? null,
    current_status: current?.current_status ?? null,
    prs: [...new Map(r.items.flatMap((i) => i.prs).map((p) => [p.url, p])).values()],
  };
}

/** Lane numbers in order: `L2` before `L10`. */
const laneNumber = (lane: string): number => Number(lane.slice(1));

/**
 * 2026-12-11 (owner): the Automate runs page's rows. Each lane run file nests under its parent run (`lane_runs`) when
 * the parent is read too; an orphan lane file (its parent's file is gone) stays a row of its own so nothing hides. Runs
 * in progress (`runInProgress`) come first, then the rest, each newest first (`rows` is already newest first).
 */
export function pageRows(rows: readonly RunHistoryRow[]): RunPageRow[] {
  const parents = new Set(rows.filter((r) => r.kind === "run" && r.lane === null).map((r) => r.run_id));
  const lanes = new Map<string, RunLaneRow[]>();
  for (const r of rows) {
    if (r.kind !== "run" || r.lane === null || !parents.has(r.lane.parent_run_id)) continue;
    const list = lanes.get(r.lane.parent_run_id) ?? [];
    list.push(laneRow(r));
    lanes.set(r.lane.parent_run_id, list);
  }
  const out: RunPageRow[] = [];
  for (const r of rows) {
    if (r.kind === "problem") out.push(r);
    else if (r.lane === null || !parents.has(r.lane.parent_run_id)) out.push({ ...r, lane_runs: (lanes.get(r.run_id) ?? []).sort((a, b) => laneNumber(a.lane) - laneNumber(b.lane)) });
  }
  return [...out.filter(runInProgress), ...out.filter((r) => !runInProgress(r))];
}

/**
 * One page of `checkout`'s runs (and its meta branch's, when `meta` is given), newest first, each item with its brief.
 * A folder that does not exist is no runs.
 */
export function readRunHistory(checkout: string, offset = 0, limit = RUN_HISTORY_DEFAULT_LIMIT, meta?: MetaRunRead): RunHistoryRead & { readonly meta?: MetaRunState } {
  const all = collectRuns(checkout, meta);
  if (!all.ok) return all;
  return { ok: true, page: { total: all.rows.length, offset, limit, runs: withBriefs(checkout, all.rows.slice(offset, offset + limit), meta) }, meta: all.meta };
}

// ---- lc-7: the plan docs --------------------------------------------------------------------------------------------

/** The most plan docs a read answers (a checkout holds tens). */
export const MAX_PLANS = 500;
const CHECKLIST_LINE = /^- \[( |x|X)\] (\S+\.md)\b/;

/**
 * A checklist entry as a repo path. Plan docs write it three ways: the full `.supervisor/requirements/<folder>/<file>.md`
 * (Product Owner's current template), a bare `<file>.md` beside the plan doc (older plans, e.g. auth-switch's), or
 * `<folder>/<file>.md` under `.supervisor/requirements/`. `undefined` for anything else: an absolute path, a `..`.
 */
function checklistPath(planPath: string, entry: string): string | undefined {
  const dir = planPath.includes("/") ? planPath.slice(0, planPath.lastIndexOf("/")) : "";
  const full = entry.startsWith(".supervisor/") ? entry : !entry.includes("/") ? (dir === "" ? entry : `${dir}/${entry}`) : `.supervisor/requirements/${entry}`;
  return insidePath(full) ? full : undefined;
}

/** A plan doc's text as a plan, without its runs. */
export function parsePlanDoc(path: string, text: string, origin: RunOrigin): Omit<BacklogPlan, "runs"> {
  const lines = text.split(/\r?\n/);
  const titleLine = lines.find((l) => l.startsWith("# "));
  const statusLine = lines.find((l) => l.startsWith("## Status:")) ?? null;
  // Every checklist line in the doc, under any heading, as Loomwright's `automate-helpers.sh resolve-backlog` (the
  // `resolve_backlog` function in `automate-helpers.d/intake.sh`) reads a backlog-doc source: a line that starts
  // `- [ ] ` or `- [x] ` at column 0, in file order. Observed, not only read off the script: Loomwright 18.29.0's
  // resolve-backlog run on the fixture in `automate-run-history-meta.test.ts` (2026-12-19) queued exactly the lines
  // this parser leaves unchecked. Reading only a `## Checklist`
  // section left a plan written under `## Order` with no items, so it showed as settled while the board read its items
  // open. An unchecked line carrying `✅` or `# Status: done` is done there, so it is checked here. A path named twice is
  // one item, checked only when every line naming it is (Loomwright queues it from any unchecked line).
  const items: BacklogPlanItem[] = [];
  const at = new Map<string, number>();
  for (const line of lines) {
    const m = CHECKLIST_LINE.exec(line);
    const item = m === null ? undefined : checklistPath(path, clean(m[2] as string));
    if (m === null || item === undefined) continue;
    const checked = m[1] !== " " || line.includes("\u2705") || line.includes("# Status: done");
    const seen = at.get(item);
    if (seen !== undefined) {
      if (!checked) items[seen] = { path: item, checked: false };
      continue;
    }
    if (items.length >= 200) continue;
    at.set(item, items.length);
    items.push({ path: item, checked });
  }
  return {
    kind: "plan",
    path,
    origin,
    title: titleLine === undefined ? "" : clean(titleLine.slice(2)),
    status: statusLine === null ? null : clean(statusLine.slice("## Status:".length).trim()),
    index: statusLine !== null && /^## Status:\s*done\b.*\bindex\b/i.test(statusLine),
    items,
  };
}

/** The checkout's own `_BACKLOG*.md` files under `.supervisor/requirements/` (four levels deep at most), parsed. */
function checkoutPlans(checkout: string): Omit<BacklogPlan, "runs">[] {
  const out: Omit<BacklogPlan, "runs">[] = [];
  const walk = (rel: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(join(checkout, rel));
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const childRel = `${rel}/${name}`;
      let st;
      try {
        st = lstatSync(join(checkout, childRel));
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4 && !name.startsWith(".")) walk(childRel, depth + 1);
      else if (st.isFile() && name.startsWith("_BACKLOG") && name.endsWith(".md") && st.size <= MAX_REQUIREMENT_BYTES) {
        const key = `f:${checkout}/${childRel}:${st.mtimeMs}:${st.size}`;
        let plan = PLANS.get(key);
        if (plan === undefined) {
          const text = requirementText(checkout, childRel);
          plan = remember(PLANS, key, text === undefined ? null : parsePlanDoc(childRel, text, "checkout"));
        }
        if (plan !== null) out.push(plan);
      }
    }
  };
  walk(".supervisor/requirements", 0);
  return out;
}

/**
 * An item file's own stamps, read as Loomwright 18.7.1's one status reader reads them (`automate-helpers.d/backlog.sh`,
 * the stamp step of its precedence, and `status-stamp.sh`). Lines inside a closed code fence are examples, never stamps. `kernel/test/automate-item-status-parity.test.ts` runs that
 * reader over the same files and fails when the two disagree, so a rule Loomwright changes shows up there.
 *   - A `done` / `done_with_escalation` stamp on ANY line outside a closed code fence ⇒ `done`, or `abandoned` when the
 *     last `## Status: done…` line is `done_with_escalation … ABANDONED`.
 *   - A FIRST status line `parked (merged … into X)` / `parked (split … into X)` ⇒ X's own status (`parkedInto`); any
 *     other `parked` ⇒ `parked`. Loomwright (18.3.0 to 18.7.1) needs a word between `(merged` and `into`: `parked (merged into X)`
 *     reads `parked` there, so it does here. A first line `proposed` ⇒ `proposed`.
 *   - A first line `brief-shipped` ⇒ `brief_shipped`; `pending` / `ready` ⇒ `open`; any other line ⇒ `unknown`.
 *   - No status line at all ⇒ null: the file says nothing.
 */
export type OwnItemStatus = { readonly status: ItemStatus | null } | { readonly parkedInto: string };

const DONE_STAMP = /^## Status:[\t\n\v\f\r ]*done(_with_escalation)?\b/;
const FIRST_LINE = (word: string): RegExp => new RegExp(`^## Status:[\\t\\n\\v\\f\\r ]*${word}([^A-Za-z0-9_-]|$)`);
const PARKED_LINE = FIRST_LINE("parked");
const PROPOSED_LINE = FIRST_LINE("proposed");
const SHIPPED_LINE = FIRST_LINE("brief-shipped");
const OPEN_LINE = FIRST_LINE("(pending|ready)");

/** The lines outside closed ``` / ~~~ fences, in order; a fence that never closes keeps its lines (`status_unfenced`). */
function unfenced(lines: readonly string[]): string[] {
  const out: string[] = [];
  let inFence = false;
  let held: string[] = [];
  for (const line of lines) {
    if (line.startsWith("```") || line.startsWith("~~~")) {
      held = [];
      inFence = !inFence;
    } else if (inFence) held.push(line);
    else out.push(line);
  }
  return inFence ? [...out, ...held] : out;
}

/** The X of a first line `parked (merged … into X)` / `parked (split … into X)`, else "" (`_bl_classify`'s parse). */
function parkedTarget(first: string): string {
  // Bash's `*"(merged "*" into "*` needs " into " AFTER "(merged ": the space ending "(merged " can't be reused, so
  // `parked (merged into X)` is not followed there (it reads `parked`), and must not be here.
  const after = (open: string): boolean => {
    const i = first.indexOf(open);
    return i >= 0 && first.indexOf(" into ", i + open.length) >= 0;
  };
  if (!after("(merged ") && !after("(split ")) return "";
  const x = first.slice(first.indexOf(" into ") + " into ".length);
  if (x.startsWith("`")) {
    const rest = x.slice(1);
    const close = rest.indexOf("`");
    return close < 0 ? rest : rest.slice(0, close);
  }
  const word = x.split(" ")[0] ?? "";
  return word.split(/[),;]/)[0] ?? "";
}

/** An item file's own stamps (see `OwnItemStatus`). */
export function ownItemStatus(text: string): OwnItemStatus {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  // Every rule reads only lines outside closed fences: a quoted example never decides the state (Loomwright 18.7.1,
  // `backlog.sh` + `_rs_first_status_open`; 18.3.0 still read `first` and `lastDone` from fenced lines). Fixtures a/28-30.
  const kept = unfenced(lines);
  let first: string | null = null;
  let lastDone: string | null = null;
  for (const line of kept) {
    if (!line.startsWith("## Status:")) continue;
    if (first === null) first = line;
    if (/^## Status:[\t ]*done/.test(line)) lastDone = line;
  }
  if (first === null) return { status: null };
  if (kept.some((l) => DONE_STAMP.test(l))) return { status: lastDone !== null && /done_with_escalation.* ABANDONED/.test(lastDone) ? "abandoned" : "done" };
  if (PARKED_LINE.test(first)) {
    const target = parkedTarget(first);
    return target === "" ? { status: "parked" } : { parkedInto: target };
  }
  if (PROPOSED_LINE.test(first)) return { status: "proposed" };
  if (SHIPPED_LINE.test(first)) return { status: "brief_shipped" };
  if (OPEN_LINE.test(first)) return { status: "open" };
  return { status: "unknown" };
}

/** An item file's own status with no other file to read: a parked item's target is not followed (`parked`). */
export function itemStatusOf(text: string): ItemStatus | null {
  const own = ownItemStatus(text);
  return "status" in own ? own.status : "parked";
}

/** The most parked hops followed before an item reads `unknown`, as Loomwright's reader. */
const MAX_PARKED_HOPS = 8;

/** Own statuses by blob id or `f:<path>:<mtime>:<size>`, so a repeated read parses only what changed. */
const STATUSES = new Map<string, OwnItemStatus | null>();

/**
 * The file names Loomwright leaves out of its item set (`_rs_skip_path`): `00-*` overviews, `_*` notes, `README*`, and
 * everything under an `operator-run/` folder (work the owner runs by hand). `*-plan.md` directly under
 * `.supervisor/requirements/` is skipped there too; folder backlogs never list that folder.
 */
export function isNotAnItem(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.startsWith("00-") || name.startsWith("_") || name.startsWith("README") || path.includes("/operator-run/");
}

/** Whether a requirements folder (repo path) is Loomwright's drafts folder, which is never a backlog. */
const isDraftsFolder = (dir: string): boolean => dir === ".supervisor/requirements/proposed" || dir.startsWith(".supervisor/requirements/proposed/");

/** A folder backlog: the folder and its requirement files (`*.md` not starting with `_`), sorted. */
function folderPlan(dir: string, files: readonly string[], origin: RunOrigin): Omit<BacklogPlan, "runs"> {
  return {
    kind: "folder",
    path: dir,
    origin,
    title: dir.replace(/^\.supervisor\/requirements\//, ""),
    status: null,
    index: false,
    items: [...files].sort().slice(0, 200).map((f) => ({ path: f, checked: false })),
  };
}

/**
 * lc-9: every requirement folder of the checkout and its meta branch (each once, the checkout's wins) that holds
 * requirement files and no `_BACKLOG*.md`, never `proposed/`, as folder backlogs.
 */
function folderPlans(checkout: string, meta: MetaRunRead | undefined): Omit<BacklogPlan, "runs">[] {
  const dirs = new Map<string, { files: string[]; plan: boolean; origin: RunOrigin }>();
  const note = (path: string, origin: RunOrigin): void => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (dir === ".supervisor/requirements" || isDraftsFolder(dir)) return;
    const name = path.slice(path.lastIndexOf("/") + 1);
    const at = dirs.get(dir) ?? { files: [], plan: false, origin };
    if (at.origin !== origin && origin === "meta") return; // the checkout's folder wins
    if (name.startsWith("_BACKLOG")) at.plan = true;
    else if (!isNotAnItem(path) && !at.files.includes(path)) at.files.push(path);
    dirs.set(dir, at);
  };
  const walk = (rel: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(join(checkout, rel));
    } catch {
      return;
    }
    for (const name of names) {
      const childRel = `${rel}/${name}`;
      let st;
      try {
        st = lstatSync(join(checkout, childRel));
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4 && !name.startsWith(".")) walk(childRel, depth + 1);
      else if (st.isFile() && name.endsWith(".md")) note(childRel, "checkout");
    }
  };
  walk(".supervisor/requirements", 0);
  const local = new Set(dirs.keys());
  if (meta !== undefined && meta.ok) {
    for (const e of meta.meta.requirements) {
      const dir = e.path.slice(0, e.path.lastIndexOf("/"));
      if (!local.has(dir)) note(e.path, "meta");
    }
  }
  return [...dirs.entries()].filter(([, d]) => !d.plan && d.files.length > 0).map(([dir, d]) => folderPlan(dir, d.files, d.origin));
}

/**
 * lc-9: each path's own status, from the checkout's file, else the meta branch's (one batch for what isn't cached). A
 * parked item reads the status of the item it was merged or split into, followed as Loomwright follows it.
 */
function itemStatuses(checkout: string, paths: readonly string[], meta: MetaRunRead | undefined): Map<string, ItemStatus | null> {
  const metaIds = new Map<string, string>();
  if (meta !== undefined && meta.ok) for (const e of meta.meta.requirements) if (e.size <= MAX_REQUIREMENT_BYTES) metaIds.set(e.path, e.id);
  const own = new Map<string, OwnItemStatus | null>();
  /** Reads the own statuses of `wanted`: cached, the checkout's file, else one batch from the meta branch. */
  const load = (wanted: readonly string[]): void => {
    const unread: string[] = [];
    for (const path of wanted) {
      if (own.has(path) || !insidePath(path)) continue;
      try {
        const st = lstatSync(join(checkout, path));
        if (st.isFile() && st.size <= MAX_REQUIREMENT_BYTES) {
          const key = `f:${checkout}/${path}:${st.mtimeMs}:${st.size}`;
          let status = STATUSES.get(key);
          if (status === undefined) {
            const text = requirementText(checkout, path);
            status = remember(STATUSES, key, text === undefined ? null : ownItemStatus(text));
          }
          own.set(path, status);
          continue;
        }
      } catch {
        // not in the checkout: the meta branch's copy, below
      }
      const id = metaIds.get(path);
      if (id === undefined) continue;
      const cached = STATUSES.get(`b:${id}`);
      if (cached !== undefined) own.set(path, cached);
      else unread.push(path);
    }
    if (unread.length > 0 && meta !== undefined && meta.ok) {
      try {
        const texts = meta.meta.read(unread.map((p) => metaIds.get(p) as string), MAX_REQUIREMENT_BYTES);
        for (const path of unread) {
          const id = metaIds.get(path) as string;
          const text = texts.get(id);
          own.set(path, remember(STATUSES, `b:${id}`, text === undefined ? null : ownItemStatus(text)));
        }
      } catch {
        // The meta branch can't be read now: those items show no status of their own.
      }
    }
  };
  /** Whether `path` is a file of the checkout or the meta branch. */
  const exists = (path: string): boolean => {
    if (!insidePath(path)) return false;
    if (metaIds.has(path)) return true;
    try {
      return lstatSync(join(checkout, path)).isFile();
    } catch {
      return false;
    }
  };
  /** A parked item's target, where Loomwright looks for it: under the requirements tree, the item's folder, the root. */
  const target = (x: string, from: string): string | null => {
    const dir = from.slice(0, from.lastIndexOf("/"));
    for (const base of [`.supervisor/requirements/${x}`, `${dir}/${x}`, x]) {
      if (exists(base)) return base;
      if (exists(`${base}.md`)) return `${base}.md`;
    }
    return null;
  };
  const resolve = (path: string, chain: readonly string[]): ItemStatus | null => {
    const status = own.get(path) ?? null;
    if (status === null) return null;
    if ("status" in status) return status.status;
    const next = target(status.parkedInto, path);
    if (next === null) return "parked";
    if (chain.includes(next) || chain.length >= MAX_PARKED_HOPS) return "unknown";
    load([next]);
    return resolve(next, [...chain, path]);
  };
  load(paths);
  const out = new Map<string, ItemStatus | null>();
  for (const path of paths) if (own.has(path)) out.set(path, resolve(path, []));
  return out;
}

/**
 * What `runs` (newest first) say about one item: `run_check` and `queued_in` (`BacklogPlanItem`). The newest run that
 * queued it has its latest check-off. A lane's run file answers only when its parent run doesn't name the item (D186):
 * the parent's row is the item's, and a put-off lane leaves an unchecked copy behind after a later lane finished it.
 */
function runFactsOf(runs: readonly RunHistoryRun[]): (path: string) => { readonly run_check: RunItemCheck | null; readonly run_checked_in: string | null; readonly queued_in: string | null } {
  const checks = new Map(runs.map((r) => [r.run_id, new Map([...r.items].reverse().map((i) => [i.path, i.check]))]));
  const checkIn = (r: RunHistoryRun, path: string): RunItemCheck | undefined => checks.get(r.run_id)?.get(path);
  return (path) => {
    const run = runs.find((r) => checkIn(r, path) !== undefined && (r.lane === null || checks.get(r.lane.parent_run_id)?.has(path) !== true));
    const holder = runs.find((r) => r.lane === null && r.origin === "checkout" && r.status !== "done" && r.items.some((i) => i.path === path && i.check === "open"));
    return { run_check: run === undefined ? null : (checkIn(run, path) ?? null), run_checked_in: run?.run_id ?? null, queued_in: holder?.run_id ?? null };
  };
}

/**
 * D186: what the runs and the items' own files say about `paths` now, for a reader that has its own plan docs (the
 * Requirements tab): the same facts `readBacklogPlans` gives each plan item. No run facts when the run folder can't be read.
 */
export function readItemFacts(checkout: string, paths: readonly string[], meta?: MetaRunRead): (path: string) => Required<Pick<BacklogPlanItem, "run_check" | "run_checked_in" | "status" | "queued_in">> {
  const wanted = [...new Set(paths)];
  if (wanted.length === 0) return () => ({ run_check: null, run_checked_in: null, status: null, queued_in: null });
  const all = collectRuns(checkout, meta);
  const facts = runFactsOf(all.ok ? all.rows.filter((r): r is RunHistoryRun => r.kind === "run") : []);
  const statuses = itemStatuses(checkout, wanted, meta);
  return (path) => ({ ...facts(path), status: statuses.get(path) ?? null });
}

/** D295: one item as a run's Queue holds it. */
export interface HeldItem extends Pick<RunHistoryItem, "path" | "check" | "reason" | "current" | "current_status"> {
  /** Its place in the Queue, from 1. */
  readonly place: number;
  /** Its newest own PR, else the newest wave PR that carried it, else null. */
  readonly pr: RunHistoryPr | null;
}

/** D295: a run with the items an "also in another run" mark may name it for. */
export interface HoldingRun extends Pick<RunHistoryRun, "run_id" | "title" | "status" | "origin"> {
  /** How many items its Queue has. */
  readonly total: number;
  readonly items: readonly HeldItem[];
}

/**
 * D295: the runs that hold the project's items, newest first, so a row can say which others it is in. A lane's run file
 * is its parent's (as in `runFactsOf`).
 *
 * - An unfinished run of this checkout: every item of its Queue, whatever its check-off.
 * - A finished run: only an item it built (its check-off is `done`) that is still open somewhere: another unfinished run
 *   holds it unchecked, or its own file isn't done or abandoned. The newest such run of each item, and no other: any
 *   further one is history.
 */
export function readHoldingRuns(checkout: string, meta?: MetaRunRead): readonly HoldingRun[] {
  const all = collectRuns(checkout, meta);
  if (!all.ok) return [];
  const runs = all.rows.filter((r): r is RunHistoryRun => r.kind === "run" && r.lane === null);
  const unfinished = (r: RunHistoryRun): boolean => r.origin === "checkout" && r.status !== "done";
  const heldOpen = new Set(runs.filter(unfinished).flatMap((r) => r.items.filter((i) => i.check === "open").map((i) => i.path)));
  const built = new Map<string, string>();
  for (const r of runs) if (r.status === "done") for (const i of r.items) if (i.check === "done" && !built.has(i.path)) built.set(i.path, r.run_id);
  const statuses = itemStatuses(checkout, [...built.keys()].filter((p) => !heldOpen.has(p)), meta);
  const stillOpen = (path: string): boolean => {
    if (heldOpen.has(path)) return true;
    const status = statuses.get(path) ?? null;
    return status !== null && status !== "done" && status !== "abandoned";
  };
  return runs.flatMap((r): HoldingRun[] => {
    const keep = unfinished(r) ? () => true : (i: RunHistoryItem) => built.get(i.path) === r.run_id && i.check === "done" && stillOpen(i.path);
    const items = r.items.flatMap((i, index): HeldItem[] => {
      if (!keep(i)) return [];
      const own = i.prs.filter((p) => p.kind === "item");
      return [{ path: i.path, check: i.check, reason: i.reason, current: i.current, current_status: i.current_status, place: index + 1, pr: own.at(-1) ?? i.prs.at(-1) ?? null }];
    });
    return items.length === 0 ? [] : [{ run_id: r.run_id, title: r.title, status: r.status, origin: r.origin, total: r.items.length, items }];
  });
}

/**
 * Every plan doc of `checkout` and its meta branch (each path once, the checkout's wins), newest first by the date in
 * its name, each with the runs in `rows` that worked on it: a run whose `## Source` names the doc, or whose Queue
 * names one of its items.
 */
export function readBacklogPlans(checkout: string, rows: readonly RunHistoryRow[], meta?: MetaRunRead): BacklogPlan[] {
  const own = checkoutPlans(checkout);
  const seen = new Set(own.map((p) => p.path));
  const plans = [...own];
  if (meta !== undefined && meta.ok) {
    const entries = meta.meta.planDocs.filter((e) => !seen.has(e.path) && e.size <= MAX_REQUIREMENT_BYTES && insidePath(e.path));
    const unread = entries.filter((e) => !PLANS.has(`b:${e.id}`)).map((e) => e.id);
    let texts: ReadonlyMap<string, string> = new Map();
    try {
      texts = unread.length === 0 ? texts : meta.meta.read(unread, MAX_REQUIREMENT_BYTES);
    } catch {
      texts = new Map();
    }
    for (const e of entries) {
      let plan = PLANS.get(`b:${e.id}`);
      if (plan === undefined) {
        const text = texts.get(e.id);
        if (text === undefined) continue;
        plan = remember(PLANS, `b:${e.id}`, parsePlanDoc(e.path, text, "meta"));
      }
      if (plan !== null) plans.push(plan);
    }
  }
  // lc-9: requirement folders with no plan doc are backlogs too, after the dated plan docs.
  plans.push(...folderPlans(checkout, meta));
  const runs = rows.filter((r): r is RunHistoryRun => r.kind === "run");
  const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  // Sort and cut first, then read item statuses for exactly the plans answered (never a pre-sort slice).
  const answered = plans
    .sort((a, b) => {
      const ka = timeKey(base(a.path));
      const kb = timeKey(base(b.path));
      if (ka !== kb) return ka < kb ? 1 : -1;
      return a.path < b.path ? 1 : a.path > b.path ? -1 : 0;
    })
    .slice(0, MAX_PLANS);
  const statuses = itemStatuses(checkout, [...new Set(answered.flatMap((p) => p.items.map((i) => i.path)))], meta);
  const facts = runFactsOf(runs);
  return answered.map((plan) => {
      const items = new Set(plan.items.map((i) => i.path));
      return {
        ...plan,
        items: plan.items.map((i) => ({ ...i, ...facts(i.path), status: statuses.get(i.path) ?? null })),
        runs: runs.flatMap((r): BacklogPlanRun[] => {
          // A lane's run file is its parent's lane, never a plan's run (seen live: `-L5` claimed four plans' rows).
          if (r.lane !== null) return [];
          const own =
            (plan.kind === "plan" && r.source?.kind === "backlog" && r.source.value === plan.path) ||
            (plan.kind === "folder" && r.source?.kind === "folder" && r.source.value.replace(/\/+$/, "") === plan.path);
          const shared = new Set(r.items.filter((i) => items.has(i.path)).map((i) => i.path)).size;
          if (!own && shared === 0) return [];
          return [{ run_id: r.run_id, status: r.status, origin: r.origin, parallel: r.parallel, waves: r.waves, own, shared_items: shared }];
        }),
      };
    });
}

/** One page of the Automate runs tab: runs with their lanes nested, in progress first (`pageRows`). */
export interface RunPage {
  /** Rows on every page together (lane run files nested under a parent are not rows). */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly runs: readonly RunPageRow[];
}

/** lc-7: the Automate runs tab's whole read: one page of runs, the meta branch's state, and every plan doc. */
export type AutomateHistoryRead =
  | { readonly ok: true; readonly page: RunPage; readonly meta: MetaRunState; readonly plans: readonly BacklogPlan[] }
  | { readonly ok: false; readonly reason: string };

/** The longest search a read takes (lc-8). */
export const MAX_RUN_QUERY = 200;

/** A row's searchable text (lc-8): what the tab shows of it, lower-cased. */
function runText(row: RunHistoryRow): string {
  if (row.kind === "problem") return `${row.run_id} ${row.error} ${row.message}`.toLowerCase();
  const parts: string[] = [row.run_id, row.title, row.status, row.pause_reason ?? "", row.source?.value ?? "", row.origin];
  for (const i of row.items) parts.push(i.path, i.check, i.reason ?? "", i.branch ?? "", i.current_status ?? "", ...i.prs.map((pr) => `#${pr.number}`));
  return parts.join(" ").toLowerCase();
}

/** Whether `row` holds every space-separated term of `query` (case-insensitive); an empty query holds for every row. */
export function runMatches(row: RunHistoryRow, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t !== "");
  if (terms.length === 0) return true;
  const text = runText(row);
  return terms.every((t) => text.includes(t));
}

/**
 * Collects `checkout`'s runs once (and its meta branch's), then answers one page of those matching `query` (lc-8: every
 * run is searched, not only the page) and every plan doc. Lanes nest under their parent and runs in progress come first
 * (`pageRows`); a run matches when it or one of its lanes does. `total` counts the matching rows.
 */
export function readAutomateHistory(checkout: string, offset = 0, limit = RUN_HISTORY_DEFAULT_LIMIT, meta?: MetaRunRead, query = ""): AutomateHistoryRead {
  const all = collectRuns(checkout, meta);
  if (!all.ok) return all;
  const nested = pageRows(all.rows);
  const byId = new Map(all.rows.map((r) => [r.run_id, r]));
  const rows =
    query.trim() === ""
      ? nested
      : nested.filter((r) => runMatches(r, query) || (r.kind === "run" && r.lane_runs.some((l) => { const lane = byId.get(l.run_id); return lane !== undefined && runMatches(lane, query); })));
  return {
    ok: true,
    page: { total: rows.length, offset, limit, runs: withBriefs(checkout, rows.slice(offset, offset + limit), meta) },
    meta: all.meta,
    plans: readBacklogPlans(checkout, all.rows, meta),
  };
}

// ---- lc-9: one run's details, read when the owner opens it ------------------------------------------------------------

/** The most `## Progress` lines a run's details answer: the newest are kept, and the answer says how many were cut. */
export const MAX_PROGRESS_LINES = 1000;

/** One `## Progress` line: its time (`null` when the line carries none) and the rest, cut to one line. */
export interface RunProgressLine {
  readonly at: string | null;
  readonly text: string;
}

/** Everything one run file says (lc-9): the run row (with briefs), its config, its `## Current` block, its timeline. */
export interface RunDetail {
  readonly run: RunHistoryRun;
  /** The meta branch and commit it was read at, when it came from there. */
  readonly meta: { readonly branch: string; readonly commit: string } | null;
  /** `## Run Config`'s `- ` lines. */
  readonly config: readonly string[];
  /** `## Current`'s `- ` lines. */
  readonly current: readonly string[];
  /** `## Progress`, in file order (the newest `MAX_PROGRESS_LINES` when longer). */
  readonly progress: readonly RunProgressLine[];
  /** How many older Progress lines were left out. */
  readonly progress_cut: number;
}

export type RunDetailRead =
  | { readonly ok: true; readonly detail: RunDetail }
  | { readonly ok: false; readonly error: "invalid_input" | "not_found" | "run_file_unreadable" | "run_file_too_large" | "run_file_malformed"; readonly message: string };

/** `- ` lines of section `name`, each cut to one line. */
const bulletLines = (lines: readonly string[], name: string): string[] => (section(lines, name) ?? []).filter((l) => l.startsWith("- ")).map((l) => clean(l.slice(2)));

/**
 * One run of `checkout` by id, with everything its file says: the checkout's own file, else the meta branch's. Read
 * only; it never changes what `./run-state.ts` reads.
 */
export function readRunDetail(checkout: string, runId: string, meta?: MetaRunRead): RunDetailRead {
  if (!isRunId(runId)) return { ok: false, error: "invalid_input", message: "that is not a run id" };
  const name = `${runId}.md`;
  let text: string | undefined;
  let origin: RunOrigin = "checkout";
  try {
    const path = join(checkout, ".supervisor", "automate", name);
    const st = lstatSync(path);
    if (st.isFile()) {
      if (st.size > MAX_RUN_FILE_BYTES) return { ok: false, error: "run_file_too_large", message: `this run file is larger than ${MAX_RUN_FILE_BYTES} bytes` };
      text = readRunText(path);
    }
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") return { ok: false, error: "run_file_unreadable", message: "this run file can't be read" };
  }
  if (text === undefined && meta !== undefined && meta.ok) {
    const entry = meta.meta.automate.find((e) => e.path === `.supervisor/automate/${name}`);
    if (entry !== undefined) {
      if (entry.size > MAX_RUN_FILE_BYTES) return { ok: false, error: "run_file_too_large", message: `this run file on ${meta.meta.branch} is larger than ${MAX_RUN_FILE_BYTES} bytes` };
      try {
        text = meta.meta.read([entry.id], MAX_RUN_FILE_BYTES).get(entry.id);
      } catch {
        return { ok: false, error: "run_file_unreadable", message: `this run file on ${meta.meta.branch} can't be read` };
      }
      origin = "meta";
    }
  }
  if (text === undefined || !text.startsWith(RUN_FILE_TITLE)) return { ok: false, error: "not_found", message: `no run ${runId} in this workspace` };
  const row = parseRunHistory(runId, text, null, new Map(), origin);
  if (row === undefined || row.kind !== "run") return { ok: false, error: "run_file_malformed", message: row?.kind === "problem" ? row.message : "this run file can't be read as a run" };
  const [run] = withBriefs(checkout, [row], meta) as [RunHistoryRun];
  const lines = text.split(/\r?\n/);
  const all = (section(lines, "Progress") ?? []).filter((l) => l.startsWith("- ")).map((l) => {
    const at = PROGRESS_TIME.exec(l)?.[1] ?? null;
    return { at, text: clean(at === null ? l.slice(2) : l.slice(2 + at.length).trim()) };
  });
  const cut = Math.max(0, all.length - MAX_PROGRESS_LINES);
  return {
    ok: true,
    detail: {
      run,
      meta: origin === "meta" && meta !== undefined && meta.ok ? { branch: meta.meta.branch, commit: meta.meta.commit } : null,
      config: bulletLines(lines, "Run Config"),
      current: bulletLines(lines, "Current"),
      progress: all.slice(cut),
      progress_cut: cut,
    },
  };
}
