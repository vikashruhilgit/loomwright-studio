// The kernel runs Loomwright's auto-resume scan (`automate-auto-resume.sh scan`) itself, because the plugin's own
// SessionStart call does nothing under host mode ("the host scans") and Studio runs every session in host mode. The
// case that motivated it: run automate-2026-12-09-005520, Loomwright 18.13.1 installed at about 07:05Z on 2026-12-10,
// L1 parked escalated (check_pending) under 18.13.0, and nothing ran the scan. Never a real Loomwright, lane or model:
// the script is a stub (a fake runner, or a real bash stub that records how it was called).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AUTO_RESUME_EVENT,
  AUTO_RESUME_FAILED_EVENT,
  AUTO_RESUME_SCAN_MS,
  autoResumeLines,
  autoResumePass,
  autoResumeTargets,
  resetAutoResumeForTests,
} from "../src/loomwright/auto-resume.js";
import type { AutoResumeDeps } from "../src/loomwright/auto-resume.js";
import { runScript } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const T0 = new Date("2026-12-10T07:00:00.000Z");

let tmp: string;
let store: Store;
let install: string;
let now: Date;
let nextSession = 400;

/** An install folder at `version` with the resumer script present (its body only matters to the real-bash test). */
function setInstall(version: string, body = "#!/usr/bin/env bash\nexit 0\n"): void {
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version }));
  writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), body);
  chmodSync(join(install, "scripts", "automate-auto-resume.sh"), 0o755);
}

/** A checkout with a parallel parent run file reading `status`, linked to a kernel coordinator session. */
function parallelRun(name: string, status = "running", runId = RUN): { checkout: string; session: number } {
  const checkout = makeCheckout(tmp, name);
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${runId}.md`), `# Automate Run: ${runId} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n`);
  writeFileSync(join(dir, `${runId}.lanes`), "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n");
  const session = nextSession++;
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(session, checkout);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(checkout, runId, session, `/loomwright:automate --resume ${runId}`, T0.toISOString());
  return { checkout, session };
}

interface Call {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv | undefined;
}

/** A fake runner that records each call and answers `answer` (default: one held line, exit 0). */
function fakeRun(calls: Call[], answer: (args: readonly string[]) => Awaited<ReturnType<ScriptRun>> = () => ({ code: 0, stdout: "auto-resume: held — nothing to resume (install)\n", stderr: "" })): ScriptRun {
  return async (script, args, opts) => {
    calls.push({ script, args, cwd: opts.cwd, env: opts.env });
    return answer(args);
  };
}

const deps = (run: ScriptRun, over: Partial<AutoResumeDeps> = {}): AutoResumeDeps => ({
  run,
  now: () => now,
  activeInstall: () => install,
  envOf: (id) => ({ PATH: process.env.PATH ?? "", LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_HOST_STATE_DIR: `/state/session-${id}`, STUDIO_TEST_COORDINATOR: String(id) }),
  killSwitchEngaged: () => false,
  ...over,
});

const events = (kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-auto-resume-"));
  store = new Store({ dataDir: join(tmp, "data") });
  install = join(tmp, "lw");
  setInstall("18.13.0");
  now = T0;
  nextSession = 400;
  resetAutoResumeForTests(store);
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("which checkouts are scanned (autoResumeTargets)", () => {
  it("with no running parallel run, nothing runs", async () => {
    const calls: Call[] = [];
    // No linked run at all.
    expect(await autoResumePass(store, deps(fakeRun(calls)))).toEqual([]);
    // A linked run whose run file is paused or done: Loomwright would hold it, and the kernel does not even start the script.
    parallelRun("paused", "paused");
    parallelRun("done", "done");
    expect(autoResumeTargets(store)).toEqual([]);
    expect(await autoResumePass(store, deps(fakeRun(calls)))).toEqual([]);
    // A settled linked run.
    const { checkout } = parallelRun("settled");
    store.prepare("UPDATE lane_runs SET settled_at = ? WHERE checkout = ?").run(T0.toISOString(), checkout);
    expect(await autoResumePass(store, deps(fakeRun(calls)))).toEqual([]);
    expect(calls).toEqual([]);
    expect(events(AUTO_RESUME_EVENT)).toEqual([]);
  });

  it("never scans a lane clone", async () => {
    const { checkout } = parallelRun("lane-clone");
    writeFileSync(join(checkout, ".supervisor", "lane.json"), "{}");
    const calls: Call[] = [];
    await autoResumePass(store, deps(fakeRun(calls)));
    expect(calls).toEqual([]);
  });

  it("one scan per checkout, with the newest coordinator's env, when two linked runs share it", () => {
    const a = parallelRun("shared");
    const second = "automate-2026-12-10-010101";
    const dir = join(a.checkout, ".supervisor", "automate");
    writeFileSync(join(dir, `${second}.md`), `# Automate Run: ${second} — x (parallel 2)\n## Status: running\n## Run Config\n- parallel: 2\n`);
    writeFileSync(join(dir, `${second}.lanes`), "#lane\n");
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (499, 'mason', 'completed', ?)").run(a.checkout);
    store
      .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 499, 'mason', 'c', ?)")
      .run(a.checkout, second, T0.toISOString());
    expect(autoResumeTargets(store)).toEqual([{ checkout: a.checkout, coordinator_session: 499, parent_run_ids: [RUN, second] }]);
  });
});

