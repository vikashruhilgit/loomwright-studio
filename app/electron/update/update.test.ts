// The kernel's update on Windows, on any computer: its order with a played kernel, and its scripts with real folders. The
// whole of it runs on GitHub's Windows machine (`scripts/windows-proof/update.mjs`).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { KernelUpdate } from "../../src/api/contract";
import { UPDATE_FILENAME, mayBeAtWork, readSaved } from "./index";
import { BACK, CLEAN, KEEPS_CLAUDE, LINUX_ABOUT, SWAP, cameWith } from "./linux";
import { ASK_EVERY_MS, STARTING_MS, createUpdate } from "./update";
import type { KernelFolder, SavedUpdate, UpdateDeps } from "./update";

const NEW = "b".repeat(64);

/** Everything that was asked for, in order, and a kernel that does as it is told. */
function play(over: { inside?: string; folder?: Partial<KernelFolder>; run?: Partial<UpdateDeps["run"]>; running?: number[]; saved?: SavedUpdate; deps?: Partial<UpdateDeps> } = {}) {
  const did: string[] = [];
  const states: KernelUpdate[] = [];
  let saved = over.saved;
  let kernel: "running" | "stopped" = "stopped";
  let clock = 0;
  const running = over.running ?? [0];
  const note = <T>(what: string, answer: T): T => {
    did.push(what);
    return answer;
  };
  const update = createUpdate({
    offered: NEW,
    folder: { build: async () => over.inside ?? "old", copy: async () => note("copy", "ok" as const), swap: async () => note("swap", true), back: async () => note("back", true), clean: async () => note("clean", true), ...over.folder },
    run: {
      state: () => (kernel === "running" ? { state: "running", port: 1 } : { state: "stopped" }),
      fits: () => true,
      begin: () => {
        did.push("begin");
        kernel = "running";
      },
      stop: async () => {
        did.push("stop");
        kernel = "stopped";
      },
      attempt: async () => {
        kernel = "running";
        return note("attempt", true);
      },
      rest: async (on) => note(`rest ${on}`, on ? (running.length > 1 ? running.shift() : running[0]) : undefined),
      ...over.run,
    },
    running: async () => undefined,
    read: async () => saved,
    write: async (next) => {
      saved = next;
      did.push(`write ${next?.at ?? "nothing"}`);
    },
    sleep: async (ms) => {
      clock += ms;
      states.push(update.state());
    },
    now: () => clock,
    log: () => undefined,
    ...over.deps,
  });
  return { update, did, states, saved: () => saved };
}

