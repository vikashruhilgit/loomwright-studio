// Unit tests for the session manager. Never the real SDK, a model or a real
// process: `query` and the spawner are fakes, and every process-group call is
// injected (fake pids are above any real pid_max, so even a stray real signal
// could only hit ESRCH).
import { LAST_LINE } from "../src/sessions/prompt.js";
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { HookCallback, HookInput, McpServerConfig, Options, SDKMessage, SDKUserMessage, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProviderError, KeychainError, createApiKeyProvider, stripCredentialEnv } from "../src/auth/index.js";
import type { AuthProvider, BaseEnv } from "../src/auth/index.js";
import { LOOMWRIGHT_CONTRACT_ERROR_REASONS } from "../src/loomwright/index.js";
import {
  DEFAULT_RESUME_PROMPT,
  LeaderProbeError,
  LoomwrightSessionError,
  SessionError,
  SessionManager,
  loomwrightSessionErrorCode,
  readSessionLoomwright,
  resolveSessionLoomwright,
} from "../src/sessions/index.js";
import type {
  AdmissionDecision,
  CancelTimer,
  GroupLeader,
  QueryFn,
  QueryHandle,
  SessionManagerDeps,
  SessionManagerOptions,
  SessionRow,
  SpawnFn,
  SpawnHooks,
  StartSessionParams,
  ToolPolicy,
} from "../src/sessions/index.js";
import { SESSION_CONTEXT_EVENT } from "../src/sessions/context-size.js";
import { hostSwitchCollision } from "../src/sessions/manager.js";
import { boundaryDecision } from "../src/sessions/policy.js";
import type { NeverCategory } from "../src/sessions/policy.js";
import { Store } from "../src/store/index.js";
import { contractFixturePath, fixtureContract, userEntry, writeInstalledPlugins, writeLoomwrightInstall } from "./fixtures/loomwright/helpers.js";

// The gate's boundary call site is observed through a pass-through spy: every test runs the real
// `boundaryDecision` unless it swaps the implementation in (the never-boundary describe only).
vi.mock("../src/sessions/policy.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/sessions/policy.js")>();
  return { ...actual, boundaryDecision: vi.fn(actual.boundaryDecision) };
});
const { boundaryDecision: actualBoundaryDecision } = await vi.importActual<typeof import("../src/sessions/policy.js")>("../src/sessions/policy.js");

const SESSIONS_SRC = fileURLToPath(new URL("../src/sessions/", import.meta.url));
const SECRET = "sk-ant-test-secret-value";
const UUID = "11111111-2222-4333-8444-555555555555";

let tmp: string;
let pluginDir: string;
const stores: Store[] = [];
const streams: FakeStream[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-sessions-"));
  pluginDir = makePluginVersion(join(tmp, "plugin-cache"), "15.115.0");
});

afterEach(() => {
  for (const s of streams.splice(0)) s.end();
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

// ---- fixtures -------------------------------------------------------------

/** A Loomwright install: a manifest and the valid fixture `capabilities.json` (D32: the contract is what the manager checks). */
function makePluginVersion(cacheRoot: string, version: string): string {
  const dir = join(cacheRoot, version);
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), '{"name":"loomwright"}\n');
  copyFileSync(contractFixturePath("valid"), join(dir, "capabilities.json"));
  return dir;
}

/** Session `id`'s host-mode state dir under the test store's data dir. */
function stateDirOf(id: number): string {
  return join(tmp, "data", "loomwright-state", `session-${id}`);
}

function openStore(): Store {
  const store = new Store({ dataDir: join(tmp, "data") });
  stores.push(store);
  return store;
}

function stubProvider(overrides: Partial<AuthProvider> = {}): AuthProvider {
  return {
    id: "stub-provider",
    account: "owner@example.test",
    buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: SECRET }),
    health: () => ({ status: "ok" }),
    ...overrides,
  };
}

class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  exited = false;

  constructor(readonly pid: number) {
    super();
  }

  kill(signal: NodeJS.Signals): boolean {
    this.killed = true;
    this.exit(null, signal);
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }
}

type Item = { message: SDKMessage } | { error: Error };

/** A controllable message stream standing in for the SDK's `Query`. */
class FakeStream implements QueryHandle {
  readonly #queue: Item[] = [];
  readonly #waiters: ((r: IteratorResult<SDKMessage>) => void)[] = [];
  readonly #rejecters: ((e: Error) => void)[] = [];
  #ended = false;
  closeCalls = 0;
  onEnd: () => void = () => {};

  push(message: SDKMessage): void {
    this.#deliver({ message });
  }

  fail(error: Error): void {
    this.#deliver({ error });
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const w of this.#waiters.splice(0)) w({ value: undefined, done: true });
    this.#rejecters.splice(0);
    this.onEnd();
  }

  close(): void {
    this.closeCalls++;
    this.end();
  }

  #deliver(item: Item): void {
    const waiter = this.#waiters.shift();
    const rejecter = this.#rejecters.shift();
    if (waiter === undefined || rejecter === undefined) {
      this.#queue.push(item);
      return;
    }
    if ("message" in item) waiter({ value: item.message, done: false });
    else {
      this.#ended = true;
      rejecter(item.error);
      this.onEnd();
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const item = this.#queue.shift();
        if (item !== undefined) {
          if ("message" in item) return Promise.resolve({ value: item.message, done: false });
          this.#ended = true;
          this.onEnd();
          return Promise.reject(item.error);
        }
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => {
          this.#waiters.push(resolve);
          this.#rejecters.push(reject);
        });
      },
      return: () => {
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

interface QueryCall {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  readonly options: Options;
  readonly stream: FakeStream;
  readonly child: FakeChild;
  /** Every prompt message the fake CLI read, in order. */
  readonly promptMessages: SDKUserMessage[];
  /** Resolves when the input ended (the SDK would then close the CLI's stdin). */
  readonly inputEnded: Promise<void>;
}

const msg = {
  init: (sessionId: string): SDKMessage => ({ type: "system", subtype: "init", session_id: sessionId }) as unknown as SDKMessage,
  assistant: (): SDKMessage =>
    ({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] }, parent_tool_use_id: null }) as unknown as SDKMessage,
  assistantAuthError: (): SDKMessage =>
    ({ type: "assistant", message: { content: [] }, parent_tool_use_id: null, error: "authentication_failed" }) as unknown as SDKMessage,
  success: (): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: "DONE" }) as unknown as SDKMessage,
  errorResult: (errors: string[]): SDKMessage =>
    ({ type: "result", subtype: "error_during_execution", is_error: true, errors }) as unknown as SDKMessage,
  apiRetry401: (attempt = 1): SDKMessage =>
    ({
      type: "system",
      subtype: "api_retry",
      attempt,
      max_retries: 10,
      retry_delay_ms: 500,
      error_status: 401,
      error: "authentication_failed",
    }) as unknown as SDKMessage,
};

interface HarnessOptions {
  readonly options?: Partial<SessionManagerOptions>;
  readonly deps?: Partial<SessionManagerDeps>;
  /** Called synchronously inside each fake `query()`, after the spawn. */
  readonly script?: (call: QueryCall, n: number) => void;
  /** Stderr the fake CLI writes on spawn. */
  readonly stderr?: string;
  readonly store?: Store;
  /** Whether the fake CLI's stream ends when its input ends (default true). */
  readonly endOnInputEnd?: boolean;
}

function harness(h: HarnessOptions = {}) {
  const store = h.store ?? openStore();
  const calls: QueryCall[] = [];
  const children = new Map<number, FakeChild>();
  const spawnCalls: { hooks: SpawnHooks }[] = [];
  const killed: [number, string][] = [];
  const delays: number[] = [];
  let nextPid = 2_000_000_000;

  const spawn: SpawnFn = (_o, hooks) => {
    const child = new FakeChild(nextPid++);
    children.set(child.pid, child);
    spawnCalls.push({ hooks });
    if (h.stderr !== undefined) hooks.stderrTail?.append(h.stderr);
    hooks.onSpawn?.(child.pid);
    return child as unknown as SpawnedProcess;
  };

  const query: QueryFn = ({ prompt, options }) => {
    const stream = new FakeStream();
    streams.push(stream);
    // Like the SDK: the spawn runs synchronously at query() creation (probe 2).
    const spawned = options.spawnClaudeCodeProcess?.({
      command: "claude",
      args: [],
      cwd: options.cwd,
      env: options.env ?? {},
      signal: new AbortController().signal,
    });
    const child = spawned as unknown as FakeChild;
    stream.onEnd = () => child.exit(0, null);
    // Like the SDK + CLI: read the prompt; when the input ends, the CLI
    // finishes and the stream ends after anything already queued.
    const promptMessages: SDKUserMessage[] = [];
    const inputEnded = (async () => {
      for await (const m of prompt) promptMessages.push(m);
    })();
    if (h.endOnInputEnd !== false) void inputEnded.then(() => stream.end());
    const call: QueryCall = { prompt, options, stream, child, promptMessages, inputEnded };
    calls.push(call);
    h.script?.(call, calls.length);
    return stream;
  };

  const killGroup = (pgid: number, signal: NodeJS.Signals): boolean => {
    killed.push([pgid, signal]);
    const child = children.get(pgid);
    if (child === undefined || child.exited) return false;
    child.exit(null, signal);
    return true;
  };

  const manager = new SessionManager(
    {
      store,
      authProvider: stubProvider(),
      loomwrightPath: pluginDir,
      stopGraceMs: 30,
      baseEnv: { PATH: "/usr/bin" },
      ...h.options,
    },
    {
      query,
      spawn,
      killGroup,
      isGroupAlive: () => false,
      readGroupLeader: () => ({ status: "absent" }),
      sleep: async (ms) => {
        delays.push(ms);
      },
      randomUUID: () => UUID,
      ...h.deps,
    },
  );
  return { store, manager, calls, children, spawnCalls, killed, delays };
}

function startParams(overrides: Partial<StartSessionParams> = {}): StartSessionParams {
  return {
    agent: "wright",
    prompt: "Say hi.",
    model: "claude-haiku-4-5",
    permissionMode: "default",
    cwd: tmp,
    policy: { allowedTools: ["Read"], allowedBashPrefixes: ["echo"] },
    ...overrides,
  };
}

function row(store: Store, id: number): SessionRow {
  const r = store.prepare<[number], SessionRow>("SELECT * FROM sessions WHERE id = ?").get(id);
  if (r === undefined) throw new Error(`no session ${id}`);
  return r;
}

interface EventRow {
  kind: string;
  actor: string | null;
  session_id: number | null;
  payload: Record<string, unknown>;
  raw: string;
}

function events(store: Store, kind?: string): EventRow[] {
  const rows = store
    .prepare<[], { kind: string; actor: string | null; session_id: number | null; payload_json: string }>(
      "SELECT kind, actor, session_id, payload_json FROM events ORDER BY id",
    )
    .all();
  return rows
    .filter((r) => kind === undefined || r.kind === kind)
    .map((r) => ({ kind: r.kind, actor: r.actor, session_id: r.session_id, payload: JSON.parse(r.payload_json), raw: r.payload_json }));
}

function sessionCount(store: Store): number {
  return store.prepare<[], number>("SELECT count(*) FROM sessions").pluck().get() ?? 0;
}

function gateOf(call: QueryCall): HookCallback {
  const matcher = call.options.hooks?.PreToolUse?.[0];
  const hook = matcher?.hooks[0];
  if (hook === undefined) throw new Error("no PreToolUse hook");
  return hook;
}

function preToolUse(toolName: string, toolInput: unknown): HookInput {
  return {
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_1",
    session_id: UUID,
    transcript_path: "/dev/null",
    cwd: "/tmp",
  } as unknown as HookInput;
}

async function decide(call: QueryCall, input: HookInput) {
  const out = (await gateOf(call)(input, "toolu_1", { signal: new AbortController().signal })) as {
    hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
  };
  return out.hookSpecificOutput;
}

async function firstPrompt(call: QueryCall): Promise<SDKUserMessage> {
  await vi.waitFor(() => expect(call.promptMessages.length).toBeGreaterThan(0));
  return call.promptMessages[0] as SDKUserMessage;
}

