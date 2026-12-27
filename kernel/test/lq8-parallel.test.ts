// lq8 (D60): a page run may pass Loomwright's `--limit`, `--parallel` and `--max-tokens`, and the kernel keeps a
// parallel run's lanes under its controls: the flags and prompt, the coordinator's run policy, the lane script reads
// and the verified stop, the usage count from the lanes' stream logs into the budget ledger, and the billing check.
// Never a real Loomwright, a real lane process or a model: scripts and `ps` are fakes, stream logs are written here.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_KEY, AUTOMATE_RUN_POLICY, automateRunPrompt, parallelResumePrompt } from "../src/automate/launch.js";
import { EMPTY_PENDING, laneUsageOf, pendingOf, readStream, recordShares } from "../src/automate/lane-usage.js";
import { LANE_AUTH_EVENT, LANE_STOP_EVENT, linkLaneRuns, nonCliLoginSessions, openLaneRuns, parallelOwnerCommand, scanLaneRun, stopAllLanes, stopRunLanes, watchLanes } from "../src/loomwright/lane-watch.js";
import { isLaneAnswerWrite, laneAnswerInputOf } from "../src/loomwright/lane-view.js";
import { PARALLEL_MAX, isParallel, parseRunFlagArgs, runFileParallel, runFlagWords, runFlagsOf } from "../src/automate/run-flags.js";
import { enqueueEvent } from "../src/loop/index.js";
import {
  isLaneDirOf,
  laneProcAlive,
  parseInitCheck,
  parseLaneInbox,
  parseLaneStatus,
  parseLaneTable,
  stopLane,
} from "../src/loomwright/lanes.js";
import type { LaneTableRow, ScriptRun, StopLaneDeps } from "../src/loomwright/lanes.js";
import { matchLoomwrightScript } from "../src/sessions/loomwright-scripts.js";
import { Store } from "../src/store/index.js";

const bad = (what: string): TypeError => new TypeError(what);

