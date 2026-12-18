// D136: a page-started `/automate` is settled from what its session did (`../src/automate/page-start-outcome.ts`).
//
// The live case (2026-12-17, `studio.db` read-only): the owner started the 21-item backlog three times from the
// Loomwright page (Ask mode, cards #224, #225, #226; cockpit rows 15, 16, 17; queue events 15636, 15639, 15648;
// sessions 733, 734, 735). Each row closed `done` with `queued: run queue <id>, lw-manager's run` at queue time.
// - 733 ran `meta-entry`, which answered `failed — conflict` (two requirement files), and ended `completed`
//   (result_success) with no run file and a message telling the owner to `git show` the files and re-run
//   `/loomwright:automate …`;
// - 734 got as far as the run file, whose first Write the rail refused `loomwright_run_state` (the gap D127 fixed), and
//   ended `completed` asking the owner to "check what loomwright_run_state rejects";
// - 735 created the run file (the kernel's `loomwright_run_file_created` allow) and the run ran.
// On the old code all three rows read Done and nothing was raised: the owner believed the first start had worked.
// The fixture is those rows' shape, scrubbed: no prompts, a temp data dir, the messages shortened.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_PARTS } from "../src/automate/index.js";
import { NOTICE_WINDOW_MS, PAGE_START_SETTLED_EVENT, PAGE_START_SOURCE, failureNotice, settlePageStarts } from "../src/automate/page-start-outcome.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { Store } from "../src/store/index.js";

const CHECKOUT = "/tmp/studio-work/loomwright";
const BACKLOG = `${CHECKOUT}/.supervisor/requirements/_BACKLOG-2026-12-05-153000-all-open-items.md`;

const SAID_733 = [
  "`/automate` stopped before intake. Nothing was created: no run file, no lock, no lanes.",
  "",
  "The metadata-branch pull (`meta-entry`) failed. Two requirement files conflict with the remote copy:",
  "",
  "- `.supervisor/requirements/2026-11-02-170050-reviewer-checks-what-a-changed-contract-breaks.md`",
  "",
  "**What you need to do**",
  "1. For each of the two files, make the local copy agree with the remote. The skill's recipe is `git show origin/<branch>:<path> > <path>`.",
  `2. Re-run \`/loomwright:automate --backlog ${BACKLOG} --limit 43 --parallel 5\`.`,
].join("\n");

