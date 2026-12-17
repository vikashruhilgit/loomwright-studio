// The incident replay harness (see ./README.md): load a committed fixture (`test/fixtures/incidents/<name>/fixture.json`,
// written by ./extract-incident.mjs from a scrubbed COPY of studio.db) into a fresh, migrated temp store, rewound to one
// moment of the live incident, so a test can run the kernel's real handlers at that moment and assert what they do.
//
// Rewinding to a cut (an event id) restores what the kernel could read then: events from the cut on are gone; a session
// started after it is gone, and one that ended after it is as its last `session_status` before the cut said; a card
// decided after it is pending again; a queue row done after it is pending again; a work step updated after it is
// `started`; a step's exit file written after the moment is not there. Nothing outside the temp folder is read or
// written, and no process, script or model runs.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { Store } from "../../src/store/index.js";

type Row = Record<string, unknown>;

export interface IncidentFile {
  /** `checkout/<path>` (the run's checkout) or `data/<path>` (the Studio data dir). */
  readonly path: string;
  readonly text: string;
  /** When the live file was written; a moment before this has no such file. */
  readonly at?: string;
}

export interface IncidentFixture {
  readonly incident: string;
  readonly about: string;
  readonly run: string;
  readonly source: Readonly<Record<string, unknown>>;
  readonly tables: {
    readonly saved_workspaces: readonly Row[];
    readonly loomwright_action_modes: readonly Row[];
    readonly lane_runs: readonly Row[];
    readonly sessions: readonly Row[];
    readonly events: readonly Row[];
    readonly event_queue: readonly Row[];
    readonly work_steps: readonly Row[];
    readonly approvals: readonly Row[];
    readonly session_output: readonly Row[];
  };
  readonly files: readonly IncidentFile[];
}

const FIXTURES = join(dirname(new URL(import.meta.url).pathname), "..", "fixtures", "incidents");

/** The committed fixture `name`. */
export function loadIncident(name: string): IncidentFixture {
  return JSON.parse(readFileSync(join(FIXTURES, name, "fixture.json"), "utf8")) as IncidentFixture;
}

export interface MomentOptions {
  /** Rewind to just before this event id (it and everything after are not yet recorded). */
  readonly cut: number;
  /** The moment's time; files written after it are left out. Default: the cut event's time (required past the last). */
  readonly now?: string;
  /** The linked run's coordinator at that moment (`lane_runs.coordinator_session`). */
  readonly coordinator: number;
  /**
   * Rows the live kernel wrote before the cut that today's code would not have (a pre-fix card, its settle): dropped, so
   * the replay reads what today's kernel would have recorded. Name each in the test with why.
   */
  readonly drop?: { readonly events?: readonly number[]; readonly approvals?: readonly number[] };
}

export interface Moment {
  readonly store: Store;
  readonly dataDir: string;
  readonly checkout: string;
  /** The cut event's time. */
  readonly cutAt: string;
  readonly now: string;
  /** The first id an event this replay records gets (events before the cut keep their live ids). */
  readonly firstNewId: number;
  /** A fixture string with its placeholders replaced by this moment's temp paths. */
  readonly place: (text: string) => string;
  /** Kernel events this replay recorded, payloads parsed. */
  readonly recorded: (kind: string) => Row[];
  readonly close: () => void;
}

/** The fixture's live events of `kind` from `fromId` on, payloads parsed: what the live kernel did. */
export function liveEvents(fx: IncidentFixture, kind: string, fromId = 0): (Row & { readonly id: number; readonly at: string })[] {
  return fx.tables.events
    .filter((e) => e.kind === kind && (e.id as number) >= fromId)
    .map((e) => ({ ...(JSON.parse(String(e.payload_json)) as Row), id: e.id as number, at: e.at as string }));
}

/** The live event `id`'s payload. */
export function liveEvent(fx: IncidentFixture, id: number): Row & { readonly kind: string; readonly at: string } {
  const e = fx.tables.events.find((r) => r.id === id);
  if (e === undefined) throw new Error(`${fx.incident}: no event ${id} in the fixture`);
  return { ...(JSON.parse(String(e.payload_json)) as Row), kind: e.kind as string, at: e.at as string };
}

/**
 * Whether a kernel step's process group ran at `now` by the live record: started by then, and its `run_step_ended`
 * (if any) recorded after `now`. For `RunStepProcs.isGroupAlive` (pgid to step via the steps' markers).
 */
export function liveGroupAt(fx: IncidentFixture, now: string): (pgid: number) => boolean {
  const ends = new Map(liveEvents(fx, "run_step_ended").map((e) => [e.step, e.at]));
  const alive = new Set(
    liveEvents(fx, "run_step_started")
      .filter((s) => s.at <= now && !((ends.get(s.step) ?? "~") <= now))
      .map((s) => s.pgid as number),
  );
  return (pgid) => alive.has(pgid);
}

const dirs: string[] = [];