describe("run flags (D60)", () => {
  it("parses each flag at most once, in any order, within Loomwright's bounds", () => {
    expect(parseRunFlagArgs([])).toEqual({ flags: {} });
    expect(parseRunFlagArgs(["--parallel", "3", "--limit", "2", "--max-tokens", "500000"])).toEqual({ flags: { parallel: 3, limit: 2, max_tokens: 500000 } });
    // D175: `--parallel 0` is one item at a time (Loomwright 18.34.0); `00` and any other spelling are refused.
    expect(parseRunFlagArgs(["--parallel", "0"])).toEqual({ flags: { parallel: 0 } });
    expect(parseRunFlagArgs(["--parallel", "00"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--limit", "0"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--parallel", String(PARALLEL_MAX + 1)])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--limit", "2", "--limit", "3"])).toEqual({ error: "--limit is given twice" });
    expect(parseRunFlagArgs(["--limit"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--limit", "02"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--limit", "2;rm"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--auto-merge"])).toHaveProperty("error");
    expect(parseRunFlagArgs(["--inline-phases"])).toHaveProperty("error");
  });

  it("re-checks a payload's flags and builds the words from numbers only", () => {
    expect(runFlagsOf(undefined, bad)).toEqual({});
    expect(runFlagsOf({ parallel: 2, max_tokens: 9 }, bad)).toEqual({ parallel: 2, max_tokens: 9 });
    expect(() => runFlagsOf({ parallel: "2" }, bad)).toThrow(TypeError);
    expect(() => runFlagsOf({ parallel: 11 }, bad)).toThrow(TypeError);
    expect(() => runFlagsOf({ cheap: 1 }, bad)).toThrow(TypeError);
    expect(runFlagWords({ max_tokens: 9, parallel: 2, limit: 1 })).toEqual(["--limit", "1", "--parallel", "2", "--max-tokens", "9"]);
    expect(isParallel({ limit: 3 })).toBe(false);
    expect(isParallel({ parallel: 1 })).toBe(true);
  });

  it("builds the prompt: --inline-phases without --parallel, dropped with it; a parallel resume is bare", () => {
    expect(automateRunPrompt("/w/.supervisor/requirements/x/_BACKLOG.md")).toBe("/loomwright:automate --backlog /w/.supervisor/requirements/x/_BACKLOG.md --inline-phases");
    expect(automateRunPrompt("/w/_BACKLOG.md", { limit: 2, max_tokens: 100 })).toBe("/loomwright:automate --backlog /w/_BACKLOG.md --limit 2 --max-tokens 100 --inline-phases");
    expect(automateRunPrompt("/w/_BACKLOG.md", { parallel: 2, limit: 4 })).toBe("/loomwright:automate --backlog /w/_BACKLOG.md --limit 4 --parallel 2");
    expect(parallelResumePrompt("automate-2026-12-06-100000")).toBe("/loomwright:automate --resume automate-2026-12-06-100000");
  });

  it("reads `- parallel: N` from a run file's Run Config only", () => {
    expect(runFileParallel("# Automate Run: x\n## Run Config\n- limit: 5\n- parallel: 2\n## Queue\n")).toBe(2);
    expect(runFileParallel("# Automate Run: x\n## Queue\n- parallel: 2\n")).toBeNull();
  });

  it("rebuilds the coordinator's owner command from its launch payload", () => {
    expect(parallelOwnerCommand({ kind: "backlog", backlog: "/w/_BACKLOG.md", flags: { parallel: 2 } }, true)).toBe("/loomwright:automate --backlog /w/_BACKLOG.md --parallel 2");
    expect(parallelOwnerCommand({ kind: "backlog", backlog: "/w/_BACKLOG.md" }, true)).toBeUndefined();
    expect(parallelOwnerCommand({ kind: "resume", run_id: "automate-1" }, true)).toBe("/loomwright:automate --resume automate-1");
    expect(parallelOwnerCommand({ kind: "resume", run_id: "automate-1" }, false)).toBeUndefined();
  });
});

describe("the parallel coordinator's run policy (D60)", () => {
  const lw = "/lw/scripts";
  const admitted = ["automate-lanes.sh", "automate-helpers.sh", "automate-wave.sh", "automate-budget.sh", "meta-sync.sh", "run-lock.sh", "pr-claim.sh"].map((s) => `${lw}/${s}`);
  const coord = (cmd: string): boolean => matchLoomwrightScript(cmd, admitted, "automate_run", undefined, true) !== undefined;
  const safe = (cmd: string): boolean => matchLoomwrightScript(cmd, admitted, "automate_run", undefined, false) !== undefined;

  it("is frozen, safe mode's driver profile, and marks the coordinator", () => {
    expect(Object.isFrozen(AUTOMATE_PARALLEL_RUN_POLICY)).toBe(true);
    expect(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightLaneCoordinator).toBe(true);
    expect(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightDriverProfile).toBe("automate_run");
    expect(AUTOMATE_RUN_POLICY.loomwrightLaneCoordinator).toBeUndefined();
    expect(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts).toEqual(expect.arrayContaining(["automate-lanes.sh", "automate-wave.sh", "automate-budget.sh"]));
    expect(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts).toContain("lane-sampler.sh");
    expect(AUTOMATE_RUN_POLICY.loomwrightScripts).not.toContain("lane-sampler.sh");
    expect(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts).toEqual(expect.arrayContaining([...(AUTOMATE_RUN_POLICY.loomwrightScripts ?? [])]));
    expect(new Set(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts).size).toBe(AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts?.length);
  });

  it("admits the coordinator's lane, wave and push steps", () => {
    for (const cmd of [
      `bash ${lw}/automate-lanes.sh lane-create .supervisor/automate/r.md 01-x.md 1 --parallel 2`,
      `bash ${lw}/automate-lanes.sh lane-launch /w-lanes/r/L1 --owner-command '/automate --parallel 2'`,
      `bash ${lw}/automate-lanes.sh lane-wait .supervisor/automate/r.md`,
      `bash ${lw}/automate-lanes.sh fleet-closeout .supervisor/automate/r.md`,
      `bash ${lw}/automate-helpers.sh lane-convert-ready /w-lanes/r/L1`,
      `bash ${lw}/automate-helpers.sh trail-pr .supervisor/automate/r.md --reason done`,
      `bash ${lw}/automate-helpers.sh current-wave .supervisor/automate/r.md --wave 1 --items a,b`,
      `bash ${lw}/automate-wave.sh wave-build .supervisor/automate/r.md`,
      `bash ${lw}/automate-budget.sh fit --run-file r.md --run-id r --max 2`,
      `bash ${lw}/meta-sync.sh push --branch loomwright-meta`,
    ]) expect(coord(cmd), cmd).toBe(true);
  });

  it("still refuses every merge, the lock break and the phase launches", () => {
    for (const cmd of [
      `bash ${lw}/automate-helpers.sh gate-eval r.md`,
      `bash ${lw}/automate-helpers.sh phase-launch r.md drain`,
      `bash ${lw}/automate-lanes.sh phase-launch r.md drain`,
      `bash ${lw}/automate-lanes.sh relay-hook`,
      `bash ${lw}/automate-wave.sh other`,
      `bash ${lw}/automate-budget.sh write`,
      `bash ${lw}/run-lock.sh release --force-unlock`,
      `bash ${lw}/pr-claim.sh release --parked`,
    ]) expect(coord(cmd), cmd).toBe(false);
  });

  it("leaves safe mode unchanged: no lane launch, no wave build, no metadata push", () => {
    expect(safe(`bash ${lw}/automate-lanes.sh lane-launch /w-lanes/r/L1 --owner-command x`)).toBe(false);
    expect(safe(`bash ${lw}/automate-helpers.sh trail-pr r.md`)).toBe(false);
    expect(safe(`bash ${lw}/meta-sync.sh push`)).toBe(false);
    expect(safe(`bash ${lw}/automate-lanes.sh scope-outside a b`)).toBe(true);
  });
});

describe("Loomwright's lane reads (D60)", () => {
  it("reads init-check's answer, failing closed", () => {
    expect(parseInitCheck("ok\n")).toEqual({ ok: true });
    expect(parseInitCheck("refuse: single_lane_requires_branch_mode\n")).toEqual({ ok: false, reason: "single_lane_requires_branch_mode" });
    expect(parseInitCheck("")).toEqual({ ok: false, reason: "init_check_unreadable: no output" });
  });

  it("reads lane-status --json and --inbox --json as data", () => {
    const status = JSON.stringify({ schema_version: 1, lanes: [
      { lane: "L1", path: "/w-lanes/r/L1", item: "01-a.md", run_id: "automate-l1", state: "running", reason: "", pid: "123", session_id: "s1", pr: null, questions: [] },
      { lane: "bad", path: "/x" },
    ] });
    expect(parseLaneStatus(status)).toEqual([{ lane: "L1", path: "/w-lanes/r/L1", item: "01-a.md", run_id: "automate-l1", state: "running", reason: null, pid: "123", session_id: "s1", pr: null, questions: 0 }]);
    expect(parseLaneStatus("lane-status: unknown — status unreadable")).toBeUndefined();
    const inbox = JSON.stringify({ schema_version: 1, questions: [{ lane: "L2", tool_use_id: "toolu_1", question: "Which?", header: "LP-APPROACH", options: ["A", "B"], asked_at: null }] });
    expect(parseLaneInbox(inbox)).toEqual([{ lane: "L2", tool_use_id: "toolu_1", question: "Which?", header: "LP-APPROACH", options: ["A", "B"], asked_at: null, parts: [{ question: "Which?", header: "LP-APPROACH", options: ["A", "B"] }] }]);
    expect(parseLaneInbox(JSON.stringify({ questions: null }))).toBeUndefined();
  });

  it("reads the lane table and keeps lane paths inside the run's lanes folder", () => {
    const rows = parseLaneTable("#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\nL1\t/w-lanes/r/L1\ta.md\tl1\t42\tMon Dec  7 10:00:00 2026\ts1\tlaunched\t-\t-\n");
    expect(rows).toEqual([{ lane: "L1", path: "/w-lanes/r/L1", item: "a.md", run_id: "l1", pid: 42, pid_start: "Mon Dec  7 10:00:00 2026", session_id: "s1", state: "launched" }]);
    expect(isLaneDirOf("/w-lanes/r/L1", "/w", "r")).toBe(true);
    expect(isLaneDirOf("/w-lanes/r/../../etc", "/w", "r")).toBe(false);
    expect(isLaneDirOf("/w-lanes/other/L1", "/w", "r")).toBe(false);
  });
});

describe("stopping a lane (D60, owner question d)", () => {
  const row: LaneTableRow = { lane: "L1", path: "/w-lanes/r/L1", item: "a.md", run_id: "l1", pid: 4242, pid_start: "Mon Dec  7 10:00:00 2026", session_id: "s1", state: "launched" };
  const wrapper = "bash /lw/scripts/automate-lanes.sh _lane-run /w-lanes/r/L1 /w-lanes/r/L1.stream.log /w-lanes/r/L1.died /dev/null -- env claude -p";

  /** Fakes; `onSignal` runs after a signal is recorded (a TERMed lane can end). */
  function deps(script: string, alive: () => boolean, lstart = row.pid_start as string, onSignal: () => void = () => undefined): StopLaneDeps & { signals: number[] } {
    const signals: number[] = [];
    const run: ScriptRun = async () => ({ code: 0, stdout: script, stderr: "" });
    return {
      run,
      ps: () => (alive() ? { lstart, command: wrapper } : undefined),
      signal: (pid: number) => {
        signals.push(pid);
        onSignal();
      },
      sleep: async () => undefined,
      signals,
    };
  }

  it("is Loomwright's lane-remove when the lane's work is safe", async () => {
    const d = deps("lane-remove: removed L1 (/w-lanes/r/L1); salvage /x\n", () => true);
    expect(await stopLane(d, "/lw", "/w", "r", row, "stop")).toEqual({ lane: "L1", outcome: "removed", detail: "lane-remove: removed L1 (/w-lanes/r/L1); salvage /x" });
    expect(d.signals).toEqual([]);
  });

  it("TERMs the verified _lane-run wrapper when lane-remove refuses, and keeps the lane", async () => {
    let alive = true;
    const d = deps("lane-remove: refused — L1 — dirty working tree\n", () => alive, row.pid_start as string, () => {
      alive = false;
    });
    const out = await stopLane(d, "/lw", "/w", "r", row, "kill");
    expect(out.outcome).toBe("stopped");
    expect(out.detail).toContain("dirty working tree");
    expect(d.signals).toEqual([4242]);
  });

  it("sends nothing to a pid whose start time or command line is not the lane's", async () => {
    const d = deps("lane-remove: refused — L1 — dirty working tree\n", () => true, "Tue Dec  8 09:00:00 2026");
    expect((await stopLane(d, "/lw", "/w", "r", row, "stop")).outcome).toBe("not_running");
    expect(d.signals).toEqual([]);
    expect(laneProcAlive(row, () => ({ lstart: row.pid_start as string, command: "bash other.sh _lane-run /w-lanes/r/L2 x" }))).toBe(false);
  });

  it("refuses a table path outside the run's lanes folder", async () => {
    const d = deps("", () => true);
    expect((await stopLane(d, "/lw", "/w", "r", { ...row, path: "/etc" }, "stop")).outcome).toBe("failed");
    expect(d.signals).toEqual([]);
  });

  it("reports a lane that still runs after TERM", async () => {
    const d = deps("lane-remove: refused — L1 — awaiting_input — unanswered question q\n", () => true);
    const out = await stopLane(d, "/lw", "/w", "r", row, "stop");
    expect(out.outcome).toBe("term_sent");
    expect(d.signals).toEqual([4242]);
  });
});

describe("lane usage from stream logs (D60, D24)", () => {
  const result = (uuid: string, since: Record<string, unknown> | undefined, cumulative: Record<string, unknown>) =>
    JSON.stringify({ type: "result", uuid, session_id: "s1", ...(since === undefined ? {} : { model_usage_since_last_result: since }), modelUsage: cumulative });
  const usage = (i: number, o: number, cw: number, cr: number, cost = 0.01) => ({ inputTokens: i, outputTokens: o, cacheCreationInputTokens: cw, cacheReadInputTokens: cr, costUSD: cost });

  it("counts each result's own share and records each init's apiKeySource", () => {
    const text = [
      "launch: a note, not JSON",
      JSON.stringify({ type: "system", subtype: "init", session_id: "s1", apiKeySource: "ANTHROPIC_API_KEY" }),
      result("u1", { "claude-opus-5-5": usage(2, 10, 100, 50) }, { "claude-opus-5-5": usage(2, 10, 100, 50) }),
      result("u2", { "claude-opus-5-5": usage(1, 5, 0, 200) }, { "claude-opus-5-5": usage(3, 15, 100, 250) }),
      "",
    ].join("\n");
    const read = readStream(text, EMPTY_PENDING, false);
    expect(read.inits).toEqual([{ session: "s1", apiKeySource: "ANTHROPIC_API_KEY" }]);
    expect(read.shares.map((s) => [s.key, s.models["claude-opus-5-5"]?.output])).toEqual([["u1", 10], ["u2", 5]]);
  });

  it("falls back to the process's cumulative modelUsage less what it counted", () => {
    const text = [result("u1", undefined, { m: usage(2, 10, 100, 0) }), result("u2", undefined, { m: usage(5, 30, 100, 0) }), ""].join("\n");
    const read = readStream(text, EMPTY_PENDING, false);
    expect(read.shares.map((s) => s.models.m?.output)).toEqual([10, 20]);
    expect(read.shares[1]?.models.m?.cacheWrite).toBe(0);
  });

  const assistant = (id: string, out: number, session = "s1") => JSON.stringify({ type: "assistant", session_id: session, message: { id, model: "m", usage: { input_tokens: 3, output_tokens: out, cache_creation_input_tokens: 40, cache_read_input_tokens: 0 } } });
  const init = (session = "s1") => JSON.stringify({ type: "system", subtype: "init", session_id: session, apiKeySource: "ANTHROPIC_API_KEY" });
  const startHook = (how: string) => JSON.stringify({ type: "system", subtype: "hook_started", hook_name: `SessionStart:${how}`, session_id: "s1" });
  const partialA = { key: "partial:s1:msg_a", session: "s1", partial: true, models: { m: { input: 3, output: 9, cacheWrite: 40, cacheRead: 0, thinking: 0, costUsd: null } } };

  it.each(["startup", "resume"])("counts a turn with no result as partial, once, when the next process starts (%s)", (how) => {
    const first = readStream([assistant("msg_a", 2), assistant("msg_a", 9), ""].join("\n"), EMPTY_PENDING, false);
    expect(first.shares).toEqual([]);
    // Several SessionStart hooks run per start; the partial is counted once.
    const next = readStream([startHook(how), startHook(how), init(), assistant("msg_b", 4), result("u1", { m: usage(3, 4, 40, 0) }, {}), ""].join("\n"), first.pending, false);
    expect(next.shares[0]).toEqual(partialA);
    expect(next.shares.map((s) => s.key)).toEqual(["partial:s1:msg_a", "u1"]);
  });

  it("counts a turn with no result as partial when another session's init follows, or the session died", () => {
    const first = readStream([assistant("msg_a", 9), ""].join("\n"), EMPTY_PENDING, false);
    expect(readStream([init("s2"), ""].join("\n"), first.pending, false).shares).toEqual([partialA]);
    expect(readStream([assistant("msg_b", 4), ""].join("\n"), EMPTY_PENDING, true).shares).toHaveLength(1);
  });

  it("never reads a later turn's init, or a compaction's SessionStart, as a new process", () => {
    const read = readStream([startHook("startup"), init(), assistant("msg_a", 9), init(), startHook("compact"), assistant("msg_b", 4), result("u1", { m: usage(6, 13, 80, 0) }, {}), ""].join("\n"), EMPTY_PENDING, false);
    expect(read.shares.map((s) => s.key)).toEqual(["u1"]);
    // The process died after its second turn began: one partial, both turns.
    const died = readStream([init(), assistant("msg_a", 9), init(), assistant("msg_b", 4), ""].join("\n"), EMPTY_PENDING, true);
    expect(died.shares.map((s) => [s.partial, s.models.m?.output])).toEqual([[true, 13]]);
  });

  it("keeps the process's totals over a later turn's init (a CLI without model_usage_since_last_result)", () => {
    const text = [startHook("startup"), init(), result("u1", undefined, { m: usage(2, 10, 100, 0) }), init(), result("u2", undefined, { m: usage(5, 30, 100, 0) }), startHook("resume"), init(), result("u3", undefined, { m: usage(1, 7, 0, 0) }), ""].join("\n");
    expect(readStream(text, EMPTY_PENDING, false).shares.map((s) => s.models.m?.output)).toEqual([10, 20, 7]);
  });

  it("counts lane L34's build once: a finished background subagent's second init is the same process", () => {
    const text = readFileSync(new URL("./fixtures/lane-usage/L34-supervisor.stream.jsonl", import.meta.url), "utf8");
    const counted = (shares: ReturnType<typeof readStream>["shares"]) => shares.flatMap((s) => Object.values(s.models)).reduce((n, m) => n + m.input + m.output + m.cacheWrite, 0);
    const whole = readStream(text, EMPTY_PENDING, false);
    expect(whole.shares.map((s) => [s.key, s.partial])).toEqual([["19163721-2448-4606-9d6d-2131c7775767", false]]);
    expect(counted(whole.shares)).toBe(5_253_185);
    // As the lane watch reads it: in pieces, its state stored between reads; one piece ends just before the second init.
    const lines = text.split("\n");
    const second = lines.findIndex((l, i) => l.includes('"subtype":"init"') && lines.slice(0, i).some((p) => p.includes('"subtype":"init"')));
    const a = readStream(`${lines.slice(0, second).join("\n")}\n`, EMPTY_PENDING, false);
    const b = readStream(lines.slice(second).join("\n"), pendingOf(JSON.stringify(a.pending)), false);
    expect(counted([...a.shares, ...b.shares])).toBe(5_253_185);
  });

  describe("into the ledger", () => {
    let dir: string;
    let store: Store;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "lq8-usage-"));
      store = new Store({ dataDir: dir });
    });
    afterEach(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it("writes one budget row per model per share, once, against the crew member and the coordinator", () => {
      const share = readStream([result("u1", { m: usage(2, 10, 100, 50) }, {}), ""].join("\n"), EMPTY_PENDING, false).shares;
      store.prepare("INSERT INTO sessions (id, agent, status) VALUES (77, 'lw-manager', 'running')").run();
      const from = { laneRun: 1, lane: "L1", source: "lane", coordinatorSession: 77, agent: "lw-manager" };
      expect(recordShares(store, from, share, new Date())).toBe(112);
      // The salvage copy of the same log: counted once.
      expect(recordShares(store, from, share, new Date())).toBe(0);
      const rows = store.prepare("SELECT session_id, agent, playbook, model, counted_tokens, cache_read_tokens FROM budget").all();
      expect(rows).toEqual([{ session_id: 77, agent: "lw-manager", playbook: null, model: "m", counted_tokens: 112, cache_read_tokens: 50 }]);
      expect(laneUsageOf(store, 1)).toEqual([{ lane: "L1", counted_tokens: 112, partial: false }]);
    });
  });
});

describe("the lane watch (D60)", () => {
  let dir: string;
  let co: string;
  let store: Store;
  const RUN = "automate-2026-12-07-100000";
  const lw = "/lw-install";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lq8-watch-"));
    co = join(dir, "repo");
    mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
    store = new Store({ dataDir: join(dir, "data") });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A kernel run session of a page parallel launch in `co`. */
  function coordinator(id: number, status = "running"): void {
    const run = { kind: "backlog", repo: "o/r", backlog: join(co, "_BACKLOG.md"), checkout: co, playbook: null, playbook_version: null, task: null, source_session: null, workspace_id: 3, started_by: "owner", flags: { parallel: 2 } };
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: run } }).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (?, 'lw-manager', ?, ?, ?)").run(id, status, co, lw);
  }

  function parent(status = "running"): void {
    writeFileSync(join(co, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: x\n\n## Status: ${status}\n\n## Run Config\n- limit: 5\n- parallel: 2\n`);
    writeFileSync(join(co, ".supervisor", "automate", `${RUN}.lanes`), "#lane\tpath\n");
  }

  function laneLog(lane: string, lines: readonly unknown[]): string {
    const root = `${co}-lanes/${RUN}`;
    mkdirSync(root, { recursive: true });
    const path = join(root, `${lane}.stream.log`);
    appendFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return path;
  }

  const sessions = (stopped: number[] = []) => ({
    getSession: (id: number) => store.prepare<[number], { status: string; loomwright_path: string | null; agent: string | null }>("SELECT status, loomwright_path, agent FROM sessions WHERE id = ?").get(id),
    stopSession: async (id: number) => {
      stopped.push(id);
    },
  });

  it("links a running parallel parent to the live coordinator and counts its lanes against the Manager", () => {
    coordinator(51);
    parent();
    expect(linkLaneRuns(store, new Date())).toBe(1);
    const [run] = openLaneRuns(store);
    expect(run).toMatchObject({ checkout: realpathSync(co), parent_run_id: RUN, coordinator_session: 51, agent: "lw-manager", owner_command: `/loomwright:automate --backlog ${join(co, "_BACKLOG.md")} --parallel 2` });
    laneLog("L1", [
      { type: "system", subtype: "init", session_id: "s1", apiKeySource: "none" },
      { type: "result", uuid: "u1", session_id: "s1", model_usage_since_last_result: { m: { inputTokens: 1, outputTokens: 9, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } } },
    ]);
    const phaseDir = join(`${co}-lanes`, RUN, "L1", ".supervisor", "automate", "automate-l1.phase", "drain");
    mkdirSync(phaseDir, { recursive: true });
    writeFileSync(join(phaseDir, "stream.log"), JSON.stringify({ type: "result", uuid: "u2", session_id: "p1", model_usage_since_last_result: { m: { inputTokens: 0, outputTokens: 5, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 } } }) + "\n");
    expect(scanLaneRun(store, run as never, new Date())).toBe(15);
    // A second pass reads only what was appended.
    expect(scanLaneRun(store, run as never, new Date())).toBe(0);
    expect(store.prepare("SELECT SUM(counted_tokens) FROM budget WHERE agent = 'lw-manager' AND session_id = 51").pluck().get()).toBe(15);
  });

  it("links nothing for a sequential launch", () => {
    const run = { kind: "backlog", repo: "o/r", backlog: join(co, "_BACKLOG.md"), checkout: co, playbook: null, playbook_version: null, task: null, source_session: null, workspace_id: 3, started_by: "owner" };
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: run } }).id;
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 60 }));
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (60, 'lw-manager', 'running', ?, ?)").run(co, lw);
    parent();
    expect(linkLaneRuns(store, new Date())).toBe(0);
  });

  it("stops the run once when a lane session ran on a key instead of the CLI login (D60), and never for the CLI login itself", () => {
    coordinator(52);
    parent();
    laneLog("L1", [{ type: "system", subtype: "init", session_id: "s1", apiKeySource: "none" }]);
    laneLog("L2", [{ type: "system", subtype: "init", session_id: "s2", apiKeySource: "ANTHROPIC_API_KEY" }]);
    const stopped: number[] = [];
    const noop: StopLaneDeps = { run: async () => ({ code: 0, stdout: "", stderr: "" }), ps: () => undefined, signal: () => undefined, sleep: async () => undefined };
    watchLanes(store, sessions(stopped), new Date(), noop);
    watchLanes(store, sessions(stopped), new Date(), noop);
    const [run] = openLaneRuns(store);
    expect(nonCliLoginSessions(store, (run as { id: number }).id)).toEqual([{ claude_session: "s2", lane: "L2", api_key_source: "ANTHROPIC_API_KEY" }]);
    expect(stopped).toEqual([52]);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(LANE_AUTH_EVENT)).toBe(1);
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'notify' AND json_extract(payload_json, '$.reason') = ?").pluck().get(LANE_AUTH_EVENT)).toBe(1);
  });

  it("records each lane's stop outcome in one lane_stop event", async () => {
    coordinator(53);
    parent();
    linkLaneRuns(store, new Date());
    const [run] = openLaneRuns(store);
    writeFileSync(join(co, ".supervisor", "automate", `${RUN}.lanes`), `#h\nL1\t${co}-lanes/${RUN}/L1\ta.md\tl1\t-\t-\t-\tremoved\t-\t-\nL2\t${co}-lanes/${RUN}/L2\tb.md\tl2\t99\tx\ts\tlaunched\t-\t-\n`);
    const scripts: string[][] = [];
    const deps: StopLaneDeps = { run: async (_s, args) => (scripts.push([...args]), { code: 0, stdout: `lane-remove: removed L2 (${co}-lanes/${RUN}/L2); salvage /s\n`, stderr: "" }), ps: () => undefined, signal: () => undefined, sleep: async () => undefined };
    // The coordinator's install must read: point the session at a fake install whose contract is not checked here.
    store.prepare("UPDATE sessions SET loomwright_path = NULL WHERE id = 53").run();
    const out = await stopRunLanes(store, sessions(), run as never, "stop", "owner_stop", deps);
    // The caller is told too: the kill switch must not read an unread run as stopped (D240).
    expect(out).toEqual({ lanes: [], error: expect.stringContaining("not recorded") });
    expect(await stopAllLanes(store, sessions(), deps)).toEqual([{ parent_run_id: RUN, lanes: [], error: expect.stringContaining("not recorded") }]);
    const ev = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(LANE_STOP_EVENT);
    expect(JSON.parse(ev as string)).toMatchObject({ why: "owner_stop", error: expect.stringContaining("not recorded") });
    expect(scripts).toEqual([]);
  });
});

