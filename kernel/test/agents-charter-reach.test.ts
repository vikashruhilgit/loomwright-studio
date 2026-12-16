// D115: a crew member's charter shows the projects it actually serves. `charterReach` flags each folder the member
// reaches (a project's Manager slot, sessions started there) that no workspace in its charter holds; `GET /agents/:id`
// carries `serves` and `workspace_mismatches`, the roster a count; `POST /agents/:id/workspaces/add` is the owner's
// confirm of one flagged path, refused to a session and for any path not flagged. The live case is lw-manager on
// 2026-12-16: charter studio-sandbox only, Manager of loomwright (project 3, auto mode), 131 coordinator sessions in
// the loomwright checkout and 187 wakes in its own memory dir. A temp data dir and a real loopback API server.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentFilePaths, agentSettingsPath, agentsContribution, createAgent } from "../src/agents/index.js";
import { charterReach, isAgentWorkspaceAdd } from "../src/agents/charter-reach.js";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, mergeContributions } from "../src/features/index.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const T0 = "2026-12-16T13:20:00.000Z";
const TOKEN = "0123456789abcdef".repeat(4);

let env: LoopEnv;
let root: string;
let sandbox: string;
let loomwright: string;
let server: ApiServer;

beforeEach(async () => {
  env = loopEnv(T0);
  root = dirname(env.dataDir);
  sandbox = join(root, "studio-work", "studio-sandbox");
  loomwright = join(root, "studio-work", "loomwright");
  for (const d of [sandbox, loomwright]) mkdirSync(d, { recursive: true });
  server = await startApiServer(
    {
      store: env.store,
      sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [stubProvider()],
      token: TOKEN,
      routes: mergeContributions([agentsContribution], PHASE1_RESERVED).routes,
    },
    { now: env.now },
  );
});

afterEach(async () => {
  await server.close();
  env.cleanup();
});

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The live case's shape: lw-manager, charter studio-sandbox only, Manager of projects 1 (sandbox) and 3 (loomwright). */
function liveCase(): void {
  const made = createAgent(
    env.store,
    env.dataDir,
    {
      id: "lw-manager",
      display_name: "LW Manager",
      avatar: { shape: "crab", hue: "crew-teal" },
      persona: "Answers Loomwright run questions.",
      duties: ["Answer run questions."],
      boundaries: [],
      model: "claude-sonnet-5-5",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [], never: [] },
      workspaces: [sandbox],
    },
    { by: "owner", homeDir: join(root, "home") },
    new Date(T0),
  );
  expect(made).toMatchObject({ ok: true });
  const ws = env.store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (?, ?, ?, 't', 't')");
  ws.run(1, sandbox, "vikashruhilgit/studio-sandbox");
  ws.run(3, loomwright, "vikashruhilgit/loomwright");
  const crew = env.store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, 'lw-manager', 't')");
  crew.run(1);
  crew.run(3);
  env.store.prepare("INSERT INTO project_question_settings (workspace_id, allowed_kinds, set_at, auto_mode) VALUES (3, '[\"run_stop_question\",\"AUT-RESUME\"]', 't', 1)").run();
  const session = env.store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES ('lw-manager', 'completed', ?, ?)");
  for (let i = 0; i < 3; i++) session.run(loomwright, `2026-12-16T13:1${i}:29.482Z`);
  // A coordinator in a worktree inside the checkout reads as the checkout.
  session.run(join(loomwright, ".claude", "worktrees", "w1"), "2026-12-15T10:00:00.000Z");
  const memoryDir = agentFilePaths(env.dataDir, "lw-manager").memoryDir;
  for (let i = 0; i < 5; i++) session.run(memoryDir, "2026-12-16T13:18:19.453Z");
  session.run(sandbox, "2026-12-09T02:50:46.666Z");
}

