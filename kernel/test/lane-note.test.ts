// "Tell this lane": the owner's note to one parked lane through Loomwright 18.13.0's owner-note path
// (`lane-launch <lane> --owner-command '<cmd>' --resume-run <lane run id> --owner-note-file <path>`). Never a real
// Loomwright, lane process or model: the lane script, `ps` and the install are fakes; the install's script is a file
// whose usage text does or does not name `--owner-note-file`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LANE_NOTE_EVENT, LANE_NOTE_MAX_BYTES, isLaneTellWrite, laneNoteInputOf, laneNoteStatus, laneNotesOf, laneTellState, noteOutcome, ownerNoteSupport, tellLane, workingNoteOutcome } from "../src/loomwright/lane-note.js";
import type { TellLaneDeps } from "../src/loomwright/lane-note.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 400;
const START = "Wed Dec 9 00:55:20 2026";
const OWNER_COMMAND = "/loomwright:automate --backlog b --parallel 3";

let env: ToolEnv;
let newInstall: string;
let oldInstall: string;
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(co(), RUN), lane);

/** An install whose lane script's usage does (18.13.0) or does not (18.12.1) name the note flag. */
function install(withFlag: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "studio-lw-install-"));
  mkdirSync(join(root, "scripts"));
  const usage = withFlag
    ? "#   lane-launch <lane_dir> --owner-command '<cmd>' [--resume-run <run_id> [--owner-note-file <path>] | --continue]\n"
    : "#   lane-launch <lane_dir> --owner-command '<cmd>' [--resume-run <run_id> | --continue]\n";
  writeFileSync(join(root, "scripts", "automate-lanes.sh"), `#!/usr/bin/env bash\n${usage}`);
  return root;
}

/** L1 running (a live wrapper), L2 waiting on its question, L3 removed, L4 parked (its process ended, nothing pending). */
function fixture(): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const rows = [["L1", "4242", "launched"], ["L2", "51", "launched"], ["L3", "7", "removed"], ["L4", "99", "launched"]];
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows.map(([lane, pid, state]) => `${lane}\t${laneDir(lane as string)}\t.supervisor/requirements/${lane}.md\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\t${state}\t2026-12-09T00:56:00Z\t-\n`).join(""));
  mkdirSync(join(laneDir("L2"), ".supervisor", "inbox", "questions"), { recursive: true });
  writeFileSync(join(laneDir("L2"), ".supervisor", "inbox", "questions", "toolu_2.json"), "{}");
  mkdirSync(laneDir("L4"), { recursive: true });
}

const ps: PsRead = (p) => (p === 4242 ? { lstart: START, command: `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L1")} --owner-command x` } : undefined);

/** A recorded script call: its args and the note file's text at the time of the call. */
interface Call {
  readonly script: string;
  readonly args: readonly string[];
  readonly note: string | null;
  readonly env: NodeJS.ProcessEnv | undefined;
}

function recorder(answer: { code: number | null; stdout: string; stderr?: string }): { run: ScriptRun; calls: Call[] } {
  const calls: Call[] = [];
  const run: ScriptRun = async (script, args, opts) => {
    const i = args.includes("--note-file") ? args.indexOf("--note-file") : args.indexOf("--owner-note-file");
    const path = i >= 0 ? args[i + 1] : undefined;
    calls.push({ script, args, note: path !== undefined && existsSync(path) ? readFileSync(path, "utf8") : null, env: opts.env });
    return { code: answer.code, stdout: answer.stdout, stderr: answer.stderr ?? "" };
  };
  return { run, calls };
}

const QUEUED = "lane-launch: NOTE_QUEUED — L4 — note-20261210T030559Z-0bd58d72 — queued for the lane's driver\n";

function deps(run: ScriptRun, over: Partial<TellLaneDeps> = {}): TellLaneDeps {
  return {
    activeInstall: () => newInstall,
    envOf: (id) => ({ PATH: "/usr/bin", LANE_ENV_FOR: String(id) }),
    killSwitchEngaged: () => false,
    dataDir: env.dataDir,
    now: () => new Date("2026-12-10T03:05:59Z"),
    run,
    ps,
    nowMs: () => Date.parse("2026-12-10T03:05:59Z"),
    ...over,
  };
}

