// Phase 8 item 28i: a continuation keeps its conversation's Loomwright host state dir.
//
// Seen live 2026-12-03: the run session 283 held its FINALIZE push for approval 73; the
// approval's continuation (session 284, same SDK conversation) got a new, empty
// `loomwright-state/session-284`, so Loomwright's publish guard read the repo's seed
// state.md (branch main) and denied the approved push. The dir is now the conversation's:
// named for its first session, shared by every continuation and resume of it.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../src/sessions/index.js";
import type { ResumeSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const success = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;

let tmp: string;
let store: Store;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "continuation-state-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const stateDirOf = (id: number): string => join(tmp, "data", "loomwright-state", `session-${id}`);
const hostDir = (env: Record<string, string | undefined> | undefined): string | undefined => env?.["LOOMWRIGHT_HOST_STATE_DIR"];

function setup() {
  const fakes = fakeSessions();
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    fakes.deps,
  );
  return { manager, fakes };
}

async function completeLast(fakes: ReturnType<typeof fakeSessions>, done: Promise<string>): Promise<void> {
  const call = fakes.calls[fakes.calls.length - 1];
  call?.stream.push(success("done"));
  call?.stream.end();
  expect(await done).toBe("completed");
}

describe("a continuation keeps its conversation's Loomwright state dir (28i)", () => {
  it("a continuation, and a continuation of it, run in the first session's dir and see what it left there", async () => {
    const { manager, fakes } = setup();
    const first = await manager.startSession(startParams(tmp));
    expect(hostDir(fakes.calls[0]?.options.env)).toBe(stateDirOf(first.id));
    // Loomwright's host-mode state.md, as the run's Supervisor left it.
    writeFileSync(join(stateDirOf(first.id), "state.md"), "## Session\n- branch: feature/x\n");
    await completeLast(fakes, first.done);

    const second = await manager.startSession(startParams(tmp, { continueFrom: first.id, prompt: "approved: go on" }));
    expect(second.id).not.toBe(first.id);
    expect(hostDir(fakes.calls[1]?.options.env)).toBe(stateDirOf(first.id));
    expect(existsSync(join(stateDirOf(first.id), "state.md"))).toBe(true);
    expect(existsSync(stateDirOf(second.id))).toBe(false);
    await completeLast(fakes, second.done);

    const third = await manager.startSession(startParams(tmp, { continueFrom: second.id, prompt: "again" }));
    expect(hostDir(fakes.calls[2]?.options.env)).toBe(stateDirOf(first.id));
    await completeLast(fakes, third.done);
  });

  it("a resume of a continuation uses the first session's dir too", async () => {
    const { manager, fakes } = setup();
    const first = await manager.startSession(startParams(tmp));
    await completeLast(fakes, first.done);
    const second = await manager.startSession(startParams(tmp, { continueFrom: first.id }));
    await vi.waitFor(() => expect(manager.getSession(second.id)?.status).toBe("running"));
    await manager.stopAll({ mode: "shutdown" });
    expect(await second.done).toBe("interrupted");
    const resume: ResumeSessionParams = { permissionMode: "default", cwd: tmp, policy: { allowedTools: ["Read"], allowedBashPrefixes: [] } };
    await manager.resumeSession(second.id, resume);
    await manager.stopAll();
    expect(fakes.calls.map((c) => hostDir(c.options.env))).toEqual([stateDirOf(first.id), stateDirOf(first.id), stateDirOf(first.id)]);
  });

  it("separate conversations keep separate dirs", async () => {
    const { manager, fakes } = setup();
    const a = await manager.startSession(startParams(tmp));
    await completeLast(fakes, a.done);
    const b = await manager.startSession(startParams(tmp));
    await completeLast(fakes, b.done);
    expect(fakes.calls.map((c) => hostDir(c.options.env))).toEqual([stateDirOf(a.id), stateDirOf(b.id)]);
  });
});
