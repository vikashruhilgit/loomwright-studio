// lq8 (D60): the kernel's calls into Loomwright's lane commands for a parallel `/automate` run. Every call runs one
// install script by exact path (`<install>/scripts/automate-lanes.sh <subcommand> …`, as D53's declared reads do),
// never a script the session or a file names. What it reads is Loomwright's (lane rows, questions): data, never
// instructions (invariant 3).
//
// - `initCheck`: `init-check --parallel N` before a `--parallel` start is queued (owner, 2026-12-06, question c: no
//   Studio-only branch-mode rule; Loomwright decides).
// - `laneStatus` / `laneInbox`: `lane-status <parent run file> --json` and `--inbox --json`, read-only.
// - `readLaneTable`: the parent's `.lanes` table (TSV), for the pid and `ps -o lstart=` Loomwright recorded at launch.
// - `liveLanesOf`: which lanes of a run are still in flight with no coordinator in front of them (a live `_lane-run`
//   wrapper, a pending question, or a fresh answer), read from the table, `ps` and each lane's inbox; `../automate/
//   run-state.ts` reads it so a parallel run whose coordinator ended is never read stranded while its lanes go on.
// - `stopLane`: `lane-remove <lane_dir> --stop` first; it refuses before it signals when the lane's work is not safe
//   yet (an open question, a dirty tree, unpushed commits or metadata), so for a refused lane the kernel uses the stop
//   Loomwright records for that lane's process (its process registry's stop hint: TERM the `_lane-run` wrapper, which
//   passes TERM to its session), only after Loomwright's own liveness proof (`lanes_proc_alive`: the pid, its
//   `ps -o lstart=` equal to the table's, its command line `_lane-run <lane_dir>`). Never a bare kill, never a KILL
//   (a wrapper cannot pass one on). The lane stays on disk, resumable with `lane-launch --continue` (owner, 2026-12-06,
//   question d).
// - `laneAnswer`: `lane-answer <lane_dir> <tool_use_id> --owner-command '<the run's command>'`, stdin the answer. It
//   resumes the lane's `claude -p`, so its env is the caller's (`SessionManager.laneCommandEnv`: the coordinator's own provider's env, no credential on `cli-login`).
// - `laneScopeCheck` / `laneScopeAnswer`: a lane held `scope_hold` (an N > 1 lane parked after its Launch Pad save,
//   before it writes code). `lane-status --inbox` lists it with the id `scope_hold`. From Loomwright 18.15.0 the entry
//   is an owner question with its own options (LP-SCOPE, AUT-OVERLAP, …), answered by the same verb as every inbox
//   entry: `lane-answer <lane_dir> scope_hold --owner-command '<cmd>' --via studio`, which re-checks the scope, accepts
//   only a label the rebuilt question offers, and runs the matching `lane-scope-decide` itself
//   (`docs/result-schemas/lane-status-json.md` §"`--inbox --json`"). The kernel never runs `lane-scope-decide`.
//   `lane-scope-check <lane_dir>` is the read-only re-check, shown to the owner beside the question.
//
// Every script runs in its own process group (`runScript`, `detached`). `lane-answer` relaunches the lane with
// `nohup … &`, which keeps the group of whoever ran it; run from the kernel's own group, the lane would sit in the
// launchd job's group, and launchd kills every process left in that group when the job exits (`launchd.plist(5)`
// `AbandonProcessGroup`), so a kernel restart or reinstall would kill a lane the owner had just answered.

import { execFileSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { readRunText } from "../fence/read-plain.js";
import { held } from "../loop/holds.js";
import { execWorkSync, programAt, signalWork, spawnWork } from "../sessions/work-user.js";

/** Loomwright's lane script under an install. */
export function laneScriptOf(installPath: string): string {
  return join(installPath, "scripts", "automate-lanes.sh");
}

/** A finished script run. `code` is `null` when it was ended by a signal or the timeout. */
export interface ScriptResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs `bash <script> <args>`: the seam tests replace. */
export type ScriptRun = (
  script: string,
  args: readonly string[],
  opts: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv; readonly input?: string; readonly timeoutMs: number },
) => Promise<ScriptResult>;

/** The most bytes kept from each of a script's stdout and stderr; past it the script is ended and reads `code: null`. */
export const SCRIPT_OUTPUT_MAX = 4 * 1024 * 1024;

/**
 * The real runner: `/bin/bash <script> <args>`, no shell, bounded output and time, in its OWN process group
 * (`detached`), so a lane it launches never joins the kernel's launchd group (module comment). The timeout and the
 * output bound end only the script's own pid, never its group, which may hold a lane it just launched. Never rejects.
 */
export const runScript: ScriptRun = (script, args, opts) =>
  new Promise((done) => {
    let settled = false;
    let ended = false;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ code: ended ? null : code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    const child = spawnWork<ChildProcessWithoutNullStreams>("/bin/bash", [script, ...args], { cwd: opts.cwd, env: opts.env ?? process.env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    // Ended: answer at once with what was read. A process the script left behind can hold its pipes open, so waiting
    // for them to close could wait as long as that process runs.
    const end = (): void => {
      ended = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null);
    };
    const timer = setTimeout(end, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      outBytes += d.length;
      if (outBytes > SCRIPT_OUTPUT_MAX) end();
      else out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      errBytes += d.length;
      if (errBytes > SCRIPT_OUTPUT_MAX) end();
      else err.push(d);
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(typeof code === "number" ? code : null));
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.input ?? "");
  });

/** The first line of `text`, trimmed, at most 300 characters. */
export function firstLine(text: string): string {
  return (text.split("\n").find((l) => l.trim() !== "") ?? "").trim().slice(0, 300);
}

/** `init-check --parallel N`'s answer: `ok`, or Loomwright's refusal reason. */
export type InitCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Reads `init-check`'s first line: `ok`, `refuse: <reason>`, anything else unreadable (fail closed). Pure. */
export function parseInitCheck(out: string): InitCheck {
  const line = firstLine(out);
  if (line === "ok") return { ok: true };
  const m = /^refuse: (\S.*)$/.exec(line);
  return { ok: false, reason: m === null ? `init_check_unreadable: ${line || "no output"}` : (m[1] as string) };
}

/**
 * `automate-lanes.sh init-check --parallel <n>` in `checkout` (it reads branch mode there for `n = 1`), by exact
 * install path. Read-only (18.11.0: prints one line, writes nothing). Synchronous: the cockpit's start check is. Never
 * throws: a failed run is a refusal naming why.
 */
export function initCheck(installPath: string, checkout: string, n: number): InitCheck {
  try {
    const out = execWorkSync("/bin/bash", [laneScriptOf(installPath), "init-check", "--parallel", String(n)], {
      cwd: checkout,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
      maxBuffer: 65_536,
      encoding: "utf8",
    });
    return parseInitCheck(out);
  } catch (err) {
    // init-check exits 1 on a refusal, with the line on stdout.
    const out = (err as { stdout?: unknown }).stdout;
    if (typeof out === "string" && out.trim() !== "") return parseInitCheck(out);
    return { ok: false, reason: `init_check_failed: ${err instanceof Error ? firstLine(err.message) : "unreadable"}` };
  }
}

