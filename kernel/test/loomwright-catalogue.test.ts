// lc-3 (AC1/AC4/AC8 data, AC12 kernel half): the cockpit's read projection (`src/loomwright/catalogue.ts`) and the
// two read-only fields it adds to lc-2's GET reads (`src/console/loomwright.ts`): `actions` on
// `GET /loomwright/workspaces/:id`, `running` on it and on each `GET /loomwright/overview` row.
//
// A real `Store`, a temp workspace (a real git checkout for the route cases), the 18.3.0 pinned cockpit and injected
// run-state reads and session starts: never a live session, a real Loomwright install or a model. Each pin names the
// mutation it must fail under (the brief's `## Pin mutations`).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getApproval } from "../src/approvals/store.js";
import type { RunStateRead } from "../src/automate/run-state.js";
import { LOOMWRIGHT_COCKPIT_ROUTES, loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { cockpitActionsOf, setCockpitMode, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget, LoomwrightActionRunRow } from "../src/loomwright/actions.js";
import { cockpitCatalogueOf, workspaceRunningOf } from "../src/loomwright/catalogue.js";
import type { CockpitCatalogueEntry, WorkspaceRunning } from "../src/loomwright/catalogue.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { CockpitAction, ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const WS = 7;
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };

const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const LIVE: RunStateRead = { ok: true, runs: [{ run_id: "run-1", title: "t", status: "running", current: null, pause_reason: null }], lock: { held: true, pid: 1 } };
const UNREADABLE: RunStateRead = { ok: false, reason: "run_folder_unreadable" };

let tmp: string;
let workspace: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lw-catalogue-"));
  workspace = join(tmp, "my-project");
  install = join(tmp, "loomwright");
  mkdirSync(workspace);
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "janitor-report.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The command names 18.3.0's pinned table lists. */
const PINNED_NAMES = Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands);

/** The install's parsed contract command list (name + one-line description). */
const commandsOf = (names: readonly string[]) => names.map((name) => ({ name, description: `${name} does its thing` }));

/** 18.3.0's pinned cockpit for `names` (an install with no cockpit fields). */
function pinned(names: readonly string[] = PINNED_NAMES): ResolvedCockpitContract {
  return resolveCockpitContract({ plugin_version: "18.3.0", commands: names.map((name) => ({ name })) });
}

/** The pinned cockpit with hand-declared guarded actions (`source: contract`). */
function declared(actions: Partial<CockpitAction>[]): ResolvedCockpitContract {
  return {
    ...pinned(),
    actions: actions.map((a) => ({
      name: "janitor-act",
      report: "janitor",
      script: "scripts/janitor-report.sh",
      args: ["act", "--confirm", "<ids>"],
      effect: "local-write" as const,
      manual_only: false,
      never_from_host: false,
      needs_input: [],
      refuses: null,
      ...a,
      source: "contract" as const,
    })),
  };
}

