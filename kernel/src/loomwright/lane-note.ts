// S9 follow-up: the owner's note to one parked lane ("Tell this lane" on the Lanes page), through Loomwright 18.13.0's
// owner-note path (vikashruhilgit/loomwright#1143). Read off the installed script's header (`automate-lanes.sh`,
// "lane-launch" usage and launch contract 3b), not its internals:
//
//   lane-launch <lane_dir> --owner-command '<cmd>' --resume-run <lane run id> --owner-note-file <path>
//
// The note is a FILE (UTF-8, not blank, <= 8 KiB, never stdin). Loomwright checks it, runs its launch gate, refuses a
// lane with a live session (`lane_running`) or a done run (`run_done`), scrubs it (`meta-sync.sh scrub`: no home
// paths, e-mails or tokens), and only then queues it in `<lane>/.supervisor/inbox/owner-notes/` and resumes the lane's
// own run; the lane's driver records it verbatim on a `## Progress` line and hands it to the lane once, as untrusted
// owner input. Success prints `lane-launch: NOTE_QUEUED — <lane> — <id> — …`; an undeliverable note prints
// `lane-launch: NOTE_UNDELIVERED — <lane> — <reason> — …` first and exits 5 with nothing spawned; a launch refused
// otherwise (HELD, BLOCKED) takes the note back and adds `… — not_launched — …`.
//
// What the kernel adds, and nothing more (invariant 2: it owns the lifecycle; invariant 4: no second drain):
// - the capability check: the active install's lane script names `--owner-note-file` in its usage (a capability read,
//   not a version compare); an older install keeps the box disabled with the reason;
// - the lane must be parked: on the table, not removed or abandoned, no live `_lane-run` wrapper (Loomwright's own
//   liveness proof), no pending question (that one is steered by its answer, which carries a note) and no fresh answer
//   being resumed. Loomwright checks `lane_running` again under its launch lock, so a race refuses, never doubles;
// - the note's bounds before anything runs: not blank, at most 8 KiB of UTF-8, no NUL;
// - the file: the owner's text is written to a kernel-owned file under the Studio data dir (0600, never a shell
//   string), passed by path, and deleted when the script returns. The text is data, never an instruction to Studio;
// - the kill switch: engaged, nothing is launched;
// - one `lane_note_sent` event with the outcome;
// - D116: the app's own id for the note (`client_note_id`), so a send the app could not hear back from is asked about,
//   never guessed at, and a second send of the same note never queues it twice: while the first launch for that id runs,
//   a second one waits for it and answers with its outcome, and once a launch queued it, any later send of that id
//   answers with the recorded note instead of launching again. A refused or failed send records no success, so the
//   owner's retry after one goes to Loomwright as a new launch (its own `lane_running` check refuses a lane it resumed).
//
// The script is the ACTIVE install's (`resolveLoomwrightInstall`), not the coordinator session's recorded one: the run
// may have started on an install without the flag, and the lane's driver that consumes the note is the plugin the
// launch pins (`--plugin-dir` = the script's own install). Seen live on 2026-12-10 03:06Z: the owner ran exactly this
// command with 18.13.0 for lane L1 of a run started on an earlier install, and the lane recorded and acted on the note.

import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../loop/internal.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isRunId } from "../automate/run-state.js";
import { readBounded } from "./bounded-read.js";
import { withOwnerStopReleased } from "./lane-owner-stop.js";
import { isLaneDirOf, isLaneName, laneScriptOf, psRead, readLaneTable, readLanesOf, runScript } from "./lanes.js";
import type { LaneKernelState, PsRead, ScriptRun } from "./lanes.js";
import type { LaneRunRow } from "./lane-watch.js";

/** The event one note to a lane records. */
export const LANE_NOTE_EVENT = "lane_note_sent";

/** Loomwright's bound on a note (`--owner-note-file`: <= 8 KiB). */
export const LANE_NOTE_MAX_BYTES = 8 * 1024;

/** The flag an install's lane script must name for a note to be sent. */
export const OWNER_NOTE_FLAG = "--owner-note-file";

/** Whether `method path` is the owner's note to a lane: refused to a marked session by the API server. */
export function isLaneTellWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/tell$/.test(path);
}

