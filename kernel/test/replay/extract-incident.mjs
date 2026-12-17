#!/usr/bin/env node
// Turn one live incident into a committed replay fixture (see ./README.md).
//
//   node test/replay/extract-incident.mjs <studio.db COPY> <spec.json> <out fixture.json>
//
// Reads a BACKUP COPY of studio.db (opened read-only; a path under ~/.loomwright-studio is refused), the run's checkout
// and the kernel's run-step folders (reads only), and writes one JSON file: the rows of one linked run inside the spec's
// window, every row scrubbed (home paths become placeholders, e-mails and tokens are replaced, account fields dropped).
// Nothing is written anywhere but <out>.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";

const [dbPath, specPath, outPath] = process.argv.slice(2);
if (dbPath === undefined || specPath === undefined || outPath === undefined) {
  console.error("usage: extract-incident.mjs <studio.db copy> <spec.json> <out fixture.json>");
  process.exit(2);
}
const HOME = homedir();
const LIVE_DATA = join(HOME, ".loomwright-studio");
if (resolve(dbPath).startsWith(LIVE_DATA)) {
  console.error("refusing the live studio.db: back it up first (sqlite3 -readonly ~/.loomwright-studio/studio.db \".backup <dir>/studio.db\")");
  process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, "utf8"));
const RUN = spec.run;
const CHECKOUT = spec.checkout ?? join(HOME, "studio-work", "loomwright");
const DATA = spec.data_dir ?? LIVE_DATA;