/**
 * D175: what Loomwright's own reader says a NEW `/automate` run takes (`automate-lanes.sh parallel-resolve`, 18.34.0,
 * loomwright#1274): `count` with its source (`flag`: the run's own `--parallel`; `profile`: the repo's owner-set
 * lanes-at-once default, read only while its `wave` key is `off`), `none` with Loomwright's why (no default, a wave
 * repo, `--parallel 0`), or `unknown` when the answer can't be read (an older install, a failed run).
 */
export type ParallelResolve =
  | { readonly kind: "count"; readonly value: number; readonly source: "flag" | "profile" }
  | { readonly kind: "none"; readonly why: string }
  | { readonly kind: "unknown"; readonly why: string };

const RESOLVE_COUNT = /^parallel-resolve: ([1-9]\d?) \(source: (flag|profile)\)$/;
const RESOLVE_NONE = /^parallel-resolve: none — (.+)$/;

/** Reads `parallel-resolve`'s line. Pure; anything else is `unknown`. */
export function parseParallelResolve(out: string): ParallelResolve {
  const line = out.split("\n").map((l) => l.trim()).find((l) => l.startsWith("parallel-resolve: ")) ?? "";
  const count = RESOLVE_COUNT.exec(line);
  if (count !== null) {
    const value = Number(count[1]);
    if (value <= 10) return { kind: "count", value, source: count[2] as "flag" | "profile" };
  }
  const none = RESOLVE_NONE.exec(line);
  if (none !== null) return { kind: "none", why: (none[1] as string).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 300) };
  return { kind: "unknown", why: `parallel_resolve_unreadable: ${firstLine(out).slice(0, 200) || "no output"}` };
}

/** Whether the install's lane script names `parallel-resolve` at all (18.34.0+): an older one has no profile default. */
export function hasParallelResolve(installPath: string): boolean {
  try {
    return readRunText(laneScriptOf(installPath)).includes("parallel-resolve");
  } catch {
    return false;
  }
}

/**
 * `automate-lanes.sh parallel-resolve [--flag <n>]` in `checkout`, by exact install path. Read-only (it prints one line,
 * always exit 0, and writes nothing). Synchronous: the cockpit's start check is, as `initCheck`. Never throws.
 */
export function parallelResolve(installPath: string, checkout: string, flag?: number): ParallelResolve {
  try {
    const out = execWorkSync("/bin/bash", [laneScriptOf(installPath), "parallel-resolve", ...(flag === undefined ? [] : ["--flag", String(flag)])], {
      cwd: checkout,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
      maxBuffer: 65_536,
      encoding: "utf8",
    });
    return parseParallelResolve(out);
  } catch (err) {
    const out = (err as { stdout?: unknown }).stdout;
    if (typeof out === "string" && out.trim() !== "") return parseParallelResolve(out);
    return { kind: "unknown", why: `parallel_resolve_failed: ${err instanceof Error ? firstLine(err.message) : "unreadable"}` };
  }
}

/** A parent run file's path, relative to the checkout (what `lane-status` takes). */
export function parentRunFileOf(parentRunId: string): string {
  return join(".supervisor", "automate", `${parentRunId}.md`);
}

/** One lane as `lane-status --json` reports it (the fields Studio reads; the rest is Loomwright's). */
export interface LaneRow {
  readonly lane: string;
  readonly path: string;
  readonly item: string | null;
  readonly run_id: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pid: string | null;
  readonly session_id: string | null;
  readonly pr: string | null;
  readonly questions: number;
}

/** Text from Loomwright, one line, bounded; `-`, empty or not a string reads `null`. */
function text(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t === "" || t === "-" ? null : t.slice(0, max);
}

/** A lane name Loomwright writes: `L1` to `L99`. */
export const isLaneName = (v: unknown): v is string => typeof v === "string" && /^L[1-9]\d?$/.test(v);

/** `lane-status --json`'s `lanes`, kept when the name and path read. Pure; a document that does not parse reads `undefined`. */
export function parseLaneStatus(out: string): LaneRow[] | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
  } catch {
    return undefined;
  }
  if (typeof doc !== "object" || doc === null || !Array.isArray((doc as { lanes?: unknown }).lanes)) return undefined;
  const rows: LaneRow[] = [];
  for (const raw of (doc as { lanes: unknown[] }).lanes) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    const path = text(r.path, 4096);
    if (!isLaneName(r.lane) || path === null) continue;
    rows.push({
      lane: r.lane,
      path,
      item: text(r.item),
      run_id: text(r.run_id, 120),
      state: text(r.state, 60) ?? "unknown",
      reason: text(r.reason),
      pid: text(r.pid, 20),
      session_id: text(r.session_id, 80),
      pr: text(r.pr, 300),
      questions: Array.isArray(r.questions) ? r.questions.length : 0,
    });
  }
  return rows;
}

/** One part of a lane question: one `AskUserQuestion` question, answered with one of its own labels. */
export interface LaneQuestionPart {
  readonly question: string | null;
  readonly header: string | null;
  readonly options: readonly string[];
  /**
   * D152: whether the part takes several of its labels, as the lane's own question file marks it (`laneInbox` reads it
   * there: `lane-status --inbox --json` does not carry it in Loomwright 18.28.0). Absent or false: one label.
   */
  readonly multiSelect?: boolean;
  /**
   * D158: the options no automatic answer may pick, as `lane-status --inbox --json` marks them from the gate catalog
   * (Loomwright 18.30.0+: every option of AUT-OPTOUT). Absent on an older Loomwright or an unmarked part.
   */
  readonly ownerOnly?: readonly string[];
  /** D158: one fixed option id or `null` per option, in `options` order (18.30.0+ `option_ids`). Absent before 18.30.0. */
  readonly optionIds?: readonly (string | null)[];
}

/**
 * One pending lane question. `lane-status --inbox --json` lists one entry per part, each with the lane and the same
 * `tool_use_id`; they are grouped here, in Loomwright's order (part i is `lane-answer`'s answer key "i"). `question`,
 * `header` and `options` are the first part's (S10).
 */
export interface LaneQuestion extends LaneQuestionPart {
  readonly lane: string;
  readonly tool_use_id: string;
  readonly asked_at: string | null;
  readonly parts: readonly LaneQuestionPart[];
}

/** A tool-use id Loomwright names a question file by. */
export const isToolUseId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(v);