describe("the order of an update", () => {
  it("is offered when another kernel came with this Studio, and never starts by itself", async () => {
    const p = play();
    await p.update.begin();
    expect(p.update.state()).toEqual({ state: "offered", fits: true });
    expect(p.did).toEqual(["begin"]);
  });

  it.each([
    ["the same kernel", { inside: NEW }],
    ["Linux doesn't say", { folder: { build: async () => undefined } }],
    ["nothing came with it", { deps: { offered: undefined } }],
  ])("nothing is offered or done when %s", async (_why, over) => {
    const p = play(over);
    await p.update.begin();
    await p.update.start();
    expect(p.update.state()).toEqual({ state: "none" });
    expect(p.did).toEqual(["begin"]);
  });

  it("Linux is asked nothing while the kernel starts", async () => {
    let starting = 3;
    const asked: number[] = [];
    const p = play({ run: { state: () => (starting > 0 ? { state: "starting" } : { state: "running", port: 1 }) }, folder: { build: async () => { asked.push(starting); return "old"; } }, deps: { sleep: async () => void starting-- } });
    await p.update.begin();
    expect(asked).toEqual([0]);
    expect(p.update.state()).toEqual({ state: "offered", fits: true });
  });

  it("copies first, stops nothing while sessions run, then changes the kernel", async () => {
    const p = play({ running: [2, 1, 0] });
    await p.update.begin();
    await p.update.start();
    expect(p.did).toEqual(["begin", "copy", "rest true", "rest true", "rest true", "write changing", "stop", "swap", "attempt", "write nothing", "clean"]);
    expect(p.states).toEqual([{ state: "waiting", running: 2 }, { state: "waiting", running: 1 }]);
    expect(p.update.state()).toEqual({ state: "none" });
  });

  it("the owner can stop waiting: the sessions go on and the old kernel stays", async () => {
    const p = play({ running: [1], deps: { sleep: async () => p.update.stop() } });
    await p.update.begin();
    await p.update.start();
    expect(p.did).toEqual(["begin", "copy", "rest true", "rest true", "rest false", "clean"]);
    expect(p.update.state()).toEqual({ state: "offered", fits: true });
  });

  it.each(["damaged", "no_claude", "failed"] as const)("a file that is %s changes nothing", async (copied) => {
    const p = play({ folder: { copy: async () => copied } });
    await p.update.begin();
    await p.update.start();
    expect(p.did).toEqual(["begin", "clean"]);
    expect(p.update.state()).toEqual({ state: "offered", fits: true, failed: copied === "failed" ? "copy" : copied });
  });

  it.each([
    ["doesn't start", { run: { attempt: async () => false } }],
    ["can't be put in place", { folder: { swap: async () => false } }],
  ])("a new kernel that %s: the old one is put back and started, and the screen says so", async (_why, over) => {
    const p = play(over);
    await p.update.begin();
    await p.update.start();
    expect(p.did.slice(p.did.lastIndexOf("stop"))).toEqual(["stop", "back", "write no_start", "clean", "begin"]);
    expect(p.update.state()).toEqual({ state: "offered", fits: true, failed: "no_start" });
    // It is still said after a new sign-in.
    const later = play({ saved: p.saved() as SavedUpdate });
    await later.update.begin();
    expect(later.update.state()).toEqual({ state: "offered", fits: true, failed: "no_start" });
  });

  it("one that was cut off is put back before any kernel is started", async () => {
    const p = play({ saved: { build: NEW, at: "changing" } });
    await p.update.begin();
    expect(p.did).toEqual(["stop", "back", "write interrupted", "clean", "begin"]);
    expect(p.update.state()).toEqual({ state: "offered", fits: true, failed: "interrupted" });
  });

  it("when even that fails no kernel is started, and it is tried again when asked", async () => {
    let works = false;
    const p = play({ saved: { build: NEW, at: "changing" }, folder: { back: async () => works } });
    await p.update.begin();
    expect(p.did).toEqual(["stop"]);
    expect(p.update.state()).toEqual({ state: "stuck" });
    works = true;
    await p.update.start();
    expect(p.update.state()).toEqual({ state: "offered", fits: true, failed: "interrupted" });
  });

  it("a kernel too old for the question is asked how many sessions it lists; not known is not nothing", async () => {
    const lists = [undefined, 1, 0];
    const p = play({ run: { rest: async () => undefined }, deps: { running: async () => lists.shift() } });
    await p.update.begin();
    await p.update.start();
    expect(p.states).toEqual([{ state: "waiting", running: null }, { state: "waiting", running: 1 }]);
    expect(p.update.state()).toEqual({ state: "none" });
  });

  it("waits for a kernel that is starting, but not for one that never gets there", async () => {
    const p = play({ run: { state: () => ({ state: "starting" }) } });
    await p.update.begin();
    await p.update.start();
    expect(p.states.filter((s) => s.state === "waiting")).toHaveLength(STARTING_MS / ASK_EVERY_MS);
    expect(p.did).toContain("swap");
  });

  it("a kernel that doesn't fit is changed at once, and says so when there is no other", async () => {
    const misfit = { fits: () => false, state: () => ({ state: "starting" }) as const };
    const p = play({ run: misfit });
    await p.update.begin();
    expect(p.update.state()).toEqual({ state: "offered", fits: false });
    await p.update.start();
    expect(p.states).toEqual([]);
    expect(p.did).toContain("swap");
    const none = play({ inside: NEW, run: misfit });
    await none.update.begin();
    expect(none.update.state()).toEqual({ state: "misfit" });
  });

  it("opening Studio in the middle starts no kernel, and a second yes changes nothing", async () => {
    const p = play({ running: [1, 0], deps: { sleep: async () => { await p.update.begin(); await p.update.start(); } } });
    await p.update.begin();
    await p.update.start();
    expect(p.did.filter((d) => d === "begin" || d === "copy")).toEqual(["begin", "copy"]);
  });
});

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "update-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("what came with Studio and what was saved are taken only whole", async () => {
  expect(await cameWith(dir)).toBeUndefined();
  for (const bad of ["{", "null", JSON.stringify({ sha256: "x", build: NEW }), JSON.stringify({ sha256: NEW, build: `${NEW}; rm` })]) {
    writeFileSync(join(dir, LINUX_ABOUT), bad);
    expect(await cameWith(dir)).toBeUndefined();
  }
  writeFileSync(join(dir, LINUX_ABOUT), JSON.stringify({ sha256: NEW, build: NEW }));
  expect(await cameWith(dir)).toEqual({ sha256: NEW, build: NEW });
  const file = join(dir, "update.json");
  expect(await readSaved(file)).toBeUndefined();
  writeFileSync(file, JSON.stringify({ build: NEW, at: "made-up" }));
  expect(await readSaved(file)).toBeUndefined();
  writeFileSync(file, JSON.stringify({ build: NEW, at: "changing" }));
  expect(await readSaved(file)).toEqual({ build: NEW, at: "changing" });
});

