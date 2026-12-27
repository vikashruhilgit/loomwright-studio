import { describe, expect, it } from "vitest";
import { namesOf, notStopped, notStoppedFailure } from "./not-stopped";

const run = (outcomes: readonly string[], error?: string) => ({ parent_run_id: "automate-1", lanes: outcomes.map((outcome, i) => ({ lane: `L${i + 1}`, outcome, detail: "" })), ...(error === undefined ? {} : { error }) });

describe("what the kill switch could not stop (D240)", () => {
  it("is nothing when everything stopped, had ended, or there was nothing to stop", () => {
    const sessions = [{ id: 1, status: "stopped" }, { id: 2, status: "failed", ended_on_its_own: true }, { id: 3, status: "completed" }];
    expect(notStopped({ engaged: true, sessions, lanes: [run(["removed", "stopped", "not_running"])] })).toEqual([]);
    expect(notStoppedFailure({ engaged: true, sessions: [] })).toBeUndefined();
  });

  it("names every session and lane not confirmed stopped, one it doesn't know the outcome of included", () => {
    expect(notStopped({ sessions: [{ id: 4, status: "failed" }], lanes: [run(["failed", "term_sent", "new_word"], "cut short")] }).map((l) => l.name)).toEqual([
      "session #4",
      "lane L1 of run automate-1",
      "lane L2 of run automate-1",
      "lane L3 of run automate-1",
      "the lanes of run automate-1",
    ]);
    expect(notStopped({ sessions: [], lanes: { error: "x" } })).toEqual([{ name: "the lanes of the running runs", why: "x" }]);
  });

  it("names three, then counts, and the details name them all", () => {
    const body = { sessions: [1, 2, 3, 4, 5].map((id) => ({ id, status: "stop_failed", error: "kill_incomplete" })) };
    expect(namesOf(notStopped(body))).toBe("session #1, session #2, session #3 and 2 more");
    expect(notStoppedFailure(body)?.report).toMatchObject({ happened: "unknown", code: "not_all_stopped" });
    expect(notStoppedFailure(body)?.report.more).toHaveLength(5);
  });
});
