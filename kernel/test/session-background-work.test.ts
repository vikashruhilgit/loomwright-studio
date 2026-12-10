// Bug 7 (run automate-2026-12-09-005520, 2026-12-10 10:14Z): coordinator session 429 started `wave-build` in the
// background (task b6b7qnb4s), ended its turn, and the kernel closed the SDK input on that first `result`. The CLI then
// wound down and killed the background shell: its output file read "[killed]", no wave branch was pushed, and the owner
// ran wave-build by hand.
//
// Probed on the real CLI the kernel ships (SDK 0.3.284; `docs/evidence/session-background-work-probe-2026-12-10.md`):
// closing the input on the first result killed a background `sleep 25 && echo ok > marker` 5 s later
// (`task_updated status: killed`, no marker); keeping the input open while `system/background_tasks_changed` listed a
// live task let it finish, the CLI ran the task notification turn (a second `result`), and the marker was written.
//
// So the kernel keeps a session's input open while its CLI reports live background work, and closes it once none is
// left, or at the kernel's own ceiling (invariant 2: the kernel, not the model, decides how long a session lives).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../src/sessions/index.js";
import type { CancelTimer } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { NOTIFICATION_TURN_GRACE_MS } from "../src/sessions/manager.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-bg-work-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const result = (text: string): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: text, modelUsage: {} }) as unknown as SDKMessage;
const tasks = (...list: { id: string; ambient?: boolean }[]): SDKMessage =>
  ({ type: "system", subtype: "background_tasks_changed", tasks: list.map((t) => ({ task_id: t.id, task_type: "local_bash", description: `task ${t.id}`, ...(t.ambient ? { ambient: true } : {}) })) }) as unknown as SDKMessage;

/** A manager over a fake CLI that exits when its input ends (as the real one does), with the timers `schedule` gives. */
function setup(schedule?: (fn: () => void, ms: number) => CancelTimer, ceilingMs?: number) {
  const fakes = fakeSessions({ exitOnInputEnd: true });
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, ...(ceilingMs === undefined ? {} : { backgroundWaitCeilingMs: ceilingMs }) },
    { ...fakes.deps, ...(schedule === undefined ? {} : { schedule }) },
  );
  return { fakes, manager };
}

const kinds = (id: number): { kind: string; payload: Record<string, unknown> }[] =>
  store
    .prepare<[number], { kind: string; payload_json: string }>("SELECT kind, payload_json FROM events WHERE session_id = ? AND kind LIKE 'session_input_%' ORDER BY id")
    .all(id)
    .map((r) => ({ kind: r.kind, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));

describe("a session's background work outlives its first result", () => {
  it("the live sequence: a result while wave-build runs in the background holds the input; the task's end closes it", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    if (stream === undefined) throw new Error("no stream");
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push(tasks({ id: "b6b7qnb4s" }));
    stream.push(result("Started wave-build in the background."));
    await flush();
    // Before the fix the kernel closed the input here: the CLI exited and killed wave-build.
    expect(manager.getSession(h.id)?.status).toBe("running");
    expect(kinds(h.id)).toEqual([{ kind: "session_input_held", payload: expect.objectContaining({ tasks: ["b6b7qnb4s"] }) }]);
    // wave-build ends. The CLI then runs the work's notification turn; its tool calls need the input open (session 431:
    // with it closed, the CLI refused that turn's Read and gate-auto.sh list, "The user doesn't want to take this action").
    stream.push(tasks());
    await flush();
    expect(manager.getSession(h.id)?.status).toBe("running");
    stream.push(fakeMsg.init(h.sdkSessionId));
    stream.push({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Reading the output." }] } } as unknown as SDKMessage);
    await flush();
    expect(manager.getSession(h.id)?.status).toBe("running");
    // The notification turn's result, with no background work left, closes the input.
    stream.push(result("Wave PR opened."));
    expect(await h.done).toBe("completed");
    expect(await h.result).toBe("Wave PR opened.");
    expect(kinds(h.id).map((e) => [e.kind, e.payload.reason])).toEqual([
      ["session_input_held", undefined],
      ["session_input_released", "background_done"],
    ]);
    await vi.waitFor(() => expect(fakes.allGroupsGone()).toBe(true));
  });

  it("a result with no live background work closes the input at once, as before (nothing recorded)", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "t1" }));
    stream?.push(tasks());
    stream?.push(result("hi back"));
    expect(await h.done).toBe("completed");
    expect(kinds(h.id)).toEqual([]);
  });

  it("an ambient task (a live-update watcher, not activity) never holds the input", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "w1", ambient: true }));
    stream?.push(result("hi back"));
    expect(await h.done).toBe("completed");
    expect(kinds(h.id)).toEqual([]);
  });

  it("the kernel's ceiling closes a held input (the CLI then winds its background work down)", async () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      const t = { fn, ms };
      timers.push(t);
      return () => {
        timers.splice(timers.indexOf(t), 1);
      };
    };
    const { fakes, manager } = setup(schedule, 1234);
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "slow" }));
    stream?.push(result("waiting"));
    await flush();
    expect(manager.getSession(h.id)?.status).toBe("running");
    const ceiling = timers.find((t) => t.ms === 1234);
    expect(ceiling).toBeDefined();
    ceiling?.fn();
    expect(await h.done).toBe("completed");
    expect(kinds(h.id).map((e) => [e.kind, e.payload.reason])).toEqual([
      ["session_input_held", undefined],
      ["session_input_released", "ceiling"],
    ]);
  });

  // Review of #417: a stop closes the input itself, so a held input's timers must go with it; else a timer firing before
  // the session concludes appends `session_input_released` after the stop.
  it("an owner stop of a held session drops the hold: no release is recorded after it", async () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      const t = { fn, ms };
      timers.push(t);
      return () => {
        timers.splice(timers.indexOf(t), 1);
      };
    };
    const { fakes, manager } = setup(schedule, 1234);
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "slow" }));
    stream?.push(result("waiting"));
    await flush();
    const ceiling = timers.find((t) => t.ms === 1234);
    expect(ceiling).toBeDefined();
    const stopped = manager.stopSession(h.id);
    expect(timers.find((t) => t.ms === 1234)).toBeUndefined();
    ceiling?.fn(); // a timer that already fired in the window is a no-op
    await stopped;
    await h.done;
    expect(kinds(h.id).map((e) => e.kind)).toEqual(["session_input_held"]);
  });

  it("work that ends with no notification turn closes the input after the grace", async () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      const t = { fn, ms };
      timers.push(t);
      return () => {
        timers.splice(timers.indexOf(t), 1);
      };
    };
    const { fakes, manager } = setup(schedule);
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "t1" }));
    stream?.push(result("waiting"));
    stream?.push(tasks());
    await flush();
    expect(manager.getSession(h.id)?.status).toBe("running");
    const grace = timers.find((t) => t.ms === NOTIFICATION_TURN_GRACE_MS);
    expect(grace).toBeDefined();
    grace?.fn();
    expect(await h.done).toBe("completed");
    expect(kinds(h.id).map((e) => e.payload.reason)).toEqual([undefined, "background_done"]);
  });

  it("a caller that keeps the session open (closeInputOnResult false) is untouched", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp, { closeInputOnResult: false }));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push(tasks({ id: "t1" }));
    stream?.push(result("one"));
    stream?.push(tasks());
    await flush();
    expect(manager.getSession(h.id)?.status).toBe("running");
    expect(kinds(h.id)).toEqual([]);
    await manager.stopSession(h.id);
  });
});