/** The most bytes of the lane script read for the capability check (the 18.13.0 script is far smaller). */
const SCRIPT_READ_MAX = 2 * 1024 * 1024;

const capable = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly ok: boolean }>();

/**
 * Whether the install at `installPath` can pass a note to a lane: its `scripts/automate-lanes.sh` names
 * `--owner-note-file` (the lane-launch usage line, 18.13.0 on). Cached per path while the file's mtime and size hold.
 * `false` when the script can't be read.
 */
export function supportsOwnerNote(installPath: string): boolean {
  const script = laneScriptOf(installPath);
  let st: { mtimeMs: number; size: number };
  try {
    st = statSync(script);
  } catch {
    return false;
  }
  const seen = capable.get(script);
  if (seen !== undefined && seen.mtimeMs === st.mtimeMs && seen.size === st.size) return seen.ok;
  let ok = false;
  try {
    const read = readBounded(script, SCRIPT_READ_MAX);
    ok = read.kind === "ok" && read.text.includes(OWNER_NOTE_FLAG);
  } catch {
    ok = false;
  }
  capable.set(script, { mtimeMs: st.mtimeMs, size: st.size, ok });
  return ok;
}

/**
 * Whether the owner can tell a lane something now, for the Lanes page. `ready`: the box is on. Otherwise why not:
 * `needs_loomwright` (the active install has no note path, or can't be resolved), `working` (it runs or is resuming),
 * `waiting_question` (it waits on its own question; the answer carries a note), `closed` (the run finished or the
 * lane is done, closing (D168), abandoned or not on the table).
 */
export type LaneTellState = "ready" | "needs_loomwright" | "working" | "waiting_question" | "closed";

/** The tell state of one lane. Pure. */
export function laneTellState(kernelState: LaneKernelState | null, settled: boolean, supported: boolean): LaneTellState {
  // D168: a closing lane's work is finished; only its close-out is left, so there is nothing to tell it.
  if (settled || kernelState === null || kernelState === "done" || kernelState === "closing" || kernelState === "abandoned") return "closed";
  if (kernelState === "running" || kernelState === "resuming") return "working";
  if (kernelState === "awaiting_input") return "waiting_question";
  return supported ? "ready" : "needs_loomwright";
}

/** The owner's note to one lane. */
export interface LaneNoteInput {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly note: string;
  /** D116: the app's id for this note, one per note the owner writes; a second send with it never queues it twice. */
  readonly client_note_id?: string;
}

/** The shape of a client note id: a UUID, or any 8 to 64 letters, digits and dashes. */
export function isClientNoteId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9-]{8,64}$/.test(value);
}

