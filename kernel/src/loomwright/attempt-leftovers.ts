// The Loomwright half of the owner's "Discard attempt" (phase 8 item 23s): what a failed run attempt left in
// Loomwright's own files, cleared only through Loomwright's own janitor (invariant 4: Studio never edits, moves or
// deletes a Loomwright file itself).
//
// - `readJanitor` runs `janitor-report.sh --json --root <checkout>` (read only). A run that fails, prints what is
//   not JSON, or answers a top-level `error` (no `jq`: `{"schema_version":1,"error":"jq not found …"}`) or no
//   `groups` array is unreadable, never "nothing left".
// - `sortJanitorRows` keeps the rows whose `what` or `evidence` names the run id or an attempt branch. Only the rows
//   whose action is in `DISCARD_ACTIONS` are acted on: `config-restore` and `lock-reclaim` act on their own row
//   alone. `sweep-apply` and `worktree-prune` have no per-path filter (picking any one row applies the whole set,
//   other runs' worktrees included), so they and every other action are shown, never acted
//   (`not_acted_by_discard: <action>`, the owner's /janitor). A row janitor itself marks `none` is shown with its
//   reason (`janitor_no_action: <reason>`). `force-unlock` is never used.
// - `actJanitor` runs `janitor-report.sh act --confirm --root <checkout> <ids>…`. Act always exits 0, a refusal
//   too, so each row's outcome is read from its output lines, and an act line is `done` only once a fresh `--json`
//   read no longer lists that row. With `CI` set act prints one report-only line and acts on nothing: that row is
//   `skipped`. The kernel never unsets `CI` (that guard is Loomwright's).
// - `readSupervisorState` reads, never writes, `<checkout>/.supervisor/state.md`. Loomwright 18.1.2 has no
//   sanctioned close for a stranded Supervisor run (gap 2: `close-stranded-run.sh` runs only as its session's
//   SessionEnd hook, and janitor lists no stale `running` state.md), so a non-terminal one is shown and filed as a
//   finding by the route, and left as it is: writing a `session_end` would forge Loomwright's log.
//
// The script runs from the newest kernel run session's `loomwright_path`, through an injectable runner, the way
// `run-lock.ts` runs `run-lock.sh`. It is asynchronous with a long timeout: one janitor read took 37.7 s on the
// owner's Mac (2026-11-28, `docs/evidence/23s-discard-attempt.md`), and a synchronous call would stop the kernel
// daemon serving every other session that long. Every value read from janitor or state.md is untrusted data, cut
// to one short line and never interpreted.
import { readRunText } from "../fence/read-plain.js";
import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { execWork } from "../sessions/work-user.js";
import { oneReason } from "./attempt-branch.js";
import type { StepOutcome } from "./attempt-branch.js";

/** The janitor actions a Discard runs: each acts on its own row only. Every other action is the owner's /janitor. */
export const DISCARD_ACTIONS: readonly string[] = Object.freeze(["config-restore", "lock-reclaim"]);

/** Text in a `janitor: act <id> — …` line that reports the helper failed: such a row is `failed`, never `done`. */
export const FAILED_ACT_MARKERS: readonly string[] = Object.freeze(["config-restore: failed", "lock-reclaim: acquire refused"]);

/** The start of act's refusal line (then `<id> — <why>`, or ` — <why>` for the whole call). */
const REFUSED_PREFIX = "janitor: refused ";

/** The start of act's executed-row line (`janitor: act <id> — <action>: <output>`). */
const ACT_PREFIX = "janitor: act ";

/** The separator janitor writes between a row id and its text. */
const DASH = " — ";

/** The reason prefix of a matching row janitor itself marks `none`. */
const NO_ACTION = "janitor_no_action";

/** One janitor call's timeout: a report took 37.7 s and an act 36.9 s in the 2026-11-28 probe. */
const JANITOR_TIMEOUT_MS = 120_000;

/** The largest state.md read (a Supervisor state file is a few KiB). */
const MAX_STATE_BYTES = 1024 * 1024;

/** The Supervisor statuses after which nothing goes on (Loomwright's `state-management` schema). */
export const TERMINAL_SUPERVISOR_STATUSES: readonly string[] = Object.freeze(["completed", "completed_with_escalation", "failed"]);