describe("when the scan runs (autoResumePass)", () => {
  it("an install fires one scan per eligible workspace, with the new version, the active install and the coordinator's env", async () => {
    const one = parallelRun("loomwright");
    const two = parallelRun("studio");
    parallelRun("paused", "paused");
    const calls: Call[] = [];
    const run = fakeRun(calls);
    // The first pass after the kernel starts scans each checkout once (timer): an install while it was down is caught too.
    const first = await autoResumePass(store, deps(run));
    expect(first.map((o) => (o.ran ? o.trigger : o.why))).toEqual(["timer", "timer"]);
    expect(calls.map((c) => c.args)).toEqual([
      ["scan", "--root", one.checkout, "--installed", "18.13.0"],
      ["scan", "--root", two.checkout, "--installed", "18.13.0"],
    ]);
    calls.length = 0;

    // A minute later, nothing is due.
    now = new Date(T0.getTime() + 60_000);
    expect(await autoResumePass(store, deps(run))).toEqual([]);

    // Loomwright 18.13.1 installs (by Studio's update or `claude plugin update` in a terminal): each checkout scans at once.
    setInstall("18.13.1");
    now = new Date(T0.getTime() + 120_000);
    const after = await autoResumePass(store, deps(run));
    expect(after.map((o) => (o.ran ? `${o.trigger} ${o.installed}` : o.why))).toEqual(["install 18.13.1", "install 18.13.1"]);
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.args)).toEqual([
      ["scan", "--root", one.checkout, "--installed", "18.13.1"],
      ["scan", "--root", two.checkout, "--installed", "18.13.1"],
    ]);
    expect(calls.map((c) => c.script)).toEqual([join(install, "scripts", "automate-auto-resume.sh"), join(install, "scripts", "automate-auto-resume.sh")]);
    expect(calls.map((c) => c.cwd)).toEqual([one.checkout, two.checkout]);
    // The lane command env of each run's own coordinator (host mode on, its state dir), never --detach.
    expect(calls.map((c) => c.env?.STUDIO_TEST_COORDINATOR)).toEqual([String(one.session), String(two.session)]);
    expect(calls.every((c) => !c.args.includes("--detach"))).toBe(true);
  });

  it("the timer fires the scan every AUTO_RESUME_SCAN_MS, so the answer trigger's wait is honoured", async () => {
    parallelRun("loomwright");
    const calls: Call[] = [];
    const run = fakeRun(calls);
    await autoResumePass(store, deps(run));
    expect(calls).toHaveLength(1);
    now = new Date(T0.getTime() + AUTO_RESUME_SCAN_MS - 1);
    await autoResumePass(store, deps(run));
    expect(calls).toHaveLength(1);
    now = new Date(T0.getTime() + AUTO_RESUME_SCAN_MS);
    const out = await autoResumePass(store, deps(run));
    expect(calls).toHaveLength(2);
    expect(out).toMatchObject([{ ran: true, trigger: "timer", installed: "18.13.0" }]);
  });

  it("records each auto-resume: line once on the coordinator's session; a repeat of the same lines records nothing", async () => {
    const { session } = parallelRun("loomwright");
    const lines = ["auto-resume: install — L1 resume-run (exit 0) — L1 parked escalated (check_pending) under 18.13.0; 18.13.1 handles it (fixed in 18.13.1)", "auto-resume: held — nothing to resume (answer)"];
    const calls: Call[] = [];
    const run = fakeRun(calls, () => ({ code: 0, stdout: `noise\n${lines.join("\n")}\n`, stderr: "" }));
    await autoResumePass(store, deps(run));
    expect(events(AUTO_RESUME_EVENT)).toEqual([{ checkout: expect.any(String), parent_run_ids: [RUN], trigger: "timer", installed: "18.13.0", lines }]);
    expect(store.prepare<[string], number>("SELECT session_id FROM events WHERE kind = ?").pluck().get(AUTO_RESUME_EVENT)).toBe(session);
    now = new Date(T0.getTime() + AUTO_RESUME_SCAN_MS);
    await autoResumePass(store, deps(run));
    expect(calls).toHaveLength(2);
    expect(events(AUTO_RESUME_EVENT)).toHaveLength(1);
  });

  it("respects the kernel's own off switches: the kill switch and the project's Manual mode", async () => {
    const { checkout } = parallelRun("loomwright");
    const calls: Call[] = [];
    expect(await autoResumePass(store, deps(fakeRun(calls), { killSwitchEngaged: () => true }))).toEqual([{ checkout, ran: false, why: "kill_switch" }]);
    resetAutoResumeForTests(store);
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(T0.toISOString());
    expect(await autoResumePass(store, deps(fakeRun(calls)))).toEqual([{ checkout, ran: false, why: "automate_mode_manual" }]);
    expect(calls).toEqual([]);
  });

  it("an install older than the resumer has nothing to run, and records nothing", async () => {
    parallelRun("loomwright");
    rmSync(join(install, "scripts", "automate-auto-resume.sh"));
    const calls: Call[] = [];
    expect(await autoResumePass(store, deps(fakeRun(calls)))).toMatchObject([{ ran: false, why: "no_auto_resume_script" }]);
    expect(calls).toEqual([]);
    expect(events(AUTO_RESUME_FAILED_EVENT)).toEqual([]);
  });
});

