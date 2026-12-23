// D180, the live case (run automate-2026-12-17-202218, 2026-12-23, the owner's store read only): a per-PR lane merge
// that Loomwright's resumer held because another lane's question to the owner was open is kept by the kernel and sent
// to the coordinator once that question clears, exactly once, with its reason.
//
// What happened: the owner merged L24's PR #1291 at 11:30:38Z. The lane watch fired `wave_closed --pr .../1291` and the
// resumer answered `held — a question to the owner is open (L22 toolu_0157gfYg2ApuFTL4aQnrFpbS)` (event 149711). Before
// D180 the kernel recorded that like a hand-over (`deferred_to: loomwright_auto_resume`), so D106 spent the merge key
// for good; Loomwright keeps no held `wave_closed` (one Progress line, and its scan fires only install and answer). By
// 11:31:58Z lane-status read L24 `awaiting_go` (its own closeout ran). The owner answered L22's card at about 11:33Z,
// the 11:34:29Z scan printed only `held — nothing to resume`, and the coordinator woken at 11:35:55Z for "L22 reads
// escalated" (event 149789) was never told L24 had merged: it read L24 `awaiting_go` and ended without fleet-closeout.
// Never a real Loomwright, lane process or model: the scripts are fakes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { CLAIM_RETRY_MS, COORDINATOR_WAKE_EVENT, FIRE_RETRY_MS, everWokenKeys, fireAnswer, parseWakeDoc, wakeCoordinators, wakeReasonNote } from "../src/loomwright/coordinator-wake.js";
import { autoResumePass, resetAutoResumeForTests } from "../src/loomwright/auto-resume.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { LANE_WATCH_MS, openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { enqueueEvent } from "../src/loop/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 339;
const NOW = new Date("2026-12-23T11:30:47.000Z");

let tmp: string;
let store: Store;
let checkout: string;
const sessionStatus = new Map<number, string>();

const dir = (): string => join(checkout, ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(checkout, RUN), lane);

function runFile(status = "running"): void {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** The `.lanes` table: one row per lane, no live process (`-` pid). */
function table(lanes: readonly string[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  writeFileSync(join(dir(), `${RUN}.lanes`), head + lanes.map((l) => `${l}\t${laneDir(l)}\t.supervisor/requirements/${l}.md\t${RUN}-${l}\t-\t-\ts-${l}\tlaunched\t2026-12-08T17:04:05Z\t-\n`).join(""));
}

/** The coordinator's own launch (a parallel backlog start, playbook attribution) and its session, ended as `status`. */
function coordinator(status = "completed", reason = "result_success"): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210, flags: { limit: 43, parallel: 3 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, NOW).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', ?, ?)").run(COORD, status, checkout);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(checkout, RUN, COORD, `/loomwright:automate --backlog b --limit 43 --parallel 3`, NOW.toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

const deps = (over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => "/lw",
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => NOW,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

/** The queued wakes: each pending `automate_run` resume payload. */
function queuedWakes(): Record<string, unknown>[] {
  return store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' ORDER BY id")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>)
    .filter((r) => r.kind === "resume");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d180-held-merge-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  runFile();
  table(["L22", "L24"]);
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});


const L24_PR = "https://github.com/vikashruhilgit/loomwright/pull/1291";
const L22_PR = "https://github.com/vikashruhilgit/loomwright/pull/1295";
const QUESTION = "toolu_0157gfYg2ApuFTL4aQnrFpbS";
const at = (iso: string): Date => new Date(`2026-12-23T${iso}.000Z`);

type Lane = { readonly lane: string; readonly state: string; readonly pr: string | null; readonly questions?: readonly { id: string }[] };
/** The run's `lane-status --json`: per-PR mode, as the live run (`wave_mode: off`, no waves). */
const statusJson = (lanes: readonly Lane[]): string => JSON.stringify({ schema_version: 1, parent_run_id: RUN, run_status: "running", waves: [], wave_mode: "off", next_wave: null, lanes });

// The live lane states, as the lane watch read them (events 149709, 149748, 149754, 149787).
const asked: Lane = { lane: "L22", state: "awaiting_input", pr: L22_PR, questions: [{ id: QUESTION }] };
const answered: Lane = { lane: "L22", state: "running", pr: L22_PR };
const escalated: Lane = { lane: "L22", state: "escalated", pr: L22_PR };
const merged: Lane = { lane: "L24", state: "merged", pr: L24_PR };
const closedInLane: Lane = { lane: "L24", state: "awaiting_go", pr: L24_PR };

let install: string;
let lanes: readonly Lane[];
let fires: string[][];
/** `lane-status` answers `lanes`; `fire` answers as Loomwright 19.0.0's `_ar_records` does: an open question holds first. */
const run: ScriptRun = async (_script, args) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${statusJson(lanes)}\n`, stderr: "" };
  fires.push(args.slice(0));
  const open = lanes.find((l) => l.state === "awaiting_input" || (l.questions ?? []).length > 0);
  const pr = args[args.length - 1] ?? "";
  const out = open !== undefined ? `auto-resume: held — a question to the owner is open (${open.lane} ${open.questions?.[0]?.id ?? "question"})\n` : `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${pr} merged\n`;
  return { code: 0, stdout: out, stderr: "" };
};
const pass = (iso: string) => wakeCoordinators(store, deps({ run, installOf: () => install, envOf: () => ({ LOOMWRIGHT_HOST_MODE: "1" }), now: () => at(iso) }));

const wakeEvents = (): Record<string, unknown>[] =>
  store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(COORDINATOR_WAKE_EVENT).map((p) => JSON.parse(p) as Record<string, unknown>);
const kindCount = (kind: string): number => store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(kind) ?? 0;
const HELD_REASON = `L24's PR ${L24_PR} merged (held while a question to the owner was open)`;

beforeEach(() => {
  install = join(tmp, "lw-19.0.0");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), "#!/bin/bash\n");
  fires = [];
});