// The same scripts, with the folders of a made-up Linux. Windows has no bash of its own to try them with.
describe.skipIf(process.platform === "win32")("the scripts", () => {
  const at = (...path: string[]): string => join(dir, ...path);
  const data = (...path: string[]): string => at("home", ".loomwright-studio", ...path);
  const read = (path: string): string => readFileSync(path, "utf8").trim();
  const run = (script: string): void => {
    const here = script.replaceAll(/(?<![\w-])\/opt\//g, `${dir}/opt/`).replaceAll("/usr/local/bin/claude", at("claude"));
    execFileSync("bash", ["-s"], { input: here, env: { PATH: process.env.PATH, HOME: at("home") }, stdio: ["pipe", "ignore", "ignore"] });
  };
  const kernel = (path: string, name: string): void => {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "build"), name);
    writeFileSync(join(path, "closed"), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
  };
  beforeEach(() => {
    kernel(at("opt", "studio"), "old");
    kernel(at("opt", "studio-update", "opt", "studio"), "new");
    mkdirSync(data(), { recursive: true });
    mkdirSync(at("home", "projects"));
    writeFileSync(data("studio.db"), "before");
    writeFileSync(data("studio.db-wal"), "before");
    writeFileSync(at("home", "projects", "a"), "the owner's");
  });
  const newKernelRan = (): void => {
    writeFileSync(data("studio.db"), "changed by the new one");
    rmSync(data("studio.db-wal"));
    writeFileSync(data("studio.db-shm"), "changed by the new one");
  };

  it("change the kernel, and clean up", () => {
    run(SWAP);
    expect(read(at("opt", "studio", "build"))).toBe("new");
    newKernelRan();
    run(CLEAN);
    expect(readdirSync(at("opt"))).toEqual(["studio"]);
    expect(readdirSync(data()).sort()).toEqual(["studio.db", "studio.db-shm"]);
    expect(read(data("studio.db"))).toBe("changed by the new one");
    expect(read(at("home", "projects", "a"))).toBe("the owner's");
  });

  it("go back to the old kernel and its database, also a second time", () => {
    run(SWAP);
    newKernelRan();
    for (let i = 0; i < 2; i++) {
      run(BACK);
      expect(read(at("opt", "studio", "build"))).toBe("old");
      expect([read(data("studio.db")), read(data("studio.db-wal")), existsSync(data("studio.db-shm"))]).toEqual(["before", "before", false]);
    }
    expect(read(at("home", "projects", "a"))).toBe("the owner's");
  });

  it("go back from between the two moves, and from before the database was copied whole", () => {
    run(SWAP.replace(/^mv .*studio-update.*$/m, "exit 0"));
    expect(existsSync(at("opt", "studio"))).toBe(false);
    run(BACK);
    expect(read(at("opt", "studio", "build"))).toBe("old");

    rmSync(data("before-update"), { recursive: true });
    mkdirSync(data("before-update"));
    writeFileSync(data("before-update", "studio.db"), "hal");
    run(BACK);
    expect(read(data("studio.db"))).toBe("before");
  });

  it("a kernel without the Claude tool doesn't take the place of one that has it", () => {
    const tool = (path: string): void => {
      const folder = join(path, "kernel", "node_modules", "@anthropic-ai", "claude-agent-sdk-linux-x64");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "claude"), "made up");
    };
    run(KEEPS_CLAUDE);
    tool(at("opt", "studio"));
    expect(() => run(KEEPS_CLAUDE)).toThrow();
    tool(at("opt", "studio-update", "opt", "studio"));
    run(KEEPS_CLAUDE);
  });

  it("the claude command goes on pointing into the kernel in use", () => {
    const tool = at("opt", "studio-update", "opt", "studio", "kernel", "node_modules", "@anthropic-ai", "claude-agent-sdk-linux-x64");
    mkdirSync(tool, { recursive: true });
    writeFileSync(join(tool, "claude"), "made up");
    run(SWAP);
    expect(read(at("claude"))).toBe("made up");
  });
});

describe("an update that was cut off", () => {
  it("may still be at work in Linux for five minutes, and only one that was changing the kernel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "update-"));
    expect(await mayBeAtWork(dir, 0)).toBe(false);
    writeFileSync(join(dir, UPDATE_FILENAME), JSON.stringify({ build: "b", at: "changing" }));
    expect(await mayBeAtWork(dir, 299_000)).toBe(true);
    expect(await mayBeAtWork(dir, 300_000)).toBe(false);
    writeFileSync(join(dir, UPDATE_FILENAME), JSON.stringify({ build: "b", at: "interrupted" }));
    expect(await mayBeAtWork(dir, 0)).toBe(false);
    rmSync(dir, { recursive: true });
  });
});
