// The token pin (Criterion 8): `kernel-connection.ts` never puts the API
// token in a log line (its own log, the console, stdout or stderr) or in
// anything it returns to the bridge, on any path and any `KernelPlace`: connected, a refusal, a
// failed or timed-out call, the feed. It also pins the CLI's order (api.json,
// the pid check, then the token) and that it connects only to 127.0.0.1.
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_HOST, LONG_REQUEST_ROUTES, LONG_REQUEST_TIMEOUT_MS, SLOW_READ_ROUTES, SLOW_READ_TIMEOUT_MS, createKernelConnection } from "./kernel-connection";
import type { RoutePath } from "../src/api/contract";
import { contractPath } from "../src/api/contract-path";
import type { FeedSocket, KernelConnection, KernelConnectionDeps } from "./kernel-connection";
import { macKernelPlace, resolveDataDir, tokenReaderFor } from "./kernel-place";
import type { KernelPlace, KernelWhere, MacKernelPlaceDeps } from "./kernel-place";

/** `security`, never the real one: `execFile` is the only way this app runs it. */
const keychain = vi.hoisted(() => ({
  execFile: vi.fn<(file: string, args: readonly string[], options: unknown, done: (err: Error | null, stdout: string) => void) => void>(),
}));
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof import("node:child_process")>()), execFile: keychain.execFile }));

/** A token of the kernel's shape that appears nowhere else, so any leak of it is visible. */
const TOKEN = "5ec2e7".padEnd(64, "a");

const logged: string[] = [];
let dataDir: string;

function writeApiInfo(info: unknown): void {
  writeFileSync(join(dataDir, "api.json"), typeof info === "string" ? info : JSON.stringify(info));
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const calls: { url: string; init: RequestInit }[] = [];

function deps({ readToken = async () => TOKEN, isPidAlive = () => true, ...overrides }: Partial<KernelConnectionDeps & MacKernelPlaceDeps> = {}): KernelConnectionDeps {
  return {
    place: macKernelPlace({ dataDir, readToken, isPidAlive }),
    fetch: (async (url: URL | string, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return jsonResponse(200, { ok: "yes" });
    }) as typeof fetch,
    log: (line) => logged.push(line),
    ...overrides,
  };
}

/** Everything the module could have printed or handed back, as one string. */
function everythingSeen(results: readonly unknown[]): string {
  return [...logged, ...results.map((r) => JSON.stringify(r))].join("\n");
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-app-conn-"));
  logged.length = 0;
  calls.length = 0;
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream);
    vi.spyOn(stream, "write").mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      logged.push(String(chunk));
      return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the token never leaves kernel-connection.ts", () => {
  it("connected: the token goes only into the Authorization header, never into the result or a log", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps());
    const results = [await conn.connection(), await conn.request({ method: "GET", path: "/status" })];
    expect(results[0]).toEqual({ state: "connected", port: 51_234 });
    expect(results[1]).toEqual({ ok: true, status: 200, body: { ok: "yes" } });
    expect(calls.map((c) => (c.init.headers as Record<string, string>).Authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    expect(everythingSeen(results)).not.toContain(TOKEN);
  });

  it("a refusal, a 401, a failed call and a timeout: no token in any result or log", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const answers: (() => Promise<Response>)[] = [
      async () => jsonResponse(409, { error: "not_running", status: "completed" }),
      async () => jsonResponse(401, { error: "unauthorized" }),
      async () => {
        // An error that (wrongly) carries the token must not carry it any further.
        throw new TypeError(`fetch failed for Bearer ${TOKEN}`);
      },
      async () => {
        throw Object.assign(new Error(`timed out with ${TOKEN}`), { name: "TimeoutError" });
      },
    ];
    const results: unknown[] = [];
    for (const answer of answers) {
      const conn = createKernelConnection(deps({ fetch: answer as unknown as typeof fetch }));
      results.push(await conn.request({ method: "POST", path: "/sessions/:id/stop", params: { id: 5 } }), await conn.connection());
    }
    expect(results[0]).toEqual({ ok: false, status: 409, body: { error: "not_running", status: "completed" } });
    expect(results[3]).toEqual({ state: "unreachable", reason: "token_rejected", answer: { status: 401, body: { error: "unauthorized" } } });
    expect(results[5]).toEqual({ state: "unreachable", reason: "connection_failed" });
    expect(results[6]).toEqual({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } });
    expect(everythingSeen(results)).not.toContain(TOKEN);
  });

  it("the feed: the token goes only into the socket's headers, never into a frame, the result or a log", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const on: Record<string, (...a: unknown[]) => void> = {};
    const sent: string[] = [];
    let opened: { url: string; headers: Readonly<Record<string, string>> } | undefined;
    const socket: FeedSocket = {
      on: ((event: string, listener: (...a: unknown[]) => void) => {
        on[event] = listener;
      }) as FeedSocket["on"],
      send: (data) => void sent.push(data),
      close: () => undefined,
    };
    const frames: unknown[] = [];
    const conn = createKernelConnection(
      deps({
        openSocket: (url, headers) => {
          opened = { url, headers };
          return socket;
        },
      }),
    );
    const result = await conn.openFeed(7, (frame) => frames.push(frame));
    on.open?.();
    on.message?.(JSON.stringify({ type: "event", id: 8, at: "2026-10-21T00:00:00.000Z", kind: "k", session_id: null, task_id: null, payload: {} }));
    on.message?.(JSON.stringify({ type: "reply_text", message_id: 9, agent: "wright", from: 0, text: "Three", whole: false }));
    on.message?.(JSON.stringify({ type: "something_new" }));
    on.message?.("not json");
    on.error?.(new Error(`socket error ${TOKEN}`));
    on.close?.(1013, Buffer.from("not yet"));
    expect(opened).toEqual({ url: `ws://${API_HOST}:51234/events/stream`, headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(sent).toEqual([JSON.stringify({ type: "subscribe", after: 7 })]);
    expect(frames).toEqual([
      { type: "event", id: 8, at: "2026-10-21T00:00:00.000Z", kind: "k", session_id: null, task_id: null, payload: {} },
      { type: "reply_text", message_id: 9, agent: "wright", from: 0, text: "Three", whole: false },
      { type: "closed", code: 1013, reason: "not yet" },
    ]);
    expect(everythingSeen([result.state, ...frames])).not.toContain(TOKEN);
  });
});

