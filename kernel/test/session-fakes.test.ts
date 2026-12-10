// The shared session fakes themselves. On 2026-12-09 three vitest workers spun for ~21 hours on
// `automate-launch.test.ts`'s first S1 test: a session's wait (`while (!settled) await this.#sleep(...)`, since
// replaced in #407) ran on the fakes' `sleep: async () => {}`, which only ever awaits a microtask. The delivery that
// would set `settled` needed subprocess I/O, a macrotask, so it never ran; nor did the test's timeout, the hooks'
// timeouts or vitest's IPC, all timers. The worker could not fail, time out or tear down, and outlived its run.
// `manager.ts`'s pending-approval poll still waits on the injected sleep, so the fake must never starve the loop.
import { describe, expect, it } from "vitest";
import { fakeSessions } from "./session-fakes.js";

describe("fakeSessions' sleep", () => {
  it("yields to timers and I/O, so a poll loop on it can never starve the event loop", async () => {
    const { deps } = fakeSessions();
    let fired = false;
    setTimeout(() => {
      fired = true;
    }, 0);
    // Bounded, so a starving sleep fails this test rather than hanging the worker the way the real loop did.
    let spins = 0;
    while (!fired && spins < 100_000) {
      await deps.sleep?.(250);
      spins++;
    }
    expect(fired).toBe(true);
  });
});