describe("a failure is logged and never crashes the kernel", () => {
  it("a non-zero exit, a timeout, a throwing runner and an env that can't be built each record one failure event", async () => {
    parallelRun("loomwright");
    const exit = await autoResumePass(store, deps(fakeRun([], () => ({ code: 2, stdout: "", stderr: "auto-resume: scan: unknown argument '--root'\n" }))));
    expect(exit).toMatchObject([{ ran: true, exit: 2 }]);
    expect(events(AUTO_RESUME_FAILED_EVENT).at(-1)).toMatchObject({ trigger: "timer", why: "automate-auto-resume.sh scan exited 2: auto-resume: scan: unknown argument '--root'" });

    now = new Date(T0.getTime() + AUTO_RESUME_SCAN_MS);
    await autoResumePass(store, deps(fakeRun([], () => ({ code: null, stdout: "", stderr: "" }))));
    expect(String(events(AUTO_RESUME_FAILED_EVENT).at(-1)?.why)).toMatch(/ended without an exit code/);

    now = new Date(T0.getTime() + 2 * AUTO_RESUME_SCAN_MS);
    const thrown = await autoResumePass(store, deps(async () => { throw new Error("spawn EACCES"); }));
    expect(thrown).toMatchObject([{ ran: false, why: "error" }]);
    expect(events(AUTO_RESUME_FAILED_EVENT).at(-1)).toMatchObject({ why: "the scan could not run: spawn EACCES" });

    now = new Date(T0.getTime() + 3 * AUTO_RESUME_SCAN_MS);
    await autoResumePass(store, deps(fakeRun([]), { envOf: () => { throw new Error("session 400 ran with no Loomwright"); } }));
    expect(events(AUTO_RESUME_FAILED_EVENT).at(-1)).toMatchObject({ why: "the scan could not run: session 400 ran with no Loomwright" });
    expect(events(AUTO_RESUME_FAILED_EVENT)).toHaveLength(4);
  });

  it("the same failure in a row is logged once", async () => {
    parallelRun("loomwright");
    const run = fakeRun([], () => ({ code: 1, stdout: "", stderr: "boom" }));
    await autoResumePass(store, deps(run));
    now = new Date(T0.getTime() + AUTO_RESUME_SCAN_MS);
    await autoResumePass(store, deps(run));
    expect(events(AUTO_RESUME_FAILED_EVENT)).toHaveLength(1);
  });

  it("an active install that can't be resolved is logged, and the pass goes on", async () => {
    parallelRun("loomwright");
    const out = await autoResumePass(store, deps(fakeRun([]), { activeInstall: () => { throw new Error("contract_invalid"); } }));
    expect(out).toMatchObject([{ ran: false, why: "no_install" }]);
    expect(events(AUTO_RESUME_FAILED_EVENT)).toHaveLength(1);
  });
});

describe("the real runner against a stub script", () => {
  it("runs bash <install>/scripts/automate-auto-resume.sh scan --root <checkout> --installed <v> in the checkout with the given env", async () => {
    const record = join(tmp, "called.txt");
    setInstall("18.13.1", `#!/usr/bin/env bash\nprintf '%s\\n' "$PWD" "$*" "\${LOOMWRIGHT_HOST_MODE:-unset}" > "${record}"\necho "auto-resume: install — L1 resume-run (exit 0) — L1 parked escalated (check_pending) under 18.13.0; 18.13.1 handles it (fixed in 18.13.1)"\n`);
    const { checkout } = parallelRun("loomwright");
    const out = await autoResumePass(store, deps(runScript));
    expect(out).toMatchObject([{ ran: true, exit: 0, installed: "18.13.1" }]);
    expect(existsSync(record)).toBe(true);
    const [cwd, args, hostMode] = readFileSync(record, "utf8").trim().split("\n");
    expect(realpathSync(cwd ?? "")).toBe(realpathSync(checkout));
    expect(args).toBe(`scan --root ${checkout} --installed 18.13.1`);
    expect(hostMode).toBe("1");
    expect(events(AUTO_RESUME_EVENT).map((e) => e.lines)).toEqual([["auto-resume: install — L1 resume-run (exit 0) — L1 parked escalated (check_pending) under 18.13.0; 18.13.1 handles it (fixed in 18.13.1)"]]);
  });
});

describe("autoResumeLines", () => {
  it("keeps only Loomwright's auto-resume: lines, control characters stripped", () => {
    expect(autoResumeLines("x\nauto-resume: held — a\u0007b\n  auto-resume: notify — c  \nhold — d\n")).toEqual(["auto-resume: held — a b", "auto-resume: notify — c"]);
  });
});
