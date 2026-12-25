// D168: a lane whose work finished and that waits only for its close-out reads `closing`, never `stopped`.
//
// The live case (2026-12-21, run automate-2026-12-17-202218): L8's PR #1262 merged at 11:10Z and its own run file read
// `## Status: done`; Loomwright's `lane-status --json` read `L8 done`. Its close-out's metadata push was refused by a
// privacy scan (a Loomwright bug fixed in 18.32.2), so its table row was still `launched`, not `removed`, and the
// next coordinator pass would close it out. With no live process and no question the kernel read it `stopped`, and
// the Lanes page showed "stopped" in the parked tone, as if its work had halted.
//
// Never a real Loomwright, lane process or model: `ps` and the lane script are fakes; the run files are fixtures.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lanePage, laneNextOf } from "../src/loomwright/lane-page.js";
import { laneTellState, tellLane } from "../src/loomwright/lane-note.js";
import { lanesRootOf, readLanesOf, runFileWorkFinished } from "../src/loomwright/lanes.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { readRunState } from "../src/automate/run-state.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 714;
const START = "Mon Dec 21 15:33:53 2026";
const PR = "https://github.com/vikashruhilgit/loomwright/pull/1262";
const ITEM = ".supervisor/requirements/archive-approved/02-telemetry-privacy-list-catches-every-github-token-prefix.md";

let env: ToolEnv;
const co = (): string => resolvedPath(env.checkout);
const dir = (): string => join(co(), ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(co(), RUN), lane);
const laneRunFile = (lane: string): string => join(laneDir(lane), ".supervisor", "automate", `${RUN}-${lane}.md`);

/** The `.lanes` table: `[lane, pid, state]` per row, each row's path under this run's lanes folder unless `path` names one. */
function table(rows: readonly (readonly [string, string, string, string?])[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const body = rows.map(([lane, pid, state, path]) => `${lane}\t${path ?? laneDir(lane)}\t${ITEM}\t${RUN}-${lane}\t${pid}\t${START}\ts-${lane}\t${state}\t2026-12-21T10:03:53Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + body);
}

/** A lane's own run file. */
function laneFile(lane: string, text: string): void {
  mkdirSync(join(laneDir(lane), ".supervisor", "automate"), { recursive: true });
  writeFileSync(laneRunFile(lane), text);
}

/** L8's run file as it read on 2026-12-21 after its merge: done, its close-out's metadata push refused. Trimmed. */
const L8_FILE = [
  `# Automate Run: ${RUN}-L8 — ${ITEM}`,
  "## Status: done",
  "## Source",
  "- backlog .supervisor/lane-backlog.md",
  "## Queue",
  `- [x] ${ITEM}`,
  "## Current",
  `- item: ${ITEM} | status: done | pr: ${PR} | branch: feature/telemetry-privacy-github-token-prefixes`,
  "- pause_reason: null",
  "## Progress",
  `- 2026-12-21T10:04:02Z parked awaiting_merge ${PR} — gate-eval PARK: high_risk_diff`,
  `- 2026-12-21T11:11:15Z closeout ${PR}: closeout: stamped — ${ITEM} (## Status: done)`,
  "- meta-push FAILED: scrub .supervisor/jobs/done/2026-12-21-telemetry-privacy-github-token-prefixes.md: token_sk",
  `- 2026-12-21T13:32:01Z closeout: nothing to close out — ${ITEM}`,
  "- 2026-12-21T13:32:01Z auto-finalized: queue empty after closeout",
  "- 2026-12-21T13:32:01Z trail-pr: meta-push FAILED — scrub .supervisor/jobs/done/2026-12-21-telemetry-privacy-github-token-prefixes.md: token_sk",
  "",
].join("\n");

/** A lane still mid-item (L9 of the same run, held before its Supervisor phase): running, not finished. */
const RUNNING_FILE = [`# Automate Run: ${RUN}-L9 — x`, "## Status: running", "## Current", `- item: ${ITEM} | status: scope_hold | pr: - | branch: -`, ""].join("\n");

/** Loomwright's `lane-status --json` for the fixture, as 18.32.2 read the live run: L8 `done`, L9 `stalled`. */
const STATUS = {
  schema_version: 1,
  parent_run_id: RUN,
  generated_at: "2026-12-21T14:00:00Z",
  run_started_at: "2026-12-17T14:57:52Z",
  waves: [],
  wave_mode: "off",
  next_wave: null,
  run_status: "running",
  lanes: [
    { lane: "L1", path: "/x/L1", item: ITEM, run_id: `${RUN}-L1`, state: "removed", reason: "", pr: "https://github.com/vikashruhilgit/loomwright/pull/1234", pr_state: null, branch: null, ci_slot: { state: "none", position: null, held: null }, started_at: "2026-12-17T14:57:52Z", ended_at: "2026-12-18T12:37:28Z", timeline: null, questions: [], outcome: "done" },
    { lane: "L8", path: "/x/L8", item: ITEM, run_id: `${RUN}-L8`, state: "done", reason: "", pr: PR, pr_state: null, branch: "feature/telemetry-privacy-github-token-prefixes", ci_slot: { state: "none", position: null, held: null }, started_at: "2026-12-21T08:58:24Z", ended_at: "2026-12-21T13:32:01Z", timeline: null, questions: [], outcome: null },
    { lane: "L9", path: "/x/L9", item: ITEM, run_id: `${RUN}-L9`, state: "stalled", reason: "process gone", pr: null, pr_state: null, branch: null, ci_slot: { state: "none", position: null, held: null }, started_at: "2026-12-21T09:22:01Z", ended_at: null, timeline: null, questions: [], outcome: null },
  ],
};
const INBOX = { schema_version: 1, parent_run_id: RUN, questions: [] };
const run: ScriptRun = async (_script, args) => ({ code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? INBOX : STATUS)}\n`, stderr: "" });
/** No lane process runs: every pid reads gone. */
const ps: PsRead = () => undefined;
const NOW = Date.parse("2026-12-21T14:00:00Z");
const deps = { run, ps, installOf: (id: number) => (id === COORD ? "/lw-install" : undefined), nowMs: () => NOW };

beforeEach(() => {
  env = toolEnv("studio-d168-lane-closing-");
  mkdirSync(dir(), { recursive: true });
  env.store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, env.checkout);
  env.store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', '/loomwright:automate --backlog b --parallel 3', ?)")
    .run(co(), RUN, COORD, "2026-12-17T14:57:00.000Z");
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — backlog\n## Status: running\n`);
  table([["L1", "27419", "removed"], ["L8", "82579", "launched"], ["L9", "39576", "launched"]]);
  laneFile("L8", L8_FILE);
  laneFile("L9", RUNNING_FILE);
});
afterEach(() => env.close());

