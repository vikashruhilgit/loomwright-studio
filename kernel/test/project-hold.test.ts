// D259: on a PC a boxed session and unboxed work never share a project. Through the real session manager, with a
// stand-in for the box and for what Linux says is running (`windows/linux/box.mjs` asks the real one).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { recordRunRetired } from "../src/automate/retired-runs.js";
import { linuxFence } from "../src/fence/linux.js";
import { macosFence } from "../src/fence/macos.js";
import { writeFenceSetting } from "../src/fence/setting.js";
import type { Fence } from "../src/fence/types.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { runningPrograms } from "../src/sessions/project-hold.js";
import type { ProjectBox } from "../src/sessions/work-user.js";
import type { RunningFor } from "../src/sessions/project-hold.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const SHELL: ToolPolicy = { allowedTools: ["Read"], allowedBashPrefixes: ["git status"] };
const NO_SHELL: ToolPolicy = { allowedTools: ["Read"], allowedBashPrefixes: [] };

let tmp: string;
let store: Store;
let running: RunningFor[] | "unknown";
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-ph-")));
  store = new Store({ dataDir: join(tmp, "data") });
  running = [];
  mode = "box";
  const git = (cwd: string, ...args: string[]): void => void execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd, stdio: "ignore" });
  for (const d of ["one", "two"]) {
    mkdirSync(join(tmp, d));
    git(join(tmp, d), "init", "-q");
    git(join(tmp, d), "commit", "-q", "--allow-empty", "-m", "one");
  }
  git(join(tmp, "one"), "worktree", "add", "-q", "../lane", "-b", "lane");
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function setup(alone = true, projectBox: ProjectBox | null = box) {
  const fakes = fakeSessions();
  const commands: string[] = [];
  const provider = (id: string) => stubProvider({ id, buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: "sk-ant-made-up" }) });
  const fence: Fence = { ...(alone ? { alone: true as const } : {}), check: () => ({ ok: true }), wrap: (c) => ({ command: "BOX", args: [c.command, ...c.args] }), listen: () => ({ stop: async () => [] }) };
  const manager = new SessionManager(
    { store, authProvider: provider("api-key"), runAuthProvider: provider("run-key"), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, apiPort: () => 4321, ...(projectBox === null ? {} : { projectBox }) },
    {
      ...fakes.deps,
      spawn: (options, hooks) => {
        commands.push(options.command);
        return (fakes.deps.spawn as NonNullable<typeof fakes.deps.spawn>)(options, hooks);
      },
      fence,
      homeDir: join(tmp, "home"),
      runningPrograms: () => {
        if (running === "unknown") throw new Error("no answer");
        return running;
      },
    },
  );
  const crew = (dir: string, policy = SHELL) => manager.startSession(startParams(join(tmp, dir), { agent: "maya", policy }));
  const run = (dir: string) => manager.startSession(startParams(join(tmp, dir), { agent: "lw-manager", policy: SHELL, authUse: "run" }));
  return { manager, crew, run, commands };
}
let mode: "box" | "open";
/** Stands in for the project's box (`fence-project-box.test.ts`). */
const box: ProjectBox = { mode: () => mode, wrap: (c) => (mode === "open" ? undefined : { command: "PROJECT BOX", args: [c.command, ...c.args] }), number: (_, pid) => pid, seen: (place) => place, same: () => true };
const count = (): number => store.prepare<[], number>("SELECT COUNT(*) FROM sessions").pluck().get() as number;
const busy = (who: RegExp) => ({ code: "admission_refused", reason: "project_busy", message: expect.stringMatching(who) as string, retryAt: expect.any(String) as string });

