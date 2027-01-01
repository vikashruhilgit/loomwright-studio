import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DB_FILENAME,
  LOCK_PID_FILENAME,
  Store,
  StoreIntegrityError,
  StoreLockedError,
  StoreSchemaTooNewError,
  migrations,
  resolveDataDir,
} from "../src/store/index.js";
import type { Migration } from "../src/store/index.js";
import { APPEND_ONLY_OBJECTS, checkAfterMigrating, checkBeforeMigrating } from "../src/store/integrity.js";
import { LOCK_RETRIES, LOCK_RETRY_MAX_MS, LOCK_RETRY_MIN_MS, acquireStoreLock } from "../src/store/lock.js";
import { initial } from "../src/store/migrations/001_initial.js";
import { KNOWN_PROVIDER_IDS, capKeysProviderId } from "../src/store/migrations/009_cap_keys_provider_id.js";
import { playbookJobs } from "../src/store/migrations/023_playbook_jobs.js";
import { savedWorkspaces } from "../src/store/migrations/024_saved_workspaces.js";
import { playbookTargetRepo } from "../src/store/migrations/025_playbook_target_repo.js";
import { authProviderRejection } from "../src/store/migrations/026_auth_provider_rejection.js";
import { LOOMWRIGHT_REPORT_REASON_MAX, loomwrightCockpit, readLoomwrightActionMode } from "../src/store/migrations/027_loomwright_cockpit.js";
import { loomwrightModeReset } from "../src/store/migrations/028_loomwright_mode_reset.js";
import { playbookPrClaim } from "../src/store/migrations/037_playbook_pr_claim.js";
import { messagingGateway } from "../src/store/migrations/038_messaging_gateway.js";
import { approvalOwnerHold } from "../src/store/migrations/039_approval_owner_hold.js";
import { questionCapRemoved } from "../src/store/migrations/040_question_cap_removed.js";
import { standingAnswers } from "../src/store/migrations/041_standing_answers.js";
import { BudgetAdmission } from "../src/budget/index.js";
import { availableProviderIds } from "../src/auth/index.js";

const KERNEL_DIR = fileURLToPath(new URL("..", import.meta.url));
// The real lock module, imported by the lock child under --experimental-strip-types.
const LOCK_MODULE_URL = pathToFileURL(join(KERNEL_DIR, "src", "store", "lock.ts")).href;

const PHASE1_TABLES = [
  "budget",
  "cap_state",
  "events",
  "schema_migrations",
  "sessions",
  "tasks",
  "wakeups",
  "work_steps",
];

/**
 * Migration 13's tables' columns, in declared order (Design decision 1), then
 * the ones migration 17 adds at the end (`playbooks.mode` / `mode_set_by`,
 * `playbook_runs.item_ref` / `item_revision`) and migration 21's
 * (`playbooks.merge_requirement` / `merge_requirement_set_by`) and migration 23's
 * (`playbooks.jobs_json`) and migration 25's (`playbooks.target_repo`): the default list's columns.
 */
const PLAYBOOKS_COLUMNS = [
  "id",
  "slug",
  "name",
  "owning_agent",
  "intent",
  "status",
  "version",
  "dedupe_key_spec",
  "dedupe_key_set_by",
  "priority",
  "priority_set_by",
  "model",
  "model_set_by",
  "effort",
  "effort_set_by",
  "token_limit_per_day",
  "token_limit_set_by",
  "api_key_fallback_json",
  "api_key_fallback_set_by",
  "created_at",
  "updated_at",
  "mode",
  "mode_set_by",
  "merge_requirement",
  "merge_requirement_set_by",
  "jobs_json",
  "target_repo",
  "archived_at",
  "pr_claim",
  "pr_claim_set_by",
];
const PLAYBOOK_VERSIONS_COLUMNS = ["playbook", "version", "snapshot_json", "created_at"];
const PLAYBOOK_RUNS_COLUMNS = [
  "id",
  "playbook",
  "version",
  "kind",
  "status",
  "session_id",
  "dedupe_key",
  "result_json",
  "tokens",
  "started_at",
  "ended_at",
  "item_ref",
  "item_revision",
];

let tmp: string;
const stores: Store[] = [];
const children: ChildProcess[] = [];

function open(options: { dataDir?: string; migrations?: readonly Migration[] } = {}): Store {
  const store = new Store({ dataDir: tmp, ...options });
  stores.push(store);
  return store;
}

/** A read-only inspection connection on studio.db, outside the Store. */
function inspect<T>(dataDir: string, fn: (db: Database.Database) => T): T {
  const db = new Database(join(dataDir, DB_FILENAME), { readonly: true, fileMustExist: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

const TABLES_SQL =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name";

function tableNames(src: Store | Database.Database): string[] {
  return src instanceof Store
    ? src.prepare<[], string>(TABLES_SQL).pluck().all()
    : src.prepare<[], string>(TABLES_SQL).pluck().all();
}

function columns(store: Store, table: string): string[] {
  return store.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
}

/** Every row of every table but `schema_migrations`, by table, each value rendered with its storage class by quote(). */
function rows(db: Database.Database, tables: readonly string[]): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of tables) {
    const cols = db.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
    out[table] = db.prepare(`SELECT ${cols.map((c) => `quote(${c})`).join(", ")} FROM ${table} ORDER BY rowid`).raw().all();
  }
  return out;
}

/** The stored schema of every object, and the `schema_migrations` records. */
function schema(db: Database.Database): { objects: unknown[]; versions: unknown[] } {
  return {
    objects: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all(),
    versions: db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all(),
  };
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-store-"));
});

