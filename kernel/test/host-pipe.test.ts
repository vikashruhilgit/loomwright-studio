// The host at the other end of the kernel's stdin and stdout (`host/pipe.ts`, `daemon.js --host-pipe`): the pipe on its
// own, the built daemon with a stand-in host, and a session that is running when the pipe closes. Made-up keys only.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_TOKEN_KEYCHAIN_SERVICE } from "../src/api/token.js";
import { API_KEY_KEYCHAIN_SERVICE } from "../src/auth/api-key.js";
import { HostPipeError, MAX_LINE_BYTES, REST_MS, openHostPipe } from "../src/host/pipe.js";
import { HARNESS_PATH, buildKernel, groupAlive, killOwnGroup, makeClaudeLeader, tryDb, waitFor, withDb } from "./crash-helpers.js";
import { makePluginDir } from "./session-fakes.js";

type Message = Record<string, unknown> & { type?: string; id?: number };

const madeUpKey = (): string => `sk-ant-api03-${randomBytes(50).toString("hex")}`;

// ---- the pipe on its own -------------------------------------------------------------------------------------

function openPipe(times: { keysTimeoutMs?: number; answerTimeoutMs?: number; now?: () => number } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const logged: string[] = [];
  const sent: Message[] = [];
  output.on("data", (c: Buffer) => {
    for (const line of c.toString().split("\n")) if (line !== "") sent.push(JSON.parse(line) as Message);
  });
  const pipe = openHostPipe({ input, output, log: (l) => logged.push(l), ...times });
  const tell = (m: unknown): void => void input.write(`${typeof m === "string" ? m : JSON.stringify(m)}\n`);
  /** The next message of `type` after the first `from`. */
  const next = (type: string, from = 0): Promise<Message> => waitFor(`a ${type} message`, () => sent.slice(from).find((m) => m.type === type), 2_000, 2);
  return { input, output, logged, sent, pipe, tell, next };
}

async function openHost(keys: Record<string, string> = {}, answerTimeoutMs?: number) {
  const p = openPipe(answerTimeoutMs === undefined ? {} : { answerTimeoutMs });
  p.tell({ type: "keys", keys });
  return { ...p, host: await p.pipe.host };
}

