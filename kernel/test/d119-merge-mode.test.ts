// D119: the project's one merge setting (`src/loomwright/merge-mode.ts`, `GET|PUT /loomwright/workspaces/:id/merge-mode`),
// Loomwright's automation-profile key `merge` (`auto` | `ask` | `never`), read and written as D99 does `wave`. The
// declarations are Loomwright's own (`capabilities.json`, as in d99-wave-mode.test.ts); the `get --json` body is the
// shape 18.24.2's `automation-profile.sh get --json` prints (read from the installed script, 2026-12-17). A real
// `Store`, a temp git checkout, a stub report runner and a stub guarded runner: never a real install, session or model.
// These fail on the build before D119: the route and `merge-mode.ts` did not exist.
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
import { isMergeModeWrite, mergeModeView, mergeWriteOf } from "../src/loomwright/merge-mode.js";
import type { MergeModeView } from "../src/loomwright/merge-mode.js";
import { LOOMWRIGHT_DRIVER_ARGUMENTS } from "../src/sessions/loomwright-scripts.js";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_POLICY } from "../src/automate/launch.js";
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

/** An 18.24.2 `get --json` body; `merge` omitted when `merge` is undefined (an install that would not list it). */
function profileBody(merge?: { value: unknown; source: string }): string {
  const keys: Record<string, unknown> = {
    after_merge: { value: "stop", source: "default", not_yet_read: false },
    wave: { value: "on", source: "default", not_yet_read: false },
  };
  if (merge !== undefined) keys.merge = { ...merge, not_yet_read: false };
  return JSON.stringify({ schema_version: 1, repo: "acme/widgets", advisory: null, keys });
}

