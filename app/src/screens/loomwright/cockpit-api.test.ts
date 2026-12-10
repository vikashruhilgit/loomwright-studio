// When a polled read reads again, and what a failed reply says. 2026-12-10: one slow read of the Lanes page stopped
// its polling for good, and the page showed a working lane as stopped behind "the kernel could not be reached".
import { describe, expect, it } from "vitest";
import { pollsAgain, replyProblem } from "./cockpit-api";

const live = (body: { live: boolean }): boolean => body.live;

describe("pollsAgain", () => {
  it("polls while the good body is busy, and stops when it is not", () => {
    expect(pollsAgain({ kind: "ok", status: 200, body: { live: true } }, { live: true }, live)).toBe(true);
    expect(pollsAgain({ kind: "ok", status: 200, body: { live: false } }, { live: false }, live)).toBe(false);
  });

  it("keeps polling after a slow, unreachable or failed read while the page shows something live, or nothing yet", () => {
    const slow = { kind: "unreachable", message: "the kernel took too long to answer", timedOut: true } as const;
    expect(pollsAgain(slow, { live: true }, live)).toBe(true);
    expect(pollsAgain({ kind: "unreachable", message: "the kernel could not be reached" }, { live: true }, live)).toBe(true);
    expect(pollsAgain({ kind: "failed", message: "no answer from the kernel" }, undefined, live)).toBe(true);
    expect(pollsAgain({ kind: "refused", status: 503, error: "unavailable", message: undefined, body: { error: "unavailable" } }, undefined, live)).toBe(true);
    // A finished page that fails to re-read is not polled.
    expect(pollsAgain(slow, { live: false }, live)).toBe(false);
  });

  it("never polls a 4xx refusal: it answers the same next time", () => {
    expect(pollsAgain({ kind: "refused", status: 404, error: "not_found", message: "no such run", body: { error: "not_found" } }, { live: true }, live)).toBe(false);
  });
});

describe("replyProblem", () => {
  it("says a slow kernel took too long and keeps 'could not be reached' for a failed connection", () => {
    expect(replyProblem("GET …/lanes/:run_id", { kind: "unreachable", message: "the kernel took too long to answer", timedOut: true })).toBe("the kernel took too long to answer");
    expect(replyProblem("GET …/lanes/:run_id", { kind: "unreachable", message: "the kernel could not be reached" })).toBe("the kernel could not be reached");
  });
});
