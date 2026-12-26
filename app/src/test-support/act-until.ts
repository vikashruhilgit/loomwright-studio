// Test-only: repeat an action until the page shows its result.
//
// Never act inside a Testing Library `waitFor` callback. `waitFor` calls it again on every DOM change, so an action
// that changes the DOM calls itself again before any timer can run, and neither `waitFor`'s timeout nor vitest's
// can end it (2026-12-26: a worker used a full core for 42 minutes). `app/scripts/wait-for-actions.test.ts` refuses
// that pattern. This loop acts once per turn and yields to timers between turns, so its own timeout always holds.
import { act } from "@testing-library/react";

/** Run `action`, then `check`, every `intervalMs` until `check` stops throwing; its last error is thrown after `timeoutMs`. */
export async function actUntil(action: () => void, check: () => void, timeoutMs = 1_000, intervalMs = 50): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    action();
    try {
      check();
      return;
    } catch (error) {
      if (performance.now() >= deadline) throw error;
    }
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, intervalMs)));
  }
}
