// D259: on a PC a boxed session and unboxed work never share a project. Through the real session manager, with a
// stand-in for the box and for what Linux says is running (`windows/linux/box.mjs` asks the real one).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { linuxFence } from "../src/fence/linux.js";
import { macosFence } from "../src/fence/macos.js";
import { writeFenceSetting } from "../src/fence/setting.js";
import type { Fence } from "../src/fence/types.js";
import { SessionManager } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { runningPrograms, startWhenFree } from "../src/sessions/project-hold.js";
import type { RunningFor } from "../src/sessions/project-hold.js";
import { AdmissionRefusedError } from "../src/sessions/types.js";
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

function setup(alone = true) {
  const provider = (id: string) => stubProvider({ id, buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: "sk-ant-made-up" }) });
  const fence: Fence = { ...(alone ? { alone: true as const } : {}), check: () => ({ ok: true }), wrap: (c) => ({ command: "BOX", args: [c.command, ...c.args] }), listen: () => ({ stop: async () => [] }) };
  const manager = new SessionManager(
    { store, authProvider: provider("api-key"), runAuthProvider: provider("run-key"), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, apiPort: () => 4321 },
    {
      ...fakeSessions().deps,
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
  return { manager, crew, run };
}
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
    await t.crew("two");
    await t.run("one");
    running = [{ root: id, kind: "box" }];
    await expect(t.run("one")).rejects.toMatchObject(busy(/a program that session 1 started/));
    running = "unknown";
    await expect(t.run("one")).rejects.toMatchObject(busy(/can't see/));
    await t.manager.stopAll();
  });

  it("holds a crew member while one of a run's lanes waits for an answer", async () => {
    const t = setup();
    const { id } = await t.run("one");
    await t.manager.stopSession(id);
    vi.spyOn(await import("../src/loomwright/lanes.js"), "liveLanesOf").mockReturnValue([{ lane: "L1", state: "awaiting_input" }]);
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, 'r1', ?, 'lw-manager', '/automate', '2026-12-28T00:00:00Z')").run(join(tmp, "one"), id);
    await expect(t.crew("one")).rejects.toMatchObject(busy(/Loomwright run r1, which waits for an answer,/));
    vi.restoreAllMocks();
    await t.manager.stopAll();
  });

  it("starts no lane again beside a box", async () => {
    const t = setup();
    const { id } = await t.run("one");
    expect(t.manager.laneCommandEnv(id)).toMatchObject({ PATH: "/usr/bin" });
    await t.manager.stopSession(id);
    await t.crew("lane");
    expect(() => t.manager.laneCommandEnv(id)).toThrow(/Waits for maya/);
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
  const says = (out: string) => () => runningPrograms((() => out) as never);
  it("is read line by line, once each, and never guessed", () => {
    expect(says("open 12\nbox 7\nopen 12\nlooked\n")()).toEqual([{ kind: "open", root: 12 }, { kind: "box", root: 7 }]);
    expect(says("looked\n")()).toEqual([]);
    expect(says("open 12\n")).toThrow(/didn't say/);
    expect(says("")).toThrow(/didn't say/);
  });
});

describe("a start with no queue behind it", () => {
  const wait = new AdmissionRefusedError("project_busy", null, "project_busy: Waits for maya.");
  it("is tried again until the project is free, and tells what it waits for", async () => {
    const start = vi.fn<() => Promise<string>>().mockRejectedValueOnce(wait).mockRejectedValueOnce(wait).mockResolvedValue("up");
    const told: string[] = [];
    expect(await startWhenFree(start, (w) => told.push(w) > 0, 1)).toBe("up");
    expect(new Set(told)).toEqual(new Set(["Waits for maya."]));
  });
  it("ends when nobody wants it any more, also if that changed while it waited, and on any other refusal", async () => {
    let asked = 0;
    const start = vi.fn(() => Promise.reject(wait));
    await expect(startWhenFree(start, () => ++asked === 1, 1)).rejects.toBe(wait);
    expect(start).toHaveBeenCalledTimes(1);
    await expect(startWhenFree(() => Promise.reject(wait), () => false, 1)).rejects.toBe(wait);
    const paused = new AdmissionRefusedError("paused", null, "paused");
    await expect(startWhenFree(() => Promise.reject(paused), () => true, 1)).rejects.toBe(paused);
  });
});
