// lq2 (D56): each Loomwright project has one owner-set Manager slot, and the page's `/automate` start is the Manager's
// queued kernel run on the D44/D47 crew-run path: found by `runLaunchOf`, continued by a decision on its held call,
// listed and resumed by the owner's Resume. The slot is owner-only and keyed by slot; the setup offer and lc-4's
// update message Wright and create nothing; the kernel refuses a Manager whose charter grants a merge tool, Skill,
// GitHub write or a shell prefix.
//
// Driven through the real `startCockpitAction`, `EventLoop` + `handleAutomateRun`, `decideApproval` and the paused-runs
// routes, with a recording `EventSessions`. Never the SDK, a model, a network or a real Loomwright.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { startApiServer } from "../src/api/server.js";
import type { ApiServer } from "../src/api/server.js";
import { decideApproval, holdOrUseGrant, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY, AUTOMATE_RUN_POLICY, handleAutomateRun } from "../src/automate/launch.js";
import type { RunStateRead } from "../src/automate/run-state.js";
import { dequeueRun, queuedRuns, wakeQueuedRuns } from "../src/automate/run-queue.js";
import { runLaunchOf } from "../src/automate/run-sessions.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { listPausedRuns, resumeRoutes } from "../src/gui/paused-runs.js";
import { registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { getCockpitRun, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import {
  MANAGER_CHARTER_RULES,
  MANAGER_OFFER_REF,
  isManagerSlotWrite,
  managerScopeGaps,
  managerStatus,
  pageRunRefusal,
  messageManagersOfUpdate,
  offerManagerSetup,
  projectManager,
  setProjectManager,
} from "../src/loomwright/project-crew.js";
import { EventLoop, getQueueRow, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { studioClaimHolder } from "../src/sessions/kernel-env.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { events } from "./loop-helpers.js";

const T0 = new Date("2026-12-06T10:00:00.000Z");
const REPO = "o/r";
const MANAGER_MODEL = "claude-sonnet-4-5";
const PLAN = ".supervisor/requirements/lw/_BACKLOG-2026-12-06-100000-lw.md";
const RUN_ID = "20261206-100000";
const TOKEN = "t".repeat(43);

let tmp: string;
let store: Store;
let workspace: string;
let ws: number;
const apis: ApiServer[] = [];
const cleanups: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-project-crew-"));
  store = new Store({ dataDir: join(tmp, "data") });
  workspace = makeCheckout(tmp, "sandbox", `https://github.com/${REPO}.git`);
  mkdirSync(join(workspace, ".supervisor", "requirements", "lw"), { recursive: true });
  writeFileSync(join(workspace, PLAN), "# lw: a plan doc\n\n## Status: pending\n\n## Checklist\n- [ ] .supervisor/requirements/lw/2026-12-06-100100-a.md\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(workspace, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  crew("lwm", {});
});

afterEach(async () => {
  for (const a of apis.splice(0)) await a.close();
  for (const c of cleanups.splice(0)) c();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/**
 * A registered crew member and its settings file: a Manager's narrow policy (Read only, no GitHub connector, no never
 * list, no workspaces) unless `o` widens it.
 */
function crew(id: string, o: { tools?: readonly string[]; bash?: readonly string[]; githubWrite?: boolean; githubRead?: boolean; never?: readonly string[]; status?: string; model?: string }): void {
  store
    .prepare("INSERT OR REPLACE INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', ?, 'owner', '{}')")
    .run(id, id, o.status ?? "active");
  const file = agentSettingsPath(store.dataDir, id);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      model: o.model ?? MANAGER_MODEL,
      effort: "high",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read", ...(o.tools ?? [])], allowedBashPrefixes: [...(o.bash ?? [])] },
      ...(o.never === undefined ? {} : { never: [...o.never] }),
      connectors: o.githubWrite === true ? { github: "write" } : o.githubRead === true ? { github: "read" } : [],
      workspaces: [],
    }),
  );
}

/** Wright's held `kernel_agent_create` card proposing crew member `id` named `name`, as the charter tool holds it. */
function holdDraft(id: string, name: string): number {
  return requestApproval(store, { agent: "wright", sessionId: null, action: "kernel_agent_create", payload: { input: { charter: { id, display_name: name } } }, source: "tool" }, T0).id;
}

function pinned(): ResolvedCockpitContract {
  return resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
}

const LIVE: RunStateRead = { ok: true, runs: [{ run_id: "run-1", title: "t", status: "running", current: null, pause_reason: null }], lock: { held: true, pid: 1 } };

function cockpit(): CockpitActionDeps {
  const sessions: EventSessions = {
    startSession: () => Promise.reject(new Error("a page start never starts a session itself")),
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: () => undefined,
  };
  return {
    store,
    now: () => T0,
    targetOf: (id) => (id === ws ? ({ workspace: { id: ws, path: workspace, repo: REPO }, installPath: join(tmp, "lw"), contract: pinned() } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no" }),
    sessions,
    wrightSettings: () => ({ model: "claude-wright", permissionMode: "default" }),
    // Single drain is no longer the page start's gate (D55): a live run state must not refuse it.
    readRunState: () => LIVE,
    killSwitchEngaged: () => false,
  };
}

function setMode(mode: "manual" | "ask" | "auto"): void {
  store
    .prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', ?, ?, 'owner') ON CONFLICT (workspace_id, action) DO UPDATE SET mode = excluded.mode")
    .run(ws, mode, T0.toISOString());
}

interface Loop {
  readonly loop: EventLoop;
  readonly starts: StartSessionParams[];
  end(id: number): void;
}

/** The kernel's loop over the launch, with a recording session manager whose started sessions are live rows at once. */
function kernelLoop(): Loop {
  const starts: StartSessionParams[] = [];
  const rows = new Map<number, Partial<SessionRow>>();
  const sessions: EventSessions = {
    async startSession(params) {
      starts.push(params);
      const id = 300 + starts.length;
      store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, ?, 'running', ?)").run(id, params.agent, params.cwd ?? null);
      rows.set(id, { id, agent: params.agent, status: "running", cwd: params.cwd ?? null });
      return { id } as unknown as SessionHandle;
    },
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: (id) => rows.get(id) as SessionRow | undefined,
  };
  return {
    loop: new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }),
    starts,
    end(id) {
      store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(id);
      rows.set(id, { ...(rows.get(id) ?? {}), status: "completed" });
    },
  };
}

