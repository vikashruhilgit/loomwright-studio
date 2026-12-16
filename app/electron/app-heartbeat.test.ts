// D112: the main process beats the kernel from its own timer, so a hung main thread falls silent and the kernel
// notices (`kernel/src/console/app-watch.ts`). Pins: a beat at once and then every `APP_HEARTBEAT_MS`, one in flight
// at a time, a timer that never keeps the process alive, a failure logged once by reason, and `closing` on Quit.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult } from "../src/api/contract";
import { APP_HEARTBEAT_MS, APP_HEARTBEAT_PATH, startAppHeartbeat } from "./app-heartbeat";

const PID = 4242;

function fakeKernel(answer: () => Promise<ApiResult<unknown>> = async () => ({ ok: true, status: 200, body: { ok: true } })) {
  const calls: ApiRequest[] = [];
  return {
    calls,
    kernel: {
      request: async (req: ApiRequest) => {
        calls.push(req);
        return answer();
      },
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the app heartbeat (D112)", () => {
  it("beats at once, then every APP_HEARTBEAT_MS, with the app's pid", async () => {
    const { kernel, calls } = fakeKernel();
    const beat = startAppHeartbeat({ kernel, pid: PID, log: () => undefined });
    await settle();
    expect(calls).toEqual([{ method: "POST", path: APP_HEARTBEAT_PATH, body: { pid: PID } }]);
    for (let i = 0; i < 10; i += 1) {
      vi.advanceTimersByTime(APP_HEARTBEAT_MS);
      await settle();
    }
    expect(calls).toHaveLength(11);
    beat.stop();
    vi.advanceTimersByTime(APP_HEARTBEAT_MS * 10);
    await settle();
    expect(calls).toHaveLength(11);
  });

  it("keeps one beat in flight: a kernel that does not answer gets no pile of beats", async () => {
    let release: (() => void) | undefined;
    const { kernel, calls } = fakeKernel(
      () =>
        new Promise((done) => {
          release = () => done({ ok: true, status: 200, body: { ok: true } });
        }),
    );
    const beat = startAppHeartbeat({ kernel, pid: PID, log: () => undefined });
    vi.advanceTimersByTime(APP_HEARTBEAT_MS * 5);
    await settle();
    expect(calls).toHaveLength(1);
    release?.();
    await settle();
    vi.advanceTimersByTime(APP_HEARTBEAT_MS);
    await settle();
    expect(calls).toHaveLength(2);
    beat.stop();
  });

  it("logs a failed beat once by reason, never a body, and again only after one lands", async () => {
    let result: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
    const { kernel } = fakeKernel(async () => result);
    const log = vi.fn();
    const beat = startAppHeartbeat({ kernel, pid: PID, log });
    await settle();
    vi.advanceTimersByTime(APP_HEARTBEAT_MS * 3);
    await settle();
    expect(log.mock.calls).toEqual([["heartbeat failed: unreachable (daemon_not_running)"]]);
    result = { ok: true, status: 200, body: { ok: true } };
    vi.advanceTimersByTime(APP_HEARTBEAT_MS);
    await settle();
    result = { ok: false, status: 404, body: { error: "not_found" } };
    vi.advanceTimersByTime(APP_HEARTBEAT_MS);
    await settle();
    expect(log.mock.calls).toEqual([["heartbeat failed: unreachable (daemon_not_running)"], ["heartbeat failed: HTTP 404"]]);
    beat.stop();
  });

  it("closing() stops the beats and tells the kernel, and never throws", async () => {
    const { kernel, calls } = fakeKernel(async () => {
      throw new Error("socket hang up");
    });
    const log = vi.fn();
    const beat = startAppHeartbeat({ kernel, pid: PID, log });
    await settle();
    await expect(beat.closing()).resolves.toBeUndefined();
    expect(calls.at(-1)).toEqual({ method: "POST", path: APP_HEARTBEAT_PATH, body: { pid: PID, closing: true } });
    vi.advanceTimersByTime(APP_HEARTBEAT_MS * 5);
    await settle();
    expect(calls).toHaveLength(2);
    expect(log.mock.calls).toEqual([["heartbeat failed (Error)"]]);
  });

  it("starts no timer that keeps the process alive", () => {
    vi.useRealTimers();
    const spy = vi.spyOn(globalThis, "setInterval");
    try {
      const beat = startAppHeartbeat({ kernel: fakeKernel().kernel, pid: PID, log: () => undefined });
      const handle = spy.mock.results[0]?.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
      beat.stop();
    } finally {
      spy.mockRestore();
    }
  });
});