const notesDir = (): string => join(env.dataDir, "lane-notes");
const events = (): Record<string, unknown>[] =>
  env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(LANE_NOTE_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  env = toolEnv("studio-lane-note-");
  mkdirSync(dir(), { recursive: true });
  newInstall = install(true);
  oldInstall = install(false);
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', ?, ?)")
    .run(co(), RUN, COORD, OWNER_COMMAND, "2026-12-09T00:55:30Z");
  fixture();
});
afterEach(() => env.close());

const PARKED_ONLY = { parked: true, working: false };
const BOTH = { parked: true, working: true };
const NEITHER = { parked: false, working: false };

/** An install that also takes a note for a working lane (vikashruhilgit/loomwright#1326), with that script's own usage lines. */
function noteInstall(): string {
  const root = install(true);
  writeFileSync(join(root, "scripts", "automate-lanes.sh"), "#   lane-launch <lane_dir> --owner-command '<cmd>' [--resume-run <run_id> [--owner-note-file <path>] | --continue]\n#   lane-note <lane_dir> --note-file <path> [--id <caller id>]   the owner's note for a lane that is WORKING: queued without\n");
  return root;
}

describe("the capability check (ownerNoteSupport)", () => {
  it("reads what the install's lane script names, and nothing for an older or missing script", () => {
    expect(ownerNoteSupport(newInstall)).toEqual(PARKED_ONLY);
    expect(ownerNoteSupport(noteInstall())).toEqual(BOTH);
    expect(ownerNoteSupport(oldInstall)).toEqual(NEITHER);
    expect(ownerNoteSupport(join(tmpdir(), "no-such-install"))).toEqual(NEITHER);
  });

  it("the installed Loomwright 18.13.0 script, when present on this machine, names the flag", () => {
    const real = join(process.env.HOME ?? "", ".claude", "plugins", "cache", "atelier", "loomwright", "18.13.0");
    if (!existsSync(join(real, "scripts", "automate-lanes.sh"))) return;
    expect(ownerNoteSupport(real)).toEqual(PARKED_ONLY);
  });
});

describe("the tell state per lane (laneTellState)", () => {
  it("is ready for a parked lane on a capable install; otherwise says why", () => {
    expect(laneTellState("stopped", false, PARKED_ONLY)).toBe("ready");
    expect(laneTellState("stopped", false, NEITHER)).toBe("needs_loomwright");
    expect(laneTellState("running", false, PARKED_ONLY)).toBe("working");
    expect(laneTellState("resuming", false, PARKED_ONLY)).toBe("working");
    for (const support of [PARKED_ONLY, BOTH]) {
      expect(laneTellState("awaiting_input", false, support)).toBe("waiting_question");
      expect(laneTellState("done", false, support)).toBe("closed");
      expect(laneTellState("abandoned", false, support)).toBe("closed");
      expect(laneTellState(null, false, support)).toBe("closed");
      expect(laneTellState("stopped", true, support)).toBe("closed");
      expect(laneTellState("running", true, support)).toBe("closed");
    }
  });

  it("a working lane can be told on an install with lane-note; one just being started again cannot yet", () => {
    expect(laneTellState("running", false, BOTH)).toBe("ready_working");
    expect(laneTellState("resuming", false, BOTH)).toBe("starting");
    expect(laneTellState("stopped", false, BOTH)).toBe("ready");
  });

  it("the Lanes page carries it per lane, from the active install", async () => {
    const statusRun: ScriptRun = async () => ({ code: 1, stdout: "", stderr: "not read here" });
    const base = { run: statusRun, ps, installOf: () => "/coordinator-install", nowMs: () => Date.parse("2026-12-10T03:05:59Z") };
    const capable = await lanePage(env.store, env.checkout, RUN, { ...base, activeInstall: () => newInstall });
    expect(capable?.lanes.map((l) => [l.lane, l.tell])).toEqual([["L1", "working"], ["L2", "waiting_question"], ["L3", "closed"], ["L4", "ready"]]);
    const old = await lanePage(env.store, env.checkout, RUN, { ...base, activeInstall: () => oldInstall });
    expect(old?.lanes.find((l) => l.lane === "L4")?.tell).toBe("needs_loomwright");
    const unresolved = await lanePage(env.store, env.checkout, RUN, { ...base, activeInstall: () => { throw new Error("ambiguous_install"); } });
    expect(unresolved?.lanes.find((l) => l.lane === "L4")?.tell).toBe("needs_loomwright");
  });
});