const SAID_734 = [
  "The run did not start. Writing its run file was refused, so nothing has been queued or launched.",
  "",
  "**What I need from you**",
  "- Check what `loomwright_run_state` rejects.",
].join("\n");

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d136-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const launch = { kind: "backlog", repo: "owner/loomwright", checkout: CHECKOUT, workspace_id: 3, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner", backlog: BACKLOG, flags: { limit: 43, parallel: 5 } };

/** A cockpit row closed at queue time, as `queuePage` left rows 15 to 17. */
function startRow(id: number, queue: number, at: string): void {
  store
    .prepare("INSERT INTO loomwright_action_runs (id, workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (?, 3, 'automate', ?, 'owner', 'ask', ?, NULL, 'done', ?, ?, ?)")
    .run(id, JSON.stringify({ source: "cockpit", kind: "command", args: ["--backlog", BACKLOG, "--limit", "43", "--parallel", "5"] }), 209 + id, `queued: run queue ${queue}, lw-manager's run`, at, at);
}

/** The launch of queue `queue` (payload `payload`), its `automate-run` step's result, and (with `session`) the session row. */
function launched(queue: number, result: Record<string, unknown>, payload: Record<string, unknown> = launch, status = "done"): void {
  store.prepare("INSERT INTO event_queue (id, kind, payload_json, status) VALUES (?, 'message', ?, ?)").run(queue, JSON.stringify({ agent: "lw-manager", [AUTOMATE_RUN_KEY]: payload }), status);
  if (status === "done") store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${queue}:automate-run`, JSON.stringify(result));
}

function session(id: number, status: string, started: string, ended: string | null, said?: string): void {
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, created_at, updated_at, started_at, ended_at) VALUES (?, 'lw-manager', ?, ?, ?, ?, ?, ?)").run(id, status, CHECKOUT, started, ended ?? started, started, ended);
  if (said !== undefined) store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(id, JSON.stringify({ text: said }));
}

function decision(sessionId: number, at: string, tool: string, decision: "allow" | "deny", reason: string, runFile?: boolean): void {
  const payload = { tool, decision, reason, ...(runFile === undefined ? {} : { run_file: runFile }) };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'tool_decision', 'kernel', ?, ?)").run(at, sessionId, JSON.stringify(payload));
}

const row = (id: number) => store.prepare<[number], { status: string; outcome: string }>("SELECT status, outcome FROM loomwright_action_runs WHERE id = ?").get(id);
const notes = () => store.prepare<[string], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = ? ORDER BY id").all(PAGE_START_SOURCE);
const settledEvents = () => store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(PAGE_START_SETTLED_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);

/** #224: session 733, stopped on the metadata-branch conflict before intake. */
function seed224(): void {
  startRow(15, 15636, "2026-12-17T14:02:38.868Z");
  launched(15636, { session_id: 733 });
  session(733, "completed", "2026-12-17T14:02:39.080Z", "2026-12-17T14:03:16.812Z", SAID_733);
  decision(733, "2026-12-17T14:03:05.550Z", "Bash", "allow", "bash_prefix_allowed");
}

/** #225: session 734, whose first run-file Write the rail refused. */
function seed225(): void {
  startRow(16, 15639, "2026-12-17T14:15:57.458Z");
  launched(15639, { session_id: 734 });
  session(734, "completed", "2026-12-17T14:15:57.665Z", "2026-12-17T14:17:17.944Z", SAID_734);
  decision(734, "2026-12-17T14:16:55.763Z", "Write", "deny", "loomwright_run_state");
}

/** #226: session 735, which created the run file. */
function seed226(): void {
  startRow(17, 15648, "2026-12-17T14:51:21.157Z");
  launched(15648, { session_id: 735 });
  session(735, "completed", "2026-12-17T14:51:21.417Z", "2026-12-17T14:58:00.358Z", "The run is going: 4 lanes are working.");
  decision(735, "2026-12-17T14:52:27.507Z", "Write", "allow", "loomwright_run_file_created");
}

describe("D136: the live starts of 2026-12-17", () => {
  it("#224: the start fails, with one notice that says why in plain words and what to do, and no command for the owner", () => {
    seed224();
    const settled = settlePageStarts(store, new Date("2026-12-17T14:03:30.000Z"));
    expect(settled).toEqual([{ run: 15, outcome: "failed", why: "no_run_file", session: 733, notified: true }]);
    expect(row(15)).toEqual({ status: "failed", outcome: "start_failed: no_run_file: The run's coordinator stopped before it created the run." });
    const [note] = notes();
    expect(notes()).toHaveLength(1);
    expect(note?.title).toBe("The run you started did not start");
    expect(note?.body).toContain("The run's coordinator stopped before it created the run. Nothing was queued or launched.");
    expect(note?.body).toContain("use Start on the plan in the project's Automate runs tab");
    expect(note?.body).toContain("Two requirement files conflict with the remote copy:");
    expect(note?.body).not.toMatch(/\/loomwright:automate|git show|--backlog|\/tmp\/studio-work/);
    expect(settledEvents()).toEqual([{ run_id: 15, workspace_id: 3, outcome: "failed", why: "no_run_file", notification_id: expect.any(Number) }]);
  });

  it("#225: a run-file Write the rail refused fails the start as a Studio fault, never as homework", () => {
    seed225();
    expect(settlePageStarts(store, new Date("2026-12-17T14:18:00.000Z"))).toEqual([{ run: 16, outcome: "failed", why: "run_file_refused", session: 734, notified: true }]);
    expect(row(16)?.status).toBe("failed");
    const body = notes()[0]?.body ?? "";
    expect(body).toContain("Studio's safety rail refused the run's first file, so the run never began.");
    expect(body).toContain("This is a Studio fault, not something you can fix in the project");
    expect(body).not.toContain("loomwright_run_state");
  });

  it("#226: a start whose session created the run file reads started, with no notice", () => {
    seed226();
    expect(settlePageStarts(store, new Date("2026-12-17T14:58:30.000Z"))).toEqual([{ run: 17, outcome: "started", session: 735, notified: false }]);
    expect(row(17)).toEqual({ status: "done", outcome: "started: run session 735 created its run file" });
    expect(notes()).toEqual([]);
  });

  it("settles each start once: a second pass changes nothing", () => {
    seed224();
    seed225();
    seed226();
    const now = new Date("2026-12-17T14:59:00.000Z");
    expect(settlePageStarts(store, now).map((s) => s.run)).toEqual([15, 16, 17]);
    expect(settlePageStarts(store, now)).toEqual([]);
    // #224 and #225 ended within the notice window of this pass: one notice each.
    expect(notes()).toHaveLength(2);
  });

  it("a start that ended before the notice window is settled with no notice (rows from before this pass existed)", () => {
    seed224();
    const late = new Date(Date.parse("2026-12-17T14:03:16.812Z") + NOTICE_WINDOW_MS + 1);
    expect(settlePageStarts(store, late)).toEqual([{ run: 15, outcome: "failed", why: "no_run_file", session: 733, notified: false }]);
    expect(row(15)?.status).toBe("failed");
    expect(notes()).toEqual([]);
  });

  it("is registered as the automate feature's due work", () => {
    expect(AUTOMATE_PARTS.find((p) => p.name === "page-start-outcome")?.dueWork).toHaveLength(1);
  });
});

describe("D136: a start that still has something coming is left alone", () => {
  it("while the launch is queued or its session runs", () => {
    startRow(20, 16000, "2026-12-17T15:00:00.000Z");
    launched(16000, {}, launch, "pending");
    expect(settlePageStarts(store, new Date("2026-12-17T15:01:00.000Z"))).toEqual([]);
    startRow(21, 16001, "2026-12-17T15:00:00.000Z");
    launched(16001, { session_id: 801 });
    session(801, "running", "2026-12-17T15:00:01.000Z", null);
    expect(settlePageStarts(store, new Date("2026-12-17T15:01:00.000Z"))).toEqual([]);
    expect(row(21)?.status).toBe("done");
  });

  it("while its session waits on a pending card, then follows the continuation that created the run file", () => {
    startRow(22, 16002, "2026-12-17T15:00:00.000Z");
    launched(16002, { session_id: 802 });
    session(802, "completed", "2026-12-17T15:00:01.000Z", "2026-12-17T15:02:00.000Z", "The queue has 50 items, over --limit. Confirm?");
    store.prepare("INSERT INTO approvals (id, requesting_agent, requesting_session, action, payload_json, status) VALUES (900, 'lw-manager', 802, 'Confirm the queue', '{}', 'pending')").run();
    expect(settlePageStarts(store, new Date("2026-12-17T15:03:00.000Z"))).toEqual([]);
    // The owner answers; a continuation of 802 is queued: still waiting.
    store.prepare("UPDATE approvals SET status = 'approved' WHERE id = 900").run();
    launched(16003, {}, { ...launch, kind: "continue", of: "backlog", session: 802, prompt: "yes" }, "pending");
    expect(settlePageStarts(store, new Date("2026-12-17T15:04:00.000Z"))).toEqual([]);
    // It ran as session 803 and created the run file: the start started.
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = 16003").run();
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('event:16003:automate-run', 'done', ?)").run(JSON.stringify({ session_id: 803 }));
    session(803, "completed", "2026-12-17T15:04:01.000Z", "2026-12-17T15:06:00.000Z");
    decision(803, "2026-12-17T15:04:30.000Z", "Write", "allow", "loomwright_run_file_created");
    expect(settlePageStarts(store, new Date("2026-12-17T15:07:00.000Z"))).toEqual([{ run: 22, outcome: "started", session: 802, notified: false }]);
  });
});

describe("D136: review of #522", () => {
  it("waits while a Manager-escalation card of its session's stop question is pending (no requesting session)", () => {
    startRow(40, 18000, "2026-12-17T17:00:00.000Z");
    launched(18000, { session_id: 840 });
    session(840, "stopped", "2026-12-17T17:00:01.000Z", "2026-12-17T17:02:00.000Z", "Which backlog folder should the run read?");
    store
      .prepare("INSERT INTO approvals (id, requesting_agent, requesting_session, action, payload_json, status) VALUES (910, 'lw-manager', NULL, 'Answer the run', ?, 'pending')")
      .run(JSON.stringify({ source: "manager-escalation", target: { kind: "stop", session: 840 } }));
    expect(settlePageStarts(store, new Date("2026-12-17T17:03:00.000Z"))).toEqual([]);
    expect(row(40)?.status).toBe("done");
    // A card of another session's stop question does not hold this start.
    store.prepare("UPDATE approvals SET payload_json = ? WHERE id = 910").run(JSON.stringify({ source: "manager-escalation", target: { kind: "stop", session: 999 } }));
    expect(settlePageStarts(store, new Date("2026-12-17T17:04:00.000Z"))).toEqual([{ run: 40, outcome: "failed", why: "session_ended", session: 840, notified: true }]);
  });

  it("a session interrupted by a kernel restart has ended (D87): the start fails, it does not wait forever", () => {
    startRow(43, 18003, "2026-12-17T17:00:00.000Z");
    launched(18003, { session_id: 843 });
    session(843, "interrupted", "2026-12-17T17:00:01.000Z", "2026-12-17T17:02:00.000Z");
    expect(settlePageStarts(store, new Date("2026-12-17T17:03:00.000Z"))).toEqual([{ run: 43, outcome: "failed", why: "session_ended", session: 843, notified: true }]);
    expect(row(43)?.status).toBe("failed");
    expect(notes()[0]?.body).toContain("was cut off when Studio restarted");
  });

  it("a chain followed to its cap is left waiting, never failed on its last followed session", () => {
    startRow(44, 18100, "2026-12-17T17:00:00.000Z");
    launched(18100, { session_id: 900 });
    session(900, "completed", "2026-12-17T17:00:01.000Z", "2026-12-17T17:00:02.000Z");
    for (let k = 1; k <= 21; k++) {
      launched(18100 + k, { session_id: 900 + k }, { ...launch, kind: "continue", of: "backlog", session: 900 + k - 1, prompt: "yes" });
      session(900 + k, k === 21 ? "running" : "completed", "2026-12-17T17:01:00.000Z", k === 21 ? null : "2026-12-17T17:01:01.000Z");
    }
    expect(settlePageStarts(store, new Date("2026-12-17T17:03:00.000Z"))).toEqual([]);
    expect(row(44)?.status).toBe("done");
  });

  it("a refused write of other run state is not a refused start: only a run-file Write is", () => {
    startRow(41, 18001, "2026-12-17T17:00:00.000Z");
    launched(18001, { session_id: 841 });
    session(841, "completed", "2026-12-17T17:00:01.000Z", "2026-12-17T17:02:00.000Z", "The metadata branch has a conflict.");
    decision(841, "2026-12-17T17:01:00.000Z", "Bash", "deny", "loomwright_run_state");
    decision(841, "2026-12-17T17:01:10.000Z", "Edit", "deny", "loomwright_run_state");
    decision(841, "2026-12-17T17:01:20.000Z", "Write", "deny", "loomwright_run_state", false);
    expect(settlePageStarts(store, new Date("2026-12-17T17:03:00.000Z"))).toEqual([{ run: 41, outcome: "failed", why: "no_run_file", session: 841, notified: true }]);
    startRow(42, 18002, "2026-12-17T17:00:00.000Z");
    launched(18002, { session_id: 842 });
    session(842, "completed", "2026-12-17T17:00:01.000Z", "2026-12-17T17:02:00.000Z");
    decision(842, "2026-12-17T17:01:20.000Z", "Write", "deny", "loomwright_run_state", true);
    expect(settlePageStarts(store, new Date("2026-12-17T17:03:00.000Z"))).toEqual([{ run: 42, outcome: "failed", why: "run_file_refused", session: 842, notified: true }]);
  });
});

describe("D136: why a start failed", () => {
  it("a launch the kernel refused, in the owner's words", () => {
    startRow(30, 17000, "2026-12-17T16:00:00.000Z");
    launched(17000, { session_id: null, skipped: "run_live: automate-2026-12-17-202218" });
    expect(settlePageStarts(store, new Date("2026-12-17T16:00:10.000Z"))).toEqual([{ run: 30, outcome: "failed", why: "launch_refused", session: null, notified: true }]);
    expect(notes()[0]?.body).toContain("Another run was already working in this project, and Studio runs one at a time per checkout.");
    expect(settledEvents()[0]).toMatchObject({ why: "launch_refused", skip: "run_live" });
  });

  it("a session that did not end completed", () => {
    startRow(31, 17001, "2026-12-17T16:00:00.000Z");
    launched(17001, { session_id: 901 });
    session(901, "failed:auth", "2026-12-17T16:00:01.000Z", "2026-12-17T16:00:05.000Z");
    expect(settlePageStarts(store, new Date("2026-12-17T16:00:10.000Z"))[0]).toMatchObject({ why: "session_ended" });
    expect(notes()[0]?.body).toContain("The run's session couldn't sign in before it created the run.");
  });

  it("a launch event the loop failed (no step result) fails the start", () => {
    startRow(32, 17002, "2026-12-17T16:00:00.000Z");
    launched(17002, {}, launch, "failed");
    expect(settlePageStarts(store, new Date("2026-12-17T16:00:10.000Z"))).toEqual([{ run: 32, outcome: "failed", why: "launch_refused", session: null, notified: true }]);
  });

  it("an unknown refusal says only that the launch checks refused it", () => {
    expect(failureNotice("launch_refused", {}).body).toContain("Studio didn't launch it. Studio's launch checks refused it.");
  });
});
