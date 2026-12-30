// lq8 (D60, owner 2026-12-07: "only bot should use the studio key. Lw work should use cli login"): Studio's sessions run
// on the session provider (the API key), every kernel-launched Loomwright run on the owner's run provider (`cli-login`).
// The `cli-login` provider strips every credential and sets none, so the CLI uses its own stored login (and a lane,
// which inherits the env, does too). Each session row records its provider; admission, the cap tracker and a resume
// key on it, so a run's cap never parks Studio's key and a session never moves to another account.
// Never a real Keychain, CLI or model: providers are stubs, the CLI login status is a fake reader.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH_CHOICE_FILE, readAuthChoice, readRunsAuthChoice, writeAuthChoice, writeRunsAuthChoice } from "../src/auth/choice.js";
import { CLI_LOGIN_PROVIDER_ID, createCliLoginProvider } from "../src/auth/cli-login.js";
import { availableProviderIds, selectAuthProvider } from "../src/auth/registry.js";
import { Budget, BudgetAdmission, CapTracker } from "../src/budget/index.js";
import type { BudgetAuth } from "../src/budget/index.js";
import { admissionFor } from "../src/kernel.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ResumeSessionParams } from "../src/sessions/index.js";
import { setNotifications } from "../src/notifications/index.js";
import { Store } from "../src/store/index.js";
import { AUTH, insertSession, rateLimitEvent, testEnv } from "./budget-helpers.js";
import type { TestEnv } from "./budget-helpers.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

describe("the cli-login provider (D60)", () => {
  it("strips every credential and billing switch and sets none, so the CLI uses its own stored login", () => {
    const p = createCliLoginProvider({ loginStatus: () => ({ ok: true, loggedIn: true, authMethod: "claude.ai" }) });
    expect(p.id).toBe(CLI_LOGIN_PROVIDER_ID);
    const env = p.buildEnv({ PATH: "/usr/bin", HOME: "/Users/o", ANTHROPIC_API_KEY: "sk-ant-x", CLAUDE_CODE_OAUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "http://proxy", CLAUDE_CONFIG_DIR: "/elsewhere" });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/Users/o" });
    expect(p.credentialFingerprintOf).toBeUndefined();
  });

  it("reads its health from the CLI's own login status, cached a minute, never throwing", () => {
    let calls = 0;
    let status: { ok: true; loggedIn: boolean; authMethod: string | null } | { ok: false } = { ok: true, loggedIn: true, authMethod: "claude.ai" };
    const p = createCliLoginProvider({ loginStatus: () => (calls++, status), baseEnv: { PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-x" } });
    const t0 = new Date("2026-12-07T10:00:00.000Z");
    expect(p.health(t0)).toEqual({ status: "ok" });
    expect(p.health(new Date(t0.getTime() + 30_000))).toEqual({ status: "ok" });
    expect(calls).toBe(1);
    status = { ok: true, loggedIn: true, authMethod: "api_key" };
    expect(p.health(new Date(t0.getTime() + 61_000))).toEqual({ status: "missing" });
    status = { ok: false };
    expect(p.health(new Date(t0.getTime() + 122_000))).toEqual({ status: "error", reason: "login_status_unreadable" });
    const throwing = createCliLoginProvider({ loginStatus: () => { throw new Error("boom"); } });
    expect(throwing.health(t0)).toEqual({ status: "error", reason: "health_threw" });
  });

  it("is offered by the personal build's registry and left out of a distribution build", async () => {
    expect(await availableProviderIds()).toContain(CLI_LOGIN_PROVIDER_ID);
    expect((await selectAuthProvider(CLI_LOGIN_PROVIDER_ID)).id).toBe(CLI_LOGIN_PROVIDER_ID);
    const dist = JSON.parse(readFileSync(new URL("../tsconfig.distribution.json", import.meta.url), "utf8")) as { exclude: string[] };
    expect(dist.exclude).toEqual(expect.arrayContaining(["src/auth/subscription-token.ts", "src/auth/cli-login.ts"]));
  });
});

describe("the owner's run-provider choice (D60)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "runs-choice-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("lives beside the session provider's choice in config/auth.json, each write keeping the other", () => {
    expect(readRunsAuthChoice(dir)).toBeUndefined();
    writeAuthChoice(dir, "api-key");
    writeRunsAuthChoice(dir, "cli-login");
    expect(readAuthChoice(dir)).toBe("api-key");
    expect(readRunsAuthChoice(dir)).toBe("cli-login");
    writeAuthChoice(dir, "subscription-token");
    expect(readRunsAuthChoice(dir)).toBe("cli-login");
    writeRunsAuthChoice(dir, null);
    expect(readRunsAuthChoice(dir)).toBeUndefined();
    expect(readAuthChoice(dir)).toBe("subscription-token");
    expect(JSON.parse(readFileSync(join(dir, AUTH_CHOICE_FILE), "utf8"))).toEqual({ provider: "subscription-token" });
  });

  it("reads a malformed file as no choice", () => {
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, AUTH_CHOICE_FILE), "[1]");
    expect(readRunsAuthChoice(dir)).toBeUndefined();
  });
});

