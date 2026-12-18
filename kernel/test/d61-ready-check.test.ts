// D61: the project page's Ready check. Real git per test: a bare "GitHub" remote (read over file://, which only tests
// allow) and a checkout cloned from it, then moved apart from it in each case.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REMOTE_MAX_AGE_MS, baseBranchOf, clearReadyCache, isBranchName, isReadyRecheck, lsRemoteDefault, readyCheck } from "../src/loomwright/ready-check.js";
import type { ReadyCheck, ReadyDeps } from "../src/loomwright/ready-check.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const T0 = new Date("2026-12-08T09:00:00.000Z");

let tmp: string;
let remote: string;
let author: string;
let ws: string;
let store: Store;
let now: Date;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: ENV });
}

function put(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

/** One commit on `branch` in the author clone, pushed to the remote. */
function pushCommit(branch = "main", name = `f${Math.random()}`): string {
  put(author, name, name);
  git(author, "add", name);
  git(author, "commit", "-q", "-m", name);
  git(author, "push", "-q", "origin", `HEAD:${branch}`);
  return git(author, "rev-parse", "HEAD").trim();
}

const deps = (extra: Partial<ReadyDeps> = {}): ReadyDeps => ({ store, now: () => now, url: `file://${remote}`, allowProtocol: "file", ...extra });
const wsRow = (repo: string | null = "acme/widgets") => ({ id: 3, path: ws, repo });
const row = (check: ReadyCheck, id: string) => check.rows.find((r) => r.id === id);

/** Read until the GitHub read has landed. */
async function settled(d: ReadyDeps = deps(), recheck = false): Promise<ReadyCheck> {
  readyCheck(wsRow(), d, recheck);
  let check = readyCheck(wsRow(), d);
  await vi.waitFor(() => {
    check = readyCheck(wsRow(), d);
    expect(check.remote_running).toBe(false);
  });
  return check;
}

beforeEach(() => {
  clearReadyCache();
  now = T0;
  tmp = mkdtempSync(join(tmpdir(), "lw-ready-check-"));
  remote = join(tmp, "remote.git");
  author = join(tmp, "author");
  ws = join(tmp, "ws");
  git(tmp, "init", "-q", "--bare", "-b", "main", remote);
  git(tmp, "clone", "-q", remote, author);
  git(author, "switch", "-q", "-c", "main");
  pushCommit("main", "a");
  git(tmp, "clone", "-q", remote, ws);
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("baseBranchOf", () => {
  it("is .supervisor/config.json's base_branch, else main", () => {
    expect(baseBranchOf(ws)).toEqual({ branch: "main", source: "default", note: null });
    put(ws, ".supervisor/config.json", JSON.stringify({ base_branch: "development" }));
    expect(baseBranchOf(ws)).toEqual({ branch: "development", source: "config", note: null });
    put(ws, ".supervisor/config.json", JSON.stringify({ other: 1 }));
    expect(baseBranchOf(ws)).toEqual({ branch: "main", source: "default", note: null });
  });

  it("falls back to main, with a note, when the config is not JSON or its base_branch is not a branch name", () => {
    put(ws, ".supervisor/config.json", "{");
    expect(baseBranchOf(ws)).toMatchObject({ branch: "main", source: "default", note: ".supervisor/config.json is not JSON" });
    for (const bad of ["--upload-pack=x", "a..b", "x.lock", "", "a//b", ".hidden", 7]) {
      put(ws, ".supervisor/config.json", JSON.stringify({ base_branch: bad }));
      expect(baseBranchOf(ws).branch).toBe("main");
      expect(baseBranchOf(ws).note).not.toBeNull();
    }
  });

  it("isBranchName takes plain names and refuses option-, range- and lock-shaped ones", () => {
    expect(["main", "development", "release/1.2", "feat_x-1"].every(isBranchName)).toBe(true);
    expect(["-x", "a..b", "a.lock", "a/", "/a", "a b", "a~1", "a^", "a:b", ""].some(isBranchName)).toBe(false);
  });
});

describe("readyCheck: GitHub", () => {
  it("reads ok when local main matches GitHub's", async () => {
    const check = await settled();
    expect(row(check, "github")).toMatchObject({ state: "ok", text: "Local main matches GitHub's." });
    expect(check.remote?.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("counts the commits local main is behind once they are fetched", async () => {
    pushCommit();
    pushCommit();
    git(ws, "fetch", "-q", "origin");
    const check = await settled();
    expect(row(check, "github")?.state).toBe("warn");
    expect(row(check, "github")?.text).toContain("Local main is 2 commits behind GitHub's. Pull brings it level now; a run also pulls it itself (git pull --ff-only)");
    // D72: a row that is only behind offers the owner's Pull in place.
    expect(row(check, "github")?.action).toBe("pull");
  });

  it("says GitHub has commits this checkout hasn't fetched when they are not in its object store", async () => {
    pushCommit();
    const check = await settled();
    expect(row(check, "github")?.text).toMatch(/^Local main is behind GitHub's: GitHub has commits this checkout hasn't fetched/);
    expect(row(check, "github")?.action).toBe("pull");
  });

  it("reads ahead and split", async () => {
    put(ws, "local", "x");
    git(ws, "add", "local");
    git(ws, "commit", "-q", "-m", "local");
    // D72: no Pull when local main has its own commits, and the row says why.
    expect(row(await settled(), "github")).toMatchObject({ action: null, text: "Local main is 1 commit ahead of GitHub's: they are not on GitHub. Studio never pushes a base branch, so pushing them is yours." });
    pushCommit();
    git(ws, "fetch", "-q", "origin");
    const split = row(await settled(deps(), true), "github");
    expect(split?.text).toContain("have split: 1 commit behind and 1 ahead. A fast-forward pull will refuse, so Studio offers none: the 1 local commit is this checkout's own");
    expect(split?.action).toBeNull();
  });

  it("uses the configured base branch, and reads unknown when GitHub has no such branch", async () => {
    put(ws, ".supervisor/config.json", JSON.stringify({ base_branch: "development" }));
    const check = await settled();
    expect(check.base_branch).toBe("development");
    expect(row(check, "base_branch")).toMatchObject({ state: "ok", text: "Base branch development, from .supervisor/config.json." });
    expect(row(check, "github")).toMatchObject({ state: "unknown", text: "GitHub's development could not be read: GitHub has no branch development." });
    expect(row(check, "checkout_branch")?.text).toContain("This checkout is on main, not development.");
  });

  it("reads unknown with no saved repo, and never asks GitHub", () => {
    const ls = vi.fn(async () => "0".repeat(40));
    const check = readyCheck(wsRow(null), deps({ url: undefined, lsRemote: ls }));
    expect(row(check, "github")?.state).toBe("unknown");
    expect(check.remote_running).toBe(false);
    expect(ls).not.toHaveBeenCalled();
  });

  it("reuses a GitHub read for five minutes, reads again after, and Check again reads now", async () => {
    const ls = vi.fn(async () => git(ws, "rev-parse", "HEAD").trim());
    const d = deps({ lsRemote: ls });
    await settled(d);
    expect(ls).toHaveBeenCalledTimes(1);
    readyCheck(wsRow(), d);
    expect(ls).toHaveBeenCalledTimes(1);
    now = new Date(T0.getTime() + REMOTE_MAX_AGE_MS + 1);
    await settled(d);
    expect(ls).toHaveBeenCalledTimes(2);
    const forced = readyCheck(wsRow(), d, true);
    expect(forced.remote_running).toBe(true);
    expect(forced.remote).toBeNull();
    expect(ls).toHaveBeenCalledTimes(3);
  });

  it("a failed read says why", async () => {
    const check = await settled(deps({ lsRemote: async () => Promise.reject(new Error("fatal: could not read Username")) }));
    expect(row(check, "github")).toMatchObject({ state: "unknown", text: "GitHub's main could not be read: fatal: could not read Username." });
  });

  it("refuses anything but https outside tests", async () => {
    await expect(lsRemoteDefault(`file://${remote}`, "main", join(tmp, "data"))).rejects.toThrow("url_refused");
    await expect(lsRemoteDefault("ssh://git@github.com/acme/widgets.git", "main", join(tmp, "data"))).rejects.toThrow("url_refused");
  });
});

describe("readyCheck: checkout, runs and lanes", () => {
  it("warns when the checkout is on another branch or detached", () => {
    git(ws, "switch", "-q", "-c", "feature/x");
    expect(row(readyCheck(wsRow(), deps()), "checkout_branch")).toMatchObject({ state: "warn", text: expect.stringContaining("This checkout is on feature/x, not main.") });
    git(ws, "switch", "-q", "--detach", "HEAD");
    expect(row(readyCheck(wsRow(), deps()), "checkout_branch")).toMatchObject({ state: "warn", text: "This checkout's HEAD is detached, not on main." });
  });

  it("names the run files not marked done and links to Queue", () => {
    expect(row(readyCheck(wsRow(), deps()), "runs")).toMatchObject({ state: "ok", fix_tab: null });
    put(ws, ".supervisor/automate/automate-2026-10-15-163325.md", "# Automate Run: automate-2026-10-15-163325\n## Status: paused\n## Current\n- item: a.md | status: failed | pr: null | branch: null\n");
    put(ws, ".supervisor/automate/automate-2026-11-01-000000.md", "# Automate Run: automate-2026-11-01-000000\n## Status: done\n");
    expect(row(readyCheck(wsRow(), deps()), "runs")).toEqual({
      id: "runs",
      state: "warn",
      text: "1 run is not marked done: automate-2026-10-15-163325 (paused). A new run may resume it first.",
      fix_tab: "queue",
      action: null,
    });
  });

  // D138, live 2026-12-17: before the 21-item run, the check warned about the retired run's L21 and L22 lane files
  // (paused, awaiting merge), which Loomwright's resume always skips (`_resume_lane_skip`). Their parent is done and its
  // lane table no longer names them.
  it("never counts an engine lane run file as a run to resume (D138)", () => {
    const lane = (n: number) =>
      `# Automate Run: automate-2026-12-09-005520-L${n} — .supervisor/requirements/item-${n}.md\n## Status: paused\n## Source\n- backlog .supervisor/lane-backlog.md\n## Current\n- item: .supervisor/requirements/item-${n}.md | status: awaiting_merge | pr: https://github.com/acme/widgets/pull/12${n} | branch: lane-${n}\n- pause_reason: awaiting_merge\n`;
    put(ws, ".supervisor/automate/automate-2026-12-09-005520.md", "# Automate Run: automate-2026-12-09-005520 — all open items\n## Status: done\n");
    put(ws, ".supervisor/automate/automate-2026-12-09-005520-L21.md", lane(21));
    put(ws, ".supervisor/automate/automate-2026-12-09-005520-L22.md", lane(22));
    expect(row(readyCheck(wsRow(), deps()), "runs")).toMatchObject({ state: "ok", text: "No run is open." });
    // A hand-made run whose id only ends in -L<digits>, with no parent beside it, is still a run.
    put(ws, ".supervisor/automate/nightly-L3.md", "# Automate Run: nightly-L3\n## Status: paused\n");
    expect(row(readyCheck(wsRow(), deps()), "runs")).toMatchObject({ state: "warn", text: "1 run is not marked done: nightly-L3 (paused). A new run may resume it first." });
  });

  it("warns on a parallel run not yet settled, and not on a settled one", () => {
    const insert = store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at, settled_at) VALUES (?, ?, 1, 'a', 'c', ?, ?)");
    insert.run(resolvedPath(ws), "automate-2026-12-01-000000", T0.toISOString(), T0.toISOString());
    expect(row(readyCheck(wsRow(), deps()), "lanes")?.state).toBe("ok");
    insert.run(resolvedPath(ws), "automate-2026-12-02-000000", T0.toISOString(), null);
    expect(row(readyCheck(wsRow(), deps()), "lanes")).toEqual({ id: "lanes", state: "warn", text: "1 parallel run is not settled yet.", fix_tab: "queue", action: null });
  });

  it("counts the rows that need attention", async () => {
    const check = await settled();
    expect(check.attention).toBe(0);
    git(ws, "switch", "-q", "-c", "feature/x");
    expect(readyCheck(wsRow(), deps()).attention).toBe(1);
  });
});

describe("isReadyRecheck", () => {
  it("matches the owner's POST only", () => {
    expect(isReadyRecheck("POST", "/loomwright/workspaces/3/ready-check")).toBe(true);
    expect(isReadyRecheck("GET", "/loomwright/workspaces/3/ready-check")).toBe(false);
    expect(isReadyRecheck("POST", "/loomwright/workspaces/3/readiness")).toBe(false);
  });
});
