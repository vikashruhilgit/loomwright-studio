// The lane states Loomwright writes, read in one place for every screen that lists or counts a run's lanes. Two reads
// name them, and one word differs between the two:
//   `GET …/lanes` (`LaneRunView.lanes`) passes on Loomwright's own `lane-status` word: a merged lane whose folder is
//     cleaned up reads `removed`, and one whose work is finished but not closed out yet reads `done` or `merged`.
//   The other reads (paused runs, lane run files) use the kernel's words, where `done` is the finished lane.
// `laneStanding` turns the first into the second (`LaneKernelState`), which is what the Lanes tab counts. Pure.

const STANDING: Readonly<Record<string, string>> = { removed: "done", done: "closing", merged: "closing" };

/** Where a lane of `GET …/lanes` stands, in the kernel's words: `removed` is `done`, `done` and `merged` are `closing`. */
export const laneStanding = (state: string): string => STANDING[state] ?? state;

/** `lanes` of `GET …/lanes` with each state as `laneStanding` reads it. */
export const standingLanes = <T extends { readonly state: string }>(lanes: readonly T[]): readonly T[] => lanes.map((l) => ({ ...l, state: laneStanding(l.state) }));

/** Nothing is left for the lane or the owner to do. */
const SETTLED: ReadonlySet<string> = new Set(["done", "closing", "abandoned", "merged", "removed"]);
export const laneSettled = (state: string): boolean => SETTLED.has(state);

/** A state in the Lanes tab's words: `closing` is "closing out", and `removed` is never shown as such: it reads as lost work. */
export const laneWords = (state: string): string => (state === "closing" ? "closing out" : state === "removed" ? "done" : state.replace(/_/g, " "));

/** States that stop until the owner acts, other than a question or a merge (`stalled` and `died` as the Lanes tab reads them). */
const STUCK: ReadonlySet<string> = new Set(["stalled", "died", "blocked_launch", "awaiting_go", "no_pr_stop"]);
export const laneStuck = (state: string): boolean => STUCK.has(state);

/** States of a lane that works, or goes on by itself from the owner's answer. */
const WORKING: ReadonlySet<string> = new Set(["running", "created", "resuming", "answer_pending"]);
export const laneWorking = (state: string): boolean => WORKING.has(state);
