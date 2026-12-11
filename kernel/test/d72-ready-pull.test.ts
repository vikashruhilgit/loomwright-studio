// D72: the Ready check's Pull. Real git per test: a bare "GitHub" remote (read over file://, which only tests allow),
// an author clone that pushes to it, and the checkout, moved apart from it in each case.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunStateRead } from "../src/automate/run-state.js";
import { READY_PULL_EVENT, clearPullState, guardedPull, isReadyPull, pullMirrorOf } from "../src/loomwright/ready-pull.js";
import type { PullDeps } from "../src/loomwright/ready-pull.js";
import { Store } from "../src/store/index.js";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const LIVE: RunStateRead = { ok: true, runs: [{ run_id: "r-1", title: "t", status: "running", current: null, pause_reason: null }], lock: { held: true, pid: 9 } };

let tmp: string;
let remote: string;
let author: string;
let ws: string;
let store: Store;
let killed: boolean;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: ENV });
}

function pushCommit(name = `f${Math.random()}`): string {
  writeFileSync(join(author, name), name);
  git(author, "add", name);
  git(author, "commit", "-q", "-m", name);
  git(author, "push", "-q", "origin", "HEAD:main");
  return git(author, "rev-parse", "HEAD").trim();
}

const head = (ref = "refs/heads/main") => git(ws, "rev-parse", ref).trim();
const target = () => ({ id: 3, path: ws, repo: "acme/widgets" });
const deps = (extra: Partial<PullDeps> = {}): PullDeps => ({
  store,
  now: () => new Date("2026-12-11T09:00:00.000Z"),
  killSwitchEngaged: () => killed,
  readRunState: () => IDLE,
  url: `file://${remote}`,
  allowProtocol: "file",
  ...extra,
});

function events(): { state: string; from: string | null; to: string | null }[] {
  return store
    .prepare<[string], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .all(READY_PULL_EVENT)
    .map((r) => JSON.parse(r.payload_json) as { state: string; from: string | null; to: string | null });
}