describe("the pipe", () => {
  it("says hello, and gives the host once the keys are there", async () => {
    const { host, sent } = await openHost({ one: "made-up" });
    expect(sent).toEqual([{ type: "hello", version: 1 }]);
    expect(host.secrets.read("one")).toBe("made-up");
    expect(host.secrets.read("two")).toBeUndefined();
    expect(host.computerName()).toBe(hostname());
    // Its sentences name the computer the owner sits at, not the Linux it runs in.
    expect(host.computer).toBe("windows");
  });

  it("no keys in time, or a pipe that closes first, is an error and never a host", async () => {
    await expect(openPipe({ keysTimeoutMs: 5 }).pipe.host).rejects.toThrow(HostPipeError);
    const p = openPipe();
    p.input.end();
    await expect(p.pipe.host).rejects.toThrow("the host closed the pipe before it sent the keys");
  });

  it("drops what it does not know, says so without the content, and goes on", async () => {
    const p = openPipe();
    const lines = ["not json secret-1", "null", "[]", '{"type":"secret-2"}', '{"type":"done","id":99,"ok":true}', '{"type":"keys","keys":{"a":"secret 3"}}', '{"type":"keys","keys":{"a":4}}', '{"type":"keys"}'];
    for (const line of lines) p.tell(line);
    p.tell({ type: "keys", keys: { a: "good" } });
    const host = await p.pipe.host;
    // The keys come once: a second set changes nothing.
    p.tell({ type: "keys", keys: { a: "secret-5" } });
    await vi.waitFor(() => expect(p.logged).toHaveLength(lines.length + 1));
    expect(host.secrets.read("a")).toBe("good");
    expect(p.logged.join("\n")).not.toContain("secret");
  });

  it("drops a line that is too long, in any number of pieces, and reads the next one", async () => {
    const p = openPipe();
    const piece = "x".repeat(MAX_LINE_BYTES / 4);
    for (let i = 0; i < 9; i++) p.input.write(piece);
    p.input.write('\n{"type":"keys","ke');
    p.input.write('ys":{"a":"good"}}\n');
    expect((await p.pipe.host).secrets.read("a")).toBe("good");
    expect(p.logged).toEqual([`host pipe: dropped a line longer than ${MAX_LINE_BYTES} bytes`]);
  });

  it("a rest holds new sessions back for half a minute and answers how many run; it never outlasts the pipe", async () => {
    let clock = 1_000_000;
    const p = openPipe({ now: () => clock });
    const until = () => p.pipe.restingUntil()?.getTime();
    p.tell({ type: "keys", keys: {} });
    await p.pipe.host;
    p.pipe.ready(1, 2, () => 3);
    expect(until()).toBeUndefined();
    p.tell({ type: "rest", on: true });
    expect(await p.next("resting")).toEqual({ type: "resting", running: 3 });
    expect(until()).toBe(clock + REST_MS);
    clock += REST_MS;
    expect(until()).toBeUndefined();
    clock -= 1;
    expect(until()).toBeDefined();
    p.tell({ type: "rest", on: false });
    await vi.waitFor(() => expect(until()).toBeUndefined());
    p.tell({ type: "rest", on: true });
    await vi.waitFor(() => expect(until()).toBeDefined());
    p.input.end();
    await p.pipe.closed;
    expect(until()).toBeUndefined();
    expect(p.logged).toEqual([]);
  });

  it("closes from either end", async () => {
    const a = await openHost();
    a.input.end();
    await a.pipe.closed;
    const b = await openHost();
    b.output.destroy(new Error("EPIPE"));
    await b.pipe.closed;
    expect(() => b.host.secrets.add("k", "acct", "v")).toThrow("the host is gone");
    expect(() => b.host.secrets.delete("k")).toThrow("the host is gone");
  });
});

describe("a saved key", () => {
  it("is added, read and removed in memory, and the host is told in order", async () => {
    const { host, sent } = await openHost({ k: "old" });
    expect(() => host.secrets.add("k", "acct", "new")).toThrow("there is one already");
    expect(host.secrets.delete("k")).toBe(true);
    expect(host.secrets.delete("k")).toBe(false);
    host.secrets.add("k", "acct", "new");
    expect(host.secrets.read("k")).toBe("new");
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.slice(1)).toEqual([
      { type: "key-delete", service: "k", id: 1 },
      { type: "key-add", service: "k", account: "acct", value: "new", id: 2 },
    ]);
  });

  it("goes back to what the host holds when the host could not save it", async () => {
    const { host, tell, logged } = await openHost({ k: "old" });
    host.secrets.delete("k");
    host.secrets.add("k", "acct", "new-secret");
    tell({ type: "done", id: 1, ok: false });
    tell({ type: "done", id: 2, ok: false });
    await vi.waitFor(() => expect(host.secrets.read("k")).toBe("old"));
    expect(logged).toEqual(['host pipe: the host did not remove the key "k"', 'host pipe: the host did not save the key "k"']);
  });

  it("a value that can't be kept is refused, and the refusal never carries it", async () => {
    const { host, sent } = await openHost();
    expect(() => host.secrets.add("k", "acct", "two words")).toThrow(/^the key was not saved: its secret has a character/);
    expect(sent).toHaveLength(1);
  });
});