/** `lane-status --inbox --json`'s `questions`. Pure; unreadable reads `undefined` (Loomwright's `questions: null` too). */
export function parseLaneInbox(out: string): LaneQuestion[] | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
  } catch {
    return undefined;
  }
  const qs = typeof doc === "object" && doc !== null ? (doc as { questions?: unknown }).questions : undefined;
  if (!Array.isArray(qs)) return undefined;
  const out2: LaneQuestion[] = [];
  const parts = new Map<string, LaneQuestionPart[]>();
  for (const raw of qs) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isLaneName(r.lane) || !isToolUseId(r.tool_use_id)) continue;
    const options = Array.isArray(r.options) ? r.options.map((o) => text(o, 200)).filter((o): o is string => o !== null) : [];
    // D158: Loomwright's marks, read as data: only labels the part offers, and ids aligned with its options.
    const ownerOnly = Array.isArray(r.owner_only) ? r.owner_only.filter((o): o is string => typeof o === "string" && options.includes(o)) : undefined;
    const optionIds = Array.isArray(r.option_ids) && r.option_ids.length === options.length ? r.option_ids.map((o) => (typeof o === "string" && /^[a-z0-9_]{1,60}$/.test(o) ? o : null)) : undefined;
    const part: LaneQuestionPart = {
      question: text(r.question, 2000), header: text(r.header, 60), options,
      ...(ownerOnly === undefined || ownerOnly.length === 0 ? {} : { ownerOnly }), ...(optionIds === undefined ? {} : { optionIds }),
    };
    // S10: a later entry of the same lane and id is the question's next part.
    const key = `${r.lane}\u0000${r.tool_use_id}`;
    const known = parts.get(key);
    if (known !== undefined) {
      known.push(part);
      continue;
    }
    const own = [part];
    parts.set(key, own);
    out2.push({ lane: r.lane, tool_use_id: r.tool_use_id, ...part, asked_at: text(r.asked_at, 40), parts: own });
  }
  return out2;
}

/** `lane-status <parent run file> --json` in `checkout`. */
export async function laneStatus(run: ScriptRun, installPath: string, checkout: string, parentRunId: string): Promise<{ readonly ok: true; readonly lanes: LaneRow[]; readonly fill: unknown; readonly ends: ReadonlyMap<string, unknown> } | { readonly ok: false; readonly reason: string }> {
  const r = await run(laneScriptOf(installPath), ["lane-status", parentRunFileOf(parentRunId), "--json"], { cwd: checkout, timeoutMs: 30_000 });
  const lanes = parseLaneStatus(r.stdout);
  return lanes === undefined ? { ok: false, reason: `lane_status_unreadable: ${firstLine(r.stdout) || firstLine(r.stderr) || `exit ${String(r.code)}`}` } : { ok: true, lanes, fill: laneStatusFillOf(r.stdout), ends: laneStatusEndsOf(r.stdout) };
}

/** The raw `fill` of a `lane-status --json` answer (D118), unchecked (`laneFillOf` checks it), or undefined. Pure. */
export function laneStatusFillOf(out: string): unknown {
  try {
    const doc: unknown = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "");
    return typeof doc === "object" && doc !== null ? (doc as { fill?: unknown }).fill : undefined;
  } catch {
    return undefined;
  }
}

/** Each lane's raw `end` of a `lane-status --json` answer (D179), unchecked (`laneEndOf` checks it), by lane name. Pure. */
export function laneStatusEndsOf(out: string): Map<string, unknown> {
  const ends = new Map<string, unknown>();
  try {
    const doc = JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "") as { lanes?: unknown } | null;
    for (const l of Array.isArray(doc?.lanes) ? (doc.lanes as ({ lane?: unknown; end?: unknown } | null)[]) : []) if (l !== null && isLaneName(l.lane)) ends.set(l.lane, l.end);
  } catch {
    // no document: no ends
  }
  return ends;
}

/** `lane-status <parent run file> --inbox --json` in `checkout`. */
export async function laneInbox(run: ScriptRun, installPath: string, checkout: string, parentRunId: string): Promise<{ readonly ok: true; readonly questions: LaneQuestion[] } | { readonly ok: false; readonly reason: string }> {
  const r = await run(laneScriptOf(installPath), ["lane-status", parentRunFileOf(parentRunId), "--inbox", "--json"], { cwd: checkout, timeoutMs: 30_000 });
  const questions = parseLaneInbox(r.stdout);
  if (questions === undefined) return { ok: false, reason: `lane_inbox_unreadable: ${firstLine(r.stdout) || firstLine(r.stderr) || `exit ${String(r.code)}`}` };
  return { ok: true, questions: questions.map((q) => withMultiSelect(q, `${lanesRootOf(checkout, parentRunId)}${sep}${q.lane}`)) };
}

/** The largest question file `laneQuestionMultiSelect` reads: an ask is a few questions of text, never more. */
const MAX_QUESTION_FILE_BYTES = 256 * 1024;

/**
 * D152: which questions of lane question `toolUseId` are multi-select, in order, as the lane's own question file records
 * them (`<laneDir>/.supervisor/inbox/questions/<id>.json`, Loomwright's inbox contract `{id, asked_at, questions}`, each
 * question as the lane's ask tool asked it); `undefined` when the file can't be read. Live: card #244's file read
 * `"multiSelect": true` while the inbox JSON had no such field, so its card said false. Never throws.
 */
export function laneQuestionMultiSelect(laneDir: string, toolUseId: string): boolean[] | undefined {
  if (!isToolUseId(toolUseId) || toolUseId === SCOPE_HOLD_ID) return undefined;
  const file = join(laneDir, ".supervisor", "inbox", "questions", `${toolUseId}.json`);
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_QUESTION_FILE_BYTES) return undefined;
    const doc = JSON.parse(readRunText(file)) as unknown;
    const qs = typeof doc === "object" && doc !== null ? (doc as { questions?: unknown }).questions : undefined;
    if (!Array.isArray(qs)) return undefined;
    return qs.map((q) => typeof q === "object" && q !== null && (q as { multiSelect?: unknown }).multiSelect === true);
  } catch {
    return undefined;
  }
}

/**
 * `q` with each part's `multiSelect` read from its question file (`laneQuestionMultiSelect`), when the file lists as many
 * questions as the inbox does; else unchanged (one label each: Loomwright accepts one label for a multi-select question too).
 */
function withMultiSelect(q: LaneQuestion, laneDir: string): LaneQuestion {
  const flags = laneQuestionMultiSelect(laneDir, q.tool_use_id);
  if (flags === undefined || flags.length !== q.parts.length || !flags.some((f) => f)) return q;
  const parts = q.parts.map((p, i) => ({ ...p, multiSelect: flags[i] === true }));
  return { ...q, multiSelect: flags[0] === true, parts };
}

/** The largest answer file `readLaneAnswer` reads: an answer is a few labels and a note, never more. */
const MAX_ANSWER_FILE_BYTES = 64 * 1024;

/**
 * A lane question's answer as Loomwright recorded it (item 11): `<lane>/.supervisor/inbox/answers/<tool_use_id>.json`,
 * Loomwright's documented inbox contract (`docs/result-schemas/automate-run/parallel-lanes.md`, "Lane inbox answer
 * file"): `answers` keyed by each question's text and valued with its own option label(s) (`label[,label…]`), `note`
 * (the owner's, or `null`), `source` (`human` for `lane-answer`, `policy` for the lane's relay hook) and `via` (the client
 * the owner answered through, or `policy`). Every field is untrusted text: shown, never run.
 */
export interface LaneAnswerFile {
  readonly answers: Readonly<Record<string, string>>;
  /** Every part's label(s), in the file's order, joined with " / " (one part: its label). */
  readonly label: string;
  readonly note: string | null;
  readonly source: string | null;
  readonly via: string | null;
  /** When Loomwright took the answer (the file's `at`), as written; `null` when the file has none. */
  readonly at: string | null;
}