describe("the body (laneNoteInputOf)", () => {
  it("refuses a blank note, one over 8 KiB of UTF-8, a NUL, and a bad run or lane", () => {
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4", note: "  \n " })).toMatchObject({ error: "note_blank" });
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4", note: "x".repeat(LANE_NOTE_MAX_BYTES + 1) })).toMatchObject({ error: "note_too_long" });
    // 8 KiB is counted in bytes: 2731 three-byte characters are 8193 bytes.
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4", note: "€".repeat(2731) })).toMatchObject({ error: "note_too_long" });
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4", note: "x".repeat(LANE_NOTE_MAX_BYTES) })).toMatchObject({ lane: "L4" });
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4", note: "a\u0000b" })).toMatchObject({ error: "note_invalid" });
    expect(laneNoteInputOf({ parent_run_id: "../x", lane: "L4", note: "hi" })).toMatchObject({ error: "invalid_input" });
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L0", note: "hi" })).toMatchObject({ error: "invalid_input" });
    expect(laneNoteInputOf({ parent_run_id: RUN, lane: "L4" })).toMatchObject({ error: "invalid_input" });
  });

  it("the API server refuses the route to a kernel-started session", () => {
    expect(isLaneTellWrite("POST", "/loomwright/workspaces/5/lanes/tell")).toBe(true);
    expect(isLaneTellWrite("GET", "/loomwright/workspaces/5/lanes/tell")).toBe(false);
    expect(isLaneTellWrite("POST", "/loomwright/workspaces/5/lanes/stop")).toBe(false);
  });
});

