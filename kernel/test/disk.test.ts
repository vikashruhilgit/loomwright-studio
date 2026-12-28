// The disk detail page (D133): every scan on stubbed `docker`, `du`, `git` and `lsof` output and an in-memory file
// system, so no test reads or changes a real folder and no cleanup command ever runs.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, getApproval, heldChoicesOf } from "../src/approvals/store.js";
import { STALE_NOTE, isDiskActionWrite, makeDiskPart, sectionOfAction } from "../src/console/disk.js";
import type { DiskAction } from "../src/health/disk/types.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import type { ExecFn, ExecResult } from "../src/health/index.js";
import { CACHE_DEFS, guardTrashTarget, scanCaches, scanDownloads, trashName } from "../src/health/disk/caches.js";
import { DiskCleaner, cleanCardDisplay, recentCleans, requestClean, resolveAction } from "../src/health/disk/clean.js";
import type { CleanContext } from "../src/health/disk/clean.js";
import { DOCKER_COMMANDS, dockerSection, dockerSizeMb, parseDockerSummary, parseDockerVerbose, scanDocker } from "../src/health/disk/docker.js";
import type { DiskFs, Entry } from "../src/health/disk/fs.js";
import { bounded, findTool, toolDirs } from "../src/health/disk/fs.js";
import { janitorDiskRows, scanLeftovers } from "../src/health/disk/leftovers.js";
import { parseWorktreeList, scanWorktrees, shortName } from "../src/health/disk/worktrees.js";
import { Store } from "../src/store/store.js";

const NOW = Date.parse("2026-12-17T10:00:00.000Z");
const HOME = "/Users/o";
const TMP = "/var/folders/xy/abc/T";
const DOCKER = "/usr/local/bin/docker";

const okR = (stdout: string): ExecResult => ({ ok: true, stdout, message: "" });
const failR = (message: string): ExecResult => ({ ok: false, stdout: "", message });

/** An exec that answers by `<file> <args…>` prefix and records every call. Unknown calls fail. */
function fakeExec(answers: Record<string, ExecResult | ((args: readonly string[]) => ExecResult)>): { exec: ExecFn; calls: string[] } {
  const calls: string[] = [];
  const exec: ExecFn = (file, args) => {
    const key = [file, ...args].join(" ");
    calls.push(key);
    const hit = Object.keys(answers)
      .filter((k) => key === k || key.startsWith(`${k} `))
      .sort((a, b) => b.length - a.length)[0];
    if (hit === undefined) return Promise.resolve(failR(`no stub for ${key}`));
    const a = answers[hit];
    return Promise.resolve(typeof a === "function" ? a(args) : (a as ExecResult));
  };
  return { exec, calls };
}

/** An in-memory file system: folders, files and links. `rename` moves an entry and its children. */
function fakeFs(entries: Record<string, Partial<Entry> & { link?: string }>, opts: { refuse?: readonly string[] } = {}): DiskFs & { renames: string[]; tree: Map<string, Partial<Entry> & { link?: string }> } {
  const tree = new Map(Object.entries(entries));
  const renames: string[] = [];
  const real = (p: string): string | null => {
    const e = tree.get(p);
    if (e === undefined) return null;
    return e.link !== undefined ? real(e.link) : p;
  };
  return {
    tree,
    renames,
    isDir: (p) => {
      const r = real(p);
      return r !== null && tree.get(r)?.isDir === true;
    },
    lstat: (p) => {
      const e = tree.get(p);
      return e === undefined ? null : { isDir: e.isDir === true, isSymlink: e.link !== undefined, size: e.size ?? 0, mtimeMs: e.mtimeMs ?? NOW };
    },
    listDir: (p) => {
      if (opts.refuse?.includes(p) === true) return null;
      if (tree.get(p)?.isDir !== true) return null;
      return [...tree.keys()].filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes("/")).map((k) => k.slice(p.length + 1));
    },
    realpath: (p) => real(p),
    rename: (from, to) => {
      renames.push(`${from} -> ${to}`);
      for (const k of [...tree.keys()]) {
        if (k === from || k.startsWith(`${from}/`)) {
          const v = tree.get(k);
          tree.delete(k);
          if (v !== undefined) tree.set(to + k.slice(from.length), v);
        }
      }
    },
  };
}

const SUMMARY = [
  { Type: "Images", TotalCount: "5", Active: "1", Size: "6.2GB", Reclaimable: "5.1GB (82%)" },
  { Type: "Containers", TotalCount: "3", Active: "1", Size: "120MB", Reclaimable: "100MB (83%)" },
  { Type: "Local Volumes", TotalCount: "2", Active: "1", Size: "800MB", Reclaimable: "300MB (37%)" },
  { Type: "Build Cache", TotalCount: "40", Active: "0", Size: "21.5GB", Reclaimable: "21.5GB" },
]
  .map((o) => JSON.stringify(o))
  .join("\n");

const VERBOSE = JSON.stringify({
  Images: [
    { ID: "sha256:aaaaaaaaaaaaaaaa", Repository: "<none>", Tag: "<none>", Containers: "0", Size: "1.5GB", UniqueSize: "1.5GB" },
    { ID: "sha256:bbbbbbbbbbbbbbbb", Repository: "postgres", Tag: "16", Containers: "1", Size: "400MB", UniqueSize: "400MB" },
    { ID: "sha256:cccccccccccccccc", Repository: "node", Tag: "22", Containers: "0", Size: "1.1GB", UniqueSize: "1GB" },
  ],
  Containers: [
    { ID: "c1", Names: "db", Image: "postgres:16", State: "running", Size: "20MB" },
    { ID: "c2", Names: "old-build", Image: "node:22", State: "exited", Size: "100MB" },
  ],
  Volumes: [
    { Name: "pgdata", Links: "1", Size: "500MB" },
    { Name: "8f3e2a1b", Links: "0", Size: "300MB" },
  ],
  BuildCache: [
    { ID: "x1", InUse: "false", Size: "21.5GB", Shared: "false" },
    { ID: "x2", InUse: "true", Size: "0B", Shared: "false" },
  ],
});

