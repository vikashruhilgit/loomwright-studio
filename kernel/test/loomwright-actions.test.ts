// lc-2 (AC6-AC10, AC13 actions): the Loomwright cockpit's actions engine (`src/loomwright/actions.ts`) and its
// per-effect-class session policies (`src/loomwright/action-policy.ts`), with injected session starts, run-state
// reads and janitor runners: no live session, no token spent.
//
// Each pin below names the mutation it must fail under (the brief's `## Pin mutations`).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { studioClaimHolder } from "../src/sessions/kernel-env.js";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvalView, decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { engageKillSwitch } from "../src/api/kill-switch.js";
import type { RunStateRead } from "../src/automate/run-state.js";
import { loomwrightPart } from "../src/console/loomwright.js";
import {
  AUTOMATE_RUN_POLICY,
  COCKPIT_COMMAND_SCRIPT_NEEDS,
  COCKPIT_LOCAL_WRITE_POLICY,
  COCKPIT_POLICIES,
  COCKPIT_READ_POLICY,
  MERGE_PARKED_RUN_POLICY,
  REVIEW_PR_RUN_POLICY,
  COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS,
  HELD_LOOMWRIGHT_SCRIPTS,
  cockpitBlockedScripts,
  cockpitBlockedScriptsForStart,
  cockpitCommandPolicy,
  cockpitStartPolicy,
  undeclaredCommand,
} from "../src/loomwright/action-policy.js";
import {
  LOOMWRIGHT_ACTION_RUN_STATUSES,
  cockpitActionsOf,
  cockpitCommandPrompt,
  cockpitModesOf,
  endSignalEpisode,
  getCockpitRun,
  reconcileCockpitRuns,
  setCockpitMode,
  settleCockpitApproval,
  settleCockpitApprovals,
  startCockpitAction,
  stopCockpitRun,
} from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitStartRequest, CockpitTarget, GuardedRunner, LoomwrightActionRunRow } from "../src/loomwright/actions.js";
import { runJanitorScript } from "../src/loomwright/attempt-leftovers.js";
import type { JanitorRunner } from "../src/loomwright/attempt-leftovers.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { CockpitAction, ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { ALWAYS_HELD_TOOLS, classifyToolCall, decideToolUse } from "../src/sessions/policy.js";
import { AdmissionRefusedError } from "../src/sessions/types.js";
import type { SessionRow, ToolPolicy } from "../src/sessions/types.js";
import { appendEvent } from "../src/loop/internal.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-03T10:00:00.000Z");
const WS = 7;