describe("notices and staying awake", () => {
  it("a notice is delivered, failed, or not answered", async () => {
    const { host, sent, tell, next } = await openHost({}, 30);
    const first = host.notices.post({ id: 7, title: "T", body: "B" });
    const m = await next("notice");
    expect(m).toMatchObject({ title: "T", body: "B", link: expect.stringContaining("7") as string });
    tell({ type: "done", id: m.id, ok: true });
    expect(await first).toEqual({ status: "delivered", detail: "posted by the host", posted: true });
    const from = sent.length;
    const second = host.notices.post({ id: 8, title: "T", body: "B" });
    tell({ type: "done", id: (await next("notice", from)).id, ok: false });
    expect(await second).toMatchObject({ status: "failed", posted: false });
    expect(await host.notices.post({ id: 9, title: "T", body: "B" })).toMatchObject({ detail: "the host did not answer", posted: false });
  });

  it("asking leaves nothing on the pipe, and every request still waiting is given up when it closes", async () => {
    const quick = await openHost({}, 5);
    const added = vi.spyOn(quick.pipe.closed, "then");
    for (const id of [1, 2, 3]) expect(await quick.host.notices.post({ id, title: "T", body: "B" })).toMatchObject({ detail: "the host did not answer" });
    expect(added).not.toHaveBeenCalled();
    // An answer that comes too late is no mistake of the host's.
    quick.tell({ type: "done", id: 1, ok: true });
    quick.tell({ type: "done", id: 4, ok: true });
    await vi.waitFor(() => expect(quick.logged).toEqual(["host pipe: dropped a line the kernel did not expect"]));

    const slow = await openHost({}, 60_000);
    const posts = [1, 2].map((id) => slow.host.notices.post({ id, title: "T", body: "B" }));
    slow.input.end();
    for (const post of posts) expect(await post).toMatchObject({ detail: "the host did not answer", posted: false });
  });

  it("one request for all holders, held only once the host says so, let go with the last", async () => {
    const { host, sent, tell, next } = await openHost();
    const a = host.awake();
    const b = host.awake();
    a.start(0);
    b.start(0);
    expect(a.held()).toBe(false);
    tell({ type: "done", id: (await next("awake")).id, ok: true });
    await vi.waitFor(() => expect(a.held() && b.held()).toBe(true));
    a.stop();
    expect([a.held(), b.held()]).toEqual([false, true]);
    b.stop();
    b.stop();
    await vi.waitFor(() => expect(sent.filter((m) => m.type === "awake").map((m) => m.on)).toEqual([true, false]));
  });

  it("a refused request is made again only after a minute", async () => {
    const { host, sent, tell, next } = await openHost();
    const a = host.awake();
    a.start(0);
    tell({ type: "done", id: (await next("awake")).id, ok: false });
    await new Promise((r) => setTimeout(r, 20));
    a.start(59_000);
    a.start(60_000);
    await vi.waitFor(() => expect(sent.filter((m) => m.type === "awake")).toHaveLength(2));
    expect(a.held()).toBe(false);
  });
});

// ---- the built kernel ----------------------------------------------------------------------------------------

