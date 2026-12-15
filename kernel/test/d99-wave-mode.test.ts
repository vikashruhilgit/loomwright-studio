// D99: the project's wave PR switch (`src/loomwright/wave-mode.ts`, `GET|PUT /loomwright/workspaces/:id/wave-mode`).
// Studio reads Loomwright's automation-profile key `wave` only through the cockpit report `automation-profile.get` and
// writes it only through the cockpit action `automation-profile.set`, as the active install declares them. The
// declarations below are Loomwright's own (`loomwright/capabilities.json`, 18.22.0 + loomwright#1200 at 248dafbf),
// parsed by Studio's real parser. A real `Store`, a temp git checkout, a stub report runner and a stub guarded runner:
// never a real Loomwright install, a session or a model.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { cockpitActionsOf, setCockpitMode } from "../src/loomwright/actions.js";
import { parseCockpitSections, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { isWaveModeWrite, waveModeView, waveWriteOf } from "../src/loomwright/wave-mode.js";
import type { WaveModeView } from "../src/loomwright/wave-mode.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-16T10:00:00.000Z");
const HOST = { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "host mode" };

/** Loomwright's own declarations of the two entries (capabilities.json). */
const GET_REPORT = {
  name: "automation-profile.get",
  script: "scripts/automation-profile.sh",
  args: ["get", "--json"],
  schema_version: 1,
  host_mode_safe: true,
  scope: "checkout",
};
const SET_ACTION = {
  name: "automation-profile.set",
  command: "setup",
  report: null,
  script: "scripts/automation-profile.sh",
  args: ["set", "--key", "<key>", "--value", "<value>", "--by", "studio"],
  effect: "local-write",
  manual_only: true,
  never_from_host: false,
  needs_input: ["key", "value"],
  refuses: "refuses an unknown key, an invalid value, …",
};

/** An 18.22.0 `get --json` body, with the `wave` entry (#1200) when `wave` is given. */
function profileBody(wave?: { value: unknown; source: string }): string {
  const keys: Record<string, unknown> = {
    merge: { value: "ask", source: "default", not_yet_read: false },
    auto_gates: { value: true, source: "default", not_yet_read: true },
  };
  if (wave !== undefined) keys.wave = { ...wave, not_yet_read: false };
  return JSON.stringify({ schema_version: 1, repo: "acme/widgets", advisory: null, keys });
}

