// D197: an agent's saved effort reaches the Agent SDK's `effort` option on a start and on every resume attempt, only
// when it is a level the session's model takes, and what is not sent is said in the `session_effort` event. Which level
// the CLI then puts in the request was probed on the real one: docs/evidence/p24-effort-option.md. Over the fake
// spawner/query in session-fakes.ts: never the real SDK, a model or a process.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stripCredentialEnv } from "../src/auth/index.js";
import { EFFORT_LEVELS, SESSION_EFFORT_EVENT, decideEffort } from "../src/sessions/effort.js";
import { SessionManager } from "../src/sessions/index.js";
import type { SessionManagerOptions } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

let tmp: string;
const stores: Store[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-effort-"));
});

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

function setup(options: Partial<SessionManagerOptions> = {}) {
  const store = new Store({ dataDir: join(tmp, "data") });
  stores.push(store);
  const fakes = fakeSessions();
  const manager = new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, ...options }, fakes.deps);
  const said = (): unknown[] =>
    store
      .prepare<[string], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
      .all(SESSION_EFFORT_EVENT)
      .map((r) => JSON.parse(r.payload_json) as unknown);
  return { store, manager, said, ...fakes };
}

/** A start with `first`, a graceful shutdown, then a resume with `second`. */
async function startThenResume(s: ReturnType<typeof setup>, first: string | null | undefined, second: string | null | undefined): Promise<void> {
  const handle = await s.manager.startSession({ ...startParams(tmp), ...(first === undefined ? {} : { effort: first }) });
  await vi.waitFor(() => expect(s.manager.getSession(handle.id)?.status).toBe("running"));
  await s.manager.stopAll({ mode: "shutdown" });
  await handle.done;
  await s.manager.resumeSession(handle.id, { permissionMode: "default", cwd: tmp, policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, ...(second === undefined ? {} : { effort: second }) });
  await s.manager.stopAll();
}

describe("the saved effort on a launch", () => {
  it("a start sends the level saved then, a resume the one saved now", async () => {
    const s = setup({ effortLevelsOf: () => EFFORT_LEVELS });
    await startThenResume(s, "low", "xhigh");
    expect(s.calls.map((c) => c.options.effort)).toEqual(["low", "xhigh"]);
    const model = startParams(tmp).model;
    expect(s.said()).toEqual([
      { saved: "low", sent: "low", model, reason: null, checked: true },
      { saved: "xhigh", sent: "xhigh", model, reason: null, checked: true },
    ]);
  });

  it("nothing saved: no effort option, no event, on a start or a resume", async () => {
    const s = setup();
    await startThenResume(s, undefined, null);
    for (const c of s.calls) expect(c.options).not.toHaveProperty("effort");
    expect(s.calls).toHaveLength(2);
    expect(s.said()).toEqual([]);
  });

  it("a level the model does not take is left out, never fails the session, and the event says why", async () => {
    const asked: unknown[] = [];
    const s = setup({
      effortLevelsOf: (provider, model) => {
        asked.push([provider, model]);
        return [];
      },
    });
    await startThenResume(s, "medium", "turbo");
    expect(s.calls).toHaveLength(2);
    for (const c of s.calls) expect(c.options).not.toHaveProperty("effort");
    const model = startParams(tmp).model;
    expect(asked[0]).toEqual([stubProvider().id, model]);
    expect(s.said()).toEqual([
      { saved: "medium", sent: null, model, reason: "model_takes_none", checked: true },
      { saved: "turbo", sent: null, model, reason: "not_a_level", checked: true },
    ]);
  });

  it("an inherited CLAUDE_CODE_EFFORT_LEVEL is dropped when a level is saved, sent or not, and kept when none is", async () => {
    const authProvider = stubProvider({ buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: "k" }) });
    const s = setup({ authProvider, baseEnv: { PATH: "/usr/bin", CLAUDE_CODE_EFFORT_LEVEL: "max" } });
    await startThenResume(s, "low", null);
    expect(s.calls.map((c) => (c.options.env as Record<string, string>).CLAUDE_CODE_EFFORT_LEVEL)).toEqual([undefined, "max"]);
    // No model list was read: the level is sent, and the event says it was not checked.
    expect(s.said()).toEqual([{ saved: "low", sent: "low", model: startParams(tmp).model, reason: null, checked: false }]);
    // Saved but not sent: the session must run at the model's default, as the event says, not at the inherited level.
    s.store.close();
    const t = setup({ authProvider, baseEnv: { PATH: "/usr/bin", CLAUDE_CODE_EFFORT_LEVEL: "max" }, effortLevelsOf: () => ["low"] });
    await startThenResume(t, "xhigh", "xhigh");
    expect(t.calls.map((c) => [c.options.effort, (c.options.env as Record<string, string>).CLAUDE_CODE_EFFORT_LEVEL])).toEqual([[undefined, undefined], [undefined, undefined]]);
  });
});

describe("decideEffort", () => {
  it("sends a level the model lists, or any level when the list does not say; refuses the rest with a reason", () => {
    expect(decideEffort("high", ["low", "high"])).toEqual({ sent: "high", reason: null });
    expect(decideEffort("high", undefined)).toEqual({ sent: "high", reason: null });
    expect(decideEffort("xhigh", ["low", "high"])).toEqual({ sent: undefined, reason: "level_not_offered" });
    expect(decideEffort("high", [])).toEqual({ sent: undefined, reason: "model_takes_none" });
    expect(decideEffort("HIGH", undefined)).toEqual({ sent: undefined, reason: "not_a_level" });
  });
});