afterEach(async () => {
  for (const s of stores.splice(0)) s.close();
  for (const c of children.splice(0)) {
    if (c.exitCode === null && c.signalCode === null) {
      const exited = new Promise((r) => c.once("exit", r));
      c.kill("SIGKILL");
      await exited;
    }
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe("resolveDataDir", () => {
  it("defaults to ~/.loomwright-studio", () => {
    expect(resolveDataDir({}, "/home/u")).toBe(join("/home/u", ".loomwright-studio"));
  });

  it("honours STUDIO_DATA_DIR", () => {
    expect(resolveDataDir({ STUDIO_DATA_DIR: "/srv/studio" }, "/home/u")).toBe("/srv/studio");
  });

  it("ignores an empty STUDIO_DATA_DIR", () => {
    expect(resolveDataDir({ STUDIO_DATA_DIR: "" }, "/home/u")).toBe(
      join("/home/u", ".loomwright-studio"),
    );
  });
});

describe("Store: open", () => {
  it("creates a not-yet-existing data dir with mode 0700", () => {
    const dataDir = join(tmp, "nested", "studio");
    expect(existsSync(dataDir)).toBe(false);
    open({ dataDir });
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
    expect(existsSync(join(dataDir, DB_FILENAME))).toBe(true);
  });

  it("tightens an existing data dir to 0700", () => {
    const dataDir = join(tmp, "loose");
    mkdirSync(dataDir);
    chmodSync(dataDir, 0o755);
    open({ dataDir });
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });

  it("uses WAL and foreign_keys=ON", () => {
    const store = open();
    expect(store.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(store.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("persists data across close and reopen", () => {
    const a = open();
    a.prepare("INSERT INTO tasks (title, state) VALUES (?, ?)").run("write me", "open");
    a.close();

    const b = open();
    const row = b.prepare<[], { title: string; state: string }>("SELECT title, state FROM tasks").get();
    expect(row).toEqual({ title: "write me", state: "open" });
    expect(b.pragma("foreign_keys", { simple: true })).toBe(1);
  });
});

describe("Store.transaction", () => {
  it("commits nothing when the function throws", () => {
    const store = open();
    expect(() =>
      store.transaction(() => {
        store.prepare("INSERT INTO tasks (title, state) VALUES ('a', 'open')").run();
        store.prepare("INSERT INTO work_steps (key, status) VALUES ('k1', 'started')").run();
        throw new Error("crash mid-transaction");
      }),
    ).toThrow("crash mid-transaction");

    expect(store.prepare("SELECT count(*) FROM tasks").pluck().get()).toBe(0);
    expect(store.prepare("SELECT count(*) FROM work_steps").pluck().get()).toBe(0);
  });

  it("commits and returns the value when the function returns", () => {
    const store = open();
    const id = store.transaction(
      () => store.prepare("INSERT INTO tasks (title, state) VALUES ('a', 'open')").run().lastInsertRowid,
    );
    expect(store.prepare("SELECT id FROM tasks").pluck().get()).toBe(Number(id));
  });
});

describe("migrations", () => {
  it("has versions strictly increasing and contiguous from 1", () => {
    expect(migrations.map((m) => m.version)).toEqual(migrations.map((_, i) => i + 1));
    expect(migrations[0]?.version).toBe(1);
  });

  it("migration 1 creates exactly the phase-1 tables", () => {
    const store = open({ migrations: [initial] });
    expect(tableNames(store)).toEqual(PHASE1_TABLES);
    for (const later of ["agents", "playbooks", "triggers", "approvals", "hooks_installed", "connectors"]) {
      expect(tableNames(store)).not.toContain(later);
    }
    expect(store.appliedMigrations().map((m) => [m.version, m.name])).toEqual([[1, "initial"]]);
  });

  it("the default list adds auth_providers (migration 2), sessions.loomwright_path (migration 3), sessions.leader_started_at (migration 4), sessions.kill_incomplete_at (migration 5), the budget/cap_state details (migration 6), event_queue and the work_steps details (migration 7), the events explicit-id guard (migration 8), the cap keys on the provider id (migration 9), session_groups (migration 10), the phase 2 tables triggers, notifications, approvals and loomwright_contract_seen (migration 11), brain_messages (migration 12), the playbooks tables playbooks, playbook_versions, playbook_runs with sessions.playbook / playbook_version, approvals.playbook and event_queue.priority (migration 13) and the agents table with brain_messages.from_agent / depth / reply_to / workspace (migration 14) and sessions.cwd (migration 15) and session_output (migration 16) and the phase 6 tables connectors and draft_outputs with playbooks.mode / mode_set_by and playbook_runs.item_ref / item_revision (migration 17) and connectors.permissions_source / permissions_declared_at (migration 18) and connectors.method / app_slug / installation_id (migration 19) and the phase 8 tables repo_policies, pr_tracks and mcp_connections (migration 20) and playbooks.merge_requirement / merge_requirement_set_by (migration 21) and the thread tables (migration 22) and playbooks.jobs_json (migration 23) and saved_workspaces (migration 24) and playbooks.target_repo (migration 25) and auth_providers.rejected_at / rejected_fingerprint (migration 26) and the three loomwright cockpit tables (migration 27)", () => {
    const store = open();
    expect(tableNames(store)).toEqual(
      [
        ...PHASE1_TABLES,
        "auth_providers",
        "event_queue",
        "session_groups",
        "triggers",
        "notifications",
        "approvals",
        "loomwright_contract_seen",
        "brain_messages",
        "playbooks",
        "playbook_versions",
        "playbook_runs",
        "agents",
        "session_output",
        "connectors",
        "draft_outputs",
        "repo_policies",
        "pr_tracks",
        "mcp_connections",
        "brain_threads",
        "brain_message_threads",
        "saved_workspaces",
        "loomwright_report_results",
        "loomwright_action_modes",
        "loomwright_action_runs",
        "automate_run_order",
        "loomwright_project_crew",
        "project_question_settings",
        "lane_runs",
        "lane_usage",
        "lane_log_reads",
        "lane_sessions",
        "gateway_channels",
        "gateway_messages",
        "gateway_nonces",
        "gateway_drafts",
        "gateway_inbound",
        "standing_answers",
        "requirement_threads",
        "requirement_turns",
        "card_checks",
        "card_help_holds",
        "doing_asks",
        "poll_watches",
        "removed_workspaces",
        "session_live_usage",
        "token_limit_allowances",
        "token_limit_answers",
        "token_limit_choices",
        "token_limit_notices",
        "token_limit_stops",
        "yahoo_drafts",
        "frame_filed",
        "frame_folders",
        "frame_makes",
        "frame_projects",
        "requirement_relays",
        "usage_alerts",
        "email_drafts",
        "wright_access",
        "browser_tasks",
        "browser_steps",
      ].sort(),
    );
    for (const later of ["hooks_installed"]) {
      expect(tableNames(store)).not.toContain(later);
    }
    expect(store.appliedMigrations().map((m) => [m.version, m.name])).toEqual([
      [1, "initial"],
      [2, "auth_providers"],
      [3, "session_loomwright_path"],
      [4, "session_leader_started_at"],
      [5, "session_kill_incomplete_at"],
      [6, "budget_cap_details"],
      [7, "event_loop"],
      [8, "events_explicit_id_guard"],
      [9, "cap_keys_provider_id"],
      [10, "session_groups"],
      [11, "phase_2_tables"],
      [12, "brain_messages"],
      [13, "playbooks"],
      [14, "agents"],
      [15, "session_cwd"],
      [16, "session_output"],
      [17, "phase_6_foundation"],
      [18, "connector_permissions_source"],
      [19, "connector_app"],
      [20, "phase_8_foundation"],
      [21, "playbook_merge_requirement"],
      [22, "thread_continuity"],
      [23, "playbook_jobs"],
      [24, "saved_workspaces"],
      [25, "playbook_target_repo"],
      [26, "auth_provider_rejection"],
      [27, "loomwright_cockpit"],
      [28, "loomwright_mode_reset"],
      [29, "archive"],
      [30, "automate_run_queue"],
      [31, "project_crew"],
      [32, "project_question_settings"],
      [33, "lane_runs"],
      [34, "events_read_index"],
      [35, "compact_playbook_misses"],
      [36, "question_auto_mode"],
      [37, "playbook_pr_claim"],
      [38, "messaging_gateway"],
      [39, "approval_owner_hold"],
      [40, "question_cap_removed"],
      [41, "standing_answers"],
      [42, "events_by_kind_index"],
      [43, "automate_run_step_session_index"],
      [44, "requirement_threads"],
      [45, "session_start_reason"],
      [46, "usage_alerts"],
      [47, "connector_previous_app"],
      [48, "connector_app_public"],
      [49, "card_checks"],
      [50, "card_help_holds"],
      [51, "requirement_thread_drafts"],
      [52, "mcp_account_address"],
      [53, "email_drafts"],
      [54, "wright_access"],
      [55, "session_owner_pid"],
      [56, "mcp_connection_slot"],
      [57, "browser_tasks"],
      [58, "browser_task_choices"],
      [59, "browser_task_asked"],
      [60, "mcp_former_address"],
      [61, "doing_asks"],
      [62, "removed_workspaces"],
      [63, "token_limits"],
      [64, "poll_watches"],
      [65, "yahoo_drafts"],
      [66, "frame_library"],
      [67, "frame_makes"],
    ]);
    expect(columns(store, "auth_providers")).toEqual(["id", "account", "token_created_at", "updated_at", "rejected_at", "rejected_fingerprint"]);
    expect(columns(store, "session_groups")).toEqual([
      "session_id",
      "pgid",
      "leader_command",
      "leader_started_at",
      "first_seen",
      "kill_incomplete_at",
      "resolved_at",
      "resolution",
    ]);
    expect(columns(store, "sessions").slice(-10)).toEqual([
      "loomwright_path",
      "leader_started_at",
      "kill_incomplete_at",
      "playbook",
      "playbook_version",
      "cwd",
      // lq8 (D60): the provider each session ran on.
      "auth_provider",
      // D160: why the kernel started it.
      "start_reason",
      "start_detail_json",
      "owner_pid",
    ]);
    expect(columns(store, "budget").slice(-1)).toEqual(["thinking_tokens"]);
    expect(columns(store, "cap_state").slice(-5)).toEqual([
      "utilization",
      "unified_windows_json",
      "reset_source",
      "notified_resets_at",
      "warned_resets_at",
    ]);
    expect(columns(store, "event_queue")).toEqual([
      "id",
      "kind",
      "payload_json",
      "source_ref",
      "status",
      "not_before",
      "attempts",
      "last_error",
      "task_id",
      "session_id",
      "enqueued_at",
      "done_at",
      "priority",
    ]);
    expect(columns(store, "work_steps").slice(-2)).toEqual(["failure_reason", "rerunnable"]);
    expect(columns(store, "triggers")).toEqual([
      "id",
      "owning_agent",
      "playbook",
      "kind",
      "spec_json",
      "action",
      "action_payload",
      "created_by",
      "enabled",
      "enabled_changed_by",
      "enabled_changed_at",
      "next_fire_at",
      "last_fired_at",
      "last_result",
      "created_at",
    ]);
    expect(columns(store, "notifications")).toEqual([
      "id",
      "source",
      "title",
      "body",
      "deep_link",
      "created_at",
      "delivery_status",
      "delivery_detail",
      "delivered_at",
    ]);
    expect(columns(store, "approvals")).toEqual([
      "id",
      "requesting_agent",
      "requesting_session",
      "action",
      "payload_json",
      "requested_at",
      "status",
      "decision",
      "decided_by",
      "decided_at",
      "playbook",
      "owner_hold_at",
    ]);
    expect(columns(store, "loomwright_contract_seen")).toEqual([
      "id",
      "install_path",
      "plugin_version",
      "contract_schema_version",
      "contract_json",
      "first_seen_at",
    ]);
    expect(columns(store, "playbooks")).toEqual(PLAYBOOKS_COLUMNS);
    expect(columns(store, "playbook_versions")).toEqual(PLAYBOOK_VERSIONS_COLUMNS);
    expect(columns(store, "playbook_runs")).toEqual(PLAYBOOK_RUNS_COLUMNS);
  });

  it("gives sessions, work_steps and cap_state their required columns", () => {
    const store = open();
    expect(columns(store, "sessions")).toEqual(
      expect.arrayContaining(["pgid", "auth_account", "sdk_session_id", "status", "model"]),
    );
    expect(columns(store, "work_steps")).toEqual(
      expect.arrayContaining(["key", "status", "result_json", "created_at", "updated_at"]),
    );
    expect(columns(store, "cap_state")).toEqual(
      expect.arrayContaining(["account", "rate_limit_type", "status", "resets_at", "updated_at"]),
    );
    expect(columns(store, "wakeups")).toEqual(
      expect.arrayContaining(["id", "due_at", "reason", "status", "fired_at"]),
    );
  });

  it("enforces work_steps.key UNIQUE and the status CHECK", () => {
    const store = open();
    const insert = store.prepare("INSERT INTO work_steps (key, status) VALUES (?, ?)");
    insert.run("k", "started");
    expect(() => insert.run("k", "done")).toThrow(/UNIQUE/);
    expect(() => insert.run("k2", "bogus")).toThrow(/CHECK/);
    for (const status of ["started", "done", "failed"]) insert.run(`s-${status}`, status);
  });

  it("counts input + output + cache-write tokens in budget, not cache reads (D26)", () => {
    const store = open();
    store
      .prepare(
        "INSERT INTO budget (day, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens) VALUES ('2026-10-01', 'm', 10, 20, 30, 1000)",
      )
      .run();
    expect(store.prepare("SELECT counted_tokens FROM budget").pluck().get()).toBe(60);
  });

  it("reopening is a no-op", () => {
    const a = open();
    const before = a.appliedMigrations();
    a.close();
    const b = open();
    expect(b.appliedMigrations()).toEqual(before);
  });

  it("applies only pending migrations, in ascending order", () => {
    const order: number[] = [];
    const m = (version: number): Migration => ({
      version,
      name: `m${version}`,
      up: (db) => {
        order.push(version);
        db.exec(`CREATE TABLE t${version} (x)`);
      },
    });
    open({ migrations: [m(1)] }).close();
    open({ migrations: [m(1), m(2), m(3)] });
    expect(order).toEqual([1, 2, 3]);
  });

  it("refuses a list that is not strictly increasing", () => {
    const m = (version: number): Migration => ({ version, name: `m${version}`, up: "SELECT 1" });
    expect(() => new Store({ dataDir: tmp, migrations: [m(2), m(1)] })).toThrow(/strictly increasing/);
  });

  it("refuses a gapped list or one not starting at 1, before touching the database", () => {
    const m = (version: number): Migration => ({
      version,
      name: `m${version}`,
      up: `CREATE TABLE t${version} (x)`,
    });
    expect(() => new Store({ dataDir: tmp, migrations: [m(1), m(3)] })).toThrow(/contiguous from 1/);
    inspect(tmp, (db) => expect(tableNames(db)).toEqual([]));
    expect(() => new Store({ dataDir: tmp, migrations: [m(2), m(3)] })).toThrow(/contiguous from 1/);
    inspect(tmp, (db) => expect(tableNames(db)).toEqual([]));
    // Each refused open released its lock.
    open({ migrations: [m(1)] }).close();
  });

  it("a migration that throws leaves no table and no schema_migrations row", () => {
    const failing: Migration[] = [
      { version: 1, name: "ok", up: "CREATE TABLE first_ok (x)" },
      {
        version: 2,
        name: "boom",
        up: (db) => {
          db.exec("CREATE TABLE partial (x)");
          throw new Error("migration 2 failed");
        },
      },
    ];
    expect(() => new Store({ dataDir: tmp, migrations: failing })).toThrow("migration 2 failed");

    inspect(tmp, (db) => {
      expect(tableNames(db)).toEqual(["first_ok", "schema_migrations"]);
      expect(db.prepare("SELECT version FROM schema_migrations").pluck().all()).toEqual([1]);
    });

    // The failed open released its lock: the next open succeeds.
    open({ migrations: [failing[0] as Migration] }).close();
  });

  it("a failing first migration leaves the database with no tables at all", () => {
    const failing: Migration[] = [
      {
        version: 1,
        name: "boom",
        up: (db) => {
          db.exec("CREATE TABLE partial (x)");
          throw new Error("migration 1 failed");
        },
      },
    ];
    expect(() => new Store({ dataDir: tmp, migrations: failing })).toThrow("migration 1 failed");
    inspect(tmp, (db) => expect(tableNames(db)).toEqual([]));
  });
});

describe("events (append-only audit log)", () => {
  function seed(store: Store): { id: number; kind: string; payload_json: string } {
    store.prepare("INSERT INTO events (kind, payload_json) VALUES ('task.created', '{\"a\":1}')").run();
    return store
      .prepare<[], { id: number; kind: string; payload_json: string }>(
        "SELECT id, kind, payload_json FROM events",
      )
      .get() as { id: number; kind: string; payload_json: string };
  }

  it("defines BEFORE UPDATE and BEFORE DELETE triggers", () => {
    const store = open();
    const triggers = store
      .prepare<[], string>("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'events'")
      .pluck()
      .all()
      .join("\n");
    expect(triggers).toMatch(/BEFORE UPDATE ON events/);
    expect(triggers).toMatch(/BEFORE DELETE ON events/);
  });

  it("rejects UPDATE and leaves the row unchanged", () => {
    const store = open();
    const row = seed(store);
    expect(() => store.prepare("UPDATE events SET kind = 'tampered'").run()).toThrow(/append-only/);
    expect(store.prepare("SELECT id, kind, payload_json FROM events").get()).toEqual(row);
  });

  it("rejects DELETE and leaves the row unchanged", () => {
    const store = open();
    const row = seed(store);
    expect(() => store.prepare("DELETE FROM events").run()).toThrow(/append-only/);
    expect(store.prepare("SELECT id, kind, payload_json FROM events").get()).toEqual(row);
  });

  it("rejects INSERT OR REPLACE over an existing row", () => {
    const store = open();
    const row = seed(store);
    expect(() =>
      store.prepare("INSERT OR REPLACE INTO events (id, kind) VALUES (?, 'tampered')").run(row.id),
    ).toThrow(/append-only/);
    expect(store.prepare("SELECT id, kind, payload_json FROM events").get()).toEqual(row);
  });

  it("rejects an upsert over an existing row", () => {
    const store = open();
    const row = seed(store);
    expect(() =>
      store
        .prepare("INSERT INTO events (id, kind) VALUES (?, 'tampered') ON CONFLICT(id) DO UPDATE SET kind = 'tampered'")
        .run(row.id),
    ).toThrow(/append-only/);
    expect(store.prepare("SELECT id, kind, payload_json FROM events").get()).toEqual(row);
  });

  // In a BEFORE INSERT trigger SQLite reports an auto-assigned id as NEW.id = -1,
  // so a stored -1 (or 0) row would make every later auto-id append look like a replace.
  it.each([-1, 0])("rejects an explicit id of %i and still accepts auto-id appends after it", (id) => {
    const store = open();
    expect(() => store.prepare("INSERT INTO events (id, kind) VALUES (?, 'x')").run(id)).toThrow(/CHECK/);
    expect(() =>
      store.prepare("INSERT OR REPLACE INTO events (id, kind) VALUES (?, 'x')").run(id),
    ).toThrow(/CHECK/);
    expect(store.prepare("SELECT count(*) FROM events").pluck().get()).toBe(0);
    seed(store);
    store.prepare("INSERT INTO events (id, kind) VALUES (NULL, 'explicit-null')").run();
    const ids = store.prepare<[], number>("SELECT id FROM events ORDER BY id").pluck().all();
    expect(ids).toEqual([1, 2]);
  });

  it("allows appends", () => {
    const store = open();
    seed(store);
    seed(store);
    expect(store.prepare("SELECT count(*) FROM events").pluck().get()).toBe(2);
  });

  it("refuses any explicit positive id, up to max-int, so ids follow append order", () => {
    const store = open();
    seed(store);
    const insert = store.prepare("INSERT INTO events (id, kind) VALUES (?, 'explicit')");
    // BigInt: a JS Number rounds 2^63 - 1 up to 2^63, out of int64 range, and
    // would fail with a datatype error for the wrong reason. 2 is a free id
    // just above the last one, so only the explicit-id guard can refuse it.
    for (const id of [9223372036854775807n, 1000n, 2n]) {
      expect(() => insert.run(id)).toThrow(/append-only/);
    }
    expect(() =>
      store.prepare("INSERT INTO events (id, kind) VALUES (9223372036854775807, 'literal')").run(),
    ).toThrow(/append-only/);

    for (const kind of ["a", "b", "c"]) store.prepare("INSERT INTO events (kind) VALUES (?)").run(kind);
    store.prepare("INSERT INTO events (id, kind) VALUES (NULL, 'd')").run();
    expect(store.prepare("SELECT kind FROM events ORDER BY id").pluck().all()).toEqual([
      "task.created",
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(store.prepare("SELECT id FROM events ORDER BY id").pluck().all()).toEqual([1, 2, 3, 4, 5]);
  });

  it("migration 8 leaves every existing events row byte-for-byte unchanged", () => {
    const v7 = open({ migrations: migrations.slice(0, 7) });
    v7.prepare("INSERT INTO events (kind) VALUES ('first')").run();
    v7.prepare(
      "INSERT INTO events (at, kind, actor, task_id, session_id, payload_json) VALUES ('2026-01-01T00:00:00.000Z', 'second', 'wright', 7, 9, '{\"x\":\"\u00e9\"}')",
    ).run();
    v7.prepare("INSERT INTO events (kind, payload_json) VALUES ('third', NULL)").run();
    // quote() renders each value with its storage class, so equal output means equal bytes.
    const ROWS =
      "SELECT quote(id), quote(at), quote(kind), quote(actor), quote(task_id), quote(session_id), quote(payload_json) FROM events ORDER BY id";
    const before = v7.prepare(ROWS).raw().all();
    expect(before).toHaveLength(3);
    v7.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    expect(store.prepare(ROWS).raw().all()).toEqual(before);
  });
});

describe("migration 35: deletes nothing (events is append-only)", () => {
  const V34 = migrations.slice(0, 34);

  it("keeps every repeated miss and every other event, and the delete guard is never dropped", () => {
    const v34 = open({ migrations: V34 });
    const miss = (at: string, payload: Record<string, unknown>): void => {
      v34.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'trigger_missed', 'kernel', ?)").run(at, JSON.stringify(payload));
    };
    miss("2026-10-01T00:00:00.000Z", { trigger_id: 1, reason: "playbook_not_enabled", playbook_status: "draft" });
    miss("2026-10-02T00:00:00.000Z", { trigger_id: 1, reason: "playbook_not_enabled", playbook_status: "draft" });
    miss("2026-10-05T00:00:00.000Z", { trigger_id: 1, reason: "source_error", error: "client_error" });
    v34.prepare("INSERT INTO events (kind) VALUES ('kill_switch_engaged')").run();
    const guard = v34.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_no_delete'").pluck().get();
    const before = v34.prepare("SELECT id, kind, payload_json FROM events ORDER BY id").all();
    v34.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(store.prepare("SELECT id, kind, payload_json FROM events ORDER BY id").all()).toEqual(before);
    expect(store.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_no_delete'").pluck().get()).toBe(guard);
    expect(() => store.prepare("DELETE FROM events").run()).toThrow(/append-only/);
  });
});

describe("migration 9: cap keys on the provider id", () => {
  const V8 = migrations.slice(0, 8);
  const CAP_ROWS =
    "SELECT account, rate_limit_type, status, resets_at, reset_source, notified_resets_at, warned_resets_at FROM cap_state ORDER BY account, rate_limit_type";
  const WAKEUPS = "SELECT id, due_at, reason, status, fired_at FROM wakeups ORDER BY id";

  function v8(seed: (store: Store) => void): void {
    const store = open({ migrations: V8 });
    seed(store);
    store.close();
  }

  function provider(store: Store, id: string, account: string): void {
    store.prepare("INSERT INTO auth_providers (id, account) VALUES (?, ?)").run(id, account);
  }

  function cap(store: Store, account: string, type: string, status: string, resetsAt: string | null, notified: string | null = null): void {
    store
      .prepare(
        "INSERT INTO cap_state (account, rate_limit_type, status, resets_at, reset_source, notified_resets_at) VALUES (?, ?, ?, ?, 'event', ?)",
      )
      .run(account, type, status, resetsAt, notified);
  }

  it("moves a label-keyed park and its pending wake-up to the provider id; fired wake-ups and every events row stay", () => {
    const RESET = "2026-10-02T16:20:00.000Z";
    v8((store) => {
      provider(store, "subscription-token", "owner@example.test");
      cap(store, "owner@example.test", "five_hour", "rejected", RESET, RESET);
      // A key no provider labels (the label's fallback, the id itself): untouched.
      cap(store, "subscription-token", "seven_day", "allowed", null);
      store.prepare("INSERT INTO wakeups (due_at, reason, status, fired_at) VALUES ('2026-10-01T10:00:00.000Z', 'cap_reset:owner@example.test', 'fired', '2026-10-01T10:00:01.000Z')").run();
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES (?, 'cap_reset:owner@example.test', 'pending')").run(RESET);
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES (?, 'cap_recheck:owner@example.test', 'pending')").run(RESET);
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES (?, 'unrelated', 'pending')").run(RESET);
      store.prepare("INSERT INTO events (kind, payload_json) VALUES ('cap_rejected', '{\"account\":\"owner@example.test\"}')").run();
      store.prepare("INSERT INTO sessions (agent, status, auth_account) VALUES ('wright', 'completed', 'owner@example.test')").run();
    });
    const EVENTS =
      "SELECT quote(id), quote(at), quote(kind), quote(actor), quote(task_id), quote(session_id), quote(payload_json) FROM events ORDER BY id";
    const before = inspect(tmp, (db) => db.prepare(EVENTS).raw().all());

    const store = open();
    expect(store.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    expect(store.prepare(CAP_ROWS).all()).toEqual([
      { account: "subscription-token", rate_limit_type: "five_hour", status: "rejected", resets_at: RESET, reset_source: "event", notified_resets_at: RESET, warned_resets_at: null },
      { account: "subscription-token", rate_limit_type: "seven_day", status: "allowed", resets_at: null, reset_source: "event", notified_resets_at: null, warned_resets_at: null },
    ]);
    expect(store.prepare(WAKEUPS).all()).toEqual([
      { id: 1, due_at: "2026-10-01T10:00:00.000Z", reason: "cap_reset:owner@example.test", status: "fired", fired_at: "2026-10-01T10:00:01.000Z" },
      { id: 2, due_at: RESET, reason: "cap_reset:subscription-token", status: "pending", fired_at: null },
      { id: 3, due_at: RESET, reason: "cap_recheck:subscription-token", status: "pending", fired_at: null },
      { id: 4, due_at: RESET, reason: "unrelated", status: "pending", fired_at: null },
    ]);
    expect(store.prepare(EVENTS).raw().all()).toEqual(before);
    expect(store.prepare("SELECT auth_account FROM sessions").pluck().all()).toEqual(["owner@example.test"]);

    // The moved park still refuses admission under the provider id.
    const gate = new BudgetAdmission(
      { store, authProvider: { id: "subscription-token", account: "owner@example.test" } },
      { now: () => new Date("2026-10-02T12:00:00.000Z") },
    );
    expect(gate.check({ kind: "start", agent: "wright", account: "owner@example.test", provider: "subscription-token", task: null })).toEqual({
      admitted: false,
      reason: "cap_parked",
      retryAt: RESET,
    });
  });

  /** Admission's answer for `provider` at 12:00 on the reset day. */
  function admit(store: Store, provider: string): unknown {
    const gate = new BudgetAdmission({ store, authProvider: { id: provider, account: "any" } }, { now: () => new Date("2026-10-02T12:00:00.000Z") });
    return gate.check({ kind: "start", agent: "wright", account: "any", provider, task: null });
  }

  /** Run migration 9's `up` again on the closed store's database, as the integrity check's re-run does. */
  function rerun9(): void {
    const db = new Database(join(tmp, DB_FILENAME));
    try {
      db.transaction(() => (capKeysProviderId.up as (d: Database.Database) => void)(db))();
    } finally {
      db.close();
    }
  }

  const PARKED = { admitted: false, reason: "cap_parked", retryAt: "2026-10-02T16:00:00.000Z" };

  it("copies a label equal to another provider's id (it has a row) to the label's providers and keeps it: both stay parked", () => {
    v8((store) => {
      provider(store, "api-key", "api-key");
      provider(store, "subscription-token", "api-key");
      cap(store, "api-key", "five_hour", "rejected", "2026-10-02T16:00:00.000Z");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T16:00:00.000Z', 'cap_reset:api-key', 'pending')").run();
    });
    const store = open();
    expect(store.prepare("SELECT account, rate_limit_type, status, resets_at FROM cap_state ORDER BY account").all()).toEqual([
      { account: "api-key", rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-02T16:00:00.000Z" },
      { account: "subscription-token", rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-02T16:00:00.000Z" },
    ]);
    expect(store.prepare("SELECT reason FROM wakeups WHERE status = 'pending' ORDER BY id").pluck().all()).toEqual([
      "cap_reset:api-key",
      "cap_reset:subscription-token",
    ]);
    // The reviewer's reproduction: subscription-token parked under the label before the upgrade.
    expect(admit(store, "subscription-token")).toEqual(PARKED);
    expect(admit(store, "api-key")).toEqual(PARKED);
  });

  it("copies and keeps a label equal to a known provider id that has no auth_providers row: that provider keeps its park", () => {
    expect(KNOWN_PROVIDER_IDS).toEqual(["api-key", "subscription-token"]);
    v8((store) => {
      // No api-key row: its label falls back to its id, so 'api-key' rows may be its own.
      provider(store, "subscription-token", "api-key");
      cap(store, "api-key", "five_hour", "rejected", "2026-10-02T16:00:00.000Z");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T16:00:00.000Z', 'cap_recheck:api-key', 'pending')").run();
    });
    const store = open();
    expect(store.prepare("SELECT account, status FROM cap_state ORDER BY account").all()).toEqual([
      { account: "api-key", status: "rejected" },
      { account: "subscription-token", status: "rejected" },
    ]);
    expect(store.prepare("SELECT reason FROM wakeups WHERE status = 'pending' ORDER BY id").pluck().all()).toEqual([
      "cap_recheck:api-key",
      "cap_recheck:subscription-token",
    ]);
    expect(admit(store, "api-key")).toEqual(PARKED);
    expect(admit(store, "subscription-token")).toEqual(PARKED);
  });

  it("KNOWN_PROVIDER_IDS covers every provider id this build registers", async () => {
    // lq8: `cli-login` (D60) is registered after migration 9 ran, so no cap row was ever keyed by its label: nothing to move.
    expect(KNOWN_PROVIDER_IDS).toEqual(expect.arrayContaining((await availableProviderIds()).filter((id) => id !== "cli-login")));
  });

  it("a re-run is safe: a moved label finds nothing, a kept label is copied again without duplicates or lifting a later park", () => {
    v8((store) => {
      provider(store, "subscription-token", "api-key");
      cap(store, "api-key", "five_hour", "rejected", "2026-10-02T16:00:00.000Z");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T16:00:00.000Z', 'cap_reset:api-key', 'pending')").run();
      provider(store, "p", "owner@example.test");
      cap(store, "owner@example.test", "seven_day", "rejected", "2026-10-03T00:00:00.000Z");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-03T00:00:00.000Z', 'cap_recheck:owner@example.test', 'pending')").run();
    });
    open().close();
    const ROWS = "SELECT account, rate_limit_type, status, resets_at FROM cap_state ORDER BY account, rate_limit_type";
    const PENDING = "SELECT id, reason, due_at FROM wakeups WHERE status = 'pending' ORDER BY id";
    const after = inspect(tmp, (db) => ({ cap: db.prepare(ROWS).all(), wakeups: db.prepare(PENDING).all() }));
    expect(after.wakeups).toEqual([
      { id: 1, reason: "cap_reset:api-key", due_at: "2026-10-02T16:00:00.000Z" },
      { id: 2, reason: "cap_recheck:p", due_at: "2026-10-03T00:00:00.000Z" },
      { id: 3, reason: "cap_reset:subscription-token", due_at: "2026-10-02T16:00:00.000Z" },
    ]);
    rerun9();
    expect(inspect(tmp, (db) => ({ cap: db.prepare(ROWS).all(), wakeups: db.prepare(PENDING).all() }))).toEqual(after);

    // The kernel extends subscription-token's park; a re-run never shortens it.
    const later = new Database(join(tmp, DB_FILENAME));
    later.prepare("UPDATE cap_state SET resets_at = '2026-10-02T18:00:00.000Z' WHERE account = 'subscription-token'").run();
    later.close();
    rerun9();
    const store = open();
    expect(store.prepare("SELECT resets_at FROM cap_state WHERE account = 'subscription-token'").pluck().get()).toBe("2026-10-02T18:00:00.000Z");
    expect(store.prepare(PENDING).all()).toEqual(after.wakeups);
  });

  it("leaves a session-scheduled wake-up (it has a wakeup_scheduled audit event) with a cap_* label reason as it is", () => {
    v8((store) => {
      provider(store, "subscription-token", "owner@example.test");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T16:00:00.000Z', 'cap_reset:owner@example.test', 'pending')").run();
      store.prepare("INSERT INTO events (kind, payload_json) VALUES ('wakeup_scheduled', json_object('wakeup_id', 1))").run();
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T16:00:00.000Z', 'cap_reset:owner@example.test', 'pending')").run();
    });
    const store = open();
    expect(store.prepare("SELECT id, reason FROM wakeups ORDER BY id").all()).toEqual([
      { id: 1, reason: "cap_reset:owner@example.test" },
      { id: 2, reason: "cap_reset:subscription-token" },
    ]);
  });

  it("merges into an existing id row conservatively, and copies a label shared by several providers to each", () => {
    v8((store) => {
      provider(store, "p", "L");
      // rejected vs rejected: the later reset wins.
      cap(store, "L", "five_hour", "rejected", "2026-10-02T17:00:00.000Z");
      cap(store, "p", "five_hour", "rejected", "2026-10-02T16:00:00.000Z");
      // rejected beats non-rejected, whichever side holds it.
      cap(store, "L", "seven_day", "allowed", "2026-10-09T00:00:00.000Z");
      cap(store, "p", "seven_day", "rejected", "2026-10-03T00:00:00.000Z");
      cap(store, "L", "opus", "rejected", "2026-10-03T00:00:00.000Z");
      cap(store, "p", "opus", "allowed", null);
      // NULL (unknown) counts as latest, whichever side holds it.
      cap(store, "L", "overage", "rejected", null);
      cap(store, "p", "overage", "rejected", "2026-10-02T18:00:00.000Z");
      cap(store, "L", "unknown", "rejected", "2026-10-02T19:00:00.000Z");
      cap(store, "p", "unknown", "rejected", null);
      // One label, two providers: copied to each (fail closed).
      provider(store, "q1", "shared");
      provider(store, "q2", "shared");
      cap(store, "shared", "five_hour", "rejected", "2026-10-02T15:00:00.000Z");
      store.prepare("INSERT INTO wakeups (due_at, reason, status) VALUES ('2026-10-02T15:00:00.000Z', 'cap_reset:shared', 'pending')").run();
    });
    const store = open();
    expect(store.prepare("SELECT account, rate_limit_type, status, resets_at FROM cap_state ORDER BY account, rate_limit_type").all()).toEqual([
      { account: "p", rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-02T17:00:00.000Z" },
      { account: "p", rate_limit_type: "opus", status: "rejected", resets_at: "2026-10-03T00:00:00.000Z" },
      { account: "p", rate_limit_type: "overage", status: "rejected", resets_at: null },
      { account: "p", rate_limit_type: "seven_day", status: "rejected", resets_at: "2026-10-03T00:00:00.000Z" },
      { account: "p", rate_limit_type: "unknown", status: "rejected", resets_at: null },
      { account: "q1", rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-02T15:00:00.000Z" },
      { account: "q2", rate_limit_type: "five_hour", status: "rejected", resets_at: "2026-10-02T15:00:00.000Z" },
    ]);
    expect(store.prepare("SELECT reason FROM wakeups WHERE status = 'pending' ORDER BY reason").pluck().all()).toEqual([
      "cap_reset:q1",
      "cap_reset:q2",
    ]);
  });

  it("a database already at version 9 reopens unchanged", () => {
    const first = open();
    first.prepare("INSERT INTO auth_providers (id, account) VALUES ('subscription-token', 'owner@example.test')").run();
    cap(first, "subscription-token", "five_hour", "rejected", "2026-10-02T16:20:00.000Z");
    first.close();
    const store = open();
    expect(store.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    expect(store.prepare("SELECT account, status FROM cap_state").all()).toEqual([{ account: "subscription-token", status: "rejected" }]);
  });
});

describe("migration 11: the phase 2 tables", () => {
  const V10 = migrations.slice(0, 10);
  // The upgrade this describe pins is to 12: migration 13 ALTERs sessions,
  // approvals and event_queue (stored text and row shape), and its own
  // upgrade test below covers that step.
  const V12 = migrations.slice(0, 12);
  const PHASE2_TABLES = ["triggers", "notifications", "approvals", "loomwright_contract_seen"];

  /** A v10 store with a row in every phase 1 table. */
  function seedV10(): void {
    const store = open({ migrations: V10 });
    store.prepare("INSERT INTO tasks (title, state, dedupe_key) VALUES ('t', 'open', 'd')").run();
    store
      .prepare(
        "INSERT INTO sessions (agent, task_id, status, pgid, auth_account, loomwright_path, leader_started_at) VALUES ('wright', 1, 'completed', 4242, 'subscription-token', '/lw', '2026-10-01T00:00:00.000Z')",
      )
      .run();
    store.prepare("INSERT INTO events (kind, actor, task_id, session_id, payload_json) VALUES ('task.created', 'wright', 1, 1, '{\"x\":\"\u00e9\"}')").run();
    store.prepare("INSERT INTO events (kind, payload_json) VALUES ('second', NULL)").run();
    store.prepare("INSERT INTO budget (day, session_id, model, input_tokens, output_tokens) VALUES ('2026-10-01', 1, 'm', 10, 20)").run();
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('kernel_x:session-1:k', 'done', '{}')").run();
    store.prepare("INSERT INTO wakeups (due_at, reason, task_id) VALUES ('2026-10-02T00:00:00.000Z', 'r', 1)").run();
    store.prepare("INSERT INTO cap_state (account, rate_limit_type, status) VALUES ('subscription-token', 'five_hour', 'allowed')").run();
    store.prepare("INSERT INTO auth_providers (id, account) VALUES ('subscription-token', 'owner@example.test')").run();
    store.prepare("INSERT INTO event_queue (kind, payload_json, source_ref) VALUES ('wakeup', '{}', 'wakeup:1')").run();
    store
      .prepare(
        "INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (1, 5151, 'bash', '2026-10-01T00:00:01.000Z', '2026-10-01T00:00:02.000Z')",
      )
      .run();
    store.close();
  }

  it("migrates a v10 store with phase 1 rows to 11 (and 12): every row and object intact, the integrity check passes before and after", () => {
    seedV10();
    const before = inspect(tmp, (db) => {
      expect(() => checkBeforeMigrating(db, tmp, migrations, V10.map((m) => m.version))).not.toThrow();
      const tables = tableNames(db).filter((t) => t !== "schema_migrations");
      for (const t of tables) expect(db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBeGreaterThan(0);
      return { tables, rows: rows(db, tables), schema: schema(db) };
    });
    for (const t of PHASE2_TABLES) expect(before.tables).not.toContain(t);

    const store = open({ migrations: V12 });
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([12, "brain_messages"]);
    store.close();

    inspect(tmp, (db) => {
      expect(() => checkAfterMigrating(db, tmp, V12)).not.toThrow();
      expect(rows(db, before.tables)).toEqual(before.rows);
      const after = schema(db);
      // Migration 11 only adds: every earlier object keeps its stored text, every earlier record stays.
      expect(after.objects.filter((o) => before.schema.objects.some((b) => (b as { name: string }).name === (o as { name: string }).name))).toEqual(
        before.schema.objects,
      );
      expect(after.versions.slice(0, 10)).toEqual(before.schema.versions);
      for (const t of PHASE2_TABLES) expect(db.prepare(`SELECT count(*) FROM ${t}`).pluck().get()).toBe(0);
      // No trigger beyond the kernel's own events guards.
      expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    });
  });

  it("gives the phase 2 tables their defaults, indexes and the contract-seen UNIQUE key, with no value CHECK", () => {
    const store = open();
    store
      .prepare(
        "INSERT INTO triggers (owning_agent, kind, spec_json, action, action_payload, created_by) VALUES ('wright', 'once', '{\"at\":\"2026-10-15T09:00:00+01:00\"}', 'notify', 'hello', 'agent')",
      )
      .run();
    store.prepare("INSERT INTO notifications (source, title, body, deep_link) VALUES ('trigger:1', 't', 'b', 'loomwright-studio://notifications/1')").run();
    store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('wright', NULL, 'a', '{}')").run();
    const seen = store.prepare(
      "INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json) VALUES ('/lw', '17.2.0', 1, '{}')",
    );
    seen.run();
    expect(() => seen.run()).toThrow(/UNIQUE/);
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    const trigger = store.prepare("SELECT enabled, enabled_changed_by, playbook, created_at FROM triggers").get() as Record<string, unknown>;
    expect(trigger).toMatchObject({ enabled: 1, enabled_changed_by: null, playbook: null });
    expect(trigger.created_at).toMatch(ISO);
    const note = store.prepare("SELECT delivery_status, created_at FROM notifications").get() as Record<string, unknown>;
    expect(note.delivery_status).toBe("pending");
    expect(note.created_at).toMatch(ISO);
    const approval = store.prepare("SELECT status, decision, requested_at FROM approvals").get() as Record<string, unknown>;
    expect(approval).toMatchObject({ status: "pending", decision: null });
    expect(approval.requested_at).toMatch(ISO);
    expect(store.prepare("SELECT first_seen_at FROM loomwright_contract_seen").pluck().get()).toMatch(ISO);
    // Value sets are closed in code: a value a later item adds needs no rebuild.
    store.prepare("UPDATE triggers SET kind = 'later_kind', action = 'later_action', created_by = 'later'").run();
    store.prepare("UPDATE notifications SET delivery_status = 'later_status'").run();
    store.prepare("UPDATE approvals SET status = 'later_status', decision = 'later'").run();
    expect(
      store
        .prepare<[], { name: string; tbl_name: string }>(
          "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('triggers', 'notifications', 'approvals') AND sql IS NOT NULL ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: "approvals_status_id", tbl_name: "approvals" },
      { name: "notifications_delivery_status_id", tbl_name: "notifications" },
      { name: "triggers_enabled_next_fire", tbl_name: "triggers" },
    ]);
    expect(store.prepare("SELECT name FROM pragma_index_info('triggers_enabled_next_fire') ORDER BY seqno").pluck().all()).toEqual(["enabled", "next_fire_at"]);
    expect(store.prepare("SELECT name FROM pragma_index_info('notifications_delivery_status_id') ORDER BY seqno").pluck().all()).toEqual(["delivery_status", "id"]);
    expect(store.prepare("SELECT name FROM pragma_index_info('approvals_status_id') ORDER BY seqno").pluck().all()).toEqual(["status", "id"]);
  });

  it("a database already at the latest version reopens unchanged, and a re-run of migrations 11 to 15 (their records deleted) keeps every row", () => {
    const first = open();
    first.prepare("INSERT INTO notifications (source, title, body, deep_link) VALUES ('kernel:test', 't', 'b', 'loomwright-studio://notifications/1')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();
    const reopened = open();
    expect(reopened.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    reopened.close();
    expect(snap()).toEqual(before);

    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 11");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 12: brain_messages", () => {
  it("migrates a v11 store to 12 keeping its rows, and adds brain_messages with its defaults, a UNIQUE queue_id, no value CHECK and no SQL trigger", () => {
    const v11 = open({ migrations: migrations.slice(0, 11) });
    v11.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{\"text\":\"hi\",\"agent\":\"wright\"}')").run();
    v11.prepare("INSERT INTO notifications (source, title, body, deep_link) VALUES ('kernel:test', 't', 'b', 'loomwright-studio://notifications/1')").run();
    v11.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(store.prepare("SELECT count(*) FROM event_queue").pluck().get()).toBe(1);
    expect(store.prepare("SELECT count(*) FROM notifications").pluck().get()).toBe(1);
    expect(columns(store, "brain_messages")).toEqual([
      "id",
      "queue_id",
      "agent",
      "source",
      "text",
      "status",
      "session_id",
      "reply_text",
      "detail",
      "created_at",
      "updated_at",
      "from_agent",
      "depth",
      "reply_to",
      "workspace",
    ]);
    const insert = store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text) VALUES (1, 'wright', 'ask', 'hi')");
    insert.run();
    expect(() => insert.run()).toThrow(/UNIQUE/);
    const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    const row = store.prepare("SELECT status, session_id, reply_text, detail, created_at, updated_at FROM brain_messages").get() as Record<string, unknown>;
    expect(row).toMatchObject({ status: "queued", session_id: null, reply_text: null, detail: null });
    expect(row.created_at).toMatch(ISO);
    expect(row.updated_at).toMatch(ISO);
    // Value sets are closed in code: a value a later item adds needs no rebuild.
    store.prepare("UPDATE brain_messages SET status = 'later_status', source = 'later:1'").run();
    // No trigger beyond the kernel's own events guards.
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });
});

describe("migration 13: playbooks", () => {
  const V12 = migrations.slice(0, 12);
  // The upgrade this describe pins is to 13: migration 14 ALTERs
  // brain_messages (stored text and row shape), and its own upgrade test
  // below covers that step.
  const V13 = migrations.slice(0, 13);
  /** The tables migration 13 ALTERs, and the columns it adds to each, in order. */
  const ALTERED: Record<string, string[]> = {
    sessions: ["playbook", "playbook_version"],
    approvals: ["playbook"],
    event_queue: ["priority"],
  };
  const NEW_TABLES = ["playbooks", "playbook_versions", "playbook_runs"];
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  /** `table`'s rows over `cols` only, each value rendered with its storage class by quote(). */
  function rowsOver(db: Database.Database, table: string, cols: readonly string[]): unknown[] {
    return db.prepare(`SELECT ${cols.map((c) => `quote(${c})`).join(", ")} FROM ${table} ORDER BY rowid`).raw().all();
  }

  /** `table`'s column names on a raw connection. */
  function columnsOf(db: Database.Database, table: string): string[] {
    return db.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
  }

  /** A v12 store with a row in every phase 1 and phase 2 table, and two queued `event_queue` rows. */
  function seedV12(): void {
    const store = open({ migrations: V12 });
    store.prepare("INSERT INTO tasks (title, state, dedupe_key) VALUES ('t', 'open', 'd')").run();
    store
      .prepare(
        "INSERT INTO sessions (agent, task_id, status, pgid, auth_account, loomwright_path, leader_started_at) VALUES ('wright', 1, 'completed', 4242, 'subscription-token', '/lw', '2026-10-01T00:00:00.000Z')",
      )
      .run();
    store.prepare("INSERT INTO events (kind, actor, task_id, session_id, payload_json) VALUES ('task.created', 'wright', 1, 1, '{\"x\":\"é\"}')").run();
    store.prepare("INSERT INTO budget (day, session_id, model, input_tokens, output_tokens) VALUES ('2026-10-01', 1, 'm', 10, 20)").run();
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('kernel_x:session-1:k', 'done', '{}')").run();
    store.prepare("INSERT INTO wakeups (due_at, reason, task_id) VALUES ('2026-10-02T00:00:00.000Z', 'r', 1)").run();
    store.prepare("INSERT INTO cap_state (account, rate_limit_type, status) VALUES ('subscription-token', 'five_hour', 'allowed')").run();
    store.prepare("INSERT INTO auth_providers (id, account) VALUES ('subscription-token', 'owner@example.test')").run();
    store.prepare("INSERT INTO event_queue (kind, payload_json, source_ref) VALUES ('wakeup', '{}', 'wakeup:1')").run();
    store.prepare("INSERT INTO event_queue (kind, payload_json, status, attempts, last_error) VALUES ('message', '{\"text\":\"hi\"}', 'failed', 2, 'boom')").run();
    store
      .prepare(
        "INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (1, 5151, 'bash', '2026-10-01T00:00:01.000Z', '2026-10-01T00:00:02.000Z')",
      )
      .run();
    store
      .prepare(
        "INSERT INTO triggers (owning_agent, kind, spec_json, action, action_payload, created_by) VALUES ('wright', 'once', '{\"at\":\"2026-10-15T09:00:00+01:00\"}', 'notify', 'hello', 'agent')",
      )
      .run();
    store.prepare("INSERT INTO notifications (source, title, body, deep_link) VALUES ('trigger:1', 't', 'b', 'loomwright-studio://notifications/1')").run();
    store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('wright', 1, 'git push', '{}')").run();
    store
      .prepare(
        "INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json) VALUES ('/lw', '17.2.0', 1, '{}')",
      )
      .run();
    store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, session_id) VALUES (2, 'wright', 'ask', 'hi', 1)").run();
    store.close();
  }

  it("migrates a v12 store with queued rows to 13: every event_queue row reads 'normal', every other object keeps its text, the three altered tables gain exactly the listed columns, every row keeps its values, and the integrity check passes before and after", () => {
    seedV12();
    const before = inspect(tmp, (db) => {
      expect(() => checkBeforeMigrating(db, tmp, migrations, V12.map((m) => m.version))).not.toThrow();
      const tables = tableNames(db).filter((t) => t !== "schema_migrations");
      for (const t of tables) expect(db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBeGreaterThan(0);
      const cols: Record<string, string[]> = {};
      for (const t of tables) cols[t] = db.prepare<[], string>(`SELECT name FROM pragma_table_info('${t}')`).pluck().all();
      return { tables, cols, rows: rows(db, tables), schema: schema(db) };
    });
    for (const t of NEW_TABLES) expect(before.tables).not.toContain(t);
    expect(before.rows.event_queue).toHaveLength(2);

    const store = open({ migrations: V13 });
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([13, "playbooks"]);
    store.close();

    inspect(tmp, (db) => {
      expect(() => checkAfterMigrating(db, tmp, V13)).not.toThrow();
      // Every pre-existing row keeps its values, read over the columns it had.
      for (const t of before.tables) expect(rowsOver(db, t, before.cols[t] ?? []), t).toEqual(before.rows[t]);
      // The three altered tables gain exactly the listed columns, after the ones they had.
      for (const [t, added] of Object.entries(ALTERED)) {
        expect(columnsOf(db, t), t).toEqual([...(before.cols[t] ?? []), ...added]);
      }
      // The new columns read null, or 'normal' for every existing event_queue row.
      expect(rowsOver(db, "sessions", ALTERED.sessions ?? [])).toEqual([["NULL", "NULL"]]);
      expect(rowsOver(db, "approvals", ALTERED.approvals ?? [])).toEqual([["NULL"]]);
      expect(db.prepare("SELECT priority FROM event_queue ORDER BY id").pluck().all()).toEqual(["normal", "normal"]);
      // Every object other than the three altered tables keeps its stored text.
      const after = schema(db);
      const altered = (o: unknown): boolean => Object.keys(ALTERED).includes((o as { name: string }).name);
      const named = (o: unknown): boolean => before.schema.objects.some((b) => (b as { name: string }).name === (o as { name: string }).name);
      expect(after.objects.filter((o) => named(o) && !altered(o))).toEqual(before.schema.objects.filter((o) => !altered(o)));
      expect(after.versions.slice(0, 12)).toEqual(before.schema.versions);
      for (const t of NEW_TABLES) expect(db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBe(0);
      // No trigger beyond the kernel's own events guards.
      expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    });
  });

  it("creates the three tables with exactly their columns, defaults, keys and index; the new columns are nullable (priority NOT NULL DEFAULT 'normal'); no value CHECK and no SQL trigger", () => {
    const store = open();
    expect(columns(store, "playbooks")).toEqual(PLAYBOOKS_COLUMNS);
    expect(columns(store, "playbook_versions")).toEqual(PLAYBOOK_VERSIONS_COLUMNS);
    expect(columns(store, "playbook_runs")).toEqual(PLAYBOOK_RUNS_COLUMNS);
    const info = (table: string, column: string): unknown =>
      store.prepare(`SELECT type, "notnull", dflt_value FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
    expect(info("event_queue", "priority")).toEqual({ type: "TEXT", notnull: 1, dflt_value: "'normal'" });
    expect(info("sessions", "playbook")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null });
    expect(info("sessions", "playbook_version")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null });
    expect(info("approvals", "playbook")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null });
    const fks = (table: string): unknown =>
      store.prepare(`SELECT "from", "table", "to" FROM pragma_foreign_key_list('${table}') ORDER BY "from"`).all();
    expect(fks("sessions")).toEqual(expect.arrayContaining([{ from: "playbook", table: "playbooks", to: "id" }]));
    expect(fks("approvals")).toEqual(expect.arrayContaining([{ from: "playbook", table: "playbooks", to: "id" }]));
    expect(fks("playbook_versions")).toEqual([{ from: "playbook", table: "playbooks", to: "id" }]);
    expect(fks("playbook_runs")).toEqual([
      { from: "playbook", table: "playbooks", to: "id" },
      { from: "session_id", table: "sessions", to: "id" },
    ]);

    const add = store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent) VALUES (?, 'Review', 'wright', 'review PRs')");
    add.run("review");
    expect(() => add.run("review")).toThrow(/UNIQUE/);
    const playbook = store.prepare("SELECT * FROM playbooks").get() as Record<string, unknown>;
    expect(playbook).toMatchObject({
      id: 1,
      status: "draft",
      version: 1,
      priority: "normal",
      dedupe_key_spec: null,
      dedupe_key_set_by: null,
      priority_set_by: null,
      model: null,
      model_set_by: null,
      effort: null,
      effort_set_by: null,
      token_limit_per_day: null,
      token_limit_set_by: null,
      api_key_fallback_json: null,
      api_key_fallback_set_by: null,
    });
    expect(playbook.created_at).toMatch(ISO);
    expect(playbook.updated_at).toMatch(ISO);

    const version = store.prepare("INSERT INTO playbook_versions (playbook, version, snapshot_json) VALUES (?, 1, '{}')");
    version.run(1);
    expect(() => version.run(1)).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => version.run(99)).toThrow(/FOREIGN KEY/);
    expect(store.prepare("SELECT created_at FROM playbook_versions").pluck().get()).toMatch(ISO);

    store.prepare("INSERT INTO playbook_runs (playbook, version, kind) VALUES (1, 1, 'dry_run')").run();
    const run = store.prepare("SELECT status, session_id, dedupe_key, result_json, tokens, started_at, ended_at FROM playbook_runs").get() as Record<string, unknown>;
    expect(run).toMatchObject({ status: "running", session_id: null, dedupe_key: null, result_json: null, tokens: null, ended_at: null });
    expect(run.started_at).toMatch(ISO);
    expect(() => store.prepare("INSERT INTO playbook_runs (playbook, version, kind) VALUES (99, 1, 'fire')").run()).toThrow(/FOREIGN KEY/);
    expect(() => store.prepare("INSERT INTO sessions (status, playbook) VALUES ('running', 99)").run()).toThrow(/FOREIGN KEY/);
    store.prepare("INSERT INTO sessions (status, playbook, playbook_version) VALUES ('running', 1, 1)").run();

    store.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{}')").run();
    expect(store.prepare("SELECT priority FROM event_queue").pluck().get()).toBe("normal");
    expect(() => store.prepare("INSERT INTO event_queue (kind, payload_json, priority) VALUES ('message', '{}', NULL)").run()).toThrow(/NOT NULL/);

    // Value sets are closed in code: a value a later item adds needs no rebuild.
    store.prepare("UPDATE playbooks SET status = 'later_status', priority = 'later_priority', dedupe_key_set_by = 'later'").run();
    store.prepare("UPDATE playbook_runs SET kind = 'later_kind', status = 'later_status'").run();
    store.prepare("UPDATE event_queue SET priority = 'later_priority'").run();
    expect(
      store
        .prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('playbooks', 'playbook_versions', 'playbook_runs') AND sql IS NOT NULL ORDER BY name")
        .pluck()
        .all(),
    ).toEqual(["playbook_runs_playbook_kind_id"]);
    expect(store.prepare("SELECT name FROM pragma_index_info('playbook_runs_playbook_kind_id') ORDER BY seqno").pluck().all()).toEqual(["playbook", "kind", "id"]);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });

  it("is safe to re-run: with its record deleted, migration 13 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent) VALUES ('review', 'Review', 'wright', 'review PRs')").run();
    first.prepare("INSERT INTO sessions (status, playbook, playbook_version) VALUES ('completed', 1, 1)").run();
    first.prepare("INSERT INTO approvals (requesting_agent, action, payload_json, playbook) VALUES ('wright', 'kernel_playbook_enable', '{}', 1)").run();
    first.prepare("INSERT INTO event_queue (kind, payload_json, priority) VALUES ('message', '{}', 'high')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    // Deleting 13 alone would leave 14 to 18 above a gap: 13 to 18 re-run together.
    db.exec("DELETE FROM schema_migrations WHERE version >= 13");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 14: agents", () => {
  const V13 = migrations.slice(0, 13);
  // The upgrade this describe pins is to 14: migration 15 ALTERs sessions
  // (stored text and row shape), and its own upgrade test below covers that step.
  const V14 = migrations.slice(0, 14);
  /** The table migration 14 ALTERs, and the columns it adds to it, in order. */
  const ALTERED: Record<string, string[]> = {
    brain_messages: ["from_agent", "depth", "reply_to", "workspace"],
  };
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  /** `table`'s rows over `cols` only, each value rendered with its storage class by quote(). */
  function rowsOver(db: Database.Database, table: string, cols: readonly string[]): unknown[] {
    return db.prepare(`SELECT ${cols.map((c) => `quote(${c})`).join(", ")} FROM ${table} ORDER BY rowid`).raw().all();
  }

  /** `table`'s column names on a raw connection. */
  function columnsOf(db: Database.Database, table: string): string[] {
    return db.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
  }

  /** A v13 store with a row in every table, and two `brain_messages` rows. */
  function seedV13(): void {
    const store = open({ migrations: V13 });
    store.prepare("INSERT INTO tasks (title, state, dedupe_key) VALUES ('t', 'open', 'd')").run();
    store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent) VALUES ('review', 'Review', 'wright', 'review PRs')").run();
    store.prepare("INSERT INTO playbook_versions (playbook, version, snapshot_json) VALUES (1, 1, '{}')").run();
    store
      .prepare(
        "INSERT INTO sessions (agent, task_id, status, pgid, auth_account, loomwright_path, leader_started_at, playbook, playbook_version) VALUES ('wright', 1, 'completed', 4242, 'subscription-token', '/lw', '2026-10-01T00:00:00.000Z', 1, 1)",
      )
      .run();
    store.prepare("INSERT INTO playbook_runs (playbook, version, kind, session_id) VALUES (1, 1, 'dry_run', 1)").run();
    store.prepare("INSERT INTO events (kind, actor, task_id, session_id, payload_json) VALUES ('task.created', 'wright', 1, 1, '{\"x\":\"é\"}')").run();
    store.prepare("INSERT INTO budget (day, session_id, model, input_tokens, output_tokens) VALUES ('2026-10-01', 1, 'm', 10, 20)").run();
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES ('kernel_x:session-1:k', 'done', '{}')").run();
    store.prepare("INSERT INTO wakeups (due_at, reason, task_id) VALUES ('2026-10-02T00:00:00.000Z', 'r', 1)").run();
    store.prepare("INSERT INTO cap_state (account, rate_limit_type, status) VALUES ('subscription-token', 'five_hour', 'allowed')").run();
    store.prepare("INSERT INTO auth_providers (id, account) VALUES ('subscription-token', 'owner@example.test')").run();
    store.prepare("INSERT INTO event_queue (kind, payload_json, source_ref) VALUES ('message', '{\"text\":\"hi\"}', 'message:1')").run();
    store.prepare("INSERT INTO event_queue (kind, payload_json, priority) VALUES ('message', '{\"text\":\"again\"}', 'high')").run();
    store
      .prepare(
        "INSERT INTO session_groups (session_id, pgid, leader_command, leader_started_at, first_seen) VALUES (1, 5151, 'bash', '2026-10-01T00:00:01.000Z', '2026-10-01T00:00:02.000Z')",
      )
      .run();
    store
      .prepare(
        "INSERT INTO triggers (owning_agent, kind, spec_json, action, action_payload, created_by) VALUES ('wright', 'once', '{\"at\":\"2026-10-15T09:00:00+01:00\"}', 'notify', 'hello', 'agent')",
      )
      .run();
    store.prepare("INSERT INTO notifications (source, title, body, deep_link) VALUES ('trigger:1', 't', 'b', 'loomwright-studio://notifications/1')").run();
    store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, playbook) VALUES ('wright', 1, 'git push', '{}', 1)").run();
    store
      .prepare(
        "INSERT INTO loomwright_contract_seen (install_path, plugin_version, contract_schema_version, contract_json) VALUES ('/lw', '17.2.0', 1, '{}')",
      )
      .run();
    store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, session_id) VALUES (1, 'wright', 'ask', 'hi', 1)").run();
    store
      .prepare("INSERT INTO brain_messages (queue_id, agent, source, text, status, reply_text, detail) VALUES (2, 'wright', 'message', 'again', 'failed', NULL, 'boom')")
      .run();
    store.close();
  }

  it("migrates a v13 store with brain_messages rows to 14: every brain_messages row reads from_agent null, depth 0, reply_to null, workspace null, every other object keeps its text, every row keeps its values, and the integrity check passes before and after", () => {
    seedV13();
    const before = inspect(tmp, (db) => {
      expect(() => checkBeforeMigrating(db, tmp, migrations, V13.map((m) => m.version))).not.toThrow();
      const tables = tableNames(db).filter((t) => t !== "schema_migrations");
      for (const t of tables) expect(db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBeGreaterThan(0);
      const cols: Record<string, string[]> = {};
      for (const t of tables) cols[t] = columnsOf(db, t);
      return { tables, cols, rows: rows(db, tables), schema: schema(db) };
    });
    expect(before.tables).not.toContain("agents");
    expect(before.rows.brain_messages).toHaveLength(2);

    const store = open({ migrations: V14 });
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([14, "agents"]);
    store.close();

    inspect(tmp, (db) => {
      expect(() => checkAfterMigrating(db, tmp, V14)).not.toThrow();
      // Every pre-existing row keeps its values, read over the columns it had.
      for (const t of before.tables) expect(rowsOver(db, t, before.cols[t] ?? []), t).toEqual(before.rows[t]);
      // brain_messages gains exactly the listed columns, after the ones it had; no other table changes shape.
      for (const t of before.tables) {
        expect(columnsOf(db, t), t).toEqual([...(before.cols[t] ?? []), ...(ALTERED[t] ?? [])]);
      }
      // The new columns read null, or 0 for depth, on every existing row.
      expect(rowsOver(db, "brain_messages", ALTERED.brain_messages ?? [])).toEqual([
        ["NULL", "0", "NULL", "NULL"],
        ["NULL", "0", "NULL", "NULL"],
      ]);
      // Every object other than brain_messages keeps its stored text.
      const after = schema(db);
      const altered = (o: unknown): boolean => Object.keys(ALTERED).includes((o as { name: string }).name);
      const named = (o: unknown): boolean => before.schema.objects.some((b) => (b as { name: string }).name === (o as { name: string }).name);
      expect(after.objects.filter((o) => named(o) && !altered(o))).toEqual(before.schema.objects.filter((o) => !altered(o)));
      expect(after.versions.slice(0, 13)).toEqual(before.schema.versions);
      expect(db.prepare("SELECT count(*) FROM agents").pluck().get()).toBe(0);
      // No trigger beyond the kernel's own events guards.
      expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    });
  });

  it("creates agents with exactly its columns, defaults and keys; the brain_messages columns are nullable (depth NOT NULL DEFAULT 0); no value CHECK and no SQL trigger", () => {
    const store = open();
    expect(columns(store, "agents")).toEqual([
      "id",
      "display_name",
      "avatar_shape",
      "avatar_hue",
      "status",
      "created_by",
      "approval_id",
      "charter_json",
      "created_at",
      "updated_at",
      "archived_at",
    ]);
    const info = (table: string, column: string): unknown =>
      store.prepare(`SELECT type, "notnull", dflt_value, pk FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
    expect(info("agents", "id")).toEqual({ type: "TEXT", notnull: 0, dflt_value: null, pk: 1 });
    expect(info("agents", "status")).toEqual({ type: "TEXT", notnull: 1, dflt_value: "'active'", pk: 0 });
    expect(info("agents", "approval_id")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null, pk: 0 });
    expect(info("brain_messages", "from_agent")).toEqual({ type: "TEXT", notnull: 0, dflt_value: null, pk: 0 });
    expect(info("brain_messages", "depth")).toEqual({ type: "INTEGER", notnull: 1, dflt_value: "0", pk: 0 });
    expect(info("brain_messages", "reply_to")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null, pk: 0 });
    expect(info("brain_messages", "workspace")).toEqual({ type: "TEXT", notnull: 0, dflt_value: null, pk: 0 });
    const fks = (table: string): unknown =>
      store.prepare(`SELECT "from", "table", "to" FROM pragma_foreign_key_list('${table}') ORDER BY "from"`).all();
    expect(fks("agents")).toEqual([{ from: "approval_id", table: "approvals", to: "id" }]);
    expect(fks("brain_messages")).toEqual(expect.arrayContaining([{ from: "reply_to", table: "brain_messages", to: "id" }]));

    const add = store.prepare(
      "INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, created_by, charter_json) VALUES (?, 'Mason', 'shark', 'crew-teal', 'owner', '{}')",
    );
    add.run("mason");
    expect(() => add.run("mason")).toThrow(/UNIQUE|PRIMARY KEY/);
    const agent = store.prepare("SELECT * FROM agents").get() as Record<string, unknown>;
    expect(agent).toMatchObject({ id: "mason", status: "active", approval_id: null });
    expect(agent.created_at).toMatch(ISO);
    expect(agent.updated_at).toMatch(ISO);
    expect(() =>
      store
        .prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, created_by, charter_json, approval_id) VALUES ('ada', 'Ada', 'crab', 'crew-sky', 'wright', '{}', 99)")
        .run(),
    ).toThrow(/FOREIGN KEY/);

    store.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{}')").run();
    store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text) VALUES (1, 'wright', 'ask', 'hi')").run();
    expect(store.prepare("SELECT from_agent, depth, reply_to, workspace FROM brain_messages").get()).toEqual({
      from_agent: null,
      depth: 0,
      reply_to: null,
      workspace: null,
    });
    store.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{}')").run();
    expect(() => store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, reply_to) VALUES (2, 'mason', 'message', 'x', 99)").run()).toThrow(
      /FOREIGN KEY/,
    );
    expect(() => store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, depth) VALUES (2, 'mason', 'message', 'x', NULL)").run()).toThrow(
      /NOT NULL/,
    );
    store.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, from_agent, depth, reply_to, workspace) VALUES (2, 'mason', 'message', 'x', 'wright', 1, 1, '/w')").run();

    // Value sets are closed in code: a value a later item adds needs no rebuild.
    store.prepare("UPDATE agents SET status = 'later_status', created_by = 'later', avatar_shape = 'later_shape', avatar_hue = 'later_hue'").run();
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });

  it("is safe to re-run: with its record deleted, migration 14 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, created_by, charter_json) VALUES ('mason', 'Mason', 'shark', 'crew-teal', 'owner', '{}')").run();
    first.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', '{}')").run();
    first.prepare("INSERT INTO brain_messages (queue_id, agent, source, text, from_agent, depth, workspace) VALUES (1, 'mason', 'message', 'x', 'wright', 1, '/w')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    // Deleting 14 alone would leave 15 to 18 above a gap: 14 to 18 re-run together.
    db.exec("DELETE FROM schema_migrations WHERE version >= 14");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 15: session_cwd", () => {
  const V14 = migrations.slice(0, 14);
  // The upgrade this describe pins is to 15: migration 16 adds session_output,
  // and its own upgrade test below covers that step.
  const V15 = migrations.slice(0, 15);

  /** `table`'s column names on a raw connection. */
  function columnsOf(db: Database.Database, table: string): string[] {
    return db.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
  }

  it("migrates a v14 store with session rows to 15: every row keeps its values and reads cwd null, only sessions gains a column (after the ones it had), every other object keeps its text, and the integrity check passes before and after", () => {
    const v14 = open({ migrations: V14 });
    v14.prepare("INSERT INTO tasks (title, state, dedupe_key) VALUES ('t', 'open', 'd')").run();
    v14
      .prepare(
        "INSERT INTO sessions (agent, task_id, sdk_session_id, status, model, pgid, auth_account, loomwright_path, leader_started_at, playbook, playbook_version) VALUES ('wright', 1, 'sid', 'interrupted', 'm', 4242, 'subscription-token', '/lw', '2026-10-01T00:00:00.000Z', NULL, NULL)",
      )
      .run();
    v14.prepare("INSERT INTO sessions (agent, status) VALUES ('mason', 'completed')").run();
    v14.prepare("INSERT INTO events (kind, actor, task_id, session_id, payload_json) VALUES ('task.created', 'wright', 1, 1, '{\"x\":\"\u00e9\"}')").run();
    v14.close();
    const before = inspect(tmp, (db) => {
      expect(() => checkBeforeMigrating(db, tmp, migrations, V14.map((m) => m.version))).not.toThrow();
      const tables = tableNames(db).filter((t) => t !== "schema_migrations");
      const cols: Record<string, string[]> = {};
      for (const t of tables) cols[t] = columnsOf(db, t);
      return { tables, cols, rows: rows(db, tables), schema: schema(db) };
    });
    expect(before.cols.sessions).not.toContain("cwd");

    const store = open({ migrations: V15 });
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([15, "session_cwd"]);
    store.close();

    inspect(tmp, (db) => {
      expect(() => checkAfterMigrating(db, tmp, V15)).not.toThrow();
      for (const t of before.tables) {
        expect(columnsOf(db, t), t).toEqual([...(before.cols[t] ?? []), ...(t === "sessions" ? ["cwd"] : [])]);
        const cols = before.cols[t] ?? [];
        expect(db.prepare(`SELECT ${cols.map((c) => `quote(${c})`).join(", ")} FROM ${t} ORDER BY rowid`).raw().all(), t).toEqual(before.rows[t]);
      }
      // Never backfilled: a row from before 15 reads null.
      expect(db.prepare("SELECT quote(cwd) FROM sessions ORDER BY id").pluck().all()).toEqual(["NULL", "NULL"]);
      const after = schema(db);
      const notSessions = (o: unknown): boolean => (o as { name: string }).name !== "sessions";
      const named = (o: unknown): boolean => before.schema.objects.some((b) => (b as { name: string }).name === (o as { name: string }).name);
      expect(after.objects.filter((o) => named(o) && notSessions(o))).toEqual(before.schema.objects.filter(notSessions));
      expect(after.objects.filter((o) => !named(o))).toEqual([]);
      expect(after.versions.slice(0, 14)).toEqual(before.schema.versions);
      expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    });
  });

  it("adds sessions.cwd as a nullable TEXT with no default", () => {
    const store = open();
    expect(store.prepare(`SELECT type, "notnull", dflt_value, pk FROM pragma_table_info('sessions') WHERE name = 'cwd'`).get()).toEqual({
      type: "TEXT",
      notnull: 0,
      dflt_value: null,
      pk: 0,
    });
    store.prepare("INSERT INTO sessions (status) VALUES ('completed')").run();
    store.prepare("INSERT INTO sessions (status, cwd) VALUES ('completed', '/repos/demo')").run();
    expect(store.prepare("SELECT cwd FROM sessions ORDER BY id").pluck().all()).toEqual([null, "/repos/demo"]);
  });

  it("is safe to re-run: with its record deleted, migration 15 runs again as a no-op and every row and object stays", () => {
    const first = open({ migrations: V15 });
    first.prepare("INSERT INTO sessions (agent, status, cwd) VALUES ('mason', 'completed', '/repos/demo')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version = 15");
    db.close();
    const rerun = open({ migrations: V15 });
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([15, "session_cwd"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 16: session_output", () => {
  const V15 = migrations.slice(0, 15);
  // The upgrade this describe pins is to 16: migration 17 adds the phase 6
  // tables and columns, and its own tests (integrations-foundation.test.ts)
  // cover that step.
  const V16 = migrations.slice(0, 16);
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  /** `table`'s column names on a raw connection. */
  function columnsOf(db: Database.Database, table: string): string[] {
    return db.prepare<[], string>(`SELECT name FROM pragma_table_info('${table}')`).pluck().all();
  }

  it("migrates a v15 store with rows to 16: only session_output (and its unique key's index) is added, every table keeps its columns and rows, every other object keeps its text, and the integrity check passes before and after", () => {
    const v15 = open({ migrations: V15 });
    v15.prepare("INSERT INTO tasks (title, state, dedupe_key) VALUES ('t', 'open', 'd')").run();
    v15.prepare("INSERT INTO sessions (agent, task_id, sdk_session_id, status, model, cwd) VALUES ('wright', 1, 'sid', 'completed', 'm', '/repos/demo')").run();
    v15.prepare("INSERT INTO sessions (agent, status) VALUES ('mason', 'interrupted')").run();
    v15.prepare("INSERT INTO events (kind, actor, task_id, session_id, payload_json) VALUES ('task.created', 'wright', 1, 1, '{\"x\":\"é\"}')").run();
    v15.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, created_by, charter_json) VALUES ('mason', 'Mason', 'shark', 'crew-teal', 'owner', '{}')").run();
    v15.close();
    const before = inspect(tmp, (db) => {
      expect(() => checkBeforeMigrating(db, tmp, migrations, V15.map((m) => m.version))).not.toThrow();
      const tables = tableNames(db).filter((t) => t !== "schema_migrations");
      const cols: Record<string, string[]> = {};
      for (const t of tables) cols[t] = columnsOf(db, t);
      return { tables, cols, rows: rows(db, tables), schema: schema(db) };
    });
    expect(before.tables).not.toContain("session_output");

    const store = open({ migrations: V16 });
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([16, "session_output"]);
    store.close();

    inspect(tmp, (db) => {
      expect(() => checkAfterMigrating(db, tmp, V16)).not.toThrow();
      for (const t of before.tables) {
        expect(columnsOf(db, t), t).toEqual(before.cols[t]);
        expect(rows(db, [t])[t], t).toEqual(before.rows[t]);
      }
      const after = schema(db);
      const named = (o: unknown): boolean => before.schema.objects.some((b) => (b as { name: string }).name === (o as { name: string }).name);
      // Every object that existed keeps its stored text; the only new ones are the table and its unique key's index.
      expect(after.objects.filter(named)).toEqual(before.schema.objects);
      expect(after.objects.filter((o) => !named(o)).map((o) => [(o as { type: string }).type, (o as { name: string }).name])).toEqual([
        ["index", "sqlite_autoindex_session_output_1"],
        ["table", "session_output"],
      ]);
      expect(after.versions.slice(0, 15)).toEqual(before.schema.versions);
      expect(db.prepare("SELECT count(*) FROM session_output").pluck().get()).toBe(0);
      expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    });
  });

  it("creates session_output with exactly its columns, defaults and keys: seq unique per session, no value CHECK and no SQL trigger", () => {
    const store = open();
    expect(columns(store, "session_output")).toEqual(["id", "session_id", "seq", "kind", "payload_json", "created_at"]);
    const info = (column: string): unknown =>
      store.prepare(`SELECT type, "notnull", dflt_value, pk FROM pragma_table_info('session_output') WHERE name = ?`).get(column);
    expect(info("id")).toEqual({ type: "INTEGER", notnull: 0, dflt_value: null, pk: 1 });
    expect(info("session_id")).toEqual({ type: "INTEGER", notnull: 1, dflt_value: null, pk: 0 });
    expect(info("seq")).toEqual({ type: "INTEGER", notnull: 1, dflt_value: null, pk: 0 });
    expect(info("kind")).toEqual({ type: "TEXT", notnull: 1, dflt_value: null, pk: 0 });
    expect(info("payload_json")).toEqual({ type: "TEXT", notnull: 1, dflt_value: null, pk: 0 });
    expect(info("created_at")).toEqual({ type: "TEXT", notnull: 1, dflt_value: "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", pk: 0 });
    expect(store.prepare(`SELECT "from", "table", "to" FROM pragma_foreign_key_list('session_output')`).all()).toEqual([
      { from: "session_id", table: "sessions", to: "id" },
    ]);

    store.prepare("INSERT INTO sessions (status) VALUES ('completed')").run();
    store.prepare("INSERT INTO sessions (status) VALUES ('completed')").run();
    const add = store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, ?, ?, '{}')");
    add.run(1, 1, "assistant_text");
    add.run(1, 2, "tool_call");
    // seq is per session: another session starts its own count.
    add.run(2, 1, "system");
    expect(() => add.run(1, 2, "tool_result")).toThrow(/UNIQUE/);
    expect(() => add.run(99, 1, "result")).toThrow(/FOREIGN KEY/);
    for (const at of store.prepare<[], string>("SELECT created_at FROM session_output ORDER BY id").pluck().all()) expect(at).toMatch(ISO);

    // The kind set is closed in code (SESSION_OUTPUT_KINDS): a value a later item adds needs no rebuild.
    add.run(2, 2, "later_kind");
    const sql = store.prepare<[], string>("SELECT sql FROM sqlite_master WHERE name = 'session_output'").pluck().get() ?? "";
    expect(sql).not.toMatch(/CHECK/i);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });

  it("is safe to re-run: with its record deleted, migration 16 runs again as a no-op and every row and object stays", () => {
    const first = open({ migrations: V16 });
    first.prepare("INSERT INTO sessions (agent, status) VALUES ('mason', 'completed')").run();
    first.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (1, 1, 'assistant_text', '{\"text\":\"hi\"}')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version = 16");
    db.close();
    const rerun = open({ migrations: V16 });
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([16, "session_output"]);
    rerun.close();
    expect(snap()).toEqual(before);
    expect(inspect(tmp, (d) => d.prepare("SELECT count(*) FROM session_output").pluck().get())).toBe(1);
  });
});

describe("migration 21: playbook_merge_requirement", () => {
  const V20 = migrations.slice(0, 20);
  const NEW = ["merge_requirement", "merge_requirement_set_by"];

  it("upgrades a v20 store: both columns are added at the end of playbooks (nullable TEXT, no default, no CHECK), the row keeps its values and reads null for both, and the integrity check passes", () => {
    const v20 = open({ migrations: V20 });
    v20.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, mode, mode_set_by) VALUES ('review', 'Review', 'wright', 'review PRs', 'draft', 'owner')").run();
    const before = columns(v20, "playbooks");
    for (const c of NEW) expect(before).not.toContain(c);
    v20.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    // Migration 23 (playbook_jobs) adds jobs_json after them.
    expect(columns(store, "playbooks")).toEqual([...before, ...NEW, "jobs_json", "target_repo", "archived_at", "pr_claim", "pr_claim_set_by"]);
    expect(store.prepare("SELECT slug, mode, mode_set_by, merge_requirement, merge_requirement_set_by FROM playbooks").all()).toEqual([
      { slug: "review", mode: "draft", mode_set_by: "owner", merge_requirement: null, merge_requirement_set_by: null },
    ]);
    for (const c of NEW) {
      expect(store.prepare("SELECT type, \"notnull\", dflt_value FROM pragma_table_info('playbooks') WHERE name = ?").get(c)).toEqual({ type: "TEXT", notnull: 0, dflt_value: null });
    }
    // Closed in code: any text is storable, and no SQL CHECK or trigger came with it.
    store.prepare("UPDATE playbooks SET merge_requirement = 'later_value', merge_requirement_set_by = 'later'").run();
    const sql = store.prepare<[], string>("SELECT sql FROM sqlite_master WHERE name = 'playbooks'").pluck().get() ?? "";
    expect(sql).not.toMatch(/CHECK/i);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted (and 22's and 23's, which sit above it), migration 21 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, merge_requirement, merge_requirement_set_by) VALUES ('review', 'Review', 'wright', 'review PRs', 'reviews:2', 'owner')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 21");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(columns(rerun, "playbooks").filter((c) => NEW.includes(c))).toEqual(NEW);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 38: messaging_gateway (D77 build 2)", () => {
  const V37 = migrations.slice(0, 37);
  const TABLES = ["gateway_channels", "gateway_drafts", "gateway_inbound", "gateway_messages", "gateway_nonces"];
  const tables = (store: Store): string[] => store.prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'gateway_%' ORDER BY name").pluck().all();

  it("is version 38, named messaging_gateway, below 39 (approval_owner_hold); 42 (events_by_kind_index) is the last migration", () => {
    expect([messagingGateway.version, messagingGateway.name]).toEqual([38, "messaging_gateway"]);
    expect(migrations.at(-30)).toBe(messagingGateway);
  });

  it("upgrades a v37 store: the five gateway tables, no CHECK, no trigger, and the integrity check passes", () => {
    const v37 = open({ migrations: V37 });
    expect(tables(v37)).toEqual([]);
    v37.close();
    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(tables(store)).toEqual(TABLES);
    for (const t of TABLES) expect(store.prepare<[string], string>("SELECT sql FROM sqlite_master WHERE name = ?").pluck().get(t) ?? "").not.toMatch(/CHECK/i);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted, migration 38 runs again as a no-op and every row stays", () => {
    const first = open();
    first.prepare("INSERT INTO gateway_channels (channel, kind, status, updated_at) VALUES ('fake', 'fake', 'connected', 'x')").run();
    first.close();
    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 38");
    db.close();
    const again = open();
    expect(again.prepare("SELECT channel FROM gateway_channels").pluck().all()).toEqual(["fake"]);
    again.close();
  });
});

describe("migration 37: playbook_pr_claim (28l)", () => {
  const V36 = migrations.slice(0, 36);
  const NEW = ["pr_claim", "pr_claim_set_by"];

  it("is version 37, named playbook_pr_claim", () => {
    expect([playbookPrClaim.version, playbookPrClaim.name]).toEqual([37, "playbook_pr_claim"]);
    expect(migrations[36]).toBe(playbookPrClaim);
  });

  it("upgrades a v36 store: both columns are added at the end of playbooks (nullable TEXT, no default, no CHECK), a row from before reads null for both (never backfilled), and the integrity check passes", () => {
    const v36 = open({ migrations: V36 });
    v36.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, mode, mode_set_by) VALUES ('review', 'Review', 'wright', 'review PRs', 'live', 'owner')").run();
    const before = columns(v36, "playbooks");
    for (const c of NEW) expect(before).not.toContain(c);
    v36.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(columns(store, "playbooks")).toEqual([...before, ...NEW]);
    expect(store.prepare("SELECT slug, mode, pr_claim, pr_claim_set_by FROM playbooks").all()).toEqual([{ slug: "review", mode: "live", pr_claim: null, pr_claim_set_by: null }]);
    for (const c of NEW) {
      expect(store.prepare("SELECT type, \"notnull\", dflt_value FROM pragma_table_info('playbooks') WHERE name = ?").get(c)).toEqual({ type: "TEXT", notnull: 0, dflt_value: null });
    }
    const sql = store.prepare<[], string>("SELECT sql FROM sqlite_master WHERE name = 'playbooks'").pluck().get() ?? "";
    expect(sql).not.toMatch(/CHECK/i);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted, migration 37 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, pr_claim, pr_claim_set_by) VALUES ('review', 'Review', 'wright', 'review PRs', 'on', 'owner')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();
    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 37");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 23: playbook_jobs", () => {
  const V22 = migrations.slice(0, 22);

  it("is version 23, named playbook_jobs, directly below 24 (saved_workspaces) and 25 (playbook_target_repo, the last migration)", () => {
    expect(migrations.at(-45)).toBe(playbookJobs);
    expect(migrations.at(-44)).toBe(savedWorkspaces);
    expect(migrations.at(-43)).toBe(playbookTargetRepo);
    expect(migrations.at(-42)).toBe(authProviderRejection);
    expect(migrations.at(-41)).toBe(loomwrightCockpit);
    expect(migrations.at(-40)).toBe(loomwrightModeReset);
    expect([playbookJobs.version, playbookJobs.name]).toEqual([23, "playbook_jobs"]);
  });

  it("upgrades a v22 store: jobs_json is added at the end of playbooks (nullable TEXT, no default, no CHECK, no *_set_by), the row keeps its values and reads null, and the integrity check passes", () => {
    const v22 = open({ migrations: V22 });
    v22.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, merge_requirement, merge_requirement_set_by) VALUES ('review', 'Review', 'mason', 'review PRs', 'none', 'owner')").run();
    const before = columns(v22, "playbooks");
    expect(before).not.toContain("jobs_json");
    v22.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(columns(store, "playbooks")).toEqual([...before, "jobs_json", "target_repo", "archived_at", "pr_claim", "pr_claim_set_by"]);
    expect(columns(store, "playbooks")).not.toContain("jobs_set_by");
    expect(store.prepare("SELECT slug, merge_requirement, merge_requirement_set_by, jobs_json FROM playbooks").all()).toEqual([
      { slug: "review", merge_requirement: "none", merge_requirement_set_by: "owner", jobs_json: null },
    ]);
    expect(store.prepare("SELECT type, \"notnull\", dflt_value FROM pragma_table_info('playbooks') WHERE name = 'jobs_json'").get()).toEqual({ type: "TEXT", notnull: 0, dflt_value: null });
    const sql = store.prepare<[], string>("SELECT sql FROM sqlite_master WHERE name = 'playbooks'").pluck().get() ?? "";
    expect(sql).not.toMatch(/CHECK/i);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted (and 24's and 25's, which sit above it), migration 23 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent, jobs_json) VALUES ('review', 'Review', 'mason', 'review PRs', '[\"ask_for_merge\"]')").run();
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    // Deleting 23 alone would leave 24 and 25 above a gap: 23, 24 and 25 re-run together.
    db.exec("DELETE FROM schema_migrations WHERE version >= 23");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(columns(rerun, "playbooks").filter((c) => c === "jobs_json")).toEqual(["jobs_json"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 27: loomwright_cockpit", () => {
  const V26 = migrations.slice(0, 26);
  const COCKPIT_TABLES = ["loomwright_action_modes", "loomwright_action_runs", "loomwright_report_results"];
  const T0 = "2026-12-03T10:00:00.000Z";
  /** The SQLite error code of running `fn`, or null when it ran. */
  const failure = (fn: () => unknown): string | null => {
    try {
      fn();
      return null;
    } catch (err) {
      return (err as { code?: string }).code ?? String(err);
    }
  };

  it("is version 27, named loomwright_cockpit, directly above 26 (auth_provider_rejection) and below 28 (loomwright_mode_reset, the last migration)", () => {
    expect([loomwrightCockpit.version, loomwrightCockpit.name]).toEqual([27, "loomwright_cockpit"]);
    expect(migrations.at(-41)).toBe(loomwrightCockpit);
    expect(migrations.at(-40)).toBe(loomwrightModeReset);
    expect(migrations.at(-42)).toBe(authProviderRejection);
    expect(migrations.map((m) => m.version)).toEqual(Array.from({ length: 67 }, (_, i) => i + 1));
  });

  it("creates the three cockpit tables with exactly their columns and keys, no SQL trigger, and leaves events alone", () => {
    const store = open();
    expect(tableNames(store).filter((t) => t.startsWith("loomwright_") && t !== "loomwright_contract_seen" && t !== "loomwright_project_crew")).toEqual(COCKPIT_TABLES);
    expect(columns(store, "loomwright_report_results")).toEqual(["workspace_id", "report", "source", "plugin_version", "started_at", "finished_at", "status", "reason", "result_path"]);
    expect(columns(store, "loomwright_action_modes")).toEqual(["workspace_id", "action", "mode", "set_at", "set_by"]);
    expect(columns(store, "loomwright_action_runs")).toEqual([
      "id",
      "workspace_id",
      "action",
      "args",
      "started_by",
      "mode_at_start",
      "approval_id",
      "session_id",
      "status",
      "outcome",
      "started_at",
      "finished_at",
    ]);
    const pk = (table: string): string[] =>
      store
        .prepare<[string], string>("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk")
        .pluck()
        .all(table);
    expect(pk("loomwright_report_results")).toEqual(["workspace_id", "report"]);
    expect(pk("loomwright_action_modes")).toEqual(["workspace_id", "action"]);
    expect(pk("loomwright_action_runs")).toEqual(["id"]);
    for (const table of COCKPIT_TABLES) {
      expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?").pluck().get(table), table).toBe(0);
      const sql = store.prepare<[string], string>("SELECT sql FROM sqlite_master WHERE name = ?").pluck().get(table) ?? "";
      expect(sql, table).not.toMatch(/REFERENCES|events/i);
    }
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });

  it("closes the status, mode, set_by, started_by and source values in SQL and refuses an unclipped reason", () => {
    const store = open();
    const report = store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, status, reason) VALUES (1, ?, ?, '18.3.0', ?, ?, ?)");
    for (const status of ["ok", "failed", "timeout", "unreadable"]) expect(failure(() => report.run(`r-${status}`, "pinned", T0, status, null)), status).toBeNull();
    expect(failure(() => report.run("r-contract", "contract", T0, "ok", "x".repeat(LOOMWRIGHT_REPORT_REASON_MAX)))).toBeNull();
    expect(failure(() => report.run("r-bad-status", "pinned", T0, "running", null))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => report.run("r-bad-source", "merged", T0, "ok", null))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => report.run("r-long", "pinned", T0, "failed", "x".repeat(LOOMWRIGHT_REPORT_REASON_MAX + 1)))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => report.run("r-ok", "pinned", T0, "ok", null))).toBe("SQLITE_CONSTRAINT_PRIMARYKEY");

    const mode = store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (1, ?, ?, ?, ?)");
    for (const m of ["manual", "ask", "auto"]) expect(failure(() => mode.run(`a-${m}`, m, T0, "owner")), m).toBeNull();
    expect(failure(() => mode.run("a-bad", "always", T0, "owner"))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => mode.run("a-wright", "auto", T0, "wright"))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => mode.run("a-manual", "ask", T0, "owner"))).toBe("SQLITE_CONSTRAINT_PRIMARYKEY");

    const run = store.prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, status, started_at) VALUES (1, 'janitor-act', '[]', ?, ?, 'queued', ?)");
    for (const by of ["owner", "wright", "signal"]) expect(failure(() => run.run(by, "ask", T0)), by).toBeNull();
    expect(failure(() => run.run("kernel", "ask", T0))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => run.run("owner", "sometimes", T0))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(store.prepare("SELECT id FROM loomwright_action_runs ORDER BY id").pluck().all()).toEqual([1, 2, 3]);

    // AUTOINCREMENT: a deleted top id is never re-issued, including across a reopen.
    store.prepare("DELETE FROM loomwright_action_runs WHERE id = 3").run();
    expect(Number(run.run("owner", "ask", T0).lastInsertRowid)).toBe(4);
    store.prepare("DELETE FROM loomwright_action_runs WHERE id = 4").run();
    store.close();
    const reopened = open();
    const again = reopened.prepare("INSERT INTO loomwright_action_runs (workspace_id, action, started_by, mode_at_start, status, started_at) VALUES (1, 'janitor-act', 'owner', 'ask', 'queued', ?)");
    expect(Number(again.run(T0).lastInsertRowid)).toBe(5);
    expect(reopened.prepare<[string], string>("SELECT sql FROM sqlite_master WHERE name = ?").pluck().get("loomwright_action_runs")).toMatch(/id\s+INTEGER PRIMARY KEY AUTOINCREMENT,/);
  });

  it("an action with no stored mode reads as manual; a stored mode reads as stored, for that workspace only", () => {
    const store = open();
    expect(readLoomwrightActionMode(store, 1, "janitor-act")).toBe("manual");
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (1, 'janitor-act', 'auto', ?, 'owner')").run(T0);
    expect(readLoomwrightActionMode(store, 1, "janitor-act")).toBe("auto");
    expect(readLoomwrightActionMode(store, 2, "janitor-act")).toBe("manual");
    expect(readLoomwrightActionMode(store, 1, "automate")).toBe("manual");
  });

  it("upgrades a v26 store: the three tables are added, every other table and row stays, and the integrity check passes", () => {
    const v26 = open({ migrations: V26 });
    v26.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/a', 'o/r', ?, ?)").run(T0, T0);
    for (const table of COCKPIT_TABLES) expect(tableNames(v26)).not.toContain(table);
    const beforeTables = tableNames(v26);
    v26.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(tableNames(store)).toEqual([...beforeTables, ...COCKPIT_TABLES, "automate_run_order", "card_checks", "card_help_holds", "doing_asks", "poll_watches", "removed_workspaces", "session_live_usage", "token_limit_allowances", "token_limit_answers", "token_limit_choices", "token_limit_notices", "token_limit_stops", "loomwright_project_crew", "project_question_settings", "lane_runs", "lane_usage", "lane_log_reads", "lane_sessions", "gateway_channels", "gateway_messages", "gateway_nonces", "gateway_drafts", "gateway_inbound", "standing_answers", "requirement_threads", "requirement_turns", "requirement_relays", "usage_alerts", "email_drafts", "wright_access", "browser_tasks", "browser_steps", "yahoo_drafts", "frame_filed", "frame_folders", "frame_makes", "frame_projects"].sort());
    expect(store.prepare("SELECT path, repo FROM saved_workspaces").all()).toEqual([{ path: "/w/a", repo: "o/r" }]);
    for (const table of COCKPIT_TABLES) expect(store.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), table).toBe(0);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted (and 28's, which sits above it), migration 27 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (1, 'janitor-act', 'ask', ?, 'owner')").run(T0);
    first.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, status) VALUES (1, 'janitor', 'pinned', '18.3.0', ?, 'ok')").run(T0);
    first.prepare("INSERT INTO loomwright_action_runs (workspace_id, action, started_by, mode_at_start, status, started_at) VALUES (1, 'janitor-act', 'owner', 'ask', 'queued', ?)").run(T0);
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    // Deleting 27 alone would leave 28 above a gap: 27 and 28 re-run together.
    db.exec("DELETE FROM schema_migrations WHERE version >= 27");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(readLoomwrightActionMode(rerun, 1, "janitor-act")).toBe("ask");
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("migration 28: loomwright_mode_reset", () => {
  const V27 = migrations.slice(0, 27);
  const T0 = "2026-12-03T10:00:00.000Z";
  const failure = (fn: () => unknown): string | null => {
    try {
      fn();
      return null;
    } catch (err) {
      return (err as { code?: string }).code ?? String(err);
    }
  };
  const modes = (s: Store): unknown[] => s.prepare("SELECT workspace_id, action, mode, set_at, set_by FROM loomwright_action_modes ORDER BY workspace_id, action").all();

  it("is version 28, named loomwright_mode_reset, directly above 27 (loomwright_cockpit) and below 29 (archive, the last migration); above 27 (loomwright_cockpit)", () => {
    expect([loomwrightModeReset.version, loomwrightModeReset.name]).toEqual([28, "loomwright_mode_reset"]);
    expect(migrations.at(-40)).toBe(loomwrightModeReset);
    expect(migrations.at(-41)).toBe(loomwrightCockpit);
    expect(migrations.map((m) => m.version)).toEqual(Array.from({ length: 67 }, (_, i) => i + 1));
  });

  it("set_by admits owner and kernel, still refuses wright (and anything else); mode and the key are closed as before", () => {
    const store = open();
    const mode = store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (1, ?, ?, ?, ?)");
    expect(failure(() => mode.run("a-owner", "auto", T0, "owner"))).toBeNull();
    expect(failure(() => mode.run("a-kernel", "ask", T0, "kernel"))).toBeNull();
    expect(failure(() => mode.run("a-wright", "auto", T0, "wright"))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => mode.run("a-session", "auto", T0, "session"))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => mode.run("a-bad", "always", T0, "kernel"))).toBe("SQLITE_CONSTRAINT_CHECK");
    expect(failure(() => mode.run("a-owner", "ask", T0, "kernel"))).toBe("SQLITE_CONSTRAINT_PRIMARYKEY");
    expect(columns(store, "loomwright_action_modes")).toEqual(["workspace_id", "action", "mode", "set_at", "set_by"]);
    expect(store.prepare<[string], string>("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").pluck().all("loomwright_action_modes")).toEqual(["workspace_id", "action"]);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE tbl_name = 'loomwright_action_modes' AND type <> 'table' AND name NOT LIKE 'sqlite_autoindex_%'").pluck().get()).toBe(0);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'loomwright_action_modes_new'").pluck().get()).toBe(0);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
  });

  it("upgrades a v27 store: every mode row survives as it was, every other table stays, and the integrity check passes", () => {
    const v27 = open({ migrations: V27 });
    const insert = v27.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, ?, ?, ?, 'owner')");
    insert.run(1, "janitor-act", "auto", T0);
    insert.run(1, "backlog", "ask", T0);
    insert.run(2, "janitor-act", "manual", T0);
    v27.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/a', 'o/r', ?, ?)").run(T0, T0);
    expect(failure(() => v27.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'x', 'ask', ?, 'kernel')").run(T0))).toBe("SQLITE_CONSTRAINT_CHECK");
    const before = modes(v27);
    const beforeTables = tableNames(v27);
    v27.close();

    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(modes(store)).toEqual(before);
    expect(tableNames(store)).toEqual([...beforeTables, "automate_run_order", "card_checks", "card_help_holds", "doing_asks", "poll_watches", "removed_workspaces", "session_live_usage", "token_limit_allowances", "token_limit_answers", "token_limit_choices", "token_limit_notices", "token_limit_stops", "loomwright_project_crew", "project_question_settings", "lane_runs", "lane_usage", "lane_log_reads", "lane_sessions", "gateway_channels", "gateway_messages", "gateway_nonces", "gateway_drafts", "gateway_inbound", "standing_answers", "requirement_threads", "requirement_turns", "requirement_relays", "usage_alerts", "email_drafts", "wright_access", "browser_tasks", "browser_steps", "yahoo_drafts", "frame_filed", "frame_folders", "frame_makes", "frame_projects"].sort());
    expect(store.prepare("SELECT path, repo FROM saved_workspaces").all()).toEqual([{ path: "/w/a", repo: "o/r" }]);
    expect(store.prepare<[string], string>("SELECT sql FROM sqlite_master WHERE name = ?").pluck().get("loomwright_action_modes")).toMatch(/CHECK \(set_by IN \('owner', 'kernel'\)\)/);
    store.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });

  it("is safe to re-run: with its record deleted (and 29's, which sits above it), migration 28 runs again as a no-op and every row and object stays", () => {
    const first = open();
    first.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (1, 'janitor-act', 'ask', ?, 'kernel')").run(T0);
    first.close();
    const snap = (): unknown =>
      inspect(tmp, (db) => {
        const tables = tableNames(db).filter((t) => t !== "schema_migrations");
        return { rows: rows(db, tables), objects: schema(db).objects };
      });
    const before = snap();

    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 28");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    rerun.close();
    expect(snap()).toEqual(before);
  });
});

describe("Store: integrity check at open", () => {
  const V7 = migrations.slice(0, 7);

  /** Change a closed store's database outside the Store, as a stray tool or an attacker could. */
  function tamper(sql: string): void {
    const db = new Database(join(tmp, DB_FILENAME));
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  }

  /** Everything an open could write: the schema and the migration records. */
  function snapshot(): unknown {
    return inspect(tmp, (db) => ({
      schema: db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all(),
      migrations: tableNames(db).includes("schema_migrations")
        ? db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all()
        : null,
    }));
  }

  /** Open must refuse with `type`, write nothing, and release the lock. */
  function refusal<E>(type: new (...args: never[]) => E, list?: readonly Migration[]): E {
    const before = snapshot();
    const err = catchError(() => new Store({ dataDir: tmp, ...(list ? { migrations: list } : {}) }));
    expect(err).toBeInstanceOf(type);
    expect(snapshot()).toEqual(before);
    acquireStoreLock(tmp).release();
    return err as E;
  }

  it("pins every expected object's text to what SQLite stores", () => {
    const store = open();
    const lookup = store.prepare<[string], { type: string; sql: string }>(
      "SELECT type, sql FROM sqlite_master WHERE name = ?",
    );
    const names: string[] = [];
    for (const { objects } of APPEND_ONLY_OBJECTS) {
      for (const o of objects) {
        names.push(o.name);
        expect(lookup.get(o.name)).toEqual({ type: o.type, sql: o.sql });
      }
    }
    // Every trigger in the database is one of them.
    const triggers = store
      .prepare<[], string>("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .pluck()
      .all();
    expect([...triggers].sort()).toEqual(names.filter((n) => n !== "events").sort());
  });

  it.each(["events_no_update", "events_no_delete", "events_no_replace"])(
    "refuses a database whose %s trigger was dropped, before running a pending migration",
    (trigger) => {
      open({ migrations: V7 }).close();
      tamper(`DROP TRIGGER ${trigger}`);
      const err = refusal(StoreIntegrityError);
      expect(err.code).toBe("STORE_INTEGRITY");
      expect(err.problems).toEqual([`trigger ${trigger} is missing`]);
      expect(err.message).toContain(trigger);
      // Migration 8 was pending and did not run.
      inspect(tmp, (db) => {
        expect(db.prepare("SELECT max(version) FROM schema_migrations").pluck().get()).toBe(7);
        expect(db.prepare("SELECT count(*) FROM sqlite_master WHERE name = 'events_no_explicit_id'").pluck().get()).toBe(0);
      });
    },
  );

  it("refuses a database whose explicit-id guard was dropped", () => {
    open().close();
    tamper("DROP TRIGGER events_no_explicit_id");
    expect(refusal(StoreIntegrityError).problems).toEqual(["trigger events_no_explicit_id is missing"]);
  });

  it("refuses a database whose events table was dropped, naming the table and its triggers", () => {
    open({ migrations: V7 }).close();
    tamper("DROP TABLE events");
    expect(refusal(StoreIntegrityError).problems).toEqual([
      "table events is missing",
      "trigger events_no_update is missing",
      "trigger events_no_delete is missing",
      "trigger events_no_replace is missing",
    ]);
  });

  it.each([
    [
      "a trigger with a different body",
      "DROP TRIGGER events_no_delete; CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN SELECT 1; END;",
      "trigger events_no_delete is altered",
    ],
    ["a column added to events", "ALTER TABLE events ADD COLUMN extra TEXT", "table events is altered"],
  ])("refuses %s", (_, sql, problem) => {
    open().close();
    tamper(sql);
    expect(refusal(StoreIntegrityError).problems).toEqual([problem]);
  });

  it("refuses a trigger on events that the kernel did not create (it could swallow appends)", () => {
    open().close();
    tamper("CREATE TRIGGER events_swallow BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END;");
    expect(refusal(StoreIntegrityError).problems).toEqual([
      "trigger events_swallow on events was not created by the kernel",
    ]);
  });

  it.each([
    [
      "a trigger on another table that inserts into events",
      "CREATE TABLE x (a); CREATE TRIGGER fwd AFTER INSERT ON x BEGIN INSERT INTO events (kind) VALUES ('kill_switch_engaged'); END;",
      "trigger fwd on x was not created by the kernel",
    ],
    [
      "an INSTEAD OF trigger on a view that inserts into events",
      "CREATE VIEW v AS SELECT 1 AS a; CREATE TRIGGER fwd_view INSTEAD OF INSERT ON v BEGIN INSERT INTO events (kind) VALUES ('kill_switch_engaged'); END;",
      "trigger fwd_view on v was not created by the kernel",
    ],
  ])("refuses %s (it could forge appends)", (_, sql, problem) => {
    open().close();
    tamper(sql);
    expect(refusal(StoreIntegrityError).problems).toEqual([problem]);
  });

  it("refuses a foreign trigger that borrows the events table's name", () => {
    open().close();
    tamper("CREATE TRIGGER events AFTER INSERT ON events BEGIN SELECT 1; END;");
    expect(refusal(StoreIntegrityError).problems).toContain(
      "trigger events on events was not created by the kernel",
    );
  });

  describe("does not trust schema_migrations alone", () => {
    it("refuses a deleted first row with its trigger dropped, instead of re-running migration 1", () => {
      open().close();
      tamper("DELETE FROM schema_migrations WHERE version = 1; DROP TRIGGER events_no_update;");
      expect(refusal(StoreIntegrityError).problems).toEqual([
        "schema_migrations records versions 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, not a contiguous run from 1",
        "trigger events_no_update is missing",
      ]);
    });

    it("refuses a deleted middle row", () => {
      open().close();
      tamper("DELETE FROM schema_migrations WHERE version = 3");
      expect(refusal(StoreIntegrityError).problems).toEqual([
        "schema_migrations records versions 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, not a contiguous run from 1",
      ]);
    });

    it("refuses a deleted top row whose append-only object is still there", () => {
      open().close();
      // The top rows: 8 (with its trigger) and 9 to 15 (no append-only object) together stay a contiguous top.
      tamper("DELETE FROM schema_migrations WHERE version >= 8");
      expect(refusal(StoreIntegrityError).problems).toEqual([
        "events_no_explicit_id exists but migration 8 is not recorded",
      ]);
    });

    it.each([
      ["emptied", "DELETE FROM schema_migrations"],
      ["dropped", "DROP TABLE schema_migrations"],
    ])("refuses a schema_migrations table %s while the tables exist", (_, sql) => {
      open().close();
      tamper(sql);
      const [problem] = refusal(StoreIntegrityError).problems;
      expect(problem).toMatch(/^schema_migrations records no migration, but the database already has .*events/);
    });

    // Honest limit: indistinguishable from a v7 database awaiting migrations 8 to 15.
    // The pending migrations restore the guard (9 to 15 are no-op re-runs): fail-safe, nothing lost.
    it("opens after a deleted top row together with its object, and restores the guard", () => {
      open().close();
      tamper("DELETE FROM schema_migrations WHERE version >= 8; DROP TRIGGER events_no_explicit_id;");
      const store = open();
      expect(store.appliedMigrations().map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67]);
      expect(() => store.prepare("INSERT INTO events (id, kind) VALUES (5, 'x')").run()).toThrow(/append-only/);
    });
  });

  it("refuses a schema version newer than the kernel knows, migrating and writing nothing", () => {
    open({ migrations: V7 }).close();
    tamper("INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'from_the_future', '2027-01-01T00:00:00.000Z')");
    const err = refusal(StoreSchemaTooNewError);
    expect(err.code).toBe("STORE_SCHEMA_TOO_NEW");
    expect(err.unknownVersions).toEqual([99]);
    expect(err.knownVersion).toBe(67);
    expect(err.message).toContain("99");
    inspect(tmp, (db) =>
      expect(db.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all()).toEqual([
        1, 2, 3, 4, 5, 6, 7, 99,
      ]),
    );
  });

  it("refuses a newer schema whatever the migration list", () => {
    const m = (version: number): Migration => ({ version, name: `m${version}`, up: `CREATE TABLE t${version} (x)` });
    open({ migrations: [m(1), m(2)] }).close();
    const err = refusal(StoreSchemaTooNewError, [m(1)]);
    expect(err.unknownVersions).toEqual([2]);
  });

  it("re-checks after migrating: a migration that breaks the audit log is refused and the lock released", () => {
    const breaking: Migration = { version: migrations.length + 1, name: "breaks_events", up: "DROP TRIGGER events_no_update" };
    const err = catchError(() => new Store({ dataDir: tmp, migrations: [...migrations, breaking] }));
    expect(err).toBeInstanceOf(StoreIntegrityError);
    expect((err as StoreIntegrityError).problems).toEqual(["after migrating, trigger events_no_update is missing"]);
    acquireStoreLock(tmp).release();
  });
});

// ---------------------------------------------------------------------------
// Single-writer lock. Never skipped on any platform.
// ---------------------------------------------------------------------------

// Takes the lock through the real src/store/lock.ts (under --experimental-strip-types),
// so the child cannot drift from the kernel's acquisition steps.
const CHILD_SCRIPT = `
const { acquireStoreLock, StoreLockedError } = await import(process.env.LOCK_MODULE);
let lock;
try {
  lock = acquireStoreLock(process.env.LOCK_DIR);
} catch (err) {
  if (err instanceof StoreLockedError) {
    console.log("BUSY");
    process.exit(0);
  }
  console.log("ERROR " + (err && err.message));
  process.exit(1);
}
if (process.env.MODE === "hold") {
  console.log("READY");
  // The callback keeps \`lock\` reachable: once the eval'd module's scope is
  // collected, GC closes the connection and silently drops the lock.
  setInterval(() => lock, 1000);
} else {
  lock.release();
  console.log("ACQUIRED");
}
`;

function spawnLockChild(dir: string, mode: "hold" | "try"): { child: ChildProcess; line: Promise<string> } {
  // Node's ExperimentalWarning for strip-types goes to stderr; only stdout is read.
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--input-type=module", "-e", CHILD_SCRIPT],
    {
      cwd: KERNEL_DIR,
      env: { ...process.env, LOCK_MODULE: LOCK_MODULE_URL, LOCK_DIR: dir, MODE: mode },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(child);
  const line = new Promise<string>((resolveLine, reject) => {
    let out = "";
    let err = "";
    const timer = setTimeout(() => reject(new Error(`lock child timed out; stderr: ${err}`)), 10_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString();
      const nl = out.indexOf("\n");
      if (nl !== -1) {
        clearTimeout(timer);
        resolveLine(out.slice(0, nl).trim());
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err += chunk.toString();
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`lock child exited (code ${code}, signal ${signal}) before a line; stderr: ${err}`));
    });
  });
  return { child, line };
}

async function childTry(dir: string): Promise<string> {
  return spawnLockChild(dir, "try").line;
}

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

describe("single-writer lock", () => {
  it("refuses while a live child holds the lock, then opens after kill -9", async () => {
    const { child, line } = spawnLockChild(tmp, "hold");
    expect(await line).toBe("READY");

    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBe(child.pid);
    expect((err as StoreLockedError).message).toContain(`held by pid ${child.pid} (as last recorded; may be stale)`);
    // The lock is taken before studio.db is opened: the loser created nothing.
    expect(existsSync(join(tmp, DB_FILENAME))).toBe(false);

    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGKILL");
    await exited;

    const store = open();
    expect(store.isOpen).toBe(true);
    expect(existsSync(join(tmp, DB_FILENAME))).toBe(true);
  });

  it("refuses a second Store in the same process, and the refusal keeps the holder's lock", async () => {
    open();

    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBe(process.pid);

    // Store B's failed lock connection was closed above; A must still hold the lock.
    expect(await childTry(tmp)).toBe("BUSY");
  });

  it("lets another process acquire the lock after a clean close", async () => {
    const a = open();
    expect(await childTry(tmp)).toBe("BUSY");
    a.close();
    expect(await childTry(tmp)).toBe("ACQUIRED");
  });

  it("opens and keeps the lock when the PID file cannot be written", () => {
    // A directory in place of studio.lock.pid makes the informational write throw (EISDIR).
    mkdirSync(join(tmp, LOCK_PID_FILENAME));
    const a = open();
    expect(a.isOpen).toBe(true);

    // The lock is held, not leaked or dropped: a second Store here is refused.
    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBeUndefined();

    // Closing releases it: a fresh Store opens.
    a.close();
    const b = open();
    expect(b.isOpen).toBe(true);
  });

  it("reports an unknown holder when the recorded PID is unreadable", () => {
    open();
    writeFileSync(join(tmp, LOCK_PID_FILENAME), "not-a-pid\n");
    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBeUndefined();
  });

  it("reports an unknown holder when the PID file is missing while the holder is alive", async () => {
    const { line } = spawnLockChild(tmp, "hold");
    expect(await line).toBe("READY");
    unlinkSync(join(tmp, LOCK_PID_FILENAME));

    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBeUndefined();
    expect((err as StoreLockedError).message).toContain("held by another writer (pid unknown)");
    expect(existsSync(join(tmp, DB_FILENAME))).toBe(false);
  });

  it("never has two holders when several processes race for the lock", async () => {
    const racers = [0, 1, 2, 3].map(() => spawnLockChild(tmp, "hold").line);
    const lines = await Promise.all(racers);
    for (const l of lines) expect(["READY", "BUSY"]).toContain(l);
    expect(lines.filter((l) => l === "READY").length).toBeLessThanOrEqual(1);
  });

  it("Store.close() twice is harmless and never drops a later holder's lock", async () => {
    const a = open();
    a.close();
    expect(a.isOpen).toBe(false);
    const b = open();
    expect(() => a.close()).not.toThrow();
    expect(b.isOpen).toBe(true);
    expect(await childTry(tmp)).toBe("BUSY");
  });

  it("StoreLock.release() twice is harmless and never drops a later holder's lock", async () => {
    const first = acquireStoreLock(tmp);
    first.release();
    const second = acquireStoreLock(tmp);
    expect(() => first.release()).not.toThrow();
    expect(await childTry(tmp)).toBe("BUSY");
    second.release();
    expect(await childTry(tmp)).toBe("ACQUIRED");
  });

  it("refuses a studio.db that did not enter WAL mode, closing it and releasing the lock", () => {
    const opened: Database.Database[] = [];
    const err = catchError(
      () =>
        new Store(
          { dataDir: tmp },
          {
            // Stand-in for a filesystem where WAL is unsupported: SQLite then
            // keeps the old mode and reports it instead of throwing.
            openDatabase: (path) => {
              const db = new Database(path);
              opened.push(db);
              const real = db.pragma.bind(db);
              db.pragma = ((source: string, options?: Database.PragmaOptions) =>
                source.startsWith("journal_mode") ? "delete" : real(source, options)) as typeof db.pragma;
              return db;
            },
          },
        ),
    );
    expect((err as Error).message).toBe("studio.db did not enter WAL mode (journal_mode=delete)");
    expect(opened.map((db) => db.open)).toEqual([false]);
    inspect(tmp, (db) => expect(tableNames(db)).toEqual([]));
    open().close();
  });
});

describe("acquireStoreLock: bounded retry", () => {
  const coded = (code: string): Error => Object.assign(new Error(code), { code });
  const realOpen = (path: string): Database.Database => new Database(path, { timeout: 0 });

  it("retries a few times with 10-100 ms of backoff", () => {
    expect(LOCK_RETRIES).toBeGreaterThanOrEqual(3);
    expect(LOCK_RETRIES).toBeLessThanOrEqual(5);
    expect([LOCK_RETRY_MIN_MS, LOCK_RETRY_MAX_MS]).toEqual([10, 100]);
  });

  it("acquires after a BUSY attempt once the holder lets go, with the same steps", () => {
    const holder = acquireStoreLock(tmp);
    const sleeps: number[] = [];
    let opens = 0;
    const lock = acquireStoreLock(tmp, {
      open: (path) => {
        opens++;
        return realOpen(path);
      },
      // The first attempt hit a real BUSY; the holder lets go during the backoff.
      sleep: (ms) => {
        sleeps.push(ms);
        holder.release();
      },
      random: () => 0.5,
    });
    expect(opens).toBe(2);
    expect(sleeps).toEqual([55]);
    // The retry holds the real lock.
    expect(catchError(() => acquireStoreLock(tmp, { sleep: () => {} }))).toBeInstanceOf(StoreLockedError);
    lock.release();
  });

  it("treats an injected SQLITE_BUSY_* result as BUSY and acquires on the next attempt", () => {
    const sleeps: number[] = [];
    let opens = 0;
    const lock = acquireStoreLock(tmp, {
      open: (path) => {
        opens++;
        if (opens === 1) throw coded("SQLITE_BUSY_TIMEOUT");
        return realOpen(path);
      },
      sleep: (ms) => sleeps.push(ms),
      random: () => 0,
    });
    expect(opens).toBe(2);
    expect(sleeps).toEqual([10]);
    lock.release();
  });

  it("refuses after the bounded retries when every attempt is BUSY, sleeping 10-100 ms before each", () => {
    const holder = acquireStoreLock(tmp);
    const sleeps: number[] = [];
    const draws = [0, 0.999999, 0.5, Number.NaN, 0.25];
    let opens = 0;
    const err = catchError(() =>
      acquireStoreLock(tmp, {
        open: (path) => {
          opens++;
          return realOpen(path);
        },
        sleep: (ms) => sleeps.push(ms),
        random: () => draws.shift() ?? 0,
      }),
    );
    expect(err).toBeInstanceOf(StoreLockedError);
    expect((err as StoreLockedError).holderPid).toBe(process.pid);
    expect((err as StoreLockedError).message).toContain("may be stale");
    expect(opens).toBe(LOCK_RETRIES + 1);
    expect(sleeps).toHaveLength(LOCK_RETRIES);
    for (const ms of sleeps) {
      expect(ms).toBeGreaterThanOrEqual(LOCK_RETRY_MIN_MS);
      expect(ms).toBeLessThanOrEqual(LOCK_RETRY_MAX_MS);
    }
    expect(sleeps.slice(0, 2)).toEqual([10, 100]);
    holder.release();
  });

  it("rethrows a non-BUSY error at once, without retrying", () => {
    const ioerr = coded("SQLITE_IOERR");
    const sleeps: number[] = [];
    let opens = 0;
    const err = catchError(() =>
      acquireStoreLock(tmp, {
        open: () => {
          opens++;
          throw ioerr;
        },
        sleep: (ms) => sleeps.push(ms),
      }),
    );
    expect(err).toBe(ioerr);
    expect(opens).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it("rethrows a real non-BUSY error (studio.lock is a directory) and creates no studio.db", () => {
    mkdirSync(join(tmp, "studio.lock"));
    const err = catchError(() => new Store({ dataDir: tmp }));
    expect(err).not.toBeInstanceOf(StoreLockedError);
    expect((err as { code?: unknown }).code).toMatch(/^SQLITE_/);
    expect((err as { code?: unknown }).code).not.toMatch(/^SQLITE_BUSY/);
    expect(existsSync(join(tmp, DB_FILENAME))).toBe(false);
  });
});

describe("migration 39: approval_owner_hold (D90)", () => {
  const V38 = migrations.slice(0, 38);
  const cols = (store: Store): string[] => store.prepare<[], string>("SELECT name FROM pragma_table_info('approvals')").pluck().all();

  it("is version 39, named approval_owner_hold, directly below 40 (question_cap_removed) and 41 (standing_answers) and 42 (events_by_kind_index, the last migration)", () => {
    expect([approvalOwnerHold.version, approvalOwnerHold.name]).toEqual([39, "approval_owner_hold"]);
    expect(migrations.at(-29)).toBe(approvalOwnerHold);
  });

  it("upgrades a v38 store: approvals gains owner_hold_at (null: not held) and every row stays; it re-runs as a no-op", () => {
    const v38 = open({ migrations: V38 });
    expect(cols(v38)).not.toContain("owner_hold_at");
    v38.prepare("INSERT INTO approvals (requesting_agent, action, payload_json) VALUES ('wright', 'x', '{}')").run();
    v38.close();
    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(cols(store)).toContain("owner_hold_at");
    expect(store.prepare("SELECT owner_hold_at FROM approvals").pluck().all()).toEqual([null]);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 39");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(rerun.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    rerun.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });
});

describe("migration 40: question_cap_removed (D100)", () => {
  const V39 = migrations.slice(0, 39);
  const cols = (store: Store): string[] => store.prepare<[], string>("SELECT name FROM pragma_table_info('project_question_settings')").pluck().all();

  it("is version 40, named question_cap_removed, directly below 41 (standing_answers) and 42 (events_by_kind_index, the last migration)", () => {
    expect([questionCapRemoved.version, questionCapRemoved.name]).toEqual([40, "question_cap_removed"]);
    expect(migrations.at(-28)).toBe(questionCapRemoved);
  });

  it("upgrades a v39 store: a stored cap is dropped, kept as one event, and the kinds, auto mode and set_at stay; it re-runs as a no-op", () => {
    const v39 = open({ migrations: V39 });
    expect(cols(v39)).toContain("answer_cap");
    const ins = v39.prepare("INSERT INTO project_question_settings (workspace_id, allowed_kinds, answer_cap, set_at, auto_mode) VALUES (?, ?, ?, ?, ?)");
    // Live, workspace 3 on 2026-12-10: auto mode on with a cap of 50 (event 102582).
    ins.run(3, '["run_stop_question"]', 50, "2026-12-10T05:00:00.000Z", 1);
    ins.run(4, "[]", null, "2026-12-11T05:00:00.000Z", 0);
    v39.close();
    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(cols(store)).toEqual(["workspace_id", "allowed_kinds", "set_at", "auto_mode"]);
    expect(store.prepare("SELECT workspace_id, allowed_kinds, set_at, auto_mode FROM project_question_settings ORDER BY workspace_id").all()).toEqual([
      { workspace_id: 3, allowed_kinds: '["run_stop_question"]', set_at: "2026-12-10T05:00:00.000Z", auto_mode: 1 },
      { workspace_id: 4, allowed_kinds: "[]", set_at: "2026-12-11T05:00:00.000Z", auto_mode: 0 },
    ]);
    const removed = store.prepare<[], { actor: string; payload_json: string }>("SELECT actor, payload_json FROM events WHERE kind = 'question_settings_cap_removed'").all();
    expect(removed.map((r) => [r.actor, JSON.parse(r.payload_json)])).toEqual([["kernel", { workspace_id: 3, answer_cap: 50, decision: "D100" }]]);
    store.close();
    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 40");
    db.close();
    const rerun = open();
    expect(rerun.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(rerun.prepare("SELECT count(*) FROM events WHERE kind = 'question_settings_cap_removed'").pluck().get()).toBe(1);
    rerun.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });
});

describe("migration 41: standing_answers (D120)", () => {
  const V40 = migrations.slice(0, 40);

  it("is version 41, named standing_answers, directly below 42 (events_by_kind_index, the last migration)", () => {
    expect([standingAnswers.version, standingAnswers.name]).toEqual([41, "standing_answers"]);
    expect(migrations.at(-27)).toBe(standingAnswers);
  });

  it("upgrades a v40 store with an empty table (nothing ships standing), one live row per project, playbook and kind; it re-runs as a no-op", () => {
    open({ migrations: V40 }).close();
    const store = open();
    expect(store.appliedMigrations().map((m) => [m.version, m.name]).at(-1)).toEqual([67, "frame_makes"]);
    expect(store.prepare("SELECT count(*) FROM standing_answers").pluck().get()).toBe(0);
    const ins = store.prepare("INSERT INTO standing_answers (workspace_id, playbook, kind, answer, set_at, set_by) VALUES (3, ?, 'LP-SAVE-NOTE', 'Save and exit', '2026-12-17T00:00:00.000Z', 'owner')");
    ins.run(null);
    expect(() => ins.run(null)).toThrow(/UNIQUE/);
    ins.run(7);
    expect(() => store.prepare("INSERT INTO standing_answers (workspace_id, kind, answer, set_at, set_by) VALUES (3, 'X', 'y', 'z', 'lw-manager')").run()).toThrow(/CHECK/);
    expect(store.prepare("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name <> 'events'").pluck().get()).toBe(0);
    store.close();
    const db = new Database(join(tmp, DB_FILENAME));
    db.exec("DELETE FROM schema_migrations WHERE version >= 41");
    db.close();
    const rerun = open();
    expect(rerun.prepare("SELECT count(*) FROM standing_answers").pluck().get()).toBe(2);
    rerun.close();
    inspect(tmp, (db) => expect(() => checkAfterMigrating(db, tmp, migrations)).not.toThrow());
  });
});

it("D241: the change mark moves with every row written, by this connection or another, and never on a read", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-mark-"));
  const store = new Store({ dataDir: dir });
  try {
    const at = store.changeMark();
    store.prepare("SELECT count(*) FROM events").pluck().get();
    expect(store.changeMark()).toBe(at);
    store.prepare("INSERT INTO events (kind, actor, payload_json) VALUES ('note', 'kernel', '{}')").run();
    const written = store.changeMark();
    expect(written).not.toBe(at);
    const other = new Database(join(dir, DB_FILENAME));
    other.prepare("INSERT INTO events (kind, actor, payload_json) VALUES ('note', 'kernel', '{}')").run();
    other.close();
    expect(store.changeMark()).not.toBe(written);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
