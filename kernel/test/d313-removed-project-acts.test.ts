// D313: what a second look at removed projects found. Undo onto another repo's folder, a removed project's live run, its
// held lanes and its waiting reports. Real temp git checkouts and stubbed scripts; never the SDK, a model or the network.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyStandingAnswers } from "../src/approvals/standing-answers.js";
import { getApproval, requestApproval } from "../src/approvals/store.js";
import { managerAutoMode } from "../src/approvals/provenance.js";
import { parseCatalog, runContextOf, answerRunQuestion } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { laneSlotsPass, slotHoldReason, LANE_SLOT_RELEASED_EVENT, writeLaneLimit } from "../src/automate/lane-slots.js";
import { removeSavedWorkspace, restoreSavedWorkspace, saveWorkspace } from "../src/console/workspaces.js";
import { projectBlock } from "../src/loomwright/removed-project.js";
import { singleDrainRefusal } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { offerManagerSetup, pageRunRefusal } from "../src/loomwright/project-crew.js";
import { readLoomwrightActionMode } from "../src/store/migrations/027_loomwright_cockpit.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import type { OwnerQuestion } from "../src/sessions/owner-question.js";
import type { PsRead, ScriptRun } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/store.js";

const T0 = new Date("2026-12-30T10:00:00.000Z");
const T1 = new Date("2026-12-30T10:05:00.000Z");
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const CATALOG: CatalogRead = { ok: true, version: "18.24.2", rows: parseCatalog("LP-SAVE-NOTE\thuman-only\tSave and exit|Discard\tx") };
let tmp: string;
let store: Store;
let home: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "redteam-"));
  home = join(tmp, "home");
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});
function checkout(name: string, repo: string | null): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", dir], { env: GIT_ENV });
  if (repo !== null) execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${repo}.git`], { env: GIT_ENV });
  return dir;
}
const save = (path: string, at = T0) => {
  const r = saveWorkspace(store, path, at, home);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.answer.workspace;
};
function agent(id: string): void {
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(id, id);
}
function permissions(id: number, manager: string): void {
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(id, T0.toISOString());
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(id, manager, T0.toISOString());
  store.prepare("INSERT INTO project_question_settings (workspace_id, allowed_kinds, set_at, auto_mode) VALUES (?, '[]', ?, 1)").run(id, T0.toISOString());
  store.prepare("INSERT INTO standing_answers (workspace_id, kind, answer, set_at, set_by) VALUES (?, 'LP-SAVE-NOTE', 'Save and exit', ?, 'owner')").run(id, T0.toISOString());
}
function runSession(dir: string, wsId: number, manager: string): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(manager, dir).lastInsertRowid);
  const payload = { agent: manager, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout: dir, repo: "o/r", workspace_id: wsId, backlog: "x" } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}

describe("Undo of a project that had no GitHub remote", () => {
  it("must be refused when the folder is another repo's checkout now", () => {
    agent("mo");
    const dir = checkout("app", null);
    const ws = save(dir);
    expect(ws.repo).toBeNull();
    permissions(ws.id, "mo");
    removeSavedWorkspace(store, ws.id, T1);
    rmSync(dir, { recursive: true });
    checkout("app", "stranger/other");
    const back = restoreSavedWorkspace(store, ws.id, home);
    expect(back?.ok).toBe(false);
  });
  it("must be refused when its repo is only a second remote now", () => {
    agent("mo");
    const dir = checkout("app", "o/app");
    const ws = save(dir);
    permissions(ws.id, "mo");
    removeSavedWorkspace(store, ws.id, T1);
    rmSync(dir, { recursive: true });
    checkout("app", "stranger/other");
    execFileSync("git", ["-C", dir, "remote", "add", "upstream", "https://github.com/o/app.git"], { env: GIT_ENV });
    const back = restoreSavedWorkspace(store, ws.id, home);
    expect(back?.ok).toBe(false);
  });
});

describe("a live run of a removed project, folder added again", () => {
  it("its card must not be answered by the new project's standing answer or Manager", () => {
    agent("mo");
    agent("new");
    const dir = checkout("app", "o/app");
    const old = save(dir);
    permissions(old.id, "mo");
    const run = runSession(old.path, old.id, "mo");
    removeSavedWorkspace(store, old.id, T1);
    const again = save(dir, T1);
    permissions(again.id, "new");
    const q: OwnerQuestion = { question: "Save it?", header: "LP-SAVE-NOTE", multiSelect: false, options: ["Save and exit", "Discard"].map((label) => ({ label, description: "" })) };
    const card = requestApproval(store, { agent: "mo", sessionId: run, action: questionAction([q]), payload: questionPayload([q]), source: "rail" }, T1).id;
    const answered = applyStandingAnswers(store, T1, CATALOG);
    expect(getApproval(store, card)?.status).toBe("pending");
  });
});

describe("a lane the kernel holds for a slot, its project removed", () => {
  it("must not be started by the kernel while the project is removed", async () => {
    agent("mo");
    const dir = checkout("app", "o/app");
    const ws = save(dir);
    permissions(ws.id, "mo");
    const RUN = "automate-2026-12-30-1";
    const install = join(tmp, "install");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-hold.sh"), "#!/bin/bash\n");
    mkdirSync(join(ws.path, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(ws.path, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN}\n\n## Status: running\n\n## Run Config\n- parallel: 3\n`);
    const lane = join(`${ws.path}-lanes`, RUN, "L2");
    mkdirSync(lane, { recursive: true });
    writeFileSync(join(ws.path, ".supervisor", "automate", `${RUN}.lanes`), `#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\nL2\t${lane}\ta.md\t${RUN}-L2\t-\t-\t-\theld_for_load\t-\t-\n`);
    const coord = runSession(ws.path, ws.id, "mo");
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(coord);
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mo', 'x', ?)").run(ws.path, RUN, coord, T0.toISOString());
    writeLaneLimit(store, 1, T0);
    const calls: string[][] = [];
    const run: ScriptRun = async (_script, args) => {
      calls.push([...args]);
      if (args[0] === "hold-json") return { code: 0, stdout: JSON.stringify({ run: null, lanes: { L2: { state: "held", by: "owner", since: "2026-12-30T09:59:00Z", reason: slotHoldReason(1, 1) } } }), stderr: "" };
      return { code: 0, stdout: "automate-hold: releasing — L2 — owner\nautomate-hold: released — L2\n", stderr: "" };
    };
    const ps: PsRead = () => undefined;
    removeSavedWorkspace(store, ws.id, T1);
    expect(projectBlock(store, ws.path, ws.id)).toBe("project_removed");
    await laneSlotsPass(store, { run, ps, now: () => T1, installOf: () => install, envOf: () => ({}) });
    expect(calls.some((c) => c[0] === "release")).toBe(false);
  });
});

