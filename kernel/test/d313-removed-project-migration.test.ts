// D313, migration 62: a store from before it, where a removed project's id was given out again, and the guards that keep
// a later table or column from being left out. Never the SDK, a model, the network or the Keychain.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEPT_COLUMNS, isWorkspaceWrite } from "../src/console/workspaces.js";
import { projectBlock } from "../src/loomwright/removed-project.js";
import { PROJECT_ROWS } from "../src/store/migrations/062_removed_workspaces.js";
import { migrations } from "../src/store/migrations/index.js";
import { Store } from "../src/store/store.js";

const OLD = "2026-10-01T00:00:00.000Z";
const ADDED = "2026-11-01T00:00:00.000Z";
const LATER = "2026-12-01T00:00:00.000Z";

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-removed-project-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const before62 = (): Store => new Store({ dataDir, migrations: migrations.slice(0, 61) });
const save = (s: Store, id: number | null, path: string, at = ADDED): number =>
  Number(s.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (?, ?, 'o/r', ?, ?)").run(id, path, at, at).lastInsertRowid);
const manager = (s: Store, id: number, at: string): void => void s.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, 'mo', ?)").run(id, at);
const standing = (s: Store, id: number, at: string): void => void s.prepare("INSERT INTO standing_answers (workspace_id, kind, answer, set_at, set_by) VALUES (?, 'LP-SAVE', 'Save', ?, 'owner')").run(id, at);
const managed = (s: Store): number[] => s.prepare<[], number>("SELECT workspace_id FROM loomwright_project_crew ORDER BY workspace_id").pluck().all();

describe("a store from before migration 62", () => {
  it("takes back what a project got with a removed one's id, and leaves its own", () => {
    const v61 = before62();
    save(v61, 1, "/w/kept", OLD);
    manager(v61, 1, ADDED);
    save(v61, 2, "/w/took-an-id");
    manager(v61, 2, OLD);
    standing(v61, 2, OLD);
    standing(v61, 9, OLD);
    v61.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (2, 'automate', 'ask', ?, 'owner')").run(LATER);
    v61.close();

    const store = new Store({ dataDir });
    expect(managed(store)).toEqual([1, 10]);
    expect(store.prepare("SELECT workspace_id FROM standing_answers ORDER BY id").pluck().all()).toEqual([10, 9]);
    expect(store.prepare("SELECT workspace_id FROM loomwright_action_modes").pluck().all()).toEqual([2]);
    expect(store.prepare("SELECT id, path FROM saved_workspaces ORDER BY id").all()).toEqual([{ id: 1, path: "/w/kept" }, { id: 2, path: "/w/took-an-id" }]);
    // The next folder gets neither the removed project's id nor the one its rows moved to.
    expect(save(store, null, "/w/next")).toBe(11);
    store.close();
  });

  it("never gives out an id that only an event or a file still names", () => {
    const v61 = before62();
    save(v61, 1, "/w/a");
    v61.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'loomwright_manager_set', 'owner', ?)").run(OLD, JSON.stringify({ workspace_id: 5 }));
    v61.close();
    mkdirSync(join(dataDir, "loomwright-meta", "7.git"), { recursive: true });
    const store = new Store({ dataDir });
    expect(save(store, null, "/w/next")).toBe(8);
    store.close();
  });

  it("runs again as a no-op when its record is lost", () => {
    const first = new Store({ dataDir });
    save(first, 4, "/w/a");
    manager(first, 4, OLD);
    first.prepare("DELETE FROM schema_migrations WHERE version >= 62").run();
    first.close();
    const again = new Store({ dataDir });
    expect(managed(again)).toEqual([4]);
    expect(save(again, null, "/w/b")).toBe(5);
    again.close();
  });
});

describe("nothing of a project is left out", () => {
  it("every table with a workspace_id is one the migration moves, and a removed row keeps every column", () => {
    const store = new Store({ dataDir });
    const tables = store.prepare<[], string>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'workspace_id' WHERE m.type = 'table' ORDER BY m.name").pluck().all();
    expect(tables).toEqual(PROJECT_ROWS.map(([t]) => t).sort());
    const columns = (t: string): string[] => store.prepare<[string], string>("SELECT name FROM pragma_table_info(?)").pluck().all(t);
    expect(columns("saved_workspaces")).toEqual(KEPT_COLUMNS.split(", "));
    expect(columns("removed_workspaces")).toEqual([...columns("saved_workspaces"), "removed_at"]);
    store.close();
  });

  it("the owner's list is not a session's to change", () => {
    for (const path of ["/workspaces", "/workspaces/3/remove", "/workspaces/3/restore", "/workspaces/3/restore/"]) expect(isWorkspaceWrite("POST", path), path).toBe(true);
    expect(isWorkspaceWrite("GET", "/workspaces")).toBe(false);
    expect(isWorkspaceWrite("POST", "/workspaces/copies")).toBe(false);
  });
});

describe("a run of a removed project going on by itself (projectBlock)", () => {
  const mode = (s: Store, id: number, m: string): void => void s.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', ?, ?, 'owner')").run(id, m, OLD);
  const drop = (s: Store, id: number): void => {
    s.prepare("INSERT INTO removed_workspaces SELECT *, ? FROM saved_workspaces WHERE id = ?").run(LATER, id);
    s.prepare("DELETE FROM saved_workspaces WHERE id = ?").run(id);
  };

  it("a page's run stops with its project; a playbook's run keeps the folder's Manual mode, and else goes on", () => {
    const s = new Store({ dataDir });
    save(s, 3, "/w/auto");
    mode(s, 3, "auto");
    save(s, 4, "/w/manual");
    mode(s, 4, "manual");
    expect([projectBlock(s, "/w/auto", 3), projectBlock(s, "/w/auto"), projectBlock(s, "/w/manual", 4), projectBlock(s, "/w/manual")]).toEqual([undefined, undefined, "automate_mode_manual", "automate_mode_manual"]);
    drop(s, 3);
    drop(s, 4);
    expect([projectBlock(s, "/w/auto", 3), projectBlock(s, "/w/auto"), projectBlock(s, "/w/manual", 4), projectBlock(s, "/w/manual")]).toEqual(["project_removed", undefined, "project_removed", "automate_mode_manual"]);
    // Added again, the folder is a project of its own: its mode counts, and the old page run stays stopped.
    save(s, 5, "/w/manual");
    mode(s, 5, "ask");
    expect([projectBlock(s, "/w/manual", 4), projectBlock(s, "/w/manual")]).toEqual(["project_removed", undefined]);
    expect(projectBlock(s, "/w/never-saved")).toBeUndefined();
    s.close();
  });
});