/** Whether the input has ended within `ms`. */
async function inputEndedWithin(call: QueryCall, ms: number): Promise<boolean> {
  return Promise.race([call.inputEnded.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
}

// ---- AC1: isolation options -----------------------------------------------

describe("startSession: query options (AC1)", () => {
  it("passes isolated options, the provider env, explicit model/permissionMode and a streaming prompt", async () => {
    const { manager, calls, store } = harness({
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    expect(calls).toHaveLength(1);
    const { options, prompt } = calls[0] as QueryCall;

    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.disallowedTools).toEqual(["PowerShell"]);
    expect(options.plugins).toEqual([{ type: "local", path: pluginDir }]);
    expect(options.env).toEqual({
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: SECRET,
      LOOMWRIGHT_HOST_MODE: "1",
      LOOMWRIGHT_HOST_STATE_DIR: stateDirOf(handle.id),
      ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
    });
    expect(options.model).toBe("claude-haiku-4-5");
    expect(options.permissionMode).toBe("default");
    expect(options.cwd).toBe(tmp);
    expect(options.includeHookEvents).toBe(true);
    expect(options.sessionId).toBe(UUID);
    expect(options.resume).toBeUndefined();
    expect(options.abortController).toBeInstanceOf(AbortController);
    expect(typeof options.spawnClaudeCodeProcess).toBe("function");
    expect(options.hooks?.PreToolUse).toHaveLength(1);
    expect(options.hooks?.PreToolUse?.[0]?.matcher).toBeUndefined();
    expect(options.hooks?.PreToolUse?.[0]?.hooks).toHaveLength(1);
    expect(Object.keys(options.hooks ?? {})).toEqual(["PreToolUse"]);
    for (const forbidden of ["allowedTools", "canUseTool", "allowDangerouslySkipPermissions"]) {
      expect(options).not.toHaveProperty(forbidden);
    }

    // A streaming async-iterable prompt, never a string.
    expect(typeof prompt).not.toBe("string");
    expect(typeof prompt[Symbol.asyncIterator]).toBe("function");
    expect(await firstPrompt(calls[0] as QueryCall)).toEqual({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "Say hi." }, { type: "text", text: LAST_LINE }] },
      parent_tool_use_id: null,
      // D94: the prompt carries the uuid the CLI names on the result that answers it (this stub's randomUUID is fixed).
      uuid: UUID,
    });

    expect(await handle.done).toBe("completed");
    const r = row(store, handle.id);
    expect(r).toMatchObject({
      agent: "wright",
      status: "completed",
      model: "claude-haiku-4-5",
      auth_account: "owner@example.test",
      sdk_session_id: UUID,
      loomwright_path: pluginDir,
    });
    expect(r.started_at).not.toBeNull();
    expect(r.ended_at).not.toBeNull();
    expect(events(store, "session_status").map((e) => [e.payload.from, e.payload.to])).toEqual([
      [null, "starting"],
      ["starting", "running"],
      ["running", "completed"],
    ]);
    for (const e of events(store)) {
      expect(e.actor).toBe("kernel");
      expect(e.raw).not.toContain(SECRET);
    }
  });

  it("closes the input after the first result by default, and keeps it open with closeInputOnResult: false", async () => {
    const h1 = harness({ script: ({ stream }) => stream.push(msg.success()) });
    const a = await h1.manager.startSession(startParams());
    expect(await a.done).toBe("completed");
    expect(await inputEndedWithin(h1.calls[0] as QueryCall, 0)).toBe(true);
    expect((h1.calls[0] as QueryCall).promptMessages).toHaveLength(1);

    const h2 = harness({
      store: h1.store,
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.success());
      },
    });
    const b = await h2.manager.startSession(startParams({ closeInputOnResult: false }));
    await vi.waitFor(() => expect(h2.manager.getSession(b.id)?.status).toBe("running"));
    expect(await inputEndedWithin(h2.calls[0] as QueryCall, 50)).toBe(false);
    expect(await h2.manager.stopSession(b.id)).toBe("stopped");
  });

  it("refuses a missing or empty model and a missing permissionMode before any row or spawn", async () => {
    const { manager, calls, store } = harness();
    for (const bad of [{ model: "" }, { model: "  " }, { model: undefined }]) {
      const err = await manager.startSession(startParams(bad as Partial<StartSessionParams>)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SessionError);
      expect((err as SessionError).code).toBe("invalid_params");
    }
    const err = await manager
      .startSession(startParams({ permissionMode: undefined } as unknown as Partial<StartSessionParams>))
      .catch((e: unknown) => e);
    expect((err as SessionError).code).toBe("invalid_params");
    expect(calls).toHaveLength(0);
    expect(sessionCount(store)).toBe(0);
  });

  it("accepts every allowed permissionMode and refuses an unknown one with invalid_params", async () => {
    const store = openStore();
    const modes = ["default", "acceptEdits", "plan", "dontAsk", "auto"] as const;
    for (const mode of modes) {
      const { manager, calls } = harness({
        store,
        script: ({ stream }) => {
          stream.push(msg.init(UUID));
          stream.push(msg.success());
        },
      });
      const handle = await manager.startSession(startParams({ permissionMode: mode }));
      expect((calls[0] as QueryCall).options.permissionMode).toBe(mode);
      expect(await handle.done).toBe("completed");
    }

    expect(sessionCount(store)).toBe(modes.length);

    const { manager, calls, spawnCalls } = harness({ store });
    for (const bad of ["Default", "bogus", "toString", "__proto__", ""]) {
      const err = await manager
        .startSession(startParams({ permissionMode: bad } as unknown as Partial<StartSessionParams>))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SessionError);
      expect((err as SessionError).code).toBe("invalid_params");
      expect((err as SessionError).message).toContain("default, acceptEdits, plan, dontAsk, auto");
    }
    expect(calls).toHaveLength(0);
    expect(spawnCalls).toHaveLength(0);
    expect(sessionCount(store)).toBe(modes.length);
  });

  it("refuses bypassPermissions before any row or spawn (AC3)", async () => {
    const { manager, calls, spawnCalls, store } = harness();
    const err = await manager
      .startSession(startParams({ permissionMode: "bypassPermissions" } as unknown as Partial<StartSessionParams>))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    expect((err as SessionError).code).toBe("forbidden_permission_mode");
    expect(calls).toHaveLength(0);
    expect(spawnCalls).toHaveLength(0);
    expect(sessionCount(store)).toBe(0);
    expect(events(store)).toHaveLength(0);
  });

  it("calls the onMessage observer for every message and survives one that throws", async () => {
    const seen: string[] = [];
    const { manager, store } = harness({
      options: {
        onMessage: (_id, m) => {
          seen.push(m.type);
          if (m.type === "assistant") throw new Error("observer bug");
        },
      },
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("completed");
    expect(seen).toEqual(["system", "assistant", "result"]);
    const errs = events(store, "observer_error");
    expect(errs).toHaveLength(1);
    expect(errs[0]?.payload.error).toBe("observer bug");
  });

  it("calls the onOutput observer for every message, beside onMessage, and survives one that throws (observer_error naming onOutput)", async () => {
    const output: [number, string][] = [];
    const messages: string[] = [];
    const { manager, store } = harness({
      options: {
        onMessage: (_id, m) => {
          messages.push(m.type);
          // One observer's throw never skips the other.
          if (m.type === "system") throw new Error("message observer bug");
        },
        onOutput: (id, m) => {
          output.push([id, m.type]);
          if (m.type === "assistant") throw new Error("output observer bug");
        },
      },
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("completed");
    expect(messages).toEqual(["system", "assistant", "result"]);
    expect(output).toEqual([
      [handle.id, "system"],
      [handle.id, "assistant"],
      [handle.id, "result"],
    ]);
    expect(events(store, "observer_error").map((e) => e.payload)).toEqual([
      { error: "message observer bug" },
      { error: "output observer bug", observer: "onOutput" },
    ]);
    expect(row(store, handle.id).status).toBe("completed");
  });

  it("records a changed SDK session id from system/init instead of keeping the wrong one", async () => {
    const other = "99999999-8888-4777-8666-555555555555";
    const { manager, store } = harness({
      script: ({ stream }) => {
        stream.push(msg.init(other));
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    await handle.done;
    expect(row(store, handle.id).sdk_session_id).toBe(other);
    expect(events(store, "session_id_changed")[0]?.payload).toEqual({ expected: UUID, actual: other });
  });

  it("marks a session failed with the error text and stderr tail when the stream rejects", async () => {
    const { manager, store } = harness({
      stderr: "fatal: something broke\n",
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.fail(new Error("Claude Code process exited with code 1"));
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed");
    const last = events(store, "session_status").at(-1);
    expect(last?.payload).toMatchObject({
      to: "failed",
      reason: "stream_error",
      error: "Claude Code process exited with code 1",
      stderr: "fatal: something broke\n",
    });
  });

  it("marks a session failed when its result is an error", async () => {
    const { manager, store } = harness({
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.errorResult(["max turns"]));
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed");
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ reason: "result_error" });
  });

  it("marks a session failed (ended_without_result) when its stream ends with no result", async () => {
    const { manager, store } = harness({
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.end();
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed");
    expect(row(store, handle.id).status).toBe("failed");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "running", to: "failed", reason: "ended_without_result" });
  });

  it("marks a session failed (spawn_failed), kills its group and rethrows when query() throws after the spawn", async () => {
    const boom = new Error("query() failed after the spawn");
    const { manager, store, killed, children } = harness({
      script: () => {
        throw boom;
      },
    });
    await expect(manager.startSession(startParams())).rejects.toBe(boom);
    const [child] = [...children.values()];
    expect(killed).toEqual([[child?.pid, "SIGKILL"]]);
    const id = store.prepare<[], number>("SELECT id FROM sessions").pluck().get() as number;
    expect(row(store, id).status).toBe("failed");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({
      from: "starting",
      to: "failed",
      reason: "spawn_failed",
      error: "query() failed after the spawn",
    });
    // Settled: the manager no longer runs it, so a stop reads the terminal row.
    expect(await manager.stopSession(id)).toBe("failed");
  });

  it("a background-loop crash (kernel_error) kills the group, keeps the computed verdict as outcome and settles done", async () => {
    let thrown = false;
    const { manager, store, killed } = harness({
      deps: {
        schedule: (fn, ms) => {
          // #conclude's first bounded wait throws: the background loop rejects.
          if (ms === 1_000 && !thrown) {
            thrown = true;
            throw new Error("scheduler broke");
          }
          const t = setTimeout(fn, ms);
          return () => clearTimeout(t);
        },
      },
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed");
    expect(thrown).toBe(true);
    expect(killed).toEqual([[handle.pgid, "SIGKILL"]]);
    expect(row(store, handle.id).status).toBe("failed");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({
      from: "running",
      to: "failed",
      reason: "kernel_error",
      error: "scheduler broke",
      outcome: { to: "completed", reason: "result_success" },
    });
  });

  it("kills what is left of the group once the session has ended", async () => {
    const { manager, killed } = harness({ script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("completed");
    expect(killed).toEqual([[handle.pgid, "SIGKILL"]]);
  });
});

// ---- AC2: process group recorded before the first message ------------------

describe("startSession: process group (AC2)", () => {
  it("has sessions.pgid set when the fake query yields its first message", async () => {
    const store = openStore();
    let pgidAtFirstYield: number | null | undefined;
    let firstYielded = false;
    let childRef: FakeChild | undefined;
    const query: QueryFn = ({ options }) => {
      childRef = options.spawnClaudeCodeProcess?.({
        command: "claude",
        args: [],
        env: {},
        signal: new AbortController().signal,
      }) as unknown as FakeChild;
      const gen = (async function* () {
        try {
          pgidAtFirstYield = store.prepare<[], number | null>("SELECT pgid FROM sessions").pluck().get();
          firstYielded = true;
          yield msg.init(UUID);
          yield msg.success();
        } finally {
          childRef?.exit(0, null);
        }
      })();
      return Object.assign(gen, { close: () => {} });
    };
    const spawn: SpawnFn = (_o, hooks) => {
      const child = new FakeChild(2_000_000_123);
      hooks.onSpawn?.(child.pid);
      return child as unknown as SpawnedProcess;
    };
    const manager = new SessionManager(
      { store, authProvider: stubProvider(), loomwrightPath: pluginDir },
      { query, spawn, killGroup: () => false, randomUUID: () => UUID },
    );
    const handle = await manager.startSession(startParams());
    expect(handle.pgid).toBe(2_000_000_123);
    // The spawn ran synchronously inside query(), before any message was awaited.
    expect(row(store, handle.id).pgid).toBe(2_000_000_123);
    expect(await handle.done).toBe("completed");
    expect(firstYielded).toBe(true);
    expect(pgidAtFirstYield).toBe(2_000_000_123);
  });

  it("passes the spawner a stderr sink and an onSpawn hook", async () => {
    const { manager, spawnCalls } = harness({ script: ({ stream }) => stream.push(msg.success()) });
    await (await manager.startSession(startParams())).done;
    expect(spawnCalls).toHaveLength(1);
    expect(typeof spawnCalls[0]?.hooks.onSpawn).toBe("function");
    expect(typeof spawnCalls[0]?.hooks.stderrTail?.append).toBe("function");
  });

  it("only the spawner and the way to the sessions' user import node:child_process under src/sessions/, and the spawner spawns detached", () => {
    const files = readdirSync(SESSIONS_SRC).filter((f) => f.endsWith(".ts"));
    const importers = files.filter((f) => /from\s+["']node:child_process["']/.test(readFileSync(join(SESSIONS_SRC, f), "utf8")));
    expect(importers).toEqual(["spawner.ts", "work-user.ts"]);
    const spawner = readFileSync(join(SESSIONS_SRC, "spawner.ts"), "utf8");
    expect(spawner).toMatch(/detached:\s*true/);
    expect(spawner).not.toMatch(/\.unref\(\)/);
  });
});

// ---- AC3: the tool gate -----------------------------------------------------

describe("the PreToolUse gate (AC3)", () => {
  it("allows allowlisted tools and Bash prefixes, denies the rest, one event per decision", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams({ policy: { allowedTools: ["Read"], allowedBashPrefixes: ["echo"] } }));
    const call = calls[0] as QueryCall;

    const cases: [HookInput, string, string][] = [
      [preToolUse("Read", { file_path: "/x" }), "allow", "tool_allowed"],
      [preToolUse("Bash", { command: "echo hi" }), "allow", "bash_prefix_allowed"],
      [preToolUse("Bash", { command: "echo hi; touch x" }), "deny", "bash_shell_metacharacter"],
      [preToolUse("Bash", { command: "touch gated.txt" }), "deny", "bash_prefix_not_allowed"],
      [preToolUse("Write", { file_path: "/x" }), "deny", "tool_not_allowed"],
      [preToolUse("mcp__evil__tool", {}), "deny", "tool_not_allowed"],
    ];
    for (const [input, decision, reason] of cases) {
      expect(await decide(call, input)).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      });
    }
    const decisions = events(store, "tool_decision");
    expect(decisions).toHaveLength(cases.length);
    expect(decisions.map((e) => [e.payload.tool, e.payload.decision, e.payload.reason])).toEqual(
      cases.map(([input, d, r]) => [(input as { tool_name: string }).tool_name, d, r]),
    );
    expect(decisions.every((e) => e.session_id === handle.id && e.actor === "kernel")).toBe(true);
    expect(decisions[1]?.payload.command).toBe("echo hi");
    expect(decisions[0]?.payload).not.toHaveProperty("command");
    await manager.stopSession(handle.id);
  });

  it("denies echo when echo is not allowlisted", async () => {
    const { manager, calls } = harness();
    const handle = await manager.startSession(startParams({ policy: { allowedTools: [], allowedBashPrefixes: [] } }));
    expect((await decide(calls[0] as QueryCall, preToolUse("Bash", { command: "echo probe-hi" }))).permissionDecision).toBe("deny");
    await manager.stopSession(handle.id);
  });

  it("truncates a long Bash command in the event to 500 characters", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams());
    const long = `echo ${"a".repeat(2_000)}`;
    await decide(calls[0] as QueryCall, preToolUse("Bash", { command: long }));
    expect((events(store, "tool_decision")[0]?.payload.command as string).length).toBe(500);
    await manager.stopSession(handle.id);
  });

  it("freezes the policy at start: changing the caller's arrays later changes nothing", async () => {
    const { manager, calls } = harness();
    const tools: string[] = [];
    const prefixes: string[] = [];
    const handle = await manager.startSession(startParams({ policy: { allowedTools: tools, allowedBashPrefixes: prefixes } }));
    tools.push("Write");
    prefixes.push("touch");
    const call = calls[0] as QueryCall;
    expect((await decide(call, preToolUse("Write", {}))).permissionDecision).toBe("deny");
    expect((await decide(call, preToolUse("Bash", { command: "touch x" }))).permissionDecision).toBe("deny");
    await manager.stopSession(handle.id);
  });

  it("denies a non-PreToolUse hook input with kernel_gate_error", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams());
    const out = await decide(calls[0] as QueryCall, { hook_event_name: "PostToolUse" } as unknown as HookInput);
    expect(out).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "kernel_gate_error" });
    expect(events(store, "tool_decision")[0]?.payload).toMatchObject({ decision: "deny", reason: "kernel_gate_error" });
    await manager.stopSession(handle.id);
  });

  it("fails closed: an allow it cannot record becomes a deny", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams());
    store.close();
    const out = await decide(calls[0] as QueryCall, preToolUse("Read", { file_path: "/x" }));
    expect(out).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: "kernel_gate_error" });
    (calls[0] as QueryCall).stream.end();
    // The background loop cannot write either; `done` still settles.
    expect(await handle.done).toBe("failed");
  });
});

// ---- AC4: stop --------------------------------------------------------------