describe("the Manager offer", () => {
  it("doesn't name a removed project's Manager", () => {
    agent("mo");
    const a = save(checkout("a", "o/a"));
    permissions(a.id, "mo");
    removeSavedWorkspace(store, a.id, T1);
    const b = save(checkout("b", "o/b"), T1);
    expect(offerManagerSetup(store, b.id, T1)).toBe(true);
    expect(String(store.prepare("SELECT payload_json FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get())).not.toMatch(/\bmo\b/);
    expect(pageRunRefusal(store, a.id, "mo", a.path)).toBeDefined();
  });
});

describe("an exclusive run still going from before the folder was removed and added again", () => {
  it("holds back a second one in the same folder", () => {
    const dir = checkout("app", "o/app");
    const old = save(dir);
    store.prepare("INSERT INTO loomwright_action_runs (workspace_id, action, started_by, mode_at_start, status, started_at) VALUES (?, 'automate', 'owner', 'auto', 'running', ?)").run(old.id, T0.toISOString());
    removeSavedWorkspace(store, old.id, T1);
    const again = save(dir, T1);
    const target = { workspace: again, contract: { commands: [{ name: "automate", effect: "outward", effect_by: "contract", exclusive: true, subcommands: [], scripts: [], scripts_by: "contract", approval_steps: [] }], actions: [], setup: null } } as unknown as CockpitTarget;
    const deps = { store, readRunState: () => ({ ok: true, runs: [], lock: { held: false }, unreadable: [] }) } as unknown as CockpitActionDeps;
    expect(singleDrainRefusal(deps, target)).toMatchObject({ error: "run_live" });
  });
});
