// D298: Loomwright 19.5.0's `claimed_elsewhere` pause, every item left being built in another run. The line below is the
// one `automate-next-step.sh` (step `elsewhere`) writes. Studio shows who has what and what that run is doing, and
// never counts the pause as a stall.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { heldItemsOf, pauseWords } from "../src/automate/held-elsewhere.js";
import { pausedRuns, readRunState } from "../src/automate/run-state.js";
import { writeRunLock } from "./fixtures/loomwright-run-files/harness.js";

const A = "automate-2026-12-30-080000";
const B = "automate-2026-12-30-090000";
const C = "automate-2026-12-30-100000";
const X = ".supervisor/requirements/work/01-x.md";
const Y = ".supervisor/requirements/work/02-y.md";
const line = (held: string): string => `- 2026-12-30T09:00:10Z parked claimed_elsewhere — every item left is held: ${held}`;

let root: string;
const write = (id: string, status: string, current: string, reason: string, progress = "- 2026-12-30T08:00:00Z started"): void =>
  writeFileSync(join(root, ".supervisor", "automate", `${id}.md`), `# Automate Run: ${id}\n## Status: ${status}\n## Queue\n- [ ] ${X}\n## Current\n${current}\n- pause_reason: ${reason}\n## Progress\n${progress}\n`);
const NONE = "- item: null | status: null | pr: null | branch: null";
const onX = (status: string): string => `- item: ${X} | status: ${status} | pr: null | branch: null`;
const heldB = (held = `${X} (being built in ${A}, PR 7)`): void => write(B, "paused", NONE, "claimed_elsewhere", line(held));
const view = () => {
  const read = readRunState(root);
  if (!read.ok) throw new Error(read.reason);
  return pausedRuns(read).find((r) => r.run_id === B)?.held_elsewhere;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "studio-held-"));
  mkdirSync(join(root, ".supervisor", "automate"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the held items of the park line", () => {
  it("reads the run file that Loomwright 19.5.0 itself wrote (its own script in a throwaway checkout, 2026-12-30)", () => {
    const file = readFileSync(new URL("./fixtures/loomwright/claimed-elsewhere-19.5.0.md", import.meta.url), "utf8");
    writeFileSync(join(root, ".supervisor", "automate", `${B}.md`), file);
    write(A, "paused", onX("awaiting_merge"), "awaiting_merge");
    const [x, y] = [".supervisor/requirements/f/01-x.md", ".supervisor/requirements/f/02-y.md"];
    expect(view()).toEqual({
      items: [
        { item: x, why: `being built in ${A}, PR 7`, run_id: A },
        { item: y, why: `needs ${x}, which is not finished in ${A} yet`, run_id: A },
      ],
      more: 0,
      state: "merge",
    });
  });

  it("reads each item, its reason and the run that has it; a lane's run is its parent", () => {
    expect(heldItemsOf(["## Progress", line(`${X} (being built in ${A}-L2, PR 7); ${Y} (needs ${X}, which is not finished in ${A} yet)`)])).toEqual([
      { item: X, why: `being built in ${A}-L2, PR 7`, run_id: A },
      { item: Y, why: `needs ${X}, which is not finished in ${A} yet`, run_id: A },
    ]);
  });

  it("the last park counts, a coordinator's own wording is kept whole, and a line with nothing after it holds nothing", () => {
    expect(heldItemsOf([line(`${X} (being built in ${A})`), `- t parked claimed_elsewhere — 01-x is in ${C}`])).toEqual([{ item: null, why: `01-x is in ${C}`, run_id: C }]);
    expect(heldItemsOf(["- t parked claimed_elsewhere"])).toEqual([]);
    expect(heldItemsOf(["- t parked trail_pr_open — x"])).toEqual([]);
  });

  it("is cut to one line with no control characters, and clipped", () => {
    const why = heldItemsOf([line(`${X} (being built in ${A} \u001b[31m${"z".repeat(900)})`)])[0]?.why ?? "";
    expect(why).not.toContain("\u001b");
    expect(why.length).toBeLessThanOrEqual(300);
  });
});

describe("what the holding run is doing", () => {
  it.each([
    ["paused", onX("escalated"), "escalated", "stopped"],
    ["paused", onX("awaiting_merge"), "awaiting_merge", "merge"],
    ["running", onX("running"), "null", "stopped"],
    ["done", NONE, "null", "finished"],
  ])("%s, %s, %s with no lock: %s", (status, current, reason, state) => {
    write(A, status, current, reason);
    heldB();
    expect(view()).toEqual({ items: [{ item: X, why: `being built in ${A}, PR 7`, run_id: A }], more: 0, state });
  });

  it("a live lock means it goes on; a run file that is gone is finished; a line that names no run is unknown", () => {
    write(A, "running", onX("running"), "null");
    heldB();
    writeRunLock(root, process.pid);
    expect(view()?.state).toBe("going");
    rmSync(join(root, ".supervisor", "automate", `${A}.md`));
    expect(view()?.state).toBe("finished");
    write(B, "paused", NONE, "claimed_elsewhere");
    expect(view()).toEqual({ items: [], more: 0, state: "unknown" });
  });

  it("with two holding runs, the one that needs the owner leads", () => {
    write(A, "done", NONE, "null");
    write(C, "paused", onX("escalated"), "escalated");
    heldB(`${X} (being built in ${A}); ${Y} (being built in ${C})`);
    expect(view()?.state).toBe("stopped");
  });

  it("no other pause carries the field", () => {
    write(B, "paused", NONE, "trail_pr_open", line(`${X} (being built in ${A})`));
    expect(view()).toBeUndefined();
  });
});

it("says the pause in words for the Manager, Chat and the queue, and leaves every other reason as it is", () => {
  expect(pauseWords("claimed_elsewhere")).toBe("every item left is being built in another run");
  expect(pauseWords("trail_pr_open")).toBe("trail_pr_open");
  expect(pauseWords(null)).toBeNull();
});
