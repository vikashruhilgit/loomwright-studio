// D147: a project's AI routing (`src/loomwright/ai-routing.ts`, `GET /loomwright/workspaces/:id/ai-routing`). Studio reads
// which AI runs each pipeline seat only through the cockpit report `routing-status` (`setup-routing.sh status --json`,
// loomwright#1241), as the active install declares it. The declaration below is Loomwright's own (that PR's
// `loomwright/capabilities.json`), parsed by Studio's real parser; the body's shape is that script's output on a
// scratch repo. A real `Store`, a temp git checkout and a stub report runner: never a real Loomwright install, a
// session or a model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { aiRoutingView, routingStatusOf } from "../src/loomwright/ai-routing.js";
import type { AiRoutingView } from "../src/loomwright/ai-routing.js";
import { parseCockpitSections, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-18T10:00:00.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };

/** Loomwright's own declaration (loomwright#1241's capabilities.json). */
const ROUTING_REPORT_DECL = {
  name: "routing-status",
  script: "scripts/setup-routing.sh",
  args: ["status", "--json"],
  schema_version: 1,
  host_mode_safe: true,
  scope: "checkout",
  typical_seconds: 3,
};

const READ_SEATS = ["plan_reviewer", "orchestrator", "rubric_grader", "heal_voter", "refute", "drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "postmortem_classifier", "dreaming_analysis", "capability_check", "red_team", "code_reviewer", "product_owner"];
const WRITE_SEATS = ["worker", "heal_fix", "drain_fix"];

/** A `status --json` body: every seat on Claude by default, with `over` replacing seats by id. */
function routingBody(over: Record<string, Record<string, unknown>> = {}, top: Record<string, unknown> = {}): Record<string, unknown> {
  const seat = (id: string, kind: string) => ({ id, kind, provider: "claude", model: null, source: "default", reason: null, on_unavailable: "fallback_to_default", configured: null, ...(over[id] ?? {}) });
  return {
    schema_version: 1,
    repo: "acme/widgets",
    config_path: "/x/.supervisor/config.json",
    routing_state: "absent",
    routing: null,
    egress_path: "/home/.claude/loomwright/egress.json",
    grants: [],
    write_grants: {},
    requested: [],
    seats: [...READ_SEATS.map((s) => seat(s, "read")), ...WRITE_SEATS.map((s) => seat(s, "write"))],
    ...top,
  };
}

let tmp: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d147-"));
  install = join(tmp, "loomwright");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "setup-routing.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function contract(version: string, declared = true): LoomwrightContract {
  const dropped: string[] = [];
  const sections = parseCockpitSections({ reports: declared ? [ROUTING_REPORT_DECL] : [], actions: [] }, install, (n) => dropped.push(n));
  expect(dropped).toEqual([]);
  return {
    plugin_name: "loomwright",
    plugin_version: version,
    contract_schema_version: 1,
    agents: [],
    commands: [],
    skills: [],
    result_schemas: [],
    hooks: [],
    host_switch: HOST,
    cockpit: { ...sections, dropped: [] },
  } as unknown as LoomwrightContract;
}

// ---- The view (pure) -------------------------------------------------------------------------------------------------