/**
 * The answer file of question `toolUseId` in lane directory `laneDir`, or `undefined` when there is none, the id is not
 * a tool-use id (so no path can be built from it), the file is too large or not JSON, or its `answers` is not a non-empty
 * map of text. Reads one file; never throws.
 */
export function readLaneAnswer(laneDir: string, toolUseId: string): LaneAnswerFile | undefined {
  if (!isToolUseId(toolUseId)) return undefined;
  const file = join(laneDir, ".supervisor", "inbox", "answers", `${toolUseId}.json`);
  let body: unknown;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_ANSWER_FILE_BYTES) return undefined;
    body = JSON.parse(readRunText(file)) as unknown;
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const answers = b.answers;
  if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return undefined;
  const values = Object.values(answers);
  if (values.length === 0 || !values.every((v): v is string => typeof v === "string")) return undefined;
  const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
  return { answers: answers as Record<string, string>, label: values.join(" / "), note: text(b.note), source: text(b.source), via: text(b.via), at: text(b.at) };
}

/** The largest kept-answer file read: a few labels and a note. */
const MAX_HELD_FILE_BYTES = 64 * 1024;

/** The lane question a card or a kept answer belongs to. */
export interface LaneQuestionRef {
  readonly lane: string;
  readonly tool_use_id: string;
}

/** An answer Loomwright keeps: as `LaneAnswerFile`, its `answers` keyed by part number ("0", "1", …), with `held_at`. */
export type HeldAnswer = LaneAnswerFile & { readonly held_at: string };

/**
 * The answer Loomwright keeps for question `q` of run `r`, or `undefined` when it keeps none for it: no file, one for
 * another question, one it could not read itself, or the lane's answer file already exists (delivered). Loomwright
 * writes the answer file before it removes the kept one, so reading the kept file first never misses a delivery.
 */
export function readHeldAnswer(r: { readonly checkout: string; readonly parent_run_id: string }, q: LaneQuestionRef): HeldAnswer | undefined {
  if (!isRunId(r.parent_run_id) || !isLaneName(q.lane) || !isToolUseId(q.tool_use_id) || q.tool_use_id === SCOPE_HOLD_ID) return undefined;
  const file = join(r.checkout, ".supervisor", "automate", `${r.parent_run_id}.${q.lane}.answer-pending.json`);
  let doc: Record<string, unknown>;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size > MAX_HELD_FILE_BYTES) return undefined;
    const parsed = JSON.parse(readRunText(file)) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    doc = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (doc.lane !== q.lane || doc.tool_use_id !== q.tool_use_id) return undefined;
  // `other`: a part the owner answered in their own words (Loomwright's own CLI), keyed the same way.
  const answers: Record<string, string> = {};
  for (const part of [doc.answers, doc.other]) {
    if (typeof part !== "object" || part === null) continue;
    for (const [k, v] of Object.entries(part)) if (/^\d{1,2}$/.test(k) && typeof v === "string") answers[k] = v;
  }
  const keys = Object.keys(answers).sort((a, b) => Number(a) - Number(b));
  if (keys.length === 0 || readLaneAnswer(`${lanesRootOf(r.checkout, r.parent_run_id)}/${q.lane}`, q.tool_use_id) !== undefined) return undefined;
  const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
  const heldAt = text(doc.held_at) ?? "";
  return { answers, label: keys.map((k) => answers[k]).join(" / "), note: text(doc.note), source: null, via: text(doc.via), at: heldAt === "" ? null : heldAt, held_at: heldAt };
}

/** One row of a parent's `.lanes` table (`automate-lanes.sh` D6: TSV, `-` empty). */
export interface LaneTableRow {
  readonly lane: string;
  readonly path: string;
  readonly item: string | null;
  readonly run_id: string | null;
  readonly pid: number | null;
  readonly pid_start: string | null;
  readonly session_id: string | null;
  readonly state: string | null;
}

/** The `.lanes` table's path for `parentRunId` in `checkout`. */
export function laneTablePath(checkout: string, parentRunId: string): string {
  return join(checkout, ".supervisor", "automate", `${parentRunId}.lanes`);
}

/** The directory every lane of `parentRunId` lives under: `<checkout>-lanes/<parent_run_id>`. */
export function lanesRootOf(checkout: string, parentRunId: string): string {
  return `${resolve(checkout)}-lanes${sep}${parentRunId}`;
}

/** Whether `path` is a lane directory of this run (`<checkout>-lanes/<parent>/L<n>`): the only paths passed to a script or a stop. */
export function isLaneDirOf(path: string, checkout: string, parentRunId: string): boolean {
  const p = resolve(path);
  return dirname(p) === lanesRootOf(checkout, parentRunId) && isLaneName(p.slice(dirname(p).length + 1));
}

/** Parses a `.lanes` table. Pure. Rows whose lane name does not read are dropped. */
export function parseLaneTable(tsv: string): LaneTableRow[] {
  const dash = (v: string | undefined): string | null => (v === undefined || v === "" || v === "-" ? null : v);
  const rows: LaneTableRow[] = [];
  for (const line of tsv.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    const c = line.split("\t");
    if (!isLaneName(c[0]) || dash(c[1]) === null) continue;
    const pid = dash(c[4]);
    rows.push({
      lane: c[0] as string,
      path: c[1] as string,
      item: dash(c[2]),
      run_id: dash(c[3]),
      pid: pid !== null && /^[1-9]\d{0,9}$/.test(pid) ? Number(pid) : null,
      pid_start: dash(c[5]),
      session_id: dash(c[6]),
      state: dash(c[7]),
    });
  }
  return rows;
}

/** The `.lanes` table of `parentRunId` in `checkout`; a missing one is no lanes, an unreadable one `undefined`. */
export function readLaneTable(checkout: string, parentRunId: string): LaneTableRow[] | undefined {
  try {
    return parseLaneTable(readRunText(laneTablePath(checkout, parentRunId)));
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? [] : undefined;
  }
}

/**
 * What `ps` says about one pid: its `lstart` and full command line, or `undefined` when no such process runs. Throws
 * `PsReadError` when `ps` itself fails (it timed out under load, could not start, or answered something unreadable):
 * a failed read is never "the process is gone", so a working lane never reads stopped from it.
 */
export type PsRead = (pid: number) => { readonly lstart: string; readonly command: string } | undefined;

/** `ps` itself failed: nothing is known about the process. */
export class PsReadError extends Error {
  constructor(pid: number, why: string) {
    super(`ps -p ${String(pid)} failed: ${why}`);
    this.name = "PsReadError";
  }
}

/** One `ps -o lstart= -o command=` line: `lstart` is its first five words (`Thu Dec 10 08:39:55 2026`). Pure. */
export function parsePsLine(line: string): { readonly lstart: string; readonly command: string } | undefined {
  const m = /^\s*(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*\S)\s*$/.exec(line);
  return m === null ? undefined : { lstart: m[1] as string, command: m[2] as string };
}

/** How long one `ps` may take; under load 55 to 78 on 12 CPUs (2026-12-10) a spawn took seconds. */
export const PS_TIMEOUT_MS = 5_000;

/** Runs `/bin/ps` with `args`, as `execFileSync` does: its stdout, or a throw carrying `status`, `signal`, `code`, `stdout`. */
export type PsExec = (args: readonly string[]) => string;