describe("D168: a lane whose work finished reads closing, not stopped", () => {
  it("the live L8 case: merged, its run file done, still on the table: closing, counted apart from stopped", () => {
    const read = readLanesOf(co(), RUN, ps, NOW);
    expect(read?.states).toEqual([
      { lane: "L1", state: "done" },
      { lane: "L8", state: "closing" },
      { lane: "L9", state: "stopped" },
    ]);
    expect(read?.counts).toEqual({ total: 3, running: 0, waiting: 0, done: 1, closing: 1, abandoned: 0, stopped: 1 });
    // Not in flight: nothing moves it but the coordinator's close-out, as before.
    expect(read?.live).toEqual([]);
  });

  it("the Lanes page reads L8 closing, with Loomwright's done, its PR, the coordinator next, and no note box", async () => {
    const view = await lanePage(env.store, env.checkout, RUN, deps);
    const l8 = view?.lanes.find((l) => l.lane === "L8");
    expect(l8).toMatchObject({ kernel_state: "closing", state: "done", pr: PR, tell: "closed", continue: null });
    expect(l8?.next).toEqual({ who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" });
    expect(view?.counts?.closing).toBe(1);
    // A genuinely halted lane keeps "stopped" (D123 calls it stalled on the page).
    expect(view?.lanes.find((l) => l.lane === "L9")).toMatchObject({ kernel_state: "stopped", state: "stalled" });
  });

  it("the Tasks card's lane counts say the same", () => {
    const read = readRunState(co(), { ps, nowMs: NOW });
    expect(read.ok).toBe(true);
    const parent = read.ok ? read.runs.find((r) => r.run_id === RUN) : undefined;
    expect(parent?.lane_counts).toEqual({ total: 3, running: 0, waiting: 0, done: 1, closing: 1, abandoned: 0, stopped: 1 });
  });

  it("refuses a note to a closing lane in plain words, launching nothing", async () => {
    // A capable install (its lane script names the owner-note flag); `run` records any launch.
    const install = join(env.checkout, "lw-install");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-lanes.sh"), "#!/usr/bin/env bash\n# lane-launch --owner-note-file <f>\n");
    const calls: string[][] = [];
    const recording: ScriptRun = async (script, args) => {
      calls.push([...args]);
      return run(script, args, { cwd: "", timeoutMs: 1 });
    };
    const told = await tellLane(env.store, env.checkout, { parent_run_id: RUN, lane: "L8", note: "hello" }, {
      activeInstall: () => install,
      envOf: () => ({}),
      killSwitchEngaged: () => false,
      dataDir: env.checkout,
      now: () => new Date(NOW),
      run: recording,
      ps,
      nowMs: () => NOW,
    });
    expect(told).toEqual({ ok: false, error: "lane_not_live", message: "L8's work is finished; Loomwright is closing it out." });
    expect(calls.some((a) => a[0] === "lane-launch")).toBe(false);
  });

  it("a Current item parked merged (before its done stamp) also reads closing", () => {
    laneFile("L9", [`# Automate Run: ${RUN}-L9 — x`, "## Status: paused", "## Current", `- item: ${ITEM} | status: merged | pr: ${PR} | branch: b`, ""].join("\n"));
    expect(readLanesOf(co(), RUN, ps, NOW)?.states.find((s) => s.lane === "L9")?.state).toBe("closing");
  });

  it("a pending question still wins over finished work: the owner must see it", () => {
    mkdirSync(join(laneDir("L8"), ".supervisor", "inbox", "questions"), { recursive: true });
    writeFileSync(join(laneDir("L8"), ".supervisor", "inbox", "questions", "toolu_8.json"), "{}");
    expect(readLanesOf(co(), RUN, ps, NOW)?.states.find((s) => s.lane === "L8")?.state).toBe("awaiting_input");
  });

  it("never guesses closing: a missing, untitled or oversize run file, or a path outside the lanes folder, stays stopped", () => {
    const l8 = (): string | undefined => readLanesOf(co(), RUN, ps, NOW)?.states.find((s) => s.lane === "L8")?.state;
    laneFile("L8", L8_FILE.replace("# Automate Run:", "# Not a run:"));
    expect(l8()).toBe("stopped");
    laneFile("L8", `${L8_FILE}${"x".repeat(1024 * 1024)}`);
    expect(l8()).toBe("stopped");
    laneFile("L8", L8_FILE);
    const outside = join(env.checkout, "elsewhere", "L8");
    mkdirSync(join(outside, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(outside, ".supervisor", "automate", `${RUN}-L8.md`), L8_FILE);
    table([["L1", "27419", "removed"], ["L8", "82579", "launched", outside], ["L9", "39576", "launched"]]);
    expect(l8()).toBe("stopped");
  });

  it("reads the run file the way Loomwright does: done status, or the Current item parked merged; nothing else", () => {
    expect(runFileWorkFinished(L8_FILE)).toBe(true);
    expect(runFileWorkFinished(RUNNING_FILE)).toBe(false);
    expect(runFileWorkFinished("# Automate Run: x\n## Status: paused\n## Current\n- item: a | status: awaiting_merge | pr: p\n")).toBe(false);
    expect(runFileWorkFinished("# Automate Run: x\n## Status: paused\n## Current\n- item: a | status: merged\n")).toBe(true);
    // `merged` in a Progress line or another field is not the item's park.
    expect(runFileWorkFinished("# Automate Run: x\n## Status: paused\n## Current\n- item: a | status: escalated | pr: p\n## Progress\n- status: merged\n")).toBe(false);
    expect(runFileWorkFinished("## Status: done\n")).toBe(false);
  });

  it("names the coordinator, never nobody, for Loomwright's done (a lane still on the table); removed stays finished", () => {
    expect(laneNextOf("done", "wave")).toEqual({ who: "coordinator", words: "Loomwright's coordinator: it closes the lane out" });
    expect(laneNextOf("removed", "wave")?.who).toBe("none");
    expect(laneTellState("closing", false, { parked: true, working: true })).toBe("closed");
  });
});