describe("the CLI's order and the loopback-only rule", () => {
  it("no api.json: not installed, and the token is never read", async () => {
    const readToken = vi.fn(async () => TOKEN);
    const conn = createKernelConnection(deps({ readToken }));
    expect(await conn.connection()).toEqual({ state: "not_installed", dataDir });
    expect(readToken).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("a dead pid: unreachable, and the token is never read or sent", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const readToken = vi.fn(async () => TOKEN);
    const conn = createKernelConnection(deps({ readToken, isPidAlive: () => false }));
    expect(await conn.request({ method: "GET", path: "/status" })).toEqual({ ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } });
    expect(readToken).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("an unreadable api.json, a missing item and a token of the wrong shape: unreachable, nothing sent", async () => {
    const cases: [unknown, () => Promise<string | undefined>, string][] = [
      ["{not json", async () => TOKEN, "api_info_unreadable"],
      [{ pid: 4242, port: 70_000 }, async () => TOKEN, "api_info_unreadable"],
      [{ pid: 4242, port: 51_234 }, async () => undefined, "token_unavailable"],
      [{ pid: 4242, port: 51_234 }, async () => `${TOKEN}\n`, "token_unavailable"],
      [
        { pid: 4242, port: 51_234 },
        async () => {
          throw new Error("the Keychain read failed");
        },
        "token_unavailable",
      ],
    ];
    for (const [info, readToken, reason] of cases) {
      writeApiInfo(info);
      expect(await createKernelConnection(deps({ readToken })).connection()).toEqual({ state: "unreachable", reason });
    }
    expect(calls).toEqual([]);
  });

  it("connects only to 127.0.0.1, and only to a contract route", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps());
    await conn.request({ method: "POST", path: "/approvals/:id/approve", params: { id: 12 }, body: { decision: "once" }, query: { x: "1" } });
    expect(calls[0]?.url).toBe("http://127.0.0.1:51234/approvals/12/approve?x=1");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ decision: "once" }));
    for (const path of ["//evil.example/status", "/status/../stop-all", "/events/stream", "/nope", "http://127.0.0.1:1/status"]) {
      expect(await conn.request({ method: "GET", path: path as RoutePath })).toEqual({ ok: false, status: 400, body: { error: "not_in_contract" } });
    }
    expect(await conn.request({ method: "POST", path: "/approvals/:id/approve" })).toEqual({ ok: false, status: 400, body: { error: "not_in_contract" } });
    expect(calls).toHaveLength(1);
  });

  it("an answer that is not JSON, or a refusal with no error code, reads as invalid_response", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const answers = [new Response("<html>", { status: 200 }), jsonResponse(500, { oops: true }), new Response("", { status: 502 })];
    const results = [];
    for (const answer of answers) results.push(await createKernelConnection(deps({ fetch: (async () => answer) as unknown as typeof fetch })).request({ method: "GET", path: "/agents" }));
    expect(results).toEqual([
      { ok: false, status: 200, body: { error: "invalid_response" } },
      { ok: false, status: 500, body: { error: "invalid_response" } },
      { ok: false, status: 502, body: { error: "invalid_response" } },
    ]);
  });

  it("fills a param URL-encoded, so a param can never add a path segment", () => {
    expect(contractPath({ method: "GET", path: "/threads/:agent", params: { agent: "../stop-all" } })).toBe("/threads/..%2Fstop-all");
    expect(contractPath({ method: "GET", path: "/playbooks/:ref", params: { ref: "pr review" } })).toBe("/playbooks/pr%20review");
  });

  it("refuses a param that is a dot-segment, which URL parsing would remove", async () => {
    // Each would otherwise be sent as POST /kill, POST /approvals/revoke, GET /agents/.
    const dotted = [
      { method: "POST", path: "/sessions/:id/kill", params: { id: ".." } },
      { method: "POST", path: "/approvals/grants/:id/revoke", params: { id: ".." } },
      { method: "GET", path: "/agents/:id", params: { id: "." } },
      { method: "GET", path: "/agents/:id", params: { id: { toString: () => ".." } } },
    ] as const;
    for (const req of dotted) expect(contractPath(req as never)).toBeUndefined();
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps());
    for (const req of dotted) expect(await conn.request(req as never)).toEqual({ ok: false, status: 400, body: { error: "not_in_contract" } });
    expect(calls).toEqual([]);
    // Only the exact values `.` and `..` are dot-segments: an id with a dot in it still goes through.
    expect(contractPath({ method: "GET", path: "/agents/:id", params: { id: "v1.2" } })).toBe("/agents/v1.2");
    expect(contractPath({ method: "GET", path: "/agents/:id", params: { id: "..." } })).toBe("/agents/...");
    expect(contractPath({ method: "GET", path: "/agents/:id", params: { id: ".hidden" } })).toBe("/agents/.hidden");
    // Percent-encoded dots are encoded again, so they stay literal text.
    expect(contractPath({ method: "GET", path: "/agents/:id", params: { id: "%2e%2e" } })).toBe("/agents/%252e%252e");
  });

  it("refuses a param URL encoding cannot carry (a lone surrogate) or that cannot be coerced: not_in_contract, never a rejection", async () => {
    const unencodable = [
      { method: "GET", path: "/agents/:id", params: { id: "\ud800" } },
      { method: "POST", path: "/sessions/:id/kill", params: { id: "a\udfffb" } },
      {
        method: "GET",
        path: "/agents/:id",
        params: {
          id: {
            toString: () => {
              throw new Error("no");
            },
          },
        },
      },
    ] as const;
    for (const req of unencodable) expect(contractPath(req as never)).toBeUndefined();
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps());
    for (const req of unencodable) expect(await conn.request(req as never)).toEqual({ ok: false, status: 400, body: { error: "not_in_contract" } });
    expect(calls).toEqual([]);
    // A paired surrogate is a whole character and still goes through.
    expect(contractPath({ method: "GET", path: "/agents/:id", params: { id: "😀" } })).toBe("/agents/%F0%9F%98%80");
  });

  it("a body JSON cannot carry (a cycle, a BigInt) answers invalid_json and sends nothing, never a rejection", async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps());
    for (const body of [cyclic, { n: 1n }]) {
      expect(await conn.request({ method: "POST", path: "/stop-all", body })).toEqual({ ok: false, status: 400, body: { error: "invalid_json" } });
    }
    expect(calls).toEqual([]);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });
});