const realPsExec: PsExec = (args) => held("ps", () => execFileSync("/bin/ps", [...args], { encoding: "utf8", timeout: PS_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] }));

/**
 * A `PsRead` over `exec`: one `ps -ww -o lstart= -o command= -p <pid>` (one process spawn, not two: it runs on the
 * event loop). `ps` exits 1 with no output for a pid that does not exist: that is `undefined`. Any other failure (a
 * timeout's SIGTERM, a spawn error, unreadable output) throws `PsReadError`.
 */
export function psReadWith(exec: PsExec): PsRead {
  return (pid) => {
    let out: string;
    try {
      out = exec(["-ww", "-o", "lstart=", "-o", "command=", "-p", String(pid)]);
    } catch (err) {
      const e = (typeof err === "object" && err !== null ? err : {}) as { status?: unknown; signal?: unknown; code?: unknown; stdout?: unknown };
      const quiet = e.stdout === undefined || e.stdout === null || String(e.stdout).trim() === "";
      if (e.status === 1 && (e.signal === null || e.signal === undefined) && quiet) return undefined;
      throw new PsReadError(pid, typeof e.code === "string" ? e.code : typeof e.signal === "string" ? `killed by ${e.signal}` : `exit ${String(e.status)}`);
    }
    const line = out.split("\n").find((l) => l.trim() !== "");
    if (line === undefined) return undefined;
    const seen = parsePsLine(line);
    if (seen === undefined) throw new PsReadError(pid, "unreadable output");
    return seen;
  };
}

/** The real read, made now: what a signal, a relaunch or any other act on a lane rests on. */
export const psRead: PsRead = psReadWith(realPsExec);

/** How long `psShared` keeps what it read. */
export const PS_SHARED_MS = 1_000;

/**
 * `read`, its answer about a pid shared for `PS_SHARED_MS`: the passes of one loop tick ask about the same lanes, and each
 * read holds the loop. Only for what is shown or waited for, never before a signal. A lane that starts has a new pid, so
 * it is always read; one that just ended may read as running for that second. A failed read is not kept.
 */
export function psSharedWith(read: PsRead, now: () => number = () => performance.now()): PsRead {
  const kept = new Map<number, { readonly until: number; readonly seen: ReturnType<PsRead> }>();
  return (pid) => {
    const at = now();
    const had = kept.get(pid);
    if (had !== undefined && at < had.until) return had.seen;
    for (const [p, k] of kept) if (at >= k.until) kept.delete(p);
    const seen = read(pid);
    kept.set(pid, { until: at + PS_SHARED_MS, seen });
    return seen;
  };
}

/** `psRead`, shared. */
export const psShared: PsRead = psSharedWith(psRead);

/** Whitespace folded, as Loomwright's `_trim_ws` compares `lstart`. */
const fold = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Loomwright's lane liveness proof (`lanes_proc_alive`): the recorded pid runs, its `lstart` equals the table's, and its
 * command line is this lane's `_lane-run <lane_dir>` wrapper. The table's number is the one inside the project's box (D321). A recycled pid is never alive. Pure over `ps`; throws what
 * `ps` throws (a failed read proves nothing either way).
 */
export function laneProcAlive(row: LaneTableRow, ps: PsRead): boolean {
  if (row.pid === null || row.pid_start === null) return false;
  const pid = programAt(row.path, row.pid);
  const seen = pid === undefined ? undefined : ps(pid);
  if (seen === undefined) return false;
  return fold(seen.lstart) === fold(row.pid_start) && seen.command.includes("automate-lanes.sh") && seen.command.includes(`_lane-run ${row.path} `);
}

/**
 * A lane still in flight with no coordinator in front of it: its process runs (`running`), it waits on the owner's
 * answer (`awaiting_input`), or an answer was written so recently that its resumed session may not have started yet
 * (`resuming`, Loomwright's answer-relaunch gap).
 */
export interface LiveLane {
  readonly lane: string;
  readonly state: "running" | "awaiting_input" | "resuming";
  /** D190: with `awaiting_input`, every question it waits on has an answer Loomwright keeps (`readHeldAnswer`). */
  readonly answer_held?: true;
}

/**
 * D190: how a lane's state is shown to the owner: one whose answer Loomwright keeps reads `resuming` (answered, not
 * started again yet), never "waiting on you". Only what is shown: the kernel's own checks read `state`, since the lane
 * has no session and starts on the Loomwright installed then, exactly as an unanswered one. Pure.
 */
export function shownLaneState<S extends string>(l: { readonly state: S; readonly answer_held?: true }): S | "resuming" {
  return l.answer_held === true ? "resuming" : l.state;
}

/** How long after an answer a lane with no live process still reads `resuming` (Loomwright's `LOOMWRIGHT_LANES_RESUME_GRACE_S` default, 120). */
export const LANE_RESUME_GRACE_MS = 120_000;

/** A question file's id: `<tool_use_id>.json`. */
const QUESTION_FILE = /^([A-Za-z0-9_-]{1,120})\.json$/;

/**
 * The lane's question ids with no answer file, as Loomwright's one pending-question reader (`_lanes_pending_questions`)
 * reads `<lane>/.supervisor/inbox`: every `questions/<id>.json` with no `answers/<id>.json` (a superseded question has
 * moved to `questions/superseded/`, which this never reads). And whether an answer was written within
 * `LANE_RESUME_GRACE_MS` of `nowMs`. A missing inbox is none; any other read failure throws.
 */
function inboxOf(laneDir: string, nowMs: number): { readonly pending: readonly string[]; readonly recentAnswer: boolean } {
  const inbox = join(laneDir, ".supervisor", "inbox");
  const list = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw err;
    }
  };
  const answers = new Set(list(join(inbox, "answers")));
  const pending: string[] = [];
  for (const name of list(join(inbox, "questions"))) {
    if (QUESTION_FILE.test(name) && !answers.has(name) && statSync(join(inbox, "questions", name)).isFile()) pending.push(name.slice(0, -".json".length));
  }
  let recentAnswer = false;
  for (const name of answers) {
    if (!QUESTION_FILE.test(name)) continue;
    const st = statSync(join(inbox, "answers", name));
    if (st.isFile() && nowMs - st.mtimeMs <= LANE_RESUME_GRACE_MS) recentAnswer = true;
  }
  return { pending, recentAnswer };
}

/**
 * Every lane of a run counted by where it stands: in flight (`running`, which includes `resuming` and, D190, a lane
 * whose answer Loomwright keeps, and `waiting` on the owner's answer), `done` (Loomwright removed it: closed out), `closing` (D168: its work finished, by its own run file,
 * and only its close-out is left), `abandoned`, and `stopped` (its process ended with no question, no fresh answer and
 * no finished work: parked for the coordinator, stalled or died).
 */
export interface LaneCounts {
  readonly total: number;
  readonly running: number;
  readonly waiting: number;
  readonly done: number;
  readonly closing: number;
  readonly abandoned: number;
  readonly stopped: number;
  /**
   * D184, display only: of the `abandoned`, the put-off lanes whose item a later lane has (`retried`) and those none has
   * (`deferred`). Set by the reads that show counts (`countsWithTries`, `./lane-tries.ts`), absent when there are none.
   */
  readonly retried?: number;
  readonly deferred?: number;
}

