// D159: the refill watch. Live case, run automate-2026-12-17-202218 (`--parallel 5`, `wave_mode: off`, Loomwright 18.29.0,
// 2026-12-19): the owner merged L5's PR #1252 at 06:49:21Z. The woken coordinator closed L5 out, relaunched L7, armed
// `lane-wait` and ended; six more woken turns did the same by 07:19Z, and none refilled. At 06:51:16Z the run held L6
// (PR #1253) and L7, so 2 of 5 lanes ran, and Loomwright's own planner read `archive-approved/02` as able to start now
// (`lane-fill`: "slot 1 — …/02-… can start now and holds no lane yet"). Nothing in the kernel woke the run: the lane watch
// has no lane event for a free slot, the watchdog yielded to the open lane-wait step, and the stall net needs no lane
// working. Whatever the coordinator did, a per-PR run with a free lane, an item that can start and its coordinator ended
// must be woken once, with the reason, and not again for the same items. Never a real Loomwright, lane or model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { laneWaitStepOf, stalledLine } from "../src/automate/run-events.js";
import { resumeComing } from "../src/loomwright/coordinator-wake.js";
import { openRunStepsOf, startRunStep } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { isProcessGroupAlive, killGroupUntilGone, spawnDetachedToFd } from "../src/sessions/spawner.js";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { COORDINATOR_WAKE_EVENT, parseWakeDoc, wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { REFILL_CHECK_MS, refillSlotsOf, refillTransitionOf, startsOf, watchRunRefill } from "../src/loomwright/run-refill.js";
import { WAKE_OWNERS } from "../src/loomwright/wake-supervisor.js";
import { enqueueEvent } from "../src/loop/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 34063;
const T0 = new Date("2026-12-19T07:20:00.000Z");
const at = (seconds: number): Date => new Date(T0.getTime() + seconds * 1000);
const REQ = ".supervisor/requirements";
const ITEM2 = `${REQ}/archive-approved/02-telemetry-privacy-list-catches-every-github-token-prefix.md`;
const PR_CLAIM = `${REQ}/generic-claim-budget/2026-12-04-082908-the-pr-claim-is-loomwrights-own.md`;

/** The live run file's Run Config and Queue at 06:51:16Z (L5's item just checked off; L6's and L7's still open). */
const QUEUE: readonly (readonly [boolean, string])[] = [
  [true, `${REQ}/2026-11-13-220042-park-notices-say-why-in-plain-words.md`],
  [true, `${REQ}/2026-11-13-220043-ci-check-blocks-unexplained-jargon.md`],
  [true, `${REQ}/2026-11-13-220045-remaining-commands-use-plain-language.md`],
  [true, `${REQ}/2026-11-28-081548-selvedge-run-reads-selvedge-json-from-the-base-the-plan-was-frozen-against.md`],
  [false, PR_CLAIM],
  [false, `${REQ}/generic-claim-budget/2026-12-04-082908-the-usage-budget-answers-from-an-owner-set-command.md`],
  [false, `${REQ}/archive-approved/01-drain-refuses-to-heal-a-pr-that-changes-instruction-files.md`],
  [false, ITEM2],
  [false, `${REQ}/archive-approved/03-skills-spec-lint-covers-description-name-keys-and-size.md`],
  [false, `${REQ}/archive-approved/04-gate-condition-4-reads-rulesets-and-flags-bypass-actors.md`],
  [true, `${REQ}/archive-approved/10-pr-scorecard-builder-single-comment-upsert-with-header-line.md`],
  [false, `${REQ}/archive-approved/11-armed-runs-deny-writes-that-resolve-outside-the-repositorys-worktrees.md`],
];
const runFileText = (opts: { readonly waveOff?: boolean; readonly status?: string } = {}): string =>
  `# Automate Run: ${RUN}\n\n## Status: ${opts.status ?? "running"}\n\n## Run Config\n- mode: safe (source: default) | limit: 43 | trust_unprotected: false (source: default)\n- parallel: 5\n${opts.waveOff === false ? "" : "- wave_mode: off (source: profile)\n"}## Queue\n${QUEUE.map(([done, i]) => `- [${done ? "x" : " "}] ${i}`).join("\n")}\n## Current\n- item: null\n- pause_reason: null\n\n## Progress\n- 2026-12-19T06:49:29Z auto-resume: wave_closed — https://github.com/vikashruhilgit/loomwright/pull/1252 merged — resumed the coordinator (pid 34063): /loomwright:automate --resume ${RUN}\n- fleet closeout: L5 ${REQ}/2026-11-13-220045-remaining-commands-use-plain-language.md done (PR https://github.com/vikashruhilgit/loomwright/pull/1252)\n`;

/** lane-status --json at 06:51:16Z: L1–L5 removed, L6 parked on PR #1253 with its merge watcher, L7 running. */
const LANES = [
  ["L1", QUEUE[0]?.[1], "removed", 1234],
  ["L2", QUEUE[1]?.[1], "removed", 1233],
  ["L3", QUEUE[3]?.[1], "removed", 1245],
  ["L4", QUEUE[10]?.[1], "removed", 1235],
  ["L5", QUEUE[2]?.[1], "removed", 1252],
  ["L6", QUEUE[9]?.[1], "awaiting_merge", 1253],
  ["L7", QUEUE[11]?.[1], "running", null],
] as const;
const statusJson = (over: { readonly waveMode?: string | null; readonly runStatus?: string; readonly lanes?: readonly (readonly [string, string | undefined, string, number | null])[] } = {}): string =>
  `${JSON.stringify({
    schema_version: 1,
    run_status: over.runStatus ?? "running",
    wave_mode: over.waveMode === undefined ? "off" : over.waveMode,
    lanes: (over.lanes ?? LANES).map(([lane, item, state, pr]) => ({ lane, item, state, pr: pr === null ? null : `https://github.com/vikashruhilgit/loomwright/pull/${String(pr)}`, questions: [] })),
    waves: [],
  })}\n`;
const docOf = (json = statusJson()): WakeDoc => parseWakeDoc(json) as WakeDoc;

/** Loomwright's own reading of that state (`lane-fill`), as 18.29.0 printed it at 08:05Z and the planner gives on the copied items. */
const FILL_PLAIN = `lane-fill: running 2 of 5 lanes\nlane-fill: slot 1 — ${ITEM2} can start now and holds no lane yet (fixable: the next fill starts it with lane-create and lane-launch)\nlane-fill: slot 2 — ${PR_CLAIM}: same files as L6 (${REQ}/archive-approved/04-gate-condition-4-reads-rulesets-and-flags-bypass-actors.md): loomwright/docs/result-schemas/automate-run.md and 1 more (both items declare it) (clears when: it frees once L6 merges)\n`;
const FILL_STARTS = `lane-fill: start ${ITEM2}\n`;

let tmp: string;
let store: Store;
let checkout: string;
let install: string;
const sessionStatus = new Map<number, string>();
let calls: string[][];

/** A fake Loomwright: lane-status --json and lane-fill answer from the live case; every call is recorded. */
function loomwright(opts: { readonly status?: string; readonly starts?: string | "refused"; readonly plain?: string } = {}): ScriptRun {
  return async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status") return { code: 0, stdout: opts.status ?? statusJson(), stderr: "" };
    if (args[0] === "lane-fill" && args.includes("--starts")) {
      // Loomwright 18.31.0's own refusal, probed 2026-12-19 on a scratch copy of the live run file: exit 1, stderr only.
      if (opts.starts === "refused") return { code: 1, stdout: "", stderr: "automate-lanes: usage: lane-fill <parent_runfile> [--max N] [--write] — unknown option --starts\n" };
      return { code: 0, stdout: opts.starts ?? FILL_STARTS, stderr: "" };
    }
    if (args[0] === "lane-fill") return { code: 0, stdout: opts.plain ?? FILL_PLAIN, stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
}
const fills = (): string[][] => calls.filter((c) => c[0] === "lane-fill");

function writeRunFile(text = runFileText()): void {
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), text);
}

/** The run's coordinator session (pid 34063's turn), its kernel launch, ended `status` at `endedAt`, linked to the run. */
function coordinator(status = "completed", endedAt = at(-60), resume = false): LaneRunRow {
  const run = { ...(resume ? { kind: "resume", run_id: RUN } : {}), repo: "vikashruhilgit/loomwright", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210, flags: { limit: 43, parallel: 5 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, at(-3600)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'mason', ?, ?, ?)").run(COORD, status, checkout, endedAt.toISOString());
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(endedAt.toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason: "result_success" }));
  sessionStatus.set(COORD, status);
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)").run(checkout, RUN, COORD, `/loomwright:automate --resume ${RUN}`, at(-86400).toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

const deps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => install,
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

const refillWakes = (): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(COORDINATOR_WAKE_EVENT)
    .map((p) => JSON.parse(p) as Record<string, unknown>)
    .filter((p) => p.owner === "refill_watch");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-refill-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright", "https://github.com/vikashruhilgit/loomwright.git");
  install = join(tmp, "lw");
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "18.31.0" }));
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  calls = [];
  writeRunFile();
});

afterEach(async () => {
  for (const pgid of groups.splice(0)) await killGroupUntilGone(pgid);
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the slots and the reading (pure)", () => {
  it("the live run file at 06:51Z: N 5, 2 lanes live, and the open items no lane holds", () => {
    const slots = refillSlotsOf(runFileText(), docOf());
    expect(slots).toMatchObject({ n: 5, live: 2 });
    expect(slots?.unplaced).toContain(ITEM2);
    expect(slots?.unplaced).not.toContain(QUEUE[9]?.[1]); // L6's item holds a lane
    expect(slots?.unplaced).not.toContain(QUEUE[11]?.[1]); // L7's
  });

  it("reads both forms of Loomwright's answer, and nothing else", () => {
    expect(startsOf(FILL_STARTS)).toEqual([ITEM2]);
    expect(startsOf(FILL_PLAIN)).toEqual([ITEM2]);
    expect(startsOf("lane-fill: running 5 of 5 lanes\n")).toEqual([]);
    expect(startsOf(`lane-fill: unknown — plan-waves --fill failed: x\n`)).toEqual([]);
  });

  it("one transition per set of items, whatever their order", () => {
    expect(refillTransitionOf(["b", "a"])).toBe(refillTransitionOf(["a", "b"]));
    expect(refillTransitionOf(["a"])).not.toBe(refillTransitionOf(["a", "b"]));
    expect(WAKE_OWNERS.refill_watch.covered_by_later_wake).toBe(false);
  });
});

describe("the live case: 2 of 5 lanes, archive-approved/02 can start, the coordinator ended", () => {
  it("one pass wakes the coordinator once, owned by the refill watch, with the reason", async () => {
    coordinator();
    await wakeCoordinators(store, deps(T0, { run: loomwright() }));
    const wakes = refillWakes();
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toMatchObject({ lane_run: 1, parent_run_id: RUN, owner: "refill_watch", by: "refill_watch", transition: refillTransitionOf([ITEM2]), items: [ITEM2] });
    expect(String((wakes[0]?.reasons as string[])[0])).toContain(`1 item(s) can start now in a free lane and hold no lane (running 2 of 5 lanes): ${ITEM2}`);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(fills()).toEqual([["lane-fill", `.supervisor/automate/${RUN}.md`, "--starts"]]);
  });

  it("a coordinator that ends again without refilling is not woken again for the same items", async () => {
    const run = coordinator();
    const first = await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright());
    expect(first).toMatchObject({ woke: true, items: [ITEM2] });
    // the woken session ran and ended; the queued launch is spent
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    const again = await watchRunRefill(store, run, docOf(), install, deps(at(REFILL_CHECK_MS / 1000 + 1)), loomwright());
    expect(again).toMatchObject({ woke: false, why: "duplicate" });
    expect(refillWakes()).toHaveLength(1);
  });

  it("a new set of items (another lane closed out) is a new transition and wakes once more", async () => {
    const run = coordinator();
    await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright());
    store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
    const two = `lane-fill: start ${ITEM2}\nlane-fill: start ${PR_CLAIM}\n`;
    const next = await watchRunRefill(store, run, docOf(), install, deps(at(REFILL_CHECK_MS / 1000 + 1)), loomwright({ starts: two }));
    expect(next).toMatchObject({ woke: true });
    expect(refillWakes().map((w) => w.transition)).toEqual([refillTransitionOf([ITEM2]), refillTransitionOf([ITEM2, PR_CLAIM])]);
  });

  it("an install from before --starts: the plain lane-fill reading is used", async () => {
    const run = coordinator();
    const out = await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright({ starts: "refused" }));
    expect(out).toMatchObject({ woke: true, items: [ITEM2] });
    expect(fills().map((c) => c.slice(2))).toEqual([["--starts"], []]);
  });
});

describe("no wake", () => {
  it("while the coordinator is live (it owns the refill), and Loomwright is not asked", async () => {
    const run = coordinator("running");
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright())).toMatchObject({ woke: false, why: "coordinator_live" });
    expect(fills()).toEqual([]);
  });

  it("the owner's Stop of the coordinator, and the kill switch", async () => {
    const run = coordinator("stopped");
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright())).toMatchObject({ woke: false, why: "coordinator_stopped" });
    sessionStatus.set(COORD, "completed");
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0, { killSwitchEngaged: () => true }), loomwright())).toMatchObject({ woke: false, why: "kill_switch" });
    expect(fills()).toEqual([]);
  });

  it("every slot busy, or no open item without a lane: no Loomwright call at all", async () => {
    const run = coordinator();
    const full = statusJson({ lanes: LANES.map(([l, i, s, p]) => [l, i, l === "L1" || l === "L2" || l === "L3" ? "running" : s, p] as const) });
    expect(await watchRunRefill(store, run, docOf(full), install, deps(T0), loomwright())).toBeUndefined();
    writeRunFile(runFileText().replace(/^- \[ \] /gm, "- [x] "));
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright())).toBeUndefined();
    expect(fills()).toEqual([]);
  });

  it("a wave run, or a run that is not running", async () => {
    const run = coordinator();
    expect(await watchRunRefill(store, run, docOf(statusJson({ waveMode: null })), install, deps(T0), loomwright())).toBeUndefined();
    expect(await watchRunRefill(store, run, docOf(statusJson({ runStatus: "paused" })), install, deps(T0), loomwright())).toBeUndefined();
    expect(fills()).toEqual([]);
  });

  it("the planner says nothing can start now (every free slot waits)", async () => {
    const run = coordinator();
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright({ starts: "" }))).toMatchObject({ woke: false, why: "nothing_can_start" });
    expect(refillWakes()).toEqual([]);
  });

  it("lane-fill fails: nothing recorded, read again later", async () => {
    const run = coordinator();
    const failing: ScriptRun = async (_s, args) => (args[0] === "lane-fill" ? { code: 1, stdout: "lane-fill: refused — not a run file", stderr: "" } : { code: 0, stdout: "", stderr: "" });
    expect(await watchRunRefill(store, run, docOf(), install, deps(T0), failing)).toMatchObject({ woke: false, why: "lane_fill_failed: lane-fill: refused — not a run file" });
    expect(refillWakes()).toEqual([]);
  });

  it("at most one lane-fill read per run per REFILL_CHECK_MS", async () => {
    const run = coordinator();
    await watchRunRefill(store, run, docOf(), install, deps(T0), loomwright({ starts: "" }));
    expect(await watchRunRefill(store, run, docOf(), install, deps(at(15)), loomwright({ starts: "" }))).toMatchObject({ woke: false, why: "refill_read_recent" });
    expect(fills()).toHaveLength(1);
  });
});

// The second sighting, on Loomwright 18.31.0: the owner merged L6's PR #1253 at 15:52:30Z. Coordinator session 902 ran
// lane-status, fleet-closeout (L6 `awaiting_go` on its merge watcher), relaunched L7, armed `lane-wait` as a kernel step
// (20261219T155345259Z-c4d6db) and ended. At 16:00Z Loomwright's lane-fill read "running 0 of 5 lanes" and slot 3,
// archive-approved/02, "can start now". The Manager's stop wake then said "This run is not stalled: a kernel run step of
// it still runs …, and its end wakes the coordinator", and the Manager ended its turn: a lane-wait never ends for a free
// lane, so that line read a run with no lane building as healthy.
const groups: number[] = [];
const sleepProcs: RunStepProcs = {
  spawnDetached: (_args, cwd, _env, outFd) => {
    const pgid = spawnDetachedToFd("/bin/sleep", ["600"], cwd, { PATH: "/usr/bin:/bin" }, outFd);
    groups.push(pgid);
    return pgid;
  },
  readLeader: async () => ({ status: "present", command: "/bin/sleep", startedAtMs: Date.parse("2026-12-19T15:53:45.259Z") }),
  isGroupAlive: isProcessGroupAlive,
  killGroup: (pgid) => killGroupUntilGone(pgid),
};
/** Session 902's own lane-wait call, as the live step marker records it (Loomwright 18.31.0). */
const LANE_WAIT = (lw: string): string => `bash ${lw}/scripts/automate-lanes.sh lane-wait ${checkout}/.supervisor/automate/${RUN}.md`;
const LANES_1552 = LANES.map(([lane, item, state, pr]) => [lane, item, lane === "L6" ? "awaiting_go" : lane === "L7" ? "stalled" : state, pr] as const);

describe("the 15:52Z case: a lane-wait step runs, no lane builds, archive-approved/02 can start", () => {
  it("the open lane-wait step does not hold the refill wake back", async () => {
    coordinator("running", at(-60), true);
    const step = await startRunStep(store, { sessionId: COORD, command: LANE_WAIT(install), cwd: checkout, env: {} }, at(-30), sleepProcs);
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(COORD);
    sessionStatus.set(COORD, "completed");
    expect(openRunStepsOf(store, checkout, RUN).map((s) => s.step)).toEqual([step.step]);
    await wakeCoordinators(store, deps(T0, { run: loomwright({ status: statusJson({ lanes: LANES_1552 }) }) }));
    expect(refillWakes()).toHaveLength(1);
    expect(refillWakes()[0]).toMatchObject({ owner: "refill_watch", items: [ITEM2] });
  });

  it("the Manager's stop line no longer says a lane-wait's end covers the run; it names the refill watch", async () => {
    coordinator("running", at(-60), true);
    const step = await startRunStep(store, { sessionId: COORD, command: LANE_WAIT(install), cwd: checkout, env: {} }, at(-30), sleepProcs);
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(COORD);
    sessionStatus.set(COORD, "completed");
    await vi.waitFor(() => expect(isProcessGroupAlive(step.pgid)).toBe(true));
    const coming = resumeComing(store, checkout, RUN);
    expect(coming).toBe(`kernel_step_live: step ${step.step} (pid ${String(step.pid)})`);
    expect(laneWaitStepOf(store, checkout, RUN, coming)).toBe(true);
    const line = stalledLine(coming, laneWaitStepOf(store, checkout, RUN, coming));
    expect(line).not.toContain("its end wakes the coordinator (D95)");
    expect(line).toContain("That step never ends because a lane is free");
    expect(line).toContain("the kernel's refill watch wakes the coordinator once for those items (D159)");
    // Any other step (a wave-build) keeps its D95 line: its end does wake the coordinator.
    expect(stalledLine(coming, false)).toContain("and its end wakes the coordinator (D95)");
  });
});