describe("a merge held for an owner question reaches the coordinator once the question clears (D180, live 2026-12-23)", () => {
  it("replays the live sequence: merge, held for L22's question, the question answered, a later lane event", async () => {
    const r = coordinator();
    // 11:30:47Z: L24's PR merged while L22's question is open. The resumer holds; nothing wakes, and nothing is spent.
    lanes = [asked, merged];
    expect(await pass("11:30:47")).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held_question: /) }]);
    expect(fires).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR]]);
    expect(queuedWakes()).toEqual([]);
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(false);
    expect(kindCount("coordinator_wake_held")).toBe(1);
    // 11:31:58Z: L24's own closeout ran (awaiting_go), L22 still asks: no fire while the question reads open.
    lanes = [asked, closedInLane];
    expect(await pass("11:31:58")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(fires).toHaveLength(1);
    // About 11:33Z the owner answers (#324). 11:34:01Z: L22 runs again. The last answer is retried no sooner than
    // FIRE_RETRY_MS after it, and no lane event wakes the coordinator yet.
    lanes = [answered, closedInLane];
    expect(await pass("11:34:01")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(fires).toHaveLength(1);
    // 11:35:55Z: L22 parks escalated. The kept merge is fired again (no question open now), the resumer resumes the
    // coordinator, and the one wake carries both events with their reasons.
    lanes = [escalated, closedInLane];
    expect(at("11:35:55").getTime() - NOW.getTime()).toBeGreaterThanOrEqual(FIRE_RETRY_MS);
    expect(await pass("11:35:55")).toMatchObject([{ woke: true, keys: ["state L22 escalated", "state L24 merged"] }]);
    expect(fires).toHaveLength(2);
    expect(fires[1]).toEqual(["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR]);
    expect(queuedWakes()).toHaveLength(1);
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L22 escalated", "state L24 merged"], via: "loomwright_auto_resume", reasons: ["L22 reads escalated", HELD_REASON] })]);
    // Exactly once: later passes fire nothing more for #1291 and queue no second wake.
    expect(await pass("11:36:10")).toMatchObject([{ woke: false, why: expect.stringMatching(/^(nothing_new|joined_queued)/) }]);
    expect(await pass("11:45:00")).toMatchObject([{ woke: false, why: expect.stringMatching(/^(nothing_new|joined_queued)/) }]);
    expect(fires).toHaveLength(2);
    expect(queuedWakes()).toHaveLength(1);
  });

  it("with no other lane event, the first pass after the hold clears and the retry wait passes fires again and wakes once", async () => {
    coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    lanes = [answered, closedInLane];
    expect(await pass("11:34:01")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(await pass("11:36:00")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L24 merged"], via: "loomwright_auto_resume", reasons: [HELD_REASON] })]);
    expect(await pass("11:42:00")).toMatchObject([{ woke: false }]);
    expect(fires).toHaveLength(2);
    expect(queuedWakes()).toHaveLength(1);
  });

  it("a lane event inside the retry wait wakes the coordinator, and the kept merge rides along on that wake, once", async () => {
    coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    lanes = [escalated, closedInLane];
    expect(await pass("11:32:30")).toMatchObject([{ woke: true, keys: ["state L22 escalated", "state L24 merged"] }]);
    expect(fires).toHaveLength(1);
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L22 escalated", "state L24 merged"], reasons: ["L22 reads escalated", HELD_REASON] })]);
    await pass("11:40:00");
    expect(fires).toHaveLength(1);
    expect(queuedWakes()).toHaveLength(1);
  });

  it("the resumer still reads the question open on the second fire: kept, recorded once, retried no sooner than FIRE_RETRY_MS", async () => {
    const r = coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    // The kernel's read shows no question; the resumer's own read still does, and it decides.
    lanes = [answered, closedInLane];
    const stillAsked: ScriptRun = async (sc, args, o) => (args[0] === "fire" ? (fires.push(args.slice(0)), { code: 0, stdout: `auto-resume: held — a question to the owner is open (L22 ${QUESTION})\n`, stderr: "" }) : run(sc, args, o));
    const passAsked = (iso: string) => wakeCoordinators(store, deps({ run: stillAsked, installOf: () => install, envOf: () => ({}), now: () => at(iso) }));
    expect(await passAsked("11:36:00")).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held_question: /) }]);
    expect(fires).toHaveLength(2);
    expect(await passAsked("11:38:00")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(fires).toHaveLength(2);
    expect(kindCount("coordinator_wake_held")).toBe(1);
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(false);
    expect(queuedWakes()).toEqual([]);
    // Once the resumer reads it clear, the next fire resumes and the merge wakes once.
    expect(await pass("11:41:00")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(fires).toHaveLength(3);
  });

  it("a held merge whose lane the coordinator already closed out is released, never fired again", async () => {
    coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    lanes = [answered, { lane: "L24", state: "removed", pr: L24_PR }];
    expect(await pass("11:40:00")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(fires).toHaveLength(1);
    expect(kindCount("coordinator_wake_held_released")).toBe(1);
    expect(queuedWakes()).toEqual([]);
  });

  it("a held merge whose lane drops out of one read is kept, not released, and still reaches exactly one wake", async () => {
    const r = coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    // L24 missing from the read (a transient drop, as D106 saw for a wave) is not proof its closeout ran.
    // No question reads open and the retry wait has passed, so the kept merge is fired again with its recorded PR, and
    // the resumer (which decides) resumes the coordinator.
    lanes = [answered];
    expect(await pass("11:36:00")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(kindCount("coordinator_wake_held_released")).toBe(0);
    expect(fires).toHaveLength(2);
    expect(fires[1]).toEqual(["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR]);
    // The reason's words come from this read, which names no PR for the absent L24.
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L24 merged"], via: "loomwright_auto_resume", reasons: [expect.stringMatching(/^L24's PR .* merged \(held while a question to the owner was open\)$/)] })]);
    // L24 is listed again: nothing more is fired or woken for #1291.
    lanes = [answered, closedInLane];
    expect(await pass("11:42:00")).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(kindCount("coordinator_wake_held_released")).toBe(0);
    expect(fires).toHaveLength(2);
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(true);
    expect(wakeEvents().filter((w) => (w.keys as string[]).includes("state L24 merged"))).toHaveLength(1);
    expect(queuedWakes()).toHaveLength(1);
  });

  it("a hold that hands the run to another resumer is still recorded as handled (D69 unchanged)", async () => {
    const r = coordinator();
    lanes = [answered, merged];
    const claimed: ScriptRun = async (sc, args, o) => (args[0] === "fire" ? (fires.push(args.slice(0)), { code: 0, stdout: "auto-resume: held — claimed by pid 59303 (wave_closed, since 2026-12-23T11:30:40Z)\n", stderr: "" }) : run(sc, args, o));
    await wakeCoordinators(store, deps({ run: claimed, installOf: () => install, envOf: () => ({}), now: () => at("11:30:47") }));
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(true);
    expect(kindCount("coordinator_wake_held")).toBe(0);
    await wakeCoordinators(store, deps({ run: claimed, installOf: () => install, envOf: () => ({}), now: () => at("11:40:00") }));
    expect(fires).toHaveLength(1);
  });

  it("the live row itself: a pre-D180 hold record (event 149711's shape) is carried, with L24's PR read from lane-status", async () => {
    const r = coordinator();
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)")
      .run("2026-12-23T11:30:47.582Z", COORDINATOR_WAKE_EVENT, COORD, JSON.stringify({ lane_run: r.id, parent_run_id: RUN, checkout, keys: ["state L24 merged"], deferred_to: "loomwright_auto_resume", lines: [`auto-resume: held — a question to the owner is open (L22 ${QUESTION})`] }));
    store
      .prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'coordinator_wake_cleared', 'kernel', ?, ?)")
      .run("2026-12-23T11:31:58.432Z", COORD, JSON.stringify({ lane_run: r.id, parent_run_id: RUN, keys: ["state L24 merged"] }));
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(false);
    lanes = [escalated, closedInLane];
    expect(await pass("11:57:24")).toMatchObject([{ woke: true, keys: ["state L22 escalated", "state L24 merged"] }]);
    expect(fires).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR]]);
    expect(wakeEvents().at(-1)).toMatchObject({ keys: ["state L22 escalated", "state L24 merged"], reasons: ["L22 reads escalated", HELD_REASON] });
  });

  it("reads each lane's unanswered questions from lane-status --json", () => {
    const d = parseWakeDoc(statusJson([asked, merged])) as WakeDoc;
    expect(d.lanes).toEqual([{ lane: "L22", state: "awaiting_input", pr: L22_PR, questions: 1 }, { lane: "L24", state: "merged", pr: L24_PR }]);
  });
});