// What the Mac app does today, end to end: a real api.json, this Mac's own process check and the Keychain command, with
// a stand-in for the command itself (never the real Keychain).
describe("the kernel on this Mac", () => {
  /** A pid that was alive and is not any more: what a `kill -9` leaves in api.json. */
  const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid;
  const mac = (answer: typeof fetch): KernelConnection => createKernelConnection({ place: macKernelPlace({ dataDir, readToken: tokenReaderFor({}, true) }), fetch: answer, log: (line) => logged.push(line) });
  /** `security` ends with `code` (null: success) after printing `stdout`. */
  const security = (code: number | null, stdout: string): void => {
    keychain.execFile.mockImplementation((_file, _args, _options, done) => done(code === null ? null : Object.assign(new Error(`security said ${stdout}`), { code }), stdout));
  };
  const answers = (async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return jsonResponse(200, {});
  }) as typeof fetch;

  beforeEach(() => {
    keychain.execFile.mockReset();
    security(null, `${TOKEN}\n`);
  });

  it("running: connected, asked with the Keychain's token without its newline", async () => {
    writeApiInfo({ pid: process.pid, port: 51_234 });
    const state = await mac(answers).connection();
    expect(state).toEqual({ state: "connected", port: 51_234 });
    expect(keychain.execFile.mock.calls.map(([file, args, options]) => [file, args, options])).toEqual([
      ["/usr/bin/security", ["find-generic-password", "-s", "loomwright-studio-api", "-w"], { encoding: "utf8", timeout: 10_000 }],
    ]);
    expect(calls.map((c) => [c.url, (c.init.headers as Record<string, string>)["Authorization"]])).toEqual([["http://127.0.0.1:51234/status", `Bearer ${TOKEN}`]]);
    expect(everythingSeen([state])).not.toContain(TOKEN);
  });

  it("never installed: not installed, with the data dir, and nothing logged", async () => {
    expect(await mac(answers).connection()).toEqual({ state: "not_installed", dataDir });
    expect(logged).toEqual([]);
    expect(keychain.execFile).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("a stale api.json: the daemon is not running, and the Keychain is never asked", async () => {
    writeApiInfo({ pid: deadPid(), port: 51_234 });
    expect(await mac(answers).connection()).toEqual({ state: "unreachable", reason: "daemon_not_running" });
    expect(logged).toEqual(["kernel unreachable: daemon_not_running"]);
    expect(keychain.execFile).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("a stale api.json whose pid another program now has: no answer, so not connected", async () => {
    writeApiInfo({ pid: process.pid, port: 51_234 });
    const refused = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await mac(refused).connection()).toEqual({ state: "unreachable", reason: "connection_failed" });
  });

  it("a pid that is missing or is not a number: api.json is unreadable, never a kernel without a pid", async () => {
    for (const info of [{ port: 51_234 }, { pid: null, port: 51_234 }, { pid: "7", port: 51_234 }, { pid: 0, port: 51_234 }, { pid: 1 }, []]) {
      writeApiInfo(info);
      expect(await mac(answers).connection()).toEqual({ state: "unreachable", reason: "api_info_unreadable" });
    }
    expect(keychain.execFile).not.toHaveBeenCalled();
  });

  it("no Keychain item (44), or a Keychain that refuses: the token is unavailable, and nothing the command said crosses", async () => {
    writeApiInfo({ pid: process.pid, port: 51_234 });
    for (const code of [44, 128]) {
      security(code, TOKEN);
      const state = await mac(answers).connection();
      expect(state).toEqual({ state: "unreachable", reason: "token_unavailable" });
      expect(everythingSeen([state])).not.toContain(TOKEN);
    }
    expect(calls).toEqual([]);
  });
});

describe("a call that lost its connection (D240)", () => {
  /** The first call for `path` loses its connection; `then` answers what is asked after it. */
  const dropping = (then: (url: string) => Promise<Response>): KernelConnection => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    let dropped = false;
    return createKernelConnection(
      deps({
        fetch: (async (url: URL | string) => {
          calls.push({ url: String(url), init: {} });
          if (dropped) return then(String(url));
          dropped = true;
          throw new TypeError("fetch failed");
        }) as typeof fetch,
      }),
    );
  };
  const reasonOf = async (conn: KernelConnection): Promise<unknown> => {
    const result = await conn.request({ method: "GET", path: "/tasks" });
    return "connection" in result && result.connection.state === "unreachable" ? result.connection.reason : result;
  };

  it("the kernel answers right after it: only this one call dropped, and it is not sent a second time", async () => {
    expect(await reasonOf(dropping(async () => jsonResponse(200, {})))).toBe("connection_dropped");
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/tasks", "/status"]);
  });

  it("the kernel answers with an error right after it: it is there, so the call dropped", async () => {
    expect(await reasonOf(dropping(async () => jsonResponse(500, { error: "internal" })))).toBe("connection_dropped");
  });

  it("the kernel is silent right after it: nobody can tell that it is down, so the call dropped", async () => {
    expect(
      await reasonOf(
        dropping(async () => {
          throw new DOMException("late", "TimeoutError");
        }),
      ),
    ).toBe("connection_dropped");
  });

  it("nothing answers after it either: the kernel is down", async () => {
    expect(
      await reasonOf(
        dropping(async () => {
          throw new TypeError("fetch failed");
        }),
      ),
    ).toBe("connection_failed");
  });

  it("its process is gone after it: the kernel is down, and nothing more is sent", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    let alive = true;
    const conn = createKernelConnection(
      deps({
        isPidAlive: () => alive,
        fetch: (async (url: URL | string) => {
          calls.push({ url: String(url), init: {} });
          alive = false;
          throw new TypeError("fetch failed");
        }) as typeof fetch,
      }),
    );
    expect(await reasonOf(conn)).toBe("connection_failed");
    expect(calls).toHaveLength(1);
  });
});