let tmp: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d99-"));
  install = join(tmp, "loomwright");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automation-profile.sh"), "#!/bin/bash\n");
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  for (const u of unregister.splice(0)) u();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function contract(version: string, entries: { report?: boolean; action?: boolean; manualOnly?: boolean } = {}): LoomwrightContract {
  const raw = { reports: entries.report === false ? [] : [GET_REPORT], actions: entries.action === false ? [] : [{ ...SET_ACTION, manual_only: entries.manualOnly ?? true }] };
  const dropped: string[] = [];
  const sections = parseCockpitSections(raw, install, (n) => dropped.push(n));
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

// ---- The view (pure) ---------------------------------------------------------------------------------------------

describe("waveModeView: the switch shows only on what the active install answers", () => {
  const resolved = (v = "18.23.0", e: { report?: boolean; action?: boolean } = {}) => resolveCockpitContract(contract(v, e));
  const view = (body: string | undefined, opts: { version?: string; read_version?: string | null; running?: boolean; entries?: { report?: boolean; action?: boolean } } = {}): WaveModeView => {
    const c = resolved(opts.version, opts.entries);
    return waveModeView(c, cockpitActionsOf(c), { plugin_version: opts.read_version === undefined ? c.plugin_version : opts.read_version, body: body === undefined ? undefined : JSON.parse(body), running: opts.running ?? false });
  };

  it("an install whose get lists wave shows the switch with Loomwright's value and source", () => {
    expect(view(profileBody({ value: "off", source: "profile" }))).toEqual({ state: "available", value: "off", source: "profile", repo: "acme/widgets", advisory: null, plugin_version: "18.23.0" });
    expect(view(profileBody({ value: "on", source: "default" }))).toMatchObject({ state: "available", value: "on", source: "default" });
  });

  it("18.22.0 (get/set declared, no wave key yet) hides it and names the version", () => {
    const v = view(profileBody(), { version: "18.22.0" });
    expect(v.state).toBe("absent");
    expect(v).toMatchObject({ why: expect.stringContaining("This Loomwright (18.22.0) has no wave PR setting") });
  });

  it("an install that declares no get or no set (an older or pinned Loomwright) hides it", () => {
    expect(view(undefined, { version: "18.11.4", entries: { report: false } })).toMatchObject({ state: "absent", why: expect.stringContaining("no automation profile Studio can read and set") });
    expect(view(profileBody({ value: "off", source: "profile" }), { entries: { action: false } })).toMatchObject({ state: "absent" });
    expect(waveModeView(null, [], { plugin_version: null, body: undefined, running: false })).toMatchObject({ state: "absent", why: expect.stringContaining("No active Loomwright install") });
  });

  it("a body cached from another version is never trusted: reading while a read runs, else absent", () => {
    const body = profileBody({ value: "off", source: "profile" });
    expect(view(body, { read_version: "18.22.0", running: true })).toEqual({ state: "reading", plugin_version: "18.23.0" });
    expect(view(body, { read_version: "18.22.0" })).toMatchObject({ state: "absent" });
  });

  it("an unknown value, an error body or a non-object body shows no switch", () => {
    expect(view(profileBody({ value: "sometimes", source: "profile" }))).toMatchObject({ state: "absent", why: expect.stringContaining("doesn't know") });
    expect(view(JSON.stringify({ schema_version: 1, error: "the default for wave is invalid" }))).toMatchObject({ state: "absent", why: expect.stringContaining("the default for wave is invalid") });
    expect(view("[]")).toMatchObject({ state: "absent" });
  });

  it("the write body takes on or off only, and the server-side guard matches only the PUT", () => {
    expect(waveWriteOf({ value: "off" })).toEqual({ value: "off" });
    expect(waveWriteOf({ value: "OFF" })).toMatchObject({ error: expect.any(String) });
    expect(waveWriteOf("off")).toMatchObject({ error: expect.any(String) });
    expect(isWaveModeWrite("PUT", "/loomwright/workspaces/3/wave-mode")).toBe(true);
    expect(isWaveModeWrite("GET", "/loomwright/workspaces/3/wave-mode")).toBe(false);
  });
});

// ---- The routes ----------------------------------------------------------------------------------------------------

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

/** A stub Loomwright: `get --json` answers the stored profile; `set --key wave --value v` stores v (or refuses). */
interface FakeLw {
  version: string;
  wave: "on" | "off" | null;
  knowsWave: boolean;
  refuseSet: boolean;
  /** The install declares the set action `manual_only` (Loomwright's own declaration does). */
  manualOnly: boolean;
  gets: number;
  sets: (readonly string[])[];
}

function register(lw: FakeLw, over: Partial<LoomwrightCockpitDeps> = {}): void {
  const fake = fakeEventSessions({ firstId: 500 });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => tmp,
      resolveInstall: (): ReportInstall => ({ installPath: install, contract: contract(lw.version, { manualOnly: lw.manualOnly }) }),
      reportRunner: async (_script, args) => {
        expect(args).toEqual(["get", "--json"]);
        lw.gets += 1;
        return profileBody(lw.knowsWave ? { value: lw.wave ?? "on", source: lw.wave === null ? "default" : "profile" } : undefined);
      },
      guardedRunner: async (_script, args) => {
        lw.sets.push(args);
        if (lw.refuseSet) throw Object.assign(new Error("automation_profile_refused — unknown key: wave"), { code: 1 });
        lw.wave = args[args.indexOf("--value") + 1] as "on" | "off";
        return "";
      },
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
      ...over,
    }),
  );
}

function route(method: string): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === "/loomwright/workspaces/:id/wave-mode");
  if (found === undefined) throw new Error(`no route ${method}`);
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

const req = (id: number, extra: Partial<ContributedRouteRequest> = {}): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T0, ...extra }) as ContributedRouteRequest;