const DOCKER_UP = { [`${DOCKER} system df --format json`]: okR(SUMMARY), [`${DOCKER} system df -v --format json`]: okR(VERBOSE) };

describe("Docker's section (D133)", () => {
  it("reads Docker's decimal sizes, and bytes when a CLI prints them", () => {
    expect(dockerSizeMb("1.5GB")).toBeCloseTo(1430.5, 0);
    expect(dockerSizeMb("0B")).toBe(0);
    expect(dockerSizeMb("12.3kB")).toBeCloseTo(0.0117, 3);
    expect(dockerSizeMb(1024 ** 2)).toBe(1);
    expect(dockerSizeMb("5.1GB (82%)")).toBeCloseTo(4863.7, 0);
    expect(dockerSizeMb("n/a")).toBeNull();
    expect(parseDockerSummary(`${SUMMARY}\nnot json\n`)).toHaveLength(4);
    expect(parseDockerVerbose("[]")).toBeNull();
  });

  it("is absent without the CLI and unavailable when the daemon doesn't answer; it never runs a prune", async () => {
    const absent = await scanDocker({ exec: fakeExec({}).exec, docker: null, now: () => new Date(NOW) });
    expect(absent).toMatchObject({ state: "absent", rows: [], actions: [] });
    expect(absent.note).toContain("isn't installed");
    const { exec, calls } = fakeExec({ [`${DOCKER} system df`]: failR("failed to connect to the docker API at unix:///Users/o/.docker/run/docker.sock; check if the daemon is running") });
    const down = await scanDocker({ exec, docker: DOCKER, now: () => new Date(NOW) });
    expect(down).toMatchObject({ state: "unavailable", rows: [], actions: [] });
    expect(down.note).toContain("daemon didn't answer: failed to connect");
    expect(calls).toEqual([`${DOCKER} system df --format json`]);
  });

  it("splits images into dangling, unused and in use; lists unused volumes; offers the six cleanups with their exact commands", async () => {
    const { exec, calls } = fakeExec(DOCKER_UP);
    const s = await scanDocker({ exec, docker: DOCKER, now: () => new Date(NOW) });
    expect(s.state).toBe("ok");
    expect(calls.every((c) => c.includes(" system df "))).toBe(true);
    const byId = Object.fromEntries(s.rows.map((r) => [r.id, r]));
    expect(s.rows[0]?.id).toBe("build-cache");
    expect(byId["images-dangling"]).toMatchObject({ what: "Dangling images (1)", action: "docker.image-prune-dangling" });
    expect(byId["images-unused"]).toMatchObject({ what: "Unused images (1)", facts: ["node:22"] });
    expect(byId["images-in-use"]).toMatchObject({ action: null, facts: ["postgres:16 (1 container)"] });
    expect(byId["containers-stopped"]?.facts).toEqual(["old-build (node:22, exited)"]);
    expect(byId["volumes-unused"]).toMatchObject({ action: "docker.volume-prune", facts: ["8f3e2a1b (286 MB)"] });
    expect(byId["volumes-in-use"]).toMatchObject({ action: null, facts: ["pgdata"] });
    const actions = Object.fromEntries(s.actions.map((a) => [a.id, a]));
    expect(Object.keys(actions).sort()).toEqual(Object.keys(DOCKER_COMMANDS).sort());
    expect(actions["docker.builder-prune"]).toMatchObject({ command: "docker builder prune -a -f", safety: "safe" });
    expect(actions["docker.image-prune-dangling"]).toMatchObject({ command: "docker image prune -f", safety: "safe" });
    expect(actions["docker.image-prune-unused"]).toMatchObject({ command: "docker image prune -a -f", safety: "caution" });
    expect(actions["docker.container-prune"]).toMatchObject({ command: "docker container prune -f" });
    expect(actions["docker.volume-prune"]).toMatchObject({ command: "docker volume prune -f", safety: "risky", removes: ["8f3e2a1b"] });
    expect(actions["docker.volume-prune"]?.costs).toContain("The data in them");
    expect(actions["docker.system-prune"]).toMatchObject({ command: "docker system prune -a -f" });
    expect(actions["docker.system-prune"]?.costs).toContain("Volumes stay");
  });

  it("offers nothing for a clean Docker, and says when only the summary could be read", () => {
    const empty = dockerSection(parseDockerSummary(JSON.stringify({ Type: "Images", TotalCount: "0", Active: "0", Size: "0B", Reclaimable: "0B" })), { images: [], containers: [], volumes: [], build: [] }, new Date(NOW).toISOString(), 5);
    expect(empty.actions).toEqual([]);
    const partial = dockerSection(parseDockerSummary(SUMMARY), null, new Date(NOW).toISOString(), 5);
    expect(partial.note).toContain("per-item listing");
    expect(partial.actions.map((a) => a.id)).toEqual(["docker.builder-prune", "docker.system-prune"]);
  });
});