// D181, the live follow-up (same run, 2026-12-23, after #582 was installed at about 13:33Z): the new kernel's first
// auto-resume scan ran `fire --trigger install` (pid 96750, claim since 13:34:03Z) while the lane watch fired the kept
// L24 merge again. The resumer answered `held — claimed by pid 96750 (install, …)` and the kernel recorded the merge as
// handed over (event 149897), releasing 149711's hold. But an `install` claim only ever relaunches lanes and is
// released in seconds: no coordinator stood behind it, and none was started.
describe("a claim held for a lane-only trigger hands the merge to no one (D181, live 2026-12-23 13:34Z)", () => {
  const INSTALL_CLAIM = "auto-resume: held — claimed by pid 96750 (install, since 2026-12-23T13:34:03Z)";

  it("replays the live sequence: the kept merge's fire meets the install scan's claim, and is retried, not spent", async () => {
    coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    lanes = [escalated, closedInLane];
    const fireOut = `${INSTALL_CLAIM}\n`;
    const racing: ScriptRun = async (sc, args, o) => (args[0] === "fire" ? (fires.push(args.slice(0)), { code: 0, stdout: fireOut, stderr: "" }) : run(sc, args, o));
    const passRacing = (iso: string) => wakeCoordinators(store, deps({ run: racing, installOf: () => install, envOf: () => ({}), now: () => at(iso) }));
    // 13:34:07Z: retried, nothing recorded as handled, the hold kept. L22's escalated park still wakes on its own and
    // carries the kept merge with it (the coordinator is woken anyway).
    const out = await passRacing("13:34:07");
    expect(out).toMatchObject([{ woke: true, keys: ["state L22 escalated", "state L24 merged"] }]);
    expect(wakeEvents().filter((e) => e.deferred_to !== undefined)).toEqual([]);
  });

  it("with no other lane event: the merge stays kept through the claim, and the next fire resumes the coordinator once", async () => {
    const r = coordinator();
    lanes = [asked, merged];
    await pass("11:30:47");
    // L22's own wake already went (as at 11:35:55Z), so only the kept merge is left for this read.
    lanes = [answered, closedInLane];
    let fireOut = `${INSTALL_CLAIM}\n`;
    const racing: ScriptRun = async (sc, args, o) => (args[0] === "fire" ? (fires.push(args.slice(0)), { code: 0, stdout: fireOut, stderr: "" }) : run(sc, args, o));
    const passRacing = (iso: string) => wakeCoordinators(store, deps({ run: racing, installOf: () => install, envOf: () => ({}), now: () => at(iso) }));
    expect(await passRacing("13:34:07")).toMatchObject([{ woke: false }]);
    expect(wakeEvents()).toEqual([]);
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(false);
    // D182: a claim hold writes nothing (no Progress line), so it is fired again on the next pass, not FIRE_RETRY_MS
    // later; still held, still kept.
    expect(await passRacing("13:34:22")).toMatchObject([{ woke: false }]);
    expect(fires).toHaveLength(3);
    // The claim is gone and the resumer resumes: one wake, with its reason.
    fireOut = `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${L24_PR} merged\n`;
    expect(await passRacing("13:34:37")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L24 merged"], via: "loomwright_auto_resume", reasons: [HELD_REASON] })]);
    expect(await passRacing("13:46:00")).toMatchObject([{ woke: false }]);
    expect(fires).toHaveLength(4);
  });

  it("the live rows themselves: 149711's hold and 149897's lane-only claim record still deliver L24's merge", async () => {
    const r = coordinator();
    const insert = (iso: string, kind: string, p: Record<string, unknown>): void => {
      store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(iso, kind, COORD, JSON.stringify({ lane_run: r.id, parent_run_id: RUN, ...p }));
    };
    insert("2026-12-23T11:30:47.582Z", COORDINATOR_WAKE_EVENT, { checkout, keys: ["state L24 merged"], deferred_to: "loomwright_auto_resume", lines: [`auto-resume: held — a question to the owner is open (L22 ${QUESTION})`] });
    insert("2026-12-23T11:31:58.432Z", "coordinator_wake_cleared", { keys: ["state L24 merged"] });
    insert("2026-12-23T13:34:07.702Z", COORDINATOR_WAKE_EVENT, { checkout, keys: ["state L24 merged"], deferred_to: "loomwright_auto_resume", lines: [INSTALL_CLAIM] });
    insert("2026-12-23T13:34:22.846Z", "coordinator_wake_cleared", { keys: ["state L24 merged"] });
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(false);
    lanes = [escalated, closedInLane];
    // L22's escalated park was woken for at 11:35:55Z (event 149789): only the kept merge is news now.
    insert("2026-12-23T11:35:55.565Z", COORDINATOR_WAKE_EVENT, { checkout, keys: ["state L22 escalated"], queue_id: 16078, joined: false, owner: "lane_watch", reasons: ["L22 reads escalated"] });
    expect(await pass("13:45:00")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(fires).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR]]);
    expect(wakeEvents().at(-1)).toMatchObject({ keys: ["state L24 merged"], reasons: [HELD_REASON] });
  });

  it("a claim for a trigger that can start a coordinator is still a hand-over (D69 unchanged)", () => {
    for (const t of ["wave_closed", "queue_added", "parallel_raised", "hold_released"]) expect(fireAnswer([`auto-resume: held — claimed by pid 7 (${t}, since 2026-12-23T13:34:03Z)`])).toBe("held");
    for (const t of ["install", "answer", "load_cleared", "checks_settled", "network_back"]) expect(fireAnswer([`auto-resume: held — claimed by pid 7 (${t}, since 2026-12-23T13:34:03Z)`])).toBeUndefined();
  });
});