function deps(contract: ResolvedCockpitContract, runState: () => RunStateRead = () => IDLE): CockpitActionDeps {
  const fake = fakeEventSessions({ firstId: 100 });
  return {
    store,
    now: () => T0,
    targetOf: (id) => (id === WS ? ({ workspace: { id: WS, path: workspace }, installPath: install, contract } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no such saved workspace" }),
    sessions: fake.sessions,
    wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
    readRunState: runState,
    killSwitchEngaged: () => false,
  };
}

const targetOf = (contract: ResolvedCockpitContract): CockpitTarget => ({ workspace: { id: WS, path: workspace }, installPath: install, contract });

function catalogue(contract: ResolvedCockpitContract = pinned(), runState: () => RunStateRead = () => IDLE, names: readonly string[] = PINNED_NAMES): CockpitCatalogueEntry[] {
  return cockpitCatalogueOf(deps(contract, runState), targetOf(contract), commandsOf(names));
}

const entry = (list: readonly CockpitCatalogueEntry[], name: string): CockpitCatalogueEntry => {
  const found = list.find((e) => e.name === name);
  if (found === undefined) throw new Error(`no catalogue entry ${name}`);
  return found;
};

function insertRun(action: string, status: LoomwrightActionRunRow["status"], extra: { workspaceId?: number; sessionId?: number | null; outcome?: string | null } = {}): number {
  return Number(
    store
      .prepare(
        "INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (?, ?, NULL, 'owner', 'auto', NULL, ?, ?, ?, ?, ?)",
      )
      .run(extra.workspaceId ?? WS, action, extra.sessionId ?? null, status, extra.outcome ?? null, T0.toISOString(), status === "running" ? null : T0.toISOString()).lastInsertRowid,
  );
}

/** Every table the projection could write, counted. */
const writeCounts = () =>
  ["loomwright_action_runs", "loomwright_action_modes", "approvals", "events", "sessions"].map((t) => [t, store.prepare(`SELECT count(*) FROM ${t}`).pluck().get()]);

// ---- The catalogue (AC4, AC8 data) ----------------------------------------------------------------------------------

describe("cockpitCatalogueOf", () => {
  it("lists every cockpitActionsOf entry in contract order with its declared fields, a command's description, and nothing Studio adds", () => {
    const contract = pinned();
    const list = catalogue(contract);
    expect(list.map((e) => e.name)).toEqual(cockpitActionsOf(contract).map((a) => a.name));
    expect(list.map((e) => e.name)).toEqual([...PINNED_NAMES, "janitor-act"]);
    expect(entry(list, "backlog")).toEqual({
      name: "backlog",
      kind: "command",
      description: "backlog does its thing",
      effect: "outward",
      exclusive: false,
      needs_input: [],
      secret_input: false,
      refuses: null,
      report: null,
      source: "pinned",
      mode: "manual",
      forced_manual: null,
      handled_by: null,
      changes: "It may push branches and open or update pull requests for my-project on GitHub; it never merges.",
      last_run: null,
      unavailable: null,
      modules: [],
    });
    expect(entry(list, "automate")).toMatchObject({ kind: "command", effect: "outward", exclusive: true, unavailable: null });
    expect(entry(list, "agent-help").changes).toBe("It only reads my-project; it changes nothing.");
    expect(entry(list, "janitor")).toMatchObject({ effect: "local-write", forced_manual: "policy_blocked", handled_by: "janitor-act" });
    // setup's start form offers the fallback table's modules (18.3.0 declares no subcommands), each at setup's own effect.
    expect(entry(list, "setup").modules.map((m) => m.name)).toEqual(["base-branch", "providers", "rules", "statusline", "memory", "webhook", "observability"]);
    expect(entry(list, "setup").modules.every((m) => m.effect === "local-write")).toBe(true);
    // The kernel sends each module's aliases, so the app's picker seeding keeps no copy of SETUP_MODULE_ALIASES.
    expect(entry(list, "setup").modules.find((m) => m.name === "providers")?.aliases).toEqual(["providers-routing"]);
    expect(entry(list, "setup").modules.find((m) => m.name === "rules")?.aliases).toEqual([]);
  });

  it("the 18.3.0 janitor-act entry reads forced_manual manual_only, a guarded action with no description and its refuses line", () => {
    // Pin: deleting `if (action.manual_only) return "manual_only";` in actions.ts fails here.
    const list = catalogue();
    expect(entry(list, "janitor-act")).toEqual({
      name: "janitor-act",
      kind: "action",
      description: null,
      effect: "local-write",
      exclusive: false,
      needs_input: [],
      secret_input: false,
      refuses: "acts only on the picked row ids; never merges or pushes",
      report: "janitor",
      source: "pinned",
      mode: "manual",
      forced_manual: "manual_only",
      handled_by: null,
      changes: "It may change files in my-project on this Mac; it pushes nothing. Loomwright says it acts only on the picked row ids; never merges or pushes.",
      last_run: null,
      unavailable: null,
      modules: [],
    });
    // A stored mode is still served as stored; forced_manual says it applies as manual.
    expect(setCockpitMode(store, pinned(), WS, { action: "janitor-act", mode: "auto" }, T0).ok).toBe(true);
    expect(entry(catalogue(), "janitor-act")).toMatchObject({ mode: "auto", forced_manual: "manual_only" });
  });

  it("a command only the contract names (no pinned row, never seen by Studio) is an entry in manual with a null effect", () => {
    const names = [...PINNED_NAMES, "brand-new"];
    const list = catalogue(pinned(names), () => IDLE, names);
    expect(entry(list, "brand-new")).toMatchObject({
      kind: "command",
      description: "brand-new does its thing",
      effect: null,
      exclusive: false,
      source: null,
      mode: "manual",
      forced_manual: null,
      last_run: null,
      unavailable: null,
    });
    // A null effect reads as the strongest in the change sentence, as the Ask card does.
    expect(entry(list, "brand-new").changes).toContain("open or update pull requests for my-project");
    // A command the contract lists without a description answers null, never a placeholder.
    expect(entry(cockpitCatalogueOf(deps(pinned(names)), targetOf(pinned(names)), [{ name: "brand-new", description: null }]), "brand-new").description).toBeNull();
  });

  it("serves the owner's stored mode and a secret-input fix as forced_manual secret_input", () => {
    expect(setCockpitMode(store, pinned(), WS, { action: "backlog", mode: "ask" }, T0).ok).toBe(true);
    const withSecret: ResolvedCockpitContract = {
      ...pinned(),
      setup: { report: "setup", modules: [{ name: "webhook", fix: "setup", needs_owner_input: true, input_is_secret: true, source: "contract" }], source: "contract" },
    };
    const list = catalogue(withSecret);
    expect(entry(list, "backlog")).toMatchObject({ mode: "ask", forced_manual: null });
    expect(entry(list, "setup")).toMatchObject({ secret_input: true, forced_manual: "secret_input" });
  });

  it("a catalogue entry's changes equals the Ask card's sentence for the same action (a command, and a guarded action with refuses)", async () => {
    // Pin: setting `changes` to a literal string instead of `changesOf(...)` in catalogue.ts fails here.
    const contract = declared([{ name: "lane-remove", script: "scripts/janitor-report.sh", args: ["lane", "<lane>"], needs_input: ["lane"], refuses: "removes only the named lane" }]);
    const d = deps(contract);
    for (const [action, req] of [
      ["backlog", { args: ["--state", "follow_up"] }],
      ["lane-remove", { input: { lane: "L2" } }],
    ] as const) {
      expect(setCockpitMode(store, contract, WS, { action, mode: "ask" }, T0).ok).toBe(true);
      const r = await startCockpitAction(d, { workspaceId: WS, action, startedBy: "owner", ...req });
      if (!r.ok || r.mode !== "ask") throw new Error(JSON.stringify(r));
      const card = JSON.parse(getApproval(store, r.run.approval_id as number)!.payload_json) as { changes: string };
      expect(entry(cockpitCatalogueOf(d, targetOf(contract), commandsOf(PINNED_NAMES)), action).changes).toBe(card.changes);
    }
    expect(entry(cockpitCatalogueOf(d, targetOf(contract), commandsOf(PINNED_NAMES)), "lane-remove").changes).toContain("Loomwright says it removes only the named lane.");
  });

  it("last_run is the workspace's latest run of that action (any status), with its session id; another workspace's run is not it", () => {
    insertRun("backlog", "done", { outcome: "first" });
    const latest = insertRun("backlog", "failed", { sessionId: 42, outcome: "second" });
    insertRun("backlog", "running", { workspaceId: WS + 1 });
    insertRun("insights", "refused", { outcome: "kill_switch: engaged" });
    const list = catalogue();
    expect(entry(list, "backlog").last_run).toMatchObject({ id: latest, workspace_id: WS, action: "backlog", status: "failed", session_id: 42, outcome: "second" });
    expect(entry(list, "insights").last_run).toMatchObject({ status: "refused", outcome: "kill_switch: engaged" });
    expect(entry(list, "automate").last_run).toBeNull();
  });

  it("an exclusive action reads unavailable run_live while a cockpit run of it is running; a non-exclusive one never does", () => {
    // Pin: flipping `if (running !== undefined) return { error: "run_live"` → `if (running === null)` in actions.ts fails here.
    const id = insertRun("automate", "running");
    const list = catalogue();
    expect(entry(list, "automate").unavailable).toEqual({ error: "run_live", message: `a cockpit run of an exclusive action is still running in this workspace (run ${id})` });
    expect(entry(list, "supervisor").unavailable).toMatchObject({ error: "run_live" });
    expect(entry(list, "backlog").unavailable).toBeNull();
    expect(entry(list, "janitor-act").unavailable).toBeNull();
    // The run ends: the exclusive actions read available again.
    store.prepare("UPDATE loomwright_action_runs SET status = 'done', finished_at = ? WHERE id = ?").run(T0.toISOString(), id);
    expect(entry(catalogue(), "automate").unavailable).toBeNull();
  });

  it("an exclusive action reads run_live while Loomwright's run state is live and run_state_unreadable while it can't be read", () => {
    expect(entry(catalogue(pinned(), () => LIVE), "automate").unavailable).toMatchObject({ error: "run_live", message: expect.stringContaining("a Loomwright run is live") });
    expect(entry(catalogue(pinned(), () => UNREADABLE), "autonomous").unavailable).toMatchObject({ error: "run_state_unreadable", message: expect.stringContaining("run_folder_unreadable") });
    expect(entry(catalogue(pinned(), () => LIVE), "backlog").unavailable).toBeNull();
  });

  it("reads only: building it writes no row, starts no session and opens no card; the run state is read once", () => {
    insertRun("automate", "running");
    setCockpitMode(store, pinned(), WS, { action: "backlog", mode: "auto" }, T0);
    const before = writeCounts();
    let reads = 0;
    const d = deps(pinned(), () => (reads++, LIVE));
    cockpitCatalogueOf(d, targetOf(pinned()), commandsOf(PINNED_NAMES));
    expect(writeCounts()).toEqual(before);
    expect(reads).toBe(1);
    expect((d.sessions.startSession as unknown as { mock: { calls: unknown[] } }).mock.calls).toHaveLength(0);
    // A contract with no exclusive action never reads the run state at all.
    reads = 0;
    cockpitCatalogueOf(d, targetOf(pinned(["backlog"])), commandsOf(["backlog"]));
    expect(reads).toBe(0);
  });
});

// ---- What is running (AC1 data) ------------------------------------------------------------------------------------

/** A Loomwright run file in `checkout` (`.supervisor/automate/<id>.md`). */
function runFile(checkout: string, id: string, status: "running" | "paused" | "done"): void {
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(checkout, ".supervisor", "automate", `${id}.md`), [`# Automate Run: ${id}`, `## Status: ${status}`, "## Current", "- pause_reason: null", ""].join("\n"));
}

function insertSession(agent: string, status: string, cwd: string | null): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(agent, status, cwd).lastInsertRowid);
}

