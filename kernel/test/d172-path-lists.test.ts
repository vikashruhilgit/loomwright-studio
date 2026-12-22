// D172: the project's two path lists (`src/loomwright/path-lists.ts`, `GET|PUT /loomwright/workspaces/:id/risk-paths` and
// `/append-files`), Loomwright's owner-only automation-profile keys `risk_paths` (loomwright#1269) and `append_files`
// (loomwright#1270), read and written as D151 does `cleanup`. The declarations are Loomwright's own (cockpit.json); the
// `get --json` body is the shape those branches' `automation-profile.sh get --json` prints
// (`docs/host-surfaces-samples/automation-profile.get.json`: `"risk_paths": {"value": [], "source": "default"}`). A real
// `Store`, a temp git checkout, a stub report runner and a stub guarded runner: never a real install, session or model.
// These fail on the build before D172: the routes and `path-lists.ts` did not exist, and the cockpit start refused a
// JSON array word (`[`, `"`, `*` are outside its closed character set).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import type { LoomwrightCockpitDeps } from "../src/console/loomwright.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { cockpitActionsOf } from "../src/loomwright/actions.js";
import { parseCockpitSections, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import type { ReportInstall } from "../src/loomwright/reports.js";
import { isPathListWrite, isProfileListInput, pathEntryProblem, pathListView, pathListWriteOf } from "../src/loomwright/path-lists.js";
import type { PathListKey, PathListView } from "../src/loomwright/path-lists.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-18T10:00:00.000Z");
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

/** A `get --json` body as loomwright#1269/#1270 print it; a list omitted when undefined (an install that would not list it). */
function profileBody(lists: { risk_paths?: { value: unknown; source: string }; append_files?: { value: unknown; source: string } } = {}): string {
  const keys: Record<string, unknown> = {
    merge: { value: "auto", source: "profile", not_yet_read: false },
    wave: { value: "off", source: "profile", not_yet_read: false },
  };
  if (lists.risk_paths !== undefined) keys.risk_paths = { ...lists.risk_paths, not_yet_read: false };
  if (lists.append_files !== undefined) keys.append_files = { ...lists.append_files, not_yet_read: false };
  return JSON.stringify({ schema_version: 1, repo: "acme/widgets", advisory: null, keys });
}

let tmp: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d172-lists-"));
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

// ---- The view and the rules (pure) ----------------------------------------------------------------------------------

describe("pathListView: each list as the active install answers it", () => {
  const view = (key: PathListKey, body: string | undefined, entries: { report?: boolean; action?: boolean } = {}): PathListView => {
    const c = resolveCockpitContract(contract("19.0.0", entries));
    return pathListView(key, c, cockpitActionsOf(c), { plugin_version: c.plugin_version, body: body === undefined ? undefined : JSON.parse(body), running: false });
  };

  it("an unset list reads available with Loomwright's default [] and its source", () => {
    expect(view("risk_paths", profileBody({ risk_paths: { value: [], source: "default" } }))).toMatchObject({ state: "available", value: [], source: "default", repo: "acme/widgets" });
    expect(view("append_files", profileBody({ append_files: { value: [], source: "default" } }))).toMatchObject({ state: "available", value: [], source: "default" });
  });

  it("a set list reads back as the owner's, entry for entry", () => {
    const risk = [".github/workflows/", "scripts/guard-*"];
    expect(view("risk_paths", profileBody({ risk_paths: { value: risk, source: "profile" } }))).toMatchObject({ state: "available", value: risk, source: "profile" });
  });

  it("an install whose body lists no such key, or that has no profile report or set action, is undeclared: no row", () => {
    expect(view("risk_paths", profileBody())).toMatchObject({ state: "undeclared", why: expect.stringContaining("no risk path list") });
    expect(view("append_files", profileBody({ risk_paths: { value: [], source: "default" } }))).toMatchObject({ state: "undeclared", why: expect.stringContaining("no append-only file list") });
    expect(view("risk_paths", undefined, { report: false })).toMatchObject({ state: "undeclared" });
    expect(view("append_files", undefined, { action: false })).toMatchObject({ state: "undeclared" });
  });

  it("an install that declares the key but hasn't answered yet, or answered an error, is not undeclared", () => {
    expect(view("risk_paths", undefined)).toMatchObject({ state: "absent", why: expect.stringContaining("hasn't answered") });
    expect(view("risk_paths", JSON.stringify({ error: "store unreadable" }))).toMatchObject({ state: "absent", why: expect.stringContaining("store unreadable") });
  });

  it("a stored value that isn't a list of strings shows no control", () => {
    expect(view("risk_paths", profileBody({ risk_paths: { value: "hooks/", source: "profile" } }))).toMatchObject({ state: "absent", why: expect.stringContaining("risk_paths value") });
    expect(view("append_files", profileBody({ append_files: { value: [1], source: "profile" } }))).toMatchObject({ state: "absent" });
  });
});