describe("aiRoutingView: routing shows only on what the active install answers", () => {
  const view = (body: unknown, opts: { version?: string; read_version?: string | null; running?: boolean; declared?: boolean } = {}): AiRoutingView => {
    const c = resolveCockpitContract(contract(opts.version ?? "18.29.0", opts.declared ?? true));
    return aiRoutingView(c, { plugin_version: opts.read_version === undefined ? c.plugin_version : opts.read_version, body, running: opts.running ?? false });
  };

  it("a current body shows every seat as Loomwright resolved it, with the grants", () => {
    const body = routingBody(
      { refute: { provider: "grok", model: "grok-4", source: "config", configured: "grok:grok-4" }, worker: { provider: "claude", source: "config", reason: "write_not_granted", configured: ["grok", "claude"] } },
      { routing_state: "present", routing: { seats: {}, on_unavailable: "strict" }, grants: ["grok"], write_grants: { drain_fix: ["grok"] }, requested: ["grok"] },
    );
    const v = view(body);
    expect(v.state).toBe("available");
    if (v.state !== "available") return;
    expect(v.status).toMatchObject({ repo: "acme/widgets", routing_state: "present", on_unavailable: "strict", grants: ["grok"], write_grants: { drain_fix: ["grok"] }, requested: ["grok"] });
    expect(v.status.seats).toHaveLength(17);
    expect(v.status.seats.find((s) => s.id === "refute")).toEqual({ id: "refute", kind: "read", provider: "grok", model: "grok-4", source: "config", reason: null, on_unavailable: "fallback_to_default", configured: "grok:grok-4" });
    expect(v.status.seats.find((s) => s.id === "worker")).toMatchObject({ kind: "write", provider: "claude", reason: "write_not_granted", configured: ["grok", "claude"] });
    // Paths in the body are Loomwright's; Studio does not carry them to the page.
    expect(JSON.stringify(v)).not.toContain("egress.json");
  });

  it("an install that doesn't declare the report (18.28.0 and older) names the version and why", () => {
    expect(view(undefined, { version: "18.28.0", declared: false })).toMatchObject({ state: "absent", why: expect.stringContaining("This Loomwright (18.28.0) doesn't report its AI routing") });
    expect(aiRoutingView(null, { plugin_version: null, body: undefined, running: false })).toMatchObject({ state: "absent", why: expect.stringContaining("No active Loomwright install") });
  });

  it("a body cached from another version is never trusted: reading while a read runs, else absent", () => {
    expect(view(routingBody(), { read_version: "18.28.5", running: true })).toEqual({ state: "reading", plugin_version: "18.29.0" });
    expect(view(routingBody(), { read_version: "18.28.5" })).toMatchObject({ state: "absent", why: expect.stringContaining("hasn't answered") });
  });

  it("an error body, an unknown schema or no seat list shows why, never a guess", () => {
    expect(view({ schema_version: 1, error: "jq_unavailable" })).toMatchObject({ state: "absent", why: expect.stringContaining("jq_unavailable") });
    expect(view({ ...routingBody(), schema_version: 2 })).toMatchObject({ state: "absent", why: expect.stringContaining("schema version 2") });
    expect(view({ schema_version: 1 })).toMatchObject({ state: "absent", why: expect.stringContaining("no seat list") });
    expect(view([])).toMatchObject({ state: "absent" });
  });

  it("the body is data: bad ids, provider names, cells and control characters are dropped or cleaned", () => {
    const s = routingStatusOf({
      ...routingBody({}, { repo: "acme/\u0007widgets\n", grants: ["grok", "bad name", "grok", 7], write_grants: { "Bad-Seat": ["grok"], worker: ["grok;rm"], drain_fix: ["cursor"] } }),
      seats: [
        { id: "worker", kind: "write", provider: "grok", model: "m;x", source: "config", reason: null, on_unavailable: "strict", configured: ["grok:grok-4", "rm -rf /", 3] },
        { id: "worker", kind: "read", provider: "claude" },
        { id: "Not A Seat", kind: "read", provider: "claude" },
        { id: "refute", kind: "sometimes", provider: "claude" },
        { id: "refute", kind: "read", provider: "gr ok", configured: "grok:" },
      ],
    });
    if ("error" in s) throw new Error(s.error);
    expect(s.repo).toBe("acme/ widgets");
    expect(s.grants).toEqual(["grok"]);
    expect(s.write_grants).toEqual({ drain_fix: ["cursor"] });
    expect(s.seats).toEqual([
      { id: "worker", kind: "write", provider: "grok", model: null, source: "config", reason: null, on_unavailable: "strict", configured: ["grok:grok-4"] },
      { id: "refute", kind: "read", provider: null, model: null, source: null, reason: null, on_unavailable: null, configured: null },
    ]);
  });
  it("a key that names an object's prototype is dropped like any other bad id, never set on the result", () => {
    // JSON.parse makes "__proto__" an own key, and it matches the seat-id pattern; assigning it to a plain object
    // would set that object's prototype instead of storing or dropping the row.
    const body = JSON.parse('{"write_grants":{"__proto__":["grok"],"drain_fix":["cursor"]},"seats":[{"id":"__proto__","kind":"read","provider":"claude"},{"id":"refute","kind":"read","provider":"claude"}]}') as Record<string, unknown>;
    const s = routingStatusOf({ ...routingBody({}), ...body });
    if ("error" in s) throw new Error(s.error);
    expect(Object.getPrototypeOf(s.write_grants)).toBe(Object.prototype);
    expect(Object.keys(s.write_grants)).toEqual(["drain_fix"]);
    expect(s.seats.map((x) => x.id)).toEqual(["refute"]);
  });
});

// ---- The route -------------------------------------------------------------------------------------------------------

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", cwd, ...args], { encoding: "utf8" });

function checkout(): string {
  const path = join(tmp, "widgets");
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  git(path, "remote", "add", "origin", "https://github.com/acme/widgets.git");
  writeFileSync(join(path, "README.md"), "hi\n");
  git(path, "add", "README.md");
  git(path, "commit", "-q", "-m", "init");
  return path;
}