let tmp: string;
let install: string;
let store: Store;
const unregister: (() => void)[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d119-merge-"));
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

describe("mergeModeView: Loomwright's merge key as the active install answers it", () => {
  const resolved = (v = "18.24.2") => resolveCockpitContract(contract(v));
  const view = (body: string | undefined): MergeModeView => {
    const c = resolved();
    return mergeModeView(c, cockpitActionsOf(c), { plugin_version: c.plugin_version, body: body === undefined ? undefined : JSON.parse(body), running: false });
  };

  it("each of Loomwright's three values reads available, with its source", () => {
    expect(view(profileBody({ value: "ask", source: "default" }))).toMatchObject({ state: "available", value: "ask", source: "default", repo: "acme/widgets" });
    expect(view(profileBody({ value: "auto", source: "profile" }))).toMatchObject({ state: "available", value: "auto", source: "profile" });
    expect(view(profileBody({ value: "never", source: "profile" }))).toMatchObject({ state: "available", value: "never" });
  });

  it("a body without the key, or with a value Studio doesn't know, shows no switch", () => {
    expect(view(profileBody())).toMatchObject({ state: "absent", why: expect.stringContaining("no merge setting") });
    expect(view(profileBody({ value: "sometimes", source: "profile" }))).toMatchObject({ state: "absent", why: expect.stringContaining("merge value") });
  });

  it("the write body takes auto, ask or never only, and the server guard matches only the PUT", () => {
    expect(mergeWriteOf({ value: "auto" })).toEqual({ value: "auto" });
    expect(mergeWriteOf({ value: "never" })).toEqual({ value: "never" });
    expect(mergeWriteOf({ value: "yes" })).toEqual({ error: "value must be auto, ask or never" });
    expect(mergeWriteOf("auto")).toEqual({ error: "the body must be a JSON object {value}" });
    expect(isMergeModeWrite("PUT", "/loomwright/workspaces/3/merge-mode")).toBe(true);
    expect(isMergeModeWrite("GET", "/loomwright/workspaces/3/merge-mode")).toBe(false);
  });
});

describe("the kernel never merges (invariant 4): a run follows the key through Loomwright alone", () => {
  it("a page run and a parallel coordinator still refuse every merge flag on their own driver call", () => {
    for (const policy of [AUTOMATE_RUN_POLICY, AUTOMATE_PARALLEL_RUN_POLICY]) {
      const profile = policy.loomwrightDriverProfile ?? "automate_run";
      expect(profile).toBe("automate_run");
      expect(LOOMWRIGHT_DRIVER_ARGUMENTS[profile].denied).toEqual(expect.arrayContaining(["--auto-merge", "--merge-parked", "--trust-unprotected"]));
      expect(LOOMWRIGHT_DRIVER_ARGUMENTS[profile].modeValues).toEqual(["safe"]);
    }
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

/** A stub Loomwright: `get --json` answers the stored profile; `set --key merge --value v` stores v (or refuses). */
interface FakeLw {
  version: string;
  merge: "auto" | "ask" | "never" | null;
  knowsMerge: boolean;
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
        return profileBody(lw.knowsMerge ? { value: lw.merge ?? "ask", source: lw.merge === null ? "default" : "profile" } : undefined);
      },
      guardedRunner: async (_script, args) => {
        lw.sets.push(args);
        if (lw.refuseSet) throw Object.assign(new Error("automation_profile_refused — invalid value"), { code: 1 });
        lw.merge = args[args.indexOf("--value") + 1] as "auto" | "ask" | "never";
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
  const found = loomwrightPart.routes.find((r) => r.method === method && r.path === "/loomwright/workspaces/:id/merge-mode");
  if (found === undefined) throw new Error(`no route ${method}`);
  return found.handler as (r: ContributedRouteRequest) => Promise<ContributedRouteResponse>;
}

const req = (id: number, extra: Partial<ContributedRouteRequest> = {}): ContributedRouteRequest => ({ params: { id: String(id) }, query: {}, body: undefined, store, now: () => T0, ...extra }) as ContributedRouteRequest;

/** Read until the first report run has landed. */
async function readSettled(id: number): Promise<MergeModeView> {
  for (let i = 0; i < 50; i++) {
    const got = (await route("GET")(req(id))).body as { merge: MergeModeView };
    if (got.merge.state !== "reading") return got.merge;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("still reading");
}

const fresh = (over: Partial<FakeLw> = {}): FakeLw => ({ version: "18.24.2", merge: null, knowsMerge: true, refuseSet: false, manualOnly: true, gets: 0, sets: [], ...over });

describe("GET|PUT /loomwright/workspaces/:id/merge-mode", () => {
  it("reads Loomwright's default, and the owner's auto runs the set action with key merge and reads back", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id)).toMatchObject({ state: "available", value: "ask", source: "default" });
    const put = await route("PUT")(req(id, { body: { value: "auto" } }));
    expect(put.status).toBe(200);
    expect(lw.sets).toEqual([["set", "--key", "merge", "--value", "auto", "--by", "studio"]]);
    expect(put.body).toMatchObject({ ok: true, run: { action: "automation-profile.set", status: "done" }, merge: { state: "available", value: "auto", source: "profile" } });
    expect(store.prepare("SELECT started_by, status FROM loomwright_action_runs").all()).toEqual([{ started_by: "owner", status: "done" }]);
  });

  it("I merge by hand: never is saved the same way", async () => {
    const lw = fresh({ merge: "auto" });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const put = await route("PUT")(req(id, { body: { value: "never" } }));
    expect(put.status).toBe(200);
    expect(lw.merge).toBe("never");
  });

  it("an install that lists no merge key hides the switch, and a PUT is refused without running the set", async () => {
    const lw = fresh({ knowsMerge: false });
    register(lw);
    const id = saveRow(checkout());
    expect(await readSettled(id)).toMatchObject({ state: "absent" });
    const put = await route("PUT")(req(id, { body: { value: "auto" } }));
    expect(put.status).toBe(409);
    expect(lw.sets).toEqual([]);
  });

  it("Loomwright's refusal is the owner's answer, with nothing changed", async () => {
    const lw = fresh({ refuseSet: true });
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const put = await route("PUT")(req(id, { body: { value: "auto" } }));
    expect(put.status).toBe(409);
    expect(put.body).toMatchObject({ error: "refused", merge: { value: "ask" } });
  });

  it("a kernel-started session is refused; nothing runs (Wright may only propose)", async () => {
    const lw = fresh();
    register(lw);
    const id = saveRow(checkout());
    await readSettled(id);
    const put = await route("PUT")(req(id, { body: { value: "auto" }, caller: { client: "session" } } as Partial<ContributedRouteRequest>));
    expect(put.status).toBe(403);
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
