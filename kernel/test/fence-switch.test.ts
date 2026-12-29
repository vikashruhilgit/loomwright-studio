// D235: the owner's switch over a real kernel's API, the `studio fence` verb, and which git folder a workspace is
// believed to have. No fence runs here, so it runs on every system.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fencePart } from "../src/console/fence.js";
import type { CliApiClient } from "../src/features/contribution.js";
import { gitDirsOf } from "../src/fence/git-dirs.js";
import { startKernel } from "../src/kernel.js";
import type { Kernel } from "../src/kernel.js";
import { stubNotifierContributions } from "./notifier-stub.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

let tmp: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-fsw-")));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("which git folder a workspace has", () => {
  const git = (cwd: string, ...args: string[]): void => void execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd, stdio: "ignore" });
  beforeEach(() => {
    mkdirSync(join(tmp, "ws", "deep"), { recursive: true });
    git(join(tmp, "ws"), "init", "-q");
    git(join(tmp, "ws"), "commit", "-q", "--allow-empty", "-m", "one");
    git(join(tmp, "ws"), "worktree", "add", "-q", "../wt", "-b", "other");
  });

  it("is found from a folder inside it, and from a linked worktree", () => {
    const common = join(tmp, "ws", ".git");
    expect(gitDirsOf(join(tmp, "ws", "deep"))).toEqual({ top: join(tmp, "ws"), common });
    expect(gitDirsOf(join(tmp, "wt"))).toEqual({ top: join(tmp, "wt"), common, own: join(common, "worktrees", "wt") });
  });

  it("is not believed from a file that names a repository which doesn't know the folder", () => {
    mkdirSync(join(tmp, "mine"));
    writeFileSync(join(tmp, "mine", ".git"), `gitdir: ${join(tmp, "ws", ".git", "worktrees", "wt")}\n`);
    expect(gitDirsOf(join(tmp, "mine"))).toBeUndefined();
    writeFileSync(join(tmp, "mine", ".git"), `gitdir: ${tmp}\n`);
    expect(gitDirsOf(join(tmp, "mine"))).toBeUndefined();
  });
});

describe("the owner's switch", () => {
  const keychain = new Map<string, string>();
  let kernel: Kernel;
  beforeEach(async () => {
    keychain.clear();
    kernel = await startKernel(
      { dataDir: join(tmp, "data"), env: { PATH: "/usr/bin" }, sessions: { loomwrightPath: makePluginDir(tmp), stopGraceMs: 10 }, contributions: stubNotifierContributions() },
      {
        keychain: { read: (s) => keychain.get(s) },
        keychainWriter: { add: (s, _a, v) => void keychain.set(s, v) },
        sessionDeps: { ...fakeSessions().deps, homeDir: join(tmp, "home") },
        selectAuthProvider: async () => stubProvider(),
        availableProviderIds: async () => ["api-key"],
        loopDeps: { tickMs: 3_600_000 },
      },
    );
  });
  afterEach(() => kernel.stop());

  const call = async (method: string, body?: unknown, headers: Record<string, string> = {}): Promise<[number, unknown]> => {
    const token = [...keychain.values()][0] as string;
    const res = await fetch(`http://127.0.0.1:${kernel.api.port}/fence`, { method, headers: { authorization: `Bearer ${token}`, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return [res.status, await res.json()];
  };

  it("is on, goes off and on for the owner, and a session can't change it", async () => {
    expect(await call("GET")).toEqual([200, { sessions: "on" }]);
    expect(await call("PUT", { sessions: "off" }, { "x-studio-session": "1" })).toMatchObject([403, { error: "session_refused" }]);
    expect(await call("PUT", { sessions: "maybe" })).toMatchObject([400, { error: "invalid_body" }]);
    expect(await call("GET")).toEqual([200, { sessions: "on" }]);
    expect(await call("PUT", { sessions: "off" })).toEqual([200, { sessions: "off" }]);
    expect(await call("PUT", { sessions: "on" })).toEqual([200, { sessions: "on" }]);
  });

  it("has a studio verb", async () => {
    const said = { out: "", err: "" };
    const io = { stdout: { write: (s: string) => void (said.out += s) }, stderr: { write: (s: string) => void (said.err += s) } };
    const client = { request: async (method: string, _path: string, body?: unknown) => { const [status, b] = await call(method, body); return { status, body: b }; } } as unknown as CliApiClient;
    const verb = fencePart.subcommands?.[0];
    if (verb === undefined) throw new Error("no verb");
    expect(await verb.run([], client, io as never)).toBe(0);
    expect(said.out).toMatch(/^on: .*Loomwright runs and other Loomwright commands still can/);
    expect(await verb.run(["off"], client, io as never)).toBe(0);
    expect(said.out).toContain("off: ");
    expect(await verb.run(["sideways"], client, io as never)).toBe(2);
  });
});