function saveRow(path: string): number {
  return store
    .prepare<[string, string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?) RETURNING id")
    .pluck()
    .get(path, "acme/widgets", T0.toISOString(), T0.toISOString()) as number;
}

interface FakeLw {
  version: string;
  declared: boolean;
  body: () => string;
  fail: boolean;
  reads: number;
}

function register(lw: FakeLw): void {
  const fake = fakeEventSessions({ firstId: 700 });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => tmp,
      resolveInstall: (): ReportInstall => ({ installPath: install, contract: contract(lw.version, lw.declared) }),
      reportRunner: async (_script, args) => {
        expect(args).toEqual(["status", "--json"]);
        lw.reads += 1;
        if (lw.fail) throw Object.assign(new Error("setup-routing: boom"), { code: 1 });
        return lw.body();
      },
      guardedRunner: async () => {
        throw new Error("a read-only route ran a guarded action");
      },
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
    }),
  );
}

function route(): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const found = loomwrightPart.routes.find((r) => r.method === "GET" && r.path === "/loomwright/workspaces/:id/ai-routing");
  if (found === undefined) throw new Error("no route");
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

const req = (id: number, query: Record<string, string> = {}): ContributedRouteRequest => ({ params: { id: String(id) }, query, body: undefined, store, now: () => T0 }) as unknown as ContributedRouteRequest;

async function readSettled(id: number, query: Record<string, string> = {}): Promise<AiRoutingView> {
  let q = query;
  for (let i = 0; i < 50; i++) {
    const got = (await route()(req(id, q))).body as { routing: AiRoutingView };
    if (got.routing.state !== "reading") return got.routing;
    q = {};
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("still reading");
}

const lwOf = (over: Partial<FakeLw> = {}): FakeLw => ({ version: "18.29.0", declared: true, body: () => JSON.stringify(routingBody()), fail: false, reads: 0, ...over });

describe("GET /loomwright/workspaces/:id/ai-routing", () => {
  it("the first read starts the report, then shows every seat; a poll with a current body reads nothing again", async () => {
    const lw = lwOf();
    register(lw);
    const id = saveRow(checkout());
    const first = (await route()(req(id))).body as { workspace_id: number; routing: AiRoutingView };
    expect(first).toMatchObject({ workspace_id: id, routing: { state: "reading" } });
    const v = await readSettled(id);
    expect(v.state).toBe("available");
    if (v.state === "available") expect(v.status.seats.map((s) => s.id)).toEqual([...READ_SEATS, ...WRITE_SEATS]);
    const reads = lw.reads;
    await route()(req(id));
    await route()(req(id));
    expect(lw.reads).toBe(reads);
  });

  it("?fresh=1 reads it again and shows the new answer", async () => {
    let worker = "claude";
    const lw = lwOf({ body: () => JSON.stringify(routingBody({ worker: { provider: worker } })) });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    worker = "grok";
    const reads = lw.reads;
    // A fresh read with a current body keeps showing it while the new read runs, then the new answer lands.
    const during = (await route()(req(id, { fresh: "1" }))).body as { routing: AiRoutingView };
    expect(during.routing.state).toBe("available");
    let worker_now: string | null | undefined;
    for (let i = 0; i < 50 && worker_now !== "grok"; i++) {
      await new Promise((r) => setTimeout(r, 5));
      const v = ((await route()(req(id))).body as { routing: AiRoutingView }).routing;
      worker_now = v.state === "available" ? v.status.seats.find((s) => s.id === "worker")?.provider : undefined;
    }
    expect(worker_now).toBe("grok");
    expect(lw.reads).toBe(reads + 1);
  });

  it("an install without the report starts no read and says why", async () => {
    const lw = lwOf({ version: "18.28.0", declared: false });
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id)).toMatchObject({ state: "absent", why: expect.stringContaining("18.28.0") });
    expect(lw.reads).toBe(0);
  });

  it("a failed read is shown and not retried by a poll; the owner's fresh read retries it", async () => {
    const lw = lwOf({ fail: true });
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id)).toMatchObject({ state: "absent", why: expect.stringContaining("couldn't read its AI routing") });
    const reads = lw.reads;
    await route()(req(id));
    expect(lw.reads).toBe(reads);
    lw.fail = false;
    expect(await readSettled(id, { fresh: "1" })).toMatchObject({ state: "available" });
  });

  it("an unknown workspace is a 404", async () => {
    register(lwOf());
    const res = await route()(req(9999));
    expect(res.status).toBe(404);
  });
});
