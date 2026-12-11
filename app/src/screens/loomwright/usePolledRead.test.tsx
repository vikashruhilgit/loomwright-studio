// @vitest-environment jsdom
// usePolledRead keeps a page on screen current (2026-12-11): an idle body is read again at the idle interval, so a
// change Loomwright makes on disk after an idle read shows; only one poll is in flight; a hidden window reads nothing
// until it is shown again, then reads at once.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reply } from "../schedules/model";
import { usePolledRead } from "./cockpit-api";

interface Body {
  readonly state: string;
}

const ok = (state: string): Reply<Body> => ({ kind: "ok", status: 200, body: { state } });
const POLL = 100;
const IDLE = 1000;

function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Lets the hook's pending read land. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

describe("usePolledRead", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility("visible");
  });
  afterEach(() => {
    vi.useRealTimers();
    setVisibility("visible");
  });

  it("reads an idle body again at the idle interval, and a change on disk after idle shows", async () => {
    let onDisk = "paused";
    const load = vi.fn(async () => ok(onDisk));
    const { result } = renderHook(() => usePolledRead("k", load, (b) => b.state === "running", POLL, IDLE));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current.read.lastOk?.state).toBe("paused");

    // Idle: no read at the busy interval.
    await advance(POLL * 5);
    expect(load).toHaveBeenCalledTimes(1);

    // Loomwright moves on (a coordinator wake resumes the run); the idle read picks it up.
    onDisk = "running";
    await advance(IDLE - POLL * 5);
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.read.lastOk?.state).toBe("running");

    // Busy again: back to the poll interval.
    await advance(POLL);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("keeps one poll in flight: the next read is scheduled only once the last one landed", async () => {
    let resolve: ((r: Reply<Body>) => void) | undefined;
    const load = vi.fn(() => new Promise<Reply<Body>>((r) => (resolve = r)));
    renderHook(() => usePolledRead("k", load, () => true, POLL, IDLE));
    await advance(POLL * 20);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve?.(ok("running"));
      await Promise.resolve();
    });
    await advance(POLL);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("reads nothing while the window is hidden, and reads at once when it is shown", async () => {
    const load = vi.fn(async () => ok("running"));
    renderHook(() => usePolledRead("k", load, () => true, POLL, IDLE));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    setVisibility("hidden");
    await advance(IDLE * 3);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      setVisibility("visible");
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("stops reading on unmount, a hidden window's wait included", async () => {
    const load = vi.fn(async () => ok("idle"));
    const { unmount } = renderHook(() => usePolledRead("k", load, () => false, POLL, IDLE));
    await settle();
    setVisibility("hidden");
    await advance(IDLE);
    unmount();
    setVisibility("visible");
    await advance(IDLE * 3);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