describe("Caches and Downloads (D133)", () => {
  const tools = [`/opt/homebrew/bin`];
  const cacheFs = () =>
    fakeFs({
      [`${HOME}/.npm/_cacache`]: { isDir: true },
      [`${HOME}/Library/Developer/Xcode`]: { isDir: true },
      [`${HOME}/Library/Developer/Xcode/DerivedData`]: { isDir: true },
      [`${HOME}/.gradle/caches`]: { isDir: true },
      [TMP]: { isDir: true },
      "/opt/homebrew/bin/npm": { size: 10 },
    });

  it("shows only the caches on this machine, each with its kind, and offers a clean only when its tool is installed", async () => {
    const { exec, calls } = fakeExec({ "/usr/bin/du -sk": (a) => okR(`${a[1]?.endsWith("DerivedData") ? 20 * 1024 * 1024 : 512 * 1024}\t${a[1]}\n`) });
    const s = await scanCaches({ exec, fs: cacheFs(), home: HOME, tmpdir: `${TMP}/`, toolDirs: tools, now: () => new Date(NOW) });
    expect(s.rows.map((r) => r.id)).toEqual(["derived-data", "gradle", "npm", "tmpdir"]);
    expect(s.rows.find((r) => r.id === "tmpdir")).toMatchObject({ kind: "system_temp", action: null, path: TMP });
    expect(s.rows.find((r) => r.id === "gradle")).toMatchObject({ kind: "cache", action: null });
    expect(s.actions.map((a) => [a.id, a.command])).toEqual([
      ["cache.npm", "npm cache clean --force"],
      ["cache.derived-data", `move to Trash: ${HOME}/Library/Developer/Xcode/DerivedData`],
    ]);
    expect(s.total_mb).toBe(20 * 1024 + 3 * 512);
    expect(calls.every((c) => c.startsWith("/usr/bin/du -sk "))).toBe(true);
    const noTool = await scanCaches({ exec, fs: cacheFs(), home: HOME, tmpdir: TMP, toolDirs: ["/nowhere"], now: () => new Date(NOW) });
    expect(noTool.rows.find((r) => r.id === "npm")?.facts).toContain("npm isn't installed where Studio looks, so no clean is offered.");
    expect(CACHE_DEFS.every((d) => d.clean === null || d.clean.kind === "trash" || d.clean.args.every((x) => !x.includes("/")))).toBe(true);
  });

  it("stops starting new du's at the section's deadline: a folder not reached reads not measured, never 0", async () => {
    let t = NOW;
    const out = await bounded([1, 2, 3], 1, NOW + 10, () => t, async (n) => {
      t += 20;
      return n;
    });
    expect(out).toEqual([1, undefined, undefined]);
  });

  it("lists Downloads' largest entries as your data, each with its own Trash move; links are left out", async () => {
    const fs = fakeFs({
      [`${HOME}/Downloads`]: { isDir: true },
      [`${HOME}/Downloads/big.dmg`]: { size: 3 * 1024 ** 3, mtimeMs: NOW - 40 * 86_400_000 },
      [`${HOME}/Downloads/photos`]: { isDir: true },
      [`${HOME}/Downloads/link`]: { link: "/etc" },
      [`${HOME}/Downloads/.DS_Store`]: { size: 10 },
    });
    const { exec } = fakeExec({ "/usr/bin/du -sk": okR(`2048\tx\n`) });
    const s = await scanDownloads({ exec, fs, home: HOME, tmpdir: TMP, toolDirs: [], now: () => new Date(NOW) });
    expect(s.rows.map((r) => [r.id, r.size_mb, r.kind])).toEqual([
      ["big.dmg", 3072, "user_data"],
      ["photos", 2, "user_data"],
    ]);
    expect(s.rows[0]?.facts[0]).toBe("A file, changed 40 days ago.");
    expect(s.actions[0]).toMatchObject({ id: "downloads.trash:big.dmg", safety: "safe", command: `move to Trash: ${HOME}/Downloads/big.dmg` });
    expect(s.actions[0]?.undo).toContain("Reversible");
    expect(s.note).toContain("1 links or unreadable items are left out.");
  });

  it("says when macOS privacy keeps the kernel out of Downloads, rather than reading it as empty", async () => {
    const s = await scanDownloads({ exec: fakeExec({}).exec, fs: fakeFs({ [`${HOME}/Downloads`]: { isDir: true } }, { refuse: [`${HOME}/Downloads`] }), home: HOME, tmpdir: TMP, toolDirs: [], now: () => new Date(NOW) });
    expect(s).toMatchObject({ state: "unavailable", rows: [] });
    expect(s.note).toContain("macOS privacy");
  });

  it("guards a Trash target: directly in its folder, no link, never a protected root, and a free name in the Trash", () => {
    const fs = fakeFs({
      [`${HOME}/Downloads`]: { isDir: true },
      [`${HOME}/Downloads/a.zip`]: { size: 1 },
      [`${HOME}/Downloads/sub`]: { isDir: true },
      [`${HOME}/Downloads/sub/b.zip`]: { size: 1 },
      [`${HOME}/Downloads/ln`]: { link: `${HOME}/.loomwright-studio` },
      [`${HOME}/Downloads/studio-copy`]: { isDir: true },
      [`${HOME}/.Trash`]: { isDir: true },
      [`${HOME}/.Trash/a.zip`]: { size: 1 },
    });
    const roots = [`${HOME}/.loomwright-studio`, `${HOME}/Downloads/studio-copy`];
    expect(guardTrashTarget(`${HOME}/Downloads/a.zip`, `${HOME}/Downloads`, roots, fs)).toEqual({ ok: true, path: `${HOME}/Downloads/a.zip` });
    expect(guardTrashTarget(`${HOME}/Downloads/sub/b.zip`, `${HOME}/Downloads`, roots, fs)).toMatchObject({ ok: false });
    expect(guardTrashTarget(`${HOME}/Downloads/ln`, `${HOME}/Downloads`, roots, fs)).toMatchObject({ ok: false, why: expect.stringContaining("is a link") });
    expect(guardTrashTarget(`${HOME}/Downloads/studio-copy`, `${HOME}/Downloads`, roots, fs)).toMatchObject({ ok: false, why: expect.stringContaining("never touches") });
    expect(guardTrashTarget(`${HOME}/Downloads/gone`, `${HOME}/Downloads`, roots, fs)).toMatchObject({ ok: false, why: expect.stringContaining("no longer there") });
    expect(guardTrashTarget(`${HOME}/Downloads/..`, `${HOME}/Downloads`, roots, fs)).toMatchObject({ ok: false });
    expect(trashName(`${HOME}/.Trash`, "a.zip", "stamp", fs)).toBe(`${HOME}/.Trash/a.zip stamp`);
    expect(trashName(`${HOME}/.Trash`, "new.zip", "stamp", fs)).toBe(`${HOME}/.Trash/new.zip`);
  });

  it("finds a tool in the usual folders a launchd service's short PATH lacks", () => {
    expect(toolDirs(HOME, "/usr/bin:/bin:relative")).toEqual(expect.arrayContaining(["/usr/bin", "/opt/homebrew/bin", "/usr/local/bin", `${HOME}/.docker/bin`]));
    expect(toolDirs(HOME, "/usr/bin:relative")).not.toContain("relative");
    const fs = fakeFs({ "/usr/local/bin/docker": { link: "/Applications/Docker.app/Contents/Resources/bin/docker" }, "/Applications/Docker.app/Contents/Resources/bin/docker": { size: 1 } });
    expect(findTool("docker", ["/opt/homebrew/bin", "/usr/local/bin"], fs)).toBe("/usr/local/bin/docker");
    expect(findTool("brew", ["/opt/homebrew/bin"], fs)).toBeNull();
  });
});