let tmp: string;
let workspace: string;
let install: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-lw-actions-"));
  workspace = join(tmp, "my-project");
  install = join(tmp, "loomwright");
  mkdirSync(workspace);
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "janitor-report.sh"), "#!/bin/bash\n");
  writeFileSync(join(install, "scripts", "lane-remove.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** 18.3.0's pinned cockpit: every command name its table lists, resolved as an install with no cockpit fields would be. */
function pinned(): ResolvedCockpitContract {
  return resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
}

/** A hand-built resolved contract with declared guarded actions (`source: contract`). */
function declared(actions: Partial<CockpitAction>[], extra: Partial<ResolvedCockpitContract> = {}): ResolvedCockpitContract {
  const base = pinned();
  return {
    ...base,
    actions: actions.map((a) => ({
      name: "janitor-act",
      report: "janitor",
      script: "scripts/janitor-report.sh",
      args: ["act", "--confirm", "<ids>"],
      effect: "local-write",
      manual_only: false,
      never_from_host: false,
      needs_input: [],
      refuses: null,
      ...a,
      source: "contract" as const,
    })),
    ...extra,
  };
}

interface Env {
  deps: CockpitActionDeps;
  fake: ReturnType<typeof fakeEventSessions>;
  ended: LoomwrightActionRunRow[];
  setContract: (c: ResolvedCockpitContract) => void;
  setRunState: (r: RunStateRead) => void;
}

const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const LIVE: RunStateRead = { ok: true, runs: [{ run_id: "run-1", title: "t", status: "running", current: null, pause_reason: null }], lock: { held: true, pid: 1 } };
const UNREADABLE: RunStateRead = { ok: false, reason: "run_folder_unreadable" };

function env(overrides: Partial<CockpitActionDeps> = {}, contract: ResolvedCockpitContract = pinned()): Env {
  const fake = fakeEventSessions({ firstId: 100, result: "Backlog read." });
  const ended: LoomwrightActionRunRow[] = [];
  let current = contract;
  let runState = IDLE;
  const deps: CockpitActionDeps = {
    store,
    now: () => T0,
    targetOf: (id) => (id === WS ? ({ workspace: { id: WS, path: workspace }, installPath: install, contract: current } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no such saved workspace" }),
    sessions: fake.sessions,
    wrightSettings: () => ({ model: "claude-test-model", effort: "medium", permissionMode: "default" }),
    readRunState: () => runState,
    killSwitchEngaged: () => false,
    onRunEnd: (row) => ended.push(row),
    ...overrides,
  };
  return { deps, fake, ended, setContract: (c) => (current = c), setRunState: (r) => (runState = r) };
}

function setMode(action: string, mode: "manual" | "ask" | "auto", contract: ResolvedCockpitContract = pinned()): void {
  const r = setCockpitMode(store, contract, WS, { action, mode }, T0);
  expect(r.ok, JSON.stringify(r)).toBe(true);
}

const start = (e: Env, req: Partial<CockpitStartRequest> & { action: string }) => startCockpitAction(e.deps, { workspaceId: WS, startedBy: "owner", ...req });
const runRows = (): LoomwrightActionRunRow[] => store.prepare<[], LoomwrightActionRunRow>("SELECT * FROM loomwright_action_runs ORDER BY id").all();

// ---- AC6: the contract's actions, and only those ---------------------------------------------------------------

describe("AC6: every resolved command and declared action is a cockpit action; Studio adds none", () => {
  it("18.3.0's pinned cockpit: each command, then janitor-act, and nothing else", () => {
    const names = cockpitActionsOf(pinned()).map((a) => `${a.kind}:${a.name}`);
    const commands = Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((n) => `command:${n}`);
    expect(names).toEqual([...commands, "action:janitor-act"]);
    const janitor = cockpitActionsOf(pinned()).find((a) => a.name === "janitor-act");
    expect(janitor).toMatchObject({ manual_only: true, effect: "local-write", script: "scripts/janitor-report.sh" });
    expect(cockpitActionsOf(pinned()).find((a) => a.name === "automate")).toMatchObject({ exclusive: true, effect: "outward" });
  });

  it("an install with no commands and no actions has no cockpit actions", () => {
    expect(cockpitActionsOf(resolveCockpitContract({ plugin_version: "99.0.0", commands: [] }))).toEqual([]);
  });

  it("a command the contract drops is inert (action_unknown, nothing starts) and its stored mode row is kept", async () => {
    // Pin: resolving the start against the stored mode rows instead of the resolved contract would start it.
    const e = env();
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'lane-remove', 'auto', ?, 'owner')").run(WS, T0.toISOString());
    const r = await start(e, { action: "lane-remove" });
    expect(r).toMatchObject({ ok: false, error: "action_unknown" });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    expect(runRows()).toEqual([]);
    expect(store.prepare("SELECT mode FROM loomwright_action_modes WHERE workspace_id = ? AND action = 'lane-remove'").pluck().get(WS)).toBe("auto");
    // The modes listing names only the contract's actions; the dropped row stays stored.
    expect(cockpitModesOf(store, pinned(), WS).map((m) => m.action)).not.toContain("lane-remove");
  });

  it("an Ask card approved after the contract dropped its action ends inert, nothing runs", async () => {
    const e = env();
    setMode("backlog", "ask");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.run === null) throw new Error("expected a card");
    e.setContract(resolveCockpitContract({ plugin_version: "18.3.0", commands: [{ name: "janitor" }] }));
    decideApproval(store, { id: r.run.approval_id as number, decision: "once", by: "owner" }, T0);
    const s = await settleCockpitApproval(e.deps, r.run.id);
    expect(s?.row).toMatchObject({ status: "inert" });
    expect(s?.row.outcome).toMatch(/^action_unknown/);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("a workspace the deps do not know answers its refusal, no row", async () => {
    const e = env();
    expect(await startCockpitAction(e.deps, { workspaceId: 99, action: "backlog", startedBy: "owner" })).toMatchObject({ ok: false, error: "workspace_unknown" });
    expect(runRows()).toEqual([]);
  });
});

// ---- AC7: only the owner sets a mode ----------------------------------------------------------------------------

describe("AC7: the owner route is the only mode writer; no tool and no studio subcommand sets a mode", () => {
  it("the loomwright console part contributes no tool and no studio subcommand", () => {
    // Pin: adding a `studio` subcommand (or a tool) that writes loomwright_action_modes to the part fails here.
    expect(loomwrightPart.tools).toEqual([]);
    expect(loomwrightPart.subcommands ?? []).toEqual([]);
  });

  it("actions.ts is the one kernel module that writes loomwright_action_modes", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
      });
    const writers = files(src)
      .filter((f) => /(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|REPLACE\s+INTO)\s+loomwright_action_modes\b/i.test(readFileSync(f, "utf8")))
      .map((f) => relative(src, f));
    expect(writers).toEqual(["loomwright/actions.ts"]);
  });

  it("setCockpitMode writes set_by owner; an unknown action or a bad mode writes nothing", () => {
    expect(setCockpitMode(store, pinned(), WS, { action: "backlog", mode: "auto" }, T0)).toMatchObject({ ok: true });
    expect(store.prepare("SELECT mode, set_by, set_at FROM loomwright_action_modes WHERE workspace_id = ? AND action = 'backlog'").get(WS)).toEqual({ mode: "auto", set_by: "owner", set_at: T0.toISOString() });
    expect(setCockpitMode(store, pinned(), WS, { action: "lane-remove", mode: "auto" }, T0)).toMatchObject({ ok: false, error: "action_unknown" });
    expect(setCockpitMode(store, pinned(), WS, { action: "backlog", mode: "always" }, T0)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(setCockpitMode(store, pinned(), WS, "backlog=auto", T0)).toMatchObject({ ok: false, error: "invalid_input" });
    expect(store.prepare("SELECT count(*) FROM loomwright_action_modes").pluck().get()).toBe(1);
    const modes = cockpitModesOf(store, pinned(), WS);
    expect(modes.find((m) => m.action === "backlog")).toEqual({ action: "backlog", mode: "auto", stored: true, set_at: T0.toISOString(), forced_manual: null });
    expect(modes.find((m) => m.action === "janitor")).toEqual({ action: "janitor", mode: "manual", stored: false, set_at: null, forced_manual: "policy_blocked" });
    expect(modes.find((m) => m.action === "janitor-act")?.forced_manual).toBe("manual_only");
  });
});

// ---- AC8: the modes ---------------------------------------------------------------------------------------------

describe("AC8: manual, ask and auto", () => {
  it("manual (no stored mode), started by Wright: nothing runs, no row; one plain-words step with no kernel id, CLI line or \"run it yourself\"", async () => {
    const e = env();
    const r = await start(e, { action: "backlog", startedBy: "wright" });
    expect(r).toMatchObject({ ok: true, mode: "manual", run: null, forced_manual: null });
    if (!r.ok || r.mode !== "manual") throw new Error("expected manual");
    expect(r.step).toContain("my-project");
    expect(r.step).toContain("only your own Run starts it");
    expect(r.step).not.toMatch(/\/loomwright:|studio |\b\d+\b|--|yourself/);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    expect(runRows()).toEqual([]);
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("manual (no stored mode), started by the owner: the press is the consent, so it starts now with no card (never \"run it yourself\")", async () => {
    // Pin: restoring "manual answers a step" for the owner's own Run sends the owner to a terminal for a command Studio can run.
    const e = env();
    const r = await start(e, { action: "handoff", startedBy: "owner" });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    // D197: a Loomwright command runs as Wright, on Wright's model and effort.
    expect(e.fake.started[0]).toMatchObject({ model: "claude-test-model", effort: "medium" });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
    e.fake.end(100, "completed");
    expect(await r.done).toMatchObject({ status: "done", started_by: "owner" });
  });

  it("manual_only: only the owner starts it; Wright gets the Manual step and a signal runs nothing, whatever the stored mode", async () => {
    // Pin: deleting the startedBy check lets Wright or a signal run the pinned janitor-act.
    const e = env({ janitorRunner: vi.fn(async () => "{}") });
    setMode("janitor-act", "auto");
    const wright = await start(e, { action: "janitor-act", startedBy: "wright", input: { ids: "r1" } });
    expect(wright).toMatchObject({ ok: true, mode: "manual", run: null, forced_manual: "manual_only" });
    const signal = await start(e, { action: "janitor-act", startedBy: "signal", signal: { id: "janitor-actionable", fingerprint: "fp-1" } });
    // The pinned janitor-actionable signal names no rows, so its start is refused before the mode applies; either way it runs nothing.
    expect(signal).toMatchObject({ ok: false, error: "invalid_input" });
    expect(e.deps.janitorRunner).not.toHaveBeenCalled();
    expect(runRows()).toEqual([]);
  });

  it("manual_only: the owner's own start runs now, whatever the stored mode, with no card (contract v2: only the owner may start it)", async () => {
    // Pin: restoring "manual_only is always manual" leaves the Cleanup section's Run answering "run it yourself".
    for (const stored of ["manual", "ask"] as const) {
      const jan = janitorStub([{ id: "r1", action: "config-restore" }]);
      const e = env({ janitorRunner: jan.runner });
      setMode("janitor-act", stored);
      const r = await start(e, { action: "janitor-act", startedBy: "owner", input: { ids: "r1" } });
      if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
      expect(await r.done).toMatchObject({ status: "done", started_by: "owner", session_id: null });
      expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    }
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  });

  it("never_from_host and a secret setup input force manual too; a secret action lists no input", async () => {
    const contract = declared(
      [
        { name: "host-only", never_from_host: true, args: ["x"] },
        { name: "set-token", needs_input: ["token"], args: ["<token>"] },
      ],
      { setup: { report: null, source: "contract", modules: [{ name: "tracker", fix: "set-token", needs_owner_input: true, input_is_secret: true, source: "contract" }] } },
    );
    const e = env({}, contract);
    setMode("host-only", "auto", contract);
    setMode("set-token", "auto", contract);
    expect(await start(e, { action: "host-only" })).toMatchObject({ mode: "manual", forced_manual: "never_from_host" });
    expect(await start(e, { action: "set-token", input: { token: "abc" } })).toMatchObject({ mode: "manual", forced_manual: "secret_input", inputs: [] });
    expect(runRows()).toEqual([]);
  });

  it("a manual guarded action lists the non-secret inputs it needs", async () => {
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", args: ["--lane", "<lane>"], needs_input: ["lane"], report: null }]);
    const e = env({}, contract);
    expect(await start(e, { action: "lane-remove", startedBy: "wright", input: { lane: "L2" } })).toMatchObject({ mode: "manual", inputs: ["lane"] });
  });

  it("ask: one card holds the run, naming project, action, args, effect and what it changes; nothing starts until once", async () => {
    // Pin: starting the run before the approval is decided fails the "not called" checks.
    const e = env();
    setMode("backlog", "ask");
    const r = await start(e, { action: "backlog", args: ["--state", "follow_up"] });
    if (!r.ok || r.mode !== "ask") throw new Error(JSON.stringify(r));
    expect(r.run).toMatchObject({ status: "awaiting_approval", started_by: "owner", mode_at_start: "ask", session_id: null });
    const card = getApproval(store, r.run.approval_id as number);
    expect(card).toMatchObject({ status: "pending", requesting_agent: "wright", requesting_session: null });
    expect(JSON.parse(card!.payload_json)).toMatchObject({ source: "cockpit", project: "my-project", action: "backlog", args: ["--state", "follow_up"], effect: "outward" });
    const display = store.prepare("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested'").pluck().get() as string;
    for (const part of ["Project: my-project", "backlog", "--state follow_up", "Effect: outward", "What it changes:", "never merges"]) expect(display).toContain(part);
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    // Pending: settling starts nothing.
    expect((await settleCockpitApproval(e.deps, r.run.id))?.row.status).toBe("awaiting_approval");
    expect(await settleCockpitApprovals(e.deps)).toEqual([]);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    // The owner's once starts it; the decision itself queues nothing for Wright (the kernel starts the run).
    decideApproval(store, { id: r.run.approval_id as number, decision: "once", by: "owner" }, T0);
    expect(store.prepare("SELECT count(*) FROM event_queue WHERE kind = 'message'").pluck().get()).toBe(0);
    const settled = await settleCockpitApprovals(e.deps);
    expect(settled.map((s) => s.status)).toEqual(["running"]);
    expect(e.fake.started.map((p) => p.prompt)).toEqual(["/loomwright:backlog --state follow_up"]);
    // Idempotent: a second settle starts nothing more.
    await settleCockpitApproval(e.deps, r.run.id);
    expect(e.fake.sessions.startSession).toHaveBeenCalledTimes(1);
  });

  it("28p: a run-policy command in a workspace with a repo carries the repo's claim holder, as a playbook run does; none without a repo", async () => {
    const withRepo = (repo: string | null) =>
      env({ targetOf: (id) => (id === WS ? ({ workspace: { id: WS, path: workspace, repo }, installPath: install, contract: pinned() } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no" }) });
    const e = withRepo("vikashruhilgit/studio-sandbox");
    setMode("backlog", "auto");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    expect(e.fake.started[0]!.policy).toEqual(cockpitStartPolicy(undeclaredCommand("backlog", "outward"), []).policy);
    expect(e.fake.started[0]!.claimHolder).toBe(studioClaimHolder("vikashruhilgit/studio-sandbox", hostname()));
    // 28l: a page run has no playbook, so no PR claim scope is set: Loomwright's own applies.
    expect(e.fake.started[0]).not.toHaveProperty("claimOwners");
    e.fake.end(100, "completed");
    await r.done;
    const none = withRepo(null);
    const r2 = await start(none, { action: "backlog" });
    if (!r2.ok || r2.mode !== "auto") throw new Error(JSON.stringify(r2));
    await vi.waitFor(() => expect(none.fake.started).toHaveLength(1));
    expect(none.fake.started[0]!.claimHolder).toBeUndefined();
    none.fake.end(100, "completed");
    await r2.done;
  });

  it("D171 (card 279): an Ask card names who started it from the run row, carries the checkout as cwd and leads with plain words", async () => {
    // Pin: before D171 every cockpit card read "Requested by Wright in chat" with "cwd unknown" and only the raw lines.
    const e = env();
    setMode("backlog", "ask");
    const view = async (req: Parameters<typeof start>[1]) => {
      const r = await start(e, req);
      if (!r.ok || r.mode !== "ask" || r.run === null) throw new Error(JSON.stringify(r));
      return approvalView(store, getApproval(store, r.run.approval_id as number)!);
    };
    const owner = await view({ action: "backlog", args: ["--state", "follow_up"] });
    // The agent column is unchanged (a kernel-held card); who started it is the run row's `started_by`.
    expect(owner).toMatchObject({ requesting_agent: "wright", requesting_session: null, started_by: "owner" });
    expect(owner.payload).toMatchObject({ cwd: workspace, summary: "Run Loomwright's backlog in my-project. It may push branches and open or update pull requests for my-project on GitHub; it never merges." });
    const display = store.prepare("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' ORDER BY id DESC").pluck().get() as string;
    expect(display.startsWith("Project: my-project")).toBe(true);
    expect((await view({ action: "backlog", startedBy: "wright" })).started_by).toBe("wright");
    expect((await view({ action: "backlog", startedBy: "signal", signal: { id: "backlog-follow-up", fingerprint: "fp-1" } })).started_by).toBe("signal");
    // A card that is not a cockpit card names no starter, even with a run row pointing at it.
    const other = requestApproval(store, { agent: "wright", sessionId: null, action: "x", payload: { source: "elsewhere" }, source: "tool" }, T0);
    store
      .prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, status, approval_id, started_at) VALUES (?, 'backlog', NULL, 'owner', 'ask', 'awaiting_approval', ?, ?)")
      .run(WS, other.id, T0.toISOString());
    expect(approvalView(store, getApproval(store, other.id)!)).not.toHaveProperty("started_by");
  });

  it("ask: a denied card ends the run denied and starts nothing", async () => {
    // Pin: starting the run on any decided card, not only an approved once one, fails here.
    const e = env();
    setMode("backlog", "ask");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.run === null) throw new Error("expected a card");
    decideApproval(store, { id: r.run.approval_id as number, decision: "deny", by: "owner" }, T0);
    const [row] = await settleCockpitApprovals(e.deps);
    expect(row).toMatchObject({ status: "denied", finished_at: T0.toISOString() });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    expect(e.ended.map((x) => x.status)).toEqual(["denied"]);
  });

  it("auto: starts with no card, as a kernel session /loomwright:<command> <args>, agent wright, under the effect's frozen policy", async () => {
    const e = env();
    setMode("backlog", "auto");
    const r = await start(e, { action: "backlog", startedBy: "wright", args: ["--state", "follow_up"] });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    expect(e.fake.started[0]).toMatchObject({
      agent: "wright",
      prompt: "/loomwright:backlog --state follow_up",
      model: "claude-test-model",
      permissionMode: "default",
      cwd: workspace,
    });
    // The pinned backlog is outward: the D44 run policy's tools, prefixes and driver profile, plus the local writers.
    const policy = e.fake.started[0]!.policy;
    expect(policy).toMatchObject({ allowedTools: AUTOMATE_RUN_POLICY.allowedTools, allowedBashPrefixes: AUTOMATE_RUN_POLICY.allowedBashPrefixes });
    expect(policy.loomwrightDriverProfile).toBe(AUTOMATE_RUN_POLICY.loomwrightDriverProfile);
    for (const s of AUTOMATE_RUN_POLICY.loomwrightScripts ?? []) expect(policy.loomwrightScripts).toContain(s);
    await vi.waitFor(() => expect(getCockpitRun(store, r.run.id)?.session_id).toBe(100));
    const started = store.prepare("SELECT session_id, payload_json FROM events WHERE kind = 'loomwright_action_started'").get() as { session_id: number; payload_json: string };
    expect(started.session_id).toBe(100);
    expect(JSON.parse(started.payload_json)).toEqual({ source: "cockpit", run_id: r.run.id, workspace_id: WS, action: "backlog" });
    expect(JSON.parse(getCockpitRun(store, r.run.id)!.args as string)).toMatchObject({ source: "cockpit", kind: "command", args: ["--state", "follow_up"] });
    e.fake.end(100, "completed");
    const done = await r.done;
    expect(done).toMatchObject({ status: "done", started_by: "wright", mode_at_start: "auto", finished_at: T0.toISOString() });
    expect(done.outcome).toBe("completed: Backlog read.");
    expect(e.ended.map((x) => x.id)).toEqual([r.run.id]);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'loomwright_action_ended' AND session_id = 100").pluck().get()).toBe(1);
  });

  it("auto: a stopped session ends the run failed; a refused start (budget, cap) ends it failed with no session", async () => {
    const e = env();
    setMode("handoff", "auto");
    const r = await start(e, { action: "handoff" });
    if (!r.ok || r.mode !== "auto") throw new Error("auto");
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    expect(e.fake.started[0]!.policy).toMatchObject({ allowedTools: COCKPIT_LOCAL_WRITE_POLICY.allowedTools, allowedBashPrefixes: COCKPIT_LOCAL_WRITE_POLICY.allowedBashPrefixes, loomwrightScripts: COCKPIT_LOCAL_WRITE_POLICY.loomwrightScripts });
    e.fake.end(100, "stopped");
    expect(await r.done).toMatchObject({ status: "failed", outcome: "the session was stopped" });

    const refused = env({ sessions: { startSession: async () => Promise.reject(Object.assign(new Error("over the daily token budget"), { code: "admission_refused" })), getSession: () => undefined } });
    const r2 = await start(refused, { action: "handoff" });
    if (!r2.ok || r2.mode !== "auto") throw new Error("auto");
    expect((await r2.done).outcome).toBe("session_not_started: admission_refused: over the daily token budget");
  });

  it("auto: a command whose project is busy says so on its row, starts by itself, and can be stopped before that (D259)", async () => {
    const busy = new AdmissionRefusedError("project_busy", null, "project_busy: Waits for maya.");
    const e = env({ projectRetryMs: 5 });
    setMode("handoff", "auto");
    e.fake.sessions.startSession.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
    const r = await start(e, { action: "handoff" });
    if (!r.ok || r.mode !== "auto") throw new Error("auto");
    await vi.waitFor(() => expect(getCockpitRun(store, r.run.id)).toMatchObject({ status: "running", session_id: 100, outcome: null }));
    e.fake.end(100, "completed");
    await r.done;

    e.fake.sessions.startSession.mockRejectedValue(busy);
    const r2 = await start(e, { action: "handoff" });
    if (!r2.ok || r2.mode !== "auto") throw new Error("auto");
    await vi.waitFor(() => expect(getCockpitRun(store, r2.run.id)).toMatchObject({ status: "running", outcome: "Waits for maya." }));
    expect(await stopCockpitRun(e.deps, r2.run.id, "stop")).toMatchObject({ ok: true, run: { status: "failed", outcome: "owner_stop: stopped before it started" } });
    await r2.done;
    const tries = e.fake.sessions.startSession.mock.calls.length;
    await new Promise((done) => setTimeout(done, 30));
    expect(e.fake.sessions.startSession.mock.calls.length).toBe(tries);
    expect(getCockpitRun(store, r2.run.id)?.outcome).toBe("owner_stop: stopped before it started");
  });

  it("auto with Wright's settings unreadable starts no session", async () => {
    const e = env({ wrightSettings: () => undefined });
    setMode("handoff", "auto");
    const r = await start(e, { action: "handoff" });
    if (!r.ok || r.mode !== "auto") throw new Error("auto");
    expect(await r.done).toMatchObject({ status: "failed" });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("a signal start is deduped on signal id + report fingerprint: a run starts only on a changed report state", async () => {
    // Pin: dropping the fingerprint from the dedupe key dedupes fp-2 against fp-1, so the second session never starts.
    const e = env();
    setMode("backlog", "auto");
    const sig = (fingerprint: string) => start(e, { action: "backlog", startedBy: "signal", signal: { id: "backlog-follow-up", fingerprint } });
    const first = await sig("fp-1");
    const again = await sig("fp-1");
    expect(again).toMatchObject({ ok: true, deduped: true });
    if (!first.ok || first.run === null || !again.ok || again.run === null) throw new Error("runs");
    expect(again.run.id).toBe(first.run.id);
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    // The signal's own resolve args, whatever the caller passed.
    expect(e.fake.started[0]!.prompt).toBe("/loomwright:backlog --state follow_up");
    const changed = await sig("fp-2");
    expect(changed).toMatchObject({ ok: true, deduped: false });
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(2));
    expect(runRows().map((r) => JSON.parse(r.args as string).signal)).toEqual([
      { id: "backlog-follow-up", fingerprint: "fp-1" },
      { id: "backlog-follow-up", fingerprint: "fp-2" },
    ]);
  });

  it("a refused signal run does not consume its fingerprint: the same pair starts once the refusal clears", async () => {
    // Pin: deduping on a refused row too leaves the signal refused forever after one kill-switch (or single-drain) refusal.
    let engaged = true;
    const e = env({ killSwitchEngaged: () => engaged });
    setMode("backlog", "auto");
    const sig = () => start(e, { action: "backlog", startedBy: "signal", signal: { id: "backlog-follow-up", fingerprint: "fp-1" } });
    expect(await sig()).toMatchObject({ ok: false, error: "kill_switch", run: { status: "refused" } });
    expect(await sig()).toMatchObject({ ok: false, error: "kill_switch" });
    engaged = false;
    const started = await sig();
    expect(started).toMatchObject({ ok: true, mode: "auto", deduped: false });
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    // Every other status still dedupes: the running row answers the next start.
    expect(await sig()).toMatchObject({ ok: true, deduped: true });
    expect(runRows().map((r) => r.status)).toEqual(["refused", "refused", "running"]);
  });

  it("a signal start names a contract signal that resolves to the action; anything else is invalid_input", async () => {
    const e = env();
    setMode("backlog", "auto");
    expect(await start(e, { action: "backlog", startedBy: "signal" })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await start(e, { action: "backlog", startedBy: "signal", signal: { id: "janitor-actionable", fingerprint: "f" } })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await start(e, { action: "backlog", startedBy: "owner", signal: { id: "backlog-follow-up", fingerprint: "f" } })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("args are words from a closed character set; a shell line or an unknown input is invalid_input", async () => {
    const e = env();
    setMode("backlog", "auto");
    for (const args of [["--state follow_up"], ["$(rm -rf ~)"], ["a;b"], ["`x`"], ["line\nbreak"]]) {
      expect(await start(e, { action: "backlog", args }), JSON.stringify(args)).toMatchObject({ ok: false, error: "invalid_input" });
    }
    expect(await start(e, { action: "backlog", input: { lane: "x" } })).toMatchObject({ ok: false, error: "invalid_input" });
    // A route body's args as a string is refused, never spread into one-letter args.
    expect(await start(e, { action: "backlog", args: "--unknown" as unknown as string[] })).toMatchObject({ ok: false, error: "invalid_input", message: "args must be an array of words" });
    expect(runRows()).toEqual([]);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("a guarded action's missing named input is reported as missing", async () => {
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", args: ["--lane", "<lane>"], needs_input: ["lane"], report: null }]);
    const e = env({}, contract);
    setMode("lane-remove", "auto", contract);
    expect(await start(e, { action: "lane-remove" })).toMatchObject({ ok: false, error: "invalid_input", message: "input lane is required" });
  });

  it("an action that names no report (report: null, 18.18.0's automate-hold) takes no row ids: refused before anything runs", async () => {
    const contract = declared([
      { name: "automate-hold", script: "scripts/automate-hold.sh", args: ["hold", "<runfile>", "--by", "owner"], needs_input: ["runfile"], report: null },
    ]);
    const e = env({}, contract);
    setMode("automate-hold", "auto", contract);
    expect(await start(e, { action: "automate-hold", input: { runfile: "run.md", ids: "r1" } })).toMatchObject({
      ok: false,
      error: "invalid_input",
      message: "this action names no report, so it takes no row ids",
    });
    expect(runRows()).toEqual([]);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });
});

// ---- AC9: guarded actions and policies --------------------------------------------------------------------------

/** A janitor stub: `--json` lists `rows` (after an act, without the acted ids); `act` prints one act line per id. */
function janitorStub(rows: { id: string; action: string }[]): { runner: JanitorRunner; calls: string[][] } {
  const calls: string[][] = [];
  let listed = [...rows];
  const runner: JanitorRunner = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "--json") return JSON.stringify({ groups: [{ rows: listed.map((r) => ({ ...r, what: `row ${r.id}`, evidence: "", reason: "" })) }] });
    const ids = args.slice(4);
    listed = listed.filter((r) => !ids.includes(r.id));
    return ids.map((id) => `janitor: act ${id} — config-restore: ok`).join("\n");
  };
  return { runner, calls };
}

describe("AC9: a guarded action runs its script by exact path; each row confirmed by a fresh read", () => {
  it("janitor-act runs through actJanitor; a force-unlock row is never handed to act; each acted row is confirmed by a fresh --json read", async () => {
    const contract = declared([{}]);
    const jan = janitorStub([
      { id: "r1", action: "config-restore" },
      { id: "r2", action: "force-unlock" },
    ]);
    const e = env({ janitorRunner: jan.runner }, contract);
    setMode("janitor-act", "auto", contract);
    const r = await start(e, { action: "janitor-act", input: { ids: "r1, r2" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    const done = await r.done;
    expect(jan.calls).toEqual([
      ["--json", "--root", workspace],
      ["act", "--confirm", "--root", workspace, "r1"],
      ["--json", "--root", workspace],
    ]);
    expect(done).toMatchObject({ status: "failed" });
    expect(done.outcome).toBe("done 1 of 2 rows; r2: failed: force_unlock_refused");
  });

  it("janitor-act with every row acted and gone on the fresh read is done", async () => {
    const contract = declared([{}]);
    const jan = janitorStub([{ id: "r1", action: "config-restore" }]);
    const e = env({ janitorRunner: jan.runner }, contract);
    setMode("janitor-act", "auto", contract);
    const r = await start(e, { action: "janitor-act", input: { ids: "r1" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    expect(await r.done).toMatchObject({ status: "done", outcome: "done 1 of 1 rows", session_id: null });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("another guarded action runs its script at its exact install path with the template filled; rows confirmed by deps.reportRowIds", async () => {
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", report: "lanes", args: ["remove", "<ids>", "--lane", "<lane>"], needs_input: ["lane"] }]);
    const calls: { script: string; args: readonly string[]; cwd: string }[] = [];
    const e = env(
      {
        guardedRunner: async (script, args, cwd) => {
          calls.push({ script, args, cwd });
          return "";
        },
        reportRowIds: async () => ({ ok: true, ids: new Set(["b"]) }),
      },
      contract,
    );
    setMode("lane-remove", "auto", contract);
    const r = await start(e, { action: "lane-remove", input: { ids: "a b", lane: "L2" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    expect(await r.done).toMatchObject({ status: "failed", outcome: "done 1 of 2 rows; b: failed: row_still_listed" });
    expect(calls).toEqual([{ script: join(install, "scripts", "lane-remove.sh"), args: ["remove", "a", "b", "--lane", "L2"], cwd: workspace }]);
  });

  it("without a fresh report read the rows are unconfirmed, never done; an id that looks like an option is refused", async () => {
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", report: "lanes", args: ["<ids>"] }]);
    const e = env({ guardedRunner: async () => "" }, contract);
    setMode("lane-remove", "auto", contract);
    const r = await start(e, { action: "lane-remove", input: { ids: "a" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    expect((await r.done).outcome).toMatch(/^unconfirmed/);
    expect(await start(e, { action: "lane-remove", input: { ids: "--all" } })).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("a guarded script that is not a file in the install fails without running", async () => {
    const contract = declared([{ name: "gone", script: "scripts/missing.sh", args: [] }]);
    const runner = vi.fn(async () => "");
    const e = env({ guardedRunner: runner }, contract);
    setMode("gone", "auto", contract);
    const r = await start(e, { action: "gone" });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    expect((await r.done).outcome).toMatch(/^script_unavailable/);
    expect(runner).not.toHaveBeenCalled();
  });
});

/** The gate's order for a Bash call (`SessionManager.#gate`): the policy, then the rail. */
function gate(policy: ToolPolicy, command: string): { decision: string; reason: string } {
  const p = decideToolUse(policy, "Bash", { command });
  if (p.decision === "deny") return p;
  const rail = classifyToolCall("Bash", { command }, { dataDir: "/data", homeDir: "/home/o", cwd: "/work" });
  if (rail.kind === "deny") return { decision: "deny", reason: rail.reason };
  if (rail.kind === "outward") return { decision: "held", reason: rail.action };
  return p;
}

describe("AC10: the kill switch ends a guarded script mid-run", () => {
  /** A runner that runs until its signal aborts (then rejects as execFile does), recording each call. */
  function hangingRunner(): { runner: GuardedRunner; calls: string[][]; signals: (AbortSignal | undefined)[] } {
    const calls: string[][] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const runner: GuardedRunner = (_script, args, _cwd, signal) => {
      calls.push([...args]);
      signals.push(signal);
      return new Promise((_done, fail) => signal?.addEventListener("abort", () => fail(Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" }))));
    };
    return { runner, calls, signals };
  }

  it("a guarded action's script gets an abort signal; engaging the kill switch ends it and the run fails kill_switch", async () => {
    // Pin: checking the kill switch only before the start leaves this run running forever (r.done never settles).
    let engaged = false;
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", report: "lanes", args: ["<ids>"] }]);
    const hang = hangingRunner();
    const e = env({ guardedRunner: hang.runner, killSwitchEngaged: () => engaged, killSwitchPollMs: 5 }, contract);
    setMode("lane-remove", "auto", contract);
    const r = await start(e, { action: "lane-remove", input: { ids: "a" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(hang.calls).toHaveLength(1));
    expect(getCockpitRun(store, r.run.id)?.status).toBe("running");
    engaged = true;
    const done = await r.done;
    expect(done.status).toBe("failed");
    expect(done.outcome).toMatch(/^kill_switch: the kill switch was engaged while the script ran, so it was ended; script_failed: ended/);
    expect(hang.signals[0]?.aborted).toBe(true);
    expect(e.ended.map((x) => x.id)).toEqual([r.run.id]);
  });

  it("janitor-act: the kill switch ends the read in flight and no act step starts after it", async () => {
    let engaged = false;
    const contract = declared([{}]);
    const hang = hangingRunner();
    const e = env({ janitorRunner: hang.runner, killSwitchEngaged: () => engaged, killSwitchPollMs: 5 }, contract);
    setMode("janitor-act", "auto", contract);
    const r = await start(e, { action: "janitor-act", input: { ids: "r1" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(hang.calls).toHaveLength(1));
    engaged = true;
    const done = await r.done;
    expect(done.status).toBe("failed");
    expect(done.outcome).toMatch(/^kill_switch: /);
    expect(hang.calls).toEqual([["--json", "--root", workspace]]);
  });
});

describe("AC9/AC10: the per-effect-class policies", () => {
  it("cockpitCommandPolicy picks read, local-write, or the existing outward run policy unchanged (null: outward)", () => {
    expect(cockpitCommandPolicy("read", "code-reviewer")).toBe(COCKPIT_READ_POLICY);
    expect(cockpitCommandPolicy("local-write", "handoff")).toBe(COCKPIT_LOCAL_WRITE_POLICY);
    expect(cockpitCommandPolicy("outward", "backlog")).toBe(AUTOMATE_RUN_POLICY);
    expect(cockpitCommandPolicy("outward", "review-pr")).toBe(REVIEW_PR_RUN_POLICY);
    expect(cockpitCommandPolicy(null, "unknown")).toBe(AUTOMATE_RUN_POLICY);
    expect(COCKPIT_POLICIES["outward:merge-parked"]).toBe(MERGE_PARKED_RUN_POLICY);
    for (const policy of Object.values(COCKPIT_POLICIES)) {
      expect(Object.isFrozen(policy)).toBe(true);
      expect(policy.allowedTools).toContain("AskUserQuestion");
    }
    expect(ALWAYS_HELD_TOOLS).toContain("AskUserQuestion");
    expect(cockpitCommandPrompt("backlog", ["--unknown"])).toBe("/loomwright:backlog --unknown");
  });

  it("read: no Write or Edit, no git write, no push, no gh write; bash only for a listed script at its exact path", () => {
    const p = COCKPIT_READ_POLICY;
    for (const tool of ["Write", "Edit", "NotebookEdit", "Agent"]) expect(decideToolUse(p, tool, { file_path: "/work/x" }).decision, tool).toBe("deny");
    for (const tool of ["Read", "Glob", "Grep", "Skill"]) expect(decideToolUse(p, tool, {}).decision, tool).toBe("allow");
    for (const command of ["git status", "git log --oneline", "gh pr view 3", "ls"]) expect(decideToolUse(p, "Bash", { command }).decision, command).toBe("allow");
    for (const command of ["git commit -m x", "git add .", "git push origin main", "gh pr create", "gh pr comment 3 --body x", "gh api -X POST x", "rm x", "bash -c ls", "bash /lw/scripts/read-rules.sh"]) {
      expect(decideToolUse(p, "Bash", { command }).decision, command).toBe("deny");
    }
  });

  it("local-write: Write, Edit and local git; no push, no fetch, no gh write, no gh api", () => {
    const p = COCKPIT_LOCAL_WRITE_POLICY;
    for (const tool of ["Write", "Edit"]) expect(decideToolUse(p, tool, { file_path: "/work/x" }).decision, tool).toBe("allow");
    for (const command of ["git commit -m x", "git add .", "git switch -c b"]) expect(decideToolUse(p, "Bash", { command }).decision, command).toBe("allow");
    for (const command of ["git push origin main", "git fetch origin", "gh pr create", "gh pr comment 3 --body x", "gh issue create", "gh api -X POST x", "gh pr edit 3"]) {
      expect(decideToolUse(p, "Bash", { command }).decision, command).toBe("deny");
    }
    expect(p.loomwrightScripts).not.toContain("janitor-report.sh");
    for (const name of ["write-agent-memory.sh", "rules-check.sh", "run-pin-mutations.sh", "send-telemetry-core.sh", "run-lock.sh"]) expect(p.loomwrightScripts, name).not.toContain(name);
  });

  it("gh pr merge is never allowed under any cockpit policy, and stays merge_blocked wherever the policy admits gh pr", () => {
    // Pin: adding `gh pr merge` to an outward policy's bash prefixes fails the "no prefix is itself a merge" check.
    const rail = { dataDir: "/data", homeDir: "/home/o", cwd: "/work" };
    for (const [name, policy] of Object.entries(COCKPIT_POLICIES)) {
      for (const prefix of policy.allowedBashPrefixes) {
        expect(classifyToolCall("Bash", { command: prefix }, rail), `${name}: ${prefix}`).not.toEqual({ kind: "deny", reason: "merge_blocked" });
        expect(prefix.split(/\s+/).slice(0, 3).join(" "), `${name}: ${prefix}`).not.toBe("gh pr merge");
      }
      for (const command of ["gh pr merge 7 --squash", "gh pr merge 7 --auto"]) {
        const g = gate(policy, command);
        expect(g.decision, `${name}: ${command}`).toBe("deny");
        if (policy.allowedBashPrefixes.includes("gh pr")) expect(g.reason, `${name}: ${command}`).toBe("merge_blocked");
      }
    }
    expect(classifyToolCall("Bash", { command: "gh pr merge 7 --squash" }, rail)).toEqual({ kind: "deny", reason: "merge_blocked" });
  });
});

// ---- AC10: fixed exceptions, single drain, the kill switch, the run record ---------------------------------------

describe("AC10: fixed exceptions in every mode that runs", () => {
  for (const mode of ["ask", "auto"] as const) {
    it(`${mode}: a merge arg, a force-unlock arg or a data-dir path is refused with a refused row, no card, no session`, async () => {
      const e = env();
      setMode("automate", mode);
      setMode("backlog", mode);
      const cases: [string, string[], string][] = [
        ["automate", ["--merge-parked", "run-1"], "merge_refused"],
        ["automate", ["--mode=auto-merge"], "merge_refused"],
        ["automate", ["--trust-unprotected"], "merge_refused"],
        ["backlog", ["--force-unlock"], "force_unlock_refused"],
        ["backlog", [join(tmp, "data", "config", "away.json")], "protected_kernel_path"],
        ["backlog", [`--out=${join(tmp, "data", "studio.db")}`], "protected_kernel_path"],
      ];
      for (const [action, args, error] of cases) {
        const r = await start(e, { action, args });
        expect(r, `${action} ${args.join(" ")}`).toMatchObject({ ok: false, error, run: { status: "refused" } });
      }
      expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
      expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    });
  }

  it("the kill switch refuses every start that would run (the real switch, read from the store)", async () => {
    const e = env({ killSwitchEngaged: undefined });
    setMode("backlog", "auto");
    engageKillSwitch(store, T0.toISOString());
    expect(await start(e, { action: "backlog" })).toMatchObject({ ok: false, error: "kill_switch", run: { status: "refused" } });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("an exclusive action is refused while the run state reads live, and while it can't be read (single drain)", async () => {
    // Pin: treating an unreadable run state as not live starts supervisor below. (lq2: the page `automate` start is queued as the Manager's run instead; see loomwright-project-crew.test.ts.)
    const e = env();
    setMode("supervisor", "auto");
    e.setRunState(LIVE);
    expect(await start(e, { action: "supervisor" })).toMatchObject({ ok: false, error: "run_live" });
    e.setRunState(UNREADABLE);
    expect(await start(e, { action: "supervisor" })).toMatchObject({ ok: false, error: "run_state_unreadable" });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    // A non-exclusive command is not held back by a live run.
    setMode("backlog", "auto");
    e.setRunState(LIVE);
    const b = await start(e, { action: "backlog" });
    expect(b).toMatchObject({ ok: true, mode: "auto" });
    // Idle: the exclusive one starts; a second start while its run has not ended is refused (Loomwright's lock lags).
    e.setRunState(IDLE);
    const first = await start(e, { action: "supervisor" });
    expect(first).toMatchObject({ ok: true, mode: "auto" });
    expect(await start(e, { action: "supervisor" })).toMatchObject({ ok: false, error: "run_live" });
    await vi.waitFor(() => expect(e.fake.started.map((p) => p.prompt)).toEqual(["/loomwright:backlog", "/loomwright:supervisor"]));
  });

  it("an approved Ask card of an exclusive action is refused at start when the run state went live meanwhile", async () => {
    const e = env();
    setMode("supervisor", "ask");
    const r = await start(e, { action: "supervisor" });
    if (!r.ok || r.run === null) throw new Error("card");
    e.setRunState(LIVE);
    decideApproval(store, { id: r.run.approval_id as number, decision: "once", by: "owner" }, T0);
    const s = await settleCockpitApproval(e.deps, r.run.id);
    expect(s?.row).toMatchObject({ status: "refused" });
    expect(s?.row.outcome).toMatch(/^run_live/);
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
  });

  it("every status written is in LOOMWRIGHT_ACTION_RUN_STATUSES", async () => {
    const e = env();
    setMode("backlog", "auto");
    setMode("supervisor", "ask");
    await start(e, { action: "backlog" });
    await start(e, { action: "supervisor" });
    await start(e, { action: "backlog", args: ["--force-unlock"] });
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    const statuses = new Set(runRows().map((r) => r.status));
    expect([...statuses].sort()).toEqual(["awaiting_approval", "refused", "running"]);
    for (const s of statuses) expect(LOOMWRIGHT_ACTION_RUN_STATUSES as readonly string[]).toContain(s);
    expect(LOOMWRIGHT_ACTION_RUN_STATUSES).toEqual(["awaiting_approval", "running", "done", "failed", "denied", "refused", "inert"]);
  });
});

describe("after a restart: reconcileCockpitRuns closes runs no live work stands behind", () => {
  it("closes a run with no session this process runs, and one whose session ended; leaves a live session's run", async () => {
    const e = env();
    const insert = store.prepare(
      "INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, session_id, status, started_at) VALUES (?, ?, NULL, 'owner', 'auto', ?, 'running', ?)",
    );
    const orphan = Number(insert.run(WS, "backlog", null, T0.toISOString()).lastInsertRowid);
    e.fake.rows.set(5, { id: 5, status: "completed" } as unknown as SessionRow);
    e.fake.rows.set(6, { id: 6, status: "running" } as unknown as SessionRow);
    const ended = Number(insert.run(WS, "handoff", 5, T0.toISOString()).lastInsertRowid);
    const live = Number(insert.run(WS, "insights", 6, T0.toISOString()).lastInsertRowid);
    const closed = reconcileCockpitRuns(e.deps);
    expect(closed.map((r) => [r.id, r.status])).toEqual([
      [orphan, "failed"],
      [ended, "done"],
    ]);
    expect(getCockpitRun(store, live)?.status).toBe("running");
  });
});

// ---- The approvals store's null-session card --------------------------------------------------------------------

describe("approvals store: a kernel-held card with no requesting session", () => {
  it("records, notifies and decides with requesting_session null; a cockpit card's decision queues no message (no Wright turn)", () => {
    // Pin: queueing the decision's message for a kernel-held cockpit card wakes Wright for a turn; the queue check fails.
    const row = requestApproval(store, { agent: "wright", sessionId: null, action: "Loomwright backlog in my-project", payload: { source: "cockpit" }, source: "tool" }, T0);
    expect(row).toMatchObject({ requesting_session: null, requesting_agent: "wright", playbook: null, status: "pending" });
    expect(store.prepare("SELECT body FROM notifications ORDER BY id DESC LIMIT 1").pluck().get()).toContain("held by the kernel, no session");
    expect(store.prepare("SELECT session_id FROM events WHERE kind = 'approval_requested'").pluck().get()).toBeNull();
    const decided = decideApproval(store, { id: row.id, decision: "once", by: "owner" }, T0);
    expect(decided).toMatchObject({ status: "approved", decision: "once" });
    expect(store.prepare("SELECT count(*) FROM event_queue WHERE source_ref = ?").pluck().get(`approval:${row.id}`)).toBe(0);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'approval_decided'").pluck().get()).toBe(1);
    // A null-session card not marked cockpit still gets its message, to the card's agent, as before.
    const plain = requestApproval(store, { agent: "wright", sessionId: null, action: "y", payload: { source: "elsewhere" }, source: "tool" }, T0);
    decideApproval(store, { id: plain.id, decision: "deny", by: "owner" }, T0);
    const message = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`approval:${plain.id}`) as string;
    expect(JSON.parse(message)).toMatchObject({ agent: "wright", approval_id: plain.id });
    // `always` is refused: the card is no rail hold.
    const other = requestApproval(store, { agent: "wright", sessionId: null, action: "x", payload: {}, source: "tool" }, T0);
    expect(() => decideApproval(store, { id: other.id, decision: "always", by: "owner" }, T0)).toThrow(/always/);
  });
});

// ---- Review fixes: a doomed command, signal episodes, per-run Stop and Kill --------------------------------------

/** A runner that runs until its stop or kill signal aborts (then rejects as execFile does), recording each call. */
function abortableRunner(): { runner: GuardedRunner; calls: string[][]; stops: (AbortSignal | undefined)[]; kills: (AbortSignal | undefined)[] } {
  const calls: string[][] = [];
  const stops: (AbortSignal | undefined)[] = [];
  const kills: (AbortSignal | undefined)[] = [];
  const runner: GuardedRunner = (_script, args, _cwd, stop, kill) => {
    calls.push([...args]);
    stops.push(stop);
    kills.push(kill);
    return new Promise((_done, fail) => {
      const end = (): void => fail(Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" }));
      stop?.addEventListener("abort", end);
      kill?.addEventListener("abort", end);
    });
  };
  return { runner, calls, stops, kills };
}

/** A declared guarded action with no rows to pick, and a contract signal that resolves to it. */
function signalledGuarded(): ResolvedCockpitContract {
  return declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", report: null, args: [] }], {
    signals: [{ id: "lanes-left", report: "lanes", field: "/n", op: "gt", value: 0, severity: "attention", resolve: { action: "lane-remove", args: [] }, explain: "Lanes are left.", source: "contract" }],
  });
}

describe("policy_blocked: a command its session policy can never complete is always manual (AC14 janitor)", () => {
  it("18.3.0's janitor needs janitor-report.sh and proc-registry.sh, which no cockpit policy admits", () => {
    for (const [command, needs] of Object.entries(COCKPIT_COMMAND_SCRIPT_NEEDS)) {
      for (const [name, policy] of Object.entries(COCKPIT_POLICIES)) {
        for (const script of needs) expect(policy.loomwrightScripts ?? [], `${command} ${name} ${script}`).not.toContain(script);
      }
    }
    expect(cockpitBlockedScripts(undeclaredCommand("janitor", "local-write"))).toEqual(["janitor-report.sh", "proc-registry.sh"]);
    expect(cockpitBlockedScripts(undeclaredCommand("janitor", null))).toEqual(["janitor-report.sh", "proc-registry.sh"]);
    expect(cockpitBlockedScripts(undeclaredCommand("handoff", "local-write"))).toEqual([]);
    expect(cockpitActionsOf(pinned()).find((a) => a.name === "janitor")).toMatchObject({ kind: "command", blocked_scripts: ["janitor-report.sh", "proc-registry.sh"] });
  });

  it("janitor's work is handled by janitor-act, the guarded action on the janitor report; nothing else is", () => {
    const actions = cockpitActionsOf(pinned());
    expect(actions.find((a) => a.name === "janitor")?.handled_by).toBe("janitor-act");
    // Only a blocked command gets a handler, and a guarded action never has one.
    for (const a of actions.filter((x) => x.name !== "janitor")) expect(a.handled_by, a.name).toBeNull();
    // Derived from the contract: with no guarded action on its report, a blocked command has no handler.
    const bare = { ...pinned(), actions: [] };
    expect(cockpitActionsOf(bare).find((a) => a.name === "janitor")).toMatchObject({ blocked_scripts: ["janitor-report.sh", "proc-registry.sh"], handled_by: null });
  });

  it("an owner start and the backlog-stale-runs signal start of janitor, in Ask or Auto, answer a plain step naming the scripts; no session, no card, no row", async () => {
    // Pin: deleting the policy_blocked check starts a janitor session the policy denies its first script call.
    const e = env();
    for (const mode of ["auto", "ask"] as const) {
      setMode("janitor", mode);
      const owner = await start(e, { action: "janitor" });
      expect(owner).toMatchObject({ ok: true, mode: "manual", run: null, forced_manual: "policy_blocked" });
      if (!owner.ok || owner.mode !== "manual") throw new Error("expected manual");
      expect(owner.step).toContain("janitor-report.sh, proc-registry.sh");
      expect(owner.step).toContain("through Loomwright's janitor-act action");
      expect(owner.step).not.toContain("Run it yourself");
      const sig = await start(e, { action: "janitor", startedBy: "signal", signal: { id: "backlog-stale-runs", fingerprint: "fp-1" } });
      expect(sig).toMatchObject({ ok: true, mode: "manual", run: null, forced_manual: "policy_blocked" });
    }
    expect(cockpitModesOf(store, pinned(), WS).find((m) => m.action === "janitor")).toMatchObject({ mode: "ask", stored: true, forced_manual: "policy_blocked" });
    expect(e.fake.sessions.startSession).not.toHaveBeenCalled();
    expect(runRows()).toEqual([]);
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  });
});

describe("lc-5 fallback: an install that declares no scripts runs setup's modules on Studio's pinned lists; outward or persistent modules are held, never refused", () => {
  const setup = undeclaredCommand("setup", "local-write");
  it("every setup module is admitted; statusline, memory, webhook and observability are held for approval; none is blocked", () => {
    for (const args of [["base-branch"], ["providers-routing"], ["rules"], ["statusline"], ["memory"], [], ["__proto__"]]) {
      expect(cockpitBlockedScriptsForStart(setup, args), args.join(" ")).toEqual([]);
    }
    const statusline = cockpitStartPolicy(setup, ["statusline"]).policy;
    expect(statusline.loomwrightScripts).toContain("setup-statusline.sh");
    expect(statusline.heldLoomwrightSteps).toContainEqual({ script: "setup-statusline.sh", except: [], why: HELD_LOOMWRIGHT_SCRIPTS["setup-statusline.sh"] });
    const base = cockpitStartPolicy(setup, ["base-branch"]).policy;
    expect(base.heldLoomwrightSteps).toBeUndefined();
    // janitor stays blocked: its scripts run eval and can break the run lock.
    expect(cockpitBlockedScriptsForStart(undeclaredCommand("janitor", "local-write"), ["base-branch"])).toEqual(["janitor-report.sh", "proc-registry.sh"]);
    for (const script of COCKPIT_COMMAND_MODULE_SCRIPT_NEEDS.setup!["base-branch"]!) expect(COCKPIT_LOCAL_WRITE_POLICY.loomwrightScripts).toContain(script);
  });

  it("a setup statusline start in Auto starts a session whose policy holds the statusline step; in Ask it raises a card; never a Manual step", async () => {
    // Pin: restoring the module check answers "run it yourself" for a module Studio can run with an approval card.
    const e = env();
    setMode("setup", "ask");
    const card = await start(e, { action: "setup", args: ["statusline"] });
    expect(card).toMatchObject({ ok: true, mode: "ask", run: { status: "awaiting_approval" } });
    setMode("setup", "auto");
    const r = await start(e, { action: "setup", args: ["statusline"] });
    expect(r).toMatchObject({ ok: true, mode: "auto" });
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    const policy = e.fake.started[0]!.policy;
    expect(policy.heldLoomwrightSteps?.map((s) => s.script)).toContain("setup-statusline.sh");
    expect(cockpitModesOf(store, pinned(), WS).find((m) => m.action === "setup")).toMatchObject({ mode: "auto", forced_manual: null });
  });
});

describe("lc-5: a run whose session was denied tool calls says so", () => {
  it("a completed session with a denied call ends done with a blocked: outcome naming tool and reason, never the command", async () => {
    // Pin: without the marker this run reads as a plain done although its session changed nothing.
    const e = env();
    setMode("backlog", "auto");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.mode === "manual") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    appendEvent(store, "tool_decision", { sessionId: 100, taskId: null }, { tool: "Bash", decision: "deny", reason: "bash_prefix_not_allowed", command: "bash /secret/path/setup-base-branch.sh status" }, T0.toISOString());
    appendEvent(store, "tool_decision", { sessionId: 100, taskId: null }, { tool: "Bash", decision: "allow", reason: "allowed" }, T0.toISOString());
    e.fake.end(100, "completed");
    const done = await r.done;
    expect(done.status).toBe("done");
    expect(done.outcome).toMatch(/^blocked: 1 tool call was denied \(Bash: bash_prefix_not_allowed\); completed: /);
    expect(done.outcome).not.toContain("/secret/path");
  });

  it("an approval hold is not a refusal: a held call later approved, a dry run and a draft deny never mark a run blocked", async () => {
    // Pin: counting every deny marks each approved outward write or AskUserQuestion run blocked although it changed what it was approved to change.
    const e = env();
    setMode("backlog", "auto");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.mode === "manual") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    for (const reason of ["approval_required", "dry_run", "draft_mode"]) {
      appendEvent(store, "tool_decision", { sessionId: 100, taskId: null }, { tool: "AskUserQuestion", decision: "deny", reason }, T0.toISOString());
    }
    appendEvent(store, "tool_decision", { sessionId: 100, taskId: null }, { tool: "AskUserQuestion", decision: "allow", reason: "approval_granted" }, T0.toISOString());
    e.fake.end(100, "completed");
    expect((await r.done).outcome).toMatch(/^completed: /);
  });

  it("a session with no denied calls keeps its plain outcome", async () => {
    const e = env();
    setMode("backlog", "auto");
    const r = await start(e, { action: "backlog" });
    if (!r.ok || r.mode === "manual") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    e.fake.end(100, "completed");
    expect((await r.done).outcome).toMatch(/^completed: /);
  });
});

describe("signal dedupe is bounded by the hit episode", () => {
  it("hit -> clear -> hit at the same fingerprint starts a second run; a clear while the run is live still dedupes; within an episode the same value dedupes", async () => {
    // Pin: dropping the episode clause from SIGNAL_DEDUPE_SQL dedupes the re-hit against the first run forever.
    const e = env();
    setMode("backlog", "auto");
    const sig = () => start(e, { action: "backlog", startedBy: "signal", signal: { id: "backlog-follow-up", fingerprint: "fp-1" } });
    const first = await sig();
    if (!first.ok || first.mode === "manual") throw new Error(JSON.stringify(first));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    // The signal read clear while the run was live: the live run still answers a start (no second session).
    expect(endSignalEpisode(store, WS, "backlog-follow-up", T0)).toBe(1);
    expect(await sig()).toMatchObject({ ok: true, deduped: true, run: { id: first.run.id } });
    e.fake.end(100, "completed");
    expect(await first.done).toMatchObject({ status: "done" });
    // The next hit, at the same value, is a new episode.
    const second = await sig();
    expect(second).toMatchObject({ ok: true, mode: "auto", deduped: false });
    if (!second.ok || second.mode === "manual") throw new Error("second");
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(2));
    expect(await sig()).toMatchObject({ ok: true, deduped: true, run: { id: second.run.id } });
    // Ending an episode marks only the runs not yet marked, and only this signal's in this workspace.
    expect(endSignalEpisode(store, WS, "backlog-follow-up", T0)).toBe(1);
    expect(endSignalEpisode(store, WS, "backlog-follow-up", T0)).toBe(0);
    expect(endSignalEpisode(store, WS, "backlog-unknown", T0)).toBe(0);
    expect(endSignalEpisode(store, WS + 1, "backlog-follow-up", T0)).toBe(0);
    expect(runRows().map((r) => JSON.parse(r.args as string).signal)).toEqual([
      { id: "backlog-follow-up", fingerprint: "fp-1", episode_ended_at: T0.toISOString() },
      { id: "backlog-follow-up", fingerprint: "fp-1", episode_ended_at: T0.toISOString() },
    ]);
  });

  it("a guarded run the kill switch ended does not consume its fingerprint; one the owner stopped does", async () => {
    // Pin: dropping the kill_switch clause from SIGNAL_DEDUPE_SQL dedupes the re-hit against the switch-ended run.
    let engaged = false;
    const contract = signalledGuarded();
    const hang = abortableRunner();
    const e = env({ guardedRunner: hang.runner, killSwitchEngaged: () => engaged, killSwitchPollMs: 5 }, contract);
    setMode("lane-remove", "auto", contract);
    const sig = () => start(e, { action: "lane-remove", startedBy: "signal", signal: { id: "lanes-left", fingerprint: "fp-1" } });
    const first = await sig();
    if (!first.ok || first.mode === "manual") throw new Error(JSON.stringify(first));
    await vi.waitFor(() => expect(hang.calls).toHaveLength(1));
    engaged = true;
    expect((await first.done).outcome).toMatch(/^kill_switch: /);
    engaged = false;
    const again = await sig();
    expect(again).toMatchObject({ ok: true, mode: "auto", deduped: false });
    if (!again.ok || again.mode === "manual") throw new Error("again");
    await vi.waitFor(() => expect(hang.calls).toHaveLength(2));
    const stopped = await stopCockpitRun(e.deps, again.run.id, "stop");
    expect(stopped).toMatchObject({ ok: true, run: { status: "failed" } });
    // The owner's Stop is a decision about this run: the same pair dedupes on it.
    expect(await sig()).toMatchObject({ ok: true, deduped: true, run: { id: again.run.id } });
    expect(hang.calls).toHaveLength(2);
  });

  it("a command session the kill switch stopped ends kill_switch: and does not consume its fingerprint", async () => {
    let engaged = false;
    const e = env({ killSwitchEngaged: () => engaged });
    setMode("backlog", "auto");
    const sig = () => start(e, { action: "backlog", startedBy: "signal", signal: { id: "backlog-follow-up", fingerprint: "fp-1" } });
    const first = await sig();
    if (!first.ok || first.mode === "manual") throw new Error(JSON.stringify(first));
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(1));
    engaged = true;
    e.fake.end(100, "stopped");
    expect(await first.done).toMatchObject({ status: "failed", outcome: "kill_switch: the kill switch was engaged; the session was stopped" });
    engaged = false;
    expect(await sig()).toMatchObject({ ok: true, mode: "auto", deduped: false });
    await vi.waitFor(() => expect(e.fake.started).toHaveLength(2));
  });
});

describe("the owner's per-run Stop and Kill of a guarded script", () => {
  it("Stop aborts the run's stop signal only; the run ends failed owner_stop: and no later step starts", async () => {
    const contract = declared([{}]);
    const hang = abortableRunner();
    const e = env({ janitorRunner: hang.runner }, contract);
    setMode("janitor-act", "auto", contract);
    const r = await start(e, { action: "janitor-act", input: { ids: "r1" } });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(hang.calls).toHaveLength(1));
    const stopped = await stopCockpitRun(e.deps, r.run.id, "stop");
    expect(stopped).toMatchObject({ ok: true, run: { id: r.run.id, status: "failed" } });
    if (!stopped.ok) throw new Error("stopped");
    expect(stopped.run.outcome).toMatch(/^owner_stop: the owner stopped the run; /);
    expect(hang.stops[0]?.aborted).toBe(true);
    expect(hang.kills[0]?.aborted).toBe(false);
    // The act step never started after the stop.
    expect(hang.calls).toEqual([["--json", "--root", workspace]]);
    expect(e.ended.map((x) => x.id)).toEqual([r.run.id]);
    // Once ended, a second Stop is refused and changes nothing.
    expect(await stopCockpitRun(e.deps, r.run.id, "kill")).toMatchObject({ ok: false, error: "not_running", run: { status: "failed" } });
  });

  it("Kill aborts both signals (SIGKILL at once); the run ends failed owner_kill:", async () => {
    const contract = declared([{ name: "lane-remove", script: "scripts/lane-remove.sh", report: null, args: [] }]);
    const hang = abortableRunner();
    const e = env({ guardedRunner: hang.runner }, contract);
    setMode("lane-remove", "auto", contract);
    const r = await start(e, { action: "lane-remove" });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    await vi.waitFor(() => expect(hang.calls).toHaveLength(1));
    const killed = await stopCockpitRun(e.deps, r.run.id, "kill");
    if (!killed.ok) throw new Error(JSON.stringify(killed));
    expect(killed.run.outcome).toMatch(/^owner_kill: the owner killed the run; script_failed: ended/);
    expect(hang.stops[0]?.aborted).toBe(true);
    expect(hang.kills[0]?.aborted).toBe(true);
  });

  it("refuses an unknown run, a command run (its session has Stop and Kill), a card-held run and a running row this process does not run, changing nothing", async () => {
    const e = env();
    expect(await stopCockpitRun(e.deps, 999, "stop")).toMatchObject({ ok: false, error: "not_found" });
    setMode("backlog", "auto");
    const cmd = await start(e, { action: "backlog" });
    if (!cmd.ok || cmd.mode !== "auto") throw new Error("auto");
    await vi.waitFor(() => expect(getCockpitRun(store, cmd.run.id)?.session_id).toBe(100));
    expect(await stopCockpitRun(e.deps, cmd.run.id, "kill")).toMatchObject({ ok: false, error: "session_run", session_id: 100, run: { status: "running" } });
    setMode("handoff", "ask");
    const card = await start(e, { action: "handoff" });
    if (!card.ok || card.mode === "manual") throw new Error("card");
    expect(await stopCockpitRun(e.deps, card.run.id, "stop")).toMatchObject({ ok: false, error: "not_running", run: { status: "awaiting_approval" } });
    const orphan = Number(
      store
        .prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, status, started_at) VALUES (?, 'lane-remove', ?, 'owner', 'auto', 'running', ?)")
        .run(WS, JSON.stringify({ source: "cockpit", kind: "action", args: [], input: {} }), T0.toISOString()).lastInsertRowid,
    );
    expect(await stopCockpitRun(e.deps, orphan, "stop")).toMatchObject({ ok: false, error: "not_live" });
    expect(getCockpitRun(store, orphan)).toMatchObject({ status: "running", outcome: null });
    expect(await stopCockpitRun(e.deps, orphan, "pause" as "stop")).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("the real runner: Stop sends SIGTERM; a script that ignores it lives through the grace until Kill sends SIGKILL", async () => {
    const spin = join(tmp, "spin.sh");
    writeFileSync(spin, "while :; do :; done\n");
    const stop1 = new AbortController();
    const plain = runJanitorScript(spin, [], tmp, stop1.signal);
    setTimeout(() => stop1.abort(), 150);
    await expect(plain).rejects.toMatchObject({ name: "AbortError" });

    const stubborn = join(tmp, "stubborn.sh");
    writeFileSync(stubborn, "trap '' TERM\nwhile :; do :; done\n");
    const stop2 = new AbortController();
    const kill2 = new AbortController();
    let settled = false;
    const held = runJanitorScript(stubborn, [], tmp, stop2.signal, kill2.signal);
    held.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((r) => setTimeout(r, 200));
    stop2.abort();
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).toBe(false);
    kill2.abort();
    await expect(held).rejects.toMatchObject({ name: "AbortError" });

    // An already-ended run's signal starts nothing.
    await expect(runJanitorScript(spin, [], tmp, stop1.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
