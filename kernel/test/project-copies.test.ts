// Studio's own copy of a project (D267): real git against a repo on this disk, and once through a server on 127.0.0.1
// that asks for the token as GitHub does. Never GitHub, a real token or the key store.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { projectCopies, receivedOf, whyOf } from "../src/console/project-copies.js";
import type { ProjectCopiesDeps, ProjectCopy } from "../src/console/project-copies.js";
import { listSavedWorkspaces } from "../src/console/workspaces.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/contribution.js";
import { Store } from "../src/store/store.js";

const NOW = new Date("2026-12-28T10:00:00.000Z");
const REPO = "someone/garden-planner";
const TOKEN = "ghs_made_up_for_this_test";
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

let tmp: string;
let home: string;
let store: Store;
let server: Server | undefined;

const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { env: GIT_ENV, encoding: "utf8" });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-copies-"));
  home = join(tmp, "home");
  const work = join(tmp, "work");
  git("init", "-q", "-b", "main", work);
  writeFileSync(join(work, "beans.txt"), "beans\n");
  git("-C", work, "add", ".");
  git("-C", work, "commit", "-q", "-m", "beans");
  git("clone", "-q", "--bare", work, join(tmp, "hub", `${REPO}.git`));
  store = new Store({ dataDir: join(tmp, "data") });
  store
    .prepare("INSERT INTO connectors (kind, status, account_login, reachable_repos_json, method, updated_at) VALUES ('github', 'connected', 'someone', ?, 'app', ?)")
    .run(JSON.stringify([REPO, "someone/recipe-box"]), NOW.toISOString());
});

