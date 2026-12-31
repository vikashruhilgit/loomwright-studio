// The box of a project (D321), as text and with made-up programs: what it does on a real Linux is tried in CI
// (`windows/linux/box.mjs`, `windows/linux/run.mjs`).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectBoxes, projectTop } from "../src/fence/project-box.js";
import type { ProjectBoxesDeps } from "../src/fence/project-box.js";
import { writeFenceSetting } from "../src/fence/setting.js";
import { laneProcAlive } from "../src/loomwright/lanes.js";
import type { LaneTableRow } from "../src/loomwright/lanes.js";
import type { RunningFor } from "../src/sessions/project-hold.js";
import { execWork, runsOwn, useProjectBox } from "../src/sessions/work-user.js";
import { Store } from "../src/store/index.js";

let root: string;
let store: Store;
const p = (...s: string[]): string => join(root, ...s);
const git = (...args: string[]): void => void execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { stdio: "ignore" });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "project-box-")));
  for (const d of ["home/projects/a", "home/projects/b", "home/.config/git", "home/.claude/plugins"]) mkdirSync(p(d), { recursive: true });
  store = new Store({ dataDir: p("data") });
  for (const d of ["a", "b"]) {
    git("init", "-q", p("home/projects", d));
    git("-C", p("home/projects", d), "commit", "-q", "--allow-empty", "-m", "one");
  }
  for (const d of ["loomwright-state/session-5", "loomwright-state/session-6", "session-github/s5", "lane-notes"]) mkdirSync(p("data", d), { recursive: true });
  writeFileSync(p("home/.claude/.credentials.json"), "{}");
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const A = "home/projects/a";
/** Keepers and their programs, as Linux would say them. */
function boxes(over: ProjectBoxesDeps = {}) {
  const world = { keepers: 0, starts: new Map<number, string>(), numbers: new Map<number, number>([[1, 101], [2, 102]]), running: [] as RunningFor[], looks: 0 };
  const box = projectBoxes(store, {
    homeDir: p("home"),
    keep: () => {
      world.starts.set(++world.keepers + 100, "77");
      return world.keepers + 100;
    },
    startOf: (pid) => world.starts.get(pid),
    bootOf: () => "boot",
    running: () => world.running,
    now: () => 0,
    exec: (() => {
      world.looks += 1;
      return [...[...world.numbers].map(([inside, outside]) => `${outside} ${inside}`), "looked"].join("\n");
    }) as never,
    ...over,
  });
  const args = (cwd: string, more: { env?: NodeJS.ProcessEnv; args?: string[]; session?: boolean; signsIn?: boolean; writes?: string[] } = {}): string[] => {
    const w = box.wrap({ command: "claude", args: more.args ?? [] }, { cwd, env: more.env ?? {}, ...(more.session ? { session: true } : {}), ...(more.signsIn ? { signsIn: true } : {}), ...(more.writes ? { writes: more.writes } : {}) });
    if (w === undefined) throw new Error("no box");
    return w.args;
  };
  return { box, world, args };
}

/** What the last line about `path` itself says. */
function last(args: readonly string[], path: string): string | undefined {
  for (let i = args.indexOf("--") - 1; i > 1; i--) {
    if (args[i] !== path) continue;
    if (args[i - 1] === "--tmpfs") return "empty";
    if (args[i - 2] === "--bind" || args[i - 2] === "--ro-bind") return `${args[i - 2] === "--bind" ? "write" : "read"}${args[i - 1] === path ? "" : " own"}`;
  }
  return undefined;
}