/** The login name, replaced as a whole word only: a public repo slug (`<owner>git/loomwright`) keeps its GitHub name. */
const USER = userInfo().username;
/** Scrub one string: placeholders for the machine's paths, then personal data and secrets. */
function scrub(text) {
  if (typeof text !== "string") return text;
  return text
    .split(CHECKOUT).join("{{CHECKOUT}}")
    .split(DATA).join("{{DATA}}")
    .split(HOME).join("{{HOME}}")
    .replace(/\/(private\/)?var\/folders\/[^/\s"'\\]+\/[^/\s"'\\]*/g, "/var/folders/xx/yy")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g, "owner@example.invalid")
    .replace(/\b(gh[pousr]_|github_pat_)[A-Za-z0-9_]{10,}/g, "{{TOKEN}}")
    .replace(/\bsk-ant-[A-Za-z0-9_-]{10,}/g, "{{TOKEN}}")
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "{{TOKEN}}")
    .replace(/\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{20,}/gi, "$1 {{TOKEN}}")
    .replace(new RegExp(`\\b${USER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "owner");
}
/** A JSON value with every string in it scrubbed (keys too). */
const scrubDeep = (v) =>
  typeof v === "string" ? scrub(v) : Array.isArray(v) ? v.map(scrubDeep) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [scrub(k), scrubDeep(x)])) : v;
/** A row with its JSON columns scrubbed leaf by leaf (so a scrub never breaks the JSON), every other text column as text. */
const scrubRow = (row) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => {
      if (typeof v === "string" && k.endsWith("_json")) {
        try {
          return [k, JSON.stringify(scrubDeep(JSON.parse(v)))];
        } catch {
          // Not JSON: scrubbed as text below.
        }
      }
      return [k, scrub(v)];
    }),
  );

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const { from_id: FROM, to_id: TO } = spec.window;
// History kinds are read from here (default: the window's start), so the oldest wait or step still open in the window is in.
const HFROM = spec.history_from_id ?? FROM;
const atOf = (id) => db.prepare("SELECT at FROM events WHERE id >= ? ORDER BY id LIMIT 1").pluck().get(id);
const T0 = atOf(HFROM);
const T1 = atOf(TO);
const laneRun = db.prepare("SELECT * FROM lane_runs WHERE parent_run_id = ?").get(RUN);
if (laneRun === undefined) throw new Error(`no lane_runs row for ${RUN}`);
const ofRun = (p) => p !== null && typeof p === "object" && (p.run_id === RUN || p.parent_run_id === RUN || p.lane_run === laneRun.id);
const parse = (j) => {
  try {
    return JSON.parse(j ?? "null");
  } catch {
    return null;
  }
};

// The run's kernel steps (whole history: the ledger is replayed from the start).
const stepIds = new Set(
  db.prepare("SELECT json_extract(payload_json, '$.step') FROM events WHERE kind = 'run_step_started' AND json_extract(payload_json, '$.run_id') = ? AND id <= ?").pluck().all(RUN, TO),
);
// The run's queue rows (coordinator wakes and run launches) and its kernel run sessions.
const queue = db
  .prepare("SELECT * FROM event_queue WHERE (source_ref LIKE ? OR payload_json LIKE ?) AND enqueued_at <= ? AND (enqueued_at >= ? OR done_at IS NULL OR done_at >= ?)")
  .all(`lw-coordinator-wake:${laneRun.id}:%`, `%"run_id":"${RUN}"%`, T1, T0, T0);
const queueIds = new Set(queue.map((q) => q.id));
const workSteps = db
  .prepare(`SELECT * FROM work_steps WHERE key IN (${[...queueIds].map(() => "?").join(", ") || "''"})`)
  .all(...[...queueIds].map((id) => `event:${id}:automate-run`));
const sessionIds = new Set([laneRun.coordinator_session, ...(spec.sessions ?? [])]);
for (const w of workSteps) {
  const s = parse(w.result_json)?.session_id;
  if (typeof s === "number") sessionIds.add(s);
}

const approvals = db
  .prepare(
    `SELECT * FROM approvals WHERE requested_at <= ? AND (requested_at >= ? OR decided_at IS NULL OR decided_at >= ?) AND json_valid(payload_json)
       AND (json_extract(payload_json, '$.lane_run') = ? OR json_extract(payload_json, '$.parent_run_id') = ? OR json_extract(payload_json, '$.run_id') = ?)`,
  )
  .all(T1, T0, T0, laneRun.id, RUN, RUN);
const approvalIds = new Set(approvals.map((a) => a.id));

// History kinds: every event of the run up to the window's end. Window kinds: only inside the window.
const HISTORY = new Set(spec.history_kinds);
const WINDOW = new Set(spec.window_kinds);
const events = [];
for (const e of db.prepare("SELECT * FROM events WHERE id BETWEEN ? AND ? ORDER BY id").iterate(Math.min(HFROM, FROM), TO)) {
  const p = parse(e.payload_json);
  const inWindow = e.id >= FROM;
  let keep = false;
  if (HISTORY.has(e.kind)) {
    if (e.kind.startsWith("run_step_")) keep = stepIds.has(p?.step) || ofRun(p);
    else if (e.kind === "event_enqueued") keep = queueIds.has(p?.queue_id);
    else if (e.kind === "session_status") keep = sessionIds.has(e.session_id);
    else if (e.kind.startsWith("approval_")) keep = approvalIds.has(p?.id) || ofRun(p);
    else keep = ofRun(p);
    if (keep && p?.step !== undefined && e.kind.startsWith("run_step_") && p.run_id === undefined) keep = stepIds.has(p.step);
  }
  if (!keep && inWindow && WINDOW.has(e.kind)) keep = e.kind === "system_wake_detected" || ofRun(p) || sessionIds.has(e.session_id);
  if (!keep && (spec.extra_event_ids ?? []).includes(e.id)) keep = true;
  if (keep) events.push(e);
}
for (const e of events) if (e.session_id !== null) sessionIds.add(e.session_id);
for (const e of events) if (e.kind === "run_step_started") sessionIds.add(parse(e.payload_json)?.session);

const sessions = db
  .prepare(`SELECT id, agent, task_id, status, model, pgid, started_at, ended_at, created_at, updated_at, loomwright_path, leader_started_at, kill_incomplete_at, cwd, auth_provider FROM sessions WHERE id IN (${[...sessionIds].map(() => "?").join(", ")})`)
  .all(...sessionIds);

// The run's workspace and its Loomwright action modes (the wake reads the automate mode).
const workspaces = db.prepare("SELECT * FROM saved_workspaces WHERE path = ?").all(CHECKOUT);
const actionModes = db.prepare(`SELECT * FROM loomwright_action_modes WHERE workspace_id IN (${workspaces.map((w) => w.id).join(", ") || "NULL"})`).all();
const sessionOutput = [];
for (const want of spec.session_output ?? []) {
  sessionOutput.push(...db.prepare("SELECT * FROM session_output WHERE session_id = ? AND seq BETWEEN ? AND ? ORDER BY seq").all(want.session, want.from_seq, want.to_seq));
}

// Files: the run file's head, and each listed step's exit status (with when it was written) and output tail.
const files = [];
const runFile = join(CHECKOUT, ".supervisor", "automate", `${RUN}.md`);
const head = readFileSync(runFile, "utf8").split("\n").slice(0, spec.run_file_head_lines ?? 8).join("\n");
files.push({ path: `checkout/.supervisor/automate/${RUN}.md`, text: `${scrub(head)}\n` });
for (const step of spec.step_files ?? []) {
  const dir = join(DATA, "run-steps", `step-${step}`);
  const exit = join(dir, "exit");
  if (existsSync(exit)) files.push({ path: `data/run-steps/step-${step}/exit`, text: readFileSync(exit, "utf8"), at: statSync(exit).mtime.toISOString() });
  const out = join(dir, "output.log");
  if (existsSync(out)) {
    const buf = readFileSync(out);
    files.push({ path: `data/run-steps/step-${step}/output.log`, text: scrub(buf.subarray(Math.max(0, buf.length - 16384)).toString("utf8")) });
  }
}

const fixture = {
  incident: spec.incident,
  about: spec.about,
  source: { db: "studio.db (backup copy, read-only)", run: RUN, window: spec.window, history_from_id: HFROM, extracted_by: "kernel/test/replay/extract-incident.mjs" },
  run: RUN,
  tables: {
    saved_workspaces: workspaces.map(scrubRow),
    loomwright_action_modes: actionModes.map(scrubRow),
    lane_runs: [scrubRow(laneRun)],
    sessions: sessions.map(scrubRow),
    events: events.map(scrubRow),
    event_queue: queue.map(scrubRow),
    work_steps: workSteps.map(scrubRow),
    approvals: approvals.map(scrubRow),
    session_output: sessionOutput.map(scrubRow),
  },
  files,
};
// One row per line, so a re-extraction diffs by row.
const rowsOf = (rows) => (rows.length === 0 ? "[]" : `[\n${rows.map((r) => `   ${JSON.stringify(r)}`).join(",\n")}\n  ]`);
const tables = Object.entries(fixture.tables).map(([k, v]) => `  ${JSON.stringify(k)}: ${rowsOf(v)}`).join(",\n");
const top = Object.entries(fixture).map(([k, v]) => (k === "tables" ? ` "tables": {\n${tables}\n }` : k === "files" ? ` "files": ${rowsOf(v)}` : ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`));
writeFileSync(outPath, `{\n${top.join(",\n")}\n}\n`);
const counts = Object.fromEntries(Object.entries(fixture.tables).map(([k, v]) => [k, v.length]));
console.log(`${outPath}: ${JSON.stringify(counts)}, files ${files.length}, ${statSync(outPath).size} bytes`);