/** Checks the body's shape and the note's bounds (not blank, <= 8 KiB of UTF-8, no NUL). Pure. */
export function laneNoteInputOf(body: unknown): LaneNoteInput | { readonly error: string; readonly message: string } {
  const b = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (!isRunId(b.parent_run_id)) return { error: "invalid_input", message: "the body needs parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "invalid_input", message: "the body needs lane, L1 to L99" };
  if (typeof b.note !== "string") return { error: "invalid_input", message: "the body needs note, the text for the lane" };
  if (b.note.trim() === "") return { error: "note_blank", message: "Write something for the lane first." };
  if (b.note.includes("\u0000")) return { error: "note_invalid", message: "The note can't contain a NUL character." };
  const bytes = Buffer.byteLength(b.note, "utf8");
  if (bytes > LANE_NOTE_MAX_BYTES) return { error: "note_too_long", message: `The note is ${bytes} bytes; Loomwright takes at most ${LANE_NOTE_MAX_BYTES} (8 KiB).` };
  if (b.client_note_id !== undefined && !isClientNoteId(b.client_note_id)) return { error: "invalid_input", message: "client_note_id must be 8 to 64 letters, digits or dashes" };
  return { parent_run_id: b.parent_run_id, lane: b.lane, note: b.note, ...(b.client_note_id === undefined ? {} : { client_note_id: b.client_note_id }) };
}

export interface TellLaneDeps {
  /** The active Loomwright install's path; throws when it can't be resolved. */
  readonly activeInstall: () => string;
  /** The lane command env for the coordinator session (`SessionManager.laneCommandEnv`); throws when it can't be built. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly killSwitchEngaged: () => boolean;
  /** The Studio data dir: the note's file goes under `<dataDir>/lane-notes/`. */
  readonly dataDir: string;
  readonly now: () => Date;
  readonly run?: ScriptRun;
  readonly ps?: PsRead;
  readonly nowMs?: () => number;
  /** Who sent it: the app or the CLI (D65), recorded on the event. */
  readonly client?: string;
}

export type TellLaneResult =
  | { readonly ok: true; readonly note_id: string; readonly line: string }
  | { readonly ok: false; readonly error: string; readonly message: string; readonly line?: string };

/** Loomwright's NOTE_UNDELIVERED reasons in the owner's words. */
const UNDELIVERED: Readonly<Record<string, string>> = Object.freeze({
  no_such_lane: "Loomwright has no such lane",
  lane_running: "the lane is working now; it can be told once it parks",
  run_done: "the lane's run is done",
  note_invalid: "Loomwright refused the note: it must be plain UTF-8 text up to 8 KiB, with no home-folder paths, e-mail addresses or tokens",
  needs_resume_run: "Loomwright needs the lane's run to resume with the note",
});

/** `lane-launch`'s outcome for a note, in the owner's words. Pure. */
export function noteOutcome(lane: string, code: number | null, stdout: string, stderr: string): TellLaneResult {
  const lines = (stdout + "\n" + stderr)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const launchLines = lines.filter((l) => l.startsWith("lane-launch:"));
  const queued = launchLines.find((l) => /^lane-launch: NOTE_QUEUED — /.test(l));
  if (code === 0 && queued !== undefined) {
    const id = /^lane-launch: NOTE_QUEUED — L[0-9]{1,2} — ([A-Za-z0-9_.-]{1,120})/.exec(queued)?.[1] ?? "";
    return { ok: true, note_id: id, line: queued.slice(0, 300) };
  }
  const line = (launchLines[0] ?? lines[0] ?? "").slice(0, 300);
  if (code === null) return { ok: false, error: "lane_launch_failed", message: `Loomwright's lane-launch did not finish for ${lane}; read the lane again before sending again.`, line };
  const undelivered = /^lane-launch: NOTE_UNDELIVERED — L[0-9]{1,2} — ([a-z_]+)/.exec(launchLines.find((l) => l.includes("NOTE_UNDELIVERED")) ?? "")?.[1];
  if (undelivered !== undefined) {
    return { ok: false, error: undelivered.startsWith("note_") ? undelivered : `note_${undelivered}`, message: `Not sent to ${lane}: ${UNDELIVERED[undelivered] ?? undelivered.replace(/_/g, " ")}.`, line };
  }
  if (code === 4 || /^lane-launch: HELD — /.test(line)) {
    return { ok: false, error: "lane_launch_held", message: `Not sent to ${lane}: Loomwright held the launch for the machine's load and took the note back. Send it again in a minute.`, line };
  }
  if (code === 3 || /^lane-launch: BLOCKED — /.test(line)) return { ok: false, error: "lane_launch_blocked", message: `Not sent to ${lane}: Loomwright blocked the launch (${line.replace(/^lane-launch: /, "")}).`, line };
  if (code === 0) return { ok: false, error: "note_unconfirmed", message: `Loomwright launched ${lane} but did not confirm the note was queued (${line || "no output"}).`, line };
  return { ok: false, error: "lane_launch_refused", message: `Not sent to ${lane}: ${line.replace(/^lane-launch: /, "") || `lane-launch exited ${code}`}.`, line };
}

/** The launches running now, by `noteKey`: a second send of the same note waits for the first one's outcome. */
const inFlight = new Map<string, Promise<TellLaneResult>>();

const noteKey = (checkout: string, parentRunId: string, lane: string, clientNoteId: string): string => [resolvedPath(checkout), parentRunId, lane, clientNoteId].join("\u0000");

/** What the kernel recorded for one client note id of `lane`: its `lane_note_sent` event, newest first. */
interface RecordedNote {
  readonly ok: boolean;
  readonly note_id: string;
  readonly error: string;
  readonly message: string;
  readonly line: string;
}

function recordedNote(store: Store, r: LaneRunRow, lane: string, clientNoteId: string): RecordedNote | undefined {
  // Through the (session_id, kind, id) index: every note of a run is recorded on its coordinator session.
  const rows = store
    .prepare<[number, string], { payload_json: string | null }>("SELECT payload_json FROM events WHERE session_id = ? AND kind = ? ORDER BY id DESC")
    .all(r.coordinator_session, LANE_NOTE_EVENT);
  let failed: RecordedNote | undefined;
  for (const row of rows) {
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(row.payload_json ?? "null") as Record<string, unknown>;
    } catch {
      continue;
    }
    if (p === null || typeof p !== "object" || p.client_note_id !== clientNoteId || p.lane !== lane || p.lane_run !== r.id) continue;
    const seen: RecordedNote = {
      ok: p.ok === true,
      note_id: typeof p.note_id === "string" ? p.note_id : "",
      error: typeof p.error === "string" ? p.error : "",
      message: typeof p.message === "string" ? p.message : "",
      line: typeof p.line === "string" ? p.line : "",
    };
    // A success anywhere in the note's history is the answer: a later failed retry never un-sends it.
    if (seen.ok) return seen;
    failed ??= seen;
  }
  return failed;
}