async function pageStart(args: readonly string[] = ["--backlog", PLAN], over: Partial<CockpitActionDeps> = {}) {
  return startCockpitAction({ ...cockpit(), ...over }, { workspaceId: ws, action: "automate", startedBy: "owner", args });
}

it("D324: a start from a playbook's session keeps that playbook beside the page run, whose own fields still name none", async () => {
  setProjectManager(store, ws, "lwm", T0);
  setMode("auto");
  const started = await startCockpitAction(cockpit(), { workspaceId: ws, action: "automate", startedBy: "wright", args: ["--backlog", PLAN], playbook: 7 });
  expect(started).toMatchObject({ ok: true, run: { status: "done" } });
  const payload = JSON.parse(store.prepare<[], string>("SELECT payload_json FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get() as string) as Record<string, unknown>;
  expect(payload[AUTOMATE_RUN_KEY]).toMatchObject({ playbook: null, asked_by_playbook: 7 });
});

describe("the project's Manager slot (lq2)", () => {
  it("is set and emptied only through the owner's write, keyed by the slot; one crew member may manage many projects", () => {
    expect(projectManager(store, ws)).toBeUndefined();
    expect(setProjectManager(store, ws, "lwm", T0)).toMatchObject({ ok: true, manager: { workspace_id: ws, manager: "lwm" } });
    const other = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/other', 'o/other', ?, ?)").run(T0.toISOString(), T0.toISOString()).lastInsertRowid);
    expect(setProjectManager(store, other, "lwm", T0).ok).toBe(true);
    expect(setProjectManager(store, ws, null, T0)).toEqual({ ok: true, manager: null });
    expect(projectManager(store, ws)).toBeUndefined();
    expect(projectManager(store, other)?.manager).toBe("lwm");
    expect(events(store, "loomwright_manager_set").map((e) => e.payload)).toEqual([
      { workspace_id: ws, manager: "lwm" },
      { workspace_id: other, manager: "lwm" },
      { workspace_id: ws, manager: null },
    ]);
  });

  it("refuses Wright, an unknown or off crew member, and a charter that grants a merge tool, Skill, a charter editor, GitHub write or a shell prefix", () => {
    expect(setProjectManager(store, ws, "wright", T0)).toMatchObject({ ok: false, error: "manager_is_wright" });
    expect(setProjectManager(store, ws, "ghost", T0)).toMatchObject({ ok: false, error: "agent_unknown" });
    crew("sleepy", { status: "off" });
    expect(setProjectManager(store, ws, "sleepy", T0)).toMatchObject({ ok: false, error: "agent_not_active" });
    for (const [id, o, gap] of [
      ["merger", { tools: ["mcp__kernel__kernel_automate_merge_check"] }, "tool: mcp__kernel__kernel_automate_merge_check"],
      ["approver", { tools: ["mcp__kernel__kernel_merge_approval_request"] }, "tool: mcp__kernel__kernel_merge_approval_request"],
      ["skilled", { tools: ["Skill"] }, "tool: Skill"],
      ["editor", { tools: ["mcp__kernel__kernel_agent_update"] }, "tool: mcp__kernel__kernel_agent_update"],
      ["writer", { githubWrite: true }, "connector: github write"],
      ["sheller", { bash: ["bash /lw/scripts/automate-next-step.sh"] }, "bash prefix: bash /lw/scripts/automate-next-step.sh"],
      // Live test 2026-12-06: a page run gets no GitHub token, so any GitHub grant denies its gh calls.
      ["reader", { githubRead: true }, "connector: github (a page run gets no GitHub token, so this grant denies every gh call in it)"],
      // Live test 2026-12-06: a page run inherits the Manager's never list, so these would deny its push and PR work.
      ["blocker", { never: ["git_push"] }, "never: git_push (a page run needs it; each such call is still held for the owner)"],
      ["prless", { never: ["gh_pr_create", "gh_issue_close"] }, "never: gh_pr_create (a page run needs it; each such call is still held for the owner)"],
    ] as const) {
      crew(id, o);
      expect(managerScopeGaps(store, id)).toContain(gap);
      expect(setProjectManager(store, ws, id, T0)).toMatchObject({ ok: false, error: "manager_scope_too_broad" });
    }
    expect(managerScopeGaps(store, "lwm")).toEqual([]);
    // A never category a page run does not need (an issue close) is no conflict.
    crew("tidy", { never: ["gh_issue_close", "settings_write"] });
    expect(managerScopeGaps(store, "tidy")).toEqual([]);
    expect(projectManager(store, ws)).toBeUndefined();
    // The launch checks the same: a Manager whose never list grew to block push since it was assigned is refused, named.
    setProjectManager(store, ws, "tidy", T0);
    crew("tidy", { never: ["git_push"] });
    expect(pageRunRefusal(store, ws, "tidy", workspace)).toBe("manager_scope_too_broad: never: git_push (a page run needs it; each such call is still held for the owner)");
  });

  it("the API server refuses a kernel-started session's write of the slot; the owner's write and any read are answered", async () => {
    // Like every cockpit route, the slot is served where the cockpit engine runs (the daemon); the `studio` CLI answers 503.
    cleanups.push(
      registerLoomwrightCockpit(store, {
        now: () => T0,
        sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
        wrightSettings: () => undefined,
        baseEnv: {},
        resolveInstall: () => ({ installPath: join(tmp, "lw"), contract: { plugin_version: "18.3.0", commands: [] } as never }),
        reportRunner: async () => "{}",
        setupRunner: async () => "",
        gh: async () => "{}",
        readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
        killSwitchEngaged: () => false,
      }),
    );
    const api = await startApiServer({
      store,
      sessions: { stopAll: async () => [], abandonSession: () => "abandoned" },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [],
      token: TOKEN,
      routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
    });
    apis.push(api);
    const call = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${api.port}/loomwright/workspaces/${ws}/manager`, {
        method,
        headers: { Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const refused = await call("PUT", { agent: "lwm" }, { [SESSION_MARKER_HEADER]: "9" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("session_refused");
    expect(projectManager(store, ws)).toBeUndefined();
    expect((await call("PUT", { agent: "lwm" })).status).toBe(200);
    expect(await (await call("GET", undefined, { [SESSION_MARKER_HEADER]: "9" })).json()).toMatchObject({ workspace_id: ws, manager: "lwm" });
    expect((await call("PUT", { agent: "lwm", extra: 1 })).status).toBe(400);
    expect(isManagerSlotWrite("GET", `/loomwright/workspaces/${ws}/manager`)).toBe(false);
    // No kernel tool names the slot.
    for (const tool of mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).tools) expect(tool.name, tool.name).not.toMatch(/manager_set|project_crew|project_manager/);
  });
});

describe("Wright drafts and keeps the Manager; nothing is created for it (lq2)", () => {
  it("the setup offer messages Wright once per project while the slot is empty, and creates or assigns nothing", () => {
    const agentsBefore = store.prepare("SELECT count(*) FROM agents").pluck().get();
    expect(offerManagerSetup(store, ws, T0)).toBe(true);
    expect(offerManagerSetup(store, ws, T0)).toBe(false);
    const rows = store.prepare<[], { payload_json: string; source_ref: string }>("SELECT payload_json, source_ref FROM event_queue").all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source_ref).toBe(`${MANAGER_OFFER_REF}:${ws}`);
    const payload = JSON.parse(rows[0]?.payload_json ?? "{}") as { agent: string; text: string };
    expect(payload.agent).toBe("wright");
    expect(payload.text).toContain("LW Manager");
    // Live test 2026-12-06: the offer states what a page run needs, so Wright's draft does not block the run's push.
    expect(payload.text).toContain(MANAGER_CHARTER_RULES);
    expect(payload.text).toMatch(/inherits the Manager's never list, so leave git_push, gh_pr_create, gh_pr_edit, gh_pr_comment off it/);
    expect(payload.text).toMatch(/no GitHub connector at all/);
    expect(payload.text).toMatch(/no automate tool: kernel_automate_prepare and kernel_automate_state belong to the Hand tickets job, which needs GitHub write/);
    expect(payload.text).toMatch(/a merge tool \(kernel_automate_merge_check, kernel_merge_approval_request\)/);
    expect(payload.text).not.toMatch(/no GitHub write/);
    expect(store.prepare("SELECT count(*) FROM agents").pluck().get()).toBe(agentsBefore);
    expect(projectManager(store, ws)).toBeUndefined();
    // A project whose slot is set gets no offer.
    const other = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/b', 'o/b', ?, ?)").run(T0.toISOString(), T0.toISOString()).lastInsertRowid);
    setProjectManager(store, other, "lwm", T0);
    expect(offerManagerSetup(store, other, T0)).toBe(false);
  });

  it("after the owner denies Wright's draft the offer can be sent again, on an owner act only; while one is open it is not (no loop)", () => {
    expect(offerManagerSetup(store, ws, T0)).toBe(true);
    const first = store.prepare<[], number>("SELECT id FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get() as number;
    // Wright has the offer: drafting, and a second ask is a no-op.
    expect(managerStatus(store, ws)).toMatchObject({ state: "drafting", offer_queue_id: first });
    expect(offerManagerSetup(store, ws, T0)).toBe(false);
    // Wright's turn ran and raised its draft: waiting in Approvals, still no second offer.
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(first);
    const card = holdDraft("lw-manager", "LW Manager");
    expect(managerStatus(store, ws)).toEqual({ state: "draft_waiting", approval_id: card, name: "LW Manager", agent: "lw-manager" });
    expect(offerManagerSetup(store, ws, T0)).toBe(false);
    // The owner denies it: none, and the next owner act sends a second offer, with its own source_ref.
    decideApproval(store, { id: card, decision: "deny", by: "owner" }, T0);
    expect(managerStatus(store, ws)).toMatchObject({ state: "none", last_offer: { queue_id: first, ended: "denied" } });
    expect(offerManagerSetup(store, ws, T0)).toBe(true);
    const refs = store.prepare<[], string>(`SELECT source_ref FROM event_queue WHERE source_ref LIKE '${MANAGER_OFFER_REF}%' ORDER BY id`).pluck().all();
    expect(refs).toEqual([`${MANAGER_OFFER_REF}:${ws}`, `${MANAGER_OFFER_REF}:${ws}:2`]);
    const second = JSON.parse(store.prepare<[], string>("SELECT payload_json FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get() as string) as { text: string };
    expect(second.text).toMatch(/did not take the last draft/);
    expect(offerManagerSetup(store, ws, T0)).toBe(false);
  });

  it("in state none it lists the crew members the owner may assign now (existing Managers first), and Use <name> is the plain slot write with every check (owner, 2026-12-06)", () => {
    // Another project already managed by lwm; a narrow crew member with no project; three the kernel would refuse.
    const other = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/b', 'o/b', ?, ?)").run(T0.toISOString(), T0.toISOString()).lastInsertRowid);
    setProjectManager(store, other, "lwm", T0);
    crew("quiet", {});
    crew("ticketer", { githubWrite: true });
    crew("blocker", { never: ["git_push"] });
    crew("sleepy", { status: "off" });
    crew("wright", {});
    const status = managerStatus(store, ws);
    expect(status).toEqual({
      state: "none",
      last_offer: null,
      candidates: [
        { agent: "lwm", name: "lwm", manages: 1 },
        { agent: "quiet", name: "quiet", manages: 0 },
      ],
    });
    // Use lwm: the same owner write, no new charter, no offer, no approval card.
    expect(setProjectManager(store, ws, "lwm", T0)).toMatchObject({ ok: true, manager: { manager: "lwm" } });
    expect(managerStatus(store, ws)).toMatchObject({ state: "assigned", manager: "lwm" });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
    expect(store.prepare(`SELECT count(*) FROM event_queue WHERE source_ref LIKE '${MANAGER_OFFER_REF}%'`).pluck().get()).toBe(0);
    // A candidate whose charter grew since it was listed is still refused by the write, naming the conflict.
    crew("quiet", { never: ["gh_pr_create"] });
    expect(setProjectManager(store, other, "quiet", T0)).toMatchObject({ ok: false, error: "manager_scope_too_broad", gaps: [expect.stringMatching(/^never: gh_pr_create/)] });
    // After a denied draft the choices are offered too.
    const third = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES ('/w/c', 'o/c', ?, ?)").run(T0.toISOString(), T0.toISOString()).lastInsertRowid);
    offerManagerSetup(store, third, T0);
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    decideApproval(store, { id: holdDraft("dup", "LW Manager 2"), decision: "deny", by: "owner" }, T0);
    expect(managerStatus(store, third)).toMatchObject({ state: "none", last_offer: { ended: "denied" }, candidates: [{ agent: "lwm", manages: 2 }] });
    // The offer tells Wright the owner can reuse an existing Manager with one click.
    const offer = store.prepare<[], string>(`SELECT json_extract(payload_json, '$.text') FROM event_queue WHERE source_ref LIKE '${MANAGER_OFFER_REF}:${third}%'`).pluck().get();
    expect(offer).toMatch(/Propose lwm, already a Manager of another project.*Use <name>/);
  });

  it("the status reads draft_approved when the owner approved a drafted crew member that fills no slot yet, and assigned once it does", () => {
    offerManagerSetup(store, ws, T0);
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    const card = holdDraft("lwm", "LW Manager");
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once' WHERE id = ?").run(card);
    expect(managerStatus(store, ws)).toEqual({ state: "draft_approved", approval_id: card, agent: "lwm", name: "LW Manager" });
    expect(offerManagerSetup(store, ws, T0)).toBe(false);
    setProjectManager(store, ws, "lwm", T0);
    expect(managerStatus(store, ws)).toMatchObject({ state: "assigned", manager: "lwm" });
  });

  it("a Loomwright update that changes what an action needs (lc-4 reconsent) messages Wright once per change, naming the Managers; none while no project has one", () => {
    expect(messageManagersOfUpdate(store, "18.8.0 → 18.9.1", [{ name: "automate", reasons: ["exclusive_dropped"] }], T0)).toBe(0);
    setProjectManager(store, ws, "lwm", T0);
    expect(messageManagersOfUpdate(store, "18.8.0 → 18.9.1", [{ name: "automate", reasons: ["exclusive_dropped"] }, { name: "janitor-act" }], T0)).toBe(2);
    expect(messageManagersOfUpdate(store, "18.8.0 → 18.9.1", [{ name: "automate", reasons: ["exclusive_dropped"] }], T0)).toBe(0);
    const texts = store.prepare<[], string>("SELECT json_extract(payload_json, '$.text') FROM event_queue ORDER BY id").pluck().all();
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain(`lwm (${workspace})`);
    expect(texts[0]).toContain("exclusive_dropped");
    expect(texts[0]).toMatch(/never edits its own charter/);
  });
});

describe("a page start is the Manager's queued crew run (lq2, D56)", () => {
  it("a plan doc that lives only on the meta branch is listed and queues; /automate pulls it into the working tree itself", async () => {
    const metaPlan = ".supervisor/requirements/open/_BACKLOG-2026-12-05-153000-all-open-items.md";
    const root = join(tmp, "branch-mode");
    mkdirSync(root);
    const git = (...args: string[]): string =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q", "-b", "main");
    writeFileSync(join(root, ".gitignore"), "# loomwright-meta-branch: loomwright-meta\n");
    git("add", ".gitignore");
    git("commit", "-q", "-m", "main");
    git("switch", "-q", "--orphan", "loomwright-meta");
    mkdirSync(join(root, ".supervisor", "requirements", "open"), { recursive: true });
    writeFileSync(join(root, metaPlan), "# All open items\n\n## Checklist\n- [ ] .supervisor/requirements/open/a.md\n- [ ] .supervisor/requirements/open/b.md\n");
    git("add", "-f", ".supervisor");
    git("commit", "-q", "-m", "meta");
    git("update-ref", "refs/remotes/origin/loomwright-meta", "HEAD");
    git("switch", "-q", "-f", "main");
    git("branch", "-q", "-D", "loomwright-meta");
    rmSync(join(root, ".supervisor"), { recursive: true, force: true });
    workspace = root;
    store.prepare("UPDATE saved_workspaces SET path = ? WHERE id = ?").run(root, ws);
    setProjectManager(store, ws, "lwm", T0);
    setMode("auto");
    const started = await pageStart(["--backlog", metaPlan, "--limit", "43"]);
    expect(started.ok).toBe(true);
    if (!started.ok || started.run === null) return;
    expect(started.run).toMatchObject({ status: "done" });
    expect(started.run.outcome).toMatch(/queued: run queue \d+, lwm's run/);
    const payload = JSON.parse(store.prepare<[], string>("SELECT payload_json FROM event_queue ORDER BY id DESC LIMIT 1").pluck().get() ?? "{}") as { automate_run?: { backlog?: string; flags?: { limit?: number; parallel?: number } } };
    expect(payload.automate_run).toMatchObject({ backlog: join(root, metaPlan), flags: { limit: 43 } });
  });

  it("without a Manager it is refused no_manager_assigned and nothing is queued; an unlisted path is invalid_backlog; a merge arg stays merge_refused", async () => {
    setMode("auto");
    expect(await pageStart()).toMatchObject({ ok: false, error: "no_manager_assigned", run: { status: "refused" } });
    setProjectManager(store, ws, "lwm", T0);
    expect(await pageStart(["--backlog", ".supervisor/requirements/lw/elsewhere.md"])).toMatchObject({ ok: false, error: "invalid_backlog" });
    expect(await pageStart(["--resume", RUN_ID])).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await pageStart(["--backlog", PLAN, "--auto-merge"])).toMatchObject({ ok: false, error: "merge_refused" });
    expect(queuedRuns(store)).toEqual([]);
  });

  it("lq8 (D60): takes Loomwright's flags as checked numbers, and never --parallel for a plan with one item to do", async () => {
    setProjectManager(store, ws, "lwm", T0);
    setMode("auto");
    // The plan here has one unchecked item: parallel mode is refused before any provider or Loomwright check.
    expect(await pageStart(["--backlog", PLAN, "--parallel", "2"])).toMatchObject({ ok: false, error: "parallel_single_item" });
    expect(await pageStart(["--backlog", PLAN, "--limit", "0"])).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await pageStart(["--backlog", PLAN, "--limit", "2", "--limit", "3"])).toMatchObject({ ok: false, error: "invalid_input" });
    expect(queuedRuns(store)).toEqual([]);
    const started = await pageStart(["--backlog", PLAN, "--max-tokens", "900", "--limit", "2"]);
    if (!started.ok || started.run === null) throw new Error("started");
    await started.done;
    const payload = store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE json_extract(payload_json, '$.automate_run.kind') = 'backlog' ORDER BY id DESC LIMIT 1").pluck().get();
    expect(JSON.parse(payload as string).automate_run.flags).toEqual({ limit: 2, max_tokens: 900 });
  });

  describe("D175: a start without --parallel takes Loomwright's own answer for the repo's lanes-at-once default", () => {
    const TWO = ".supervisor/requirements/lw/_BACKLOG-2026-12-22-100000-two.md";
    const queuedFlags = (): unknown => JSON.parse(store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE json_extract(payload_json, '$.automate_run.kind') = 'backlog' ORDER BY id DESC LIMIT 1").pluck().get() ?? "{}").automate_run?.flags;
    // D293: a queued run holds its plan's items, so a second start of the same plan is refused for them before its lanes
    // are looked at. These tests are about the lanes: each start finds an empty queue.
    const clearQueue = (): void => queuedRuns(store).forEach((q) => void dequeueRun(store, q.queue_id, T0));
    const profile = (value: number) => ({ parallelResolve: () => ({ kind: "count", value, source: "profile" }) as const, hasParallelResolve: () => true });
    beforeEach(() => {
      writeFileSync(join(workspace, TWO), "# two\n\n## Status: pending\n\n## Checklist\n- [ ] .supervisor/requirements/lw/a.md\n- [ ] .supervisor/requirements/lw/b.md\n");
      setProjectManager(store, ws, "lwm", T0);
      setMode("auto");
    });

    it("a profile count becomes the launch's explicit --parallel with every D60 check; the CLI login is still needed", async () => {
      const resolved: string[] = [];
      const deps = { ...profile(3), parallelResolve: (install: string, checkout: string) => {
          resolved.push(`${install} ${checkout}`);
          return { kind: "count", value: 3, source: "profile" } as const;
        }, runAuthProviderId: () => "cli-login", parallelInitCheck: () => ({ ok: true }) as const };
      const started = await pageStart(["--backlog", TWO], deps);
      if (!started.ok || started.run === null) throw new Error("started");
      await started.done;
      expect(queuedFlags()).toEqual({ parallel: 3 });
      expect(resolved[0]).toBe(`${join(tmp, "lw")} ${workspace}`);
      clearQueue();
      // On the API key, the profile's lanes are refused as a typed --parallel is, naming the default and the way out.
      const refused = await pageStart(["--backlog", TWO], { ...deps, runAuthProviderId: () => "api-key" });
      expect(refused).toMatchObject({ ok: false, error: "parallel_needs_cli_login" });
      expect(refused.ok ? "" : refused.message).toMatch(/lanes-at-once default \(3, in Settings\).*tick one item at a time/);
    });

    it("a one-item plan runs one item at a time (D60), and --parallel 0 is sent as the owner's sequential run with no lane checks", async () => {
      const started = await pageStart(["--backlog", PLAN], { ...profile(4), runAuthProviderId: () => "api-key" });
      if (!started.ok || started.run === null) throw new Error("started");
      await started.done;
      expect(queuedFlags()).toEqual({ parallel: 0 });
      const zero = await pageStart(["--backlog", TWO, "--parallel", "0"], { parallelResolve: () => { throw new Error("a typed flag is never resolved"); }, hasParallelResolve: () => true, runAuthProviderId: () => "api-key", parallelInitCheck: () => { throw new Error("no lanes, no init-check"); } });
      if (!zero.ok || zero.run === null) throw new Error("started");
      await zero.done;
      expect(queuedFlags()).toEqual({ parallel: 0 });
      clearQueue();
      // An install older than 18.34.0 (no parallel-resolve) never defined --parallel 0: refused, nothing queued.
      const old = await pageStart(["--backlog", TWO, "--parallel", "0"], { hasParallelResolve: () => false });
      expect(old).toMatchObject({ ok: false, error: "parallel_zero_unsupported" });
      expect(old.ok ? "" : old.message).toMatch(/predates --parallel 0.*leave Parallel empty/);
    });

    it("none changes nothing; an unreadable answer from an install that has the reader starts nothing; an older install is as before", async () => {
      const none = await pageStart(["--backlog", TWO], { parallelResolve: () => ({ kind: "none", why: "the profile sets no lanes-at-once default (parallel: 0)" }), hasParallelResolve: () => true });
      if (!none.ok || none.run === null) throw new Error("started");
      await none.done;
      expect(queuedFlags()).toBeUndefined();
      clearQueue();
      const before = queuedRuns(store).length;
      expect(await pageStart(["--backlog", TWO], { parallelResolve: () => ({ kind: "unknown", why: "parallel_resolve_failed: timeout" }), hasParallelResolve: () => true })).toMatchObject({ ok: false, error: "parallel_unresolved" });
      expect(queuedRuns(store)).toHaveLength(before);
      const old = await pageStart(["--backlog", TWO], { parallelResolve: () => ({ kind: "unknown", why: "usage" }), hasParallelResolve: () => false });
      if (!old.ok || old.run === null) throw new Error("started");
      await old.done;
      expect(queuedFlags()).toBeUndefined();
    });
  });

  it("with a Manager it is queued (never refused run_live), honouring the action's Ask card, and the kernel starts it as the Manager's session: no playbook, its model, the run policy", async () => {
    setProjectManager(store, ws, "lwm", T0);
    setMode("ask");
    const asked = await pageStart();
    if (!asked.ok || asked.run === null) throw new Error("an Ask card");
    expect(asked.run.status).toBe("awaiting_approval");
    expect(queuedRuns(store)).toEqual([]);
    // Auto: queued at once, the cockpit run closed done naming the queue row.
    setMode("auto");
    const started = await pageStart();
    if (!started.ok || started.run === null) throw new Error("started");
    const row = await started.done;
    expect(row).toMatchObject({ status: "done", outcome: expect.stringMatching(/^queued: run queue \d+, lwm's run$/) });
    const queued = queuedRuns(store);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ agent: "lwm", kind: "backlog", checkout: workspace, source: "manual", backlog: join(workspace, PLAN) });
    const payload = JSON.parse(getQueueRow(store, queued[0]!.queue_id)?.payload_json ?? "{}") as Record<string, Record<string, unknown>>;
    expect(payload[AUTOMATE_RUN_KEY]).toMatchObject({ workspace_id: ws, playbook: null, source_session: null, started_by: "owner", repo: REPO });

    const k = kernelLoop();
    await k.loop.tick();
    expect(k.starts).toHaveLength(1);
    const params = k.starts[0] as StartSessionParams;
    expect(params).toMatchObject({ agent: "lwm", model: MANAGER_MODEL, effort: "high", cwd: workspace, prompt: `/loomwright:automate --backlog ${join(workspace, PLAN)} --inline-phases`, claimHolder: studioClaimHolder(REPO, hostname()) });
    expect(params).not.toHaveProperty("playbook");
    // 28l: a page run has no playbook, so no PR claim scope is set (Loomwright's own applies) and no skip is recorded.
    expect(params).not.toHaveProperty("claimOwners");
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = 'pr_claim_skipped'").pluck().get()).toBe(0);
    expect(params).not.toHaveProperty("task");
    expect(params.policy.allowedTools).toEqual([...AUTOMATE_RUN_POLICY.allowedTools]);
    expect(getCockpitRun(store, row.id)?.status).toBe("done");
  });

  it("is a kernel run session in every sense: runLaunchOf finds it, a decision on its held push continues that session (D47), and Resume lists and queues it", async () => {
    setProjectManager(store, ws, "lwm", T0);
    setMode("auto");
    await (await pageStart().then((r) => (r.ok && r.run !== null ? r : Promise.reject(new Error("start"))))).done;
    const k = kernelLoop();
    await k.loop.tick();
    const session = 301;
    expect(runLaunchOf(store, session)).toMatchObject({ agent: "lwm", run: { workspace_id: ws } });

    // The run session holds a push and ends its turn; the owner allows it once: the same session is continued.
    const held = holdOrUseGrant(store, { agent: "lwm", sessionId: session, action: "git push", payload: { tool: "Bash", command: "git push origin feature/x", cwd: workspace }, tool: "Bash" }, T0);
    k.end(session);
    decideApproval(store, { id: held.id, decision: "once", by: "owner" }, T0);
    const cont = store.prepare<[string], { id: number; payload_json: string }>("SELECT id, payload_json FROM event_queue WHERE source_ref = ?").get(`approval:${held.id}`);
    expect(JSON.parse(cont?.payload_json ?? "{}")[AUTOMATE_RUN_KEY]).toMatchObject({ kind: "continue", of: "backlog", session, workspace_id: ws });
    await k.loop.tick();
    expect(k.starts[1]).toMatchObject({ agent: "lwm", continueFrom: session, model: MANAGER_MODEL });
    expect(getWorkStep(store, `event:${cont?.id}:automate-run`)?.result).toEqual({ session_id: 302 });

    // The run parks; the owner's Resume lists it (never no_kernel_run) and queues a page resume as the Manager's.
    k.end(302);
    mkdirSync(join(workspace, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(workspace, ".supervisor", "automate", `${RUN_ID}.md`), `# Automate Run: lw\n## Status: paused\n`);
    const listed = listPausedRuns(store).runs.find((r) => r.run_id === RUN_ID);
    expect(listed).toMatchObject({ agent: "lwm", blocked: null });
    const resumed = await route("POST", "/automate/paused-runs/:run_id/resume", { run_id: RUN_ID }, { agent: "lwm", checkout: workspace });
    expect(resumed.status).toBe(200);
    const q = (resumed.body as { queue_id: number }).queue_id;
    expect(JSON.parse(getQueueRow(store, q)?.payload_json ?? "{}")[AUTOMATE_RUN_KEY]).toMatchObject({ kind: "resume", run_id: RUN_ID, workspace_id: ws, playbook: null });
    await k.loop.tick();
    expect(k.starts[2]).toMatchObject({ agent: "lwm", prompt: `/loomwright:automate --resume ${RUN_ID} --inline-phases`, model: MANAGER_MODEL });
  });

  it("its launch checks the slot instead of a playbook: a Manager unassigned, off or widened since it was queued starts nothing, and Resume says why", async () => {
    setProjectManager(store, ws, "lwm", T0);
    setMode("auto");
    await (await pageStart().then((r) => (r.ok && r.run !== null ? r : Promise.reject(new Error("start"))))).done;
    const q = queuedRuns(store)[0]!.queue_id;
    setProjectManager(store, ws, null, T0);
    const k = kernelLoop();
    await k.loop.tick();
    expect(k.starts).toEqual([]);
    expect(getWorkStep(store, `event:${q}:automate-run`)?.result).toEqual({ session_id: null, skipped: `manager_not_assigned: lwm is not workspace ${ws}'s Manager` });

    // A widened charter is refused at launch too (the slot was set before the widening).
    setProjectManager(store, ws, "lwm", T0);
    await (await pageStart().then((r) => (r.ok && r.run !== null ? r : Promise.reject(new Error("start"))))).done;
    const q2 = queuedRuns(store)[0]!.queue_id;
    crew("lwm", { githubWrite: true });
    wakeQueuedRuns(store, new Date());
    await k.loop.tick();
    expect(getWorkStep(store, `event:${q2}:automate-run`)?.result).toEqual({ session_id: null, skipped: "manager_scope_too_broad: connector: github write" });
    // Resume of a page run whose Manager is no longer valid is blocked, in words.
    mkdirSync(join(workspace, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(workspace, ".supervisor", "automate", `${RUN_ID}.md`), `# Automate Run: lw\n## Status: paused\n`);
    expect(listPausedRuns(store).runs.find((r) => r.run_id === RUN_ID)?.blocked).toBe("manager_not_assigned");
  });

  it("each run counts against the Manager: a start over its sessions-at-once limit waits in the queue", async () => {
    setProjectManager(store, ws, "lwm", T0);
    setMode("auto");
    await (await pageStart().then((r) => (r.ok && r.run !== null ? r : Promise.reject(new Error("start"))))).done;
    const q = queuedRuns(store)[0]!.queue_id;
    const { AdmissionRefusedError } = await import("../src/sessions/index.js");
    const loop = new EventLoop({
      store,
      handlers: { message: handleAutomateRun },
      sessions: {
        startSession: (p) => Promise.reject(new AdmissionRefusedError("agent_sessions_at_once", null, `agent_sessions_at_once: ${p.agent} is at its sessions at once`)),
        resumeSession: () => Promise.reject(new Error("unexpected")),
        getSession: () => undefined,
      },
    });
    await loop.tick();
    expect(getQueueRow(store, q)).toMatchObject({ status: "pending", last_error: "agent_sessions_at_once: lwm is at its sessions at once" });
    expect(queuedRuns(store).map((r) => r.queue_id)).toEqual([q]);
  });
});

async function route(method: string, path: string, params: Record<string, string>, body: unknown): Promise<ContributedRouteResponse> {
  const r = resumeRoutes.find((x) => x.method === method && x.path === path);
  if (r === undefined) throw new Error(`no route ${path}`);
  const req: ContributedRouteRequest = { params, query: {}, body, store, now: () => T0 };
  return r.handler(req);
}
