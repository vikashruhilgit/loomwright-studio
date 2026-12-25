// D143: what this Mac has (`src/detect/`) and `GET /detect`. Every probe is stubbed: never a real shell, CLI, Keychain,
// SDK session or model.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { DETECT_CLIS, DETECT_ENV_NAMES, SHELL_SAFE_CLI_ID, SHELL_SAFE_ENV_NAME, assertShellSafe } from "../src/detect/catalog.js";
import { DETECT_TTL_MS, Detector } from "../src/detect/detector.js";
import type { DetectReading, DetectorView } from "../src/detect/detector.js";
import { mcpServerNames, parseProbe, probeScript, readMachine, versionLine } from "../src/detect/machine.js";
import type { CommandRunner, DetectFs, MachineReading } from "../src/detect/machine.js";
import { ModelCache, modelRowsOf } from "../src/detect/models.js";
import type { ModelRow } from "../src/detect/models.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { detectBody } from "../src/gui/detect.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const HOME = "/Users/owner";

function fakeFs(files: Record<string, string>, present: readonly string[] = []): DetectFs {
  return {
    exists: (p) => p in files || present.includes(p),
    readText: (p) => files[p],
  };
}

interface Call {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

/** A runner that answers by binary path and first argument, and records every call. */
function fakeRunner(answers: Record<string, { code: number | null; stdout?: string; timedOut?: boolean }>, calls: Call[]): CommandRunner {
  return async (file, args, options) => {
    calls.push({ file, args, env: options.env });
    const key = args[0] === "-ilc" ? "shell" : `${file} ${args.join(" ")}`;
    const a = answers[key] ?? { code: 127 };
    return { code: a.code, stdout: a.stdout ?? "", timedOut: a.timedOut ?? false };
  };
}

describe("the login-shell probe", () => {
  it("every name the script holds unquoted is one shell-safe word, over the live catalog; a bad one throws", () => {
    expect(DETECT_CLIS.filter((c) => !SHELL_SAFE_CLI_ID.test(c.id)).map((c) => c.id)).toEqual([]);
    expect(DETECT_ENV_NAMES.filter((n) => !SHELL_SAFE_ENV_NAME.test(n))).toEqual([]);
    for (const bad of ["two words", "x;rm", "$(id)", "a`b`", "", "Upper"]) expect(() => assertShellSafe([bad], []), bad).toThrow(/not one shell-safe word/);
    for (const bad of ["A B", "X;Y", "$HOME", "lower"]) expect(() => assertShellSafe([], [bad]), bad).toThrow(/not one shell-safe word/);
    expect(() => assertShellSafe(["cursor-agent"], ["XAI_API_KEY"])).not.toThrow();
  });

  it("is built from the catalogue's constants only, and sends every env value to /dev/null", () => {
    const script = probeScript();
    for (const c of DETECT_CLIS) expect(script).toContain(c.id);
    for (const n of DETECT_ENV_NAMES) expect(script).toContain(n);
    expect(script).toContain('printenv "$v" >/dev/null');
    expect(script).not.toMatch(/echo "\$\{?\$?v/);
  });

  it("reads only its own marked lines: start-up noise, unknown names and relative paths are ignored", () => {
    const out = [
      "Welcome to zsh!",
      "__LWS_BIN claude /Users/owner/.local/bin/claude",
      "__LWS_BIN grok /Users/owner/.grok/bin/grok",
      "__LWS_BIN evil /tmp/evil",
      "__LWS_BIN gh relative/gh",
      "__LWS_ENV XAI_API_KEY 0",
      "__LWS_ENV AWS_PROFILE 1",
      "__LWS_ENV SECRET_THING 1",
      "__LWS_ENV OPENAI_API_KEY sk-something",
    ].join("\n");
    const probe = parseProbe(out);
    expect([...probe.bins.entries()]).toEqual([
      ["claude", "/Users/owner/.local/bin/claude"],
      ["grok", "/Users/owner/.grok/bin/grok"],
    ]);
    expect([...probe.env.entries()]).toEqual([
      ["XAI_API_KEY", false],
      ["AWS_PROFILE", true],
    ]);
  });

  it("keeps only the version token of the first line, so no product name reaches the app", () => {
    expect(versionLine("\n2.1.333 (Claude Code)\nmore")).toBe("2.1.333");
    expect(versionLine("\u001b[1mgrok 1.0.97 (945b2101f8a1) [stable]\u001b[0m")).toBe("1.0.97");
    expect(versionLine("2026.11.22-e9042b2")).toBe("2026.11.22-e9042b2");
    expect(versionLine("Docker version 29.4.2, build 055a478")).toBe("29.4.2");
    expect(versionLine("v24.11.1")).toBe("v24.11.1");
    expect(versionLine("no version here")).toBeNull();
    expect(versionLine("")).toBeNull();
  });
});

describe("MCP server names", () => {
  it("lists only the names, never commands, URLs or env, including Claude Code's per-project servers", () => {
    const text = JSON.stringify({
      mcpServers: { linear: { url: "https://mcp.linear.app/sse", headers: { Authorization: "Bearer secret" } } },
      projects: { "/repo": { mcpServers: { db: { command: "mysql-mcp", env: { PASSWORD: "hunter2" } } } } },
    });
    const names = mcpServerNames(text, true);
    expect(names).toEqual(["db", "linear"]);
    expect(JSON.stringify(names)).not.toContain("secret");
    expect(JSON.stringify(names)).not.toContain("hunter2");
    expect(mcpServerNames(text, false)).toEqual(["linear"]);
  });

  it("reads nothing from a broken or odd file", () => {
    expect(mcpServerNames("{not json", true)).toEqual([]);
    expect(mcpServerNames(JSON.stringify({ mcpServers: ["a"] }), true)).toEqual([]);
    expect(mcpServerNames(JSON.stringify({ mcpServers: { "bad\nname": {}, ok: {} } }), false)).toEqual(["ok"]);
  });
});

describe("readMachine", () => {
  it("finds CLIs through the login shell, reads versions and logins, and passes no credential to any probe", async () => {
    const calls: Call[] = [];
    const run = fakeRunner(
      {
        shell: { code: 0, stdout: "__LWS_BIN claude /u/.local/bin/claude\n__LWS_BIN gh /opt/homebrew/bin/gh\n__LWS_BIN grok /u/.grok/bin/grok\n__LWS_ENV XAI_API_KEY 0\n__LWS_ENV AWS_PROFILE 1\n" },
        "/u/.local/bin/claude --version": { code: 0, stdout: "2.1.333 (Claude Code)\n" },
        "/u/.local/bin/claude auth status": { code: 0, stdout: JSON.stringify({ loggedIn: true, email: "owner@example.com" }) },
        "/opt/homebrew/bin/gh --version": { code: 0, stdout: "gh version 2.102.0 (2026-09-30)\n" },
        "/opt/homebrew/bin/gh auth status": { code: 1 },
        "/u/.grok/bin/grok --version": { code: 0, stdout: "grok 1.0.97 (945b2101f8a1) [stable]\n" },
      },
      calls,
    );
    const reading = await readMachine({
      run,
      fs: fakeFs({ [`${HOME}/.claude.json`]: JSON.stringify({ mcpServers: { notion: {} } }) }, [`${HOME}/.aws/config`, "/Applications/Linear.app"]),
      home: HOME,
      shell: "/bin/zsh",
      baseEnv: { HOME, PATH: "/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-ant-api03-real", GH_TOKEN: "ghp_x", CLAUDE_CODE_OAUTH_TOKEN: "t" },
      now: () => new Date("2026-12-18T10:00:00.000Z"),
    });
    expect(reading.shell_ok).toBe(true);
    const byId = Object.fromEntries(reading.clis.map((c) => [c.id, c]));
    expect(byId.claude).toMatchObject({ found: true, dir: "/u/.local/bin", version: "2.1.333", login: "logged_in", kind: "anthropic" });
    expect(byId.gh).toMatchObject({ found: true, version: "2.102.0", login: "not_logged_in", kind: "tool" });
    expect(byId.grok).toMatchObject({ found: true, dir: "/u/.grok/bin", login: null, kind: "routed" });
    expect(byId.codex).toMatchObject({ found: false, dir: null, version: null, login: null });
    expect(reading.env.find((e) => e.name === "AWS_PROFILE")?.set).toBe(true);
    expect(reading.env.find((e) => e.name === "XAI_API_KEY")?.set).toBe(false);
    expect(reading.files.find((f) => f.id === "aws-config")?.present).toBe(true);
    expect(reading.mcp_servers.find((s) => s.source === "claude-cli")).toEqual({ source: "claude-cli", name: "Claude command line", found: true, servers: ["notion"] });
    // Invariant 7: nothing the app is sent says "Claude Code".
    expect(JSON.stringify(reading)).not.toContain("Claude Code");
    expect(reading.apps.find((a) => a.id === "linear")?.present).toBe(true);
    // No probe ever got a credential, and gh was never asked for its token.
    for (const call of calls) {
      expect(Object.keys(call.env).filter((k) => /KEY|TOKEN|ANTHROPIC|CLAUDE_CODE/.test(k)), call.file).toEqual([]);
      expect(call.args).not.toContain("token");
    }
    // The answer holds no value it was not meant to: not the login's email, not a key.
    expect(JSON.stringify(reading)).not.toMatch(/owner@example\.com|sk-ant|ghp_/);
  });

  it("reads everything not found and every env name unknown when the shell fails or runs past its limit", async () => {
    const calls: Call[] = [];
    const reading = await readMachine({ run: fakeRunner({ shell: { code: null, timedOut: true } }, calls), fs: fakeFs({}), home: HOME, shell: "/bin/zsh", baseEnv: { HOME } });
    expect(reading.shell_ok).toBe(false);
    expect(reading.clis.every((c) => !c.found)).toBe(true);
    expect(reading.env.every((e) => e.set === null)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("reads every CLI not found when the shell runs past its limit after printing some (a partial read is not trusted)", async () => {
    const calls: Call[] = [];
    const partial = "__LWS_BIN claude /b/claude\n__LWS_BIN gh /b/gh\n";
    for (const shell of [{ code: null, timedOut: true, stdout: partial }, { code: 1, stdout: partial }]) {
      calls.length = 0;
      const reading = await readMachine({ run: fakeRunner({ shell }, calls), fs: fakeFs({}), home: HOME, shell: "/bin/zsh", baseEnv: { HOME } });
      expect(reading.shell_ok).toBe(false);
      expect(reading.clis.filter((c) => c.found).map((c) => c.id)).toEqual([]);
      expect(calls).toHaveLength(1);
    }
  });

  it("reads a claude login it can't parse as unknown", async () => {
    const reading = await readMachine({
      run: fakeRunner({ shell: { code: 0, stdout: "__LWS_BIN claude /b/claude\n" }, "/b/claude auth status": { code: 0, stdout: "not json" } }, []),
      fs: fakeFs({}),
      home: HOME,
      shell: "/bin/zsh",
      baseEnv: { HOME },
    });
    expect(reading.clis.find((c) => c.id === "claude")?.login).toBe("unknown");
  });
});

const row = (value: string): ModelRow => ({ value, resolved: null, display_name: value, description: "", effort: [] });

describe("model rows", () => {
  it("keeps the picker's fields, drops rows without a usable value and duplicates", () => {
    const rows = modelRowsOf([
      { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "Most capable", supportedEffortLevels: ["low", "high", "MAX!"] },
      { value: "opus", displayName: "dup" },
      { value: "", displayName: "empty" },
      { value: "haiku", displayName: "Haiku 4.5" },
      "junk",
    ]);
    expect(rows).toEqual([
      { value: "opus", resolved: "claude-opus-5-5", display_name: "Opus 5.5", description: "Most capable", effort: ["low", "high"] },
      { value: "haiku", resolved: null, display_name: "Haiku 4.5", description: "", effort: [] },
    ]);
    expect(modelRowsOf(undefined)).toEqual([]);
  });

  it("keeps each provider's longest list (probe 23: a read can come back short)", () => {
    const cache = new ModelCache();
    cache.record("cli-login", [row("a"), row("b"), row("c")], "t1");
    cache.record("cli-login", [row("a")], "t2");
    expect(cache.get("cli-login")).toEqual({ read_at: "t1", rows: [row("a"), row("b"), row("c")] });
    cache.record("cli-login", [row("x"), row("y"), row("z")], "t3");
    expect(cache.get("cli-login")?.read_at).toBe("t3");
    cache.record("api-key", [], "t4");
    expect(cache.get("api-key")).toBeUndefined();
  });
});

describe("a model's effort levels (D197)", () => {
  it("answers from the lists read, by value or resolved id, per provider; undefined before any read or for an unlisted model", async () => {
    const detector = new Detector(() => [{ id: "cli-login", ready: () => true, env: () => ({}) }], {
      machine: async () => MACHINE,
      lister: async () => [{ ...row("opus"), resolved: "claude-opus-5-5", effort: ["low", "high"] }, row("haiku")],
    });
    expect(detector.effortLevelsOf("cli-login", "opus")).toBeUndefined();
    await detector.read();
    expect(["opus", "claude-opus-5-5", "haiku", "typed"].map((m) => detector.effortLevelsOf("cli-login", m))).toEqual([["low", "high"], ["low", "high"], [], undefined]);
    expect(detector.effortLevelsOf("api-key", "opus")).toBeUndefined();
  });
});

const MACHINE: MachineReading = { checked_at: "2026-12-18T10:00:00.000Z", shell_ok: true, clis: [], env: [], files: [], mcp_servers: [], apps: [] };

describe("Detector", () => {
  it("reuses a reading for ten minutes, reads again when forced or older, and shares one read between callers", async () => {
    let t = Date.parse("2026-12-18T10:00:00.000Z");
    let machineReads = 0;
    const detector = new Detector(() => [], {
      machine: async () => {
        machineReads += 1;
        return MACHINE;
      },
      now: () => new Date(t),
    });
    await Promise.all([detector.read(), detector.read()]);
    expect(machineReads).toBe(1);
    t += DETECT_TTL_MS - 1;
    await detector.read();
    expect(machineReads).toBe(1);
    await detector.read({ force: true });
    expect(machineReads).toBe(2);
    t += DETECT_TTL_MS;
    await detector.read();
    expect(machineReads).toBe(3);
  });

  it("a forced read during a read in flight answers a probe started after the click, never the earlier read; forced clicks meanwhile share it", async () => {
    // "Check again" pressed while a plain read (another screen's) is still probing: the owner may have just installed
    // or logged in, so the answer must come from a probe that started after the press.
    const started: number[] = [];
    const finish: (() => void)[] = [];
    const detector = new Detector(() => [], {
      machine: () => {
        const n = started.length + 1;
        started.push(n);
        return new Promise<MachineReading>((done) => finish.push(() => done({ ...MACHINE, checked_at: `read-${n}` })));
      },
    });
    const plain = detector.read();
    const forced = detector.read({ force: true });
    const forcedToo = detector.read({ force: true });
    const shared = detector.read();
    expect(started).toEqual([1]);
    finish[0]?.();
    expect((await plain).machine.checked_at).toBe("read-1");
    expect((await shared).machine.checked_at).toBe("read-1");
    await new Promise((r) => setTimeout(r, 0));
    expect(started).toEqual([1, 2]);
    finish[1]?.();
    expect((await forced).machine.checked_at).toBe("read-2");
    expect((await forcedToo).machine.checked_at).toBe("read-2");
    expect(started).toEqual([1, 2]);
    // A failed read in flight does not fail the forced read queued behind it.
    const failing = new Detector(() => [], {
      machine: (() => {
        let n = 0;
        return async () => {
          n += 1;
          if (n === 1) throw new Error("probe failed");
          return { ...MACHINE, checked_at: `read-${n}` };
        };
      })(),
    });
    const first = failing.read();
    const again = failing.read({ force: true });
    await expect(first).rejects.toThrow("probe failed");
    expect((await again).machine.checked_at).toBe("read-2");
  });

  it("lists models only for a ready provider, keeps an earlier list when a read fails, and never throws", async () => {
    let fail = false;
    const envs: Record<string, string>[] = [];
    const detector = new Detector(
      () => [
        { id: "cli-login", ready: () => true, env: () => ({ HOME }) },
        { id: "api-key", ready: () => false, env: () => ({ ANTHROPIC_API_KEY: "never" }) },
        { id: "broken", ready: () => { throw new Error("health threw"); }, env: () => ({}) },
      ],
      {
        machine: async () => MACHINE,
        lister: async (env) => {
          envs.push(env);
          if (fail) throw new Error("no start");
          return [row("opus"), row("sonnet")];
        },
        now: () => new Date("2026-12-18T10:00:00.000Z"),
      },
    );
    const first = await detector.read();
    expect(first.models["cli-login"]).toEqual({ status: "ok", read_at: "2026-12-18T10:00:00.000Z", rows: [row("opus"), row("sonnet")] });
    expect(first.models["api-key"]).toEqual({ status: "unavailable", reason: "provider_not_ready", read_at: null, rows: [] });
    expect(first.models.broken).toMatchObject({ status: "unavailable", reason: "provider_not_ready" });
    expect(envs).toEqual([{ HOME }]);
    fail = true;
    const second = await detector.read({ force: true });
    expect(second.models["cli-login"]).toEqual({ status: "unavailable", reason: "list_failed", read_at: "2026-12-18T10:00:00.000Z", rows: [row("opus"), row("sonnet")] });
  });
});

describe("GET /detect", () => {
  const TOKEN = "0123456789abcdef".repeat(4);
  let env: LoopEnv;
  let server: ApiServer;
  const reading: DetectReading = {
    machine: {
      checked_at: "2026-12-18T10:00:00.000Z",
      shell_ok: true,
      clis: [
        { id: "claude", name: "Claude", kind: "anthropic", found: true, dir: "/b", version: "2.1.333", login: "logged_in" },
        { id: "gh", name: "GitHub CLI", kind: "tool", found: true, dir: "/opt/homebrew/bin", version: "gh 2.102.0", login: "logged_in" },
      ],
      env: [{ name: "XAI_API_KEY", set: false }],
      files: [{ id: "aws-config", name: "AWS config", present: true }],
      mcp_servers: [{ source: "cursor", name: "Cursor", found: false, servers: [] }],
      apps: [{ id: "linear", name: "Linear", present: true }],
    },
    models: { "cli-login": { status: "ok", read_at: "2026-12-18T10:00:00.000Z", rows: [row("opus")] } },
  };
  let forced: boolean[] = [];
  const detector: DetectorView = {
    read: async (options) => {
      forced.push(options?.force === true);
      return reading;
    },
  };

  async function start(withDetector: boolean): Promise<void> {
    server = await startApiServer(
      {
        store: env.store,
        sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
        loop: { start: () => {}, stop: async () => {} },
        authProviders: [stubProvider()],
        token: TOKEN,
        routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
        ...(withDetector ? { detector } : {}),
      },
      { now: () => env.now() },
    );
  }

  const call = (method: string, path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, ...headers } });

  beforeEach(() => {
    env = loopEnv("2026-12-18T10:00:00.000Z");
    forced = [];
  });
  afterEach(async () => {
    await server.close();
    env.cleanup();
  });

  it("answers the reading split into AI tools and other tools, and refresh forces a new read", async () => {
    await start(true);
    const res = await call("GET", "/detect");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual(JSON.parse(JSON.stringify(detectBody(reading))));
    expect((body.ai as { id: string }[]).map((c) => c.id)).toEqual(["claude"]);
    expect((body.tools as { id: string }[]).map((c) => c.id)).toEqual(["gh"]);
    expect((await call("POST", "/detect/refresh")).status).toBe(200);
    expect(forced).toEqual([false, true]);
  });

  it("names the auth provider in use, null without an auth control (D143 pickers)", () => {
    expect(detectBody(reading).in_use).toBeNull();
    expect(detectBody(reading, "cli-login").in_use).toBe("cli-login");
  });

  it("refuses a session's Check again: a fresh read is the owner's; a session may still read the cached one (review of #529)", async () => {
    await start(true);
    const refused = await call("POST", "/detect/refresh", { [SESSION_MARKER_HEADER]: "1" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "session_refused" });
    expect((await call("GET", "/detect", { [SESSION_MARKER_HEADER]: "1" })).status).toBe(200);
    expect(forced).toEqual([false]);
  });

  it("refuses detect_unavailable when the composition built no detector", async () => {
    await start(false);
    const res = await call("GET", "/detect");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "detect_unavailable" });
  });
});