/** D116: where one note the app sent stands, by its client id. */
export type LaneNoteStatus =
  | { readonly state: "pending" }
  | { readonly state: "sent"; readonly note_id: string; readonly line: string }
  | { readonly state: "not_sent"; readonly error: string; readonly message: string; readonly line: string }
  | { readonly state: "none" };

/**
 * Where the note with `clientNoteId` to `lane` of linked run `parentRunId` stands: `pending` while its launch runs,
 * `sent` once a launch queued it, `not_sent` when its last launch was refused or failed, `none` when the kernel never
 * took it (or refused it before any launch, which records nothing). `undefined` when no such run is linked. A pure read.
 */
export function laneNoteStatus(store: Store, checkout: string, parentRunId: string, lane: string, clientNoteId: string): LaneNoteStatus | undefined {
  const r = laneRunOf(store, checkout, parentRunId);
  if (r === undefined) return undefined;
  if (inFlight.has(noteKey(r.checkout, parentRunId, lane, clientNoteId))) return { state: "pending" };
  const seen = recordedNote(store, r, lane, clientNoteId);
  if (seen === undefined) return { state: "none" };
  return seen.ok ? { state: "sent", note_id: seen.note_id, line: seen.line } : { state: "not_sent", error: seen.error, message: seen.message, line: seen.line };
}

/** The linked run `parentRunId` in `checkout`. */
function laneRunOf(store: Store, checkout: string, parentRunId: string): LaneRunRow | undefined {
  return store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), parentRunId);
}

const firstOf = (err: unknown): string => (err instanceof Error ? (err.message.split("\n")[0] ?? "unavailable") : "unavailable");

/**
 * Send the owner's note to one parked lane of linked run `input.parent_run_id` in `checkout` (see the module comment).
 * Every refusal before the launch runs nothing. Never throws.
 */