describe("the built kernel, with a stand-in host", () => {
  const PRELOAD = fileURLToPath(new URL("./fixtures/daemon-preload.mjs", import.meta.url));
  let build: { root: string; outDir: string };
  let leader: string;
  let tmp: string;
  let dataDir: string;
  const children: ChildProcess[] = [];
  const pgids = new Set<number>();

  beforeAll(() => {
    build = buildKernel();
    leader = makeClaudeLeader(build.root);
  }, 120_000);
  afterAll(() => rmSync(build.root, { recursive: true, force: true }));
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-host-pipe-"));
    dataDir = join(tmp, "data");
    mkdirSync(join(tmp, "home"));
  });
  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGKILL");
      await gone;
    }
    for (const pgid of pgids) killOwnGroup(pgid, leader);
    pgids.clear();
    rmSync(tmp, { recursive: true, force: true });
  });

  /** Starts `args` with this test as its host: it keeps the keys, and says yes to everything. */
  function startWithHost(args: readonly string[], keys: Map<string, string>) {
    const child = spawn(process.execPath, args, {
      env: { TEST_HOST: "own", STUDIO_DATA_DIR: dataDir, HOME: join(tmp, "home"), PATH: process.env.PATH ?? "/usr/bin:/bin" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    children.push(child);
    child.stdin.on("error", () => {});
    const messages: Message[] = [];
    const notJson: string[] = [];
    let stderr = "";
    let rest = "";
    child.stderr.on("data", (c: Buffer) => void (stderr += c.toString()));
    const tell = (m: unknown): void => void child.stdin.write(`${typeof m === "string" ? m : JSON.stringify(m)}\n`);
    const take = (line: string): void => {
      let m: Message;
      try {
        m = JSON.parse(line) as Message;
      } catch {
        return void notJson.push(line);
      }
      messages.push(m);
      if (m.type === "hello") tell({ type: "keys", keys: Object.fromEntries(keys) });
      if (m.type === "key-add") keys.set(String(m.service), String(m.value));
      if (m.type === "key-delete") keys.delete(String(m.service));
      if (m.id !== undefined) tell({ type: "done", id: m.id, ok: true });
    };
    child.stdout.on("data", (c: Buffer) => {
      const lines = (rest + c.toString()).split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(take);
    });
    const exited = new Promise<number | null>((r) => child.once("close", (code) => r(code)));
    const ready = async (): Promise<number> => {
      const m = await waitFor("ready", () => {
        if (child.exitCode !== null) throw new Error(`exited ${child.exitCode} before ready: ${stderr}`);
        return messages.find((x) => x.type === "ready");
      });
      expect(m.pid).toBe(child.pid);
      return m.port as number;
    };
    return { child, messages, notJson, stderr: () => stderr, tell, exited, ready };
  }

  const daemon = (keys = new Map<string, string>(), extra: readonly string[] = []) =>
    startWithHost(["--import", PRELOAD, join(build.outDir, "daemon.js"), "--host-pipe", "--auth-provider", "api-key", ...extra], keys);

  /** Every file under `dir`, as text in which any byte can be searched. */
  const filesUnder = (dir: string): [string, string][] =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => [join(e.parentPath, e.name), readFileSync(join(e.parentPath, e.name), "latin1")]);

  /** Whether 12 characters in a row of the random part of `secret` are in `text`. */
  function holdsPartOf(text: string, secret: string): boolean {
    const random = secret.replace("sk-ant-api03-", "");
    for (let i = 0; i + 12 <= random.length; i++) if (text.includes(random.slice(i, i + 12))) return true;
    return false;
  }

  it("a key that is saved, read and replaced is in no file, argument, environment or log", async () => {
    const first = madeUpKey();
    const keys = new Map([[API_KEY_KEYCHAIN_SERVICE, first]]);
    const d = daemon(keys);
    const port = await d.ready();
    const token = keys.get(API_TOKEN_KEYCHAIN_SERVICE) ?? "";
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

    const used = [first, token];
    for (let i = 0; i < 2; i++) {
      const key = madeUpKey();
      used.push(key);
      const res = await call("PUT", "/settings/api-key", { key });
      expect(res.status, d.stderr()).toBe(200);
      await waitFor("the host to hold the new key", () => (keys.get(API_KEY_KEYCHAIN_SERVICE) === key ? true : undefined), 5_000);
      expect((await call("GET", "/settings")).status).toBe(200);
    }

    const look = (): void => {
      const files = [...filesUnder(tmp), ["stderr", d.stderr()] as [string, string]];
      expect(files.some(([name]) => name.endsWith("studio.db"))).toBe(true);
      for (const secret of used) expect(files.filter(([, text]) => holdsPartOf(text, secret)).map(([name]) => name)).toEqual([]);
    };
    look();
    const shown = execFileSync("ps", ["eww", "-p", String(d.child.pid)], { encoding: "utf8" });
    // The environment is in what was searched.
    expect(shown).toContain("TEST_HOST=own");
    for (const secret of used) expect(holdsPartOf(shown, secret)).toBe(false);

    d.child.stdin.end();
    expect(await d.exited, d.stderr()).toBe(0);
    look();
    expect(d.notJson).toEqual([]);
  }, 60_000);

  it("goes on after a line that is too long or unknown", async () => {
    const d = daemon();
    const port = await d.ready();
    d.tell("x".repeat(MAX_LINE_BYTES * 2));
    d.tell({ type: "stop everything" });
    await waitFor("both to be dropped", () => (d.stderr().includes("longer than") && d.stderr().includes("did not expect") ? true : undefined), 10_000);
    expect((await fetch(`http://127.0.0.1:${port}/status`)).status).toBe(401);
    expect(d.child.exitCode).toBeNull();
  }, 60_000);

  it("stops cleanly when the pipe closes, also while it is starting", async () => {
    const d = daemon();
    await d.ready();
    expect(existsSync(join(dataDir, "api.json"))).toBe(true);
    d.child.stdin.end();
    expect(await d.exited, d.stderr()).toBe(0);
    expect(existsSync(join(dataDir, "api.json"))).toBe(false);

    const early = daemon();
    await waitFor("hello", () => early.messages[0]);
    early.child.stdin.end();
    expect(await early.exited, early.stderr()).toBe(0);
    expect(existsSync(join(dataDir, "api.json"))).toBe(false);
  }, 60_000);

  it("its exit status tells the host whether starting again can help", async () => {
    const bad = daemon(new Map(), ["--bogus"]);
    expect(await bad.exited).toBe(0);
    expect(bad.stderr()).toContain("not restarting: bad argument");
    // Refused before any key was asked for.
    expect(bad.messages).toEqual([]);

    const d = daemon(new Map([[API_TOKEN_KEYCHAIN_SERVICE, "not-a-token"]]));
    expect(await d.exited).toBe(1);
    expect(d.stderr()).toContain("the host may start it again");
  }, 60_000);

  it("no session starts while the host asks for rest: that is what makes an update wait for nothing new", async () => {
    const cwd = join(tmp, "work");
    mkdirSync(cwd);
    const kernel = startWithHost([HARNESS_PATH, "--host-pipe", "--out-dir", build.outDir, "--data-dir", dataDir, "--cwd", cwd, "--plugin-dir", makePluginDir(build.root), "--leader", leader, "--enqueue"], new Map());
    kernel.tell({ type: "rest", on: true });
    // The harness ends when its one session is refused.
    expect(await kernel.exited).not.toBe(0);
    expect(kernel.stderr()).toContain(": restarting until ");
    expect(withDb(dataDir, (db) => db.prepare("SELECT count(*) FROM sessions WHERE status IN ('starting', 'running')").pluck().get())).toBe(0);
  }, 60_000);

  it("a session that is running when the pipe closes ends as interrupted, and the next start resumes it", async () => {
    const cwd = join(tmp, "work");
    mkdirSync(cwd);
    const args = [HARNESS_PATH, "--host-pipe", "--out-dir", build.outDir, "--data-dir", dataDir, "--cwd", cwd, "--plugin-dir", makePluginDir(build.root), "--leader", leader, "--sleep-ms", "60000"];
    const first = startWithHost([...args, "--enqueue"], new Map());
    await first.ready();
    const session = await waitFor("a running session", () => {
      const row = tryDb(dataDir, (db) => db.prepare<[], { id: number; status: string; pgid: number | null }>("SELECT id, status, pgid FROM sessions LIMIT 1").get());
      if (row?.pgid == null) return undefined;
      pgids.add(row.pgid);
      const created = tryDb(dataDir, (db) => db.prepare("SELECT count(*) FROM events WHERE kind = 'task_created'").pluck().get());
      return created === 1 ? { id: row.id, pgid: row.pgid } : undefined;
    });
    expect(groupAlive(session.pgid)).toBe(true);
    const status = (): unknown => withDb(dataDir, (db) => db.prepare("SELECT status FROM sessions WHERE id = ?").pluck().get(session.id));

    first.child.stdin.end();
    expect(await first.exited, first.stderr()).toBe(0);
    expect(status()).toBe("interrupted");
    expect(groupAlive(session.pgid)).toBe(false);

    const second = startWithHost(args, new Map());
    await second.ready();
    await waitFor(`the session to resume and complete (${second.stderr()})`, () => (status() === "completed" ? true : undefined));
    expect(withDb(dataDir, (db) => db.prepare("SELECT count(*) FROM sessions").pluck().get())).toBe(1);
  }, 90_000);
});