/**
 * How long a stopped script (its `signal` aborted) has to end after its SIGTERM before it is sent SIGKILL. The
 * session manager's Stop has the same shape: a graceful end, then the kill.
 */
export const SCRIPT_STOP_GRACE_MS = 5_000;

/**
 * Runs a Loomwright script; injectable for tests. Resolves stdout, rejects on a non-zero exit or a timeout. Two
 * optional signals (lc-2's cockpit passes both so the kill switch and the owner's per-run Stop and Kill can end a
 * guarded script): an aborted `signal` stops it (SIGTERM, then SIGKILL after `SCRIPT_STOP_GRACE_MS`), an aborted
 * `killSignal` kills it at once (SIGKILL, cutting a stop's grace short). Either rejects with `name: "AbortError"`, as
 * `execFile` does.
 */
export type JanitorRunner = (script: string, args: readonly string[], cwd: string, signal?: AbortSignal, killSignal?: AbortSignal) => Promise<string>;

const abortError = (): Error => Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" });

/**
 * The real runner: `bash <script> <args>` in `cwd`, with `JANITOR_TIMEOUT_MS`. `signal` sends the script's `bash`
 * SIGTERM and, if it has not ended `SCRIPT_STOP_GRACE_MS` later, SIGKILL; `killSignal` sends SIGKILL at once.
 */
export const runJanitorScript: JanitorRunner = (script, args, cwd, signal, killSignal) =>
  new Promise((done, fail) => {
    if (signal?.aborted === true || killSignal?.aborted === true) {
      fail(abortError());
      return;
    }
    let grace: ReturnType<typeof setTimeout> | undefined;
    const child = execWork("bash", [script, ...args], { cwd, encoding: "utf8", timeout: JANITOR_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (grace !== undefined) clearTimeout(grace);
      signal?.removeEventListener("abort", onStop);
      killSignal?.removeEventListener("abort", onKill);
      if (signal?.aborted === true || killSignal?.aborted === true) fail(Object.assign(abortError(), { stderr }));
      else if (err === null) done(stdout);
      else fail(Object.assign(err, { stderr }));
    });
    const onKill = (): void => {
      if (grace !== undefined) clearTimeout(grace);
      child.kill("SIGKILL");
    };
    const onStop = (): void => {
      child.kill("SIGTERM");
      grace = setTimeout(onKill, SCRIPT_STOP_GRACE_MS);
      grace.unref?.();
    };
    signal?.addEventListener("abort", onStop, { once: true });
    killSignal?.addEventListener("abort", onKill, { once: true });
  });

/** One janitor row, as the Discard reads it. */
export interface JanitorRow {
  readonly id: string;
  readonly what: string;
  readonly action: string;
  readonly evidence: string;
  readonly reason: string;
}

/** A `--json` read: its rows, or why it can't be read. */
export type JanitorRead = { readonly ok: true; readonly rows: readonly JanitorRow[] } | { readonly ok: false; readonly why: string };

/** A janitor row a Discard acts on. */
export interface Leftover {
  readonly id: string;
  readonly what: string;
  readonly action: string;
}

/** Something a Discard does not clear, shown with its reason (`id` for a janitor row). */
export interface Unsupported {
  readonly what: string;
  readonly reason: string;
  readonly id?: string;
}

/** `<loomwright_path>/scripts/janitor-report.sh` when it is a regular file under an absolute path, else `undefined`. */
export function janitorScriptOf(loomwrightPath: string | null): string | undefined {
  if (loomwrightPath === null || !isAbsolute(loomwrightPath)) return undefined;
  const script = join(loomwrightPath, "scripts", "janitor-report.sh");
  try {
    return lstatSync(script).isFile() ? script : undefined;
  } catch {
    return undefined;
  }
}