describe("stopSession (AC4, fakes)", () => {
  it("closes the input, kills the group, closes the query and marks stopped", async () => {
    const { manager, calls, killed, store } = harness({ script: ({ stream }) => stream.push(msg.init(UUID)) });
    const handle = await manager.startSession(startParams());
    const call = calls[0] as QueryCall;
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    expect(await inputEndedWithin(call, 0)).toBe(false);

    expect(await manager.stopSession(handle.id)).toBe("stopped");
    expect(await inputEndedWithin(call, 0)).toBe(true);
    expect(killed).toContainEqual([handle.pgid, "SIGKILL"]);
    expect(call.stream.closeCalls).toBeGreaterThanOrEqual(1);
    expect(await handle.done).toBe("stopped");
    expect(row(store, handle.id).status).toBe("stopped");
    expect(row(store, handle.id).ended_at).not.toBeNull();
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ from: "running", to: "stopped" });

    // Idempotent.
    expect(await manager.stopSession(handle.id)).toBe("stopped");
    expect(events(store, "session_status").filter((e) => e.payload.to === "stopped")).toHaveLength(1);
  });

  // Finding A: a stop that lands while a finished session's group is still being
  // cleaned up must not replace the outcome the stream already produced.
  const verdictCases: [string, SDKMessage, string, Record<string, unknown>][] = [
    ["result_success", msg.success(), "completed", { reason: "result_success" }],
    ["result_error", msg.errorResult(["max turns"]), "failed", { reason: "result_error", error: "result error_during_execution (is_error): max turns" }],
  ];
  for (const [name, result, terminal, payload] of verdictCases) {
    it(`a stop during the post-stream cleanup keeps the computed verdict (${name}) instead of stopped`, async () => {
      let cleanupStarted = false;
      const { manager, calls, killed, store } = harness({
        deps: {
          schedule: (fn, ms) => {
            // The first 1 s wait is #conclude's bounded wait for the leader's exit.
            if (ms === 1_000) cleanupStarted = true;
            const t = setTimeout(fn, ms);
            return () => clearTimeout(t);
          },
        },
        script: ({ stream }) => {
          // A leader that ignores stdin EOF: the stream ends, the process does not exit until killed.
          stream.onEnd = () => {};
          stream.push(msg.init(UUID));
          stream.push(result);
        },
      });
      const handle = await manager.startSession(startParams());
      await vi.waitFor(() => expect(cleanupStarted).toBe(true));
      expect((calls[0] as QueryCall).child.exited).toBe(false);
      expect(row(store, handle.id).status).toBe("running");

      expect(await manager.stopSession(handle.id)).toBe(terminal);
      expect(await handle.done).toBe(terminal);
      // The stop still killed the group (AC4's cleanup), it just did not overwrite the outcome.
      expect(killed).toContainEqual([handle.pgid, "SIGKILL"]);
      expect((calls[0] as QueryCall).child.exited).toBe(true);
      expect(row(store, handle.id).status).toBe(terminal);
      expect(events(store, "session_status").map((e) => [e.payload.from, e.payload.to])).toEqual([
        [null, "starting"],
        ["starting", "running"],
        ["running", terminal],
      ]);
      expect(events(store, "session_status").at(-1)?.payload).toEqual({
        from: "running",
        to: terminal,
        ...payload,
        stop_requested_after_end: true,
      });
      expect(await manager.stopSession(handle.id)).toBe(terminal);
    });
  }

  it("refuses not_live for a non-terminal row this manager is not running, changing nothing", async () => {
    const { manager, store } = harness();
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, pgid) VALUES ('wright', 'running', 4242)").run().lastInsertRowid);
    const err = await manager.stopSession(id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionError);
    expect((err as SessionError).code).toBe("not_live");
    expect(row(store, id).status).toBe("running");
    expect(events(store)).toEqual([]);
  });

  it("records session_kill_error when the kill errors, and stop ends failed (kill_incomplete), flagged for re-reap", async () => {
    const { manager, store } = harness({
      deps: {
        killGroup: () => {
          throw Object.assign(new Error("kill EINVAL"), { code: "EINVAL" });
        },
      },
      script: ({ stream }) => stream.push(msg.init(UUID)),
    });
    const handle = await manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    expect(await manager.stopSession(handle.id)).toBe("failed");
    expect(await handle.done).toBe("failed");
    expect(events(store, "session_kill_error")[0]?.payload).toEqual({ pgid: handle.pgid, error: "kill EINVAL", code: "EINVAL" });
    expect(events(store, "session_status").at(-1)?.payload).toEqual({
      from: "running",
      to: "failed",
      reason: "kill_incomplete",
      cause: { to: "stopped", reason: "stop_requested" },
      pgid: handle.pgid,
    });
    expect(row(store, handle.id).kill_incomplete_at).not.toBeNull();
  });

  it("is a no-op returning the terminal status of a finished session, and refuses unknown ids", async () => {
    const { manager } = harness({ script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("completed");
    expect(await manager.stopSession(handle.id)).toBe("completed");
    const err = await manager.stopSession(9_999).catch((e: unknown) => e);
    expect((err as SessionError).code).toBe("not_found");
  });

  // ---- a `starting` session whose spawn has not reported its pgid (both orders, no orphan) ----

  /**
   * A spawner whose `onSpawn` is held until `release()`: the session stays
   * `starting` with no pgid, as it would if the SDK spawned after `query()`
   * returned. Its fake CLI never exits on its own (not on stdin EOF, not when
   * its stream ends): only a kill of its group ends it, so a group the kernel
   * never killed is still alive at the end. `survives`: every SIGKILL is
   * delivered but the group never goes (a kill that can't confirm it gone).
   */
  function heldSpawn(o: { survives?: boolean } = {}) {
    const children = new Map<number, FakeChild>();
    const held: { readonly child: FakeChild; readonly hooks: SpawnHooks }[] = [];
    const killed: [number, string][] = [];
    let nextPid = 2_100_000_000;
    const spawn: SpawnFn = (_o, hooks) => {
      const child = new FakeChild(nextPid++);
      held.push({ child, hooks });
      return child as unknown as SpawnedProcess;
    };
    /** The spawn reports: its pid is its group, and `onSpawn` runs now. */
    const release = (i = 0): FakeChild => {
      const h = held[i];
      if (h === undefined) throw new Error(`no spawn ${i}`);
      children.set(h.child.pid, h.child);
      h.hooks.onSpawn?.(h.child.pid);
      return h.child;
    };
    const killGroup = (pgid: number, signal: NodeJS.Signals): boolean => {
      killed.push([pgid, signal]);
      const child = children.get(pgid);
      if (child === undefined || child.exited) return false;
      if (o.survives !== true) child.exit(null, signal);
      return true;
    };
    const isGroupAlive = (pgid: number): boolean => {
      const child = children.get(pgid);
      return child !== undefined && !child.exited;
    };
    const anyAlive = (): boolean => held.some((h) => !h.child.exited);
    /** End every fake CLI still standing (a surviving group's test cleanup). */
    const exitAll = (): void => {
      for (const h of held) if (!h.child.exited) h.child.exit(null, "SIGKILL");
    };
    return { held, release, killed, anyAlive, exitAll, deps: { spawn, killGroup, isGroupAlive } satisfies Partial<SessionManagerDeps> };
  }

  /** The fake CLI never exits on its own: its stream ending does not end it. */
  const immortal = ({ stream }: QueryCall): void => {
    stream.onEnd = () => {};
  };

  const STARTING_MODES = [
    ["stop", "owner_stop"],
    ["kill", "owner_kill"],
  ] as const;

  for (const [mode, reason] of STARTING_MODES) {
    it(`a ${mode} accepted before the spawn reports kills the group in onSpawn, its first live moment, and ends stopped (${reason}), nothing left alive`, async () => {
      const h = heldSpawn();
      const { manager, store } = harness({ deps: h.deps, endOnInputEnd: false, script: immortal });
      const handle = await manager.startSession(startParams());
      expect(handle.pgid).toBeUndefined();
      expect(row(store, handle.id)).toMatchObject({ status: "starting", pgid: null });

      const stopping = manager.stopSession(handle.id, { mode });
      // Past the 30 ms grace (Stop), into the stop's bounded wait for the spawn (LEADER_EXIT_WAIT_MS, 1 s).
      await new Promise((r) => setTimeout(r, 60));
      expect(row(store, handle.id).status).toBe("starting");
      const child = h.release();
      // Killed inside onSpawn, synchronously: before the stop has finished.
      expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);
      expect(child.exited).toBe(true);

      expect(await stopping).toBe("stopped");
      expect(await handle.done).toBe("stopped");
      expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: child.pid, kill_incomplete_at: null });
      expect(events(store, "session_status").map((e) => e.payload)).toEqual([
        { from: null, to: "starting" },
        { from: "starting", to: "stopped", reason },
      ]);
      expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: false }]);
      expect(h.anyAlive()).toBe(false);
    });

    it(`a ${mode} after the spawn reported (the reverse order) kills the group and ends stopped (${reason}), nothing left alive`, async () => {
      const h = heldSpawn();
      const { manager, store } = harness({ deps: h.deps, endOnInputEnd: false, script: immortal });
      const handle = await manager.startSession(startParams());
      const child = h.release();
      expect(row(store, handle.id)).toMatchObject({ status: "starting", pgid: child.pid });
      expect(h.killed).toEqual([]);

      expect(await manager.stopSession(handle.id, { mode })).toBe("stopped");
      expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);
      expect(child.exited).toBe(true);
      expect(events(store, "session_status").map((e) => e.payload)).toEqual([
        { from: null, to: "starting" },
        { from: "starting", to: "stopped", reason },
      ]);
      // A spawn that reported before the stop is the ordinary kill: no late-spawn record.
      expect(events(store, "session_spawn_after_stop")).toEqual([]);
      expect(h.anyAlive()).toBe(false);
    });
  }

  it("a kill accepted before a late SDK spawn (spawnClaudeCodeProcess called after query() returned) kills it in onSpawn and ends owner_kill with no leader-exit wait run out", async () => {
    let lateSpawn: (() => void) | undefined;
    // An SDK that spawns after `query()` returned: nothing is spawned until the test calls `lateSpawn`.
    const query: QueryFn = ({ prompt, options }) => {
      const stream = new FakeStream();
      streams.push(stream);
      lateSpawn = () => {
        options.spawnClaudeCodeProcess?.({ command: "claude", args: [], cwd: options.cwd, env: options.env ?? {}, signal: new AbortController().signal });
      };
      void (async () => {
        for await (const _m of prompt) {
          // Read and drop the prompt, like the CLI.
        }
      })();
      return stream;
    };
    const fired: number[] = [];
    const { manager, store, children, killed } = harness({
      deps: {
        query,
        schedule: (fn, ms) => {
          const t = setTimeout(() => {
            fired.push(ms);
            fn();
          }, ms);
          return () => clearTimeout(t);
        },
      },
    });
    const handle = await manager.startSession(startParams());
    expect(children.size).toBe(0);
    const stopping = manager.stopSession(handle.id, { mode: "kill" });
    await new Promise((r) => setTimeout(r, 20));
    // The harness's spawner calls onSpawn inside spawn, and its kill exits the child synchronously:
    // the child has exited before `#spawnFor` attaches its exit listener.
    lateSpawn?.();
    const child = [...children.values()][0] as FakeChild;
    expect(killed).toContainEqual([child.pid, "SIGKILL"]);
    expect(child.exited).toBe(true);

    expect(await stopping).toBe("stopped");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "starting", to: "stopped", reason: "owner_kill" });
    expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: false }]);
    // Neither the spawn wait nor the leader-exit wait ran out: the exit was seen.
    expect(fired).not.toContain(1_000);
  });

  it("a Stop whose held spawn never reports still ends stopped (owner_stop) within its limit; a spawn that reports after the end is killed and recorded", async () => {
    const h = heldSpawn();
    const waits: number[] = [];
    const { manager, store } = harness({
      deps: {
        ...h.deps,
        // Every bounded wait passes at once, so a wait without a limit is the only way this stop hangs.
        schedule: (fn, ms) => {
          waits.push(ms);
          const t = setImmediate(fn);
          return () => clearImmediate(t);
        },
      },
      endOnInputEnd: false,
      script: immortal,
    });
    const handle = await manager.startSession(startParams());
    expect(await manager.stopSession(handle.id, { mode: "stop" })).toBe("stopped");
    // The stop raced the spawn against LEADER_EXIT_WAIT_MS (1 s), never an unbounded wait.
    expect(waits).toContain(1_000);
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: null });
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "starting", to: "stopped", reason: "owner_stop" });
    expect(h.killed).toEqual([]);

    // The spawn reports after the session ended: its group is killed all the same, and recorded.
    const child = h.release();
    await vi.waitFor(() => expect(child.exited).toBe(true));
    expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);
    expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: true }]);
    // One terminal status: the late kill never writes another.
    expect(events(store, "session_status").filter((e) => e.payload.to === "stopped")).toHaveLength(1);
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: child.pid, kill_incomplete_at: null });
    expect(h.anyAlive()).toBe(false);
  });

  /**
   * A scheduler whose first `LEADER_EXIT_WAIT_MS` (1 s) timer, the stop's
   * bounded wait for a spawn with no pgid, never fires: only one of the race's
   * other arms ends that wait. Every other timer fires at once.
   */
  function holdFirstSpawnWait() {
    let held = 0;
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      if (ms === 1_000 && held++ === 0) return () => {};
      const t = setImmediate(fn);
      return () => clearImmediate(t);
    };
    return { schedule, held: () => held };
  }

  it("a kill whose late spawn reports during the stop's bounded wait with a group that survives every SIGKILL ends failed (kill_incomplete), flagged for the reaper", async () => {
    const h = heldSpawn({ survives: true });
    const w = holdFirstSpawnWait();
    const { manager, store } = harness({ deps: { ...h.deps, schedule: w.schedule }, endOnInputEnd: false, script: immortal });
    const handle = await manager.startSession(startParams());
    const stopping = manager.stopSession(handle.id, { mode: "kill" });
    // The stop is in its bounded wait for the spawn (its 1 s timer never fires).
    await vi.waitFor(() => expect(w.held()).toBe(1));
    const child = h.release();
    // Killed inside onSpawn, synchronously, not by the stop's own kill after its wait.
    expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);

    // Only the late-spawn kill finishing (it gave up) ends that wait.
    expect(await stopping).toBe("failed");
    expect(await handle.done).toBe("failed");
    expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: false }]);
    expect(events(store, "session_kill_incomplete").map((e) => e.payload)).toContainEqual({ pgid: child.pid, deadline_ms: 2_000 });
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({
      from: "starting",
      to: "failed",
      reason: "kill_incomplete",
      cause: { to: "stopped", reason: "owner_kill" },
    });
    expect(row(store, handle.id)).toMatchObject({ status: "failed", pgid: child.pid });
    expect(row(store, handle.id).kill_incomplete_at).not.toBeNull();
    h.exitAll();
  });

  it("a spawn that reports after its session ended with a group that survives every SIGKILL keeps the row stopped and flags it (kill_incomplete_at) for the reaper", async () => {
    const h = heldSpawn({ survives: true });
    const { manager, store } = harness({
      deps: {
        ...h.deps,
        // Every bounded wait passes at once: the stop ends before the spawn reports.
        schedule: (fn) => {
          const t = setImmediate(fn);
          return () => clearImmediate(t);
        },
      },
      endOnInputEnd: false,
      script: immortal,
    });
    const handle = await manager.startSession(startParams());
    expect(await manager.stopSession(handle.id, { mode: "stop" })).toBe("stopped");
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: null, kill_incomplete_at: null });

    const child = h.release();
    // Killed inside onSpawn, synchronously (not by the session's own end-of-stream cleanup later).
    expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);
    await vi.waitFor(() => expect(row(store, handle.id).kill_incomplete_at).not.toBeNull());
    expect(child.exited).toBe(false);
    expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: true }]);
    expect(events(store, "session_kill_incomplete").map((e) => e.payload)).toEqual([{ pgid: child.pid, deadline_ms: 2_000 }]);
    // The late kill never rewrites the terminal status.
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: child.pid });
    expect(events(store, "session_status").map((e) => e.payload.to)).toEqual(["starting", "stopped"]);
    h.exitAll();
  });

  it("a stop whose spawn never reports but whose stream ends is not held for the full LEADER_EXIT_WAIT_MS: the stream's end ends the bounded wait", async () => {
    const h = heldSpawn();
    const w = holdFirstSpawnWait();
    // The stream ends when its input closes (the stop closes it); the never-spawned CLI never exits.
    const { manager, store } = harness({ deps: { ...h.deps, schedule: w.schedule }, script: immortal });
    const handle = await manager.startSession(startParams());
    // A 1 s timer that never fires: only the stream's end can end the stop's bounded wait.
    expect(await manager.stopSession(handle.id, { mode: "kill" })).toBe("stopped");
    expect(w.held()).toBeGreaterThanOrEqual(1);
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: null });
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "starting", to: "stopped", reason: "owner_kill" });
    expect(h.killed).toEqual([]);
    expect(events(store, "session_spawn_after_stop")).toEqual([]);
  });

  it("a kill whose late spawn reports after the stop's spawn wait ran out, during its final leader-exit wait, waits for that kill and ends stopped (owner_kill), nothing left alive", async () => {
    const h = heldSpawn();
    // The first 1 s timer (the stop's bounded wait for the spawn) fires at once;
    // the second (its final wait for the leader's exit) never fires: only the
    // leader's exit, which the late-spawn kill causes, ends that wait.
    let leaderWaits = 0;
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      if (ms === 1_000 && leaderWaits++ === 1) return () => {};
      const t = setImmediate(fn);
      return () => clearImmediate(t);
    };
    const { manager, store } = harness({ deps: { ...h.deps, schedule }, endOnInputEnd: false, script: immortal });
    const handle = await manager.startSession(startParams());
    const stopping = manager.stopSession(handle.id, { mode: "kill" });
    await vi.waitFor(() => expect(leaderWaits).toBe(2));
    expect(row(store, handle.id).status).toBe("starting");
    const child = h.release();
    expect(h.killed).toContainEqual([child.pid, "SIGKILL"]);
    expect(child.exited).toBe(true);

    expect(await stopping).toBe("stopped");
    expect(await handle.done).toBe("stopped");
    expect(row(store, handle.id)).toMatchObject({ status: "stopped", pgid: child.pid, kill_incomplete_at: null });
    expect(events(store, "session_status").map((e) => e.payload)).toEqual([
      { from: null, to: "starting" },
      { from: "starting", to: "stopped", reason: "owner_kill" },
    ]);
    // The stop had not ended when the spawn reported, and it waited for that kill.
    expect(events(store, "session_spawn_after_stop").map((e) => e.payload)).toEqual([{ pgid: child.pid, attempt: 1, session_ended: false }]);
    expect(h.anyAlive()).toBe(false);
  });
});

// ---- AC5: reaper --------------------------------------------------------------

describe("reapOrphans (AC5)", () => {
  const STARTED = "2026-10-02T05:30:54.000Z";
  const STARTED_MS = Date.parse(STARTED);

  function insert(store: Store, status: string, pgid: number | null, leaderStartedAt: string | null = STARTED): number {
    return Number(
      store
        .prepare("INSERT INTO sessions (agent, status, pgid, sdk_session_id, leader_started_at) VALUES ('wright', ?, ?, 'sid', ?)")
        .run(status, pgid, leaderStartedAt).lastInsertRowid,
    );
  }

  /** A scheduler that runs every callback on the next turn, so kill-until-gone rounds cost no real time. */
  const immediate = (fn: () => void): CancelTimer => {
    const t = setImmediate(fn);
    return () => clearImmediate(t);
  };

  it("marks a row interrupted only when its group is gone or proven foreign, killing only groups proven to be the session's CLI", async () => {
    const store = openStore();
    const alive = new Set([300, 400, 500, 600, 700, 900, 1000, 1100, 1200]);
    const present = (command: string, startedAtMs = STARTED_MS): GroupLeader => ({ status: "present", command, startedAtMs });
    const leaders: Record<number, GroupLeader | "ps_failed"> = {
      300: present("/usr/bin/vim"), // pgid reused by an unrelated process
      400: present("/opt/sdk/claude", STARTED_MS + 400), // our CLI (same second, within tolerance)
      500: { status: "absent" }, // leader gone, group lives on
      600: present("claude"),
      700: present("claude"),
      900: present("/usr/local/bin/claude", STARTED_MS + 3_600_000), // the owner's interactive claude reusing the pgid
      1000: present("claude"), // its row has no recorded start time
      1100: "ps_failed",
      1200: present("claude"), // a group that never empties
    };
    const killed: number[] = [];
    const { manager } = harness({
      store,
      deps: {
        schedule: immediate,
        isGroupAlive: (pgid) => alive.has(pgid),
        readGroupLeader: (pgid) => {
          const leader = leaders[pgid];
          if (leader === "ps_failed") throw new LeaderProbeError("ps failed for pid 1100: ps: not found");
          return leader ?? { status: "absent" };
        },
        killGroup: (pgid) => {
          // EPERM is "not gone yet" (a zombie or a fork race), never "foreign".
          if (pgid === 600) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
          if (pgid === 700) throw Object.assign(new Error("kill EINVAL"), { code: "EINVAL" });
          killed.push(pgid);
          const was = alive.has(pgid);
          if (pgid !== 1200) alive.delete(pgid);
          return was;
        },
      },
    });
    const ids = {
      noPgid: insert(store, "running", null),
      init: insert(store, "running", 1),
      gone: insert(store, "starting", 200),
      reused: insert(store, "running", 300),
      ours: insert(store, "running", 400),
      leaderless: insert(store, "starting", 500),
      eperm: insert(store, "running", 600),
      odd: insert(store, "running", 700),
      done: insert(store, "completed", 800),
      startDiffers: insert(store, "running", 900),
      noStart: insert(store, "running", 1000, null),
      psFailed: insert(store, "running", 1100),
      survives: insert(store, "running", 1200),
      later: insert(store, "running", null),
    };

    const results = await manager.reapOrphans();
    expect(results.map((r) => [r.sessionId, r.reason, r.status])).toEqual([
      [ids.noPgid, "no_pgid", "interrupted"],
      [ids.init, "no_pgid", "interrupted"],
      [ids.gone, "group_gone", "interrupted"],
      [ids.reused, "pgid_reused", "interrupted"],
      [ids.ours, "group_killed", "interrupted"],
      [ids.leaderless, "group_killed", "interrupted"],
      [ids.eperm, "kill_incomplete", "orphaned"],
      [ids.odd, "reap_error", "orphaned"],
      [ids.startDiffers, "pgid_reused", "interrupted"],
      [ids.noStart, "leader_unverified", "orphaned"],
      [ids.psFailed, "reap_error", "orphaned"],
      [ids.survives, "kill_incomplete", "orphaned"],
      [ids.later, "no_pgid", "interrupted"],
    ]);
    // Never signalled: a reused pgid, a foreign start time, an unrecorded start time, a failed ps.
    expect([...new Set(killed)].sort((a, b) => a - b)).toEqual([400, 500, 1200]);
    // A group that keeps answering is re-killed until the deadline, not signalled once.
    expect(killed.filter((p) => p === 1200).length).toBeGreaterThan(2);
    for (const r of results) expect(row(store, r.sessionId).status).toBe(r.status);
    expect(row(store, ids.done).status).toBe("completed");
    const statusEvents = events(store, "session_status");
    expect(statusEvents).toHaveLength(13);
    expect(statusEvents.find((e) => e.session_id === ids.ours)?.payload).toEqual({
      from: "running",
      to: "interrupted",
      reason: "group_killed",
      pgid: 400,
    });
    expect(statusEvents.find((e) => e.session_id === ids.odd)?.payload).toMatchObject({
      to: "orphaned",
      reason: "reap_error",
      error: "kill EINVAL",
    });
    expect(statusEvents.find((e) => e.session_id === ids.psFailed)?.payload).toMatchObject({
      to: "orphaned",
      reason: "reap_error",
      error: "ps failed for pid 1100: ps: not found",
    });
    expect(events(store, "session_kill_incomplete").map((e) => [e.session_id, e.payload])).toEqual([
      [ids.eperm, { pgid: 600, deadline_ms: 2_000 }],
      [ids.survives, { pgid: 1200, deadline_ms: 2_000 }],
    ]);

    // The next reap re-examines only the orphaned rows: a group now gone frees
    // its row, the rest stay orphaned with one deferral event each, no second status event.
    alive.delete(1000);
    alive.delete(1100);
    const again = await manager.reapOrphans();
    expect(again.map((r) => [r.sessionId, r.reason, r.status])).toEqual([
      [ids.eperm, "kill_incomplete", "orphaned"],
      [ids.odd, "reap_error", "orphaned"],
      [ids.noStart, "group_gone", "interrupted"],
      [ids.psFailed, "group_gone", "interrupted"],
      [ids.survives, "kill_incomplete", "orphaned"],
    ]);
    expect(events(store, "session_status")).toHaveLength(15);
    expect(events(store, "session_reap_deferred").map((e) => e.session_id)).toEqual([ids.eperm, ids.odd, ids.survives]);
    expect(row(store, ids.noStart).status).toBe("interrupted");
    expect(row(store, ids.survives).status).toBe("orphaned");
  });

  it("never kills when ps failed, even for a group whose leader may have exited", async () => {
    const store = openStore();
    const killed: number[] = [];
    const { manager } = harness({
      store,
      deps: {
        isGroupAlive: () => true,
        readGroupLeader: () => {
          throw new LeaderProbeError("ps failed for pid 4242: spawn /bin/ps ENOENT");
        },
        killGroup: (pgid) => {
          killed.push(pgid);
          return true;
        },
      },
    });
    const id = insert(store, "running", 4242);
    expect(await manager.reapOrphans()).toEqual([{ sessionId: id, pgid: 4242, status: "orphaned", reason: "reap_error" }]);
    expect(killed).toEqual([]);
    expect(row(store, id).status).toBe("orphaned");
  });

  it("never kills a claude leader whose start time differs from the recorded one", async () => {
    const store = openStore();
    const killed: number[] = [];
    const { manager } = harness({
      store,
      deps: {
        isGroupAlive: () => true,
        readGroupLeader: () => ({ status: "present", command: "claude", startedAtMs: STARTED_MS + 1_001 }),
        killGroup: (pgid) => {
          killed.push(pgid);
          return true;
        },
      },
    });
    const id = insert(store, "running", 4243);
    expect(await manager.reapOrphans()).toEqual([{ sessionId: id, pgid: 4243, status: "interrupted", reason: "pgid_reused" }]);
    expect(killed).toEqual([]);
  });

  it("returns the running reap to a concurrent caller instead of reaping twice", async () => {
    const store = openStore();
    let reads = 0;
    const { manager } = harness({
      store,
      deps: {
        isGroupAlive: () => true,
        readGroupLeader: () => {
          reads++;
          return { status: "present", command: "/usr/bin/vim", startedAtMs: STARTED_MS };
        },
      },
    });
    insert(store, "running", 4244);
    const first = manager.reapOrphans();
    expect(manager.reapOrphans()).toBe(first);
    expect(await first).toHaveLength(1);
    expect(reads).toBe(1);
    expect(events(store, "session_status")).toHaveLength(1);
    expect(await manager.reapOrphans()).toEqual([]);
  });

  it("leaves sessions this manager is running alone", async () => {
    const { manager, store } = harness();
    const handle = await manager.startSession(startParams());
    expect(await manager.reapOrphans()).toEqual([]);
    expect(row(store, handle.id).status).toBe("starting");
    await manager.stopSession(handle.id);
  });
});