// D182, the live case after #583 (same run, 2026-12-23, the owner's store read only; processes watched with ps): the
// kernel started at 14:55:36Z, so its own auto-resume scan (D67) and the lane watch run from the same due-work tick. At
// 15:26:11.99Z the scan ran `fire --trigger install` (pid 30060), and at 15:26:15.98Z, in the same pass after its
// lane-status read, the lane watch fired the kept L24 merge (`wave_closed --pr .../1291`). The install claim was still
// held, so D181 read a lane-only claim and retried no sooner than FIRE_RETRY_MS (5 minutes), the scan's own period.
// Every retry met the next scan: no event, no Progress line, no claim file, and L24 stayed `awaiting_go`.
describe("the kept merge's fire and the kernel's own scan, from the same tick (D182, live 2026-12-23 15:26Z)", () => {
  const SCAN_PID = 30060;
  // One resumer, as Loomwright 19.0.0 runs it: a scan's `install` fire holds the O_EXCL claim while it runs, and a
  // `wave_closed` fire that finds it held answers from `_ar_claim` (no Progress line). Otherwise `_ar_records` decides:
  // an open question holds, else the coordinator is resumed.
  let claim: { readonly pid: number; readonly trigger: string; readonly since: string } | null;
  let scans: number;
  const scanGate: { release?: () => void } = {};
  /** The running scan's release (read through a call, so the narrowing after `delete` does not stick). */
  const releaseOf = (): (() => void) | undefined => scanGate.release;
  const resumer: ScriptRun = async (sc, args, o) => {
    if (args[0] === "scan") {
      scans += 1;
      claim = { pid: SCAN_PID, trigger: "install", since: new Date(at("15:26:12").getTime()).toISOString().replace(/\.\d+Z$/, "Z") };
      await new Promise<void>((resolve) => {
        scanGate.release = resolve;
      });
      claim = null;
      return { code: 0, stdout: "auto-resume: held — nothing to resume (install)\nauto-resume: held — nothing to resume (answer)\n", stderr: "" };
    }
    if (args[0] === "fire" && claim !== null) {
      fires.push(args.slice(0));
      return { code: 0, stdout: `auto-resume: held — claimed by pid ${claim.pid} (${claim.trigger}, since ${claim.since})\n`, stderr: "" };
    }
    if (args[0] === "lane-status" || args[0] === "fire") return run(sc, args, o);
    return { code: 0, stdout: "", stderr: "" };
  };
  const env = (): NodeJS.ProcessEnv => ({ LOOMWRIGHT_HOST_MODE: "1" });
  /** One due-work tick at `now`, in the kernel's order: the lane watch's pass, then the auto-resume scan's (D67). */
  const tick = async (now: Date): Promise<Awaited<ReturnType<typeof wakeCoordinators>>> => {
    delete scanGate.release;
    const wake = wakeCoordinators(store, deps({ run: resumer, installOf: () => install, envOf: env, now: () => now }));
    const scan = autoResumePass(store, { run: resumer, now: () => now, activeInstall: () => install, envOf: env, killSwitchEngaged: () => false });
    const out = await wake;
    releaseOf()?.();
    await scan;
    return out;
  };
  const blocked = (): string[] => store.prepare<[], string>("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = 'coordinator_wake_held_blocked' ORDER BY id").pluck().all();

  beforeEach(() => {
    claim = null;
    scans = 0;
  });

  it("replays the whole chain: held for L22's question, the question answered, a kernel restart, the fire meets the scan, re-sent next pass, the coordinator told, once", async () => {
    const r = coordinator();
    // 11:30:47Z: L24's PR merged while L22 asks the owner. The resumer holds for the question: the merge is kept.
    lanes = [asked, merged];
    expect(await pass("11:30:47")).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held_question: /) }]);
    expect(kindCount("coordinator_wake_held")).toBe(1);
    // 11:31:58Z: L24's own closeout ran in the lane; L22 still asks. 11:34:01Z: the owner answered.
    lanes = [asked, closedInLane];
    await pass("11:31:58");
    lanes = [answered, closedInLane];
    await pass("11:34:01");
    // Every pass that did not deliver the kept merge says why, once per reason (never in silence).
    expect(blocked()).toEqual([
      `the fire for ${L24_PR} answered auto-resume: held — a question to the owner is open (L22 ${QUESTION})`,
      "a question to the owner reads open in lane-status",
      `the last fire for ${L24_PR} (auto-resume: held — a question to the owner is open (L22 ${QUESTION})) is retried after <time>`,
    ]);
    expect(queuedWakes()).toEqual([]);
    // 14:55:36Z: the kernel restarts (its memory is gone: a new Store on the same data dir). From then on each tick runs
    // the lane watch and, when due, the kernel's own scan, as the installed kernel does.
    const dataDir = store.dataDir;
    store.close();
    store = new Store({ dataDir });
    resetAutoResumeForTests(store);
    const t0 = at("14:55:36").getTime();
    const outcomes: Awaited<ReturnType<typeof wakeCoordinators>>[] = [];
    for (let k = 0; k <= 160; k++) outcomes.push(await tick(new Date(t0 + k * LANE_WATCH_MS)));
    // The first tick's fire met the scan's install claim (the live 15:26:15.98Z fire); the next pass fired again,
    // with no scan running, and the resumer resumed the coordinator: one wake, for L24 alone.
    expect(fires.slice(1, 3)).toEqual([
      ["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR],
      ["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L24_PR],
    ]);
    expect(outcomes[0]).toMatchObject([{ woke: false }]);
    expect(outcomes[1]).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(outcomes.filter((o) => o[0]?.woke === true)).toHaveLength(1);
    expect(fires).toHaveLength(3);
    expect(scans).toBeGreaterThan(5);
    expect(blocked().at(-1)).toBe(`the fire for ${L24_PR} answered auto-resume: held — claimed by pid (install, since <time>)`);
    // The coordinator is told: its wake names the merge and why it waited.
    const wake = wakeEvents().at(-1) as { keys: string[]; reasons: string[]; queue_id: number; via: string };
    expect(wake).toMatchObject({ keys: ["state L24 merged"], via: "loomwright_auto_resume" });
    expect(wake.reasons).toEqual([
      HELD_REASON,
    ]);
    expect(wakeReasonNote(store, wake.queue_id)).toContain("held while a question to the owner was open");
    expect(queuedWakes()).toHaveLength(1);
    expect(everWokenKeys(store, r.id).has("state L24 merged")).toBe(true);
  });

  it("a lane-only claim is retried on the next pass, not FIRE_RETRY_MS later, and the same claim reason is recorded once", async () => {
    coordinator();
    lanes = [answered, closedInLane];
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'coordinator_wake_held', 'kernel', ?, ?)").run("2026-12-23T11:30:47.582Z", COORD, JSON.stringify({ lane_run: openLaneRuns(store)[0]?.id, parent_run_id: RUN, checkout, keys: ["state L24 merged"], pr: L24_PR, lines: [`auto-resume: held — a question to the owner is open (L22 ${QUESTION})`] }));
    const passR = (iso: string) => wakeCoordinators(store, deps({ run: resumer, installOf: () => install, envOf: env, now: () => at(iso) }));
    claim = { pid: SCAN_PID, trigger: "install", since: "2026-12-23T15:26:12Z" };
    expect(await passR("15:26:15")).toMatchObject([{ woke: false }]);
    // The same claim on the next pass: fired again (a claim hold writes nothing), the same reason not recorded twice.
    expect(await passR(`15:26:${String(15 + LANE_WATCH_MS / 1000)}`)).toMatchObject([{ woke: false }]);
    claim = { pid: SCAN_PID + 1, trigger: "answer", since: "2026-12-23T15:26:28Z" };
    expect(await passR(`15:26:${String(15 + (2 * LANE_WATCH_MS) / 1000)}`)).toMatchObject([{ woke: false }]);
    expect(fires).toHaveLength(3);
    expect(blocked()).toEqual([
      `the fire for ${L24_PR} answered auto-resume: held — claimed by pid (install, since <time>)`,
      `the fire for ${L24_PR} answered auto-resume: held — claimed by pid (answer, since <time>)`,
    ]);
    claim = null;
    expect(await passR("15:27:00")).toMatchObject([{ woke: true, keys: ["state L24 merged"] }]);
    expect(blocked()).toHaveLength(2);
    expect(CLAIM_RETRY_MS).toBeLessThan(FIRE_RETRY_MS);
  });

  it("a fresh merge fired ahead of a kept one and held for the same open question records the question, not 'fired first'", async () => {
    coordinator();
    table(["L22", "L24", "L25"]);
    const L25_PR = "https://github.com/vikashruhilgit/loomwright/pull/1297";
    // L24's merge is kept from a hold for L22's open question; the question still reads open.
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'coordinator_wake_held', 'kernel', ?, ?)").run("2026-12-23T11:30:47.582Z", COORD, JSON.stringify({ lane_run: openLaneRuns(store)[0]?.id, parent_run_id: RUN, checkout, keys: ["state L24 merged"], pr: L24_PR, lines: [`auto-resume: held — a question to the owner is open (L22 ${QUESTION})`] }));
    // L25's PR merges now, a fresh key: it is fired first, and the resumer holds it for the same question.
    lanes = [asked, closedInLane, { lane: "L25", state: "merged", pr: L25_PR }];
    const passR = (iso: string) => wakeCoordinators(store, deps({ run: resumer, installOf: () => install, envOf: env, now: () => at(iso) }));
    expect(await passR("11:40:00")).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held_question: /) }]);
    expect(fires).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L25_PR]]);
    expect(blocked().at(-1)).toBe(`the fire for ${L25_PR} answered auto-resume: held — a question to the owner is open (L22 ${QUESTION})`);
    expect(blocked().some((w) => w.startsWith("another merge is fired first"))).toBe(false);
  });
});
