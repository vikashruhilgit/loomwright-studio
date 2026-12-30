// D313: a removed project keeps what it had, and hands it to no other. The id half: `saved_workspaces.id` was given out
// again after a removal, so a folder added later took over the removed project's Manager, automatic answers, standing
// answers and requirement chats. Real temp git checkouts; never the SDK, a model, the network or the Keychain.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { managerAutoMode, isProjectManager } from "../src/approvals/provenance.js";
import { liveStandingAnswer } from "../src/approvals/standing-answers.js";
import { questionSettings } from "../src/automate/question-routing.js";
import { workspacesPartWith } from "../src/console/workspaces.js";
import type { SavedWorkspace } from "../src/console/workspaces.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { pageRunRefusal, projectManager } from "../src/loomwright/project-crew.js";
import { LOOMWRIGHT_SCHEDULES_FILE, readReportSchedule, setReportSchedule } from "../src/loomwright/reports.js";
import { readLoomwrightActionMode } from "../src/store/migrations/027_loomwright_cockpit.js";
import { Store } from "../src/store/store.js";

const T1 = new Date("2026-11-11T09:00:00.000Z");
const T2 = new Date("2026-11-11T10:00:00.000Z");
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-removed-project-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function checkout(name: string, repo = `o/${name}`): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", dir], { env: GIT_ENV });
  execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${repo}.git`], { env: GIT_ENV });
  return dir;
}

const part = workspacesPartWith({ homeDir: () => join(tmp, "home") });
async function call(path: string, init: { id?: number; body?: unknown; at?: Date } = {}): Promise<ContributedRouteResponse> {
  const route = part.routes.find((r) => r.method === "POST" && r.path === path);
  if (route === undefined) throw new Error(`no route ${path}`);
  return route.handler({ params: init.id === undefined ? {} : { id: String(init.id) }, query: {}, body: init.body, store, now: () => init.at ?? T1 } as ContributedRouteRequest);
}
const add = async (path: string, at = T1): Promise<SavedWorkspace> => {
  const res = await call("/workspaces", { body: { path }, at });
  expect(res.status).toBe(200);
  return (res.body as { workspace: SavedWorkspace }).workspace;
};
const remove = async (id: number): Promise<void> => expect(await call("/workspaces/:id/remove", { id, at: T2 })).toEqual({ status: 200, body: { removed: id } });

/** Everything a project can have, by its id. */
function furnish(ws: SavedWorkspace, s: Store = store, at = T1.toISOString()): void {
  s.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws.id, at);
  s.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, status) VALUES (?, 'janitor', 'pinned', '18.3.0', ?, 'ok')").run(ws.id, at);
  s.prepare("INSERT INTO loomwright_action_runs (workspace_id, action, started_by, mode_at_start, status, started_at) VALUES (?, 'automate', 'owner', 'auto', 'done', ?)").run(ws.id, at);
  s.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, 'mo', ?)").run(ws.id, at);
  s.prepare("INSERT INTO project_question_settings (workspace_id, allowed_kinds, set_at, auto_mode) VALUES (?, '[]', ?, 1)").run(ws.id, at);
  s.prepare("INSERT INTO standing_answers (workspace_id, kind, answer, set_at, set_by) VALUES (?, 'LP-SAVE', 'Save', ?, 'owner')").run(ws.id, at);
  s.prepare("INSERT INTO requirement_threads (workspace_id, title, brainstorm, snapshot_json, status, created_at, updated_at) VALUES (?, 'Chat', 0, '{}', 'open', ?, ?)").run(ws.id, at, at);
  s.prepare("INSERT INTO doing_asks (workspace_id, digest, model, status, started_at, deadline_at) VALUES (?, 'd', 'm', 'done', ?, ?)").run(ws.id, at, at);
}
const TABLES = ["loomwright_action_modes", "loomwright_report_results", "loomwright_action_runs", "loomwright_project_crew", "project_question_settings", "standing_answers", "requirement_threads", "doing_asks"];
const owned = (id: number, s: Store = store): Record<string, number> => Object.fromEntries(TABLES.map((t) => [t, s.prepare<[number], number>(`SELECT count(*) FROM ${t} WHERE workspace_id = ?`).pluck().get(id) as number]));
const each = (n: number): Record<string, number> => Object.fromEntries(TABLES.map((t) => [t, n]));

describe("a folder added after a project was removed", () => {
  it("inherits nothing: not the Manager, the modes, the automatic or standing answers, the chats or the asks", async () => {
    const old = await add(checkout("old"));
    furnish(old);
    store.prepare("UPDATE saved_workspaces SET help_hold_minutes = 9 WHERE id = ?").run(old.id);
    await remove(old.id);
    const later = await add(checkout("later"), T2);
    expect(later.id).toBeGreaterThan(old.id);
    expect(owned(later.id)).toEqual(each(0));
    expect(projectManager(store, later.id)).toBeUndefined();
    expect(questionSettings(store, later.id)).toBeUndefined();
    expect(liveStandingAnswer(store, later.id, null, "LP-SAVE")).toBeUndefined();
    expect(readLoomwrightActionMode(store, later.id, "automate")).toBe("manual");
    expect(store.prepare("SELECT help_hold_minutes FROM saved_workspaces WHERE id = ?").pluck().get(later.id)).toBeNull();
  });

  it("starts anew when it is the removed project's own folder, added again and not undone", async () => {
    const dir = checkout("old");
    const old = await add(dir);
    furnish(old);
    await remove(old.id);
    const again = await add(dir, T2);
    expect(again.id).not.toBe(old.id);
    expect(owned(again.id)).toEqual(each(0));
  });
});

describe("while a project is removed", () => {
  it("nothing of it acts: its Manager is no project's Manager, answers nothing by itself and starts no run of it", async () => {
    const dir = checkout("old");
    const old = await add(dir);
    furnish(old);
    expect([isProjectManager(store, "mo"), managerAutoMode(store, "mo")]).toEqual([true, true]);
    await remove(old.id);
    expect([isProjectManager(store, "mo"), managerAutoMode(store, "mo")]).toEqual([false, false]);
    expect(pageRunRefusal(store, old.id, "mo", old.path)).toMatch(/^workspace_not_saved/);
  });
});

describe("Undo", () => {
  it("brings the project back with everything it had, under its own id", async () => {
    const old = await add(checkout("old"));
    furnish(old);
    setReportSchedule(store.dataDir, old, 30, T1);
    const before = store.prepare("SELECT * FROM saved_workspaces WHERE id = ?").get(old.id);
    await remove(old.id);
    const other = await add(checkout("other"), T2);
    expect(await call("/workspaces/:id/restore", { id: old.id, at: T2 })).toEqual({ status: 200, body: { workspace: old, note: null } });
    expect(store.prepare("SELECT * FROM saved_workspaces WHERE id = ?").get(old.id)).toEqual(before);
    expect(owned(old.id)).toEqual(each(1));
    expect(readReportSchedule(store.dataDir, old), LOOMWRIGHT_SCHEDULES_FILE).toMatchObject({ interval_minutes: 30 });
    expect([isProjectManager(store, "mo"), managerAutoMode(store, "mo")]).toEqual([true, true]);
    // Undone once: there is nothing left to bring back, and the next folder still gets an id of its own.
    expect((await call("/workspaces/:id/restore", { id: old.id })).status).toBe(404);
    expect((await add(checkout("third"), T2)).id).toBeGreaterThan(other.id);
  });

  it("brings back a folder that has moved since, as missing", async () => {
    const dir = checkout("old");
    const old = await add(dir);
    await remove(old.id);
    rmSync(dir, { recursive: true });
    expect(await call("/workspaces/:id/restore", { id: old.id })).toEqual({ status: 200, body: { workspace: { ...old, state: "missing" }, note: null } });
  });

  it("is refused when the folder was added again, or is another repo's now, and changes nothing", async () => {
    const dir = checkout("old");
    const old = await add(dir);
    furnish(old);
    await remove(old.id);
    execFileSync("git", ["-C", dir, "remote", "set-url", "origin", "https://github.com/o/else.git"], { env: GIT_ENV });
    expect(await call("/workspaces/:id/restore", { id: old.id })).toMatchObject({ status: 400, body: { error: "folder_changed" } });
    execFileSync("git", ["-C", dir, "remote", "set-url", "origin", "https://github.com/o/old.git"], { env: GIT_ENV });
    const again = await add(dir, T2);
    expect(await call("/workspaces/:id/restore", { id: old.id })).toMatchObject({ status: 400, body: { error: "already_saved" } });
    expect(owned(again.id)).toEqual(each(0));
    expect(store.prepare("SELECT count(*) FROM removed_workspaces").pluck().get()).toBe(1);
  });

  it("answers 404 for an id that was never removed", async () => {
    const live = await add(checkout("live"));
    for (const id of [live.id, 99, 0, -1]) expect((await call("/workspaces/:id/restore", { id })).status, String(id)).toBe(404);
  });
});