/** A failed run's reason: a timeout, else its stderr's first line, else its message. */
function runFailure(err: unknown): string {
  const e = err as { killed?: unknown; signal?: unknown; stderr?: unknown; message?: unknown };
  if (e.killed === true || e.signal === "SIGTERM") return "timeout";
  const line = typeof e.stderr === "string" ? e.stderr.split("\n").find((l) => l.trim() !== "") : undefined;
  return oneReason(line ?? (typeof e.message === "string" ? e.message : String(err)));
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Parses `--json` output (pure). A top-level `error`, no `groups` array or unparseable text is unreadable. */
export function parseJanitorJson(out: string): JanitorRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    return { ok: false, why: "unparseable output" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, why: "unparseable output" };
  const top = parsed as Record<string, unknown>;
  if ("error" in top) return { ok: false, why: oneReason(typeof top.error === "string" ? top.error : "error") };
  if (!Array.isArray(top.groups)) return { ok: false, why: "no groups array" };
  const rows: JanitorRow[] = [];
  for (const group of top.groups as unknown[]) {
    const list = typeof group === "object" && group !== null ? (group as { rows?: unknown }).rows : undefined;
    if (!Array.isArray(list)) continue;
    for (const row of list as unknown[]) {
      if (typeof row !== "object" || row === null) continue;
      const r = row as Record<string, unknown>;
      if (typeof r.id !== "string" || r.id === "" || typeof r.action !== "string") continue;
      rows.push({ id: r.id, what: text(r.what), action: r.action, evidence: text(r.evidence), reason: text(r.reason) });
    }
  }
  return { ok: true, rows };
}

/** `janitor-report.sh --json --root <checkout>`: its rows, or why they can't be read. Never throws. */
export async function readJanitor(script: string, checkout: string, run: JanitorRunner = runJanitorScript): Promise<JanitorRead> {
  let out: string;
  try {
    out = await run(script, ["--json", "--root", checkout], checkout);
  } catch (err) {
    return { ok: false, why: runFailure(err) };
  }
  return parseJanitorJson(out);
}

/** A character that continues a run id or branch name, so `feature/a` does not name `feature/ab`. */
const NAME_CHAR = /[A-Za-z0-9._/-]/;

/** Whether `haystack` names `token` as a whole word (no name character on either side). */
function names(haystack: string, token: string): boolean {
  if (token === "") return false;
  for (let at = haystack.indexOf(token); at >= 0; at = haystack.indexOf(token, at + 1)) {
    const before = at === 0 ? "" : (haystack[at - 1] as string);
    const after = haystack[at + token.length] ?? "";
    if (!NAME_CHAR.test(before) && !NAME_CHAR.test(after)) return true;
  }
  return false;
}

/**
 * The rows that name one of `tokens` (the run id and the attempt branches) in their `what` or `evidence`, sorted:
 * a `DISCARD_ACTIONS` row is a leftover the Discard acts on; a `none` row is shown with janitor's reason; any other
 * action is shown as not acted on (the owner's /janitor). Pure.
 */
export function sortJanitorRows(rows: readonly JanitorRow[], tokens: readonly string[]): { leftovers: Leftover[]; unsupported: Unsupported[] } {
  const leftovers: Leftover[] = [];
  const unsupported: Unsupported[] = [];
  for (const row of rows) {
    if (!tokens.some((t) => names(row.what, t) || names(row.evidence, t))) continue;
    const what = oneReason(row.what);
    if (DISCARD_ACTIONS.includes(row.action)) leftovers.push({ id: row.id, what, action: row.action });
    else if (row.action === "none") unsupported.push({ id: row.id, what, reason: `${NO_ACTION}: ${oneReason(row.reason)}` });
    else unsupported.push({ id: row.id, what, reason: `not_acted_by_discard: ${oneReason(row.action)}` });
  }
  return { leftovers, unsupported };
}

/** The text after `<prefix><id> — ` in `line`, or `undefined` when the line is not that row's. */
function rowText(line: string, prefix: string, id: string): string | undefined {
  const head = `${prefix}${id}${DASH}`;
  return line.startsWith(head) ? line.slice(head.length) : undefined;
}

