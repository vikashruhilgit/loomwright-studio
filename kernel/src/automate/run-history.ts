// Every `/automate` run in a checkout, newest first, with each run's Queue items (lc-6). Read only: nothing here
// writes a run file, starts a run or touches the lock; `./run-state.ts` stays the answer to "is a run live".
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
// CLI-safe: `node:` builtins and `./run-state.ts` / `./text-rules.ts` only.
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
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

export interface RunHistoryRun {
  readonly kind: "run";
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
}

/** A run file this reader could not read: one row that says why. */
export interface RunHistoryProblem {
  readonly kind: "problem";
  readonly run_id: string;
  readonly error: "run_file_unreadable" | "run_file_too_large" | "run_file_malformed" | "run_file_name_unusable";
  readonly message: string;
}

export type RunHistoryRow = RunHistoryRun | RunHistoryProblem;

export interface RunHistoryPage {
  /** Run files in the checkout (rows on every page together). */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly runs: readonly RunHistoryRow[];
}

export type RunHistoryRead = { readonly ok: true; readonly page: RunHistoryPage } | { readonly ok: false; readonly reason: string };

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

/** Whether `line` names `path` as a whole path (not a longer one it is the start of). */
function names(line: string, path: string): boolean {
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

/** The brief an item's done stamp records (`- **Brief:** .supervisor/jobs/…md`), read once per path. */
function briefOf(checkout: string, path: string, cache: Map<string, string | null>): string | null {
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  let brief: string | null = null;
  try {
    if (insidePath(path) && path.endsWith(".md")) {
      const file = join(checkout, path);
      const st = lstatSync(file);
      if (st.isFile() && st.size <= MAX_REQUIREMENT_BYTES) {
        for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
          const m = /^- \*\*Brief:\*\*\s*(\S+)\s*$/.exec(line);
          if (m !== null) brief = m[1] as string;
        }
        if (brief !== null && !(insidePath(brief) && /^\.supervisor\/jobs\/[A-Za-z0-9._/-]+\.md$/.test(brief))) brief = null;
      }
    }
  } catch {
    brief = null;
  }
  cache.set(path, brief);
  return brief;
}

/**
 * One run file's text as a history row (`checkout` is read only for each item's brief). A text with no title is
 * `undefined` (not a run file); one with no `## Status:` or `## Queue` is a `run_file_malformed` problem row.
 */
export function parseRunHistory(runId: string, text: string, checkout: string | null, briefs: Map<string, string | null> = new Map()): RunHistoryRow | undefined {
  const run = parseRunFile(runId, text);
  if (run === undefined) return undefined;
  const lines = text.split(/\r?\n/);
  const queue = section(lines, "Queue");
  if (queue === null || !lines.some((l) => l.startsWith("## Status:"))) {
    return { kind: "problem", run_id: runId, error: "run_file_malformed", message: "this run file has no `## Status:` or `## Queue` section" };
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
    const item = queued.find((q) => names(line, q.path));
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
    for (const q of queued) if (names(line, q.path)) for (const u of urls) add(q.path, u, "item");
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
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * One page of `checkout`'s runs, newest first (by the date and time in the run id, `timeKey`). Only the page's run
 * files are read in full; every other file in the folder is checked for its title only. A folder that does not exist
 * is no runs.
 */
export function readRunHistory(checkout: string, offset = 0, limit = RUN_HISTORY_DEFAULT_LIMIT): RunHistoryRead {
  const dir = join(checkout, ".supervisor", "automate");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md"));
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") return { ok: false, reason: "run_folder_unreadable" };
    names = [];
  }
  // Each candidate: a run file by its title, or a problem when it can't even be opened.
  const found: { name: string; problem: RunHistoryProblem | null }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    const id = name.slice(0, -".md".length);
    try {
      if (!lstatSync(path).isFile()) continue;
      if (!head(path, RUN_FILE_TITLE.length + 1).startsWith(RUN_FILE_TITLE)) continue;
      found.push({ name, problem: null });
    } catch {
      found.push({ name, problem: { kind: "problem", run_id: clean(id), error: "run_file_unreadable", message: "this file can't be read" } });
    }
  }
  // Newest first by the date and time each id carries (`timeKey`), whatever its format; ties and ids with no date by
  // name. Plain name order is wrong across formats: `automate-…` sorts above `2026…`, and `2026-12-03-…` below `20261124-…`.
  found.sort((a, b) => {
    const ka = timeKey(a.name);
    const kb = timeKey(b.name);
    if (ka !== kb) return ka < kb ? 1 : -1;
    return a.name < b.name ? 1 : a.name > b.name ? -1 : 0;
  });
  const briefs = new Map<string, string | null>();
  const runs: RunHistoryRow[] = found.slice(offset, offset + limit).map(({ name, problem }) => {
    if (problem !== null) return problem;
    const id = name.slice(0, -".md".length);
    if (!isRunId(id)) return { kind: "problem", run_id: clean(id), error: "run_file_name_unusable", message: "this run file's name is not a run id" };
    try {
      const path = join(dir, name);
      if (lstatSync(path).size > MAX_RUN_FILE_BYTES) return { kind: "problem", run_id: id, error: "run_file_too_large", message: `this run file is larger than ${MAX_RUN_FILE_BYTES} bytes` };
      return parseRunHistory(id, readFileSync(path, "utf8"), checkout, briefs) ?? { kind: "problem", run_id: id, error: "run_file_malformed", message: "this file lost its run title" };
    } catch {
      return { kind: "problem", run_id: id, error: "run_file_unreadable", message: "this run file can't be read" };
    }
  });
  return { ok: true, page: { total: found.length, offset, limit, runs } };
}