describe("the session manager runs each session on its own provider (D60)", () => {
  let tmp: string;
  const stores: Store[] = [];
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "run-provider-"));
  });
  afterEach(() => {
    for (const s of stores.splice(0)) s.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  function rig(withRun = true) {
    const store = new Store({ dataDir: join(tmp, "data") });
    stores.push(store);
    const fakes = fakeSessions();
    const session = stubProvider({ id: "api-key", account: "Studio key", buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-studio" }) });
    const run = stubProvider({ id: "cli-login", account: "CLI login on this Mac", buildEnv: () => ({ PATH: "/usr/bin" }) });
    const manager = new SessionManager({ store, authProvider: session, ...(withRun ? { runAuthProvider: run } : {}), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakes.deps);
    return { manager, fakes, store };
  }
  const resume: ResumeSessionParams = { permissionMode: "default", cwd: "", policy: { allowedTools: ["Read"], allowedBashPrefixes: [] } };

  it("a run launch gets no Studio key and records cli-login; Wright's session keeps the key; a resume keeps each one's provider", async () => {
    const { manager, fakes, store } = rig();
    expect(manager.authProviderId).toBe("api-key");
    expect(manager.runAuthProviderId).toBe("cli-login");
    const runH = await manager.startSession(startParams(tmp, { authUse: "run" }));
    const wrightH = await manager.startSession(startParams(tmp));
    await vi.waitFor(() => expect(manager.getSession(runH.id)?.status).toBe("running"));
    await vi.waitFor(() => expect(manager.getSession(wrightH.id)?.status).toBe("running"));
    expect(fakes.calls[0]?.options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(fakes.calls[1]?.options.env?.ANTHROPIC_API_KEY).toBe("sk-ant-studio");
    expect(store.prepare("SELECT id, auth_provider, auth_account FROM sessions ORDER BY id").all()).toEqual([
      { id: runH.id, auth_provider: "cli-login", auth_account: "CLI login on this Mac" },
      { id: wrightH.id, auth_provider: "api-key", auth_account: "Studio key" },
    ]);
    // The lane command env follows the session's provider: a run's lanes inherit no key.
    expect(manager.laneCommandEnv(runH.id)).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(manager.laneCommandEnv(wrightH.id).ANTHROPIC_API_KEY).toBe("sk-ant-studio");
    // D313: with the owner's notifications off, neither a new session nor a lane shows Loomwright's own banners.
    expect(fakes.calls[0]?.options.env).not.toHaveProperty("LOOMWRIGHT_DESKTOP_NOTIFICATIONS");
    setNotifications(store, false, new Date());
    expect(manager.laneCommandEnv(runH.id).LOOMWRIGHT_DESKTOP_NOTIFICATIONS).toBe("0");
    const quiet = await manager.startSession(startParams(tmp));
    await vi.waitFor(() => expect(manager.getSession(quiet.id)?.status).toBe("running"));
    expect(fakes.calls[2]?.options.env?.LOOMWRIGHT_DESKTOP_NOTIFICATIONS).toBe("0");
    setNotifications(store, true, new Date());
    await manager.stopAll({ mode: "shutdown" });
    await runH.done;
    await manager.resumeSession(runH.id, { ...resume, cwd: tmp });
    await manager.stopAll();
    expect(fakes.calls[3]?.options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("with no run provider, a run launch uses the session provider; a row recorded on a provider this kernel lacks is never resumed on another", async () => {
    const { manager, fakes, store } = rig(false);
    expect(manager.runAuthProviderId).toBe("api-key");
    const h = await manager.startSession(startParams(tmp, { authUse: "run" }));
    await vi.waitFor(() => expect(manager.getSession(h.id)?.status).toBe("running"));
    expect(fakes.calls[0]?.options.env?.ANTHROPIC_API_KEY).toBe("sk-ant-studio");
    await manager.stopAll({ mode: "shutdown" });
    await h.done;
    store.prepare("UPDATE sessions SET auth_provider = 'cli-login' WHERE id = ?").run(h.id);
    await expect(manager.resumeSession(h.id, { ...resume, cwd: tmp })).rejects.toMatchObject({ code: "not_resumable" });
    await expect(manager.startSession(startParams(tmp, { authUse: "other" as never }))).rejects.toMatchObject({ code: "invalid_params" });
  });
});

describe("the budget keys admission and the cap on the session's provider (D60)", () => {
  let env: TestEnv;
  const RUN: BudgetAuth = { id: "cli-login", account: "CLI login on this Mac" };
  beforeEach(() => {
    env = testEnv();
  });
  afterEach(() => env.cleanup());

  const req = (provider: string) => ({ kind: "start" as const, agent: "wright", account: "x", provider, task: null });

  it("admits a request on either provider, refuses any other, and a run provider's park never parks Studio's key", () => {
    const one = new BudgetAdmission({ store: env.store, authProvider: AUTH }, env.deps);
    expect(() => one.check(req(RUN.id))).toThrow(/fail closed/);
    const two = new BudgetAdmission({ store: env.store, authProvider: AUTH, runAuthProvider: RUN }, env.deps);
    expect(two.check(req(RUN.id))).toMatchObject({ admitted: true });
    expect(() => two.check(req("someone-else"))).toThrow(/fail closed/);
    // The run's session hits its subscription cap: only the run provider is parked.
    const tracker = new CapTracker({ store: env.store, authProvider: AUTH, runAuthProvider: RUN }, env.deps);
    const runSession = insertSession(env.store);
    env.store.prepare("UPDATE sessions SET auth_provider = ? WHERE id = ?").run(RUN.id, runSession);
    tracker.observe(runSession, rateLimitEvent({ status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(env.clock.at.getTime() / 1000) + 3600 }));
    expect(env.store.prepare("SELECT DISTINCT account FROM cap_state WHERE status = 'rejected'").pluck().all()).toEqual([RUN.id]);
    expect(two.check(req(RUN.id))).toMatchObject({ admitted: false, reason: "cap_parked" });
    expect(two.check(req(AUTH.id))).toMatchObject({ admitted: true });
    // A Studio session's cap parks Studio's key, as before.
    const wright = insertSession(env.store);
    tracker.observe(wright, rateLimitEvent({ status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(env.clock.at.getTime() / 1000) + 3600 }));
    expect(two.check(req(AUTH.id))).toMatchObject({ admitted: false, reason: "cap_parked" });
  });

  it("the kernel's admission launches a session only on the provider its request named, one of the kernel's", () => {
    const budget = new Budget({ store: env.store, authProvider: AUTH, runAuthProvider: RUN }, env.deps);
    const admit = admissionFor(budget, [AUTH.id, RUN.id]);
    expect(admit(req(RUN.id))).toEqual({ admitted: true });
    expect(admit(req(AUTH.id))).toEqual({ admitted: true });
    const single = admissionFor(new Budget({ store: env.store, authProvider: AUTH }, env.deps), AUTH.id);
    expect(single(req(AUTH.id))).toEqual({ admitted: true });
    expect(() => single(req(RUN.id))).toThrow(/fail closed/);
  });
});