describe("sending a note (tellLane)", () => {
  it("supported + parked: lane-launch --resume-run with the note as a kernel-owned file, deleted after; NOTE_QUEUED surfaces", async () => {
    const { run, calls } = recorder({ code: 0, stdout: QUEUED });
    // Shell metacharacters and quotes are the owner's text, passed as file content only.
    const note = "Re-check PR #1130 at its head; don't push. $(rm -rf ~) `x` 'q' \"d\"\n";
    const told = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L4", note }, deps(run, { client: "app" }));
    expect(told).toEqual({ ok: true, note_id: "note-20261210T030559Z-0bd58d72", line: QUEUED.trim() });
    expect(calls).toHaveLength(1);
    const call = calls[0] as Call;
    expect(call.script).toBe(join(newInstall, "scripts", "automate-lanes.sh"));
    const file = call.args[call.args.indexOf("--owner-note-file") + 1] as string;
    expect(call.args).toEqual(["lane-launch", laneDir("L4"), "--owner-command", OWNER_COMMAND, "--resume-run", `${RUN}-L4`, "--owner-note-file", file]);
    expect(file.startsWith(notesDir())).toBe(true);
    expect(call.note).toBe(note);
    expect(call.args.some((a) => a.includes("rm -rf"))).toBe(false);
    expect(call.env?.LANE_ENV_FOR).toBe(String(COORD));
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(notesDir())).toEqual([]);
    expect(events()).toEqual([
      expect.objectContaining({ by: "owner", client: "app", parent_run_id: RUN, lane: "L4", note, ok: true, note_id: "note-20261210T030559Z-0bd58d72" }),
    ]);
  });

  it("an older install: refused with the version it needs, nothing launched", async () => {
    const { run, calls } = recorder({ code: 0, stdout: QUEUED });
    const told = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L4", note: "hi" }, deps(run, { activeInstall: () => oldInstall }));
    expect(told).toMatchObject({ ok: false, error: "needs_loomwright", message: "Telling a lane something needs Loomwright 18.13.0 or later." });
    const unresolved = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L4", note: "hi" }, deps(run, { activeInstall: () => { throw new Error("not_installed"); } }));
    expect(unresolved).toMatchObject({ ok: false, error: "loomwright_unavailable" });
    expect(calls).toEqual([]);
  });

  it("a running lane, one waiting on its question, and a removed one: refused, never touched", async () => {
    const { run, calls } = recorder({ code: 0, stdout: QUEUED });
    const tell = (lane: string) => tellLane(env.store, env.checkout, { parent_run_id: RUN, lane, note: "hi" }, deps(run));
    expect(await tell("L1")).toMatchObject({ ok: false, error: "lane_working", message: "L1 is working; it can be told once it parks. Telling a working lane needs a newer Loomwright." });
    expect(await tell("L2")).toMatchObject({ ok: false, error: "lane_waiting_question" });
    expect(await tell("L3")).toMatchObject({ ok: false, error: "lane_not_live" });
    expect(await tell("L9")).toMatchObject({ ok: false, error: "lane_unknown" });
    expect(calls).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("a settled run, an unlinked run, the kill switch, or no recorded command: refused before anything runs", async () => {
    const { run, calls } = recorder({ code: 0, stdout: QUEUED });
    const input = { parent_run_id: RUN, lane: "L4", note: "hi" };
    expect(await tellLane(env.store, env.checkout, input, deps(run, { killSwitchEngaged: () => true }))).toMatchObject({ ok: false, error: "kill_switch" });
    expect(await tellLane(env.store, env.checkout, { ...input, parent_run_id: "automate-2026-01-01-000000" }, deps(run))).toMatchObject({ ok: false, error: "lane_run_unknown" });
    env.store.prepare("UPDATE lane_runs SET owner_command = ''").run();
    expect(await tellLane(env.store, env.checkout, input, deps(run))).toMatchObject({ ok: false, error: "owner_command_unknown" });
    env.store.prepare("UPDATE lane_runs SET settled_at = '2026-12-10T00:00:00Z'").run();
    expect(await tellLane(env.store, env.checkout, input, deps(run))).toMatchObject({ ok: false, error: "lane_run_settled" });
    expect(calls).toEqual([]);
  });

  it("Loomwright's refusal surfaces in words, and the note file is still deleted", async () => {
    const { run, calls } = recorder({ code: 5, stdout: "lane-launch: NOTE_UNDELIVERED — L4 — lane_running — a session is live\n" });
    const told = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L4", note: "hi" }, deps(run));
    expect(told).toMatchObject({ ok: false, error: "note_lane_running", message: "Not sent to L4: the lane is working now; it can be told once it parks." });
    expect(calls).toHaveLength(1);
    expect(readdirSync(notesDir())).toEqual([]);
    expect(events()).toEqual([expect.objectContaining({ ok: false, error: "note_lane_running" })]);
  });
});

// D116 (live 2026-12-16): the app's 10 s deadline passed while lane-launch queued the note to L19 (16 s, kernel at about
// 90% CPU), so the card said it failed. The app now sends its own id for the note and asks where it stands; the kernel
// never queues one id twice.
describe("one note, sent again (client_note_id, D116)", () => {
  const CID = "5f0c6d2e-7a51-4c1b-9f43-2b8e7c1d0a99";
  const input = { parent_run_id: RUN, lane: "L4", note: "Merge origin/main and renumber AL-660.", client_note_id: CID };

  /** A lane-launch that answers only when `release` is called, as a slow one under load does. */
  function gated(answer: { code: number | null; stdout: string }): { run: ScriptRun; calls: Call[]; release: () => void } {
    const calls: Call[] = [];
    let release: () => void = () => undefined;
    const open = new Promise<void>((done) => {
      release = done;
    });
    const run: ScriptRun = async (script, args, opts) => {
      calls.push({ script, args, note: null, env: opts.env });
      await open;
      return { code: answer.code, stdout: answer.stdout, stderr: "" };
    };
    return { run, calls, release: () => release() };
  }

  it("the body takes an optional client id of 8 to 64 letters, digits or dashes", () => {
    expect(laneNoteInputOf(input)).toEqual(input);
    expect(laneNoteInputOf({ ...input, client_note_id: "short" })).toMatchObject({ error: "invalid_input" });
    expect(laneNoteInputOf({ ...input, client_note_id: "x; rm -rf ~" })).toMatchObject({ error: "invalid_input" });
    expect(laneNoteInputOf({ ...input, client_note_id: 7 })).toMatchObject({ error: "invalid_input" });
  });

  it("a second send while the first launch still runs waits for it: one launch, one event, the same answer; the read says pending, then sent", async () => {
    const { run, calls, release } = gated({ code: 0, stdout: QUEUED });
    const first = tellLane(env.store, env.checkout, input, deps(run, { client: "app" }));
    await new Promise((done) => setTimeout(done, 20));
    expect(calls).toHaveLength(1);
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L4", CID)).toEqual({ state: "pending" });
    const second = tellLane(env.store, env.checkout, input, deps(run, { client: "app" }));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ ok: true, note_id: "note-20261210T030559Z-0bd58d72", line: QUEUED.trim() });
    expect(b).toEqual(a);
    expect(calls).toHaveLength(1);
    expect(events()).toEqual([expect.objectContaining({ lane: "L4", ok: true, client_note_id: CID, note_id: "note-20261210T030559Z-0bd58d72" })]);
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L4", CID)).toEqual({ state: "sent", note_id: "note-20261210T030559Z-0bd58d72", line: QUEUED.trim() });
  });

  it("a send after the note was queued answers with the recorded note and launches nothing", async () => {
    const { run, calls } = recorder({ code: 0, stdout: QUEUED });
    await tellLane(env.store, env.checkout, input, deps(run));
    // The lane is still parked in this fixture, so only the client id keeps the retry from queueing it again.
    const again = await tellLane(env.store, env.checkout, input, deps(run));
    expect(again).toEqual({ ok: true, note_id: "note-20261210T030559Z-0bd58d72", line: QUEUED.trim() });
    expect(calls).toHaveLength(1);
    expect(events()).toHaveLength(1);
    // Another note (another id) is a new send.
    await tellLane(env.store, env.checkout, { ...input, client_note_id: "0b7f9a1c-2d3e-4f50-8a6b-7c8d9e0f1a2b" }, deps(run));
    expect(calls).toHaveLength(2);
  });

  it("a launch Loomwright held reads not_sent with its words, and the owner's retry of the same note launches again", async () => {
    const held = recorder({ code: 4, stdout: "lane-launch: HELD — L4 — memory_pressure — not_launched — note taken back\n" });
    expect(await tellLane(env.store, env.checkout, input, deps(held.run))).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L4", CID)).toMatchObject({ state: "not_sent", error: "lane_launch_held", message: expect.stringContaining("Send it again in a minute") });
    const queued = recorder({ code: 0, stdout: QUEUED });
    expect(await tellLane(env.store, env.checkout, input, deps(queued.run))).toMatchObject({ ok: true });
    expect(queued.calls).toHaveLength(1);
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L4", CID)).toMatchObject({ state: "sent" });
  });

  it("reads none for an id the kernel never took (or refused before any launch), and nothing for an unlinked run", async () => {
    const { run } = recorder({ code: 0, stdout: QUEUED });
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L4", CID)).toEqual({ state: "none" });
    expect(await tellLane(env.store, env.checkout, { ...input, lane: "L1" }, deps(run))).toMatchObject({ error: "lane_working" });
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L1", CID)).toEqual({ state: "none" });
    await tellLane(env.store, env.checkout, input, deps(run));
    // The same id names one lane's note: another lane's read of it is none.
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L2", CID)).toEqual({ state: "none" });
    expect(laneNoteStatus(env.store, env.checkout, "automate-2026-01-01-000000", "L4", CID)).toBeUndefined();
  });
});