/**
 * `janitor-report.sh act --confirm --root <checkout> <ids>…`, then each id's outcome (in `ids` order):
 * - a refusal line for the id (`REFUSED_PREFIX`, or one refusing the whole call, with no id) is `failed: <why>`;
 * - a `janitor: act <id> — …` line that reports a failure (`FAILED_ACT_MARKERS`) is `failed: <the line's text>`;
 * - any other act line is `done` only when a fresh `--json` read no longer lists the id, else
 *   `failed: row_still_listed` (`failed: janitor_unreadable: <why>` when that read fails);
 * - a report-only line (`CI` set) or no line for the id is `skipped`.
 * A run that fails outright (a usage error, a timeout) is `failed: act_failed: <why>` for every id. Never throws.
 */
export async function actJanitor(script: string, checkout: string, ids: readonly string[], run: JanitorRunner = runJanitorScript): Promise<{ id: string; outcome: StepOutcome }[]> {
  if (ids.length === 0) return [];
  let out: string;
  try {
    out = await run(script, ["act", "--confirm", "--root", checkout, ...ids], checkout);
  } catch (err) {
    const why = runFailure(err);
    return ids.map((id) => ({ id, outcome: `failed: act_failed: ${why}` }));
  }
  const lines = out.split("\n").map((l) => l.trimEnd());
  const whole = lines.map((l) => (l.startsWith(`${REFUSED_PREFIX.trimEnd()}${DASH}`) ? l.slice(REFUSED_PREFIX.trimEnd().length + DASH.length) : undefined)).find((t) => t !== undefined);
  const outcomes: { id: string; outcome: StepOutcome | "acted" }[] = ids.map((id) => {
    if (whole !== undefined) return { id, outcome: `failed: ${oneReason(whole)}` };
    for (const line of lines) {
      const refused = rowText(line, REFUSED_PREFIX, id);
      if (refused !== undefined) return { id, outcome: `failed: ${oneReason(refused)}` };
      const acted = rowText(line, ACT_PREFIX, id);
      if (acted === undefined) continue;
      if (FAILED_ACT_MARKERS.some((m) => acted.includes(m))) return { id, outcome: `failed: ${oneReason(acted)}` };
      return { id, outcome: "acted" };
    }
    return { id, outcome: "skipped" };
  });
  if (!outcomes.some((o) => o.outcome === "acted")) return outcomes as { id: string; outcome: StepOutcome }[];
  const fresh = await readJanitor(script, checkout, run);
  return outcomes.map(({ id, outcome }) => {
    if (outcome !== "acted") return { id, outcome };
    if (!fresh.ok) return { id, outcome: `failed: janitor_unreadable: ${fresh.why}` };
    return { id, outcome: fresh.rows.some((r) => r.id === id) ? "failed: row_still_listed" : "done" };
  });
}

/** `.supervisor/state.md`'s `## Session` as read: its status (first word, lower case), branch and session id. */
export interface SupervisorState {
  readonly status: string | null;
  readonly branch: string | null;
  readonly session_id: string | null;
}

/**
 * `<checkout>/.supervisor/state.md`'s `## Session` block, `"absent"` when there is no such file, or `"unreadable"`
 * (not a regular file, larger than `MAX_STATE_BYTES`, an error). Reads only: the file is Loomwright's.
 */
export function readSupervisorState(checkout: string): SupervisorState | "absent" | "unreadable" {
  const path = join(checkout, ".supervisor", "state.md");
  let body: string;
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > MAX_STATE_BYTES) return "unreadable";
    body = readRunText(path);
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable";
  }
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === "## Session");
  const values = new Map<string, string>();
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      if (line.startsWith("## ")) break;
      const m = /^- ([a-z_]+):(.*)$/.exec(line);
      if (m !== null && !values.has(m[1] as string)) values.set(m[1] as string, oneReason(m[2] as string));
    }
  }
  const value = (key: string): string | null => {
    const v = values.get(key);
    return v === undefined || v === "" ? null : v;
  };
  const status = value("status");
  return { status: status === null ? null : (/^[a-z_]+/.exec(status.toLowerCase())?.[0] ?? null), branch: value("branch"), session_id: value("session_id") };
}

/** Whether a Supervisor state names a run that could still go on (a status that is not terminal). */
export function supervisorRunOpen(state: SupervisorState): boolean {
  return state.status !== null && !TERMINAL_SUPERVISOR_STATUSES.includes(state.status);
}
