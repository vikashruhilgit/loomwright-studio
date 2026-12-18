// D144 (live, 2026-12-18 02:18–02:45Z): a triage session ran Loomwright's `automate-helpers.sh dismissed-decide <run>.md
// <draft> drop` 353 times, appending a Progress line to each of 46 long-finished run files. The Manager's run sweep read
// "finished at or after set_at" from the run file's mtime, so it queued 46 `lw-manager-run:3:<run_id>:done` wakes
// (queue ids 15710 on) and the kernel started 46 Manager sessions, one a minute. Pinned here: a park or finish is dated
// by the kernel's own record of what it last saw, so a write to an old run file wakes nobody, and a genuine park or
// finish still wakes once, across a restart too.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { QUESTION_TOOLS, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { RUN_FILE_SWEEP_MS, resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { RUN_STATES_SEEN_EVENT, runCreatedAt, runStateChanges } from "../src/automate/run-states-seen.js";
import { readRunState } from "../src/automate/run-state.js";
import { Store } from "../src/store/index.js";

const SET_AT = new Date("2026-12-15T16:48:33.989Z");
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.28.0", rows: parseCatalog("AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp") };
/** One of the 46: created 2026-10-27, done since 2026-10-27. */
const OLD = "automate-2026-10-28-145528";
const NEW = "automate-2026-12-18-090000";

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
/** The sweep's clock: each `sweep()` moves it past the run-file throttle. */
let clock: number;

const dir = (): string => join(checkout, ".supervisor", "automate");

function openStore(): void {
  store = new Store({ dataDir: join(tmp, "data") });
}

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d144-"));
  openStore();
  checkout = join(tmp, "work", "loomwright");
  mkdirSync(dir(), { recursive: true });
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, SET_AT.toISOString(), SET_AT.toISOString()).lastInsertRowid);
  const charter = {
    id: MANAGER,
    display_name: "LW Manager",
    avatar: { shape: "turtle", hue: "crew-teal" },
    persona: "The Manager for a Loomwright project.",
    duties: ["Keep track of the project's runs."],
    boundaries: ["Never merges."],
    model: "claude-sonnet-5-5",
    permission_mode: "default",
    tool_policy: { allowedTools: ["Read", ...allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"])], allowedBashPrefixes: [], never: ["gh_api_write"] },
    limits: { sessions_at_once: 1 },
    workspaces: [],
  };
  expect(createAgent(store, store.dataDir, charter, { by: "owner" }, SET_AT).ok).toBe(true);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, SET_AT.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [] }, CATALOG, SET_AT)).toEqual({ ok: true });
  clock = Date.parse("2026-12-18T02:00:00.000Z");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A run file in the shape Loomwright writes: created at `created` (its first Progress line), then `status`. */
function runFile(id: string, created: string, status: "running" | "paused" | "done", reason = "null", progress: readonly string[] = []): void {
  const lines = [
    `# Automate Run: ${id} — one item`,
    `## Status: ${status}`,
    "## Run Config",
    "- mode: safe | limit: 1",
    "## Queue",
    `- [${status === "done" ? "x" : " "}] .supervisor/requirements/a.md`,
    "## Current",
    `- item: .supervisor/requirements/a.md | status: ${status === "done" ? "done" : reason} | pr: https://github.com/o/r/pull/746 | branch: feature/a`,
    `- pause_reason: ${reason}`,
    "## Progress",
    `- ${created} intake folder .supervisor/requirements → 1 item`,
    ...progress,
    "",
  ];
  writeFileSync(join(dir(), `${id}.md`), lines.join("\n"));
}

/** The old finished run, with its mtime back at its finish, as it sat for weeks. */
function oldDoneRun(): void {
  runFile(OLD, "2026-10-28T09:25:28Z", "done", "null", ["- 2026-10-28T16:20:25Z auto-finalized: queue empty after closeout"]);
  const finished = new Date("2026-10-28T16:20:25Z");
  utimesSync(join(dir(), `${OLD}.md`), finished, finished);
}

/** What `dismissed-decide <run>.md <draft> drop` does to a run file: one more Progress line, now. */
function dismissedDecide(id: string, at = "2026-12-18T02:18:11Z"): void {
  appendFileSync(join(dir(), `${id}.md`), `- ${at} dismissed: drop ${id}--03-x--dismissed-18caf6e6.md — a finding\n`);
}

function sweep(): number {
  clock += RUN_FILE_SWEEP_MS + 1_000;
  return wakeManagersOnRunEvents(store, new Date(clock), CATALOG);
}

const runWakes = (): string[] => store.prepare<[], string>("SELECT source_ref FROM event_queue WHERE source_ref LIKE 'lw-manager-run:%' ORDER BY id").pluck().all();

/** A kernel restart: the store reopened, the in-process record gone. */
function restart(): void {
  store.close();
  openStore();
  resetRunFileSweep();
}

