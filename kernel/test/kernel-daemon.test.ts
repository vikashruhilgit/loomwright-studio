// The daemon composition (item 08): startKernel with a temp data dir, a stub
// or real-but-faked auth provider, an in-memory Keychain and the fake
// spawner/query. Never the real SDK, a model or the real Keychain.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_TOKEN_KEYCHAIN_SERVICE, engageKillSwitch } from "../src/api/index.js";
import { KeychainError } from "../src/auth/index.js";
import type { AuthProvider, KeychainReader, KeychainWriter } from "../src/auth/index.js";
import { AUTH_CHOICE_FILE, writeAuthChoice } from "../src/auth/choice.js";
import { daemonKernelDeps } from "../src/daemon-deps.js";
import { SHIPPED_CONTRIBUTIONS } from "../src/features/index.js";
import { holdPort, onOwnPorts, ownPorts } from "../src/host/own-ports.js";
import { STUB_MACHINE_HEALTH_SOURCE, machineHealthSource } from "../src/automate/machine-health-source.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel, KernelDeps, KernelOptions } from "../src/kernel.js";
import { EventLoop, enqueueMessage, getQueueRow } from "../src/loop/index.js";
import type { SessionRow } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const FAKE_API_KEY = `sk-ant-api03-${"x".repeat(93)}AA`;

let tmp: string;
let dataDir: string;
let pluginDir: string;
const kernels: Kernel[] = [];
const blockers: Server[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-kernel-"));
  dataDir = join(tmp, "data");
  pluginDir = makePluginDir(tmp);
});