describe("Loomwright's entry rules, mirrored so a bad entry is named before anything runs", () => {
  it("risk_paths takes path patterns with * and ?; append_files takes exact files only", () => {
    for (const ok of [".github/workflows/", "hooks/", "scripts/guard-*", "a?b", "@scope/x+y"]) expect(pathEntryProblem("risk_paths", ok)).toBeUndefined();
    for (const ok of ["loomwright/docs/ARCHITECTURE_CONTRACTS.md", "loomwright/capabilities.json"]) expect(pathEntryProblem("append_files", ok)).toBeUndefined();
    expect(pathEntryProblem("append_files", "scripts/guard-*")).toContain("no * or ?");
    expect(pathEntryProblem("append_files", "docs/")).toContain("ends with /");
  });

  it("both refuse a leading /, //, a . or .. part, a space, and an empty or over-long entry", () => {
    for (const key of ["risk_paths", "append_files"] as const) {
      for (const bad of ["/etc/x", "a//b", "../x", "a/./b", "a/..", "has space", "", "x".repeat(201), 'q"uote']) expect(pathEntryProblem(key, bad), `${key} ${bad}`).toBeDefined();
    }
  });

  it("the write body takes a list of at most 100 valid entries, and the server guard matches only the two PUTs", () => {
    expect(pathListWriteOf("risk_paths", { value: ["hooks/"] })).toEqual({ value: ["hooks/"] });
    expect(pathListWriteOf("risk_paths", { value: [] })).toEqual({ value: [] });
    expect(pathListWriteOf("risk_paths", { value: "hooks/" })).toEqual({ error: "value must be a list of paths" });
    expect(pathListWriteOf("risk_paths", ["hooks/"])).toEqual({ error: "the body must be a JSON object {value}" });
    expect(pathListWriteOf("append_files", { value: Array.from({ length: 101 }, (_, i) => `f${i}.md`) })).toEqual({ error: "at most 100 entries (this list has 101)" });
    expect(pathListWriteOf("append_files", { value: ["a.md", "../b.md"] })).toMatchObject({ error: expect.stringContaining("../b.md") });
    expect(isPathListWrite("PUT", "/loomwright/workspaces/3/risk-paths")).toBe(true);
    expect(isPathListWrite("PUT", "/loomwright/workspaces/3/append-files/")).toBe(true);
    expect(isPathListWrite("GET", "/loomwright/workspaces/3/risk-paths")).toBe(false);
    expect(isPathListWrite("PUT", "/loomwright/workspaces/3/cleanup-mode")).toBe(false);
  });

  it("the cockpit start's one exception is narrow: the set action, a list key, and exactly the canonical JSON of a valid list", () => {
    const ok = JSON.stringify(["hooks/", "scripts/guard-*"]);
    expect(isProfileListInput("automation-profile.set", { key: "risk_paths", value: ok })).toBe(true);
    expect(isProfileListInput("automation-profile.set", { key: "append_files", value: "[]" })).toBe(true);
    // another action, another key, a non-canonical spelling, a value that isn't a list, an entry Loomwright refuses
    expect(isProfileListInput("automate-hold", { key: "risk_paths", value: ok })).toBe(false);
    expect(isProfileListInput("automation-profile.set", { key: "ignore_checks", value: ok })).toBe(false);
    expect(isProfileListInput("automation-profile.set", { key: "risk_paths", value: '[ "hooks/" ]' })).toBe(false);
    expect(isProfileListInput("automation-profile.set", { key: "risk_paths", value: '{"a":1}' })).toBe(false);
    expect(isProfileListInput("automation-profile.set", { key: "risk_paths", value: '["$(rm -rf ~)"]' })).toBe(false);
    expect(isProfileListInput("automation-profile.set", { key: "append_files", value: '["scripts/guard-*"]' })).toBe(false);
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

/** A stub Loomwright: `get --json` answers the stored lists; `set --key <list> --value <json>` stores it (or refuses). */
interface FakeLw {
  lists: { risk_paths: string[] | null; append_files: string[] | null };
  knowsLists: boolean;
  refuseSet: boolean;
  sets: (readonly string[])[];
}

function register(lw: FakeLw, over: Partial<LoomwrightCockpitDeps> = {}): void {
  const fake = fakeEventSessions({ firstId: 500 });
  const entry = (v: string[] | null) => ({ value: v ?? [], source: v === null ? "default" : "profile" });
  unregister.push(
    registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", permissionMode: "default" }),
      baseEnv: {},
      homeDir: () => tmp,
      resolveInstall: (): ReportInstall => ({ installPath: install, contract: contract("19.0.0") }),
      reportRunner: async (_script, args) => {
        expect(args).toEqual(["get", "--json"]);
        return profileBody(lw.knowsLists ? { risk_paths: entry(lw.lists.risk_paths), append_files: entry(lw.lists.append_files) } : {});
      },
      guardedRunner: async (_script, args) => {
        lw.sets.push(args);
        if (lw.refuseSet) throw Object.assign(new Error("automation_profile_refused owner_only — risk_paths is the owner's to set, not a run's"), { code: 1 });
        const key = args[args.indexOf("--key") + 1] as "risk_paths" | "append_files";
        lw.lists[key] = JSON.parse(args[args.indexOf("--value") + 1] as string) as string[];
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

const PATHS: Record<PathListKey, string> = { risk_paths: "/loomwright/workspaces/:id/risk-paths", append_files: "/loomwright/workspaces/:id/append-files" };

function route(method: string, key: PathListKey): (r: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === PATHS[key]);
  if (found === undefined) throw new Error(`no route ${method} ${key}`);
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

const req = (id: number, extra: Partial<ContributedRouteRequest> = {}): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T0, ...extra }) as ContributedRouteRequest;

/** Read until the first report run has landed. */
async function readSettled(id: number, key: PathListKey): Promise<PathListView> {
  for (let i = 0; i < 50; i++) {
    const got = (await route("GET", key)(req(id))).body as Record<PathListKey, PathListView>;
    if (got[key].state !== "reading") return got[key];
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("still reading");
}

const fresh = (over: Partial<FakeLw> = {}): FakeLw => ({ lists: { risk_paths: null, append_files: null }, knowsLists: true, refuseSet: false, sets: [], ...over });

describe("GET|PUT /loomwright/workspaces/:id/risk-paths and /append-files", () => {
  it("reads not set, and the owner's risk list runs the set action with one canonical JSON word and reads back", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id, "risk_paths")).toMatchObject({ state: "available", value: [], source: "default" });
    const list = [".github/workflows/", "hooks/", "agents/", "commands/", "command-parts/", "scripts/guard-*"];
    const put = await route("PUT", "risk_paths")(req(id, { body: { value: list } }));
    expect(put.status).toBe(200);
    expect(lw.sets).toEqual([["set", "--key", "risk_paths", "--value", JSON.stringify(list), "--by", "studio"]]);
    expect(put.body).toMatchObject({ ok: true, run: { action: "automation-profile.set", status: "done" }, risk_paths: { state: "available", value: list, source: "profile" } });
    expect(store.prepare("SELECT started_by, status FROM loomwright_action_runs").all()).toEqual([{ started_by: "owner", status: "done" }]);
  });

  it("the append-only file list is saved the same way, and an empty list clears it back to Loomwright's built-in check", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id, "append_files");
    const files = ["loomwright/docs/ARCHITECTURE_CONTRACTS.md", "loomwright/capabilities.json"];
    expect((await route("PUT", "append_files")(req(id, { body: { value: files } }))).status).toBe(200);
    expect(lw.lists.append_files).toEqual(files);
    expect((await route("PUT", "append_files")(req(id, { body: { value: [] } }))).status).toBe(200);
    expect(lw.sets.at(-1)).toEqual(["set", "--key", "append_files", "--value", "[]", "--by", "studio"]);
    expect(lw.lists.append_files).toEqual([]);
  });

  it("an install that lists neither key reads undeclared, and a PUT is refused without running the set", async () => {
    const lw = fresh({ knowsLists: false });
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id, "risk_paths")).toMatchObject({ state: "undeclared" });
    expect(await readSettled(id, "append_files")).toMatchObject({ state: "undeclared" });
    const put = await route("PUT", "risk_paths")(req(id, { body: { value: ["hooks/"] } }));
    expect(put.status).toBe(409);
    expect(lw.sets).toEqual([]);
  });

  it("Loomwright's refusal is the owner's answer, with nothing changed", async () => {
    const lw = fresh({ refuseSet: true });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id, "risk_paths");
    const put = await route("PUT", "risk_paths")(req(id, { body: { value: ["hooks/"] } }));
    expect(put.status).toBe(409);
    expect(put.body).toMatchObject({ error: "refused", risk_paths: { value: [], source: "default" } });
  });

  it("a kernel-started session is refused; nothing runs (Wright, a Manager or a lane may only propose)", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id, "risk_paths");
    for (const key of ["risk_paths", "append_files"] as const) {
      const put = await route("PUT", key)(req(id, { body: { value: [] }, caller: { client: "session" } } as Partial<ContributedRouteRequest>));
      expect(put.status).toBe(403);
    }
    expect(lw.sets).toEqual([]);
  });

  it("an invalid entry is a 400 that names it, before anything runs", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id, "append_files");
    const put = await route("PUT", "append_files")(req(id, { body: { value: ["scripts/guard-*"] } }));
    expect(put.status).toBe(400);
    expect(put.body).toMatchObject({ error: "invalid_input", message: expect.stringContaining("scripts/guard-*") });
    expect(lw.sets).toEqual([]);
  });
});