describe("a box and a run in one project", () => {
  it("a run waits for a crew member's session, leaves no row, and starts when that has ended", async () => {
    const t = setup();
    const { id } = await t.crew("one");
    await expect(t.run("one")).rejects.toMatchObject(busy(/^project_busy: Waits for maya \(session 1\) to finish in this project, then starts by itself\./));
    expect(count()).toBe(1);
    await t.manager.stopSession(id);
    await t.run("one");
    expect(count()).toBe(2);
    await t.manager.stopAll();
  });

  it("a crew member waits for a run, also from another worktree or a folder inside", async () => {
    const t = setup();
    await t.run("one");
    mkdirSync(join(tmp, "one", "deep"));
    for (const dir of ["one", "lane", "one/deep"]) await expect(t.crew(dir)).rejects.toMatchObject(busy(/Waits for a Loomwright run or command \(session 1\)/));
    await t.crew("two");
    await t.crew("one", NO_SHELL);
    await t.manager.stopAll();
  });

  it("doesn't hold two of a kind", async () => {
    const t = setup();
    await t.run("one");
    await t.run("lane");
    await t.crew("two");
    await t.crew("two");
    expect(count()).toBe(4);
    await t.manager.stopAll();
  });

  it("counts a session as unboxed when the owner took the box away", async () => {
    const t = setup();
    await t.crew("one");
    writeFenceSetting(store, "off", new Date());
    await t.run("two");
    await t.crew("two");
    await expect(t.crew("one")).rejects.toMatchObject(busy(/maya/));
    await t.manager.stopAll();
  });

  it("holds a start for programs a run left going, and for a box's when a run starts", async () => {
    const t = setup();
    const { id } = await t.run("one");
    await t.manager.stopSession(id);
    running = [{ root: id, kind: "open" }];
    await expect(t.crew("lane")).rejects.toMatchObject(busy(/a program that session 1 started/));
    const crew = await t.crew("two");
    await t.run("one");
    await t.manager.stopSession(crew.id);
    running = [{ root: crew.id, kind: "box" }];
    await expect(t.run("two")).rejects.toMatchObject(busy(/a program that session \d started/));
    running = "unknown";
    await expect(t.run("one")).rejects.toMatchObject(busy(/can't see/));
    await t.manager.stopAll();
  });

  it("holds a crew member until a parallel run is finished or retired, whatever its lanes say", async () => {
    const t = setup();
    const { id } = await t.run("one");
    await t.manager.stopSession(id);
    const one = join(tmp, "one");
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, 'r1', ?, 'lw-manager', '/automate', '2026-12-28T00:00:00Z')").run(one, id);
    await t.manager.stopSession((await t.crew("one")).id);
    mkdirSync(join(one, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(one, ".supervisor", "automate", "r1.md"), "# Automate Run: r1\n");
    await expect(t.crew("lane")).rejects.toMatchObject(busy(/Waits for Loomwright run r1 to finish .* retire it\./));
    symlinkSync(one, join(tmp, "link"));
    recordRunRetired(store, { checkout: join(tmp, "link"), run_id: "r1", items: [] }, "2026-12-28T00:00:00Z");
    await t.crew("one");
    await t.manager.stopAll();
  });

  it("keeps what a run without a box left going a run's, also in a box of its own making", async () => {
    writeFenceSetting(store, "off", new Date());
    const t = setup();
    mode = "open";
    const { id } = await t.run("one");
    await t.manager.stopSession(id);
    running = [{ root: id, kind: "box" }];
    writeFenceSetting(store, "on", new Date());
    await expect(t.crew("one")).rejects.toMatchObject(busy(/a program that session 1 started/));
    mode = "box";
    await t.run("one");
    await t.manager.stopAll();
  });

  it("a session that doesn't exist holds nothing, and one of another project only that project", async () => {
    const t = setup();
    const { id } = await t.run("two");
    await t.manager.stopSession(id);
    running = [{ root: 999_999_999_999_999, kind: "open" }, { root: 0, kind: "open" }, { root: id, kind: "open" }];
    await t.crew("one");
    await expect(t.crew("two")).rejects.toMatchObject(busy(/a program that session 1 started/));
    await t.manager.stopAll();
  });

  it("says why nothing can start by hand now, also for a box that a session left", async () => {
    const t = setup();
    const one = join(tmp, "one");
    expect(t.manager.runWaits(one, true)).toBeUndefined();
    const { id } = await t.crew("one");
    expect(t.manager.runWaits(join(tmp, "lane"))).toMatch(/^Not now: maya \(session 1\) is still at work in this project\. Try again/);
    expect(t.manager.runWaits(join(tmp, "two"), true)).toBeUndefined();
    await t.manager.stopSession(id);
    running = [{ root: id, kind: "box" }];
    expect(t.manager.runWaits(one)).toBeUndefined();
    expect(t.manager.runWaits(one, true)).toMatch(/a program that session 1 started/);
    running = "unknown";
    expect(t.manager.runWaits(one, true)).toMatch(/can't see/);
  });

  it("puts a run in its project's box, starts none without one, and none while older work runs there without", async () => {
    const t = setup();
    await t.run("one");
    expect(t.commands.at(-1)).toBe("PROJECT BOX");
    await t.manager.stopAll();
    mode = "open";
    await expect(t.run("two")).rejects.toMatchObject(busy(/started without a box/));
    writeFenceSetting(store, "off", new Date());
    await t.run("two");
    expect(t.commands.at(-1)).not.toBe("PROJECT BOX");
    await t.manager.stopAll();
    writeFenceSetting(store, "on", new Date());
    await expect(setup(true, null).run("two")).rejects.toMatchObject({ code: "fence_unavailable" });
  });

  it("starts no lane again beside a box", async () => {
    const t = setup();
    const { id } = await t.run("one");
    expect(t.manager.laneCommandEnv(id)).toMatchObject({ PATH: "/usr/bin" });
    await t.manager.stopSession(id);
    await t.crew("lane");
    expect(() => t.manager.laneCommandEnv(id)).toThrow(/Not now: maya/);
    await t.manager.stopAll();
  });

  it("holds nothing where the fence doesn't ask for it, which is a Mac", async () => {
    expect([linuxFence().alone, macosFence().alone]).toEqual([true, undefined]);
    running = "unknown";
    const t = setup(false);
    await t.run("one");
    await t.crew("one");
    expect(count()).toBe(2);
    await t.manager.stopAll();
  });
});

describe("what Linux says is running", () => {
  /** Made-up programs: 1 looks, `out` is its numbering. `mounts`: null when they can't be read. */
  interface Program { readonly ns: string; readonly bwrap?: true; readonly project?: true; readonly mounts?: readonly number[] | null; readonly says?: string }
  const D = "/home/studio/.loomwright-studio";
  const look = (programs: Record<number, Program>, asked: string[] = []) =>
    runningPrograms(D, ((_: string, [, script, , pattern, ...pids]: string[]) => {
      const all = Object.entries<Program>({ 1: { ns: "out" }, ...programs });
      if (script?.includes("mountinfo") === true) {
        return [
          ...all.map(([pid, p]) => `/proc/${pid}/ns/pid:pid:[${p.ns}]`),
          ...all.flatMap(([pid, p]) => (p.bwrap ? [`/proc/${pid}/exe:`] : [])),
          ...all.flatMap(([pid, p]) => (p.mounts === null ? [] : ["/", ...(p.project ? [`${D}/in-project-box`] : []), ...(p.mounts ?? []).map((n) => `${D}/loomwright-state/session-${n}`)].map((m) => `/proc/${pid}/mountinfo: ${m} `))),
          "looked 1",
        ].join("\n");
      }
      asked.push(...pids);
      const said = all.flatMap(([pid, p]) => {
        const vars = [p.says, p.project && p.bwrap ? "STUDIO_PROJECT_BOX=1" : undefined].filter((v) => v !== undefined);
        return pids.includes(pid) ? vars.flatMap((v) => new RegExp(pattern ?? "").exec(v)?.[0] ?? []).map((v) => `/proc/${pid}/environ:${v}`) : [];
      });
      return [...said, "looked 1"].join("\n");
    }) as never);
  const state = (of: string) => `HOST_STATE=${D}/loomwright-state/session-${of}`;

  it("tells a box from what runs without one", () => {
    expect(look({ 10: { ns: "out", says: state("5") }, 11: { ns: "out", says: state("5/lane-r1") }, 20: { ns: "out", bwrap: true, says: state("7") }, 21: { ns: "in", mounts: [7], says: state("7") } })).toEqual([{ kind: "box", root: 7 }, { kind: "open", root: 5 }]);
    expect(look({})).toEqual([]);
  });

  it("a program in a box can't speak for another session, whatever it says of itself, and isn't even asked", () => {
    const asked: string[] = [];
    const box = { 20: { ns: "out", bwrap: true, says: state("7") }, 21: { ns: "in", mounts: [7], says: state("7") } } as const;
    const found = look({ ...box, 22: { ns: "in", mounts: [7], says: state("8") }, 23: { ns: "in", mounts: null, says: state("9/lane-r1") } }, asked);
    expect(found).toEqual([{ kind: "box", root: 7 }]);
    expect(asked).toEqual(["1", "20"]);
  });

  it("a project's box is a run's, known by its own mount, and its newest run stands for it", () => {
    const outer = { ns: "out", bwrap: true, project: true, says: state("5") } as const;
    expect(look({ 20: outer, 21: { ns: "in", project: true, mounts: [4, 5], says: state("9") } })).toEqual([{ kind: "open", root: 5, inProjectBox: true }]);
    expect(look({ 20: outer })).toEqual([{ kind: "open", root: 5, inProjectBox: true }]);
    // One that a command of the kernel left there says nothing for any session.
    expect(look({ 21: { ns: "in", project: true, says: state("9") } })).toEqual([]);
    // What keeps the box is nobody's program.
    expect(look({ 8: { ns: "out" }, 9: { ns: "in" } })).toEqual([]);
  });

  it("a box is seen when nothing in it says so, and when its own process is gone", () => {
    expect(look({ 20: { ns: "out", bwrap: true, says: state("7") }, 21: { ns: "in", mounts: null } })).toEqual([{ kind: "box", root: 7 }]);
    expect(look({ 21: { ns: "in", mounts: [7] } })).toEqual([{ kind: "box", root: 7 }]);
  });

  it("a run's program in a numbering of its own still counts as the run's", () => {
    expect(look({ 30: { ns: "own", says: state("5/lane-r1") } })).toEqual([{ kind: "open", root: 5 }]);
  });

  it("a session's own folder and a lane's inside it count, and nothing longer or elsewhere", () => {
    for (const [of, n] of [["5", 1], ["5/lane-r1", 1], ["x", 0], ["5x", 0], ["5/a/b", 0], ["9".repeat(16), 0]] as const) expect(look({ 10: { ns: "out", says: state(of) } })).toHaveLength(n);
    expect(look({ 10: { ns: "out", says: "HOST_STATE=/x/loomwright-state/session-5" } })).toEqual([]);
  });

  it("is never guessed when Linux doesn't say, or doesn't name the one that looks", () => {
    for (const out of ["", "/proc/1/ns/pid:pid:[out]\n/proc/1/mountinfo: / \n", "looked 1\n", "/proc/1/ns/pid:pid:[out]\nlooked 1\n"]) expect(() => runningPrograms(D, (() => out) as never)).toThrow(/didn't say/);
  });
});
