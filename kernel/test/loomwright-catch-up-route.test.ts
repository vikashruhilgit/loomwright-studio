// POST /loomwright/workspaces/:id/catch-up, driven through the route (found in review of #383: only its pure parts
// and its registration were tested). It writes the adoption file, then refreshes and re-checks readiness for every
// saved workspace on the same install, never another install's; the kill switch stops the refresh but not the
// readiness re-check; an exact pin has nothing to catch up; an unready workspace or an unresolved install is refused.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { PIN_ADOPTION_FILE, PIN_CATCH_UP_FROM } from "../src/loomwright/pin-adoption.js";
import { Store } from "../src/store/index.js";

const T0 = new Date("2026-12-08T09:00:00.000Z");
const route = (method: string, path: string) => loomwrightPart.routes.find((r) => r.method === method && r.path === path)?.handler as NonNullable<(typeof loomwrightPart.routes)[number]["handler"]>;
const catchUp = route("POST", "/loomwright/workspaces/:id/catch-up");

let tmp: string;
let dataDir: string;
let store: Store;
let unregister: () => void;

function checkout(name: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/acme/${name}.git`]);
  return dir;
}

function save(path: string): number {
  return store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, 't', 't') RETURNING id").pluck().get(path) as number;
}

const contractOf = (version: string) => ({ plugin_name: "loomwright", plugin_version: version, contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "e" } });

function register(opts: { readonly version?: string; readonly kill?: boolean; readonly installOf?: (path: string) => string } = {}): void {
  unregister();
  unregister = registerLoomwrightCockpit(store, {
    now: () => T0,
    sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
    wrightSettings: () => undefined,
    baseEnv: {},
    resolveInstall: (path: string) => {
      const installPath = opts.installOf?.(path) ?? join(tmp, "install");
      if (installPath === "none") throw new Error("not installed");
      return { installPath, contract: contractOf(opts.version ?? "99.0.0") as never };
    },
    reportRunner: async () => "{}",
    setupRunner: async () => "",
    gh: async () => "{}",
    readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
    killSwitchEngaged: () => opts.kill === true,
  });
}

const req = (id: number) => ({ params: { id: String(id) }, query: {}, body: {}, store, now: () => T0 });

interface CatchUpBody {
  readonly from_version: string | null;
  readonly adopted: readonly { kind: string; name: string }[];
  readonly withheld: readonly { kind: string; name: string; reason: string }[];
  readonly projects: readonly { workspace_id: number; started: string[]; refresh_error: string | null; readiness_started: boolean }[];
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-catch-up-route-"));
  dataDir = join(tmp, "data");
  mkdirSync(join(tmp, "install", "scripts"), { recursive: true });
  // Not the catch-up source pin's bytes: every scripted entry is withheld; `providers` (the pin runs no script) is adopted.
  writeFileSync(join(tmp, "install", "scripts", "janitor-report.sh"), "not the pinned janitor\n");
  store = new Store({ dataDir });
  unregister = () => undefined;
});

afterEach(() => {
  unregister();
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("POST /loomwright/workspaces/:id/catch-up", () => {
  it("writes the adoption file and re-checks every ready workspace on the same install, not another install's", async () => {
    const a = save(checkout("a"));
    const b = save(checkout("b"));
    const other = save(checkout("other"));
    register({ installOf: (path) => (path.endsWith("other") ? join(tmp, "install-2") : join(tmp, "install")) });
    const answer = await catchUp(req(a));
    expect(answer.status).toBe(200);
    const body = answer.body as CatchUpBody;
    expect(body.from_version).toBe(PIN_CATCH_UP_FROM);
    expect(body.adopted.map((i) => `${i.kind}:${i.name}`)).toEqual(["setup:providers"]);
    expect(body.withheld.find((i) => i.name === "janitor-act")?.reason).toMatch(/differs/);
    expect(body.projects.map((p) => p.workspace_id).sort()).toEqual([a, b].sort());
    expect(body.projects.map((p) => p.workspace_id)).not.toContain(other);
    for (const project of body.projects) expect(project).toMatchObject({ refresh_error: null, readiness_started: true });
    expect(existsSync(join(dataDir, PIN_ADOPTION_FILE))).toBe(true);
  });

  it("with the kill switch engaged, still writes the choice and re-checks readiness, but starts no report", async () => {
    const a = save(checkout("a"));
    register({ kill: true });
    const body = (await catchUp(req(a))).body as CatchUpBody;
    expect(body.projects).toEqual([{ workspace_id: a, started: [], refresh_error: expect.stringMatching(/kill switch/), readiness_started: true }]);
  });

  it("an exact pin has nothing to catch up: no file, no project re-checked", async () => {
    const a = save(checkout("a"));
    register({ version: "18.7.1" });
    const body = (await catchUp(req(a))).body as CatchUpBody;
    expect(body).toMatchObject({ from_version: null, adopted: [], withheld: [], projects: [] });
    expect(existsSync(join(dataDir, PIN_ADOPTION_FILE))).toBe(false);
  });

  it("refuses a workspace that is not ready, and one whose Loomwright does not resolve", async () => {
    const gone = save(join(tmp, "gone"));
    register();
    const missing = await catchUp(req(gone));
    expect(missing.status).toBeGreaterThanOrEqual(400);
    expect(missing.body).toMatchObject({ error: "workspace_unavailable" });

    const a = save(checkout("a"));
    register({ installOf: () => "none" });
    const unresolved = await catchUp(req(a));
    expect(unresolved.status).toBeGreaterThanOrEqual(400);
    expect(unresolved.body).toMatchObject({ error: "loomwright_unavailable" });
  });
});