describe("which project a place belongs to", () => {
  const top = (d: string): string | undefined => projectTop(p(d), p("home"), p("data"));
  it("is the main checkout, for a worktree, a lane and a worktree of a lane", () => {
    git("-C", p(A), "worktree", "add", "-q", p("home/projects/a-wt"));
    mkdirSync(p("home/projects/a-lanes/r1"), { recursive: true });
    git("clone", "-q", "--local", p(A), p("home/projects/a-lanes/r1/L1"));
    git("-C", p("home/projects/a-lanes/r1/L1"), "worktree", "add", "-q", p("home/projects/a-lanes/r1/L1-wt"), "-b", "x");
    for (const d of [A, `${A}/.git`, "home/projects/a-wt", "home/projects/a-lanes/r1/L1", "home/projects/a-lanes/r1/L1-wt"]) expect([d, top(d)]).toEqual([d, p(A)]);
  });

  it("isn't changed by what a project holds", () => {
    for (const d of ["x/.git", "x-lanes/r1"]) mkdirSync(p("home/projects/a-lanes/r1/L1", d), { recursive: true });
    expect(top("home/projects/a-lanes/r1/L1/x-lanes/r1")).toBe(p(A));
    // Neither by what a run puts among its lanes, or in its project.
    for (const d of ["a-lanes/.git", "a-lanes/r1/L1/.git", "a/in/.git"]) mkdirSync(p("home/projects", d), { recursive: true });
    for (const d of ["a-lanes/r1/L1", "a-lanes", "a/in"]) expect([d, top(`home/projects/${d}`)]).toEqual([d, p(A)]);
    git("init", "-q", p("home/projects/other-lanes"));
    expect(top("home/projects/other-lanes")).toBe(p("home/projects/other-lanes"));
    // A worktree's file that names a folder which doesn't name it back.
    mkdirSync(p("home/projects/c"));
    writeFileSync(p("home/projects/c/.git"), `gitdir: ${p(A)}/.git/worktrees/none\n`);
    expect(top("home/projects/c")).toBe(p("home/projects/c"));
  });

  it("is none for the home itself", () => {
    expect(top("home")).toBeUndefined();
  });
});