describe("a kernel that answers its status read with an error (D240)", () => {
  it("is told as an answer, with the status, the code and its words and nothing else", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const conn = createKernelConnection(deps({ fetch: (async () => jsonResponse(500, { error: "internal", message: "The disk is full", extra: TOKEN })) as typeof fetch }));
    const state = await conn.connection();
    expect(state).toEqual({ state: "unreachable", reason: "answered_error", answer: { status: 500, body: { error: "internal", message: "The disk is full" } } });
    expect(everythingSeen([state])).not.toContain(TOKEN);
  });
});

describe("a kernel somewhere else, which has no pid here", () => {
  /** A stand-in place: no file, no pid, no Keychain. */
  const stand = (where: KernelWhere, token: string | undefined = TOKEN): KernelPlace & { readonly token: ReturnType<typeof vi.fn<KernelPlace["token"]>> } => ({
    where: async () => where,
    token: vi.fn(async () => token),
  });
  const conn = (place: KernelPlace, answer?: () => Promise<Response>): KernelConnection =>
    createKernelConnection({ ...deps(answer === undefined ? {} : { fetch: answer as unknown as typeof fetch }), place });
  const found: KernelWhere = { state: "found", port: 51_234 };

  it("connects when the kernel answers with the token, and looks at no process", async () => {
    const kill = vi.spyOn(process, "kill");
    const place = stand(found);
    expect(await conn(place).connection()).toEqual({ state: "connected", port: 51_234 });
    expect(await conn(place).request({ method: "GET", path: "/agents" })).toEqual({ ok: true, status: 200, body: { ok: "yes" } });
    expect(calls.map((c) => [c.url, (c.init.headers as Record<string, string>)["Authorization"]])).toEqual([
      ["http://127.0.0.1:51234/status", `Bearer ${TOKEN}`],
      ["http://127.0.0.1:51234/agents", `Bearer ${TOKEN}`],
    ]);
    expect(kill).not.toHaveBeenCalled();
  });

  it("is not connected when nothing answers, or when what answers refuses the token", async () => {
    const silent = async (): Promise<Response> => {
      throw new TypeError("fetch failed");
    };
    expect(await conn(stand(found), silent).connection()).toEqual({ state: "unreachable", reason: "connection_failed" });
    expect(await conn(stand(found), async () => jsonResponse(401, {})).connection()).toEqual({ state: "unreachable", reason: "token_rejected", answer: { status: 401, body: { error: "invalid_response" } } });
  });

  it("passes on a place's own no, and asks it for no token", async () => {
    for (const no of [{ state: "not_installed", dataDir: "/elsewhere" }, { state: "unreachable", reason: "daemon_not_running" }] as const) {
      const place = stand(no);
      expect(await conn(place).connection()).toEqual(no);
      expect(place.token).not.toHaveBeenCalled();
    }
    expect(calls).toEqual([]);
  });

  it("a place that wrongly puts the token in its answer: it reaches neither the window nor a log", async () => {
    for (const where of [found, { state: "not_installed", dataDir: "/elsewhere" }, { state: "unreachable", reason: "daemon_not_running" }] as const) {
      const place = stand({ ...where, token: TOKEN } as unknown as KernelWhere);
      const { state } = await conn(place).openFeed(0, () => undefined);
      const seen = [await conn(place).connection(), await conn(place).request({ method: "GET", path: "/status" }), state];
      expect(everythingSeen(seen)).not.toContain(TOKEN);
    }
    const throws = async (): Promise<never> => {
      throw new Error(`could not look, with ${TOKEN}`);
    };
    const failed = [await conn({ where: throws, token: throws }).connection(), await conn({ where: async () => found, token: throws }).connection()];
    expect(failed).toEqual([
      { state: "unreachable", reason: "api_info_unreadable" },
      { state: "unreachable", reason: "token_unavailable" },
    ]);
    expect(everythingSeen(failed)).not.toContain(TOKEN);
  });
});

