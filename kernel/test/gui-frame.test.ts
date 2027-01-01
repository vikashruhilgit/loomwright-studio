// D338: is Frame here, and the owner's install. The real commands never run: each test gives its own runner.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { readFrameInstall } from "../src/gui/frame-install.js";
import { FRAME_COMMANDS, createFrameRoutes } from "../src/gui/frame.js";
import type { FrameView } from "../src/gui/frame.js";
import { startPluginUpdate } from "../src/loomwright/plugin-update.js";
import type { StepRun, UpdateRun } from "../src/loomwright/plugin-update.js";
import { RUNS } from "../src/loomwright/update-state.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
let home: string;
let file: string;
beforeEach(() => {
  env = loopEnv("2027-01-01T10:00:00.000Z");
  home = mkdtempSync(join(tmpdir(), "frame-home-"));
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  file = join(home, ".claude", "plugins", "installed_plugins.json");
});
afterEach(() => {
  env.cleanup();
  rmSync(home, { recursive: true, force: true });
});

const write = (value: unknown): void => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
/** Frame as Claude Code records it, with its program in its folder. */
function installed(version = "0.4.0", program = true): void {
  const installPath = join(home, "frame", version);
  mkdirSync(join(installPath, "bin"), { recursive: true });
  if (program) writeFileSync(join(installPath, "bin", "frame"), "");
  write({ version: 2, plugins: { "frame@atelier": [{ scope: "user", installPath, version }] } });
}