afterEach(async () => {
  for (const k of kernels.splice(0)) await k.stop();
  for (const b of blockers.splice(0)) await new Promise((resolve) => b.close(resolve));
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

function memoryKeychain(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const reader: KeychainReader = { read: (service) => items.get(service) };
  const writer: KeychainWriter = {
    add(service, _account, secret) {
      if (items.has(service)) throw new KeychainError(service, 45, null, "write");
      items.set(service, secret);
    },
  };
  return { items, reader, writer };
}

/** The shipped contributions minus the brain, which owns the `message` kind (a second owner is refused at composition). */
const WITHOUT_BRAIN = SHIPPED_CONTRIBUTIONS.filter((c) => c.name !== "brain");

function options(overrides: Partial<KernelOptions> = {}): KernelOptions {
  return { dataDir, env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: pluginDir, stopGraceMs: 10 }, ...overrides };
}

function deps(overrides: Partial<KernelDeps> = {}) {
  const keychain = memoryKeychain();
  const fakes = fakeSessions();
  const selected: string[] = [];
  const d: KernelDeps = {
    keychain: keychain.reader,
    keychainWriter: keychain.writer,
    sessionDeps: fakes.deps,
    selectAuthProvider: async (id): Promise<AuthProvider> => {
      selected.push(id);
      return stubProvider();
    },
    availableProviderIds: async () => ["api-key", "subscription-token"],
    ...overrides,
  };
  return { d, keychain, fakes, selected };
}

async function start(o: KernelOptions = options(), d: KernelDeps = deps().d): Promise<Kernel> {
  const kernel = await startKernel(o, d);
  kernels.push(kernel);
  return kernel;
}

function storeIsReopenable(): boolean {
  const s = new Store({ dataDir });
  s.close();
  return true;
}

describe("startKernel", () => {
  it("a port that can't be written down isn't held", () => {
    const end = onOwnPorts(() => {
      throw new Error("disk full");
    });
    expect(() => holdPort(47253)).toThrow("disk full");
    end();
    expect(ownPorts()).toEqual([]);
  });

  it("api.json names each other port the kernel listens on, as long as anyone holds it, and isn't written again once the kernel stopped", async () => {
    const { d } = deps();
    const kernel = await start(options(), d);
    const also = (): unknown => (JSON.parse(readFileSync(kernel.apiInfoPath, "utf8")) as { also: unknown }).also;
    const [first, second] = [holdPort(47253), holdPort(47253)];
    expect(also()).toEqual([47253]);
    first();
    first();
    expect(also()).toEqual([47253]);
    second();
    expect(also()).toEqual([]);
    const late = holdPort(5);
    await kernel.stop();
    late();
    holdPort(6)();
    expect(existsSync(kernel.apiInfoPath)).toBe(false);
  });

  it("writes api.json (mode 0600) with the bound port and no token, and serves /status with the Keychain token", async () => {
    const { d, keychain } = deps();
    const kernel = await start(options(), d);
    const token = keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE);
    expect(token).toMatch(/^[0-9a-f]{64}$/);

    const path = join(dataDir, "api.json");
    expect(kernel.apiInfoPath).toBe(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain(token as string);
    const info = JSON.parse(raw) as Record<string, unknown>;
    expect(Object.keys(info).sort()).toEqual(["also", "host", "pid", "port", "started_at"]);
    expect(info).toMatchObject({ also: [], port: kernel.api.port, host: "127.0.0.1", pid: process.pid });
    expect(kernel.api.port).toBeGreaterThan(0);

    const res = await fetch(`http://127.0.0.1:${kernel.api.port}/status`, { headers: { Authorization: `Bearer ${token as string}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { auth: unknown[]; kill_switch: unknown };
    // Only the in-use provider: each health is a Keychain read and `/status` is polled; Settings lists the others (D42).
    expect(body.auth).toEqual([{ id: "stub-provider", account: "owner@example.test", health: { status: "ok" } }]);
    // Settings, which is read on demand, lists every provider the build has (D42), the in-use one first.
    const settings = (await (await fetch(`http://127.0.0.1:${kernel.api.port}/settings`, { headers: { Authorization: `Bearer ${token as string}` } })).json()) as { providers: { in_use: boolean }[] };
    expect(settings.providers).toHaveLength(2); // the stub names every provider "stub-provider", so in_use is not told apart here
    expect(body.kill_switch).toEqual({ engaged: false, since: null });
  });

  it("reuses the token already in the Keychain on a later start", async () => {
    const { d, keychain } = deps();
    await (await start(options(), d)).stop();
    const first = keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE);
    await start(options(), d);
    expect(keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE)).toBe(first);
  });

  it("stop() ends a running session interrupted (kernel_shutdown), removes api.json and closes the store", async () => {
    const { d, fakes } = deps();
    const kernel = await start(options(), d);
    const handle = await kernel.sessions.startSession(startParams(tmp));
    await vi.waitFor(() => expect(kernel.sessions.getSession(handle.id)?.status).toBe("running"));

    await kernel.stop();
    await kernel.stop(); // idempotent
    expect(await handle.done).toBe("interrupted");
    expect(fakes.allGroupsGone()).toBe(true);
    expect(existsSync(join(dataDir, "api.json"))).toBe(false);
    expect(kernel.store.isOpen).toBe(false);

    const store = new Store({ dataDir });
    try {
      const row = store.prepare<[number], SessionRow>("SELECT * FROM sessions WHERE id = ?").get(handle.id);
      expect(row?.status).toBe("interrupted");
      const last = store
        .prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1")
        .pluck()
        .get(handle.id);
      expect(JSON.parse(last ?? "{}")).toEqual({ from: "running", to: "interrupted", reason: "kernel_shutdown" });
    } finally {
      store.close();
    }
  });

  it("does not remove an api.json that names another pid", async () => {
    const kernel = await start();
    writeFileSync(kernel.apiInfoPath, JSON.stringify({ port: 1, host: "127.0.0.1", pid: process.pid + 1, started_at: "x" }));
    await kernel.stop();
    expect(existsSync(kernel.apiInfoPath)).toBe(true);
  });

  it("starts the loop only while the kill switch is not engaged", async () => {
    const startSpy = vi.spyOn(EventLoop.prototype, "start");
    await (await start()).stop();
    expect(startSpy).toHaveBeenCalledTimes(1);

    const store = new Store({ dataDir });
    engageKillSwitch(store, new Date().toISOString());
    store.close();
    startSpy.mockClear();
    const { d, keychain } = deps();
    const kernel = await start(options(), d);
    expect(startSpy).not.toHaveBeenCalled();
    const token = keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE) ?? "";
    const res = await fetch(`http://127.0.0.1:${kernel.api.port}/status`, { headers: { Authorization: `Bearer ${token}` } });
    const status = (await res.json()) as { kill_switch: { engaged: boolean } };
    expect(status.kill_switch.engaged).toBe(true);
  });

  it("reaps orphans left by an earlier kernel before accepting work", async () => {
    const store = new Store({ dataDir });
    const id = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    store.close();
    const kernel = await start();
    expect(kernel.sessions.getSession(id)?.status).toBe("interrupted");
  });

  it("registers the System health sampler as the machine watch's reading while it runs, and puts the stub back on stop (D70)", async () => {
    expect(machineHealthSource()).toBe(STUB_MACHINE_HEALTH_SOURCE);
    const kernel = await start();
    expect(machineHealthSource()).not.toBe(STUB_MACHINE_HEALTH_SOURCE);
    await kernel.stop();
    expect(machineHealthSource()).toBe(STUB_MACHINE_HEALTH_SOURCE);
  });

  it("without handlers (the daemon's call) an enqueued message ends event_unhandled; daemon.ts never passes handlers", async () => {
    const store = new Store({ dataDir });
    const { id } = enqueueMessage(store, { text: "hello" });
    store.close();
    // Without the brain (which handles `message`): the daemon itself adds no handler.
    const kernel = await start(options({ contributions: WITHOUT_BRAIN }));
    await vi.waitFor(() => expect(getQueueRow(kernel.store, id)?.status).toBe("done"));
    const kinds = kernel.store.prepare<[], string>("SELECT kind FROM events WHERE kind IN ('event_unhandled', 'event_done')").pluck().all();
    expect(kinds).toEqual(["event_unhandled"]);
    // Invariant 1: the shipped entry point installs no handler.
    const daemonSource = readFileSync(fileURLToPath(new URL("../src/daemon.ts", import.meta.url)), "utf8");
    expect(daemonSource).not.toMatch(/handlers/);
  });

  it("daemon.ts passes daemonKernelDeps(), whose only dependencies are the real GitHub client, the session token minter factory and the gateway's Telegram adapter, built with no Keychain read and no request", () => {
    // The production entry point is the one composition no other test starts: pin that it wires the client and the minter.
    const daemonSource = readFileSync(fileURLToPath(new URL("../src/daemon.ts", import.meta.url)), "utf8");
    // The start options, D42's restart included, are daemon-exit.ts's `daemonStartOptions`, tested by what it does there.
    // The one thing daemon.ts adds to them is the host's rest (D276, `host-pipe.test.ts`), and only with a host's pipe.
    expect(daemonSource).toContain(
      "startKernel({ ...daemonStartOptions(args, () => kernel, exitWith), ...(restingUntil === undefined ? {} : { restingUntil }), ...(openPort === undefined ? {} : { openPort }) }, daemonKernelDeps())",
    );
    const reads: string[] = [];
    const requests: string[] = [];
    const d = daemonKernelDeps({
      keychain: { read: (service) => void reads.push(service) },
      fetch: (async (input: unknown) => {
        requests.push(String(input));
        return new Response("[]");
      }) as typeof fetch,
    });
    expect(Object.keys(d)).toEqual(["githubClient", "sessionTokenMintFor", "gatewayAdapters"]);
    expect(d.gatewayAdapters?.map((a) => a.channel)).toEqual(["telegram"]);
    expect(typeof d.githubClient?.listOpenPulls).toBe("function");
    expect(reads).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("with handlers (another composition) the message handler runs and the event ends event_done", async () => {
    const store = new Store({ dataDir });
    const { id } = enqueueMessage(store, { text: "hello" });
    store.close();
    const seen: unknown[] = [];
    const kernel = await start(options({ handlers: { message: (ctx) => void seen.push(ctx.event.payload) }, contributions: WITHOUT_BRAIN }));
    await vi.waitFor(() => expect(getQueueRow(kernel.store, id)?.status).toBe("done"));
    expect(seen).toEqual([{ text: "hello", agent: null }]);
    const kinds = kernel.store.prepare<[], string>("SELECT kind FROM events WHERE kind IN ('event_unhandled', 'event_done')").pluck().all();
    expect(kinds).toEqual(["event_done"]);
  });

  it("selects the owner's recorded choice (D42) over the build default, and a flag or env var over the choice", async () => {
    writeAuthChoice(dataDir, "api-key");
    const c = deps();
    const chosen = await start(options(), c.d);
    await chosen.stop();
    const f = deps();
    await (await start(options({ authProviderId: "subscription-token" }), f.d)).stop();
    const e = deps();
    await (await start(options({ env: { STUDIO_AUTH_PROVIDER: "subscription-token" } }), e.d)).stop();
    expect([c.selected[0], f.selected[0], e.selected[0]]).toEqual(["api-key", "subscription-token", "subscription-token"]);
    // A choice this build does not have (a distribution build has no subscription provider) is ignored for the default.
    writeAuthChoice(dataDir, "subscription-token");
    const dist = deps({ availableProviderIds: async () => ["api-key"] });
    await (await start(options(), dist.d)).stop();
    expect(dist.selected).toEqual(["api-key"]);
    writeFileSync(join(dataDir, AUTH_CHOICE_FILE), "not json");
    const broken = deps();
    await (await start(options(), broken.d)).stop();
    expect(broken.selected[0]).toBe("subscription-token");
  });

  it("selects the provider from --auth-provider, then STUDIO_AUTH_PROVIDER, then the build default", async () => {
    const a = deps();
    await (await start(options({ authProviderId: "api-key", env: { STUDIO_AUTH_PROVIDER: "subscription-token" } }), a.d)).stop();
    const b = deps();
    await (await start(options({ env: { STUDIO_AUTH_PROVIDER: "api-key" } }), b.d)).stop();
    const c = deps();
    await (await start(options(), c.d)).stop();
    const dist = deps({ availableProviderIds: async () => ["api-key"] });
    await (await start(options(), dist.d)).stop();
    // The first selection is the in-use provider; the rest are built for their health only (D42).
    expect([a.selected[0], b.selected[0], c.selected[0], dist.selected[0]]).toEqual(["api-key", "api-key", "subscription-token", "api-key"]);
  });

  it("with STUDIO_AUTH_PROVIDER=api-key the real registry selects the api-key provider", async () => {
    const keychain = memoryKeychain({ "loomwright-studio-api-key": FAKE_API_KEY });
    const { selectAuthProvider: _ignored, ...rest } = deps().d;
    const kernel = await start(options({ env: { STUDIO_AUTH_PROVIDER: "api-key" } }), {
      ...rest,
      keychain: keychain.reader,
      keychainWriter: keychain.writer,
    });
    expect(kernel.authProvider.id).toBe("api-key");
    expect(kernel.authProvider.health()).toEqual({ status: "ok" });
  });
});

// 23u (review of PR #292): the auth-switch restart closes admission before it counts running sessions, so no session can
// start between the count and the stop; with one running it opens admission again and the switch waits.
describe("the D42 auth-switch restart, as the kernel wires it", () => {
  async function switchTo(kernel: Kernel, token: string, provider: string): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`http://127.0.0.1:${kernel.api.port}/settings/auth-provider`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ provider }),
    });
    return { status: res.status, body: await res.json() };
  }
  const providerDeps = () => deps({ selectAuthProvider: async (id): Promise<AuthProvider> => stubProvider({ id }) });

  it("restarts with no session running, and refuses every admission from then on as restarting", async () => {
    const { d, keychain } = providerDeps();
    const onRestartRequested = vi.fn();
    const kernel = await start(options({ onRestartRequested }), d);
    const answer = await switchTo(kernel, keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE) as string, "api-key");
    expect(answer).toEqual({ status: 202, body: { in_use: "subscription-token", chosen: "api-key", restarting: true } });
    await vi.waitFor(() => expect(onRestartRequested).toHaveBeenCalledTimes(1));
    await expect(kernel.sessions.startSession(startParams(tmp))).rejects.toMatchObject({ reason: "restarting" });
    expect(kernel.store.prepare("SELECT count(*) FROM events WHERE kind = 'auth_provider_restart_deferred'").pluck().get()).toBe(0);
  });

  it("with a session running when the restart fires, nothing restarts, admission opens again, and the choice shows as pending", async () => {
    const { d, keychain } = providerDeps();
    const onRestartRequested = vi.fn();
    const kernel = await start(options({ onRestartRequested }), d);
    const token = keychain.items.get(API_TOKEN_KEYCHAIN_SERVICE) as string;
    expect((await switchTo(kernel, token, "api-key")).status).toBe(202);
    // A session admitted inside the answer's delay, before the restart counts.
    const handle = await kernel.sessions.startSession(startParams(tmp));
    await vi.waitFor(() => expect(kernel.store.prepare("SELECT count(*) FROM events WHERE kind = 'auth_provider_restart_deferred'").pluck().get()).toBe(1));
    expect(onRestartRequested).not.toHaveBeenCalled();
    expect(kernel.sessions.getSession(handle.id)?.status).not.toBe("interrupted");
    await expect(kernel.sessions.startSession(startParams(tmp))).resolves.toBeDefined();
    const settings = (await (await fetch(`http://127.0.0.1:${kernel.api.port}/settings`, { headers: { Authorization: `Bearer ${token}` } })).json()) as { pending_provider: string | null };
    expect(settings.pending_provider).toBe("api-key");
  });
});