describe("the fixture seam lives only in the main process's environment", () => {
  it("honours STUDIO_APP_FIXTURE_TOKEN only in an unpackaged run", async () => {
    const keychain = () => async () => "from-the-keychain";
    expect(await tokenReaderFor({ STUDIO_APP_FIXTURE_TOKEN: TOKEN }, false, keychain)()).toBe(TOKEN);
    // Packaged: the Keychain reader, whatever the environment says.
    expect(await tokenReaderFor({ STUDIO_APP_FIXTURE_TOKEN: TOKEN }, true, keychain)()).toBe("from-the-keychain");
    expect(await tokenReaderFor({}, false, keychain)()).toBe("from-the-keychain");
  });

  it("resolves the data dir exactly as the kernel does", () => {
    expect(resolveDataDir({}, "/Users/o")).toBe(join("/Users/o", ".loomwright-studio"));
    expect(resolveDataDir({ STUDIO_DATA_DIR: "/tmp/x" }, "/Users/o")).toBe(resolve("/tmp/x"));
    expect(resolveDataDir({ STUDIO_DATA_DIR: "" }, "/Users/o")).toBe(join("/Users/o", ".loomwright-studio"));
  });
});

describe("the per-call deadline", () => {
  it("the Discard plan and the Discard (23s) get the long deadline; every other call keeps the short one", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    // Answers after 60 ms, or fails as fetch does when its signal's deadline passes first.
    const slow = ((_url: URL | string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse(200, { steps: [] })), 60);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        });
      })) as typeof fetch;
    const conn = createKernelConnection(deps({ fetch: slow, timeoutMs: 10, longTimeoutMs: 5_000 }));
    expect(await conn.request({ method: "POST", path: "/automate/paused-runs/:run_id/resume", params: { run_id: "r1" }, body: {} })).toEqual({
      ok: false,
      status: 0,
      connection: { state: "unreachable", reason: "timeout" },
    });
    expect(await conn.request({ method: "POST", path: "/automate/paused-runs/:run_id/discard", params: { run_id: "r1" }, body: {} })).toEqual({ ok: true, status: 200, body: { steps: [] } });
    // D240: a close may take 300 s; at the short deadline the card said nothing was retired while the kernel retired it.
    for (const path of ["/automate/paused-runs/:run_id/retire", "/automate/paused-runs/:run_id/close"] as const) expect((await conn.request({ method: "POST", path, params: { run_id: "r1" }, body: {} })).ok).toBe(true);
    expect(LONG_REQUEST_TIMEOUT_MS).toBeGreaterThan(300_000 + 60_000);
    expect(await conn.request({ method: "GET", path: "/automate/paused-runs/:run_id/discard-plan", params: { run_id: "r1" }, query: { agent: "a", checkout: "/c" } })).toEqual({ ok: true, status: 200, body: { steps: [] } });
    expect(await conn.request({ method: "POST", path: "/loomwright/workspaces/:id/lanes/tell", params: { id: 3 }, body: { parent_run_id: "automate-2026-12-09-005520", lane: "L19", note: "n" } })).toEqual({ ok: true, status: 200, body: { steps: [] } });
    expect(LONG_REQUEST_ROUTES).toEqual(new Set(["POST /stop-all", "GET /automate/paused-runs/:run_id/discard-plan", "POST /automate/paused-runs/:run_id/discard", "POST /automate/paused-runs/:run_id/retire", "POST /automate/paused-runs/:run_id/close", "POST /loomwright/workspaces/:id/lanes/tell", "POST /loomwright/workspaces/:id/lanes/stop", "POST /loomwright/workspaces/:id/lanes/continue", "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch", "POST /loomwright/workspaces/:id/lanes/network-retry", "POST /loomwright/setup-review/lines", "POST /loomwright/setup-cards/:id/open", "POST /loomwright/setup-cards/:id/approve", "POST /loomwright/approved-setup/open", "POST /loomwright/approved-setup/turn-off", "POST /connectors/yahoo/connect", "POST /connectors/yahoo/disconnect", "POST /connectors/yahoo/password-deleted", "POST /frame/library/delete", "PUT /frame/library/place", "POST /frame/approve", "POST /frame/finish", "GET /frame/makers"]));
    // D116: above the kernel's 180 s lane-launch timeout for a note (plus its lane-state reads).
    expect(LONG_REQUEST_TIMEOUT_MS).toBeGreaterThan(180_000 + 60_000);
    // Above the kernel's own worst case for a Discard: a plan (janitor 120 s, ls-remote 30 s, git reads), act and a re-read (120 s each), the deletes.
    expect(LONG_REQUEST_TIMEOUT_MS).toBeGreaterThan(120_000 * 3 + 30_000 * 2 + 10_000 * 6);
  });

  it("a delete in Frame's Library (D342) is over well before the app gives up, by the kernel's own limits", () => {
    const kernel = (file: string, limit: RegExp): number => Number(limit.exec(readFileSync(join(import.meta.dirname, "../../kernel/src/gui", file), "utf8"))?.[1]?.replaceAll("_", ""));
    const startUntil = kernel("frame-trash.ts", /export const START_UNTIL_MS = ([\d_]+);/);
    const ask = kernel("frame-ask.ts", /export const TIMEOUT_MS = ([\d_]+);/);
    const count = kernel("frame-sizes.ts", /COUNT_LIMITS: CountLimits = Object\.freeze\(\{ files: [\d_]+, ms: ([\d_]+) \}\)/);
    // The last thing begun can still need one answer and one count. The app waits half as long again, for a slow computer.
    expect(LONG_REQUEST_TIMEOUT_MS).toBeGreaterThan((startUntil + ask + count) * 1.5);
    expect(LONG_REQUEST_ROUTES.has("POST /frame/library/delete")).toBe(true);
  });

  it("the lane reads get the slow-read deadline (measured 7 s to 48 s under load); other reads keep the short one", async () => {
    writeApiInfo({ pid: 4242, port: 51_234 });
    const slow = ((_url: URL | string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse(200, { runs: [] })), 60);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        });
      })) as typeof fetch;
    const conn = createKernelConnection(deps({ fetch: slow, timeoutMs: 10, slowReadTimeoutMs: 5_000 }));
    expect(await conn.request({ method: "GET", path: "/loomwright/workspaces/:id/lanes/:run_id", params: { id: 3, run_id: "automate-2026-12-09-005520" } })).toEqual({ ok: true, status: 200, body: { runs: [] } });
    expect(await conn.request({ method: "GET", path: "/loomwright/workspaces/:id/lanes", params: { id: 3 } })).toEqual({ ok: true, status: 200, body: { runs: [] } });
    expect(await conn.request({ method: "GET", path: "/automate/paused-runs" })).toEqual({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } });
    expect(await conn.request({ method: "GET", path: "/health" })).toEqual({ ok: true, status: 200, body: { runs: [] } });
    // The health reads too: the first one waits for machine-health.sh (measured 10 s to 13 s at load 15 to 20 on 12 CPUs).
    expect(SLOW_READ_ROUTES).toEqual(new Set(["GET /loomwright/workspaces/:id/lanes", "GET /loomwright/workspaces/:id/lanes/:run_id", "GET /health", "GET /health/summary", "GET /detect/sign-ins", "POST /detect/sign-ins/refresh", "GET /frame/clip/:key"]));
    // Above the worst lane-page read measured on the live kernel (48 s at load 78 on 12 CPUs).
    expect(SLOW_READ_TIMEOUT_MS).toBeGreaterThan(48_000);
  });
});