/** Read until the first report run has landed. */
async function readSettled(id: number): Promise<WaveModeView> {
  for (let i = 0; i < 50; i++) {
    const got = (await route("GET")(req(id))).body as { wave: WaveModeView };
    if (got.wave.state !== "reading") return got.wave;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("still reading");
}

const fresh = (over: Partial<FakeLw> = {}): FakeLw => ({ version: "18.23.0", wave: null, knowsWave: true, refuseSet: false, manualOnly: true, gets: 0, sets: [], ...over });

describe("GET|PUT /loomwright/workspaces/:id/wave-mode", () => {
  it("the first read starts the report, then shows Loomwright's default; the owner's off runs the set action and reads back", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    const first = (await route("GET")(req(id))).body as { wave: WaveModeView };
    expect(first.wave.state).toBe("reading");
    expect(await readSettled(id)).toMatchObject({ state: "available", value: "on", source: "default" });
    const put = await route("PUT")(req(id, { body: { value: "off" } }));
    expect(put.status).toBe(200);
    expect(lw.sets).toEqual([["set", "--key", "wave", "--value", "off", "--by", "studio"]]);
    expect(put.body).toMatchObject({ ok: true, run: { action: "automation-profile.set", status: "done" }, wave: { state: "available", value: "off", source: "profile" } });
    // A cockpit run row records the owner's start.
    expect(store.prepare("SELECT started_by, status FROM loomwright_action_runs").all()).toEqual([{ started_by: "owner", status: "done" }]);
  });

  it("a poll with a current body runs no second read", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const gets = lw.gets;
    await route("GET")(req(id));
    await route("GET")(req(id));
    expect(lw.gets).toBe(gets);
  });

  it("18.22.0 (no wave key) hides the switch, and a PUT is refused without running the set", async () => {
    const lw = fresh({ version: "18.22.0", knowsWave: false });
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id)).toMatchObject({ state: "absent", why: expect.stringContaining("18.22.0") });
    const put = await route("PUT")(req(id, { body: { value: "off" } }));
    expect(put.status).toBe(409);
    expect(put.body).toMatchObject({ error: "unsupported" });
    expect(lw.sets).toEqual([]);
  });

  it("an update to a version that has the key re-reads it: the old version's body is not trusted", async () => {
    const lw = fresh({ version: "18.22.0", knowsWave: false });
    register(lw);
    const id = saveRow(checkout());
    expect((await readSettled(id)).state).toBe("absent");
    lw.version = "18.23.0";
    lw.knowsWave = true;
    expect(await readSettled(id)).toMatchObject({ state: "available", value: "on", plugin_version: "18.23.0" });
  });

  it("Loomwright's refusal is the owner's answer, with nothing changed", async () => {
    const lw = fresh({ refuseSet: true });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const put = await route("PUT")(req(id, { body: { value: "off" } }));
    expect(put.status).toBe(409);
    expect(put.body).toMatchObject({ error: "refused", message: expect.stringContaining("automation_profile_refused"), wave: { value: "on" } });
  });

  it("a kernel-started session is refused; nothing runs (Wright may only propose)", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const put = await route("PUT")(req(id, { body: { value: "off" }, caller: { client: "session" } } as Partial<ContributedRouteRequest>));
    expect(put.status).toBe(403);
    expect(lw.sets).toEqual([]);
  });

  it("an install that drops manual_only, with the owner's Ask mode stored: 202 awaiting_approval, nothing saved, never ok", async () => {
    const lw = fresh({ manualOnly: false });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const c = resolveCockpitContract(contract("18.23.0", { manualOnly: false }));
    const set = setCockpitMode(store, c, id, { action: "automation-profile.set", mode: "ask" }, T0);
    expect(set.ok).toBe(true);
    const put = await route("PUT")(req(id, { body: { value: "off" } }));
    expect(put.status).toBe(202);
    expect(put.body).toMatchObject({ ok: false, awaiting_approval: true, run: { status: "awaiting_approval" }, wave: { value: "on" } });
    expect(lw.sets).toEqual([]);
  });

  it("an invalid value is a 400 before anything runs", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    expect((await route("PUT")(req(id, { body: { value: "maybe" } }))).status).toBe(400);
    expect(lw.sets).toEqual([]);
  });
});