describe("reapOrphans: terminal rows whose kill did not complete (finding B)", () => {
  const STARTED = "2026-10-02T05:30:54.000Z";
  const STARTED_MS = Date.parse(STARTED);
  const FLAGGED_AT = "2026-10-02T06:00:00.000Z";
  const immediate = (fn: () => void): CancelTimer => {
    const t = setImmediate(fn);
    return () => clearImmediate(t);
  };

  function insertFlagged(store: Store, status: string, pgid: number | null, leaderStartedAt: string | null = STARTED): number {
    return Number(
      store
        .prepare(
          "INSERT INTO sessions (agent, status, pgid, sdk_session_id, leader_started_at, kill_incomplete_at) VALUES ('wright', ?, ?, 'sid', ?, ?)",
        )
        .run(status, pgid, leaderStartedAt, FLAGGED_AT).lastInsertRowid,
    );
  }

  it("a live stop whose kill gave up ends failed and flagged; the next kernel's reap kills the group without touching the status", async () => {
    const store = openStore();
    // Kernel A: the group never empties within the deadline.
    const killsA: number[] = [];
    const a: ReturnType<typeof harness> = harness({
      store,
      deps: {
        schedule: immediate,
        isGroupAlive: () => true,
        killGroup: (pgid) => {
          killsA.push(pgid);
          a.children.get(pgid)?.exit(null, "SIGKILL");
          return true;
        },
        readGroupLeader: () => ({ status: "present", command: "claude", startedAtMs: STARTED_MS }),
      },
      script: ({ stream }) => stream.push(msg.init(UUID)),
    });
    const handle = await a.manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    expect(await a.manager.stopSession(handle.id)).toBe("failed");
    expect(await handle.done).toBe("failed");
    const flagged = row(store, handle.id);
    expect(flagged.kill_incomplete_at).not.toBeNull();
    expect(flagged.leader_started_at).toBe(STARTED);
    const statusEventsBefore = events(store, "session_status").length;

    // Kernel B boots: the orphan pass ignores the terminal row, the retry pass kills its group.
    let alive = true;
    const killsB: number[] = [];
    const b = harness({
      store,
      deps: {
        schedule: immediate,
        isGroupAlive: () => alive,
        readGroupLeader: () => ({ status: "present", command: "claude", startedAtMs: STARTED_MS }),
        killGroup: (pgid) => {
          killsB.push(pgid);
          alive = false;
          return true;
        },
      },
    });
    expect(await b.manager.reapOrphans()).toEqual([]);
    expect(killsB).toEqual([handle.pgid]);
    expect(row(store, handle.id).status).toBe("failed");
    expect(row(store, handle.id).kill_incomplete_at).toBeNull();
    expect(events(store, "session_status")).toHaveLength(statusEventsBefore);
    expect(events(store, "session_kill_retried").map((e) => [e.session_id, e.payload])).toEqual([
      [handle.id, { status: "failed", reason: "group_killed", pgid: handle.pgid }],
    ]);
    // Confirmed gone: never selected again.
    expect(await b.manager.reapOrphans()).toEqual([]);
    expect(events(store, "session_kill_retried")).toHaveLength(1);
    expect(killsB).toHaveLength(1);
  });

  it("re-checks identity, never kills an unproven group, clears only confirmed rows and keeps reaps bounded", async () => {
    const store = openStore();
    const alive = new Set([300, 400, 1000, 1100, 1200]);
    const present = (command: string, startedAtMs = STARTED_MS): GroupLeader => ({ status: "present", command, startedAtMs });
    const leaders: Record<number, GroupLeader | "ps_failed"> = {
      300: present("/usr/bin/vim"), // pgid reused: foreign
      400: present("claude"), // still ours
      1000: present("claude"), // no recorded start time
      1100: "ps_failed",
      1200: present("claude"), // never empties
    };
    const killed: number[] = [];
    const { manager } = harness({
      store,
      deps: {
        schedule: immediate,
        isGroupAlive: (pgid) => alive.has(pgid),
        readGroupLeader: (pgid) => {
          const leader = leaders[pgid];
          if (leader === "ps_failed") throw new LeaderProbeError("ps failed for pid 1100");
          return leader ?? { status: "absent" };
        },
        killGroup: (pgid) => {
          killed.push(pgid);
          if (pgid !== 1200) alive.delete(pgid);
          return true;
        },
      },
    });
    const ids = {
      gone: insertFlagged(store, "failed", 200),
      reused: insertFlagged(store, "stopped", 300),
      ours: insertFlagged(store, "failed:auth", 400),
      noPgid: insertFlagged(store, "completed", null),
      noStart: insertFlagged(store, "failed", 1000, null),
      psFailed: insertFlagged(store, "failed", 1100),
      survives: insertFlagged(store, "failed", 1200),
    };
    // Not flagged, or not terminal: never part of the retry pass.
    const unflagged = Number(
      store.prepare("INSERT INTO sessions (agent, status, pgid, leader_started_at) VALUES ('wright', 'failed', 400, ?)").run(STARTED)
        .lastInsertRowid,
    );

    expect(await manager.reapOrphans()).toEqual([]);
    const retried = events(store, "session_kill_retried");
    expect(retried.map((e) => [e.session_id, e.payload.status, e.payload.reason])).toEqual([
      [ids.gone, "failed", "group_gone"],
      [ids.reused, "stopped", "pgid_reused"],
      [ids.ours, "failed:auth", "group_killed"],
      [ids.noPgid, "completed", "no_pgid"],
      [ids.noStart, "failed", "leader_unverified"],
      [ids.psFailed, "failed", "reap_error"],
      [ids.survives, "failed", "kill_incomplete"],
    ]);
    expect(retried.find((e) => e.session_id === ids.psFailed)?.payload.error).toBe("ps failed for pid 1100");
    // Only groups proven to be the session's are signalled.
    expect([...new Set(killed)].sort((x, y) => x - y)).toEqual([400, 1200]);
    // Terminal statuses never change, and no status event is written.
    expect(events(store, "session_status")).toEqual([]);
    for (const [id, status] of [
      [ids.gone, "failed"],
      [ids.reused, "stopped"],
      [ids.ours, "failed:auth"],
      [ids.noPgid, "completed"],
      [ids.noStart, "failed"],
      [ids.psFailed, "failed"],
      [ids.survives, "failed"],
      [unflagged, "failed"],
    ] as const) {
      expect(row(store, id).status).toBe(status);
    }
    // Confirmed gone or foreign ⇒ cleared; may still be ours ⇒ kept.
    for (const id of [ids.gone, ids.reused, ids.ours, ids.noPgid]) expect(row(store, id).kill_incomplete_at).toBeNull();
    for (const id of [ids.noStart, ids.psFailed, ids.survives]) expect(row(store, id).kill_incomplete_at).toBe(FLAGGED_AT);
    expect(events(store, "session_kill_incomplete").map((e) => e.session_id)).toEqual([ids.survives]);

    // The next reap re-examines only the kept rows; one whose group is now gone is cleared.
    alive.delete(1000);
    await manager.reapOrphans();
    expect(events(store, "session_kill_retried").slice(retried.length).map((e) => [e.session_id, e.payload.reason])).toEqual([
      [ids.noStart, "group_gone"],
      [ids.psFailed, "reap_error"],
      [ids.survives, "kill_incomplete"],
    ]);
    expect(row(store, ids.noStart).kill_incomplete_at).toBeNull();
  });

  it("an orphaned row's flag is cleared when the reap marks it interrupted, and a resume spawn records no stale flag", async () => {
    const store = openStore();
    const { manager, calls } = harness({
      store,
      script: ({ stream }) => {
        stream.push(msg.init("sid"));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const id = Number(
      store
        .prepare(
          "INSERT INTO sessions (agent, status, pgid, sdk_session_id, model, loomwright_path, kill_incomplete_at) VALUES ('wright', 'orphaned', 4242, 'sid', 'claude-haiku-4-5', ?, ?)",
        )
        .run(pluginDir, FLAGGED_AT).lastInsertRowid,
    );
    expect(await manager.reapOrphans()).toEqual([{ sessionId: id, pgid: 4242, status: "interrupted", reason: "group_gone" }]);
    expect(row(store, id).kill_incomplete_at).toBeNull();

    // A flag left on an interrupted row (written outside the kernel) is cleared when a new group is recorded.
    store.prepare("UPDATE sessions SET kill_incomplete_at = ? WHERE id = ?").run(FLAGGED_AT, id);
    const handle = await manager.resumeSession(id, { permissionMode: "default", cwd: "/tmp", policy: { allowedTools: [], allowedBashPrefixes: [] } });
    expect(row(store, id).pgid).toBe(calls[0]?.child.pid);
    expect(row(store, id).kill_incomplete_at).toBeNull();
    expect(await handle.done).toBe("completed");
  });
});

describe("process-group kill until gone (fakes)", () => {
  const immediate = (fn: () => void): CancelTimer => {
    const t = setImmediate(fn);
    return () => clearImmediate(t);
  };

  it("records the leader's start time with the pgid", async () => {
    const startedAtMs = Date.parse("2026-10-02T05:30:54.000Z");
    const ok = harness({ deps: { readGroupLeader: () => ({ status: "present", command: "claude", startedAtMs }) } });
    const h1 = await ok.manager.startSession(startParams());
    // The probe is asynchronous: it lands a moment after the start.
    await vi.waitFor(() => expect(row(ok.store, h1.id).leader_started_at).toBe("2026-10-02T05:30:54.000Z"));
    expect(ok.manager.getSession(h1.id)?.leader_started_at).toBe("2026-10-02T05:30:54.000Z");
    await ok.manager.stopSession(h1.id);
  });

  it("records a null leader start time when ps cannot read it, still writing the pgid", async () => {
    let probed!: () => void;
    const settled = new Promise<void>((resolve) => {
      probed = resolve;
    });
    const failing = harness({
      deps: {
        readGroupLeaderAsync: async () => {
          probed();
          throw new LeaderProbeError("ps failed");
        },
      },
    });
    const h2 = await failing.manager.startSession(startParams());
    expect(row(failing.store, h2.id).pgid).toBe(h2.pgid);
    // Only once the failed probe has settled does a null prove anything.
    await settled;
    await new Promise((r) => setImmediate(r));
    expect(row(failing.store, h2.id).leader_started_at).toBeNull();
    await failing.manager.stopSession(h2.id);
  });

  it("never blocks the start on the leader probe: other work runs first, and the start time lands when it resolves", async () => {
    const started: string[] = [];
    let release!: (leader: GroupLeader) => void;
    const { store, manager } = harness({
      deps: {
        readGroupLeaderAsync: (pgid) => {
          started.push(String(pgid));
          return new Promise<GroupLeader>((resolve) => {
            release = resolve;
          });
        },
      },
    });
    const handle = await manager.startSession(startParams());
    // The pgid is on disk synchronously; the probe was started, not awaited.
    expect(row(store, handle.id).pgid).toBe(handle.pgid);
    expect(started).toEqual([String(handle.pgid)]);
    let ticked = false;
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        ticked = true;
        resolve();
      }),
    );
    expect(ticked).toBe(true);
    expect(row(store, handle.id).leader_started_at).toBeNull();

    release({ status: "present", command: "claude", startedAtMs: Date.parse("2026-10-02T05:30:54.000Z") });
    await vi.waitFor(() => expect(row(store, handle.id).leader_started_at).toBe("2026-10-02T05:30:54.000Z"));
    await manager.stopSession(handle.id);
  });

  it("swallows a probe that resolves after the store was closed", async () => {
    const store = new Store({ dataDir: join(tmp, "data-closed") });
    let release!: (leader: GroupLeader) => void;
    const { manager } = harness({
      store,
      deps: {
        readGroupLeaderAsync: () =>
          new Promise<GroupLeader>((resolve) => {
            release = resolve;
          }),
      },
    });
    const handle = await manager.startSession(startParams());
    await manager.stopSession(handle.id);
    store.close();
    // An unhandled rejection here would fail the run.
    release({ status: "present", command: "claude", startedAtMs: Date.parse("2026-10-02T05:30:54.000Z") });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 0));
  });

  /**
   * A harness whose `killGroup` always reports "signalled" (the group still has
   * members) and kills the fake CLI, so only `isGroupAlive` says when the group is gone.
   */
  function stubbornHarness(isGroupAlive: (pgid: number) => boolean) {
    const kills: number[] = [];
    const h: ReturnType<typeof harness> = harness({
      deps: {
        schedule: immediate,
        isGroupAlive,
        killGroup: (pgid) => {
          kills.push(pgid);
          h.children.get(pgid)?.exit(null, "SIGKILL");
          return true;
        },
      },
      script: ({ stream }) => stream.push(msg.init(UUID)),
    });
    return { ...h, kills };
  }

  it("stop re-kills a group that still answers after the first SIGKILL (a child forked during it)", async () => {
    let probes = 0;
    const { manager, kills, store } = stubbornHarness(() => ++probes <= 2);
    const handle = await manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    expect(await manager.stopSession(handle.id)).toBe("stopped");
    expect(await handle.done).toBe("stopped");
    // SIGKILL, probe (alive), SIGKILL, probe (alive), SIGKILL, probe (gone); never signalled after that.
    expect(kills).toEqual([handle.pgid, handle.pgid, handle.pgid]);
    expect(events(store, "session_kill_incomplete")).toEqual([]);
  });

  it("gives up at the deadline with session_kill_incomplete, and stop finishes failed (kill_incomplete), never stopped", async () => {
    const { manager, kills: killed, store } = stubbornHarness(() => true);
    const handle = await manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    expect(await manager.stopSession(handle.id)).toBe("failed");
    expect(await handle.done).toBe("failed");
    const incomplete = events(store, "session_kill_incomplete");
    expect(incomplete.length).toBeGreaterThanOrEqual(1);
    expect(incomplete[0]?.payload).toEqual({ pgid: handle.pgid, deadline_ms: 2_000 });
    // Bounded: 2 000 ms / 25 ms = 80 re-kills after the first, per kill call.
    expect(killed.length).toBeLessThanOrEqual(81 * incomplete.length);
    expect(row(store, handle.id).status).toBe("failed");
    const terminal = events(store, "session_status").filter((e) => e.payload.from === "running");
    expect(terminal.map((e) => e.payload)).toEqual([
      {
        from: "running",
        to: "failed",
        reason: "kill_incomplete",
        cause: { to: "stopped", reason: "stop_requested" },
        pgid: handle.pgid,
      },
    ]);
  });

  it("a session whose result succeeded but whose group outlives the cleanup ends failed (kill_incomplete), not completed", async () => {
    const kills: number[] = [];
    const h: ReturnType<typeof harness> = harness({
      deps: {
        schedule: immediate,
        isGroupAlive: () => true,
        killGroup: (pgid) => {
          kills.push(pgid);
          h.children.get(pgid)?.exit(null, "SIGKILL");
          return true;
        },
      },
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.success());
      },
    });
    const handle = await h.manager.startSession(startParams());
    expect(await handle.done).toBe("failed");
    expect(events(h.store, "session_status").at(-1)?.payload).toMatchObject({
      from: "running",
      to: "failed",
      reason: "kill_incomplete",
      cause: { to: "completed", reason: "result_success" },
    });
    expect(events(h.store, "session_kill_incomplete").length).toBeGreaterThanOrEqual(1);
  });
});

// ---- AC6: resume ----------------------------------------------------------------