/**
 * Where one lane stands, as `readLanesOf` reads it: in flight (`running`, `awaiting_input`, `resuming`) or not (`done`,
 * `closing`, `abandoned`, `stopped`).
 */
export type LaneKernelState = LiveLane["state"] | "done" | "closing" | "abandoned" | "stopped";

/** A run id the kernel will put in an invocation: Loomwright's ids are a date, a time and a slug. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Whether `id` is usable as a run id in an invocation (re-exported by `../automate/run-state.ts`). */
export function isRunId(id: unknown): id is string {
  return typeof id === "string" && RUN_ID.test(id);
}

/** The most bytes of a lane's run file `laneWorkFinished` reads; a larger file is not read (Studio's run-file cap). */
const LANE_RUN_FILE_MAX = 1024 * 1024;

/**
 * D168: whether Loomwright's own record says the lane's work is finished: its run file
 * (`<lane path>/.supervisor/automate/<lane run_id>.md`, the file Loomwright's `lane-status` reads) reads
 * `## Status: done` (closed out after its merge: Loomwright's `lane-status` then reads the lane `done`), or its
 * `## Current` item is parked `merged` (Loomwright's `merged`). The lane then waits only for the coordinator's
 * `fleet-closeout` to remove it, so it is not stopped. A file that is missing, not a regular file, over the cap, not a
 * run file, or unreadable reads false: the lane keeps the read it had (`stopped`), never a guessed "finished". The
 * caller checks the path is a lane directory of this run. Reads only.
 */
export function laneWorkFinished(row: LaneTableRow): boolean {
  // A usable run id has no path separator, so the file stays in the lane.
  if (!isRunId(row.run_id)) return false;
  const file = join(row.path, ".supervisor", "automate", `${row.run_id}.md`);
  let text: string;
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > LANE_RUN_FILE_MAX) return false;
    text = readRunText(file);
  } catch {
    return false;
  }
  return runFileWorkFinished(text);
}

/** `laneWorkFinished` on a run file's text. Pure. */
export function runFileWorkFinished(text: string): boolean {
  const lines = text.split(/\r?\n/);
  if (!(lines[0] ?? "").startsWith("# Automate Run:")) return false;
  const status = lines.find((l) => l.startsWith("## Status:"));
  if (status !== undefined && /^## Status:\s*done\s*$/.test(status)) return true;
  const start = lines.findIndex((l) => l.trim() === "## Current");
  if (start < 0) return false;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (line.startsWith("- item:")) return /\|\s*status:\s*merged\s*(?:\||$)/.test(line);
  }
  return false;
}

/**
 * The lanes of `parentRunId`, read from its `.lanes` table: those still in flight, each lane's state (`states`, in
 * table order) and the count of all. A lane is in
 * flight when its row is neither `removed` nor `abandoned` (Loomwright's own "the wave is still going" rule) and its
 * `_lane-run` wrapper passes Loomwright's liveness proof, its inbox holds a pending question, or it was answered within
 * the resume grace. A lane whose process ended with no question and no fresh answer is not in flight: nothing will move
 * it without the coordinator. It reads `closing` (D168) when its own run file says its work finished (`laneWorkFinished`:
 * merged and closed out, the table row not yet removed), else `stopped` (it died, stalled or parked). A pending
 * question still reads `awaiting_input` first: the owner must see it. `{live: [], counts: null}` with no table or no
 * lane row. `undefined` when the table, an inbox or `ps` can't be read, for the caller to fail closed. Reads only: `ps`,
 * the lane's inbox and its run file; never a script.
 */
export function readLanesOf(
  checkout: string,
  parentRunId: string,
  ps: PsRead = psShared,
  nowMs: number = Date.now(),
): { readonly live: LiveLane[]; readonly states: readonly { readonly lane: string; readonly state: LaneKernelState; readonly answer_held?: true }[]; readonly counts: LaneCounts | null } | undefined {
  const table = readLaneTable(checkout, parentRunId);
  if (table === undefined) return undefined;
  const live: LiveLane[] = [];
  const states: { lane: string; state: LaneKernelState; answer_held?: true }[] = [];
  let done = 0;
  let closing = 0;
  let abandoned = 0;
  let stopped = 0;
  try {
    for (const row of table) {
      if (row.state === "removed") {
        done += 1;
        states.push({ lane: row.lane, state: "done" });
        continue;
      }
      if (row.state === "abandoned") {
        abandoned += 1;
        states.push({ lane: row.lane, state: "abandoned" });
        continue;
      }
      if (laneProcAlive(row, ps)) {
        live.push({ lane: row.lane, state: "running" });
        states.push({ lane: row.lane, state: "running" });
        continue;
      }
      // A path outside this run's lanes folder is never read.
      const ours = isLaneDirOf(row.path, checkout, parentRunId);
      const inbox = ours ? inboxOf(row.path, nowMs) : { pending: [], recentAnswer: false };
      // D168: Loomwright's own order: a question first, then the run file's finished work, then the answer-relaunch gap.
      const state: LaneKernelState = inbox.pending.length > 0 ? "awaiting_input" : ours && laneWorkFinished(row) ? "closing" : inbox.recentAnswer ? "resuming" : "stopped";
      if (state === "stopped") stopped += 1;
      else if (state === "closing") closing += 1;
      // D190: every question it waits on has an answer Loomwright keeps, so it waits on Loomwright, not on the owner.
      const held = state === "awaiting_input" && inbox.pending.every((id) => readHeldAnswer({ checkout, parent_run_id: parentRunId }, { lane: row.lane, tool_use_id: id }) !== undefined);
      const mark = held ? { answer_held: true as const } : {};
      if (state !== "stopped" && state !== "closing") live.push({ lane: row.lane, state, ...mark });
      states.push({ lane: row.lane, state, ...mark });
    }
  } catch {
    return undefined;
  }
  if (table.length === 0) return { live, states, counts: null };
  const waiting = live.filter((l) => l.state === "awaiting_input" && l.answer_held !== true).length;
  return { live, states, counts: { total: table.length, running: live.length - waiting, waiting, done, closing, abandoned, stopped } };
}

/** The lanes of `parentRunId` still in flight (`readLanesOf`'s `live`); `[]` with no table, `undefined` when unreadable. */
export function liveLanesOf(checkout: string, parentRunId: string, ps: PsRead = psShared, nowMs: number = Date.now()): LiveLane[] | undefined {
  return readLanesOf(checkout, parentRunId, ps, nowMs)?.live;
}

/** One phase session's wrapper (Loomwright's `phase-launch`), as its `pid` file records it. */
interface PhaseProc {
  readonly phase: string;
  readonly pid: number;
  readonly start: string;
  readonly log: string;
}

/** Loomwright's phase sessions of a lane (`automate-lanes.d/phase.sh`), and what each is called to the owner. */
const LANE_PHASES: Readonly<Record<string, string>> = { "launch-pad": "planning", supervisor: "build", drain: "review" };