describe("workspaceRunningOf", () => {
  it("running.loomwright.run_ids lists every run file reading running, a lane's (…-L2) included, from the real run folder", () => {
    // Pin: filtering out run ids matching `-L<n>` in catalogue.ts fails here.
    runFile(workspace, "2026-12-03-100000-tickets", "running");
    runFile(workspace, "2026-12-03-100000-tickets-L2", "running");
    runFile(workspace, "2026-12-02-090000-old", "paused");
    runFile(workspace, "2026-12-01-090000-older", "done");
    // File-name order (`readRunState` sorts names): `…-L2.md` sorts before `….md`.
    expect(workspaceRunningOf(store, workspace)).toEqual({
      loomwright: { state: "live", run_ids: ["2026-12-03-100000-tickets-L2", "2026-12-03-100000-tickets"] },
      sessions: [],
    } satisfies WorkspaceRunning);
  });

  it("no run folder reads idle with no run ids; an unreadable run state reads as its error, never as idle", () => {
    expect(workspaceRunningOf(store, workspace).loomwright).toEqual({ state: "idle", run_ids: [] });
    expect(workspaceRunningOf(store, workspace, () => UNREADABLE).loomwright).toEqual({ error: "run_state_unreadable", message: "Loomwright's run state in this workspace can't be read (run_folder_unreadable)" });
    // An injected reader's reason is clipped to one line.
    const odd = workspaceRunningOf(store, workspace, () => ({ ok: false, reason: "a\nb\u0007c" })).loomwright;
    expect(odd).toEqual({ error: "run_state_unreadable", message: "Loomwright's run state in this workspace can't be read (a b c)" });
  });

  it("running.sessions holds a live session whose cwd is inside the workspace and not one outside it", () => {
    // Pin: dropping the `isInsidePath` filter in catalogue.ts fails here.
    mkdirSync(join(workspace, "sub"));
    mkdirSync(join(tmp, "my-project-other"));
    const atRoot = insertSession("wright", "running", workspace);
    const inside = insertSession("scout", "starting", join(workspace, "sub"));
    insertSession("wright", "running", join(tmp, "my-project-other"));
    insertSession("wright", "running", tmp);
    insertSession("wright", "running", null);
    insertSession("wright", "completed", workspace);
    insertSession("wright", "failed", join(workspace, "sub"));
    expect(workspaceRunningOf(store, workspace).sessions).toEqual([
      { id: atRoot, agent: "wright", status: "running" },
      { id: inside, agent: "scout", status: "starting" },
    ]);
  });

  it("reads only: no row is written", () => {
    runFile(workspace, "r1", "running");
    insertSession("wright", "running", workspace);
    const before = writeCounts();
    workspaceRunningOf(store, workspace);
    expect(writeCounts()).toEqual(before);
  });
});