describe("a piece of a clip (D345)", () => {
  it("is asked for with the token, by a key and never by a path, and the window has no route to it", async () => {
    writeApiInfo({ port: 4317, pid: 77 });
    const conn = createKernelConnection(deps());
    const key = "ab".repeat(16);
    expect(await conn.clipPart(key, 4096)).toEqual({ ok: true, status: 200, body: { ok: "yes" } });
    expect(calls.map((c) => [c.url, new Headers(c.init.headers).get("authorization")])).toEqual([[`http://127.0.0.1:4317/frame/clip/${key}/part?from=4096`, `Bearer ${TOKEN}`]]);
    for (const bad of ["", "../status", `${key}/part`, key.toUpperCase(), "mug.mp4"]) expect(await conn.clipPart(bad, 0)).toMatchObject({ ok: false, status: 400 });
    expect(await conn.request({ method: "GET", path: "/frame/clip/:key/part" as RoutePath, params: { key } } as never)).toMatchObject({ ok: false, status: 400 });
    expect(calls).toHaveLength(1);
  });
});

describe("the kernel's other ports in api.json", () => {
  const where = (info: object): Promise<KernelWhere> => {
    writeApiInfo({ port: 4317, pid: 77, ...info });
    return macKernelPlace({ dataDir, readToken: async () => TOKEN, isPidAlive: () => true }).where();
  };
  it("are given as they stand there, and none is not the same as not said", async () => {
    expect(await where({ also: [47253] })).toEqual({ state: "found", port: 4317, also: [47253] });
    expect(await where({ also: [] })).toEqual({ state: "found", port: 4317, also: [] });
    for (const info of [{}, { also: null }, { also: "47253" }, { also: [47253, "5"] }, { also: { 0: 1 } }]) expect(await where(info)).toEqual({ state: "found", port: 4317 });
  });
});