describe("what a program in it gets", () => {
  it("its project, a home of the project's own, and no other project or part of Studio's folder", () => {
    const { args } = boxes();
    const a = args(p(A));
    const how = (d: string): string | undefined => last(a, p(d));
    expect([how("home"), how("data"), how(A), how("home/projects/a-lanes")]).toEqual(["write own", "empty", "write", "write"]);
    expect([how("home/projects/b"), how("data/loomwright-state/session-5"), how("data/session-github/s5"), how("home/.claude/.credentials.json")]).toEqual([undefined, undefined, undefined, undefined]);
    expect([how("home/.config/git"), how("home/.claude/plugins")]).toEqual(["read", "read"]);
    expect(a.slice(0, 5)).toEqual(["in", "101", "--ro-bind", "/", "/"]);
    // A long step outlives the kernel that started it.
    expect(a).not.toContain("--die-with-parent");
    expect(a[a.indexOf("--chdir") + 1]).toBe(p(A));
  });

  it("closes what git runs or obeys later, but a run adds worktrees", () => {
    git("-C", p(A), "worktree", "add", "-q", p("home/projects/a-wt"));
    const { args } = boxes();
    const a = args(p(A));
    for (const f of ["hooks", "modules", "config", "config.worktree", "info/attributes", "objects/info/alternates"]) expect([f, last(a, p(A, ".git", f))]).toEqual([f, "read"]);
    expect(last(a, p(A, ".git/worktrees"))).toBeUndefined();
    expect(last(a, p("home/projects/a-wt"))).toBe("write");
  });

  it("the parts of Studio's folder its start names, and the folders of the project's earlier runs", () => {
    const { args, world } = boxes();
    const env = (n: number): NodeJS.ProcessEnv => ({ LOOMWRIGHT_HOST_STATE: p(`data/loomwright-state/session-${n}`), GH_CONFIG_DIR: p("data/session-github/s5"), ANTHROPIC_API_KEY: "made-up" });
    args(p(A), { env: env(5) });
    const later = args(p(A), { env: env(6), writes: [p("data/run-steps/step-1")] });
    const how = (d: string): string | undefined => last(later, p("data", d));
    expect([how("loomwright-state/session-5"), how("loomwright-state/session-6"), how("session-github/s5"), how("run-steps/step-1")]).toEqual(["write", "write", "read", "write"]);
    expect(last(args(p("home/projects/b")), p("data/loomwright-state/session-5"))).toBeUndefined();
    // One keeper for each project.
    expect(world.keepers).toBe(2);
    // The kernel's folders are never named by a longer or odd path.
    expect(last(args(p("home/projects/b"), { env: { X: `${p("data/loomwright-state")}/../config` } }), p("data/config"))).toBeUndefined();
  });

  it("Claude's own login only for a run that brings no key", () => {
    const { args } = boxes();
    const X = p("data/loomwright-state/session-5");
    const login = (at: Parameters<typeof args>[1]) => last(args(p(A), at), p("home/.claude/.credentials.json"));
    expect(login({ env: { X }, signsIn: true })).toBe("write");
    expect(login({ env: { X, ANTHROPIC_API_KEY: "made-up" }, signsIn: true })).toBeUndefined();
  });

  it("and not for the kernel's own git, gh and scripts there, only for what starts a lane again", async () => {
    const starter = p("as-work");
    writeFileSync(starter, '#!/bin/bash\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    useProjectBox(boxes().box);
    try {
      const env = { PATH: process.env["PATH"], X: p("data/loomwright-state/session-5") };
      const login = async (its: NodeJS.ProcessEnv): Promise<boolean> => (await new Promise<string>((done) => void execWork("git", ["status"], { encoding: "utf8", cwd: p(A), env: its }, (_, out) => done(out), starter))).split("\n").includes(p("home/.claude/.credentials.json"));
      const key = { ...env, ANTHROPIC_API_KEY: "made-up" };
      expect([await login(env), await login(key), await login(runsOwn(key, starter)), await login(runsOwn(env, starter))]).toEqual([false, false, false, true]);
    } finally {
      useProjectBox(undefined);
    }
  });

  it("writes a run session's own number down, and nobody else's", () => {
    const { args } = boxes();
    const env = { X: p("data/loomwright-state/session-5") };
    const command = (a: string[]): string[] => a.slice(a.indexOf("--") + 1);
    expect(command(args(p(A), { env, session: true, args: ["-p"] })).slice(3)).toEqual([join(env.X, "box-numbers"), "claude", "-p"]);
    expect(command(args(p(A), { env })).slice(3)).toEqual(["", "claude"]);
  });

  it("puts real folders where something is mounted, whatever was left in the project's home", () => {
    const { args } = boxes();
    args(p(A));
    const own = p("home/.studio-projects", readdirSync(p("home/.studio-projects"))[0] as string, "home");
    rmSync(join(own, ".config"), { recursive: true });
    symlinkSync(p("home/projects/b"), join(own, ".config"));
    args(p(A));
    expect(lstatSync(join(own, ".config")).isDirectory()).toBe(true);
    expect(existsSync(p("home/projects/b/git"))).toBe(false);
  });

  it("is refused when the lanes' folder is another project or a link", () => {
    const { args } = boxes();
    git("init", "-q", p("home/projects/a-lanes"));
    expect(() => args(p(A))).toThrow(/another project/);
    rmSync(p("home/projects/a-lanes"), { recursive: true });
    symlinkSync(p("home/projects/b"), p("home/projects/a-lanes"));
    expect(() => args(p(A))).toThrow();
  });
});

describe("a place that is only in the box", () => {
  const own = (): string => p("home/.studio-projects", readdirSync(p("home/.studio-projects"))[0] as string);
  it("is the project's: beside it, or among its temporary files", () => {
    const { args, box } = boxes();
    args(p(A));
    mkdirSync(join(own(), "home/projects/a-sub"));
    mkdirSync(join(own(), "home/projects/c-sub"));
    const at = p("home/projects/a-sub");
    expect(box.seen(at, p(A))).toBe(join(own(), "home/projects/a-sub"));
    expect([box.seen(p(A), p(A)), box.seen(at, p("home/projects/b"))]).toEqual([p(A), at]);
    const wrap = (cwd: string, project?: string) => box.wrap({ command: "git", args: [] }, { cwd, env: {}, always: true, ...(project === undefined ? {} : { project }) })?.args ?? [];
    const a = wrap(at, p(A));
    expect([last(a, p(A)), a[a.indexOf("--chdir") + 1]]).toEqual(["write", at]);
    // Only for the project that asks, and only its own.
    expect(() => wrap(at)).toThrow(/no folder/);
    expect(() => wrap(at, p("home/projects/b"))).toThrow(/no folder/);
    expect(() => wrap(p("home/projects/b"), p(A))).toThrow(/isn't in/);
  });
});

describe("no box is only for a command outside every project", () => {
  it("and an error for a folder that isn't there, or that a run can't work in", () => {
    const { box } = boxes();
    const wrap = (cwd: string, always = false) => box.wrap({ command: "git", args: [] }, { cwd, env: {}, always });
    expect(wrap(p("home/.claude/plugins"))).toBeUndefined();
    expect(() => wrap(p("home/projects/none"))).toThrow(/no folder/);
    for (const d of ["home", "data", "."]) expect(() => wrap(p(d), true)).toThrow(/no folder that a run/);
    boxes().args(p(A));
    expect(() => wrap(p("home/.studio-projects"))).toThrow(/no project/);
    // Nor what a run can write in Studio's folder.
    expect(() => wrap(p("data/loomwright-state/session-5"))).toThrow(/no project/);
    // The folder that all projects lie in is none, whoever asks, and leaves no record that would make it one.
    expect(() => wrap(p("home/projects"))).toThrow(/no project/);
    expect(() => wrap(p("home/projects"), true)).toThrow(/other projects/);
    const b = boxes().args(p("home/projects/b"));
    expect([last(b, p("home/projects/b")), last(b, p("home/projects")), last(b, p(A))]).toEqual(["write", "write own", undefined]);
  });

  it("nor when git came to the project after something that still runs there", () => {
    mkdirSync(p("home/projects/new"));
    const t = boxes();
    t.box.wrap({ command: "claude", args: [] }, { cwd: p("home/projects/new"), env: {}, always: true });
    t.world.numbers.set(40, 940);
    git("init", "-q", p("home/projects/new"));
    expect(() => t.args(p("home/projects/new"))).toThrow(/only now/);
    t.world.numbers.delete(40);
    expect(last(t.args(p("home/projects/new")), p("home/projects/new/.git/config"))).toBe("read");
  });
});

describe("what a run leaves in the way", () => {
  it("a worktree among the lanes or in another project isn't mounted by itself", () => {
    mkdirSync(p("home/projects/a-lanes"));
    for (const d of ["a-lanes/w", "b/w", "a/w"]) git("-C", p(A), "worktree", "add", "-q", "-b", d.replace("/", "-"), p("home/projects", d));
    const a = boxes().args(p(A));
    for (const d of ["a-lanes/w", "b/w", "a/w"]) expect([d, last(a, p("home/projects", d))]).toEqual([d, undefined]);
  });

  it("the folders above a mount are mounts too", () => {
    const a = boxes().args(p(A));
    for (const d of ["home/projects", "home/.claude", "home/.config"]) expect([d, last(a, p(d))]).toEqual([d, "write own"]);
    expect(a.lastIndexOf(p("home/projects"))).toBeLessThan(a.lastIndexOf(p(A)));
  });

  it("a pipe in place of a file isn't waited for", () => {
    mkdirSync(p(A, ".git/worktrees/x"), { recursive: true });
    execFileSync("mkfifo", [p(A, ".git/worktrees/x/gitdir")]);
    boxes().args(p(A));
    rmSync(p(A, ".git/config"));
    execFileSync("mkfifo", [p(A, ".git/config")]);
    expect(() => boxes().args(p(A))).toThrow(/ordinary/);
  });
});

describe("the keeper", () => {
  it("is made once, also for the next kernel, and again when it is gone or its number is another's", () => {
    const one = boxes();
    one.args(p(A));
    one.args(p(A));
    expect(one.world.keepers).toBe(1);
    const next = boxes({ startOf: (pid) => (pid === 101 ? "77" : undefined) });
    expect(next.args(p(A))[1]).toBe("101");
    expect(next.world.keepers).toBe(0);
    one.world.starts.set(101, "78");
    expect(one.args(p(A))[1]).toBe("102");
  });

  it("clears the project's temporary files when it is new", () => {
    const t = boxes();
    t.args(p(A));
    const own = p("home/.studio-projects", readdirSync(p("home/.studio-projects"))[0] as string);
    writeFileSync(join(own, "tmp/left"), "");
    writeFileSync(join(own, "home/kept"), "");
    t.args(p(A));
    expect(existsSync(join(own, "tmp/left"))).toBe(true);
    t.world.starts.clear();
    t.args(p(A));
    expect([existsSync(join(own, "tmp/left")), existsSync(join(own, "home/kept"))]).toEqual([false, true]);
  });

  it("a record that can't be read is an error, not a new box", () => {
    const t = boxes();
    t.args(p(A));
    const dir = p("data/project-boxes");
    writeFileSync(join(dir, readdirSync(dir)[0] as string), "{");
    expect(() => boxes().args(p(A))).toThrow();
  });
});

describe("the numbers of its programs", () => {
  it("are the ones outside, unknown when no such program runs, and an error when Linux doesn't say", () => {
    const t = boxes();
    t.args(p(A));
    t.world.numbers.set(40, 940);
    expect([t.box.number(p(A), 40), t.box.number(p(A), 41)]).toEqual([940, undefined]);
    expect(t.world.looks).toBe(1);
    t.world.numbers.delete(40);
    expect(t.box.number(p(A), 40, true)).toBeUndefined();
    t.world.numbers.clear();
    expect(() => t.box.number(p(A), 40, true)).toThrow(/didn't say/);
    t.world.starts.clear();
    expect(t.box.number(p(A), 40, true)).toBeUndefined();
  });
});

describe("a lane", () => {
  const row = (pid: number): LaneTableRow => ({ lane: "L1", path: p(`${A}-lanes/r1/L1`), pid, pid_start: "Thu Dec 31 06:00:00 2026" }) as LaneTableRow;
  it("is found by the number outside, and one that can't be told isn't called gone", () => {
    const t = boxes();
    t.args(p(A));
    t.world.numbers.set(40, 940);
    useProjectBox(t.box);
    try {
      const asked: number[] = [];
      const ps = (pid: number) => (asked.push(pid), { lstart: row(1).pid_start as string, command: `bash automate-lanes.sh _lane-run ${row(1).path} x` });
      expect([laneProcAlive(row(40), ps), laneProcAlive(row(41), ps), asked]).toEqual([true, false, [940]]);
      t.world.numbers.clear();
      const next = boxes({ startOf: () => "77", exec: (() => "") as never });
      useProjectBox(next.box);
      expect(() => laneProcAlive(row(40), ps)).toThrow(/didn't say/);
    } finally {
      useProjectBox(undefined);
    }
  });
});

describe("the owner's switch", () => {
  const off = (): void => void writeFenceSetting(store, "off", new Date());
  it("turned off, leaves what runs in the box there until it has ended", () => {
    const t = boxes();
    t.args(p(A));
    t.world.numbers.set(40, 940);
    off();
    expect(t.box.mode(p(A))).toBe("box");
    t.world.numbers.delete(40);
    expect(t.box.mode(p(A))).toBe("open");
    expect(t.box.wrap({ command: "git", args: [] }, { cwd: p(A), env: {} })).toBeUndefined();
    expect(t.box.number(p(A), 40)).toBe(40);
  });

  it("turned on, waits for what runs without a box, of this project only", () => {
    const t = boxes();
    off();
    expect(t.box.mode(p(A))).toBe("open");
    writeFenceSetting(store, "on", new Date());
    const row = (cwd: string): number => Number(store.prepare("INSERT INTO sessions (agent, cwd, status, started_at) VALUES ('lw-manager', ?, 'completed', '2026-12-31T00:00:00Z')").run(cwd).lastInsertRowid);
    t.world.running = [{ root: row(p(A)), kind: "open" }];
    expect([t.box.mode(p(A)), t.box.mode(p("home/projects/b"))]).toEqual(["open", "box"]);
    t.world.running = [];
    expect(t.box.mode(p(A))).toBe("box");
  });
});