// ---- The two GET reads (no new route) ------------------------------------------------------------------------------

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });

function checkout(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  git(path, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  writeFileSync(join(path, "README.md"), "hi\n");
  git(path, "add", "README.md");
  git(path, "commit", "-q", "-m", "init");
  return path;
}

function contract(): LoomwrightContract {
  return {
    plugin_name: "loomwright",
    plugin_version: "18.3.0",
    contract_schema_version: 1,
    agents: [],
    commands: ["setup", "backlog", "automate", "brand-new"].map((name) => ({ name, description: `${name}: one line` })),
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: HOST,
  } as unknown as LoomwrightContract;
}

function saveRow(path: string): number {
  return store
    .prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
    .pluck()
    .get(path, "acme/widgets", T0.toISOString(), T0.toISOString()) as number;
}

function register(over: Partial<LoomwrightCockpitDeps> = {}): void {
  const fake = fakeEventSessions({ firstId: 500 });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => tmp,
      resolveInstall: (path: string): ReportInstall => {
        if (path.endsWith("no-install")) throw new Error("no install here");
        return { installPath: install, contract: contract() };
      },
      reportRunner: async () => "{}",
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => IDLE,
      killSwitchEngaged: () => false,
      ...over,
    }),
  );
}

function req(params: Record<string, string>): ContributedRouteRequest {
  return { params, query: {}, body: undefined, store, now: () => T0 } as ContributedRouteRequest;
}

