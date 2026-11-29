// The in-memory mark of a Discard attempt in progress (phase 8 item 23s), per checkout. The Discard route
// (`../gui/discard-attempt.ts`) holds it from before its plan read until its last step. Its slow steps (janitor, git)
// run after its transaction commits, and the kernel serves other requests and runs its event loop meanwhile. So every
// path that could start a session in that checkout reads the mark first: Resume and Reply answer 409
// `discard_running` (`../gui/paused-runs.ts`, whose `GET /automate/paused-runs` also reports every run in that
// checkout as `blocked: "discard_running"`, so the board turns them off), a second Discard is refused, and the
// `automate-run` launch is deferred (`./launch.ts`: parked `discard_running`, never consumed, woken when the Discard
// ends), so no scheduled, backlog, review or continuation launch starts a session while the attempt's branch is being
// deleted, and each runs once after.
//
// A leaf: no import but path resolution, no process (`automate-merge-check.test.ts` scans this folder). In memory
// only, so a kernel restart ends a discard with it, which is correct: the restart ended the discard's steps too, and a
// launch it deferred runs at its parked `not_before`.
import { resolvedPath } from "../protected-paths.js";

/** The checkouts (realpath-resolved, as `sessions.cwd` is) a Discard is clearing now. */
const discarding = new Set<string>();

/**
 * Marks a Discard running in `checkout` and returns the mark, which `endDiscard` takes back (the key itself, so a
 * checkout path that resolves differently by then cannot leave the mark behind); `null`, nothing marked, when one
 * already is.
 */
export function beginDiscard(checkout: string): string | null {
  const key = resolvedPath(checkout);
  if (discarding.has(key)) return null;
  discarding.add(key);
  return key;
}

/** Ends the mark `beginDiscard` returned. Idempotent. */
export function endDiscard(mark: string): void {
  discarding.delete(mark);
}

/** Whether a Discard is clearing `checkout` now. */
export function discardRunningIn(checkout: string): boolean {
  return discarding.has(resolvedPath(checkout));
}