describe("lane-launch's output in words (noteOutcome)", () => {
  it("reads each of Loomwright's outcomes", () => {
    expect(noteOutcome("L4", 5, "lane-launch: NOTE_UNDELIVERED — L4 — note_invalid — scrub hit\n", "")).toMatchObject({ ok: false, error: "note_invalid", message: expect.stringContaining("no home-folder paths, e-mail addresses or tokens") });
    expect(noteOutcome("L4", 5, "lane-launch: NOTE_UNDELIVERED — L4 — run_done — x\n", "")).toMatchObject({ error: "note_run_done", message: "Not sent to L4: the lane's run is done." });
    expect(noteOutcome("L4", 4, "lane-launch: HELD — L4 — memory_pressure — not_launched — note taken back\n", "")).toMatchObject({ ok: false, error: "lane_launch_held" });
    expect(noteOutcome("L4", 3, "lane-launch: BLOCKED — L4 — no owner-invoked command — not_launched\n", "")).toMatchObject({ ok: false, error: "lane_launch_blocked" });
    expect(noteOutcome("L4", null, "", "")).toMatchObject({ ok: false, error: "lane_launch_failed" });
    expect(noteOutcome("L4", 0, "lane-launch: launched L4\n", "")).toMatchObject({ ok: false, error: "note_unconfirmed" });
    expect(noteOutcome("L4", 0, `noise\n${QUEUED}`, "")).toMatchObject({ ok: true, note_id: "note-20261210T030559Z-0bd58d72" });
  });
});