describe("a write to a long-finished run file wakes nobody (the live burst)", () => {
  it("at the first sweep after the fix is installed (no record yet): an old run whose file was just appended to", () => {
    oldDoneRun();
    dismissedDecide(OLD);
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([]);
  });

  it("after the sweep saw it done: the append, more appends and a restart each wake nobody", () => {
    oldDoneRun();
    expect(sweep()).toBe(0);
    dismissedDecide(OLD);
    expect(sweep()).toBe(0);
    dismissedDecide(OLD, "2026-12-18T02:19:58Z");
    restart();
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([]);
  });

  it("an old parked run's file appended to wakes nobody either (a park is dated the same way)", () => {
    runFile(OLD, "2026-10-28T09:25:28Z", "paused", "awaiting_go");
    const parked = new Date("2026-10-28T16:20:25Z");
    utimesSync(join(dir(), `${OLD}.md`), parked, parked);
    dismissedDecide(OLD);
    expect(sweep()).toBe(0);
    dismissedDecide(OLD, "2026-12-18T02:19:58Z");
    restart();
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([]);
  });

  it("an old run file with no timestamped Progress line is never dated by its mtime", () => {
    writeFileSync(join(dir(), `${OLD}.md`), `# Automate Run: ${OLD} — one item\n## Status: done\n## Current\n- item: a.md | status: done | pr: null | branch: null\n- pause_reason: null\n`);
    expect(sweep()).toBe(0);
  });

  it("an old run file pulled in from the meta branch (new to the folder, fresh mtime) wakes nobody", () => {
    expect(sweep()).toBe(0);
    runFile(OLD, "2026-10-28T09:25:28Z", "done", "null", ["- 2026-10-28T16:20:25Z auto-finalized: queue empty after closeout"]);
    expect(sweep()).toBe(0);
  });
});

describe("a genuine park or finish still wakes, once", () => {
  it("a run the sweep saw running that finishes wakes once; appends, repeat sweeps and a restart do not wake it again", () => {
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    expect(sweep()).toBe(0);
    runFile(NEW, "2026-12-18T01:00:00Z", "done", "null", ["- 2026-12-18T02:30:00Z auto-finalized: queue empty after closeout"]);
    expect(sweep()).toBe(1);
    dismissedDecide(NEW, "2026-12-18T02:40:00Z");
    expect(sweep()).toBe(0);
    restart();
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([`lw-manager-run:${ws}:${NEW}:done`]);
  });

  it("a park, then a different park, each wake once; an append to the parked file does not", () => {
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    sweep();
    runFile(NEW, "2026-12-18T01:00:00Z", "paused", "awaiting_merge");
    expect(sweep()).toBe(1);
    dismissedDecide(NEW, "2026-12-18T02:40:00Z");
    expect(sweep()).toBe(0);
    runFile(NEW, "2026-12-18T01:00:00Z", "paused", "awaiting_go");
    expect(sweep()).toBe(1);
    expect(runWakes()).toEqual([`lw-manager-run:${ws}:${NEW}:paused:awaiting_merge`, `lw-manager-run:${ws}:${NEW}:paused:awaiting_go`]);
  });

  it("a run that finishes while the kernel is stopped wakes at the first sweep after the restart (the record survives)", () => {
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    sweep();
    store.close();
    runFile(NEW, "2026-12-18T01:00:00Z", "done");
    clock += 3_600_000;
    openStore();
    resetRunFileSweep();
    expect(sweep()).toBe(1);
    expect(runWakes()).toEqual([`lw-manager-run:${ws}:${NEW}:done`]);
  });

  it("a new run created and parked between two sweeps wakes (dated by its creation line)", () => {
    expect(sweep()).toBe(0);
    runFile(NEW, new Date(clock + 10_000).toISOString().replace(/\.\d+Z$/, "Z"), "paused", "awaiting_merge");
    expect(sweep()).toBe(1);
  });

  it("a change seen only against a record older than the settings wakes nobody (no backfill)", () => {
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    sweep();
    runFile(NEW, "2026-12-18T01:00:00Z", "done");
    clock += 3_600_000;
    expect(setQuestionSettings(store, ws, { allowed_kinds: [] }, CATALOG, new Date(clock + 60_000))).toEqual({ ok: true });
    clock += 60_000;
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([]);
  });
});

describe("a kill between the wakes and the record loses no wake (invariant 2, PR #528 review)", () => {
  it("a read that is never recorded (the sweep died after reading) finds the same change again, and the queue dedupes", () => {
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    sweep();
    runFile(NEW, "2026-12-18T01:00:00Z", "done");
    const read = (): readonly string[] => {
      const r = readRunState(checkout);
      if (!r.ok) throw new Error(r.reason);
      return runStateChanges(store, ws, checkout, r.runs, SET_AT.toISOString(), new Date(clock)).changed.map((run) => run.run_id);
    };
    // Killed after the read, before any wake or record: nothing was noted.
    expect(read()).toEqual([NEW]);
    restart();
    expect(read()).toEqual([NEW]);
    // The sweep that runs to the end wakes it once and records it.
    expect(sweep()).toBe(1);
    expect(sweep()).toBe(0);
    expect(runWakes()).toEqual([`lw-manager-run:${ws}:${NEW}:done`]);
  });
});

describe("the record", () => {
  it("holds only the runs not done, and is written only when they change", () => {
    oldDoneRun();
    runFile(NEW, "2026-12-18T01:00:00Z", "running");
    sweep();
    sweep();
    const rows = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all(RUN_STATES_SEEN_EVENT);
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0] as string)).toMatchObject({ workspace_id: ws, open: { [NEW]: "running" } });
    expect(Object.keys((JSON.parse(rows[0] as string) as { open: object }).open)).toEqual([NEW]);
  });

  it("a run's creation is its first timestamped Progress line, which an append never moves", () => {
    oldDoneRun();
    dismissedDecide(OLD);
    expect(runCreatedAt(join(dir(), `${OLD}.md`))).toBe(Date.parse("2026-10-28T09:25:28Z"));
  });
});
