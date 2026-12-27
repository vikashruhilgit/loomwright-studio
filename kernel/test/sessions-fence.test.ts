// D235 through the real session manager: which sessions get the fence, what they are started with, and what the owner
// is told. The fence itself is a stand-in here; `fence-attacks.test.ts` tries the real one.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stripCredentialEnv } from "../src/auth/credential-env.js";
import { noteFrom, refusalsFrom } from "../src/fence/refusals.js";
import { FENCE_FILE, isFenceWrite, readFenceSetting, writeFenceSetting } from "../src/fence/setting.js";
import type { Fence, FenceCheck, FenceRefusal, FenceScope } from "../src/fence/types.js";
import { SessionManager, spawnInNewProcessGroup } from "../src/sessions/index.js";
import type { SpawnFn, ToolPolicy } from "../src/sessions/index.js";
import { credentialByPipe } from "../src/sessions/credential-pipe.js";
import { canRunCommands } from "../src/sessions/session-fence.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const KEY = "sk-ant-made-up";
const SHELL: ToolPolicy = { allowedTools: ["Read"], allowedBashPrefixes: ["git status"] };
const NO_SHELL: ToolPolicy = { allowedTools: ["Read", "Write"], allowedBashPrefixes: [] };

let tmp: string;
let store: Store;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-sf-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function setup(o: { check?: FenceCheck; refused?: FenceRefusal[]; key?: boolean; noPort?: boolean } = {}) {
  const fakes = fakeSessions();
  const spawned: { command: string; args: readonly string[]; env: Record<string, string | undefined>; credential: string | undefined }[] = [];
  const scopes: FenceScope[] = [];
  const fence: Fence = {
    check: () => o.check ?? { ok: true },
    wrap: (c, scope) => {
      scopes.push(scope);
      return { command: "FENCE", args: [c.command, ...c.args] };
    },
    listen: () => ({ stop: async () => o.refused ?? [] }),
  };
  const spawn: SpawnFn = (options, hooks) => {
    spawned.push({ command: options.command, args: options.args, env: options.env, credential: hooks.credential });
    return (fakes.deps.spawn as SpawnFn)(options, hooks);
  };
  const manager = new SessionManager(
    {
      store,
      authProvider: stubProvider({ buildEnv: (base) => ({ ...stripCredentialEnv(base), ...(o.key === false ? {} : { ANTHROPIC_API_KEY: KEY }) }) }),
      loomwrightPath: makePluginDir(tmp),
      stopGraceMs: 10,
      baseEnv: { PATH: "/usr/bin" },
      apiPort: () => (o.noPort === true ? undefined : 4321),
    },
    { ...fakes.deps, spawn, fence, homeDir: join(tmp, "home") },
  );
  const start = (policy: ToolPolicy) => manager.startSession(startParams(tmp, { policy }));
  return { manager, spawned, scopes, start };
}
const notes = (): { title: string; body: string }[] => store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications WHERE source = 'kernel:fence' ORDER BY id").all();