describe("a note to a working lane (lane-note)", () => {
  const CID = "5f0c6d2e-7a51-4c1b-9f43-2b8e7c1d0a99";
  const NOTE_ID = "note-20261225T101500Z-0bd58d72";
  const LEFT = `lane-note: NOTE_QUEUED — L1 — ${NOTE_ID} — the lane is handed it with its next step\n`;
  const input = { parent_run_id: RUN, lane: "L1", note: "Say in the changelog that two checks never ran.\n", client_note_id: CID };
  let capableInstall: string;
  beforeEach(() => {
    capableInstall = noteInstall();
  });
  const at = (run: ScriptRun, over: Partial<TellLaneDeps> = {}): TellLaneDeps => deps(run, { activeInstall: () => capableInstall, ...over });

  it("runs lane-note alone, with the text in a file and the app's id: no owner command, no launch, no resume", async () => {
    const { run, calls } = recorder({ code: 0, stdout: LEFT });
    env.store.prepare("UPDATE lane_runs SET owner_command = ''").run();
    expect(await tellLane(env.store, env.checkout, input, at(run))).toEqual({ ok: true, note_id: NOTE_ID, line: LEFT.trim() });
    expect(calls).toHaveLength(1);
    const file = calls[0]?.args[3] as string;
    expect(calls[0]?.args).toEqual(["lane-note", laneDir("L1"), "--note-file", file, "--id", CID]);
    expect(calls[0]?.note).toBe(input.note);
    expect(existsSync(file)).toBe(false);
    expect(events()).toEqual([expect.objectContaining({ lane: "L1", ok: true, note: input.note, note_id: NOTE_ID, client_note_id: CID })]);
    // The same note again is answered from the record.
    expect(await tellLane(env.store, env.checkout, input, at(run))).toMatchObject({ ok: true, note_id: NOTE_ID });
    expect(calls).toHaveLength(1);
  });

  it("the kill switch refuses it before anything runs", async () => {
    const { run, calls } = recorder({ code: 0, stdout: LEFT });
    expect(await tellLane(env.store, env.checkout, input, at(run, { killSwitchEngaged: () => true }))).toMatchObject({ error: "kill_switch" });
    expect(calls).toEqual([]);
  });

  it("a merge that came first: says so, and records nothing as sent", async () => {
    const { run } = recorder({ code: 6, stdout: "lane-note: ALREADY_MERGED — L1 — https://github.com/o/r/pull/1313 — nothing queued; the note file is untouched\n" });
    expect(await tellLane(env.store, env.checkout, input, at(run))).toMatchObject({ ok: false, error: "note_already_merged", message: "Not sent: PR #1313 had already merged, so L1 can no longer act on it." });
    expect(laneNoteStatus(env.store, env.checkout, RUN, "L1", CID)).toMatchObject({ state: "not_sent", error: "note_already_merged" });
  });

  it("an unfinished lane-note is asked about again with its id, even once the lane has parked: never a second note", async () => {
    const lost = recorder({ code: null, stdout: "" });
    expect(await tellLane(env.store, env.checkout, input, at(lost.run))).toMatchObject({ ok: false, error: "lane_note_unfinished" });
    const again = recorder({ code: 0, stdout: LEFT });
    expect(await tellLane(env.store, env.checkout, input, at(again.run, { ps: () => undefined }))).toMatchObject({ ok: true, note_id: NOTE_ID });
    expect(again.calls.map((c) => c.args[0])).toEqual(["lane-note"]);
  });

  it("the same, when Loomwright never got the note: it then goes with the parked lane's resume", async () => {
    const lost = recorder({ code: null, stdout: "" });
    await tellLane(env.store, env.checkout, input, at(lost.run));
    const calls: string[] = [];
    const run: ScriptRun = async (_script, args) => {
      calls.push(args[0] as string);
      return args[0] === "lane-note" ? { code: 5, stdout: "lane-note: NOTE_UNDELIVERED — L1 — not_running — no live session — nothing queued\n", stderr: "" } : { code: 0, stdout: QUEUED.replace("L4", "L1"), stderr: "" };
    };
    expect(await tellLane(env.store, env.checkout, input, at(run, { ps: () => undefined }))).toMatchObject({ ok: true });
    expect(calls.filter((c) => c === "lane-note" || c === "lane-launch")).toEqual(["lane-note", "lane-launch"]);
  });

  it("a parked lane that was started again meanwhile gets the note as a working one, not a refusal", async () => {
    const calls: string[] = [];
    const run: ScriptRun = async (_script, args) => {
      calls.push(args[0] as string);
      return args[0] === "lane-note" ? { code: 0, stdout: LEFT.replace("L1", "L4"), stderr: "" } : { code: 5, stdout: "lane-launch: NOTE_UNDELIVERED — L4 — lane_running — a session is live\n", stderr: "" };
    };
    expect(await tellLane(env.store, env.checkout, { ...input, lane: "L4" }, at(run))).toMatchObject({ ok: true, note_id: NOTE_ID });
    expect(calls.filter((c) => c === "lane-note" || c === "lane-launch")).toEqual(["lane-launch", "lane-note"]);
  });

  it("says each refusal in plain words", () => {
    const no = (why: string) => workingNoteOutcome("L1", 5, `lane-note: NOTE_UNDELIVERED — L1 — ${why} — detail — nothing queued; the note file is untouched\n`, "");
    expect(no("driver_too_old")).toMatchObject({ error: "note_driver_too_old", message: "Not sent to L1: it was started by an older Loomwright that does not look for notes while it works. You can write to it once it pauses." });
    expect(no("not_running")).toMatchObject({ error: "note_not_running", message: expect.stringContaining("Send it again") });
    expect(no("question_pending")).toMatchObject({ message: expect.stringContaining("add your note to the answer") });
    expect(no("note_invalid")).toMatchObject({ error: "note_invalid" });
    expect(no("something_new")).toMatchObject({ error: "note_something_new", message: "Not sent to L1: something new." });
    expect(workingNoteOutcome("L1", 0, "noise\n", "")).toMatchObject({ ok: false, error: "lane_note_unfinished" });
    expect(workingNoteOutcome("L1", 2, "", "boom\n")).toMatchObject({ ok: false, error: "lane_note_refused", message: "Not sent to L1: boom." });
  });

  const listed = { id: NOTE_ID, caller_id: CID, queued_at: "2026-12-25T10:15:00Z", state: "waiting", read_at: null, closed_at: null, holds_merge: true };

  it("reads Loomwright's notes, and never takes an unreadable or unknown shape for no notes", () => {
    expect(laneNotesOf({})).toBeUndefined();
    expect(laneNotesOf({ notes: null })).toBeNull();
    expect(laneNotesOf({ notes: [] })).toEqual([]);
    expect(laneNotesOf({ notes: [listed] })).toEqual([{ id: NOTE_ID, text: null, queued_at: "2026-12-25T10:15:00Z", state: "waiting", read_at: null, closed_at: null, holds_merge: true }]);
    expect(laneNotesOf({ notes: [{ ...listed, state: "new_word" }] })).toBeNull();
    expect(laneNotesOf({ notes: [{ ...listed, holds_merge: "yes" }] })).toBeNull();
  });

  const doc = (notes?: unknown) => JSON.stringify({ schema_version: 1, lanes: [{ lane: "L1", path: laneDir("L1"), state: "running", reason: null, item: null, pr: null, ...(notes === undefined ? {} : { notes }) }] });

  it("the Lanes page shows each note with the words sent from here, and says when they can't be read", async () => {
    const sent = recorder({ code: 0, stdout: LEFT });
    await tellLane(env.store, env.checkout, input, at(sent.run));
    const page = async (notes?: unknown) => {
      const run: ScriptRun = async (_s, args) => (args.includes("--inbox") ? { code: 0, stdout: "[]", stderr: "" } : notes === "unread" ? { code: null, stdout: "", stderr: "" } : { code: 0, stdout: doc(notes), stderr: "" });
      return (await lanePage(env.store, env.checkout, RUN, { run, ps, installOf: () => capableInstall, activeInstall: () => capableInstall, nowMs: () => Date.parse("2026-12-25T10:16:00Z") }))?.lanes.find((l) => l.lane === "L1");
    };
    expect((await page([listed, { ...listed, id: "note-other", state: "read", holds_merge: false }]))?.notes).toEqual([
      expect.objectContaining({ id: NOTE_ID, text: input.note, state: "waiting", holds_merge: true }),
      expect.objectContaining({ id: "note-other", text: null, state: "read" }),
    ]);
    // The run's coordinator is a newer session now: the words, and the same note sent again, are still found.
    env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) SELECT 9001, agent, 'completed', cwd FROM sessions WHERE id = (SELECT coordinator_session FROM lane_runs)").run();
    env.store.prepare("UPDATE lane_runs SET coordinator_session = 9001").run();
    expect((await page([listed]))?.notes).toEqual([expect.objectContaining({ id: NOTE_ID, text: input.note })]);
    expect(await tellLane(env.store, env.checkout, input, at(sent.run))).toMatchObject({ ok: true, note_id: NOTE_ID });
    expect(sent.calls).toHaveLength(1);
    expect((await page(null))?.notes).toBeNull();
    expect(await page()).not.toHaveProperty("notes");
    // A lane-status that failed is "can't tell" for the lane that was sent a note, never "no notes".
    expect((await page("unread"))?.notes).toBeNull();
  });

  it("a run that reads its lanes through an older install asks the install that took the note, only once a note was sent", async () => {
    const asked: string[] = [];
    let broken = false;
    const run: ScriptRun = async (script, args) => {
      if (args.includes("--inbox")) return { code: 0, stdout: "[]", stderr: "" };
      asked.push(script.startsWith(capableInstall) ? "active" : "coordinator");
      if (broken && script.startsWith(capableInstall)) return { code: null, stdout: "", stderr: "" };
      return { code: 0, stdout: doc(script.startsWith(capableInstall) ? [listed] : undefined), stderr: "" };
    };
    const page = async () => (await lanePage(env.store, env.checkout, RUN, { run, ps, installOf: () => newInstall, activeInstall: () => capableInstall, nowMs: () => Date.parse("2026-12-25T10:16:00Z") }))?.lanes.find((l) => l.lane === "L1");
    expect(await page()).not.toHaveProperty("notes");
    expect(asked).toEqual(["coordinator"]);
    await tellLane(env.store, env.checkout, input, at(recorder({ code: 0, stdout: LEFT }).run));
    expect((await page())?.notes).toEqual([expect.objectContaining({ id: NOTE_ID, text: input.note })]);
    expect(asked).toEqual(["coordinator", "coordinator", "active"]);
    // That read failing is "can't tell", never "no notes".
    broken = true;
    expect((await page())?.notes).toBeNull();
  });
});