describe("the owner's lane answer route (D60)", () => {
  it("is refused to a session's request and checks its body", () => {
    expect(isLaneAnswerWrite("POST", "/loomwright/workspaces/3/lanes/answer")).toBe(true);
    expect(isLaneAnswerWrite("GET", "/loomwright/workspaces/3/lanes")).toBe(false);
    expect(laneAnswerInputOf({ parent_run_id: "automate-1", lane: "L1", tool_use_id: "toolu_1", label: "A" })).toEqual({ parent_run_id: "automate-1", lane: "L1", tool_use_id: "toolu_1", label: "A" });
    expect(laneAnswerInputOf({ parent_run_id: "../x", lane: "L1", tool_use_id: "t", label: "A" })).toHaveProperty("error");
    expect(laneAnswerInputOf({ parent_run_id: "automate-1", lane: "L0", tool_use_id: "t", label: "A" })).toHaveProperty("error");
  });

  it("S2: takes an optional note, kept verbatim; a blank note is dropped, and a note that is no string or too long is refused", () => {
    const base = { parent_run_id: "automate-1", lane: "L1", tool_use_id: "toolu_1", label: "A" };
    expect(laneAnswerInputOf({ ...base, note: "  run Validation 2 first\n" })).toEqual({ ...base, note: "  run Validation 2 first\n" });
    expect(laneAnswerInputOf({ ...base, note: "   " })).toEqual(base);
    expect(laneAnswerInputOf({ ...base, note: 7 })).toMatchObject({ error: expect.stringContaining("note") });
    expect(laneAnswerInputOf({ ...base, note: "x".repeat(2001) })).toMatchObject({ error: expect.stringContaining("2000") });
    expect(laneAnswerInputOf({ ...base, note: "x".repeat(2000) })).toEqual({ ...base, note: "x".repeat(2000) });
  });
});