describe("which sessions get the fence", () => {
  it("goes around a session that can run commands, with only its own folders open and no key in its environment", async () => {
    const t = setup();
    const { id } = await t.start(SHELL);
    const [s] = t.spawned;
    expect(s?.command).toBe("FENCE");
    expect(s?.args[0]).toBe("claude");
    expect(s?.credential).toBe(KEY);
    expect(JSON.stringify(s?.env)).not.toContain(KEY);
    expect(s?.env["CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR"]).toBe("3");
    expect(t.scopes[0]).toMatchObject({ dataDir: store.dataDir, apiPort: 4321, readOnly: [], readWrite: [join(store.dataDir, "loomwright-state", `session-${id}`)] });
    expect(s?.env).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "branch.autoSetupMerge", GIT_CONFIG_VALUE_0: "false" });
    expect(s?.env["TMPDIR"]).toBe(`${t.scopes[0]?.tmpDir}/`);
    await t.manager.stopAll();
  });

  it("leaves a session with no commands unfenced, and still keeps the key out of its environment", async () => {
    const t = setup();
    await t.start(NO_SHELL);
    expect(t.spawned[0]).toMatchObject({ command: "claude", credential: KEY });
    expect(JSON.stringify(t.spawned[0]?.env)).not.toContain(KEY);
    await t.manager.stopAll();
  });

  it("does not start the session when the fence can't hold, and tells the owner why and what to do", async () => {
    const t = setup({ check: { ok: false, reason: "macOS did not hold it" } });
    await expect(t.start(SHELL)).rejects.toMatchObject({ code: "fence_unavailable" });
    expect(t.spawned).toEqual([]);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.body).toMatch(/macOS did not hold it.*Settings, Kernel, Saved keys/s);
    // A session that can't run commands is not held up by it.
    await t.start(NO_SHELL);
    expect(t.spawned).toHaveLength(1);
    await t.manager.stopAll();
  });

  it("does not start one that signs in from the Keychain the fence closes", async () => {
    const t = setup({ key: false });
    await expect(t.start(SHELL)).rejects.toMatchObject({ code: "fence_unavailable" });
    expect(t.spawned).toEqual([]);
  });

  it("does not start one while Studio's port isn't known, so it can't be closed", async () => {
    const t = setup({ noPort: true });
    await expect(t.start(SHELL)).rejects.toMatchObject({ code: "fence_unavailable" });
    expect(t.spawned).toHaveLength(0);
  });

  it("starts without it when the owner turned it off, and writes that down", async () => {
    writeFenceSetting(store, "off", new Date());
    const t = setup({ check: { ok: false, reason: "never asked" } });
    const { id } = await t.start(SHELL);
    expect(t.spawned[0]?.command).toBe("claude");
    expect(events(store, "session_unfenced").map((e) => [e.session_id, e.payload])).toEqual([[id, { reason: "owner_off" }]]);
    await t.manager.stopAll();
  });

  it("tells the owner what was refused, once, after the session", async () => {
    const refused: FenceRefusal[] = [
      { program: "cat", what: "reached for Studio's own files or the Keychain: /x", serious: true, count: 2 },
      { program: "touch", what: "tried to write outside its own folders: /y", serious: false, count: 1 },
    ];
    const t = setup({ refused });
    const { id } = await t.start(SHELL);
    await t.manager.stopAll();
    await new Promise((r) => setTimeout(r, 20));
    expect(events(store, "session_fence_refused").map((e) => [e.session_id, e.payload])).toEqual([[id, { refused }]]);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.body).toContain("cat reached for Studio's own files");
    expect(notes()[0]?.body).not.toContain("touch");
  });

  it("reads a policy the way the gate does", () => {
    expect(canRunCommands(NO_SHELL)).toBe(false);
    for (const p of [SHELL, { allowedTools: ["Bash"], allowedBashPrefixes: [] }, { allowedTools: ["Monitor"], allowedBashPrefixes: [] }, { allowedTools: [], allowedBashPrefixes: [], loomwrightScripts: ["x.sh"] }]) expect(canRunCommands(p)).toBe(true);
  });
});

describe("the key on a pipe", () => {
  it("takes either key out of the environment, and leaves an environment without one alone", () => {
    expect(credentialByPipe({ A: "1", ANTHROPIC_API_KEY: KEY })).toEqual({ env: { A: "1", CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR: "3" }, credential: KEY });
    expect(credentialByPipe({ CLAUDE_CODE_OAUTH_TOKEN: KEY })).toEqual({ env: { CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "3" }, credential: KEY });
    expect(credentialByPipe({ A: "1", B: undefined })).toEqual({ env: { A: "1" }, credential: undefined });
  });

  it("reaches a real child on descriptor 3 and nowhere else", async () => {
    const child = spawnInNewProcessGroup(
      { command: "/bin/sh", args: ["-c", "cat <&3; env | grep -c made-up"], cwd: tmp, env: { PATH: "/usr/bin:/bin" }, signal: new AbortController().signal },
      { credential: KEY },
    );
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    await new Promise((r) => child.on("close", r));
    expect(out).toBe(`${KEY}0\n`);
  });
});

