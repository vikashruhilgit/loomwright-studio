// The kernel half of proof.sh, run by vitest from kernel/test/ (copied there for the run): the real scripts, `ps` and
// signals. PROOF_PART `before` stops the lane; `after` is a new process on the same files.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vitest";
import { answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import { continueOneLane, stopOneLane } from "../src/loomwright/lane-page.js";
import { ownerStoppedIn, ownerStoppedNote } from "../src/loomwright/lane-owner-stop.js";
import { laneScriptOf, lanesRootOf, parentRunFileOf } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const root = process.env.PROOF_ROOT as string;
const RUN = process.env.PROOF_RUN as string;
const lw = process.env.PROOF_LW as string;
const planning = Number(process.env.PROOF_PHASE_PID);
const checkout = join(root, "primary");
const M = "lw-manager";
const T0 = "2026-12-25T00:00:00.000Z";
const CATALOG = { ok: true as const, version: "19.2.0", rows: parseCatalog("LP-CLARIFY\thuman-only\tAnswer|Skip\tp") };
const store = new Store({ dataDir: join(root, "data") });
const now = () => new Date();
const say = (what: string, v: unknown): void => console.log(`  ${what}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
const claudeStarts = (): number => readFileSync(join(root, "claude.calls"), "utf8").split("\n").filter((l) => l !== "").length;
const alive = (pid: number): boolean => spawnSync("kill", ["-0", String(pid)]).status === 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lanes = (): Record<string, string> => {
  const out = spawnSync("bash", [laneScriptOf(lw), "lane-status", parentRunFileOf(RUN), "--json"], { cwd: checkout, encoding: "utf8" }).stdout;
  const doc = JSON.parse(out.trim().split("\n").pop() as string) as { lanes: { lane: string; state: string; hold: { state: string; reason: string } | null }[] };
  return Object.fromEntries(doc.lanes.map((l) => [l.lane, `${l.state}${l.hold === null ? "" : ` (${l.hold.state}: ${l.hold.reason})`}`]));
};
const deps = { installOf: () => lw, now };
const wakeDeps = { ...deps, getSession: (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id) };
const envOf = () => ({ ...process.env });
const restart = (coord: number) => {
  const caller = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(M, checkout).lastInsertRowid);
  const a = answerRunQuestion(store, caller, { session_id: coord, answer: "Restart L1", citations: [{ file: `.supervisor/automate/${RUN}.md`, quote: "mode: safe | limit: 9" }] }, CATALOG, now());
  store.prepare("UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?").run(now().toISOString(), caller);
  return a;
};
const relaunch = () => {
  const r = spawnSync("bash", [laneScriptOf(lw), "lane-launch", join(lanesRootOf(checkout, RUN), "L1"), "--owner-command", "x", "--resume-run", `${RUN}-L1`], { cwd: checkout, encoding: "utf8" });
  return `exit ${String(r.status)}: ${r.stdout.trim().split("\n")[0]}`;
};
const coordOf = (): number => store.prepare<[], number>("SELECT coordinator_session FROM lane_runs").pluck().get() as number;
const stopL1 = () => stopOneLane(store, checkout, { parent_run_id: RUN, lane: "L1" }, deps);
const continueL1 = () => continueOneLane(store, checkout, { parent_run_id: RUN, lane: "L1" }, { ...deps, envOf });

it.runIf(process.env.PROOF_PART === "before")("before", { timeout: 200_000 }, async () => {
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(M, M);
  writeManagerSettings(store.dataDir, M);
  const ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0, T0).lastInsertRowid);
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws, T0);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, M, T0);
  setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, new Date(T0));
  const coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, started_at, ended_at) VALUES (?, 'completed', ?, ?, ?)").run(M, checkout, T0, now().toISOString()).lastInsertRowid);
  const payload = { agent: M, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", playbook: 5, playbook_version: 2, task: null, source_session: coord } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: coord }));
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(coord, JSON.stringify({ text: "L1 died. Do you want L1 restarted, or its item deferred or dropped?" }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, '/loomwright:automate --backlog b --parallel 3', ?)").run(checkout, RUN, coord, M, T0);

  say("lanes at the start", lanes());
  expect(alive(planning)).toBe(true);
  const stopped = await stopL1();
  say("the owner stops L1", stopped);
  expect(stopped).toMatchObject({ ok: true, outcome: { outcome: "stopped" }, hold: { held: true } });
  say("L1's planning session still runs", alive(planning));
  expect(alive(planning)).toBe(false);
  say("lanes", lanes());
  const woke = await wakeCoordinators(store, wakeDeps);
  say("the lane watch", woke);
  expect(woke).toMatchObject([{ woke: false, why: "nothing_new" }]);
  const refused = restart(coord);
  say("the Manager answers Restart L1", refused);
  expect(refused).toMatchObject({ ok: false, error: "owner_hold" });
  const starts = claudeStarts();
  const tried = relaunch();
  say("a coordinator tries the relaunch", tried);
  expect(tried).toMatch(/^exit 4: lane-launch: HELD/);
  expect(claudeStarts()).toBe(starts);
  say("claude started since the stop", claudeStarts() - starts);
});

it.runIf(process.env.PROOF_PART === "after")("after", { timeout: 200_000 }, async () => {
  const coord = coordOf();
  say("lanes", lanes());
  say("what a coordinator is told", ownerStoppedNote(ownerStoppedIn(store, checkout)) ?? "nothing");
  expect(ownerStoppedIn(store, checkout)).toMatchObject([{ lane: "L1" }]);
  expect(await wakeCoordinators(store, wakeDeps)).toMatchObject([{ woke: false }]);
  expect(restart(coord)).toMatchObject({ ok: false, error: "owner_hold" });
  say("the Manager's Restart L1 after the restart", "refused again");
  expect(relaunch()).toMatch(/^exit 4: /);

  // The owner's Continue while the coordinator works; a launch was refused meanwhile, so Loomwright's way back runs.
  store.prepare("UPDATE sessions SET status = 'running', ended_at = NULL WHERE id = ?").run(coord);
  let starts = claudeStarts();
  let went = await continueL1();
  await sleep(1500);
  say("Continue (a launch had been refused)", went);
  say("lanes", lanes());
  expect(went).toMatchObject({ ok: true, outcome: "started" });
  expect(lanes().L1).toBe("running");
  expect(claudeStarts()).toBe(starts + 1);

  // Stopped again, and continued with no launch tried in between: the kernel starts it.
  expect(await stopL1()).toMatchObject({ ok: true, outcome: { outcome: "stopped" }, hold: { held: true } });
  say("stopped again", lanes());
  starts = claudeStarts();
  went = await continueL1();
  await sleep(1500);
  say("Continue (the coordinator busy)", went);
  say("lanes", lanes());
  expect(lanes().L1).toBe("running");
  expect(claudeStarts()).toBe(starts + 1);

  // Another lane's death still wakes the coordinator, while L1 is stopped once more.
  expect(await stopL1()).toMatchObject({ ok: true, hold: { held: true } });
  store.prepare("UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?").run(now().toISOString(), coord);
  const table = readFileSync(join(checkout, ".supervisor", "automate", `${RUN}.lanes`), "utf8").split("\n").find((l) => l.startsWith("L2\t"))?.split("\t") ?? [];
  process.kill(Number(table[4]), "SIGTERM");
  await sleep(2000);
  say("L2's process ended by itself", lanes());
  const woke = await wakeCoordinators(store, wakeDeps);
  say("the lane watch", woke);
  expect(woke).toMatchObject([{ woke: true, keys: ["state L2 died"] }]);

  // Continue with the coordinator idle and nothing queued: it wakes the coordinator, and the hold is gone.
  store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
  went = await continueL1();
  say("Continue (the coordinator idle)", went);
  expect(went).toMatchObject({ ok: true, outcome: "queued" });
  expect(existsSync(join(checkout, ".supervisor", "automate", `${RUN}.L1.hold`))).toBe(false);
});