afterEach(async () => {
  await new Promise<void>((done) => (server === undefined ? done() : (server.close(() => done()), server.closeAllConnections())));
  server = undefined;
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** GitHub's addresses lead to `tmp/hub`. */
const onDisk = (): readonly string[] => ["-c", `url.file://${join(tmp, "hub")}/.insteadOf=https://github.com/`, "-c", "protocol.file.allow=always"];

function part(deps: ProjectCopiesDeps = {}) {
  const made = projectCopies({ here: () => true, homeDir: () => home, token: async () => ({ ok: true, token: TOKEN }), settings: onDisk(), ...deps });
  const call = async (method: "GET" | "POST", path: string, body?: unknown): Promise<ContributedRouteResponse> => {
    const route = made.routes.find((r) => r.method === method && r.path === path);
    return (await route?.handler({ params: {}, query: {}, body, store, now: () => NOW } as ContributedRouteRequest)) as ContributedRouteResponse;
  };
  const projects = async (): Promise<readonly ProjectCopy[]> => ((await call("GET", "/workspaces/copies")).body as { projects: readonly ProjectCopy[] }).projects;
  return {
    idle: made.idle,
    call,
    projects,
    copy: (repo: unknown = REPO) => call("POST", "/workspaces/copies", { repo }),
    stop: (repo = REPO) => call("POST", "/workspaces/copies/stop", { repo }),
    tick: async () => void (await made.dueWork?.[0]?.({ store, now: () => NOW })),
    state: async () => (await projects())[0],
  };
}
const there = (...path: string[]): string => join(home, "projects", ...path);

describe("a copy of a project", () => {
  it("is made whole, saved as a workspace, and nothing else is left", async () => {
    const p = part();
    expect(await p.projects()).toEqual([{ repo: REPO, state: "none" }, { repo: "someone/recipe-box", state: "none" }]);
    expect(await p.copy("SOMEONE/Garden-Planner")).toEqual({ status: 202, body: { project: { repo: REPO, state: "copying", percent: 0, mb: 0 } } });
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "done" });
    expect(readFileSync(join(there(REPO), "beans.txt"), "utf8")).toBe("beans\n");
    expect(listSavedWorkspaces(store).map((w) => [w.repo, w.state])).toEqual([[REPO, "ready"]]);
    expect(readdirSync(there(".copying", "someone"))).toEqual([]);
    expect(readFileSync(join(there(REPO), ".git", "config"), "utf8")).toContain(`url = https://github.com/${REPO}.git`);
  });

  it("gives git the token through a pipe only, and to github.com only", async () => {
    const asked: (string | undefined)[] = [];
    server = createServer((req, res) => {
      asked.push(req.headers.authorization);
      if (req.headers.authorization === undefined) return void res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' }).end();
      backend(req, res);
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    // Git talks to "http://github.com" through this server, so it asks for the sign-in of github.com.
    const settings = ["-c", "url.http://github.com/.insteadOf=https://github.com/", "-c", "protocol.http.allow=always", "-c", `http.proxy=http://127.0.0.1:${port}`];
    const p = part({ settings });
    await p.copy();
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "done" });
    expect(asked[0]).toBeUndefined();
    expect(Buffer.from((asked[1] ?? "").replace("Basic ", ""), "base64").toString()).toBe(`x-access-token:${TOKEN}`);
    expect(readFileSync(join(there(REPO), ".git", "config"), "utf8")).not.toContain(TOKEN);

    rmSync(there(REPO), { recursive: true });
    const elsewhere = part({ settings: ["-c", "url.http://other.example/.insteadOf=https://github.com/", ...settings.slice(2)] });
    asked.length = 0;
    await elsewhere.copy();
    await elsewhere.idle();
    expect(await elsewhere.state()).toMatchObject({ state: "failed", why: "no_access" });
    expect(new Set(asked)).toEqual(new Set([undefined]));
  });

  /** Git's own server program, behind node's. */
  function backend(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "", "http://github.com");
    const cgi = spawn("git", ["http-backend"], {
      env: { ...GIT_ENV, GIT_PROJECT_ROOT: join(tmp, "hub"), GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers["content-type"] ?? "", ...(req.headers["content-encoding"] === undefined ? {} : { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] }), ...(req.headers["git-protocol"] === undefined ? {} : { GIT_PROTOCOL: String(req.headers["git-protocol"]) }) },
    });
    req.pipe(cgi.stdin);
    const out: Buffer[] = [];
    cgi.stdout.on("data", (b: Buffer) => out.push(b));
    cgi.on("close", () => {
      const all = Buffer.concat(out);
      const end = all.indexOf("\r\n\r\n");
      for (const line of all.subarray(0, end).toString().split("\r\n")) res.setHeader(line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim());
      res.end(all.subarray(end + 4));
    });
  }

  it("that is stopped leaves nothing, and can be made again", async () => {
    let answer: () => void = () => undefined;
    const p = part({ token: () => new Promise((done) => (answer = () => done({ ok: true, token: TOKEN }))) });
    await p.copy();
    await expect.poll(() => existsSync(there(".copying", REPO))).toBe(true);
    const stopped = p.stop();
    answer();
    expect(await stopped).toEqual({ status: 200, body: { project: { repo: REPO, state: "none" } } });
    expect(existsSync(there(".copying", REPO))).toBe(false);
    await p.copy();
    await expect.poll(async () => (answer(), (await p.state())?.state)).toBe("done");
  });

  it("is stopped while git waits for GitHub", async () => {
    server = createServer(() => undefined);
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    let seen = false;
    server.on("request", () => (seen = true));
    const p = part({ settings: ["-c", `url.http://127.0.0.1:${port}/.insteadOf=https://github.com/`, "-c", "protocol.http.allow=always"] });
    await p.copy();
    await expect.poll(() => seen).toBe(true);
    expect(await p.stop()).toMatchObject({ body: { project: { state: "none" } } });
    expect(existsSync(there(".copying", REPO))).toBe(false);
  });

  it("that a kernel left unfinished is made again at the next start, and one that GitHub no longer shows is removed", async () => {
    for (const repo of [REPO, "someone/gone"]) {
      mkdirSync(there(".copying", repo), { recursive: true });
      writeFileSync(there(".copying", repo, "half"), "half");
    }
    const p = part();
    engageKillSwitch(store, NOW.toISOString());
    await p.tick();
    expect(existsSync(there(".copying", REPO, "half"))).toBe(true);
    releaseKillSwitch(store, NOW.toISOString());
    await p.tick();
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "done" });
    expect(readdirSync(there(REPO)).sort()).toEqual([".git", "beans.txt"]);
    expect(readdirSync(there(".copying", "someone"))).toEqual([]);
  });

  it("that was in its place when the kernel ended, and not saved yet, is saved at the next start", async () => {
    let asked = 0;
    git("clone", "-q", join(tmp, "hub", `${REPO}.git`), there(REPO));
    git("-C", there(REPO), "remote", "set-url", "origin", `https://github.com/${REPO}.git`);
    // The folder of an unfinished copy goes only after the save.
    mkdirSync(there(".copying", REPO), { recursive: true });
    const p = part({ token: async () => ((asked += 1), { ok: true, token: TOKEN }) });
    expect(await p.state()).toEqual({ repo: REPO, state: "none" });
    await p.tick();
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "done" });
    expect(asked).toBe(0);
    expect(existsSync(there(".copying", REPO))).toBe(false);
  });

  it("never touches what is in its place: another thing stops it, and an earlier copy is used", async () => {
    mkdirSync(there(REPO), { recursive: true });
    writeFileSync(there(REPO, "mine"), "mine");
    const p = part();
    await p.copy();
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "failed", why: "taken", at: NOW.toISOString() });
    expect(readFileSync(there(REPO, "mine"), "utf8")).toBe("mine");
    git("init", "-q", there(REPO));
    git("-C", there(REPO), "remote", "add", "origin", `https://github.com/${REPO}.git`);
    await p.copy();
    await p.idle();
    expect(await p.state()).toEqual({ repo: REPO, state: "done" });
    expect(readFileSync(there(REPO, "mine"), "utf8")).toBe("mine");
  });

  it("that fails says why and leaves nothing", async () => {
    const p = part();
    await p.copy("someone/recipe-box");
    await p.idle();
    expect((await p.projects())[1]).toMatchObject({ state: "failed", at: NOW.toISOString() });
    expect(existsSync(there("someone", "recipe-box"))).toBe(false);
    expect(readdirSync(there(".copying", "someone"))).toEqual([]);
    const shut = part({ token: async () => ({ ok: false, error: "unreachable" }) });
    await shut.copy();
    await shut.idle();
    expect(await shut.state()).toMatchObject({ state: "failed", why: "offline", said: "unreachable" });
  });

  it("is refused on a Mac, for a project GitHub doesn't show, and while everything is stopped", async () => {
    const mac = part({ here: () => false });
    expect((await mac.copy()).body).toMatchObject({ error: "not_here" });
    expect((await mac.call("GET", "/workspaces/copies")).body).toEqual({ connected: false, projects: [] });
    mkdirSync(there(".copying", REPO), { recursive: true });
    await mac.tick();
    expect(existsSync(there(".copying", REPO))).toBe(true);
    const p = part();
    expect(await p.copy("someone/else")).toMatchObject({ status: 404 });
    expect(await p.copy("../../etc")).toMatchObject({ status: 400 });
    expect(await p.copy(7)).toMatchObject({ status: 400 });
    engageKillSwitch(store, NOW.toISOString());
    expect(await p.copy()).toMatchObject({ status: 409, body: { error: "kill_switch_engaged" } });
    store.prepare("UPDATE connectors SET status = 'disconnected'").run();
    expect((await p.call("GET", "/workspaces/copies")).body).toEqual({ connected: false, projects: [] });
  });
});

it("reads how far git is, and why it stopped", () => {
  expect(receivedOf("Receiving objects:  42% (123/300), 40.00 MiB | 5.00 MiB/s")).toEqual({ percent: 42, mb: 42 });
  expect(receivedOf("Receiving objects:   1% (3/300)")).toEqual({ percent: 1, mb: 0 });
  expect(receivedOf("Receiving objects: 100% (300/300), 1.20 GiB | 5.00 MiB/s, done.")).toEqual({ percent: 100, mb: 1288 });
  expect(receivedOf("Resolving deltas:  50% (1/2)")).toBeUndefined();
  expect(whyOf("fatal: write error: No space left on device")).toBe("space");
  expect(whyOf("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com")).toBe("offline");
  expect(whyOf("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toBe("no_access");
  expect(whyOf("fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403")).toBe("no_access");
  expect(whyOf("fatal: something new")).toBe("git");
});