const DONE: StepRun = { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "done" };
let ran: { file: string; args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
function call(method: string, path: string, opts: { client?: "app" | "session"; body?: unknown; engaged?: boolean | (() => boolean); claude?: boolean; runner?: (args: readonly string[]) => Promise<StepRun> } = {}): Promise<ContributedRouteResponse> {
  const routes = createFrameRoutes({
    home,
    env: { PATH: "/opt/tools", ANTHROPIC_API_KEY: "secret", GH_TOKEN: "secret", STUDIO_API_TOKEN: "secret" },
    isExecutable: () => opts.claude !== false,
    runner: (bin, args, o) => {
      ran.push({ file: bin, args, env: o.env });
      return opts.runner?.(args) ?? Promise.resolve(DONE);
    },
  });
  const route = routes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${path}`);
  const req: ContributedRouteRequest = { params: {}, query: {}, body: opts.body, store: env.store, now: env.now, caller: { client: opts.client ?? "app" }, killSwitch: { state: () => ({ engaged: typeof opts.engaged === "function" ? opts.engaged() : opts.engaged === true }) as never } };
  return route.handler(req);
}
const view = async (): Promise<FrameView> => (await call("GET", "/frame")).body as FrameView;
async function ended(): Promise<FrameView> {
  for (let i = 0; i < 200; i++) {
    const v = await view();
    if (v.run !== null && v.run.state !== "running") return v;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("the install never ended");
}
beforeEach(() => {
  ran = [];
});

describe("whether Frame is installed", () => {
  it("is missing with no record, and with a record of other plugins or of one project only", () => {
    expect(readFrameInstall(file).state).toBe("missing");
    write({ plugins: { "loomwright@atelier": [] } });
    expect(readFrameInstall(file).state).toBe("missing");
    write({ plugins: { "frame@atelier": [{ scope: "project", projectPath: "/p", installPath: "/x", version: "1" }] } });
    expect(readFrameInstall(file).state).toBe("missing");
  });

  it("names its version, and says when it is switched off", () => {
    installed();
    expect(readFrameInstall(file)).toEqual({ state: "installed", version: "0.4.0", reason: null });
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "frame@atelier": false } }));
    expect(readFrameInstall(file)).toEqual({ state: "off", version: "0.4.0", reason: null });
  });

  it("never calls it missing when the record can't be understood", () => {
    for (const bad of ["{", "[]", "{}", { plugins: { "frame@atelier": {} } }, { plugins: { "frame@atelier": [{ scope: "user", version: "0.4.0", installPath: "frame" }] } }]) {
      write(bad);
      expect(readFrameInstall(file), JSON.stringify(bad)).toMatchObject({ state: "unreadable", reason: expect.any(String) });
    }
    installed("0.4.0", false);
    expect(readFrameInstall(file).state).toBe("unreadable");
  });
});

describe("POST /frame/install", () => {
  it("runs the two commands the page showed, in order, with no credential, and reads the result from disk", async () => {
    const started = await call("POST", "/frame/install", {
      runner: (args) => {
        if (args.includes("install")) installed();
        return Promise.resolve(DONE);
      },
    });
    expect(started).toMatchObject({ status: 202, body: { run: { state: "running" } } });
    expect(await ended()).toMatchObject({ install: { state: "installed", version: "0.4.0" }, run: { state: "installed", message: null } });
    expect(ran.map((r) => `claude ${r.args.join(" ")}`)).toEqual([...FRAME_COMMANDS]);
    expect(FRAME_COMMANDS).toEqual(["claude plugin marketplace update atelier", "claude plugin install frame@atelier"]);
    for (const r of ran) {
      expect(r.file).toBe("/opt/tools/claude");
      expect(Object.values(r.env)).not.toContain("secret");
    }
    const kinds = env.store.prepare<[], string>("SELECT kind FROM events WHERE kind LIKE 'frame_install%' ORDER BY id").pluck().all();
    expect(kinds).toEqual(["frame_install_started", "frame_install_ended"]);
  });

  it("stops at the first command that fails, and can be pressed again", async () => {
    await call("POST", "/frame/install", { runner: () => Promise.resolve({ ...DONE, exit: 1, output: "no network" }) });
    expect(await ended()).toMatchObject({ run: { state: "failed", message: "claude plugin marketplace update atelier did not work", steps: [{ exit: 1, output: "no network" }] } });
    expect(ran).toHaveLength(1);
    expect((await call("POST", "/frame/install")).status).toBe(202);
    // Both commands "worked" and nothing was installed: said, not called a success.
    expect((await ended()).run).toMatchObject({ state: "failed", message: expect.stringContaining("still isn't") });
  });

  it("refuses a session, a body, a second press, the kill switch, no claude, and a Frame that is there or unreadable", async () => {
    const code = async (opts: Parameters<typeof call>[2]): Promise<unknown> => ((await call("POST", "/frame/install", opts)).body as { error?: string }).error;
    expect(await code({ client: "session" })).toBe("session_refused");
    expect(await code({ body: { plugin: "other" } })).toBe("invalid_body");
    expect(await code({ engaged: true })).toBe("kill_switch_engaged");
    expect(await code({ claude: false })).toBe("claude_not_found");
    write("{");
    expect(await code({})).toBe("plugins_unreadable");
    installed();
    expect(await code({})).toBe("already_installed");
    rmSync(file);
    // And it waits for Loomwright's own update.
    RUNS.set(env.store, { state: "running" } as UpdateRun);
    expect(await code({})).toBe("update_running");
    RUNS.delete(env.store);
    expect(ran).toEqual([]);

    let finish: (r: StepRun) => void = () => undefined;
    const held = () => new Promise<StepRun>((r) => (finish = r));
    expect((await call("POST", "/frame/install", { runner: held })).status).toBe(202);
    expect(await code({})).toBe("install_running");
    // Loomwright's update writes the same record, so it waits.
    expect(startPluginUpdate({ store: env.store, now: env.now, killSwitchEngaged: () => false, workspaces: () => [] } as never)).toMatchObject({ ok: false, error: "update_running" });
    finish({ ...DONE, exit: 1 });
    expect((await ended()).run?.state).toBe("failed");
  });

  it("doesn't go on to install when everything is stopped during the first command", async () => {
    let engaged = false;
    const stops = (): Promise<StepRun> => ((engaged = true), Promise.resolve(DONE));
    expect((await call("POST", "/frame/install", { engaged: () => engaged, runner: stops })).status).toBe(202);
    expect((await ended()).run).toMatchObject({ state: "failed", message: "everything was stopped before it was done", steps: [{ command: FRAME_COMMANDS[0] }] });
    expect(ran).toHaveLength(1);
  });
});
