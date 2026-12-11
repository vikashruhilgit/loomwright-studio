// When a polled read reads again, and what a failed reply says. 2026-12-10: one slow read of the Lanes page stopped
// its polling for good, and the page showed a working lane as stopped behind "the kernel could not be reached".
import { describe, expect, it } from "vitest";
import { nextReadIn, replyProblem } from "./cockpit-api";

const live = (body: { live: boolean }): boolean => body.live;
const POLL = 2000;
const IDLE = 15_000;

// 2026-12-11: a page that read one idle moment (`busy` false) never read again, so the Loomwright pages kept showing
// old state after a coordinator wake resumed the run or a lane parked. An idle page now reads at the slow interval.
describe("nextReadIn", () => {
  it("reads at the poll interval while the good body is busy, and at the idle interval (never not at all) when it is not", () => {
    expect(nextReadIn({ kind: "ok", status: 200, body: { live: true } }, { live: true }, live, POLL, IDLE)).toBe(POLL);
    expect(nextReadIn({ kind: "ok", status: 200, body: { live: false } }, { live: false }, live, POLL, IDLE)).toBe(IDLE);
  });

  it("reads again soon after a slow, unreachable or failed read while the page shows something live, or nothing yet", () => {
    const slow = { kind: "unreachable", message: "the kernel took too long to answer", timedOut: true } as const;
    expect(nextReadIn(slow, { live: true }, live, POLL, IDLE)).toBe(POLL);
    expect(nextReadIn({ kind: "unreachable", message: "the kernel could not be reached" }, { live: true }, live, POLL, IDLE)).toBe(POLL);
    expect(nextReadIn({ kind: "failed", message: "no answer from the kernel" }, undefined, live, POLL, IDLE)).toBe(POLL);
    expect(nextReadIn({ kind: "refused", status: 503, error: "unavailable", message: undefined, body: { error: "unavailable" } }, undefined, live, POLL, IDLE)).toBe(POLL);
    // An idle page that fails to re-read keeps reading at the idle interval.
    expect(nextReadIn(slow, { live: false }, live, POLL, IDLE)).toBe(IDLE);
  });

  it("reads a 4xx refusal again only at the idle interval: it mostly answers the same, but an unknown run may be linked later", () => {
    expect(nextReadIn({ kind: "refused", status: 404, error: "not_found", message: "no such run", body: { error: "not_found" } }, { live: true }, live, POLL, IDLE)).toBe(IDLE);
  });
});

describe("replyProblem", () => {
  it("says a slow kernel took too long and keeps 'could not be reached' for a failed connection", () => {
    expect(replyProblem("GET …/lanes/:run_id", { kind: "unreachable", message: "the kernel took too long to answer", timedOut: true })).toBe("the kernel took too long to answer");
    expect(replyProblem("GET …/lanes/:run_id", { kind: "unreachable", message: "the kernel could not be reached" })).toBe("the kernel could not be reached");
  });
});
