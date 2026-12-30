// A minimal fake spawner and SDK query for the loopback-API, stop-all and
// daemon tests, modelled on the harness in sessions.test.ts (which stays as
// it is). Never the real SDK, a model or a real process: fake pids are above
// any real pid_max, and every process-group call is answered from memory.
import { EventEmitter } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { HookCallback, HookInput, Options, SDKMessage, SDKUserMessage, SpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import type { AuthProvider } from "../src/auth/index.js";
import { vi } from "vitest";
import type { CancelTimer, QueryFn, QueryHandle, ResumeSessionParams, SessionHandle, SessionManagerDeps, SessionRow, SessionStatus, SpawnFn, StartSessionParams } from "../src/sessions/index.js";
import { contractFixturePath } from "./fixtures/loomwright/helpers.js";

export class FakeChild extends EventEmitter {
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

/** A controllable message stream standing in for the SDK's `Query`. */
export class FakeStream implements QueryHandle {
  readonly #queue: SDKMessage[] = [];
  readonly #waiters: ((r: IteratorResult<SDKMessage>) => void)[] = [];
  #ended = false;
  onEnd: () => void = () => {};

  push(message: SDKMessage): void {
    const waiter = this.#waiters.shift();
    if (waiter !== undefined) waiter({ value: message, done: false });
    else this.#queue.push(message);
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const w of this.#waiters.splice(0)) w({ value: undefined, done: true });
    this.onEnd();
  }

  close(): void {
    this.end();
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const message = this.#queue.shift();
        if (message !== undefined) return Promise.resolve({ value: message, done: false });
        if (this.#ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.#waiters.push(resolve));
      },
      return: () => {
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** The words of a prompt, without the line Studio adds after them (`src/sessions/prompt.ts`). */
export function promptText(message: { readonly message: { readonly content: unknown } } | undefined): string {
  const content = message?.message.content;
  const first: unknown = Array.isArray(content) ? content[0] : content;
  if (typeof first === "string") return first;
  return (first as { readonly text?: string } | undefined)?.text ?? JSON.stringify(content ?? "");
}

export interface FakeCall {
  readonly options: Options;
  readonly stream: FakeStream;
  readonly child: FakeChild;
  /** Every user message the kernel sent on this call's input, in order. */
  readonly prompts: SDKUserMessage[];
  /** The kernel closed this call's input (the real CLI then can no longer ask the kernel's hooks: D94, probe p20). */
  readonly inputEnded: () => boolean;
}

export const fakeMsg = {
  init: (sessionId: string): SDKMessage => ({ type: "system", subtype: "init", session_id: sessionId }) as unknown as SDKMessage,
  apiRetry401: (): SDKMessage =>
    ({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 401, error: "authentication_failed" }) as unknown as SDKMessage,
};

export interface FakeSessionsOptions {
  /**
   * Whether the fake CLI exits when its input ends. Default false: a CLI that
   * ignores stdin EOF, so a stop has to kill its group.
   */
  readonly exitOnInputEnd?: boolean;
  /** Called synchronously inside each fake `query()`, after the spawn. Default: push `system/init`. */
  readonly script?: (call: FakeCall, n: number) => void;
}

/** Injected session-manager deps plus what they recorded. `isGroupAlive` answers from the fake children. */
export function fakeSessions(o: FakeSessionsOptions = {}) {
  const calls: FakeCall[] = [];
  const children = new Map<number, FakeChild>();
  const killed: [number, string][] = [];
  let nextPid = 2_000_000_000;
  let nextUuid = 1;

  const spawn: SpawnFn = (_options, hooks) => {
    const child = new FakeChild(nextPid++);
    children.set(child.pid, child);
    hooks.onSpawn?.(child.pid);
    return child as unknown as SpawnedProcess;
  };

  const query: QueryFn = ({ prompt, options }) => {
    const stream = new FakeStream();
    // Like the SDK: the spawn runs synchronously at query() creation.
    const child = options.spawnClaudeCodeProcess?.({
      command: "claude",
      args: [],
      cwd: options.cwd,
      env: options.env ?? {},
      signal: new AbortController().signal,
    }) as unknown as FakeChild;
    stream.onEnd = () => child.exit(0, null);
    // The SDK ends the stream when the CLI exits.
    child.once("exit", () => stream.end());
    const prompts: SDKUserMessage[] = [];
    let ended = false;
    const inputEnded = (async () => {
      for await (const m of prompt as AsyncIterable<SDKUserMessage>) {
        // Read the prompt, like the CLI; tests may read what was sent.
        prompts.push(m);
      }
      ended = true;
    })();
    if (o.exitOnInputEnd === true) void inputEnded.then(() => stream.end());
    const call: FakeCall = { options, stream, child, prompts, inputEnded: () => ended };
    calls.push(call);
    if (o.script !== undefined) o.script(call, calls.length);
    else stream.push(fakeMsg.init(options.sessionId ?? options.resume ?? "unknown"));
    return stream;
  };

  const killGroup = (pgid: number, signal: NodeJS.Signals): boolean => {
    killed.push([pgid, signal]);
    const child = children.get(pgid);
    if (child === undefined || child.exited) return false;
    child.exit(null, signal);
    return true;
  };

  const isGroupAlive = (pgid: number): boolean => {
    const child = children.get(pgid);
    return child !== undefined && !child.exited;
  };

  const deps: SessionManagerDeps = {
    query,
    spawn,
    killGroup,
    isGroupAlive,
    readGroupLeader: () => ({ status: "absent" }),
    // Instant, but always a macrotask (`session-fakes.test.ts`): a microtask-only sleep let a poll loop starve every
    // timer and I/O callback, so a vitest worker spun for ~21 hours with its teardown never run.
    sleep: () => new Promise<void>((resolve) => setImmediate(resolve)),
    randomUUID: () => `00000000-0000-4000-8000-${String(nextUuid++).padStart(12, "0")}`,
  };
  /** Every recorded group is gone. */
  const allGroupsGone = (): boolean => [...children.keys()].every((pgid) => !isGroupAlive(pgid));
  return { deps, calls, children, killed, isGroupAlive, allGroupsGone };
}

/**
 * A fake session manager's start and read (`EventSessions`' `startSession` / `getSession`), for code that is given a
 * session manager rather than building one (the Loomwright cockpit): each start answers a handle whose end the test
 * controls with `end(id, status)`. Ids count up from `firstId`; a `completed` session's result is `result`.
 */
export function fakeEventSessions(o: { readonly firstId?: number; readonly result?: string } = {}) {
  const started: StartSessionParams[] = [];
  const resumed: (ResumeSessionParams & { readonly id: number })[] = [];
  const rows = new Map<number, SessionRow>();
  const ends = new Map<number, (status: SessionStatus) => void>();
  let next = o.firstId ?? 100;
  const result = o.result ?? "done";
  const run = (id: number, agent: string | null): SessionHandle => {
    rows.set(id, { id, agent, status: "running", sdk_session_id: `sdk-${id}` } as unknown as SessionRow);
    let end!: (s: SessionStatus) => void;
    const done = new Promise<SessionStatus>((r) => (end = r));
    ends.set(id, (s) => {
      rows.set(id, { ...(rows.get(id) as SessionRow), status: s });
      end(s);
    });
    return { id, sdkSessionId: `sdk-${id}`, pgid: undefined, done, result: done.then((s) => (s === "completed" ? result : null)) };
  };
  const sessions = {
    // As the manager: only an ended session is continued, and only an interrupted or orphaned one is resumed.
    startSession: vi.fn(async (params: StartSessionParams): Promise<SessionHandle> => {
      const from = params.continueFrom === undefined ? undefined : rows.get(params.continueFrom);
      if (from?.status === "interrupted" || from?.status === "orphaned") throw Object.assign(new Error(`session ${from.id} is ${from.status}`), { code: "not_resumable" });
      started.push(params);
      return run(next++, params.agent);
    }),
    resumeSession: vi.fn(async (id: number, params: ResumeSessionParams): Promise<SessionHandle> => {
      const row = rows.get(id);
      if (row === undefined || (row.status !== "interrupted" && row.status !== "orphaned") || !row.sdk_session_id) throw Object.assign(new Error(`session ${id} is ${String(row?.status)}`), { code: "not_resumable" });
      resumed.push({ id, ...params });
      return run(id, row.agent);
    }),
    getSession: (id: number) => rows.get(id),
  };
  return { sessions, started, resumed, rows, end: (id: number, s: SessionStatus) => ends.get(id)?.(s) };
}

/** A scheduler that runs callbacks on the next macrotask (bounded waits and kill rounds pass at once). */
export const immediate = (fn: () => void, _ms: number): CancelTimer => {
  const t = setImmediate(fn);
  return () => clearImmediate(t);
};

/** A Loomwright install the manager accepts as `loomwrightPath`: a manifest, the valid fixture `capabilities.json`, and an empty `scripts/` (a run policy's start reads it, AC16). */
export function makePluginDir(root: string): string {
  const dir = join(root, "plugin-cache", "15.115.0");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), '{"name":"loomwright"}\n');
  copyFileSync(contractFixturePath("valid"), join(dir, "capabilities.json"));
  return dir;
}

export function stubProvider(overrides: Partial<AuthProvider> = {}): AuthProvider {
  return {
    id: "stub-provider",
    account: "owner@example.test",
    buildEnv: () => ({ PATH: "/usr/bin", ANTHROPIC_API_KEY: "sk-ant-test-secret-value" }),
    health: () => ({ status: "ok" }),
    ...overrides,
  };
}

export function startParams(cwd: string, overrides: Partial<StartSessionParams> = {}): StartSessionParams {
  return {
    agent: "wright",
    prompt: "Say hi.",
    model: "claude-haiku-4-5",
    permissionMode: "default",
    cwd,
    policy: { allowedTools: ["Read"], allowedBashPrefixes: ["echo"] },
    ...overrides,
  };
}

/** Let pending timers, immediates and microtasks run. */
export async function flush(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** `abandonSession` for API fakes whose test never abandons anything: a call is a test failure. */
export function unexpectedAbandon(): never {
  throw new Error("unexpected abandonSession call");
}

/** `call`'s PreToolUse gate for a Bash command, as the CLI would call it from `cwd`: the hook's `hookSpecificOutput`. */
export function bashGate(call: FakeCall, cwd: string): (command: string) => Promise<{ permissionDecision: string; permissionDecisionReason: string }> {
  const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  return async (command: string) => {
    const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd } as unknown as HookInput;
    return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  };
}