/**
 * The phase wrappers a lane's run recorded: `<lane>/.supervisor/automate/<run id>.phase/<phase>/pid` (`<pid>\t<lstart>`).
 * A lane's own wrapper starts them detached, and neither its TERM nor `lane-remove --stop` ends them (Loomwright 19.2.0;
 * live, L35 of run automate-2026-12-17-202218: its planning session ran on for three minutes after the owner's Stop).
 */
function phaseProcsOf(row: LaneTableRow): PhaseProc[] {
  if (row.run_id === null || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(row.run_id)) return [];
  const root = join(row.path, ".supervisor", "automate", `${row.run_id}.phase`);
  return Object.keys(LANE_PHASES).flatMap((phase) => {
    try {
      const m = /^([1-9]\d{0,9})\t(.+)$/.exec(readRunText(join(root, phase, "pid")).split("\n")[0] ?? "");
      return m === null ? [] : [{ phase, pid: Number(m[1]), start: m[2] as string, log: join(root, phase, "stream.log") }];
    } catch {
      return [];
    }
  });
}

/** Loomwright's own proof of a live phase wrapper (`_lanes_phase_alive`): same pid, same start, this lane's phase log. */
function phaseProcAlive(row: LaneTableRow, p: PhaseProc, ps: PsRead): boolean {
  const pid = programAt(row.path, p.pid);
  const seen = pid === undefined ? undefined : ps(pid);
  return seen !== undefined && fold(seen.lstart) === fold(p.start) && seen.command.includes(`automate-lanes.sh _lane-run ${row.path} ${p.log} `);
}

/** TERM each phase wrapper of the lane still running (it ends its own session) and wait for them. Never throws. */
async function endPhases(deps: StopLaneDeps, row: LaneTableRow, before: readonly PhaseProc[]): Promise<{ readonly ended: readonly string[]; readonly left: readonly string[] }> {
  const words = (ps: readonly PhaseProc[]): string[] => ps.map((p) => LANE_PHASES[p.phase] as string);
  // A `ps` that fails proves nothing: that process is left alone, and said to be left.
  const alive = (p: PhaseProc): boolean | "unknown" => {
    try {
      return phaseProcAlive(row, p, deps.ps);
    } catch {
      return "unknown";
    }
  };
  // Read again after the lane's wrapper ended: it may have started a phase meanwhile. A removed lane's files are gone.
  const procs = [...new Map([...before, ...phaseProcsOf(row)].map((p) => [`${p.pid} ${p.start}`, p])).values()];
  const live = procs.filter((p) => alive(p) !== false);
  for (const p of live) {
    if (alive(p) !== true) continue;
    try {
      const pid = programAt(row.path, p.pid, true);
      if (pid !== undefined) deps.signal(pid, "SIGTERM");
    } catch {
      // Read below: gone, or still running.
    }
  }
  let left = live;
  for (let waited = 0; left.length > 0; waited += 500) {
    left = left.filter((p) => alive(p) !== false);
    if (left.length === 0 || waited >= LANE_TERM_WAIT_MS) break;
    await deps.sleep(500);
  }
  return { ended: words(live.filter((p) => !left.includes(p))), left: words(left) };
}

/** Whether the lane's own process or one of its phases runs, or can't be read. Signals nothing. */
export function laneMayRun(row: LaneTableRow, ps: PsRead): boolean {
  try {
    return laneProcAlive(row, ps) || phaseProcsOf(row).some((p) => phaseProcAlive(row, p, ps));
  } catch {
    return true;
  }
}

/** What a lane stop did. */
export interface LaneStopOutcome {
  readonly lane: string;
  /** `removed`: Loomwright's `lane-remove --stop` stopped and removed it; `stopped`: refused, then its wrapper was sent TERM and it ended; `term_sent`: TERM sent, still running at the deadline; `not_running`: refused and no live process; `failed`: neither path could act. */
  readonly outcome: "removed" | "stopped" | "term_sent" | "not_running" | "failed";
  /** Loomwright's refusal or result line, as text. */
  readonly detail: string;
}

export interface StopLaneDeps {
  readonly run: ScriptRun;
  readonly ps: PsRead;
  /** Sends `signal` to `pid`; the seam tests replace. */
  readonly signal: (pid: number, signal: "SIGTERM") => void;
  readonly sleep: (ms: number) => Promise<void>;
}