describe("resumeSession (AC6)", () => {
  const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const resumeParams = { permissionMode: "default" as const, cwd: "/tmp", policy: { allowedTools: [], allowedBashPrefixes: [] } };

  function interrupted(store: Store, overrides: { status?: string; sid?: string | null } = {}): number {
    return Number(
      store
        .prepare(
          "INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path, pgid) VALUES ('wright', ?, ?, 'claude-haiku-4-5', ?, 4242)",
        )
        .run(overrides.status ?? "interrupted", overrides.sid === undefined ? SID : overrides.sid, pluginDir).lastInsertRowid,
    );
  }

  // Review of #417: a resume attempt whose first result is a failed confirmation must not leave a held input (and its
  // up-to-2-hour ceiling timer) behind on the discarded attempt, where it would later record `session_input_released`.
  it("a failed resume attempt that reported background work leaves no hold behind (D68)", async () => {
    const store = openStore();
    const timers: { fn: () => void; ms: number }[] = [];
    const schedule = (fn: () => void, ms: number) => {
      const t = { fn, ms };
      timers.push(t);
      return () => {
        const i = timers.indexOf(t);
        if (i >= 0) timers.splice(i, 1);
      };
    };
    const bg = { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1", task_type: "local_bash", description: "wave-build" }] } as unknown as SDKMessage;
    const { manager } = harness({
      store,
      deps: { schedule },
      script: ({ stream }, n) => {
        stream.push(msg.init(SID));
        if (n === 1) {
          stream.push(bg);
          stream.push(msg.errorResult(["No conversation found with session ID"]));
        } else stream.push(msg.success());
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("completed");
    expect(timers.filter((t) => t.ms === 7_200_000)).toEqual([]);
    const held = store.prepare<[number], { kind: string }>("SELECT kind FROM events WHERE session_id = ? AND kind LIKE 'session_input_%'").all(id);
    expect(held).toEqual([]);
  });

  it("drops a CLI context count from a failed attempt that answers after the resumed attempt's result (PR #451 review)", async () => {
    const store = openStore();
    const answers: ((v: { totalTokens: number; rawMaxTokens: number }) => void)[] = [];
    const { manager, calls } = harness({
      store,
      script: ({ stream }, n) => {
        Object.assign(stream, { getContextUsage: () => new Promise((resolve) => answers.push(resolve)) });
        stream.push(msg.init(SID));
        if (n === 1) stream.push(msg.errorResult(["No conversation found with session ID"]));
        if (n === 2) {
          stream.push(msg.assistant());
          stream.push(msg.success());
        }
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("completed");
    expect(calls).toHaveLength(2);
    expect(answers).toHaveLength(2);
    // The resumed attempt's count lands first; the dead attempt's count, asked at an older result, arrives last.
    answers[1]?.({ totalTokens: 900, rawMaxTokens: 200000 });
    await new Promise((r) => setImmediate(r));
    answers[0]?.({ totalTokens: 100, rawMaxTokens: 200000 });
    await new Promise((r) => setImmediate(r));
    expect(events(store, SESSION_CONTEXT_EVENT).map((e) => e.payload.tokens)).toEqual([900]);
  });

  it("retries up to 3 attempts with backoff, recording each failure's full error text", async () => {
    const longMessage = `resume failed: ${"x".repeat(5_000)} END`;
    const store = openStore();
    const { manager, calls, delays, killed } = harness({
      store,
      stderr: "minified stack noise\n",
      script: ({ stream }, n) => {
        if (n === 1) stream.fail(new Error(longMessage));
        if (n === 2) {
          stream.push(msg.init(SID));
          stream.push(msg.errorResult(["No conversation found with session ID"]));
        }
        if (n === 3) {
          stream.push(msg.init(SID));
          stream.push(msg.assistant());
          stream.push(msg.success());
        }
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("completed");

    expect(calls).toHaveLength(3);
    expect(delays).toEqual([1_000, 2_000]);
    for (const call of calls) {
      expect(call.options.resume).toBe(SID);
      expect(call.options).not.toHaveProperty("sessionId");
      expect(call.options.settingSources).toEqual([]);
      expect(call.options.strictMcpConfig).toBe(true);
      expect(call.options.plugins).toEqual([{ type: "local", path: pluginDir }]);
      expect(call.options.model).toBe("claude-haiku-4-5");
      expect(call.options.permissionMode).toBe("default");
      expect(call.options.includeHookEvents).toBe(true);
      expect(call.options.env).toEqual({
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: SECRET,
        LOOMWRIGHT_HOST_MODE: "1",
        LOOMWRIGHT_HOST_STATE_DIR: stateDirOf(id),
        ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
      });
      expect(call.options.hooks?.PreToolUse).toHaveLength(1);
    }
    expect((await firstPrompt(calls[0] as QueryCall)).message).toEqual({ role: "user", content: [{ type: "text", text: DEFAULT_RESUME_PROMPT }, { type: "text", text: LAST_LINE }] });

    const failures = events(store, "session_resume_failed");
    expect(failures).toHaveLength(2);
    expect(failures[0]?.payload).toMatchObject({ attempt: 1, error: longMessage, stderr: "minified stack noise\n" });
    expect(failures[0]?.payload.stack).toContain(longMessage.slice(0, 50));
    expect(failures[1]?.payload).toMatchObject({ attempt: 2 });
    expect(failures[1]?.payload.error).toContain("No conversation found with session ID");
    // Each failed attempt's group is killed.
    expect(killed.map(([p]) => p)).toEqual(expect.arrayContaining([calls[0]?.child.pid, calls[1]?.child.pid]));
    expect(row(store, id).status).toBe("completed");
  });

  it("marks the session failed (resume_failed) after 3 failing attempts", async () => {
    const store = openStore();
    const { manager, calls, delays } = harness({
      store,
      script: ({ stream }, n) => stream.fail(new Error(`attempt ${n} broke`)),
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("failed");
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([1_000, 2_000]);
    expect(events(store, "session_resume_failed").map((e) => e.payload.error)).toEqual([
      "attempt 1 broke",
      "attempt 2 broke",
      "attempt 3 broke",
    ]);
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ to: "failed", reason: "resume_failed" });
  });

  it("does not retry an auth failure during resume", async () => {
    const store = openStore();
    const { manager, calls, delays } = harness({
      store,
      script: ({ stream }) => {
        stream.push(msg.init(SID));
        stream.push(msg.apiRetry401());
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("failed:auth");
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
    expect(events(store, "notify")).toHaveLength(1);
    expect(events(store, "session_resume_failed")).toHaveLength(0);
  });

  /** Leader probes for a recorded group that is still alive. */
  const claudeLeader = (startedAtMs = Date.parse("2026-10-02T05:30:54.000Z")): GroupLeader => ({
    status: "present",
    command: "claude",
    startedAtMs,
  });

  it("refuses an interrupted row whose group is alive and not proven foreign, and marks it orphaned (no second CLI)", async () => {
    const cases: [string, Partial<SessionManagerDeps>, string][] = [
      ["no recorded start time", { readGroupLeader: () => claudeLeader() }, "leader_unverified"],
      ["leader gone, group alive", { readGroupLeader: () => ({ status: "absent" }) }, "group_alive"],
      [
        "ps failed",
        {
          readGroupLeader: () => {
            throw new LeaderProbeError("ps failed for pid 4242: timeout");
          },
        },
        "reap_error",
      ],
    ];
    for (const [name, deps, reason] of cases) {
      const store = new Store({ dataDir: join(tmp, `data-${reason}`) });
      stores.push(store);
      const { manager, calls, spawnCalls } = harness({ store, deps: { isGroupAlive: () => true, ...deps } });
      const id = interrupted(store);
      const err = await manager.resumeSession(id, resumeParams).catch((e: unknown) => e);
      expect((err as SessionError).code, name).toBe("not_resumable");
      expect(calls, name).toHaveLength(0);
      expect(spawnCalls, name).toHaveLength(0);
      expect(row(store, id).status, name).toBe("orphaned");
      expect(events(store, "session_status").at(-1)?.payload, name).toMatchObject({
        from: "interrupted",
        to: "orphaned",
        reason,
        pgid: 4242,
        by: "resume",
      });
      // Refused again while it holds, with an event, and no further status change.
      const again = await manager.resumeSession(id, resumeParams).catch((e: unknown) => e);
      expect((again as SessionError).code, name).toBe("not_resumable");
      expect(events(store, "session_resume_refused").map((e) => e.payload.reason), name).toEqual([reason]);
      expect(events(store, "session_status"), name).toHaveLength(1);
    }
  });

  it("resumes a row whose live group is proven foreign (pgid_reused)", async () => {
    const store = openStore();
    const { manager, calls } = harness({
      store,
      deps: { isGroupAlive: () => true, readGroupLeader: () => ({ status: "present", command: "/usr/bin/vim", startedAtMs: 0 }) },
      script: ({ stream }) => {
        stream.push(msg.init(SID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const id = interrupted(store);
    expect(await (await manager.resumeSession(id, resumeParams)).done).toBe("completed");
    expect(calls).toHaveLength(1);
  });

  it("resumes an orphaned row once its group is gone, moving it back to interrupted first", async () => {
    const store = openStore();
    let groupAlive = true;
    const { manager, calls } = harness({
      store,
      deps: { isGroupAlive: () => groupAlive, readGroupLeader: () => claudeLeader() },
      script: ({ stream }) => {
        stream.push(msg.init(SID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const id = interrupted(store, { status: "orphaned" });
    const err = await manager.resumeSession(id, resumeParams).catch((e: unknown) => e);
    expect((err as SessionError).code).toBe("not_resumable");
    expect(calls).toHaveLength(0);
    expect(row(store, id).status).toBe("orphaned");

    groupAlive = false;
    expect(await (await manager.resumeSession(id, resumeParams)).done).toBe("completed");
    expect(calls).toHaveLength(1);
    expect(events(store, "session_status").map((e) => [e.payload.from, e.payload.to, e.payload.reason])).toEqual([
      ["orphaned", "interrupted", "group_gone"],
      ["interrupted", "starting", "resume_attempt"],
      ["starting", "running", undefined],
      ["running", "completed", "result_success"],
    ]);
  });

  it("a late leader probe of an earlier attempt never overwrites a later attempt's start time", async () => {
    const store = openStore();
    const pending = new Map<number, (leader: GroupLeader) => void>();
    const { manager, calls } = harness({
      store,
      deps: {
        readGroupLeaderAsync: (pgid) =>
          new Promise<GroupLeader>((resolve) => {
            pending.set(pgid, resolve);
          }),
      },
      script: ({ stream }, n) => {
        if (n === 1) stream.fail(new Error("resume attempt 1 failed"));
        else {
          stream.push(msg.init(SID));
          stream.push(msg.assistant());
          stream.push(msg.success());
        }
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("completed");
    expect(calls).toHaveLength(2);
    const first = calls[0]?.child.pid as number;
    const second = calls[1]?.child.pid as number;
    expect(row(store, id).pgid).toBe(second);

    const at = (iso: string): GroupLeader => ({ status: "present", command: "claude", startedAtMs: Date.parse(iso) });
    pending.get(second)?.(at("2026-10-02T06:00:00.000Z"));
    await vi.waitFor(() => expect(row(store, id).leader_started_at).toBe("2026-10-02T06:00:00.000Z"));
    // The first attempt's probe resolves last: the row no longer records its pgid.
    pending.get(first)?.(at("2026-10-02T05:00:00.000Z"));
    await new Promise((r) => setImmediate(r));
    expect(row(store, id).leader_started_at).toBe("2026-10-02T06:00:00.000Z");
  });

  it("reviewer repro: a spawn-time ps failure, a kernel restart and a reap never let a resume start a second group", async () => {
    const store = openStore();
    // Kernel A: the leader's start time cannot be read at spawn.
    const a = harness({
      store,
      deps: {
        readGroupLeader: () => {
          throw new LeaderProbeError("ps failed");
        },
      },
      script: ({ stream }) => stream.push(msg.init(UUID)),
    });
    const handle = await a.manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("running"));
    // The async probe (the wrapped sync one) has settled by now: a microtask, long before the stream's ticks.
    await new Promise((r) => setImmediate(r));
    expect(row(store, handle.id).leader_started_at).toBeNull();
    // Kernel A dies (its in-memory state is gone; the group lives on). Kernel B boots.
    const pgid = handle.pgid as number;
    const b = harness({
      store,
      deps: { isGroupAlive: (p) => p === pgid, readGroupLeader: () => claudeLeader() },
    });
    expect(await b.manager.reapOrphans()).toEqual([{ sessionId: handle.id, pgid, status: "orphaned", reason: "leader_unverified" }]);
    expect(b.killed).toEqual([]);
    // Resumed in the folder it started in (`startParams`' tmp): another one is refused `cwd_changed` before the group check.
    const err = await b.manager.resumeSession(handle.id, { ...resumeParams, cwd: tmp }).catch((e: unknown) => e);
    expect((err as SessionError).code).toBe("not_resumable");
    expect(b.calls).toHaveLength(0);
    expect(b.spawnCalls).toHaveLength(0);
  });

  it("stops with failed (kill_incomplete) instead of launching the next attempt when a failed attempt's group outlives the kill", async () => {
    const store = openStore();
    const immediate = (fn: () => void): CancelTimer => {
      const t = setImmediate(fn);
      return () => clearImmediate(t);
    };
    const spawned = new Set<number>();
    const { manager, calls, delays } = harness({
      store,
      deps: {
        schedule: immediate,
        // The row's old group (4242) is gone; every attempt's new group never empties.
        isGroupAlive: (pgid) => spawned.has(pgid),
        killGroup: () => true,
      },
      script: ({ stream, child }) => {
        spawned.add(child.pid);
        stream.fail(new Error("resume broke"));
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("failed");
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
    expect(events(store, "session_resume_failed")).toHaveLength(1);
    expect(events(store, "session_kill_incomplete").length).toBeGreaterThanOrEqual(1);
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({
      to: "failed",
      reason: "kill_incomplete",
      cause: { to: "failed", reason: "resume_attempt_failed" },
      pgid: calls[0]?.child.pid,
    });
  });

  it("does not retry a first attempt whose launch threw after spawning a group that outlives the kill", async () => {
    const store = openStore();
    const immediate = (fn: () => void): CancelTimer => {
      const t = setImmediate(fn);
      return () => clearImmediate(t);
    };
    const spawned = new Set<number>();
    const { manager, calls } = harness({
      store,
      deps: { schedule: immediate, isGroupAlive: (pgid) => spawned.has(pgid), killGroup: () => true },
      script: ({ child }) => {
        spawned.add(child.pid);
        throw new Error("query() threw after the spawn");
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("failed");
    expect(calls).toHaveLength(1);
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ to: "failed", reason: "kill_incomplete" });
  });

  it("a stop during the resume backoff ends stopped and launches no further attempt", async () => {
    const store = openStore();
    let release: (() => void) | undefined;
    const { manager, calls } = harness({
      store,
      deps: {
        sleep: () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      },
      script: ({ stream }) => stream.fail(new Error("resume broke")),
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    await vi.waitFor(() => expect(release).not.toBe(undefined));
    expect(await manager.stopSession(id)).toBe("stopped");
    release?.();
    expect(await handle.done).toBe("stopped");
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(1);
    expect(events(store, "session_resume_failed").map((e) => e.payload.attempt)).toEqual([1]);
    expect(row(store, id).status).toBe("stopped");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "starting", to: "stopped", reason: "stop_requested" });
  });

  it("retries after a first attempt whose launch threw synchronously once its group is confirmed gone", async () => {
    const store = openStore();
    const { manager, calls, delays, killed } = harness({
      store,
      script: ({ stream }, n) => {
        if (n === 1) throw new Error("query() threw after the spawn");
        stream.push(msg.init(SID));
        stream.push(msg.assistant());
        stream.push(msg.success());
      },
    });
    const id = interrupted(store);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(handle.pgid).toBeUndefined();
    expect(await handle.done).toBe("completed");
    expect(calls).toHaveLength(2);
    expect(delays).toEqual([1_000]);
    expect(killed.map(([p]) => p)).toContain(calls[0]?.child.pid);
    expect(events(store, "session_resume_failed").map((e) => e.payload)).toEqual([
      { attempt: 1, error: "query() threw after the spawn", stack: expect.stringContaining("query() threw after the spawn"), stderr: null },
    ]);
    expect(row(store, id).status).toBe("completed");
    expect(events(store, "session_status").at(-1)?.payload).toEqual({ from: "running", to: "completed", reason: "result_success" });
  });

  it("a reap that awaited a kill never overwrites a row a resume took meanwhile", async () => {
    const store = openStore();
    let alive = true;
    let releaseKill: (() => void) | undefined;
    const { manager } = harness({
      store,
      deps: {
        isGroupAlive: () => alive,
        readGroupLeader: () => ({ status: "absent" }),
        killGroup: () => true,
        // The reaper's first kill-until-gone sleep (25 ms) waits here until released.
        schedule: (fn, ms) => {
          if (releaseKill === undefined && ms === 25) {
            releaseKill = fn;
            return () => {};
          }
          const t = setImmediate(fn);
          return () => clearImmediate(t);
        },
      },
      script: ({ stream }) => stream.push(msg.init(SID)),
      endOnInputEnd: false,
    });
    const id = interrupted(store, { status: "orphaned" });
    const reap = manager.reapOrphans();
    await vi.waitFor(() => expect(releaseKill).not.toBe(undefined));
    // The group goes away by itself while the reaper waits; a resume takes the row.
    alive = false;
    const handle = await manager.resumeSession(id, resumeParams);
    expect(["starting", "running"]).toContain(row(store, id).status);
    releaseKill?.();
    expect(await reap).toEqual([]);
    expect(events(store, "session_status").filter((e) => e.payload.to === "interrupted")).toHaveLength(1);
    await vi.waitFor(() => expect(row(store, id).status).toBe("running"));
    expect(await manager.stopSession(handle.id)).toBe("stopped");
  });

  it("refuses rows that are not interrupted, have no SDK session id, or do not exist", async () => {
    const store = openStore();
    const { manager, calls } = harness({ store });
    for (const id of [interrupted(store, { status: "completed" }), interrupted(store, { sid: null }), interrupted(store, { status: "running" })]) {
      const err = await manager.resumeSession(id, resumeParams).catch((e: unknown) => e);
      expect((err as SessionError).code).toBe("not_resumable");
    }
    expect(((await manager.resumeSession(9_999, resumeParams).catch((e: unknown) => e)) as SessionError).code).toBe("not_found");
    const bypass = await manager
      .resumeSession(interrupted(store), { ...resumeParams, permissionMode: "bypassPermissions" } as never)
      .catch((e: unknown) => e);
    expect((bypass as SessionError).code).toBe("forbidden_permission_mode");
    expect(calls).toHaveLength(0);
  });
});

// ---- AC7: auth failure --------------------------------------------------------------

describe("auth failure (AC7)", () => {
  function capturingSchedule() {
    const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      if (ms !== 30_000) {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      }
      const timer = { ms, fn, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    };
    return { timers, schedule };
  }

  it("fails the session on the first api_retry 401: failed:auth, one notify, abort, kill after the timeout", async () => {
    const { timers, schedule } = capturingSchedule();
    const { manager, calls, store, killed } = harness({
      deps: { schedule },
      endOnInputEnd: false,
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.apiRetry401(1));
        stream.push(msg.apiRetry401(2)); // the CLI keeps retrying; the kernel does not wait
      },
    });
    const handle = await manager.startSession(startParams());
    const call = calls[0] as QueryCall;
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("failed:auth"));

    expect(call.options.abortController?.signal.aborted).toBe(true);
    const notify = events(store, "notify");
    expect(notify).toHaveLength(1);
    expect(notify[0]?.payload).toEqual({
      reason: "auth_failed",
      provider: "stub-provider",
      account: "owner@example.test",
      error_status: 401,
      error: "authentication_failed",
    });
    for (const e of events(store)) expect(e.raw).not.toContain(SECRET);
    expect(await inputEndedWithin(call, 0)).toBe(true);

    // The stream never ends; the kernel's own timer kills the group.
    expect(timers.map((t) => t.ms)).toEqual([30_000]);
    expect(killed).toEqual([]);
    timers[0]?.fn();
    expect(killed).toEqual([[handle.pgid, "SIGKILL"]]);
    expect(await handle.done).toBe("failed:auth");
    expect(events(store, "notify")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("concurrent kills share one run, and a run that gave up (kill_incomplete) is retried by the next caller", async () => {
    const authTimers: (() => void)[] = [];
    let stubborn = true;
    let kills = 0;
    const { manager, calls, store } = harness({
      endOnInputEnd: false,
      deps: {
        schedule: (fn, ms) => {
          if (ms === 30_000) {
            authTimers.push(fn);
            return () => {};
          }
          const t = setImmediate(fn);
          return () => clearImmediate(t);
        },
        isGroupAlive: () => stubborn,
        killGroup: () => {
          kills++;
          return true;
        },
      },
      script: ({ stream }) => {
        // The query's close() does not end the stream here: the session stays live after the first kill.
        stream.close = () => {
          stream.closeCalls++;
        };
        stream.push(msg.init(UUID));
        stream.push(msg.apiRetry401());
      },
    });
    const handle = await manager.startSession(startParams());
    await vi.waitFor(() => expect(authTimers).toHaveLength(1));
    // Two callers at once: one shared kill-until-gone run (81 SIGKILLs to the deadline), not two.
    authTimers[0]?.();
    authTimers[0]?.();
    expect(await handle.done).toBe("failed:auth");
    expect(kills).toBe(81);
    expect(events(store, "session_kill_incomplete").map((e) => e.payload)).toEqual([{ pgid: handle.pgid, deadline_ms: 2_000 }]);
    expect(row(store, handle.id).kill_incomplete_at).not.toBeNull();

    // The next caller (the post-stream cleanup) starts a new run, which now confirms the group gone.
    stubborn = false;
    (calls[0] as QueryCall).stream.end();
    await vi.waitFor(() => expect(row(store, handle.id).kill_incomplete_at).toBeNull());
    expect(kills).toBe(82);
    expect(events(store, "session_kill_incomplete")).toHaveLength(1);
    expect(row(store, handle.id).status).toBe("failed:auth");
    expect(events(store, "session_status").filter((e) => e.payload.to === "failed:auth")).toHaveLength(1);
  });

  it("treats an assistant authentication_failed error the same way", async () => {
    const { manager, store } = harness({
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.assistantAuthError());
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed:auth");
    expect(events(store, "notify")).toHaveLength(1);
    expect(events(store, "notify")[0]?.payload).toMatchObject({ error_status: null, error: "authentication_failed" });
  });

  it("never arms the auth timer for a healthy session", async () => {
    const { timers, schedule } = capturingSchedule();
    const { manager } = harness({
      deps: { schedule },
      script: ({ stream }) => {
        stream.push(msg.init(UUID));
        stream.push(msg.success());
      },
    });
    expect(await (await manager.startSession(startParams())).done).toBe("completed");
    expect(timers).toEqual([]);
  });

  const buildEnvFailures: [string, () => Error, string][] = [
    ["AuthProviderError missing", () => new AuthProviderError("missing", "stub-provider", "not found"), "missing"],
    ["AuthProviderError invalid_shape", () => new AuthProviderError("invalid_shape", "stub-provider", "cut off"), "invalid_shape"],
    ["KeychainError", () => new KeychainError("loomwright-studio-oauth", 51, null), "keychain_error"],
    ["any other error", () => new Error("env build broke"), "auth_env_error"],
  ];
  for (const [name, makeError, code] of buildEnvFailures) {
    it(`spawns nothing on ${name}: failed:auth row, one notify, rethrown`, async () => {
      const error = makeError();
      const { manager, calls, spawnCalls, store } = harness({
        options: {
          authProvider: stubProvider({
            buildEnv: () => {
              throw error;
            },
          }),
        },
      });
      await expect(manager.startSession(startParams())).rejects.toBe(error);
      expect(calls).toHaveLength(0);
      expect(spawnCalls).toHaveLength(0);
      const rows = store.prepare<[], SessionRow>("SELECT * FROM sessions").all();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "failed:auth", pgid: null, loomwright_path: pluginDir });
      const notify = events(store, "notify");
      expect(notify).toHaveLength(1);
      expect(notify[0]?.payload).toEqual({
        provider: "stub-provider",
        account: "owner@example.test",
        reason: "auth_failed",
        code,
      });
    });
  }
});

// ---- AC8 / D32: which Loomwright, its contract and host mode -------------------------

describe("Loomwright install, contract and host mode (D32)", () => {
  it("hostSwitchCollision re-checks the names at launch: a refused name is a collision even when the auth env lacks it, and an auth-set name collides (defence in depth)", () => {
    const hostSwitch = (env: string, state_dir_env: string) => ({ env, state_dir_env, effect: "" });
    // Contract validation already refuses these names; the launch check must refuse them on its own too.
    for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "BASH_ENV", "PYTHONPATH", "GIT_SSH_COMMAND", "FTP_PROXY", "ENABLE_TOOL_SEARCH"]) {
      for (const sw of [hostSwitch(name, "TEST_HOST_STATE"), hostSwitch("TEST_HOST_FLAG", name)]) {
        expect(hostSwitchCollision({}, sw), name).toEqual({ name, why: expect.stringContaining("which a contract may never set") });
      }
    }
    expect(hostSwitchCollision({ TEST_HOST_STATE: "x" }, hostSwitch("TEST_HOST_FLAG", "TEST_HOST_STATE"))).toEqual({
      name: "TEST_HOST_STATE",
      why: "which the auth provider sets in the session's environment",
    });
    expect(hostSwitchCollision({ OTHER: "x" }, hostSwitch("LOOMWRIGHT_HOST_MODE", "LOOMWRIGHT_HOST_STATE_DIR"))).toBeUndefined();
    expect(hostSwitchCollision({}, hostSwitch("TEST_HOST_FLAG", "TEST_HOST_STATE"))).toBeUndefined();
  });

  const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const resumeParams = { permissionMode: "default" as const, cwd: "/tmp", policy: { allowedTools: [], allowedBashPrefixes: [] } };

  /** An `installed_plugins.json` under the test's temp dir (never the real home file). */
  function installedPlugins(plugins: Parameters<typeof writeInstalledPlugins>[1]): string {
    return writeInstalledPlugins(join(tmp, "claude", "plugins", "installed_plugins.json"), plugins);
  }

  /** A harness with no configured path (the active install from `file`), and spies on admission and auth. */
  function activeHarness(file: string, h: HarnessOptions = {}) {
    const admission = vi.fn((): AdmissionDecision => ({ admitted: true }));
    const buildEnv = vi.fn(() => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: SECRET }));
    let n = 0;
    const r = harness({
      ...h,
      options: { loomwrightPath: undefined, installedPluginsPath: file, authProvider: stubProvider({ buildEnv }), admission, ...h.options },
      deps: { randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, ...h.deps },
    });
    return { ...r, admission, buildEnv };
  }

  function refusals(store: Store) {
    return events(store, "session_refused").map((e) => ({ session_id: e.session_id, payload: e.payload }));
  }

  async function refusal(p: Promise<unknown>): Promise<LoomwrightSessionError> {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LoomwrightSessionError);
    expect(err).toBeInstanceOf(SessionError);
    return err as LoomwrightSessionError;
  }

  function thrown(fn: () => unknown): unknown {
    try {
      fn();
    } catch (e) {
      return e;
    }
    return undefined;
  }

  function interruptedAt(store: Store, installPath: string, sid: string = SID): number {
    return Number(
      store
        .prepare("INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path, pgid) VALUES ('wright', 'interrupted', ?, 'claude-haiku-4-5', ?, 4242)")
        .run(sid, installPath).lastInsertRowid,
    );
  }

  it("AC1: loads the install installed_plugins.json names (17.2.0), never a newer cache folder (99.0.0)", async () => {
    const cache = join(tmp, "cache", "atelier", "loomwright");
    const active = writeLoomwrightInstall(join(cache, "17.2.0"));
    // Newer, and with a valid contract of its own: still never loaded.
    writeLoomwrightInstall(join(cache, "99.0.0"), { ...fixtureContract(), plugin_version: "99.0.0" });
    const file = installedPlugins({ "loomwright@atelier": [userEntry(active, "17.2.0")] });
    const { manager, calls, store } = activeHarness(file, { script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams());
    await handle.done;
    expect(row(store, handle.id).loomwright_path).toBe(active);
    expect(calls[0]?.options.plugins).toEqual([{ type: "local", path: active }]);
    expect(manager.loomwrightStatus()).toEqual({ status: "ok", install_path: active, plugin_version: "17.2.0", contract_schema_version: 1, host_switch: true });
  });

  it("resolves with the session's cwd as the project: a local-scope entry applies only to its own project", async () => {
    const user = writeLoomwrightInstall(join(tmp, "installs", "user"));
    const local = writeLoomwrightInstall(join(tmp, "installs", "local"));
    const project = join(tmp, "work");
    mkdirSync(project);
    const file = installedPlugins({
      "loomwright@atelier": [userEntry(user, "17.2.0"), { scope: "local", installPath: local, version: "17.2.0", projectPath: project }],
    });
    const { manager, store } = activeHarness(file, { script: ({ stream }) => stream.push(msg.success()) });
    const inProject = await manager.startSession(startParams({ cwd: project }));
    await inProject.done;
    const elsewhere = await manager.startSession(startParams());
    await elsewhere.done;
    expect(row(store, inProject.id).loomwright_path).toBe(local);
    expect(row(store, elsewhere.id).loomwright_path).toBe(user);
  });

  it("prefers a configured path, resolved to absolute, with or without installed_plugins.json", () => {
    const configured = makePluginVersion(join(tmp, "configured"), "dev");
    const missing = join(tmp, "nowhere", "installed_plugins.json");
    const other = installedPlugins({ "loomwright@atelier": [userEntry(writeLoomwrightInstall(join(tmp, "installs", "17.2.0")), "17.2.0")] });
    expect(resolveSessionLoomwright({ configured, installedPluginsPath: other }).installPath).toBe(configured);
    const rel = relative(process.cwd(), configured);
    expect(isAbsolute(rel)).toBe(false);
    expect(resolveSessionLoomwright({ configured: rel, installedPluginsPath: missing }).installPath).toBe(configured);
    expect(resolveSessionLoomwright({ configured: `${configured}/.`, installedPluginsPath: missing }).installPath).toBe(configured);
    expect(resolveSessionLoomwright({ configured, installedPluginsPath: missing }).hostSwitch).toMatchObject({
      env: "LOOMWRIGHT_HOST_MODE",
      state_dir_env: "LOOMWRIGHT_HOST_STATE_DIR",
    });
  });

  it("never falls back from a configured path without a valid contract", () => {
    const bad = writeLoomwrightInstall(join(tmp, "configured", "broken"), null);
    const file = installedPlugins({ "loomwright@atelier": [userEntry(writeLoomwrightInstall(join(tmp, "installs", "17.2.0")), "17.2.0")] });
    const err = thrown(() => resolveSessionLoomwright({ configured: bad, installedPluginsPath: file }));
    expect(err).toBeInstanceOf(LoomwrightSessionError);
    const e = err as LoomwrightSessionError;
    expect([e.code, e.detail, e.path]).toEqual(["loomwright_contract", "contract_missing", bad]);
  });

  it("maps every adapter reason to one session error code", () => {
    expect(Object.fromEntries(LOOMWRIGHT_CONTRACT_ERROR_REASONS.map((r) => [r, loomwrightSessionErrorCode(r)]))).toEqual({
      contract_missing: "loomwright_contract",
      contract_unreadable: "loomwright_contract",
      contract_not_json: "loomwright_contract",
      contract_invalid: "loomwright_contract",
      contract_schema_too_old: "loomwright_contract",
      no_host_switch: "loomwright_no_host_switch",
      installed_plugins_missing: "loomwright_not_found",
      installed_plugins_unreadable: "loomwright_not_found",
      plugin_settings_unreadable: "loomwright_not_found",
      not_installed: "loomwright_not_found",
      ambiguous_install: "loomwright_not_found",
      install_path_invalid: "loomwright_not_found",
    });
  });

  it("AC2: an active install without capabilities.json refuses the session: loomwright_contract, one session_refused, no row, nothing spawned", async () => {
    const cache = join(tmp, "cache", "atelier", "loomwright");
    // Like the real 17.0.0, which shipped without a contract.
    const active = writeLoomwrightInstall(join(cache, "17.0.0"), null);
    // An older install with a valid contract: never used instead.
    writeLoomwrightInstall(join(cache, "16.9.0"));
    const file = installedPlugins({ "loomwright@atelier": [userEntry(active, "17.0.0")] });
    const h = activeHarness(file);
    const err = await refusal(h.manager.startSession(startParams()));
    expect(err.code).toBe("loomwright_contract");
    expect(err.message).toContain(active);
    expect(err.message).toContain("capabilities.json missing");
    expect(h.calls).toEqual([]);
    expect(h.children.size).toBe(0);
    expect(sessionCount(h.store)).toBe(0);
    expect(refusals(h.store)).toEqual([{ session_id: null, payload: { reason: "loomwright_contract", detail: "contract_missing", path: active } }]);
    expect(h.admission).not.toHaveBeenCalled();
    expect(h.buildEnv).not.toHaveBeenCalled();
    expect(existsSync(join(tmp, "data", "loomwright-state"))).toBe(false);
    expect(h.manager.loomwrightStatus()).toMatchObject({ status: "error", reason: "contract_missing", path: active });
  });

  it("AC3: a too-old, invalid or non-JSON contract is the same refusal with its own reason", async () => {
    const noVersion = fixtureContract();
    delete noVersion.plugin_version;
    const cases: [string, Parameters<typeof writeLoomwrightInstall>[1], string][] = [
      ["contract_schema_too_old", { ...fixtureContract(), contract_schema_version: 0 }, "contract_schema_version 0"],
      ["contract_invalid", noVersion, "plugin_version"],
      ["contract_not_json", { raw: "{ not json" }, "not JSON"],
    ];
    const store = openStore();
    for (const [detail, contract, text] of cases) {
      const install = writeLoomwrightInstall(join(tmp, "installs", detail), contract);
      const { manager, calls } = harness({ store, options: { loomwrightPath: install } });
      const err = await refusal(manager.startSession(startParams()));
      expect([err.code, err.detail, err.path]).toEqual(["loomwright_contract", detail, install]);
      expect(err.message).toContain(text);
      expect(calls).toEqual([]);
    }
    expect(sessionCount(store)).toBe(0);
    expect(refusals(store).map((r) => r.payload.detail)).toEqual(cases.map(([detail]) => detail));
  });

  it("AC5: with no installed_plugins.json and no configured path, sessions are refused (loomwright_not_found) naming that file", async () => {
    const file = join(tmp, "claude", "plugins", "installed_plugins.json"); // never written
    const h = activeHarness(file);
    const err = await refusal(h.manager.startSession(startParams()));
    expect(err.code).toBe("loomwright_not_found");
    expect(err.message).toContain(file);
    expect(h.calls).toEqual([]);
    expect(h.children.size).toBe(0);
    expect(sessionCount(h.store)).toBe(0);
    expect(refusals(h.store)).toEqual([{ session_id: null, payload: { reason: "loomwright_not_found", detail: "installed_plugins_missing", path: file } }]);
    expect(h.admission).not.toHaveBeenCalled();
    expect(h.manager.loomwrightStatus()).toMatchObject({ status: "error", reason: "installed_plugins_missing", path: file });
  });

  it("AC5: an unparseable installed_plugins.json is refused the same way (installed_plugins_unreadable)", async () => {
    const file = join(tmp, "claude", "plugins", "installed_plugins.json");
    mkdirSync(join(tmp, "claude", "plugins"), { recursive: true });
    writeFileSync(file, "{ not json");
    const h = activeHarness(file);
    const err = await refusal(h.manager.startSession(startParams()));
    expect(err.code).toBe("loomwright_not_found");
    expect(err.message).toContain(file);
    expect(h.calls).toEqual([]);
    expect(sessionCount(h.store)).toBe(0);
    expect(refusals(h.store)).toEqual([{ session_id: null, payload: { reason: "loomwright_not_found", detail: "installed_plugins_unreadable", path: file } }]);
  });

  it("AC6: the child env turns the contract's host switch on, with a 0700 state dir that exists before the spawn", async () => {
    const atSpawn: { dir: string | undefined; exists: boolean; mode: number }[] = [];
    const { manager, calls } = harness({
      // Inside query(), right after the spawn.
      script: ({ stream, options }) => {
        const dir = options.env?.LOOMWRIGHT_HOST_STATE_DIR;
        const exists = dir !== undefined && existsSync(dir);
        atSpawn.push({ dir, exists, mode: exists ? statSync(dir).mode & 0o777 : -1 });
        stream.push(msg.success());
      },
    });
    const handle = await manager.startSession(startParams());
    await handle.done;
    expect(calls[0]?.options.env).toEqual({
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: SECRET,
      LOOMWRIGHT_HOST_MODE: "1",
      LOOMWRIGHT_HOST_STATE_DIR: stateDirOf(handle.id),
      ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
    });
    expect(atSpawn).toEqual([{ dir: stateDirOf(handle.id), exists: true, mode: 0o700 }]);
  });

  it("AC6: the variable names come from the contract: a renamed host switch sets exactly those, never LOOMWRIGHT_HOST_MODE", async () => {
    const renamed = writeLoomwrightInstall(join(tmp, "installs", "renamed"), "renamedHostSwitch");
    expect(readSessionLoomwright(renamed).hostSwitch).toMatchObject({ env: "TEST_HOST_FLAG", state_dir_env: "TEST_HOST_STATE" });
    const { manager, calls } = harness({ options: { loomwrightPath: renamed }, script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams());
    await handle.done;
    expect(calls[0]?.options.env).toEqual({
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: SECRET,
      TEST_HOST_FLAG: "1",
      TEST_HOST_STATE: stateDirOf(handle.id),
      ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
    });
    expect(calls[0]?.options.env).not.toHaveProperty("LOOMWRIGHT_HOST_MODE");
    expect(calls[0]?.options.env).not.toHaveProperty("LOOMWRIGHT_HOST_STATE_DIR");
    expect(existsSync(stateDirOf(handle.id))).toBe(true);
  });

  it("AC6: a resume rebuilds the host env from the contract at the row's loomwright_path, re-creating the same state dir every attempt", async () => {
    const store = openStore();
    // The manager's configured path (`pluginDir`) names LOOMWRIGHT_HOST_MODE: the row's own install wins.
    const renamed = writeLoomwrightInstall(join(tmp, "installs", "renamed"), "renamedHostSwitch");
    const existedAtSpawn: boolean[] = [];
    const { manager, calls } = harness({
      store,
      script: ({ stream, options }, n) => {
        const dir = options.env?.TEST_HOST_STATE;
        existedAtSpawn.push(dir !== undefined && existsSync(dir));
        // Gone before the next attempt: it must be created again.
        if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
        if (n === 1) stream.fail(new Error("attempt 1 broke"));
        else {
          stream.push(msg.init(SID));
          stream.push(msg.assistant());
          stream.push(msg.success());
        }
      },
    });
    const id = interruptedAt(store, renamed);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("completed");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.options.plugins).toEqual([{ type: "local", path: renamed }]);
      expect(call.options.env).toEqual({
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: SECRET,
        TEST_HOST_FLAG: "1",
        TEST_HOST_STATE: stateDirOf(id),
        ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
      });
    }
    expect(existedAtSpawn).toEqual([true, true]);
    expect(row(store, id).loomwright_path).toBe(renamed);
  });

  it("a resume whose recorded install has no contract, or no host switch, is refused before admission, logged with the session's id, the row untouched", async () => {
    const admission = vi.fn((): AdmissionDecision => ({ admitted: true }));
    const { manager, calls, store } = harness({ options: { admission } });
    const cases = [
      [null, "loomwright_contract", "contract_missing"],
      ["noHostSwitch", "loomwright_no_host_switch", "no_host_switch"],
    ] as const;
    for (const [contract, code, detail] of cases) {
      const install = writeLoomwrightInstall(join(tmp, "installs", detail), contract);
      const id = interruptedAt(store, install, `sid-${detail}`);
      const err = await refusal(manager.resumeSession(id, resumeParams));
      expect(err.code).toBe(code);
      expect(err.message).toContain(install);
      expect(refusals(store).at(-1)).toEqual({ session_id: id, payload: { reason: code, detail, path: install } });
      expect(manager.getSession(id)).toMatchObject({ status: "interrupted", loomwright_path: install });
      expect(events(store, "session_status").filter((e) => e.session_id === id)).toEqual([]);
    }
    expect(refusals(store)).toHaveLength(2);
    expect(calls).toEqual([]);
    expect(admission).not.toHaveBeenCalled();
  });

  it("AC7: a contract without host_switch refuses the session: loomwright_no_host_switch, one session_refused, nothing spawned", async () => {
    const install = writeLoomwrightInstall(join(tmp, "installs", "17.1.0-test"), "noHostSwitch");
    const file = installedPlugins({ "loomwright@atelier": [userEntry(install, "17.1.0-test")] });
    const h = activeHarness(file);
    const err = await refusal(h.manager.startSession(startParams()));
    expect(err.code).toBe("loomwright_no_host_switch");
    expect(err.message).toContain(install);
    expect(h.calls).toEqual([]);
    expect(h.children.size).toBe(0);
    expect(sessionCount(h.store)).toBe(0);
    expect(refusals(h.store)).toEqual([{ session_id: null, payload: { reason: "loomwright_no_host_switch", detail: "no_host_switch", path: install } }]);
    expect(h.admission).not.toHaveBeenCalled();
    // `/status` still reports such a contract: readable, with no host switch.
    expect(h.manager.loomwrightStatus()).toMatchObject({ status: "ok", install_path: install, host_switch: false });
  });

  it("refuses a host switch naming a variable the auth provider already sets (loomwright_contract, contract_invalid): no row, nothing spawned", async () => {
    const names = ["LOOMWRIGHT_HOST_MODE", "LOOMWRIGHT_HOST_STATE_DIR"];
    const buildEnv = vi.fn((): Record<string, string> => ({ PATH: "/usr/bin" }));
    const { manager, calls, store } = harness({ options: { authProvider: stubProvider({ buildEnv }) } });
    for (const name of names) {
      buildEnv.mockReturnValueOnce({ PATH: "/usr/bin", ANTHROPIC_API_KEY: SECRET, [name]: "set-by-auth" });
      const err = await refusal(manager.startSession(startParams()));
      expect([err.code, err.detail, err.path]).toEqual(["loomwright_contract", "contract_invalid", pluginDir]);
      expect(err.message).toContain(name);
      expect(err.message).not.toContain("set-by-auth");
    }
    expect(buildEnv).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([]);
    expect(sessionCount(store)).toBe(0);
    expect(refusals(store)).toEqual(names.map(() => ({ session_id: null, payload: { reason: "loomwright_contract", detail: "contract_invalid", path: pluginDir } })));
    for (const e of events(store)) expect(e.raw).not.toContain(SECRET);
  });

  it("a resume whose auth env already sets a host-switch name launches nothing: every attempt fails, then resume_failed", async () => {
    const store = openStore();
    const { manager, calls } = harness({
      store,
      options: { authProvider: stubProvider({ buildEnv: () => ({ PATH: "/usr/bin", LOOMWRIGHT_HOST_STATE_DIR: "/elsewhere" }) }) },
    });
    const id = interruptedAt(store, pluginDir);
    const handle = await manager.resumeSession(id, resumeParams);
    expect(await handle.done).toBe("failed");
    expect(calls).toEqual([]);
    const failures = events(store, "session_resume_failed");
    expect(failures).toHaveLength(3);
    for (const f of failures) expect(f.payload.error).toContain("LOOMWRIGHT_HOST_STATE_DIR");
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ to: "failed", reason: "resume_failed" });
  });

  // The provider's real shape: the base env through the REAL stripCredentialEnv, plus its credential.
  const strippingProvider = (seen: BaseEnv[] = []) =>
    stubProvider({
      buildEnv: (base: BaseEnv) => {
        seen.push(base);
        return { ...stripCredentialEnv(base), ANTHROPIC_API_KEY: SECRET };
      },
    });

  it("invariant 3: a host switch naming a variable stripCredentialEnv strips can never re-add it (loomwright_contract, contract_invalid): start and resume refused, no row, nothing spawned", async () => {
    const store = openStore();
    const install = writeLoomwrightInstall(join(tmp, "installs", "bedrock"), {
      ...fixtureContract(),
      host_switch: { env: "CLAUDE_CODE_USE_BEDROCK", state_dir_env: "CLAUDE_CONFIG_DIR", effect: "x" },
    });
    const admission = vi.fn((): AdmissionDecision => ({ admitted: true }));
    const { manager, calls } = harness({
      store,
      options: { loomwrightPath: install, authProvider: strippingProvider(), admission, baseEnv: { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "0" } },
    });
    const err = await refusal(manager.startSession(startParams()));
    expect([err.code, err.detail, err.path]).toEqual(["loomwright_contract", "contract_invalid", install]);
    expect(err.message).toContain("host_switch.env must not name CLAUDE_CODE_USE_BEDROCK");
    expect(sessionCount(store)).toBe(0);
    const id = interruptedAt(store, install);
    const resumeErr = await refusal(manager.resumeSession(id, resumeParams));
    expect([resumeErr.code, resumeErr.detail]).toEqual(["loomwright_contract", "contract_invalid"]);
    expect(manager.getSession(id)).toMatchObject({ status: "interrupted", loomwright_path: install });
    expect(refusals(store)).toEqual([
      { session_id: null, payload: { reason: "loomwright_contract", detail: "contract_invalid", path: install } },
      { session_id: id, payload: { reason: "loomwright_contract", detail: "contract_invalid", path: install } },
    ]);
    expect(calls).toEqual([]);
    expect(admission).not.toHaveBeenCalled();
  });

  it("the kernel owns the host-switch names: an inherited LOOMWRIGHT_HOST_MODE=0 never reaches the provider or the child, and the session runs with the kernel's values (start and resume)", async () => {
    const store = openStore();
    const seen: BaseEnv[] = [];
    const { manager, calls } = harness({
      store,
      script: ({ stream }) => {
        stream.push(msg.init(SID));
        stream.push(msg.success());
      },
      options: {
        authProvider: strippingProvider(seen),
        baseEnv: { PATH: "/usr/bin", LOOMWRIGHT_HOST_MODE: "0", LOOMWRIGHT_HOST_STATE_DIR: "/elsewhere" },
      },
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("completed");
    const id = interruptedAt(store, pluginDir);
    const resumed = await manager.resumeSession(id, resumeParams);
    expect(await resumed.done).toBe("completed");
    expect(calls.map((c) => c.options.env)).toEqual([
      { PATH: "/usr/bin", ANTHROPIC_API_KEY: SECRET, LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_HOST_STATE_DIR: stateDirOf(handle.id), ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0" },
      // 28i: the resumed row is on the started session's SDK conversation (both `SID`), so it uses that conversation's dir.
      { PATH: "/usr/bin", ANTHROPIC_API_KEY: SECRET, LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_HOST_STATE_DIR: stateDirOf(handle.id), ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0" },
    ]);
    expect(seen).toEqual([{ PATH: "/usr/bin" }, { PATH: "/usr/bin" }]);
    expect(refusals(store)).toEqual([]);
  });

  it("a state dir that cannot be created takes the spawn-failure path: the row ends failed (spawn_failed), nothing spawned", async () => {
    const store = openStore();
    writeFileSync(join(tmp, "data", "loomwright-state"), "a file, not a dir");
    const { manager, calls } = harness({ store });
    const err = await manager.startSession(startParams()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SessionError);
    expect(calls).toEqual([]);
    expect(store.prepare("SELECT status FROM sessions").all()).toEqual([{ status: "failed" }]);
    expect(events(store, "session_status").at(-1)?.payload).toMatchObject({ to: "failed", reason: "spawn_failed" });
  });
});

// ---- item 07: the mcpServers factory ---------------------------------------

describe("mcpServers factory (item 07)", () => {
  const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  type Ctx = { sessionId: number; agent: string | null; task: number | null; connectors: readonly string[]; only?: readonly string[] };

  function factory() {
    const seen: Ctx[] = [];
    const made: Record<string, unknown>[] = [];
    const fn = (ctx: Ctx) => {
      seen.push(ctx);
      const servers = { kernel: { type: "sdk", name: "kernel", instance: { n: made.length } } };
      made.push(servers);
      return servers as unknown as Record<string, McpServerConfig>;
    };
    return { fn, seen, made };
  }

  it("without the option, options has no mcpServers key", async () => {
    const { manager, calls } = harness({ script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams());
    await handle.done;
    expect(calls[0]?.options).not.toHaveProperty("mcpServers");
  });

  it("startSession passes the factory's result as options.mcpServers; the factory gets the row id, agent, task, connector grants ([] without connectorsFor) and the tools the policy names (D248)", async () => {
    const store = openStore();
    const task = Number(store.prepare("INSERT INTO tasks (title, state) VALUES ('t', 'open')").run().lastInsertRowid);
    const f = factory();
    const { manager, calls } = harness({ store, options: { mcpServers: f.fn }, script: ({ stream }) => stream.push(msg.success()) });
    const handle = await manager.startSession(startParams({ task }));
    await handle.done;
    expect(f.seen).toEqual([{ sessionId: handle.id, agent: "wright", task, connectors: [], only: startParams().policy.allowedTools }]);
    expect(calls[0]?.options.mcpServers).toBe(f.made[0]);
    // Nothing else changes: the gate stays the only tool control.
    for (const forbidden of ["allowedTools", "canUseTool"]) expect(calls[0]?.options).not.toHaveProperty(forbidden);
  });

  it("a resume that retries gets a fresh factory call (a distinct mcpServers object) on each attempt", async () => {
    const store = openStore();
    const f = factory();
    const { manager, calls } = harness({
      store,
      options: { mcpServers: f.fn },
      script: ({ stream }, n) => {
        if (n < 3) stream.fail(new Error(`attempt ${n} broke`));
        else {
          stream.push(msg.init(SID));
          stream.push(msg.success());
        }
      },
    });
    const id = Number(
      store
        .prepare("INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path, pgid) VALUES ('wright', 'interrupted', ?, 'claude-haiku-4-5', ?, 4242)")
        .run(SID, pluginDir).lastInsertRowid,
    );
    const handle = await manager.resumeSession(id, { permissionMode: "default", cwd: "/tmp", policy: { allowedTools: [], allowedBashPrefixes: [] } });
    expect(await handle.done).toBe("completed");
    expect(calls).toHaveLength(3);
    expect(f.seen).toEqual([1, 2, 3].map(() => ({ sessionId: id, agent: "wright", task: null, connectors: [], only: [] })));
    expect(calls.map((c) => c.options.mcpServers)).toEqual(f.made);
    expect(new Set(calls.map((c) => c.options.mcpServers)).size).toBe(3);
  });
});

describe("a cwd in a macOS-protected folder (D31, protected_cwd)", () => {
  /** A manager on the shared fakes with a temp home dir: its Documents/Desktop/… are the protected folders. */
  function setup() {
    const home = join(tmp, "home");
    const admission = vi.fn((): AdmissionDecision => ({ admitted: true }));
    const buildEnv = vi.fn(() => ({ PATH: "/usr/bin" }));
    const h = harness({ options: { authProvider: stubProvider({ buildEnv }), admission }, deps: { homeDir: home } });
    const { store, manager } = h;
    const refusals = () =>
      store
        .prepare<[], { session_id: number | null; payload_json: string }>("SELECT session_id, payload_json FROM events WHERE kind = 'session_refused' ORDER BY id")
        .all()
        .map((e) => ({ session_id: e.session_id, payload: JSON.parse(e.payload_json) as unknown }));
    return { store, home, calls: h.calls, children: h.children, admission, buildEnv, manager, refusals };
  }

  async function refusal(p: Promise<unknown>): Promise<SessionError> {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SessionError);
    return err as SessionError;
  }

  it("startSession refuses before admission, auth or any spawn, with one session_refused event and no row", async () => {
    const s = setup();
    for (const rel of ["Documents/repo", "Desktop", "downloads/x", "Library/Mobile Documents/com~apple~CloudDocs/repo"]) {
      const cwd = join(s.home, rel);
      const err = await refusal(s.manager.startSession(startParams({ cwd })));
      expect(err.code).toBe("protected_cwd");
      expect(err.message).toContain("(D31)");
      expect(err.message).toContain(cwd);
    }
    expect(s.refusals()).toEqual(
      ["Documents/repo", "Desktop", "downloads/x", "Library/Mobile Documents/com~apple~CloudDocs/repo"].map((rel) => ({
        session_id: null,
        payload: { reason: "protected_cwd", cwd: join(s.home, rel) },
      })),
    );
    expect(s.calls).toEqual([]);
    expect(s.children.size).toBe(0);
    expect(s.admission).not.toHaveBeenCalled();
    expect(s.buildEnv).not.toHaveBeenCalled();
    expect(s.store.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("a symlink or the firmlink form of a protected folder is refused; a cwd outside them starts", async () => {
    const s = setup();
    mkdirSync(join(s.home, "Documents", "repo"), { recursive: true });
    symlinkSync(join(s.home, "Documents", "repo"), join(tmp, "repo-link"));
    expect((await refusal(s.manager.startSession(startParams({ cwd: join(tmp, "repo-link") })))).code).toBe("protected_cwd");
    expect(s.calls).toEqual([]);

    // The /System/Volumes/Data firmlink form of the same folder (realpath leaves it as is).
    const firmlinked = join("/System/Volumes/Data", s.home, "Documents", "repo");
    expect((await refusal(s.manager.startSession(startParams({ cwd: firmlinked })))).code).toBe("protected_cwd");
    expect(s.calls).toEqual([]);

    const work = join(tmp, "work");
    mkdirSync(work);
    const handle = await s.manager.startSession(startParams({ cwd: work }));
    expect(s.calls).toHaveLength(1);
    s.calls[0]?.stream.end();
    await handle.done;
  });

  it("resumeSession refuses before admission or the group check, logs the session's id, and leaves the row as it was", async () => {
    const s = setup();
    const id = Number(
      s.store
        .prepare("INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path) VALUES ('wright', 'interrupted', 'sid', 'claude-haiku-4-5', ?)")
        .run(pluginDir).lastInsertRowid,
    );
    const cwd = join(s.home, "Documents", "repo");
    const err = await refusal(s.manager.resumeSession(id, { permissionMode: "default", cwd, policy: { allowedTools: [], allowedBashPrefixes: [] } }));
    expect(err.code).toBe("protected_cwd");
    expect(s.refusals()).toEqual([{ session_id: id, payload: { reason: "protected_cwd", cwd } }]);
    expect(s.manager.getSession(id)?.status).toBe("interrupted");
    expect(s.calls).toEqual([]);
    expect(s.admission).not.toHaveBeenCalled();
    expect(s.buildEnv).not.toHaveBeenCalled();
  });
});

// ---- phase 3: sessions carry their playbook (migration 13) -----------------------

describe("sessions carry their playbook (phase 3 foundation)", () => {
  const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const resumeParams = { permissionMode: "default" as const, cwd: "/tmp", policy: { allowedTools: [], allowedBashPrefixes: [] } };
  const complete = ({ stream }: QueryCall): void => {
    stream.push(msg.init(SID));
    stream.push(msg.assistant());
    stream.push(msg.success());
  };

  /** A store with playbooks 1, 2 and 3. */
  function storeWithPlaybooks(): Store {
    const store = openStore();
    const add = store.prepare("INSERT INTO playbooks (slug, name, owning_agent, intent) VALUES (?, ?, 'wright', 'test')");
    for (const slug of ["one", "two", "three"]) add.run(slug, slug);
    return store;
  }

  function interrupted(store: Store, playbook: number | null = null, version: number | null = null): number {
    return Number(
      store
        .prepare(
          "INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path, pgid, playbook, playbook_version) VALUES ('wright', 'interrupted', ?, 'claude-haiku-4-5', ?, 4242, ?, ?)",
        )
        .run(SID, pluginDir, playbook, version).lastInsertRowid,
    );
  }

  it("startSession records playbook and playbookVersion on the row (getSession reads both); without them both are null; dryRun is accepted and ignored", async () => {
    const store = storeWithPlaybooks();
    const { manager } = harness({ store, script: complete });
    const withPlaybook = await manager.startSession(startParams({ playbook: 3, playbookVersion: 2 }));
    expect(await withPlaybook.done).toBe("completed");
    expect(manager.getSession(withPlaybook.id)).toMatchObject({ playbook: 3, playbook_version: 2 });

    const plain = await manager.startSession(startParams());
    expect(await plain.done).toBe("completed");
    expect(manager.getSession(plain.id)).toMatchObject({ playbook: null, playbook_version: null });

    const dry = await manager.startSession(startParams({ playbook: 1, playbookVersion: 1, dryRun: true }));
    expect(await dry.done).toBe("completed");
    expect(manager.getSession(dry.id)).toMatchObject({ status: "completed", playbook: 1, playbook_version: 1 });
  });

  it("refuses a playbook or playbookVersion that is not a positive integer, or an unknown playbook, with invalid_params before any row or spawn", async () => {
    const store = storeWithPlaybooks();
    const { manager, calls } = harness({ store, script: complete });
    const bad: Partial<StartSessionParams>[] = [
      { playbook: 0 },
      { playbook: -1 },
      { playbook: 1.5 },
      { playbook: Number.NaN },
      { playbook: "3" as unknown as number },
      { playbook: 99 },
      { playbook: 1, playbookVersion: 0 },
      { playbookVersion: 2.5 },
      { playbookVersion: "2" as unknown as number },
    ];
    for (const overrides of bad) {
      const err = await manager.startSession(startParams(overrides)).catch((e: unknown) => e);
      expect(err, JSON.stringify(overrides)).toBeInstanceOf(SessionError);
      expect((err as SessionError).code, JSON.stringify(overrides)).toBe("invalid_params");
    }
    expect(calls).toHaveLength(0);
    expect(sessionCount(store)).toBe(0);
  });

  it("resumeSession writes a given playbook / playbookVersion, and leaves the row's values unchanged without them", async () => {
    const store = storeWithPlaybooks();
    const { manager, calls } = harness({ store, script: complete });

    const kept = interrupted(store, 1, 4);
    expect(await (await manager.resumeSession(kept, resumeParams)).done).toBe("completed");
    expect(manager.getSession(kept)).toMatchObject({ playbook: 1, playbook_version: 4 });

    const set = interrupted(store);
    expect(await (await manager.resumeSession(set, { ...resumeParams, playbook: 3, playbookVersion: 2, dryRun: false })).done).toBe("completed");
    expect(manager.getSession(set)).toMatchObject({ playbook: 3, playbook_version: 2 });

    // Each one is written only when given.
    const versionOnly = interrupted(store, 2, 1);
    expect(await (await manager.resumeSession(versionOnly, { ...resumeParams, playbookVersion: 5 })).done).toBe("completed");
    expect(manager.getSession(versionOnly)).toMatchObject({ playbook: 2, playbook_version: 5 });
    expect(calls).toHaveLength(3);

    // A bad value is refused before the row is touched or anything launches.
    const refused = interrupted(store, 1, 1);
    const err = await manager.resumeSession(refused, { ...resumeParams, playbook: 99 }).catch((e: unknown) => e);
    expect((err as SessionError).code).toBe("invalid_params");
    expect(manager.getSession(refused)).toMatchObject({ status: "interrupted", playbook: 1, playbook_version: 1 });
    expect(calls).toHaveLength(3);
  });

  it("kernel_playbook_enable is always held: an allowing policy only gets a pending approval (action kernel_playbook_enable, payload {tool, input, cwd}), and the call does not run", async () => {
    const ENABLE = "mcp__kernel__kernel_playbook_enable";
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(
      startParams({ policy: { allowedTools: [ENABLE, "mcp__kernel__kernel_playbook_list"], allowedBashPrefixes: [] } }),
    );
    const call = calls[0] as QueryCall;
    const held = await decide(call, preToolUse(ENABLE, { playbook: 3 }));
    expect(held.permissionDecision).toBe("deny");
    expect(held.permissionDecisionReason).toMatch(/^approval_required: held as approval 1; it did not run\. /);
    const approval = store.prepare("SELECT status, action, payload_json, requesting_session FROM approvals").all() as Record<string, unknown>[];
    expect(approval).toHaveLength(1);
    expect(approval[0]).toMatchObject({ status: "pending", action: "kernel_playbook_enable", requesting_session: handle.id });
    expect(JSON.parse(approval[0]?.payload_json as string)).toEqual({ tool: ENABLE, input: { playbook: 3 }, cwd: "/tmp" });
    // Another allowed kernel playbook tool is ordinary: allowed by the policy, nothing held.
    expect(await decide(call, preToolUse("mcp__kernel__kernel_playbook_list", {}))).toEqual({
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      permissionDecisionReason: "tool_allowed",
    });
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    await manager.stopSession(handle.id);
  });

  it.each(["kernel_agent_create", "kernel_agent_update"])(
    "%s is always held: an allowing policy only gets a pending approval (action: the name without mcp__kernel__, payload {tool, input, cwd}), and the call does not run",
    async (name) => {
      const TOOL = `mcp__kernel__${name}`;
      const { manager, calls, store } = harness();
      const handle = await manager.startSession(startParams({ policy: { allowedTools: [TOOL, "mcp__kernel__kernel_agent_list"], allowedBashPrefixes: [] } }));
      const call = calls[0] as QueryCall;
      const held = await decide(call, preToolUse(TOOL, { id: "mason" }));
      expect(held.permissionDecision).toBe("deny");
      expect(held.permissionDecisionReason).toMatch(/^approval_required: held as approval 1; it did not run\. /);
      // A kernel-applied action: the agent is told the kernel applies it, not to repeat the call.
      expect(held.permissionDecisionReason).toMatch(/the kernel applies it itself and that message says what it did; do not repeat the call\.$/);
      const approval = store.prepare("SELECT status, action, payload_json, requesting_session FROM approvals").all() as Record<string, unknown>[];
      expect(approval).toHaveLength(1);
      expect(approval[0]).toMatchObject({ status: "pending", action: name, requesting_session: handle.id });
      expect(JSON.parse(approval[0]?.payload_json as string)).toEqual({ tool: TOOL, input: { id: "mason" }, cwd: "/tmp" });
      // kernel_agent_list is not held: allowed by the policy, nothing held.
      expect(await decide(call, preToolUse("mcp__kernel__kernel_agent_list", {}))).toEqual({
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: "tool_allowed",
      });
      expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
      await manager.stopSession(handle.id);
    },
  );
});

// ---- phase 4: the never boundary (foundation) ---------------------------------

describe("the never boundary (phase 4 foundation)", () => {
  const SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const GIT: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["git"] };
  const PUSH = { command: "git push origin main" };
  /** The hook's reason for a `git_push` boundary deny, pinned exactly. */
  const GIT_PUSH_BOUNDARY =
    "agent_boundary: git_push is in this agent's never list. The owner's settings forbid it for this agent; it did not run. " +
    "Do not ask for an approval and do not retry it.";
  const boundary = vi.mocked(boundaryDecision);

  function interrupted(store: Store): number {
    return Number(
      store
        .prepare("INSERT INTO sessions (agent, status, sdk_session_id, model, loomwright_path, pgid) VALUES ('wright', 'interrupted', ?, 'claude-haiku-4-5', ?, 4242)")
        .run(SID, pluginDir).lastInsertRowid,
    );
  }

  /** The policy the gate passed to `boundaryDecision` on its last call. */
  const lastBoundaryPolicy = (): ToolPolicy | undefined => boundary.mock.calls.at(-1)?.[0];

  afterEach(() => {
    boundary.mockClear();
  });

  it("startSession and resumeSession accept a never list; the frozen policy keeps it (the policy the gate hands boundaryDecision), and an outward call outside it is still held", async () => {
    const { manager, calls, store } = harness();
    const never: NeverCategory[] = ["gh_pr_comment"];
    const handle = await manager.startSession(startParams({ policy: { ...GIT, never } }));
    never.push("git_push");
    const held = await decide(calls[0] as QueryCall, preToolUse("Bash", PUSH));
    expect(held.permissionDecisionReason).toMatch(/^approval_required: held as approval 1;/);
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(lastBoundaryPolicy()?.never).toEqual(["gh_pr_comment"]);
    expect(Object.isFrozen(lastBoundaryPolicy()?.never)).toBe(true);
    expect(boundary.mock.calls[0]?.[1]).toMatchObject({ kind: "outward", action: "git push" });
    await manager.stopSession(handle.id);

    const id = interrupted(store);
    const resumed = await manager.resumeSession(id, { permissionMode: "default", cwd: "/tmp", policy: { ...GIT, never: ["git_push", "gh_pr_comment"] } });
    await decide(calls[1] as QueryCall, preToolUse("Bash", PUSH));
    expect(lastBoundaryPolicy()?.never).toEqual(["git_push", "gh_pr_comment"]);
    await manager.stopSession(resumed.id);
  });

  it("refuses a never that is not an array of never categories with invalid_params, before any row or spawn (startSession and resumeSession)", async () => {
    const { manager, calls, spawnCalls, store } = harness();
    const id = interrupted(store);
    const bad: unknown[] = [["push_everything"], ["git_push", "push_everything"], "git_push", {}, null, [1], [null], [["git_push"]], ["GIT_PUSH"], ["toString"]];
    for (const never of bad) {
      const policy = { ...GIT, never } as unknown as ToolPolicy;
      const started = await manager.startSession(startParams({ policy })).catch((e: unknown) => e);
      expect(started, JSON.stringify(never)).toBeInstanceOf(SessionError);
      expect((started as SessionError).code, JSON.stringify(never)).toBe("invalid_params");
      const resumed = await manager.resumeSession(id, { permissionMode: "default", cwd: "/tmp", policy }).catch((e: unknown) => e);
      expect((resumed as SessionError).code, JSON.stringify(never)).toBe("invalid_params");
    }
    expect((await manager.startSession(startParams({ policy: { ...GIT, never: ["push_everything"] } as unknown as ToolPolicy })).catch((e: unknown) => e)) as SessionError).toMatchObject({
      message: expect.stringContaining('never[0] is "push_everything", not one of git_push, alias_define,'),
    });
    expect(calls).toHaveLength(0);
    expect(spawnCalls).toHaveLength(0);
    expect(sessionCount(store)).toBe(1);
    expect(row(store, id).status).toBe("interrupted");
  });

  it("an empty never, or none, is accepted; the frozen policy has no never key when none was given", async () => {
    const { manager, calls } = harness();
    const a = await manager.startSession(startParams({ policy: { ...GIT, never: [] } }));
    await decide(calls[0] as QueryCall, preToolUse("Bash", PUSH));
    expect(lastBoundaryPolicy()?.never).toEqual([]);
    const b = await manager.startSession(startParams({ policy: GIT }));
    await decide(calls[1] as QueryCall, preToolUse("Bash", PUSH));
    expect(lastBoundaryPolicy()).not.toHaveProperty("never");
    await manager.stopSession(a.id);
    await manager.stopSession(b.id);
  });

  it("the gate asks boundaryDecision for outward calls only; a boundary answer denies agent_boundary with the pinned reason and the category on the event, writes no approval and uses no grant", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams({ policy: { allowedTools: ["Read"], allowedBashPrefixes: ["git", "echo"], never: ["gh_pr_comment"] } }));
    const call = calls[0] as QueryCall;
    // Ordinary and denied calls never reach it.
    await decide(call, preToolUse("Read", { file_path: "/tmp/x" }));
    await decide(call, preToolUse("Bash", { command: "echo hi" }));
    await decide(call, preToolUse("Write", { file_path: "/x" }));
    expect(boundary).not.toHaveBeenCalled();

    // A one-shot grant for exactly this call exists: a boundary answer still denies, and the grant stays unused.
    expect((await decide(call, preToolUse("Bash", PUSH))).permissionDecisionReason).toMatch(/^approval_required: held as approval 1;/);
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner' WHERE id = 1").run();
    boundary.mockImplementation(() => ({ kind: "boundary", category: "git_push" }));
    try {
      expect(await decide(call, preToolUse("Bash", PUSH))).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: GIT_PUSH_BOUNDARY });
    } finally {
      boundary.mockImplementation(actualBoundaryDecision);
    }
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(1);
    expect(events(store, "approval_used")).toEqual([]);
    expect(events(store, "tool_decision").at(-1)?.payload).toEqual({ tool: "Bash", decision: "deny", reason: "agent_boundary", command: PUSH.command, category: "git_push", tool_use_id: "toolu_1" });
    // With no boundary, the grant is used as before.
    expect((await decide(call, preToolUse("Bash", PUSH))).permissionDecisionReason).toBe("approval_granted");
    await manager.stopSession(handle.id);
  });

  it("in a dry run, a boundary answer denies agent_boundary before the dry-run branch: no would-do entry, no approval", async () => {
    const { manager, calls, store } = harness();
    const handle = await manager.startSession(startParams({ dryRun: true, policy: { ...GIT, never: ["gh_pr_comment"] } }));
    const call = calls[0] as QueryCall;
    boundary.mockImplementation(() => ({ kind: "boundary", category: "git_push" }));
    try {
      expect((await decide(call, preToolUse("Bash", PUSH))).permissionDecisionReason).toBe(GIT_PUSH_BOUNDARY);
    } finally {
      boundary.mockImplementation(actualBoundaryDecision);
    }
    // Without a boundary, the same call is a would-do entry, as before.
    expect((await decide(call, preToolUse("Bash", PUSH))).permissionDecisionReason).not.toMatch(/^agent_boundary/);
    call.stream.push(msg.init(SID));
    call.stream.push(msg.success());
    expect(await handle.done).toBe("completed");
    expect((await handle.dryRun)?.wouldDo.map((e) => [e.tool, e.would, e.action])).toEqual([["Bash", "held", "git push"]]);
    expect(store.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
    expect(events(store, "tool_decision").map((e) => e.payload.reason)).toEqual(["agent_boundary", "dry_run"]);
  });
});

// The server's refusal of a credential reaches that provider's health (2026-11-19: the
// subscription token was revoked server-side twice, sessions 230 and 245, while Settings
// said `ok`, because health read only the Keychain). Real api-key provider, stub Keychain.
describe("a server-rejected credential reads rejected in health", () => {
  const KEY_A = "fake-key-a-" + "a".repeat(40);
  const KEY_B = "fake-key-b-" + "b".repeat(40);

  function rejectingSetup(script: (stream: { push(m: SDKMessage): void }) => void) {
    const store = openStore();
    const items: Record<string, string> = { "loomwright-studio-api-key": KEY_A };
    const keychain = { read: (service: string) => items[service] };
    const provider = createApiKeyProvider({ keychain, store });
    const h = harness({ store, options: { authProvider: provider }, script: ({ stream }) => script(stream) });
    return { ...h, provider, items };
  }

  it("a 401 marks the credential in use rejected, and the store never holds the credential", async () => {
    const { manager, store, provider } = rejectingSetup((stream) => {
      stream.push(msg.init(UUID));
      stream.push(msg.apiRetry401(1));
    });
    expect(provider.health()).toEqual({ status: "ok" });
    const handle = await manager.startSession(startParams());
    await vi.waitFor(() => expect(row(store, handle.id).status).toBe("failed:auth"));
    const health = provider.health();
    expect(health.status).toBe("rejected");
    expect(health.status === "rejected" && Number.isFinite(Date.parse(health.at))).toBe(true);
    const dump = JSON.stringify(store.prepare("SELECT * FROM auth_providers").all());
    expect(dump).not.toContain(KEY_A);
  });

  it("an assistant authentication_failed marks it rejected too", async () => {
    const { manager, provider } = rejectingSetup((stream) => {
      stream.push(msg.init(UUID));
      stream.push(msg.assistantAuthError());
      stream.push(msg.success());
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed:auth");
    expect(provider.health().status).toBe("rejected");
  });

  it("a different credential in the Keychain is not the rejected one: ok again", async () => {
    const { manager, provider, items } = rejectingSetup((stream) => {
      stream.push(msg.init(UUID));
      stream.push(msg.assistantAuthError());
      stream.push(msg.success());
    });
    const handle = await manager.startSession(startParams());
    expect(await handle.done).toBe("failed:auth");
    items["loomwright-studio-api-key"] = KEY_B;
    expect(provider.health()).toEqual({ status: "ok" });
  });

  it("a later session on the same credential that gets an answer clears the rejection", async () => {
    let reject = true;
    const { manager, provider } = rejectingSetup((stream) => {
      stream.push(msg.init(UUID));
      stream.push(reject ? msg.assistantAuthError() : msg.assistant());
      stream.push(msg.success());
    });
    expect(await (await manager.startSession(startParams())).done).toBe("failed:auth");
    expect(provider.health().status).toBe("rejected");
    reject = false;
    expect(await (await manager.startSession(startParams())).done).toBe("completed");
    expect(provider.health()).toEqual({ status: "ok" });
  });

  it("a credential that never reached the server (missing) records no rejection", async () => {
    const { manager, store, items } = rejectingSetup(() => {});
    delete items["loomwright-studio-api-key"];
    await expect(manager.startSession(startParams())).rejects.toThrow();
    expect(store.prepare("SELECT count(*) FROM auth_providers").pluck().get()).toBe(0);
  });
});
