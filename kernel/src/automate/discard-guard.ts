// The in-memory mark of owner work on a checkout's Loomwright state in progress, per checkout: a Discard attempt
// (phase 8 item 23s) or a Retire (27b, which since 28c also closes the run through Loomwright's own scripts). The
// Discard route (`../gui/discard-attempt.ts`) holds it from before its plan read until its last step; the Retire route
// (`../gui/paused-runs.ts`) from before its checks until its event is recorded. Their slow steps (janitor, git,
// Loomwright's queue-checkoff and driver) run outside any store transaction, and the kernel serves other requests and
// runs its event loop meanwhile. So every path that could start a session in that checkout reads the mark first:
// Resume and Reply answer 409 `discard_running` or `retire_running` (`../gui/paused-runs.ts`, whose `GET
// /automate/paused-runs` also reports every run in that checkout as blocked so, so the board turns them off), a
// second Discard or Retire is refused, and the `automate-run` launch is deferred (`./launch.ts`: parked
// `discard_running` whichever work holds the mark, never consumed, woken when the work ends), so no scheduled,
// backlog, review or continuation launch starts a session while the attempt's branch is being deleted or the run is
// being closed, and each runs once after.
//
// A leaf: no import but path resolution, no process (`automate-merge-check.test.ts` scans this folder). In memory
// only, so a kernel restart ends the work with it, which is correct: the restart ended the work's steps too, and a
// launch it deferred runs at its parked `not_before`.
import { resolvedPath } from "../protected-paths.js";

/** Which owner work holds a checkout's mark. */
export type CheckoutWork = "discard" | "retire";

/** The checkouts (realpath-resolved, as `sessions.cwd` is) owner work is acting on now, with which work. */
const busy = new Map<string, CheckoutWork>();

/**
 * Marks `work` running in `checkout` and returns the mark, which `endDiscard` takes back (the key itself, so a
 * checkout path that resolves differently by then cannot leave the mark behind); `null`, nothing marked, when one
 * already is (either work: a Discard and a Retire of one checkout never overlap).
 */
export function beginCheckoutWork(checkout: string, work: CheckoutWork): string | null {
  const key = resolvedPath(checkout);
  if (busy.has(key)) return null;
  busy.set(key, work);
  return key;
}

/** `beginCheckoutWork(checkout, "discard")`. */
export function beginDiscard(checkout: string): string | null {
  return beginCheckoutWork(checkout, "discard");
}

/** Ends the mark `beginCheckoutWork` or `beginDiscard` returned. Idempotent. */
export function endDiscard(mark: string): void {
  busy.delete(mark);
}

/** The 409 / block code of the owner work acting on `checkout` now (`discard_running`, `retire_running`), or `undefined`. */
export function checkoutWorkBlockIn(checkout: string): "discard_running" | "retire_running" | undefined {
  const work = busy.get(resolvedPath(checkout));
  return work === undefined ? undefined : work === "retire" ? "retire_running" : "discard_running";
}

/** Whether any owner work (a Discard or a Retire) is acting on `checkout` now: the launch defers while it is. */
export function discardRunningIn(checkout: string): boolean {
  return busy.has(resolvedPath(checkout));
}