/** Remove every temp folder `momentOf` made (call from `afterEach`). */
export function cleanUpMoments(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

const insert = (db: Database.Database, table: string, row: Row): void => {
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => row[c] as unknown));
};

const after = (t: unknown, at: string): boolean => typeof t === "string" && t >= at;

/** A fresh store holding fixture `fx` as the kernel could read it at `opts.cut`. */
export function momentOf(fx: IncidentFixture, opts: MomentOptions): Moment {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "incident-replay-")));
  dirs.push(tmp);
  const dataDir = join(tmp, "data");
  const checkout = join(tmp, "checkout");
  const home = join(tmp, "home");
  for (const d of [dataDir, checkout, home]) mkdirSync(d, { recursive: true });
  const place = (v: unknown): unknown => (typeof v === "string" ? v.split("{{CHECKOUT}}").join(checkout).split("{{DATA}}").join(dataDir).split("{{HOME}}").join(home) : v);
  const placed = (row: Row): Row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, place(v)]));

  // A cut past the fixture's last event is the moment `now` (required then).
  const cutAt = (fx.tables.events.find((e) => (e.id as number) >= opts.cut)?.at as string | undefined) ?? opts.now;
  if (cutAt === undefined) throw new Error(`${fx.incident}: no event at or after ${opts.cut} in the fixture, and no now`);
  const now = opts.now ?? cutAt;
  const dropEvents = new Set(opts.drop?.events ?? []);
  const dropApprovals = new Set(opts.drop?.approvals ?? []);

  // The schema: a store opened once on the empty data dir runs every migration.
  new Store({ dataDir }).close();
  const db = new Database(join(dataDir, "studio.db"));
  db.pragma("foreign_keys = OFF");
  const triggers = db.prepare<[], { name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('events', 'approvals')").all();
  for (const t of triggers) db.exec(`DROP TRIGGER IF EXISTS "${t.name}"`);
  const events = fx.tables.events.filter((e) => (e.id as number) < opts.cut && !dropEvents.has(e.id as number));
  const firstNewId = Math.max(0, ...events.map((e) => e.id as number)) + 1;
  db.transaction(() => {
    for (const e of events) insert(db, "events", placed(e));
    // A session's status then: its last `session_status` before the cut, else the row's own when it had ended by then.
    const lastStatus = new Map<number, string>();
    for (const e of events) if (e.kind === "session_status" && typeof e.session_id === "number") lastStatus.set(e.session_id, String((JSON.parse(String(e.payload_json)) as Row).to));
    for (const s of fx.tables.sessions) {
      if (after(s.started_at ?? s.created_at, cutAt)) continue;
      const ended = after(s.ended_at, cutAt);
      insert(db, "sessions", placed({ ...s, status: lastStatus.get(s.id as number) ?? (ended ? "running" : s.status), ended_at: ended ? null : s.ended_at }));
    }
    for (const w of fx.tables.saved_workspaces) insert(db, "saved_workspaces", placed(w));
    for (const a of fx.tables.loomwright_action_modes) if (!after(a.set_at, cutAt)) insert(db, "loomwright_action_modes", placed(a));
    for (const r of fx.tables.lane_runs) insert(db, "lane_runs", placed({ ...r, coordinator_session: opts.coordinator, settled_at: after(r.settled_at, cutAt) ? null : r.settled_at }));
    for (const q of fx.tables.event_queue) {
      if (after(q.enqueued_at, cutAt)) continue;
      insert(db, "event_queue", placed(after(q.done_at, cutAt) ? { ...q, status: "pending", done_at: null, attempts: 0, last_error: null } : q));
    }
    for (const w of fx.tables.work_steps) {
      if (after(w.created_at, cutAt)) continue;
      insert(db, "work_steps", placed(after(w.updated_at, cutAt) ? { ...w, status: "started", result_json: null } : w));
    }
    for (const a of fx.tables.approvals) {
      if (after(a.requested_at, cutAt) || dropApprovals.has(a.id as number)) continue;
      insert(db, "approvals", placed(after(a.decided_at, cutAt) ? { ...a, status: "pending", decision: null, decided_by: null, decided_at: null } : a));
    }
    for (const o of fx.tables.session_output) if (!after(o.created_at, cutAt)) insert(db, "session_output", placed(o));
  })();
  for (const t of triggers) db.exec(t.sql);
  db.close();

  for (const f of fx.files) {
    if (f.at !== undefined && f.at > now) continue;
    const [root, ...rest] = f.path.split("/");
    const path = join(root === "checkout" ? checkout : dataDir, ...rest);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, String(place(f.text)));
  }

  const store = new Store({ dataDir });
  const recorded = (kind: string): Row[] =>
    store
      .prepare<[string, number], string>("SELECT payload_json FROM events WHERE kind = ? AND id >= ? ORDER BY id")
      .pluck()
      .all(kind, firstNewId)
      .map((p) => JSON.parse(p) as Row);
  return { store, dataDir, checkout, cutAt, now, firstNewId, place: (t) => String(place(t)), recorded, close: () => store.close() };
}