export const realStopDeps: StopLaneDeps = {
  run: runScript,
  ps: psRead,
  signal: (pid, signal) => signalWork(pid, signal),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** How long a stop waits for a TERMed lane to end before it reports `term_sent`. */
export const LANE_TERM_WAIT_MS = 10_000;

/**
 * Stop one lane (see the module comment). `mode` `kill` passes Loomwright's own grace knob
 * (`LOOMWRIGHT_LANES_STOP_GRACE_S=0`) so `lane-remove --stop` sends its KILL at once after the TERM. Never throws.
 */
export async function stopLane(
  deps: StopLaneDeps,
  installPath: string,
  checkout: string,
  parentRunId: string,
  row: LaneTableRow,
  mode: "stop" | "kill",
): Promise<LaneStopOutcome> {
  if (!isLaneDirOf(row.path, checkout, parentRunId)) return { lane: row.lane, outcome: "failed", detail: "the lane table names a path outside this run's lanes folder" };
  const before = phaseProcsOf(row);
  const out = await stopLaneProc(deps, installPath, checkout, parentRunId, row, mode);
  // A lane whose own wrapper still runs would only start its phase again.
  if (out.outcome === "failed" || out.outcome === "term_sent") return out;
  const { ended, left } = await endPhases(deps, row, before);
  if (left.length > 0) return { lane: row.lane, outcome: "term_sent", detail: `${out.detail}; its ${left.join(" and ")} session still runs` };
  if (ended.length === 0) return out;
  return { lane: row.lane, outcome: out.outcome === "not_running" ? "stopped" : out.outcome, detail: `${out.detail}; its ${ended.join(" and ")} session was sent TERM and ended` };
}

/** `stopLane`'s first half: the lane's own process. */
async function stopLaneProc(
  deps: StopLaneDeps,
  installPath: string,
  checkout: string,
  parentRunId: string,
  row: LaneTableRow,
  mode: "stop" | "kill",
): Promise<LaneStopOutcome> {
  let line: string;
  try {
    const env = mode === "kill" ? { ...process.env, LOOMWRIGHT_LANES_STOP_GRACE_S: "0" } : process.env;
    const r = await deps.run(laneScriptOf(installPath), ["lane-remove", row.path, "--stop"], { cwd: checkout, env, timeoutMs: 180_000 });
    line = r.stdout.split("\n").filter((l) => l.startsWith("lane-remove:")).pop()?.trim() ?? firstLine(r.stdout + r.stderr);
    if (/^lane-remove: removed /.test(line)) return { lane: row.lane, outcome: "removed", detail: line.slice(0, 300) };
  } catch (err) {
    line = `lane-remove failed: ${err instanceof Error ? firstLine(err.message) : "unreadable"}`;
  }
  // Refused (or failed): Loomwright's recorded stop for the lane's process, only after its own liveness proof.
  const alive = (): boolean | "unknown" => {
    try {
      return laneProcAlive(row, deps.ps);
    } catch {
      return "unknown";
    }
  };
  const first = alive();
  if (first === "unknown") return { lane: row.lane, outcome: "failed", detail: `${line.slice(0, 200)}; whether its process runs can't be read now (ps failed), so it was not signalled` };
  if (!first) return { lane: row.lane, outcome: "not_running", detail: line.slice(0, 300) };
  try {
    const pid = programAt(row.path, row.pid as number, true);
    if (pid !== undefined) deps.signal(pid, "SIGTERM");
  } catch (err) {
    return { lane: row.lane, outcome: "failed", detail: `${line.slice(0, 200)}; TERM failed: ${err instanceof Error ? firstLine(err.message) : "unknown"}` };
  }
  for (let waited = 0; waited < LANE_TERM_WAIT_MS; waited += 500) {
    if (alive() === false) return { lane: row.lane, outcome: "stopped", detail: `${line.slice(0, 250)}; its _lane-run wrapper was sent TERM and ended` };
    await deps.sleep(500);
  }
  return { lane: row.lane, outcome: "term_sent", detail: `${line.slice(0, 250)}; its _lane-run wrapper was sent TERM and still runs` };
}

/**
 * `lane-answer <lane_dir> <tool_use_id> --owner-command '<cmd>'`, stdin `{"answers":{"0":<label>,…}}`, one key per part
 * of the question in order (S10: `labels[i]` answers part i; read off Loomwright 18.12.0's `_lanes_validate_answers`,
 * which refuses anything but exactly the keys "0" to "n-1"), plus `"note"` when
 * the answer carries one. Loomwright records it and gives it to the lane as the answer's annotation, never as the
 * decision: read off Loomwright 18.11.9's `automate-lanes.d/relay.sh` (`lane-answer` reads `.note`; the resume puts it
 * in `updatedInput.annotations` only) and its own test AI8/AI9b, not yet seen live (`docs/OPEN_QUESTIONS.md`). `env` is the lane command env (`SessionManager.laneCommandEnv`). Answers Loomwright's last line and
 * whether it exited 0. `kept` (S4): Loomwright held the resume (exit 4, admission; or exit 3, a missing gate opt-out)
 * and kept the validated answer coordinator-side (`<parent>.<lane>.answer-pending.json`, the lane reads
 * `answer_pending`); the coordinator's `--resume` poll delivers it, and the kernel's coordinator wake starts that poll.
 * The codes and the `answer kept pending` line are read off 18.11.9's `relay.sh`, not seen live (`docs/OPEN_QUESTIONS.md`).
 */
export async function laneAnswer(
  run: ScriptRun,
  installPath: string,
  checkout: string,
  laneDir: string,
  toolUseId: string,
  labels: readonly string[],
  ownerCommand: string,
  env: NodeJS.ProcessEnv,
  note?: string,
  via?: string,
  answeredBy?: string,
): Promise<{ readonly ok: boolean; readonly kept: boolean; readonly line: string }> {
  const answers = Object.fromEntries(labels.map((l, i) => [String(i), l]));
  // D90: `--via` names who sent it (`studio`, `studio-manager`); Loomwright 18.18.0 keeps `source: "human"` whatever it is.
  // D330: `--answered-by` on every answer from 19.5.3; before, only on AUT-OPTOUT (D158: any other lane question refused it).
  const by = answeredBy === undefined ? [] : ["--answered-by", answeredBy];
  const r = await run(laneScriptOf(installPath), ["lane-answer", laneDir, toolUseId, "--owner-command", ownerCommand, ...(via === undefined ? [] : ["--via", via]), ...by], {
    cwd: checkout,
    env,
    input: JSON.stringify(note === undefined || note.trim() === "" ? { answers } : { answers, note }),
    timeoutMs: 120_000,
  });
  const lines = (r.stdout + "\n" + r.stderr).split("\n").filter((l) => l.trim() !== "");
  const last = lines[lines.length - 1]?.trim() ?? "";
  const kept = (r.code === 4 || r.code === 3) && lines.some((l) => /^lane-answer: answer kept pending /.test(l.trim()));
  return { ok: r.code === 0, kept, line: last.slice(0, 300) };
}

/** The id `lane-status --inbox` gives a lane held `scope_hold`: answered with `lane-answer <lane_dir> scope_hold` (18.15.0+). */
export const SCOPE_HOLD_ID = "scope_hold";

/** `lane-scope-decide`'s decisions, as `lane-answer` names the one it ran (`… ⇒ lane-scope-decide <decision>`). */
export type ScopeDecision = "continue" | "serialize" | "defer" | "drop" | "revise";

/** The most lines kept from a scope read or decision. */
export const SCOPE_LINES_MAX = 20;

/** A script's non-empty output lines, stdout first, each cut to 300 characters, at most `SCOPE_LINES_MAX`. */
function outputLines(r: ScriptResult): string[] {
  return (r.stdout + "\n" + r.stderr)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .slice(0, SCOPE_LINES_MAX)
    .map((l) => l.slice(0, 300));
}

/** `lane-scope-check <lane_dir>`, read-only: its lines (`overlap — …`, `unreadable — …`, `clear`, `widening — …`), or `undefined` when it failed. */
export async function laneScopeCheck(run: ScriptRun, installPath: string, checkout: string, laneDir: string): Promise<string[] | undefined> {
  const r = await run(laneScriptOf(installPath), ["lane-scope-check", laneDir], { cwd: checkout, timeoutMs: 60_000 });
  return r.code === 0 ? outputLines(r) : undefined;
}

/**
 * The owner's answer to a held lane (Loomwright 18.15.0+): `lane-answer <lane_dir> scope_hold --owner-command '<cmd>'
 * --via studio`, stdin `{"answers":{"0":<label>}}`. Loomwright re-checks the scope, accepts only a label of the question
 * it rebuilds, records `scope re-gate: <lane> owner answered <header>: <label> (via studio)` on the parent run file, prints
 * `lane-answer: <lane> <header> — <label> ⇒ lane-scope-decide <decision>` and then runs that decision itself, so its
 * lines follow. Exit 0 decided; 1 refused, nothing written; 3 BLOCKED (no owner command). `env` is the lane command env,
 * as for `lane-answer`. Read off 18.16.1's `automate-lanes.d/scope.sh` `_lanes_scope_answer`.
 */
export async function laneScopeAnswer(
  run: ScriptRun,
  installPath: string,
  checkout: string,
  laneDir: string,
  label: string,
  ownerCommand: string,
  env: NodeJS.ProcessEnv,
  via = "studio",
  answeredBy?: string,
): Promise<{ readonly code: number | null; readonly lines: readonly string[] }> {
  // D117: `--answered-by` (Loomwright 18.28.0+) names who chose: when it was not the owner, and from 19.5.3 the owner too (D330); `--via` names only the client.
  const by = answeredBy === undefined ? [] : ["--answered-by", answeredBy];
  const r = await run(laneScriptOf(installPath), ["lane-answer", laneDir, SCOPE_HOLD_ID, "--owner-command", ownerCommand, "--via", via, ...by], {
    cwd: checkout,
    env,
    input: JSON.stringify({ answers: { "0": label } }),
    timeoutMs: 180_000,
  });
  return { code: r.code, lines: outputLines(r) };
}