describe("Worktrees and Loomwright leftovers (D133)", () => {
  const C = "/Users/o/code/studio";
  const LIST = `worktree ${C}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${C}/.claude/worktrees/clean\nHEAD def\nbranch refs/heads/feat/clean\n\nworktree ${C}/.claude/worktrees/dirty\nHEAD 123\nbranch refs/heads/feat/dirty\nlocked\n\nworktree ${C}/.claude/worktrees/gone\nHEAD 456\ndetached\nprunable gitdir file points to non-existent location\n`;

  it("parses git's records and leaves the main checkout out", () => {
    expect(parseWorktreeList(LIST)).toEqual([
      { path: `${C}/.claude/worktrees/clean`, branch: "feat/clean", locked: false, prunable: false },
      { path: `${C}/.claude/worktrees/dirty`, branch: "feat/dirty", locked: true, prunable: false },
      { path: `${C}/.claude/worktrees/gone`, branch: null, locked: false, prunable: true },
    ]);
  });

  it("names why each worktree is or isn't safe: a live process, uncommitted files, unpushed commits, a lock; report only", async () => {
    const { exec } = fakeExec({
      [`/usr/bin/git -C ${C} worktree list --porcelain`]: okR(LIST),
      "/usr/sbin/lsof -d cwd -Fn": okR(`p4242\nfcwd\nn${C}/.claude/worktrees/dirty/app\np1\nfcwd\nn/\n`),
      "/usr/bin/du -sk": (a) => okR(`${1024 * 900}\t${a[1]}\n`),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean status --porcelain`]: okR(""),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean rev-parse`]: okR("origin/feat/clean\n"),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean rev-list --count @{u}..HEAD`]: okR("0\n"),
      [`/usr/bin/git -C ${C}/.claude/worktrees/dirty status --porcelain`]: okR(" M a.ts\n?? b.ts\n"),
      [`/usr/bin/git -C ${C}/.claude/worktrees/dirty rev-parse`]: failR("fatal: no upstream configured for branch 'feat/dirty'"),
    });
    const s = await scanWorktrees({ exec, git: "/usr/bin/git", checkouts: [C], workspaceIds: { [C]: 7 }, now: () => new Date(NOW) });
    const by = Object.fromEntries(s.rows.map((r) => [r.path, r]));
    expect(s.actions).toEqual([]);
    expect(s.rows.every((r) => r.action === null)).toBe(true);
    expect(by[`${C}/.claude/worktrees/clean`]).toMatchObject({ size_mb: 900, kind: "worktree", link: { href: "#/loomwright/7/cleanup" } });
    expect(by[`${C}/.claude/worktrees/clean`]?.why).toContain("Clean and pushed");
    const dirty = by[`${C}/.claude/worktrees/dirty`]?.why ?? "";
    expect(dirty).toContain("Not safe to remove");
    expect(dirty).toContain("process 4242 runs in it");
    expect(dirty).toContain("2 uncommitted or untracked files");
    expect(dirty).toContain("no upstream");
    expect(dirty).toContain("locked by git");
    expect(by[`${C}/.claude/worktrees/gone`]).toMatchObject({ size_mb: null, why: "Nothing to lose: the folder is already gone." });
  });

  it("where another user runs the sessions, it asks as that user too, and an empty answer is no answer", async () => {
    const list = `worktree ${C}\n\nworktree ${C}/.claude/worktrees/w\nbranch refs/heads/w\n`;
    const scan = async (theirs: string): Promise<string> => {
      const exec: ExecFn = async (file, args, options) => {
        if (file === "/usr/sbin/lsof") return okR(options?.asSessions === true ? theirs : "p1\nfcwd\nn/\n");
        if (args.includes("list")) return okR(list);
        return okR(args.includes("--abbrev-ref") ? "origin/w\n" : args.includes("--count") ? "0\n" : "");
      };
      return (await scanWorktrees({ exec, git: "/usr/bin/git", secondUser: true, checkouts: [C], workspaceIds: {}, now: () => new Date(NOW) })).rows[0]?.why ?? "";
    };
    expect(await scan("p2\nfcwd\nn/\n")).toMatch(/^Clean and pushed/);
    expect(await scan(`p77\nfcwd\nn${C}/.claude/worktrees/w/app\n`)).toContain("in use: process 77 runs in it");
    expect(await scan("")).toContain("in use: unknown");
  });

  it("treats every worktree as possibly in use when the process read fails (fail closed)", async () => {
    const { exec } = fakeExec({
      [`/usr/bin/git -C ${C} worktree list --porcelain`]: okR(`worktree ${C}\n\nworktree ${C}/.claude/worktrees/clean\nbranch refs/heads/x\n`),
      "/usr/bin/du -sk": okR("1024\tx\n"),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean status --porcelain`]: okR(""),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean rev-parse`]: okR("origin/x\n"),
      [`/usr/bin/git -C ${C}/.claude/worktrees/clean rev-list`]: okR("0\n"),
    });
    const s = await scanWorktrees({ exec, git: "/usr/bin/git", checkouts: [C], workspaceIds: {}, now: () => new Date(NOW) });
    expect(s.rows[0]?.why).toContain("in use: unknown");
    expect(s.note).toContain("could not read which processes run where");
  });

  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-disk-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("reads each project's stored janitor report: only the groups that hold disk, with janitor's size, action and reason", () => {
    store.prepare("INSERT INTO saved_workspaces (id, path, added_at, last_used_at) VALUES (3, ?, ?, ?), (4, ?, ?, ?)").run(C, "x", "x", "/Users/o/code/other", "x", "x");
    const body = {
      schema_version: 1,
      groups: [
        { group: "processes", title: "Processes", rows: [{ id: "reg-1", what: "a process", action: "reap", reason: "r" }] },
        { group: "lanes", title: "Lanes", rows: [{ id: "lane-ab12", what: "L3 of run x", owner: "plugin", state: "done", evidence: "lane-status done", action: "lane-remove", reason: "done and pushed", size_mb: 812 }] },
        { group: "storage", title: "Storage", rows: [{ id: "plugv-1", what: "loomwright 18.7.1", action: "none", reason: "a lane recorded it", size_mb: 30 }] },
      ],
    };
    const file = join(tmp, "janitor.json");
    writeFileSync(file, JSON.stringify(body));
    store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, result_path) VALUES (3, 'janitor', 'contract', '18.28.0', ?, ?, 'ok', ?)").run("2026-12-17T08:00:00.000Z", "2026-12-17T08:00:00.000Z", file);
    const s = scanLeftovers({ store, dataDir: store.dataDir, readText: (p) => (p === file ? JSON.stringify(body) : undefined), now: () => new Date(NOW) });
    expect(s.rows.map((r) => [r.id, r.size_mb, r.action, r.link?.href])).toEqual([
      ["3:lane-ab12", 812, null, "#/loomwright/3/cleanup"],
      ["3:plugv-1", 30, null, "#/loomwright/3/cleanup"],
    ]);
    expect(s.rows[0]?.why).toBe("Janitor can lane-remove it: done and pushed");
    expect(s.rows[1]?.why).toBe("Janitor leaves it: a lane recorded it");
    expect(s.rows[0]?.facts[0]).toBe("studio · Lanes · janitor read it 2 h ago");
    expect(s.note).toContain("other: no janitor report yet");
    expect(janitorDiskRows({ nope: 1 })).toBeNull();
  });

  it("shows a machine-wide row once, though every project's janitor reports it (the live case: one scratch root three times)", () => {
    store.prepare("INSERT INTO saved_workspaces (id, path, added_at, last_used_at) VALUES (1, ?, 'x', 'x'), (2, ?, 'x', 'x')").run("/Users/o/code/a", "/Users/o/code/b");
    const body = JSON.stringify({ groups: [{ group: "storage", title: "Storage", rows: [{ id: "scratch-1", what: "Claude scratch space /private/tmp/claude-501", action: "none", reason: "the host's", size_mb: 7000 }] }] });
    for (const id of [1, 2]) store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, result_path) VALUES (?, 'janitor', 'contract', '18.28.0', 'x', '2026-12-17T08:00:00.000Z', 'ok', ?)").run(id, `/r/${id}.json`);
    const s = scanLeftovers({ store, dataDir: store.dataDir, readText: () => body, now: () => new Date(NOW) });
    expect(s.rows).toHaveLength(1);
    expect(s.total_mb).toBe(7000);
    expect(s.rows[0]?.facts).toContain("Also in b's report.");
  });

  it("names a Loomwright wave worktree by its folder and the generic one under it", () => {
    expect(shortName("/private/var/folders/xy/T/automate-wave-r-w5.VYC8Ru/wt")).toBe("automate-wave-r-w5.VYC8Ru/wt");
    expect(shortName("/Users/o/code/studio/.claude/worktrees/disk-detail")).toBe("disk-detail");
  });
});

describe("a cleanup is the owner's card, re-checked before it runs (D133, invariant 3)", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-disk-clean-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  const world = (answers: Parameters<typeof fakeExec>[0] = DOCKER_UP, fsEntries: Parameters<typeof fakeFs>[0] = {}) => {
    const x = fakeExec(answers);
    const fs = fakeFs({ [`${HOME}/Downloads`]: { isDir: true }, [`${HOME}/.Trash`]: { isDir: true }, ...fsEntries });
    const ctx: CleanContext = { exec: x.exec, fs, home: HOME, tmpdir: TMP, toolDirs: ["/opt/homebrew/bin"], docker: DOCKER, protectedRoots: [store.dataDir, `${HOME}/.loomwright-studio`, `${HOME}/studio-work`], trash: `${HOME}/.Trash`, downloads: `${HOME}/Downloads`, now: () => new Date(NOW) };
    return { ...x, fs, ctx };
  };
  const decide = (id: number, decision: "once" | "deny" | "always") => decideApproval(store, { id, decision, by: "owner" }, new Date(NOW));
  const pruned = (calls: string[]) => calls.filter((c) => c.includes(" prune"));

  it("holds one card with the command, what it removes, its size, cost and undo; dedupes; runs nothing until the yes", async () => {
    const w = world();
    const first = await requestClean(store, "docker.image-prune-dangling", w.ctx);
    expect(first).toMatchObject({ ok: true, deduped: false });
    const id = first.ok ? first.approval_id : 0;
    const card = getApproval(store, id);
    expect(card).toMatchObject({ status: "pending", requesting_session: null, action: "Remove dangling images" });
    expect(JSON.parse(card?.payload_json ?? "{}")).toMatchObject({ source: "disk-clean", action_id: "docker.image-prune-dangling", command: "docker image prune -f", removes: ["<none> aaaaaaaaaaaa"], safety: "safe" });
    expect(heldChoicesOf(card!)).toEqual([
      { label: "Clean", decision: "once" },
      { label: "Don't clean", decision: "deny" },
    ]);
    expect(await requestClean(store, "docker.image-prune-dangling", w.ctx)).toEqual({ ok: true, approval_id: id, deduped: true });
    const cleaner = new DiskCleaner();
    expect(await cleaner.settle(store, w.ctx)).toEqual([]);
    expect(pruned(w.calls)).toEqual([]);
    expect(recentCleans(store)).toEqual([{ approval_id: id, action_id: "docker.image-prune-dangling", title: "Remove dangling images", status: "pending", outcome: null, text: null }]);
  });

  it("the card's text names the command, every item it removes, the size, the cost, the undo and its D71 no-loss check", async () => {
    const w = world();
    const r = await resolveAction("docker.image-prune-dangling", w.ctx);
    const text = cleanCardDisplay(r.ok ? r.action : (undefined as never));
    expect(text).toContain("Command: docker image prune -f");
    expect(text).toContain("  - <none> aaaaaaaaaaaa");
    expect(text).toContain("Frees: about 1.4 GB");
    expect(text).toContain("Costs: Nothing: no tag points at them.");
    expect(text).toContain("Undo: Can't be undone");
    expect(text).toContain("No-loss check (D71): Nothing unsaved: layers no tag or container points at.");
  });

  it("D71: a Docker prune that can lose work is report only, shown with its command, and refused if asked for", async () => {
    const w = world();
    const section = await scanDocker({ exec: w.ctx.exec, docker: DOCKER, now: () => new Date(NOW) });
    const offered = Object.fromEntries(section.actions.map((a) => [a.id, a.offered]));
    expect(offered).toEqual({ "docker.builder-prune": true, "docker.image-prune-dangling": true, "docker.image-prune-unused": false, "docker.container-prune": false, "docker.volume-prune": false, "docker.system-prune": false });
    for (const id of ["docker.volume-prune", "docker.container-prune", "docker.image-prune-unused", "docker.system-prune"]) {
      const answer = await requestClean(store, id, w.ctx);
      expect(answer).toMatchObject({ ok: false, error: "not_offered", message: expect.stringContaining("Report only (D71)") });
    }
    expect(store.prepare("SELECT COUNT(*) AS n FROM approvals").get()).toEqual({ n: 0 });
  });

  it("on a one-time yes, re-checks and runs exactly the card's command; a deny runs nothing, and Always is refused", async () => {
    const w = world({ ...DOCKER_UP, [`${DOCKER} builder prune -a -f`]: okR("Total reclaimed space: 21.5GB\n") }, { [`${HOME}/Downloads/old.iso`]: { size: 4 * 1024 ** 3 } });
    const yes = await requestClean(store, "docker.builder-prune", w.ctx);
    const no = await requestClean(store, "docker.image-prune-dangling", w.ctx);
    decide(yes.ok ? yes.approval_id : 0, "once");
    decide(no.ok ? no.approval_id : 0, "deny");
    // A kernel-held card never takes Always: the store refuses it (D107), so only once or deny reach the settle.
    const always = await requestClean(store, "downloads.trash:old.iso", w.ctx);
    expect(() => decide(always.ok ? always.approval_id : 0, "always")).toThrow();
    decide(always.ok ? always.approval_id : 0, "deny");
    const cleaner = new DiskCleaner();
    const steps = await cleaner.settle(store, w.ctx);
    await cleaner.idle();
    // The stub's command ends at once, so its own settle may land before settle() returns.
    expect(steps.map((s) => s.outcome)).toEqual(expect.arrayContaining(["denied", "denied", "started"]));
    expect(pruned(w.calls)).toEqual([`${DOCKER} builder prune -a -f`]);
    const records = Object.fromEntries(recentCleans(store).map((r) => [r.action_id, r]));
    expect(records["docker.builder-prune"]).toMatchObject({ outcome: "done", text: "Total reclaimed space: 21.5GB" });
    expect(records["docker.image-prune-dangling"]).toMatchObject({ outcome: "denied" });
    expect(records["downloads.trash:old.iso"]?.text).toContain("You did not approve it");
    expect(await cleaner.settle(store, w.ctx)).toEqual([]);
  });

  it("refuses at run time when the set it would remove grew since the card, or Docker went away", async () => {
    const w = world();
    const r = await requestClean(store, "docker.image-prune-dangling", w.ctx);
    decide(r.ok ? r.approval_id : 0, "once");
    const base = JSON.parse(VERBOSE) as { Images: unknown[] };
    const grown = JSON.stringify({ ...base, Images: [...base.Images, { ID: "sha256:bbbbbbbbbbbbbbbb", Repository: "<none>", Tag: "<none>", Containers: "0", Size: "2GB", UniqueSize: "2GB" }] });
    const later = world({ ...DOCKER_UP, [`${DOCKER} system df -v --format json`]: okR(grown) });
    const cleaner = new DiskCleaner();
    expect((await cleaner.settle(store, later.ctx)).map((s) => s.outcome)).toEqual(["changed"]);
    expect(recentCleans(store)[0]?.text).toContain("would also remove <none> bbbbbbbbbbbb");
    expect(pruned(later.calls)).toEqual([]);

    const r2 = await requestClean(store, "docker.builder-prune", w.ctx);
    decide(r2.ok ? r2.approval_id : 0, "once");
    const down = world({ [`${DOCKER} system df`]: failR("Cannot connect to the Docker daemon") });
    expect((await cleaner.settle(store, down.ctx)).map((s) => s.outcome)).toEqual(["refused"]);
    expect(pruned(down.calls)).toEqual([]);
  });

  it("refuses to ask for an action Docker doesn't offer, an unknown one, or one with Docker absent", async () => {
    const w = world();
    expect(await requestClean(store, "docker.rm-everything", w.ctx)).toMatchObject({ ok: false, error: "not_offered" });
    expect(await requestClean(store, "rm.rf", w.ctx)).toMatchObject({ ok: false, error: "not_offered" });
    const absent = world();
    expect(await requestClean(store, "docker.builder-prune", { ...absent.ctx, docker: null })).toMatchObject({ ok: false, error: "not_offered" });
  });

  it("D71: a cache clean is refused while its tool runs, checked at the ask and again before it runs, and fails closed", async () => {
    const npmFs = { [`${HOME}/.npm/_cacache`]: { isDir: true }, "/opt/homebrew/bin/npm": { size: 10 } };
    let ps = "  101 /sbin/launchd\n";
    const w = world({ "/usr/bin/du -sk": (a) => okR(`1024\t${a[1]}\n`), "/bin/ps": () => okR(ps), "/opt/homebrew/bin/npm cache clean --force": okR("") }, npmFs);
    ps = "  101 /sbin/launchd\n  202 node /opt/homebrew/lib/node_modules/npm/bin/npm-cli.js install\n";
    expect(await requestClean(store, "cache.npm", w.ctx)).toMatchObject({ ok: false, error: "refused", message: "npm cache is in use: npm is running. Close it, then ask again." });
    ps = "  101 /sbin/launchd\n";
    const asked = await requestClean(store, "cache.npm", w.ctx);
    expect(asked).toMatchObject({ ok: true });
    const card = getApproval(store, asked.ok ? asked.approval_id : 0);
    expect(JSON.parse(card?.payload_json ?? "{}").check).toContain("Nothing unsaved: a cache its tool refills.");
    expect(cleanCardDisplay((await resolveAction("cache.npm", w.ctx) as { action: DiskAction }).action)).toContain("No-loss check (D71): Nothing unsaved");
    decide(asked.ok ? asked.approval_id : 0, "once");
    // npm started between the card and the yes: the second check refuses, and nothing runs.
    ps = "  303 npx vitest\n";
    const cleaner = new DiskCleaner();
    expect((await cleaner.settle(store, w.ctx)).map((x) => x.outcome)).toEqual(["refused"]);
    expect(w.calls.some((c) => c.includes("cache clean"))).toBe(false);
    // A process table that can't be read refuses (fails closed).
    ps = "";
    expect(await requestClean(store, "cache.npm", w.ctx)).toMatchObject({ ok: false, error: "refused", message: expect.stringContaining("could not read the process table") });
  });

  it("moves a Downloads item to the Trash only on a yes, and refuses unsafe targets outright", async () => {
    const w = world(
      {},
      {
        [`${HOME}/Downloads/old.iso`]: { size: 4 * 1024 ** 3 },
        [`${HOME}/Downloads/studio`]: { link: `${HOME}/.loomwright-studio` },
        [`${HOME}/.loomwright-studio`]: { isDir: true },
      },
    );
    expect(await requestClean(store, "downloads.trash:../.loomwright-studio", w.ctx)).toMatchObject({ ok: false, error: "refused" });
    expect(await requestClean(store, "downloads.trash:studio", w.ctx)).toMatchObject({ ok: false, error: "refused", message: expect.stringContaining("is a link") });
    expect(await requestClean(store, "downloads.trash:missing", w.ctx)).toMatchObject({ ok: false, error: "refused" });
    const r = await requestClean(store, "downloads.trash:old.iso", w.ctx);
    expect(r).toMatchObject({ ok: true });
    const cleaner = new DiskCleaner();
    await cleaner.settle(store, w.ctx);
    expect(w.fs.renames).toEqual([]);
    decide(r.ok ? r.approval_id : 0, "once");
    const steps = await cleaner.settle(store, w.ctx);
    expect(steps.map((s) => s.outcome)).toEqual(["started", "done"]);
    expect(w.fs.renames).toEqual([`${HOME}/Downloads/old.iso -> ${HOME}/.Trash/old.iso`]);
    expect(recentCleans(store)[0]?.text).toContain("Moved");
  });

  it("refuses a protected Downloads item even when it is a plain folder (Studio's data dir placed there)", async () => {
    const w = world({}, { [`${HOME}/Downloads/data`]: { isDir: true } });
    const r = await requestClean(store, "downloads.trash:data", { ...w.ctx, protectedRoots: [`${HOME}/Downloads/data`] });
    expect(r).toMatchObject({ ok: false, error: "refused", message: expect.stringContaining("never touches") });
  });

  it("settles a clean the kernel started before a restart as interrupted, and never runs it again", async () => {
    const w = world({ ...DOCKER_UP, [`${DOCKER} builder prune -a -f`]: okR("ok") });
    const r = await requestClean(store, "docker.builder-prune", w.ctx);
    const id = r.ok ? r.approval_id : 0;
    decide(id, "once");
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'disk_clean_started', 'kernel', ?)").run(new Date(NOW).toISOString(), JSON.stringify({ approval_id: id, action_id: "docker.builder-prune" }));
    const fresh = new DiskCleaner();
    expect((await fresh.settle(store, w.ctx)).map((s) => s.outcome)).toEqual(["interrupted"]);
    expect(pruned(w.calls)).toEqual([]);
  });
});

describe("the disk part's routes (D133)", () => {
  let tmp: string;
  let store: Store;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "studio-disk-part-"));
    store = new Store({ dataDir: join(tmp, "data") });
  });
  afterEach(() => {
    if (store.isOpen) store.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  const req = (body: unknown, client = "app") => ({ params: {}, query: {}, body, store, now: () => new Date(NOW), caller: { client } }) as unknown as ContributedRouteRequest;
  const route = (part: ReturnType<typeof makeDiskPart>, method: string, path: string) => {
    const r = part.routes.find((x) => x.method === method && x.path === path);
    if (r === undefined) throw new Error(`no ${method} ${path}`);
    return r;
  };

  it("serves at once, measures only the cheap sections by itself, and the rest on the owner's Measure", async () => {
    const { exec, calls } = fakeExec({ ...DOCKER_UP, "/usr/bin/du -sk": okR("1024\tx\n") });
    const fs = fakeFs({ "/usr/local/bin/docker": { size: 1 }, [`${HOME}/.npm/_cacache`]: { isDir: true } });
    const part = makeDiskPart({ exec, fs, home: HOME, tmpdir: TMP, envPath: "/usr/bin" });
    const first = await route(part, "GET", "/health/disk").handler(req(null));
    const body = first.body as { sections: { id: string; state: string }[]; measuring: string[] };
    expect(body.sections.map((s) => [s.id, s.state])).toEqual([
      ["docker", "unmeasured"],
      ["leftovers", "unmeasured"],
      ["worktrees", "unmeasured"],
      ["caches", "unmeasured"],
      ["downloads", "unmeasured"],
    ]);
    expect(body.measuring.sort()).toEqual(["docker", "leftovers"]);
    await new Promise((r) => setTimeout(r, 5));
    const second = (await route(part, "GET", "/health/disk").handler(req(null))).body as { sections: { id: string; state: string }[]; measuring: string[] };
    expect(second.sections.find((s) => s.id === "docker")?.state).toBe("ok");
    expect(second.sections.find((s) => s.id === "caches")?.state).toBe("unmeasured");
    expect(calls.some((c) => c.startsWith("/usr/bin/du"))).toBe(false);
    expect((await route(part, "POST", "/health/disk/measure").handler(req({ section: "bogus" }))).status).toBe(400);
    expect((await route(part, "POST", "/health/disk/measure").handler(req({ section: "caches" }))).body).toEqual({ measuring: true });
    await new Promise((r) => setTimeout(r, 5));
    const third = (await route(part, "GET", "/health/disk").handler(req(null))).body as { sections: { id: string; state: string; rows: unknown[] }[] };
    expect(third.sections.find((s) => s.id === "caches")).toMatchObject({ state: "ok" });
    expect(calls.filter((c) => c.includes("prune"))).toEqual([]);
  });

  it("refuses a clean from a kernel session, a bad body, and an action not offered; holds a card for the owner's ask", async () => {
    const { exec } = fakeExec(DOCKER_UP);
    const fs = fakeFs({ "/usr/local/bin/docker": { size: 1 } });
    const part = makeDiskPart({ exec, fs, home: HOME, tmpdir: TMP, envPath: "/usr/bin" });
    const clean = route(part, "POST", "/health/disk/clean");
    expect((await clean.handler(req({ action: "docker.builder-prune" }, "session"))).status).toBe(403);
    expect((await clean.handler(req({ action: "rm -rf /" }))).status).toBe(400);
    expect((await clean.handler(req({ action: "docker.nope" }))).status).toBe(409);
    const ok = await clean.handler(req({ action: "docker.builder-prune" }));
    expect(ok).toMatchObject({ status: 200, body: { deduped: false } });
    expect(isDiskActionWrite("POST", "/health/disk/clean")).toBe(true);
    expect(isDiskActionWrite("POST", "/health/disk/measure")).toBe(false);
    expect(sectionOfAction("downloads.trash:x")).toBe("downloads");
    expect(STALE_NOTE).toContain("measure again");
  });
});