export async function tellLane(store: Store, checkout: string, input: LaneNoteInput, deps: TellLaneDeps): Promise<TellLaneResult> {
  const r = laneRunOf(store, checkout, input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const cid = input.client_note_id;
  if (cid === undefined) return tellOnce(store, r, input, deps);
  // D116: the same note again. Join the launch still running for it, or answer from the one that queued it.
  const key = noteKey(r.checkout, input.parent_run_id, input.lane, cid);
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const seen = recordedNote(store, r, input.lane, cid);
  if (seen?.ok === true) return { ok: true, note_id: seen.note_id, line: seen.line };
  const told = tellOnce(store, r, input, deps);
  inFlight.set(key, told);
  try {
    return await told;
  } finally {
    inFlight.delete(key);
  }
}

/** One send of `input` to linked run `r`: the checks, the launch, and its `lane_note_sent` event. Never throws. */
async function tellOnce(store: Store, r: LaneRunRow, input: LaneNoteInput, deps: TellLaneDeps): Promise<TellLaneResult> {
  if (r.settled_at !== null) return { ok: false, error: "lane_run_settled", message: `${input.parent_run_id} has finished; its lanes are closed out` };
  if (deps.killSwitchEngaged()) return { ok: false, error: "kill_switch", message: "Everything is stopped; turn the stop off to tell a lane something." };
  if (r.owner_command === "") return { ok: false, error: "owner_command_unknown", message: "Studio has no command recorded for this run, and Loomwright needs it to resume a lane." };
  let install: string;
  try {
    install = deps.activeInstall();
  } catch (err) {
    return { ok: false, error: "loomwright_unavailable", message: `the active Loomwright install can't be resolved: ${firstOf(err)}` };
  }
  if (!supportsOwnerNote(install)) return { ok: false, error: "needs_loomwright", message: "Telling a lane something needs Loomwright 18.13.0 or later." };
  const table = readLaneTable(r.checkout, r.parent_run_id);
  if (table === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table can't be read now" };
  const row = table.find((t) => t.lane === input.lane);
  if (row === undefined) return { ok: false, error: "lane_unknown", message: `${input.parent_run_id} has no lane ${input.lane}` };
  if (!isLaneDirOf(row.path, r.checkout, r.parent_run_id)) return { ok: false, error: "lane_path_invalid", message: "the lane table names a path outside this run's lanes folder" };
  if (row.run_id === null || !isRunId(row.run_id)) return { ok: false, error: "lane_run_id_unknown", message: `the lane table records no run id for ${input.lane}` };
  const states = readLanesOf(r.checkout, r.parent_run_id, deps.ps ?? psRead, deps.nowMs?.() ?? Date.now());
  if (states === undefined) return { ok: false, error: "lane_table_unreadable", message: "the run's lane table or a lane's inbox can't be read now" };
  const kernelState = states.states.find((s) => s.lane === input.lane)?.state ?? null;
  const state = laneTellState(kernelState, false, true);
  if (state === "working") return { ok: false, error: "lane_working", message: `${input.lane} is working; it can be told once it parks.` };
  if (state === "waiting_question") return { ok: false, error: "lane_waiting_question", message: `${input.lane} is waiting on its own question: answer it, and add your note to the answer.` };
  if (state === "closed") return { ok: false, error: "lane_not_live", message: kernelState === "closing" ? `${input.lane}'s work is finished; Loomwright is closing it out.` : `${input.lane} is already ${row.state}` };
  let env: NodeJS.ProcessEnv;
  try {
    env = deps.envOf(r.coordinator_session);
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: firstOf(err) };
  }
  // The owner's text goes to a file Loomwright reads by path: never a shell string, never an argument, never stdin.
  const dir = join(deps.dataDir, "lane-notes");
  const file = join(dir, `${randomUUID()}.txt`);
  let result: TellLaneResult;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, input.note, { encoding: "utf8", mode: 0o600, flag: "wx" });
    const run = deps.run ?? runScript;
    const args = ["lane-launch", row.path, "--owner-command", r.owner_command, "--resume-run", row.run_id, "--owner-note-file", file];
    // A note to a lane the owner stopped brings it back, as their Continue does (`./lane-owner-stop.ts`).
    const sent = await withOwnerStopReleased(
      { run, install, checkout: r.checkout, parentRunId: r.parent_run_id, lane: input.lane },
      async () => {
        const out = await run(laneScriptOf(install), args, { cwd: r.checkout, env, timeoutMs: 180_000 });
        return noteOutcome(input.lane, out.code, out.stdout, out.stderr);
      },
      (told) => told.ok,
    );
    result = sent.released ? sent.result : { ok: false, error: "stop_not_released", message: `Not sent to ${input.lane}: it stays stopped, because Loomwright did not release it (${sent.why}). Try again.` };
  } catch (err) {
    result = { ok: false, error: "lane_launch_failed", message: `the note could not be handed to Loomwright: ${firstOf(err)}` };
  } finally {
    rmSync(file, { force: true });
  }
  try {
    appendEvent(
      store,
      LANE_NOTE_EVENT,
      { sessionId: r.coordinator_session, taskId: null },
      {
        by: "owner", ...(deps.client === undefined ? {} : { client: deps.client }), lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane,
        note: input.note, ...(input.client_note_id === undefined ? {} : { client_note_id: input.client_note_id }),
        ok: result.ok, ...(result.ok ? { note_id: result.note_id } : { error: result.error, message: result.message }), line: result.ok ? result.line : (result.line ?? ""),
      },
      deps.now().toISOString(),
    );
  } catch {
    // The launch ran either way.
  }
  return result;
}
