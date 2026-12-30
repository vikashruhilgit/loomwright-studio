// 28r: a Refresh fetches the meta branch into a bare mirror the kernel owns, and the automate-runs read takes it from
// there. Real git per test: a "remote" holding the meta branch (fetched over file://, which only tests allow), and a
// checkout whose `refs/remotes/origin/loomwright-meta` was fetched before the remote gained a plan doc.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { fetchMetaMirror, metaMirrorDir, metaReadOf, readMetaMirrorState } from "../src/loomwright/meta-mirror.js";
import { Store } from "../src/store/index.js";

const PLAN_OLD = ".supervisor/requirements/_BACKLOG-2026-12-04-090000-old.md";
const PLAN_NEW = ".supervisor/requirements/_BACKLOG-2026-12-05-153000-all-open-items.md";
const GITIGNORE = "node_modules/\n# loomwright-meta-branch: loomwright-meta\n";
const T0 = new Date("2026-12-06T12:00:00.000Z");
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

let tmp: string;
let remote: string;
let ws: string;
let dataDir: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: ENV });
}

function put(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

/** Commit `files` onto the remote's meta branch (a work dir pushing to the bare remote). */
function pushMeta(files: Readonly<Record<string, string>>): string {
  const work = join(tmp, "author");
  if (!existsSync(work)) {
    git(tmp, "clone", "-q", remote, work);
    git(work, "switch", "-q", "--orphan", "loomwright-meta");
  } else git(work, "pull", "-q", "origin", "loomwright-meta");
  for (const [rel, text] of Object.entries(files)) put(work, rel, text);
  git(work, "add", "-f", ".supervisor");
  git(work, "commit", "-q", "-m", "meta");
  git(work, "push", "-q", "origin", "HEAD:loomwright-meta");
  return git(work, "rev-parse", "HEAD").trim();
}

const url = (): string => `file://${remote}`;
const wsRow = (repo: string | null = "acme/widgets") => ({ id: 3, path: ws, repo });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "lw-meta-mirror-"));
  remote = join(tmp, "remote.git");
  ws = join(tmp, "ws");
  dataDir = join(tmp, "data");
  git(tmp, "init", "-q", "--bare", "-b", "main", remote);
  // The checkout: main with the meta-branch line, and the meta branch fetched while it held only the old plan.
  git(tmp, "init", "-q", "-b", "main", ws);
  put(ws, ".gitignore", GITIGNORE);
  git(ws, "add", ".gitignore");
  git(ws, "commit", "-q", "-m", "main");
  git(ws, "remote", "add", "origin", remote);
  git(ws, "push", "-q", "origin", "main");
  pushMeta({ [PLAN_OLD]: "# Old\n## Status: pending\n- [ ] .supervisor/requirements/a.md\n" });
  git(ws, "fetch", "-q", "origin", "loomwright-meta");
  // Then another session pushed the new plan; the checkout never fetched it.
  pushMeta({ [PLAN_NEW]: "# All open items\n## Status: pending\n- [ ] .supervisor/requirements/b.md\n" });
});

afterEach(() => {
  delete process.env.GIT_DIR;
  rmSync(tmp, { recursive: true, force: true });
});

const planPaths = (read: ReturnType<typeof metaReadOf>["read"]): string[] => (read !== undefined && read.ok ? read.meta.planDocs.map((p) => p.path).sort() : []);