function route(method: string, path: string): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === path);
  if (found === undefined) throw new Error(`no route ${method} ${path}`);
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

describe("GET /loomwright/workspaces/:id and GET /loomwright/overview carry the projection", () => {
  it("D203: the Manager's answers take a page size and a start, and refuse anything else in words", async () => {
    register();
    const id = saveRow(checkout(join(tmp, "answers")));
    const read = (query: Record<string, string>) => route("GET", "/loomwright/workspaces/:id/manager/answers")({ ...req({ id: String(id) }), query });
    for (const n of [1, 2, 3]) store.prepare("INSERT INTO events (at, kind, payload_json) VALUES (?, 'run_question_answered', ?)").run(T0.toISOString(), JSON.stringify({ workspace_id: id, answer: `a${n}` }));
    const all = await read({});
    expect(all).toMatchObject({ status: 200, body: { workspace_id: id, total: 3, handed: 0, suggestions: [] } });
    const rows = (all.body as { answers: { id: number }[] }).answers;
    expect(rows).toHaveLength(3);
    expect((await read({ limit: "1", before: String(rows[0]?.id) })).body).toMatchObject({ total: 3, answers: [{ id: rows[1]?.id }] });
    const wrong: Record<string, string>[] = [{ limit: "0" }, { limit: "101" }, { limit: "x" }, { before: "0" }, { before: "-3" }, { before: "1e9" }];
    for (const query of wrong) expect(await read(query), JSON.stringify(query)).toMatchObject({ status: 400, body: { error: "invalid_input" } });
  });

  it("the workspace read adds actions (the catalogue) and running; each overview row adds running and no actions", async () => {
    register({ readRunState: () => LIVE });
    const ws = checkout(join(tmp, "widgets"));
    const id = saveRow(ws);
    const session = insertSession("wright", "running", ws);
    const run = insertRun("backlog", "done", { workspaceId: id, sessionId: session });
    const one = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(id) }));
    expect(one.status).toBe(200);
    const body = one.body as { actions: CockpitCatalogueEntry[]; running: WorkspaceRunning; bodies: unknown };
    // Every card comes from the contract's list: the command Studio has never seen is there, in manual.
    expect(body.actions.map((a) => a.name)).toEqual(["setup", "backlog", "automate", "brand-new", "janitor-act"]);
    expect(entry(body.actions, "brand-new")).toMatchObject({ description: "brand-new: one line", effect: null, mode: "manual", forced_manual: null });
    expect(entry(body.actions, "backlog")).toMatchObject({ description: "backlog: one line", last_run: { id: run, session_id: session } });
    expect(entry(body.actions, "automate").unavailable).toMatchObject({ error: "run_live" });
    expect(entry(body.actions, "janitor-act")).toMatchObject({ forced_manual: "manual_only", description: null });
    expect(body.running).toEqual({ loomwright: { state: "live", run_ids: ["run-1"] }, sessions: [{ id: session, agent: "wright", status: "running" }] });
    expect(body.bodies).toEqual({});

    const overview = await route("GET", "/loomwright/overview")(req({}));
    const row = (overview.body as { workspaces: Record<string, unknown>[] }).workspaces[0] as Record<string, unknown>;
    expect(row).toMatchObject({ workspace_id: id, running: body.running });
    expect(row).not.toHaveProperty("actions");
    // The workspace read is the overview row plus its own fields, nothing renamed.
    const { actions: _a, bodies: _b, stale_bodies: _s, ...rest } = one.body as Record<string, unknown>;
    expect(rest).toEqual(row);
  });

  it("each report state on both reads carries its declared scope, read only; null when the contract does not say (the 18.3.0 pin)", async () => {
    const scoped = (name: string, scope: string | null) => ({ name, script: `scripts/${name}.sh`, args: [], schema_version: null, typical_seconds: null, host_mode_safe: "unknown" as const, scope });
    const declaredScopes = {
      ...contract(),
      cockpit: { reports: [scoped("feature-scorecard", "project"), scoped("machine-load", "machine"), scoped("loop-evidence", null)], actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] },
    } as unknown as LoomwrightContract;
    register({ resolveInstall: (): ReportInstall => ({ installPath: install, contract: declaredScopes }) });
    const id = saveRow(checkout(join(tmp, "widgets")));
    const before = writeCounts();
    const one = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(id) }));
    const scopes = (body: unknown) => Object.fromEntries((body as { reports: { report: string; scope: unknown }[] }).reports.map((r) => [r.report, r.scope]));
    expect(scopes(one.body)).toEqual({ "feature-scorecard": "project", "machine-load": "machine", "loop-evidence": null });
    const overview = await route("GET", "/loomwright/overview")(req({}));
    expect(scopes((overview.body as { workspaces: unknown[] }).workspaces[0])).toEqual(scopes(one.body));
    expect(writeCounts()).toEqual(before);

    unregister.splice(0).forEach((u) => u());
    register();
    const pinnedRead = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(id) }));
    const pinnedScopes = scopes(pinnedRead.body);
    expect(Object.keys(pinnedScopes)).toEqual(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.reports.map((r) => r.name));
    expect(Object.values(pinnedScopes).every((s) => s === null)).toBe(true);
  });

  it("a workspace with no resolved contract answers actions [] (and still its running); a missing folder too", async () => {
    register();
    const noInstall = checkout(join(tmp, "no-install"));
    const missing = join(tmp, "gone");
    for (const path of [noInstall, missing]) {
      const id = saveRow(path);
      const one = await route("GET", "/loomwright/workspaces/:id")(req({ id: String(id) }));
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ actions: [], running: { loomwright: { state: "idle", run_ids: [] }, sessions: [] } });
      expect((one.body as { loomwright: { error: string } }).loomwright.error).toBe(path === missing ? "workspace_unavailable" : "loomwright_unavailable");
    }
  });

  it("the reads write nothing, and lc-3 added no route (the twelfth and thirteenth are lc-6's run list and lc-9's run details)", async () => {
    register();
    const id = saveRow(checkout(join(tmp, "widgets")));
    insertRun("automate", "running", { workspaceId: id });
    const before = writeCounts();
    await route("GET", "/loomwright/workspaces/:id")(req({ id: String(id) }));
    await route("GET", "/loomwright/overview")(req({}));
    expect(writeCounts()).toEqual(before);
    expect(LOOMWRIGHT_COCKPIT_ROUTES).toHaveLength(74);
    expect(LOOMWRIGHT_COCKPIT_ROUTES.slice(-62)).toEqual([
      { method: "GET", path: "/loomwright/workspaces/:id/automate-runs" },
      { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id" },
      { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id/metrics" },
      { method: "GET", path: "/loomwright/workspaces/:id/manager" },
      { method: "PUT", path: "/loomwright/workspaces/:id/manager" },
      { method: "POST", path: "/loomwright/workspaces/:id/manager/offer" },
      { method: "GET", path: "/loomwright/workspaces/:id/manager/questions" },
      { method: "PUT", path: "/loomwright/workspaces/:id/manager/questions" },
      { method: "PUT", path: "/loomwright/workspaces/:id/manager/help-hold" },
      { method: "GET", path: "/loomwright/workspaces/:id/manager/answers" },
      { method: "GET", path: "/loomwright/machine-watch" },
      { method: "PUT", path: "/loomwright/machine-watch" },
      { method: "GET", path: "/loomwright/workspaces/:id/lanes" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/answer" },
      { method: "GET", path: "/loomwright/workspaces/:id/lanes/:run_id" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/stop" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/continue" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/tell" },
      { method: "GET", path: "/loomwright/workspaces/:id/lanes/tell/:note" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/guard-off-relaunch" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/network-retry" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/recheck" },
      { method: "POST", path: "/loomwright/workspaces/:id/lanes/parallel" },
      { method: "GET", path: "/loomwright/lane-sessions" },
      { method: "GET", path: "/loomwright/lane-sessions/:session/log" },
      { method: "GET", path: "/loomwright/workspaces/:id/ready-check" },
      { method: "POST", path: "/loomwright/workspaces/:id/ready-check" },
      { method: "POST", path: "/loomwright/workspaces/:id/ready-check/pull" },
      { method: "GET", path: "/loomwright/plugin-update" },
      { method: "POST", path: "/loomwright/plugin-update" },
      { method: "PUT", path: "/loomwright/plugin-update/unattended" },
      { method: "POST", path: "/loomwright/plugin-update/hold" },
      { method: "POST", path: "/loomwright/plugin-update/hold/cancel" },
      { method: "POST", path: "/loomwright/plugin-update/hold/stop" },
      { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap" },
      { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap/policy" },
      { method: "PUT", path: "/loomwright/workspaces/:id/merge-overlap/policy" },
      { method: "GET", path: "/loomwright/merge-overlap/pr" },
      { method: "GET", path: "/loomwright/workspaces/:id/wave-mode" },
      { method: "PUT", path: "/loomwright/workspaces/:id/wave-mode" },
      { method: "GET", path: "/loomwright/workspaces/:id/merge-mode" },
      { method: "PUT", path: "/loomwright/workspaces/:id/merge-mode" },
      { method: "GET", path: "/loomwright/workspaces/:id/cleanup-mode" },
      { method: "PUT", path: "/loomwright/workspaces/:id/cleanup-mode" },
      { method: "GET", path: "/loomwright/workspaces/:id/risk-paths" },
      { method: "PUT", path: "/loomwright/workspaces/:id/risk-paths" },
      { method: "GET", path: "/loomwright/workspaces/:id/append-files" },
      { method: "PUT", path: "/loomwright/workspaces/:id/append-files" },
      { method: "GET", path: "/loomwright/workspaces/:id/lane-default" },
      { method: "PUT", path: "/loomwright/workspaces/:id/lane-default" },
      { method: "GET", path: "/loomwright/workspaces/:id/item-refresh" },
      { method: "PUT", path: "/loomwright/workspaces/:id/item-refresh" },
      { method: "GET", path: "/loomwright/workspaces/:id/parallel-resolve" },
      { method: "GET", path: "/loomwright/workspaces/:id/ai-routing" },
      { method: "PUT", path: "/loomwright/workspaces/:id/ai-routing" },
      { method: "POST", path: "/loomwright/workspaces/:id/ai-routing/grants" },
      { method: "GET", path: "/loomwright/workspaces/:id/pr-reviewers" },
      { method: "GET", path: "/loomwright/doing" },
      { method: "GET", path: "/loomwright/doing/step" },
      { method: "GET", path: "/loomwright/doing/ask" },
      { method: "POST", path: "/loomwright/doing/ask" },
      { method: "POST", path: "/loomwright/doing/ask/stop" },
    ]);
    expect(loomwrightPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(LOOMWRIGHT_COCKPIT_ROUTES.map((r) => `${r.method} ${r.path}`));
  });
});