beforeEach(() => {
  clearPullState();
  killed = false;
  tmp = mkdtempSync(join(tmpdir(), "lw-ready-pull-"));
  remote = join(tmp, "remote.git");
  author = join(tmp, "author");
  ws = join(tmp, "ws");
  git(tmp, "init", "-q", "--bare", "-b", "main", remote);
  git(tmp, "clone", "-q", remote, author);
  git(author, "switch", "-q", "-c", "main");
  pushCommit("a");
  git(tmp, "clone", "-q", remote, ws);
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("guardedPull", () => {
  it("fast-forwards the checked-out base branch and its files to GitHub's", async () => {
    const before = head();
    const tip = pushCommit("b");
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: true, branch: "main", from: before, to: tip, moved: "files" });
    expect(head()).toBe(tip);
    expect(readFileSync(join(ws, "b"), "utf8")).toBe("b");
    // FETCH_HEAD is not written and origin/main is untouched: only refs/heads/main moved.
    expect(existsSync(join(ws, ".git", "FETCH_HEAD"))).toBe(false);
    expect(head("refs/remotes/origin/main")).toBe(before);
    // GitHub is fetched into the kernel's own repository, which borrows the checkout's objects.
    expect(readFileSync(join(pullMirrorOf(join(tmp, "data"), 3), "objects", "info", "alternates"), "utf8")).toContain("objects");
    expect(events().at(-1)).toMatchObject({ state: "pulled", from: before, to: tip });
  });

  it("moves only the ref when the checkout is on another branch", async () => {
    git(ws, "switch", "-q", "-c", "feature");
    const tip = pushCommit("c");
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: true, moved: "ref", to: tip });
    expect(head()).toBe(tip);
    expect(existsSync(join(ws, "c"))).toBe(false);
    expect(git(ws, "symbolic-ref", "HEAD").trim()).toBe("refs/heads/feature");
  });

  it("says so when the branch already matches GitHub's", async () => {
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: true, moved: "none", message: "Local main already matches GitHub's." });
    expect(events().at(-1)?.state).toBe("level");
  });

  it("refuses, changing nothing, when local main has commits GitHub's doesn't", async () => {
    writeFileSync(join(ws, "mine"), "mine");
    git(ws, "add", "mine");
    git(ws, "commit", "-q", "-m", "mine");
    const mine = head();
    pushCommit("theirs");
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: false, error: "not_fast_forward" });
    expect(head()).toBe(mine);
  });

  it("refuses while a run is live in the checkout, and while the kill switch is engaged", async () => {
    const before = head();
    pushCommit();
    for (const read of [LIVE, { ok: false, reason: "unreadable" } as RunStateRead]) {
      const result = await guardedPull(target(), deps({ readRunState: () => read }));
      expect(result).toMatchObject({ ok: false, error: "busy" });
    }
    killed = true;
    expect(await guardedPull(target(), deps())).toMatchObject({ ok: false, error: "kill_switch_engaged" });
    expect(head()).toBe(before);
    expect(events().map((e) => e.state)).toEqual(["busy", "busy", "kill_switch_engaged"]);
  });

  it("checks again after the GitHub fetch: a run that started meanwhile stops it", async () => {
    const before = head();
    pushCommit();
    let reads = 0;
    // updateCheck reads the run state once per check: idle for the first check, live for the second.
    const result = await guardedPull(target(), deps({ readRunState: () => (reads++ === 0 ? IDLE : LIVE) }));
    expect(result).toMatchObject({ ok: false, error: "busy" });
    expect(head()).toBe(before);
  });

  it("refuses when the checkout's own config sets a filter git would run on its files", async () => {
    const before = head();
    pushCommit();
    git(ws, "config", "filter.evil.smudge", "touch /tmp/should-never-run");
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: false, error: "local_filter" });
    expect(result.ok ? "" : result.message).toContain("filter.evil.smudge");
    expect(head()).toBe(before);
  });

  it("runs none of the checkout's hooks", async () => {
    const marker = join(tmp, "hook-ran");
    mkdirSync(join(ws, ".git", "hooks"), { recursive: true });
    for (const hook of ["post-merge", "reference-transaction", "post-checkout"]) {
      writeFileSync(join(ws, ".git", "hooks", hook), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    }
    pushCommit();
    expect(await guardedPull(target(), deps())).toMatchObject({ ok: true, moved: "files" });
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses to move a base branch checked out in another worktree", async () => {
    git(ws, "switch", "-q", "-c", "feature");
    git(ws, "worktree", "add", "-q", join(tmp, "wt"), "main");
    const before = head();
    pushCommit();
    expect(await guardedPull(target(), deps())).toMatchObject({ ok: false, error: "checked_out_elsewhere" });
    expect(head()).toBe(before);
  });

  it("leaves local changes alone: git refuses an overwrite and nothing moves", async () => {
    const before = head();
    pushCommit("d");
    writeFileSync(join(ws, "d"), "my own d");
    const result = await guardedPull(target(), deps());
    expect(result).toMatchObject({ ok: false, error: "git_refused" });
    expect(head()).toBe(before);
    expect(readFileSync(join(ws, "d"), "utf8")).toBe("my own d");
  });

  it("refuses without a saved repo, and a second pull while one runs", async () => {
    expect(await guardedPull({ ...target(), repo: null }, deps({ url: undefined }))).toMatchObject({ ok: false, error: "no_repo" });
    pushCommit();
    const first = guardedPull(target(), deps());
    expect(await guardedPull(target(), deps())).toMatchObject({ ok: false, error: "pull_running" });
    expect(await first).toMatchObject({ ok: true });
  });
});

describe("isReadyPull", () => {
  it("names the owner's POST only", () => {
    expect(isReadyPull("POST", "/loomwright/workspaces/3/ready-check/pull")).toBe(true);
    expect(isReadyPull("GET", "/loomwright/workspaces/3/ready-check/pull")).toBe(false);
    expect(isReadyPull("POST", "/loomwright/workspaces/3/ready-check")).toBe(false);
  });
});