describe("fetchMetaMirror / metaReadOf", () => {
  it("reads the checkout's stale refs until a fetch, then the mirror, which holds what the remote gained", async () => {
    const before = metaReadOf(dataDir, wsRow());
    expect(before.freshness).toEqual({ source: "checkout", fetched_at: null, last_failure: null });
    expect(planPaths(before.read)).toEqual([PLAN_OLD]);

    const answer = await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    const tip = git(remote, "rev-parse", "refs/heads/loomwright-meta").trim();
    expect(answer).toEqual({ ok: true, branch: "loomwright-meta", commit: tip, fetched_at: T0.toISOString() });

    const after = metaReadOf(dataDir, wsRow());
    expect(after.freshness).toEqual({ source: "mirror", fetched_at: T0.toISOString(), last_failure: null });
    expect(planPaths(after.read)).toEqual([PLAN_NEW, PLAN_OLD].sort());
    expect(after.read?.ok && after.read.meta.commit).toBe(tip);
  });

  it("never touches the checkout: its refs and config stay as they were", async () => {
    const ref = git(ws, "rev-parse", "refs/remotes/origin/loomwright-meta").trim();
    const config = git(ws, "config", "--list", "--local");
    await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    expect(git(ws, "rev-parse", "refs/remotes/origin/loomwright-meta").trim()).toBe(ref);
    expect(git(ws, "config", "--list", "--local")).toBe(config);
    expect(existsSync(join(metaMirrorDir(dataDir, 3), "HEAD"))).toBe(true);
  });

  it("ignores an inherited GIT_DIR (it would otherwise aim the fetch at the checkout)", async () => {
    process.env.GIT_DIR = join(ws, ".git");
    const ref = git(ws, "rev-parse", "refs/remotes/origin/loomwright-meta").trim();
    const answer = await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    delete process.env.GIT_DIR;
    expect(answer?.ok).toBe(true);
    expect(git(ws, "rev-parse", "refs/remotes/origin/loomwright-meta").trim()).toBe(ref);
    expect(() => git(ws, "rev-parse", "--verify", "--quiet", "refs/heads/loomwright-meta")).toThrow();
  });

  it("joins a fetch already running for the workspace", async () => {
    const a = fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    const b = fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    expect(b).toBe(a);
    expect((await a)?.ok).toBe(true);
  });

  it("has nothing to fetch with no saved repo, or no meta branch named", () => {
    expect(fetchMetaMirror({ dataDir, workspace: wsRow(null), now: () => T0 })).toBeNull();
    expect(fetchMetaMirror({ dataDir, workspace: wsRow("not a repo"), now: () => T0 })).toBeNull();
    put(ws, ".gitignore", "node_modules/\n");
    expect(fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0 })).toBeNull();
    expect(metaReadOf(dataDir, wsRow())).toEqual({ read: undefined, freshness: null });
  });

  it("refuses a URL that is not https, records it, and the read says the last fetch failed", async () => {
    const answer = await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url() });
    expect(answer).toEqual({ ok: false, branch: "loomwright-meta", reason: "url_refused" });
    expect(metaReadOf(dataDir, wsRow()).freshness).toEqual({ source: "checkout", fetched_at: null, last_failure: { at: T0.toISOString(), reason: "url_refused" } });
  });

  it("keeps the earlier mirror when a later fetch fails, and says so", async () => {
    await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => T0, url: url(), allowProtocol: "file" });
    const later = new Date("2026-12-06T13:00:00.000Z");
    const failed = await fetchMetaMirror({ dataDir, workspace: wsRow(), now: () => later, url: `file://${join(tmp, "gone.git")}`, allowProtocol: "file" });
    expect(failed?.ok).toBe(false);
    expect(failed?.ok === false && failed.reason).toMatch(/^fetch_failed: /);
    const read = metaReadOf(dataDir, wsRow());
    expect(read.freshness).toMatchObject({ source: "mirror", fetched_at: T0.toISOString(), last_failure: { at: later.toISOString() } });
    expect(planPaths(read.read)).toEqual([PLAN_NEW, PLAN_OLD].sort());
    expect(readMetaMirrorState(dataDir, 3)).toMatchObject({ last_ok: false, fetched_at: T0.toISOString() });
  });
});

describe("POST …/refresh and GET …/automate-runs (28r)", () => {
  const route = (method: string, path: string) => loomwrightPart.routes.find((r) => r.method === method && r.path === path)?.handler as NonNullable<(typeof loomwrightPart.routes)[number]["handler"]>;
  let store: Store;
  let unregister: () => void;
  let id: number;
  let fetches: number;

  beforeEach(() => {
    store = new Store({ dataDir });
    id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'acme/widgets', 't', 't') RETURNING id").pluck().get(ws) as number;
    fetches = 0;
    const contract = { plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [], host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR", effect: "e" } };
    unregister = registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
      wrightSettings: () => undefined,
      baseEnv: {},
      resolveInstall: () => ({ installPath: join(tmp, "install"), contract: contract as never }),
      reportRunner: async () => "{}",
      setupRunner: async () => "",
      gh: async () => "{}",
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
      metaFetch: (w) => {
        fetches += 1;
        return fetchMetaMirror({ dataDir, workspace: w, now: () => T0, url: url(), allowProtocol: "file" });
      },
    });
  });
  afterEach(() => {
    unregister();
    store.close();
  });

  const req = (query: Record<string, string> = {}) => ({ params: { id: String(id) }, query, body: {}, store, now: () => T0 });

  it("Refresh fetches the meta branch first and answers it; the runs read then lists the new plan doc from the mirror", async () => {
    const runs = route("GET", "/loomwright/workspaces/:id/automate-runs");
    const stale = (await runs(req())).body as { plans: { path: string }[]; meta_freshness: unknown };
    expect(stale.plans.map((p) => p.path)).not.toContain(PLAN_NEW);
    expect(stale.meta_freshness).toEqual({ source: "checkout", fetched_at: null, last_failure: null });

    const refreshed = await route("POST", "/loomwright/workspaces/:id/refresh")(req());
    expect(fetches).toBe(1);
    expect(refreshed.body).toMatchObject({ meta_fetch: { ok: true, fetched_at: T0.toISOString() } });

    const fresh = (await runs(req())).body as { plans: { path: string; origin: string }[]; meta_freshness: unknown };
    expect(fresh.plans.find((p) => p.path === PLAN_NEW)).toMatchObject({ origin: "meta" });
    expect(fresh.meta_freshness).toEqual({ source: "mirror", fetched_at: T0.toISOString(), last_failure: null });
  });

  it("a refused refresh (kill switch) fetches nothing", async () => {
    unregister();
    unregister = registerLoomwrightCockpit(store, {
      now: () => T0,
      sessions: { resumeSession: () => Promise.reject(new Error("never")), startSession: async () => Promise.reject(new Error("none")), getSession: () => undefined },
      wrightSettings: () => undefined,
      killSwitchEngaged: () => true,
      metaFetch: () => {
        fetches += 1;
        return null;
      },
    });
    const answer = await route("POST", "/loomwright/workspaces/:id/refresh")(req());
    expect(answer.status).toBe(409);
    expect(fetches).toBe(0);
  });
});