describe("charterReach (D115)", () => {
  it("flags the served project its charter doesn't list, with its sessions, and never the member's own memory dir", () => {
    liveCase();
    const reach = charterReach(env.store, "lw-manager", "LW Manager", [sandbox], join(root, "home"));
    expect(reach.serves).toEqual([
      { workspace_id: 1, path: sandbox, repo: "vikashruhilgit/studio-sandbox", listed: true, auto_mode: false, allowed_kinds: 0 },
      { workspace_id: 3, path: loomwright, repo: "vikashruhilgit/loomwright", listed: false, auto_mode: true, allowed_kinds: 2 },
    ]);
    expect(reach.mismatches).toEqual([
      {
        path: loomwright,
        workspace_id: 3,
        repo: "vikashruhilgit/loomwright",
        manager_slot: true,
        sessions: 4,
        last_session_at: "2026-12-16T13:12:29.482Z",
        blocked: null,
        line: `LW Manager is loomwright's Manager and has run 4 sessions there (latest 2026-12-16 13:12Z), but its charter doesn't list ${loomwright}.`,
      },
    ]);
  });

  it("flags sessions in an unsaved folder by their own cwd, and nothing once every folder is listed", () => {
    liveCase();
    const stray = join(root, "elsewhere");
    mkdirSync(stray);
    env.store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES ('lw-manager', 'completed', ?, '2026-12-10T00:00:00.000Z')").run(stray);
    const paths = charterReach(env.store, "lw-manager", "LW Manager", [sandbox], join(root, "home")).mismatches?.map((m) => [m.path, m.manager_slot, m.sessions]);
    expect(paths).toEqual([
      [loomwright, true, 4],
      [stray, false, 1],
    ]);
    expect(charterReach(env.store, "lw-manager", "LW Manager", [sandbox, loomwright, stray], join(root, "home")).mismatches).toEqual([]);
  });

  it("says unknown (null), never none, when the charter's workspaces can't be read", () => {
    liveCase();
    const reach = charterReach(env.store, "lw-manager", "LW Manager", null, join(root, "home"));
    expect(reach.mismatches).toBeNull();
    // Whether a served project is listed is unknown too: null, never false ("not in its charter").
    expect(reach.serves.map((p) => [p.workspace_id, p.listed])).toEqual([
      [1, null],
      [3, null],
    ]);
  });

  it("GET /agents/:id says serves[].listed is null when the settings file does not read ok", async () => {
    liveCase();
    writeFileSync(agentSettingsPath(env.dataDir, "lw-manager"), "{not json");
    const shown = await api("GET", "/agents/lw-manager");
    expect(shown.status).toBe(200);
    expect(shown.body.workspaces).toBeNull();
    expect(shown.body.workspace_mismatches).toBeNull();
    expect((shown.body.serves as { listed: unknown }[]).map((p) => p.listed)).toEqual([null, null]);
  });

  it("flags a folder the settings reader would refuse, saying why it can't be added", () => {
    liveCase();
    const docs = join(root, "home", "Documents", "repo");
    env.store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES ('lw-manager', 'completed', ?, 't')").run(docs);
    const m = charterReach(env.store, "lw-manager", "LW Manager", [sandbox, loomwright], join(root, "home")).mismatches ?? [];
    expect(m).toHaveLength(1);
    expect(m[0]?.blocked).toMatch(/macOS-protected/);
    expect(m[0]?.line).toMatch(/It can't be added: .*macOS-protected/);
  });
});

describe("the routes (D115)", () => {
  it("GET /agents/:id carries serves and the mismatch; GET /agents its count", async () => {
    liveCase();
    const shown = await api("GET", "/agents/lw-manager");
    expect(shown.status).toBe(200);
    expect(shown.body.workspaces).toEqual([sandbox]);
    expect((shown.body.serves as unknown[]).length).toBe(2);
    expect(shown.body.workspace_mismatches).toMatchObject([{ path: loomwright, manager_slot: true, workspace_id: 3 }]);
    const roster = await api("GET", "/agents");
    const entry = (roster.body.agents as { id: string; workspace_mismatches: number | null }[]).find((a) => a.id === "lw-manager");
    expect(entry?.workspace_mismatches).toBe(1);
    expect((roster.body.agents as { id: string; workspace_mismatches: number | null }[])[0]).toMatchObject({ id: "wright", workspace_mismatches: 0 });
  });

  it("the owner's confirm adds the flagged path, and the composer's list (GET /agents/:id workspaces) then has it", async () => {
    liveCase();
    const added = await api("POST", "/agents/lw-manager/workspaces/add", { path: loomwright });
    expect(added).toMatchObject({ status: 200, body: { field: "workspaces", old: [sandbox], new: [sandbox, loomwright], changed: true } });
    const file = JSON.parse(readFileSync(agentSettingsPath(env.dataDir, "lw-manager"), "utf8")) as { workspaces: string[]; model: string };
    expect(file.workspaces).toEqual([sandbox, loomwright]);
    expect(file.model).toBe("claude-sonnet-5-5");
    expect(events(env.store, "agent_settings_set").map((e) => e.payload)).toEqual([{ id: "lw-manager", field: "workspaces", old: [sandbox], new: [sandbox, loomwright], by: "owner" }]);
    const shown = await api("GET", "/agents/lw-manager");
    expect(shown.body.workspaces).toEqual([sandbox, loomwright]);
    expect(shown.body.workspace_mismatches).toEqual([]);
    // Again: already listed, nothing written.
    expect(await api("POST", "/agents/lw-manager/workspaces/add", { path: loomwright })).toMatchObject({ status: 200, body: { changed: false } });
    expect(events(env.store, "agent_settings_set")).toHaveLength(1);
  });

  it("never adds a path the kernel didn't flag, a blocked one, or one a session asks for", async () => {
    liveCase();
    const before = readFileSync(agentSettingsPath(env.dataDir, "lw-manager"), "utf8");
    expect(await api("POST", "/agents/lw-manager/workspaces/add", { path: join(root, "anything") })).toMatchObject({ status: 409, body: { error: "not_offered" } });
    expect(await api("POST", "/agents/lw-manager/workspaces/add", {})).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(await api("POST", "/agents/lw-manager/workspaces/add", { path: loomwright }, { [SESSION_MARKER_HEADER]: "1" })).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect(await api("POST", "/agents/wright/workspaces/add", { path: loomwright })).toMatchObject({ status: 409, body: { error: "reserved" } });
    expect(readFileSync(agentSettingsPath(env.dataDir, "lw-manager"), "utf8")).toBe(before);
    expect(events(env.store, "agent_settings_set")).toEqual([]);
  });

  it("refuses a flagged path the settings reader would refuse, writing nothing", async () => {
    liveCase();
    const docs = join(process.env.HOME ?? "/Users/x", "Documents", "d115-not-a-real-repo");
    env.store.prepare("INSERT INTO sessions (agent, status, cwd, started_at) VALUES ('lw-manager', 'completed', ?, 't')").run(docs);
    expect(await api("POST", "/agents/lw-manager/workspaces/add", { path: docs })).toMatchObject({ status: 409, body: { error: "workspace_blocked" } });
    expect(events(env.store, "agent_settings_set")).toEqual([]);
  });

  it("isAgentWorkspaceAdd matches only the add route's POST", () => {
    expect(isAgentWorkspaceAdd("POST", "/agents/lw-manager/workspaces/add")).toBe(true);
    expect(isAgentWorkspaceAdd("GET", "/agents/lw-manager/workspaces/add")).toBe(false);
    expect(isAgentWorkspaceAdd("POST", "/agents/lw-manager/set")).toBe(false);
  });
});