describe("startKernel partial-start unwind", () => {
  function expectUnwound(stopSpy: ReturnType<typeof vi.spyOn>): void {
    expect(stopSpy).toHaveBeenCalled();
    expect(existsSync(join(dataDir, "api.json"))).toBe(false);
    expect(storeIsReopenable()).toBe(true);
  }

  it("a Keychain read that throws (after the loop started) rejects, stops the loop, leaves no api.json and releases the store lock", async () => {
    const startSpy = vi.spyOn(EventLoop.prototype, "start");
    const stopSpy = vi.spyOn(EventLoop.prototype, "stop");
    const keychain: KeychainReader = {
      read: () => {
        throw new KeychainError(API_TOKEN_KEYCHAIN_SERVICE, 51, null);
      },
    };
    await expect(startKernel(options(), deps({ keychain }).d)).rejects.toBeInstanceOf(KeychainError);
    expect(startSpy).toHaveBeenCalledTimes(1);
    expectUnwound(stopSpy);
  });

  it("a startApiServer failure (port already in use) unwinds the same way", async () => {
    const blocker = createServer();
    blockers.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const port = (blocker.address() as { port: number }).port;
    const stopSpy = vi.spyOn(EventLoop.prototype, "stop");

    const err = await startKernel(options({ port }), deps().d).catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe("EADDRINUSE");
    expectUnwound(stopSpy);
  });

  it("an api.json write failure closes the listening API server too", async () => {
    let closed = false;
    const d = deps({
      startApiServer: async () => ({
        port: 1,
        host: "127.0.0.1",
        address: () => null,
        close: async () => {
          closed = true;
        },
      }),
    }).d;
    // A directory where api.json should be: the atomic rename fails.
    mkdirSync(join(dataDir, "api.json", "occupied"), { recursive: true });
    await expect(startKernel(options(), d)).rejects.toThrow();
    expect(closed).toBe(true);
    expect(storeIsReopenable()).toBe(true);
  });

  it("an auth provider that cannot be selected rejects and releases the store lock", async () => {
    const d = deps({
      selectAuthProvider: async () => {
        throw new Error("auth provider \"nope\" is not available in this build");
      },
    }).d;
    await expect(startKernel(options({ authProviderId: "nope" }), d)).rejects.toThrow(/not available/);
    expect(storeIsReopenable()).toBe(true);
  });
});