describe("the owner's switch", () => {
  it("is on unless the file plainly says off", () => {
    expect(readFenceSetting(store.dataDir)).toBe("on");
    mkdirSync(join(store.dataDir, "config"), { recursive: true });
    for (const text of ["{", "null", '{"sessions":"no"}', '"off"', '{"sessions":false}']) {
      writeFileSync(join(store.dataDir, FENCE_FILE), text);
      expect(readFenceSetting(store.dataDir)).toBe("on");
    }
  });

  it("records a change and tells the owner when it goes off, once", () => {
    writeFenceSetting(store, "off", new Date());
    writeFenceSetting(store, "off", new Date());
    expect(readFenceSetting(store.dataDir)).toBe("off");
    expect(writeFenceSetting(store, "on", new Date())).toBe("on");
    expect(events(store, "fence_set").map((e) => e.payload)).toEqual([{ sessions: "off" }, { sessions: "on" }]);
    expect(notes()).toHaveLength(1);
  });

  it("knows its own write, so the API can refuse it to a session", () => {
    expect([isFenceWrite("PUT", "/fence"), isFenceWrite("POST", "/fence/"), isFenceWrite("GET", "/fence"), isFenceWrite("PUT", "/fences")]).toEqual([true, true, false, false]);
  });
});

describe("what macOS says, in plain words", () => {
  const line = (message: string, tag = "t-1"): string => JSON.stringify({ eventMessage: `${message}\n${tag}` });
  it("keeps this session's refusals, the serious ones first, and drops routine ones", () => {
    const text = [
      "Filtering the log data using ...",
      line("Sandbox: touch(9) deny(1) file-write-create /Users/x/notes"),
      line("Sandbox: cat(7) deny(1) file-read-data /Users/x/.loomwright-studio/api.json"),
      line("Sandbox: cat(8) deny(1) file-read-data /Users/x/.loomwright-studio/api.json"),
      line("Sandbox: security(5) deny(1) mach-lookup com.apple.SecurityServer"),
      line("Sandbox: osascript(6) deny(1) mach-lookup com.apple.coreservices.appleevents"),
      line("Sandbox: node(6) deny(1) mach-lookup com.apple.coreservices.launchservicesd"),
      line("Sandbox: claude(4) deny(1) mach-lookup com.apple.SecurityServer"),
      line("Sandbox: claude(4) deny(1) file-write-create /Users/x/.claude.json.tmp"),
      line("Sandbox: cat(7) deny(1) file-read-data /Users/x/.loomwright-studio/studio.db", "t-2"),
    ].join("\n");
    expect(refusalsFrom(text, "t-1").map((r) => [r.program, r.serious, r.count])).toEqual([
      ["cat", true, 2],
      ["osascript", true, 1],
      ["touch", false, 1],
      ["security", false, 1],
    ]);
  });

  it("isn't fooled by a name with a line break in it", () => {
    const forged = line("Sandbox: cat(7) deny(1) file-read-data /w/a\nt-2", "t-1");
    expect(refusalsFrom(forged, "t-2")).toEqual([]);
    expect(refusalsFrom(forged, "t-1")).toHaveLength(1);
    expect(refusalsFrom(line("Sandbox: a\nb(7) deny(1) file-read-data /Users/x/.loomwright-studio/api.json"), "t-1").map((r) => [r.program, r.serious])).toEqual([["a?b", true]]);
    // A run is only noted, so a refusal can't be a note, nor a note a refusal.
    expect(refusalsFrom(line("Sandbox: cat(7) allow file-read-data /w/a"), "t-1")).toEqual([]);
    expect(noteFrom(line("Sandbox: cat(7) deny(1) file-read-data /w/a"), "t-")).toBeUndefined();
  });
});
