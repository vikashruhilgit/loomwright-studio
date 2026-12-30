// D295: which runs the requirements read names for an item, so a row can say it is in another run too. Fixtures only:
// run files in a temporary checkout, no run, no Loomwright install.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHoldingRuns } from "../src/automate/run-history.js";

const R = ".supervisor/requirements";
const A = `${R}/a.md`;
const B = `${R}/b.md`;
const C = `${R}/c.md`;
const pr = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;

let ws: string;
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "d295-"));
});
afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
});

const put = (rel: string, text: string): void => {
  mkdirSync(join(ws, rel, ".."), { recursive: true });
  writeFileSync(join(ws, rel), text);
};
const item = (path: string, status: string): void => put(path, `# ${path}\n\n## Status: ${status}\n`);
const run = (id: string, title: string, status: string, queue: readonly string[], progress: readonly string[] = [], current: readonly string[] = []): void =>
  put(`.supervisor/automate/${id}.md`, [`# Automate Run: ${title}`, `## Status: ${status}`, "## Source", "- folder x", "## Queue", ...queue, "## Current", ...current, "## Progress", ...progress, ""].join("\n"));

const shown = (): readonly unknown[] => readHoldingRuns(ws).map((r) => [r.run_id, r.status, r.total, r.items.map((i) => [i.path, i.check, i.place])]);

describe("the runs that hold an item", () => {
  it("names every item of an unfinished run, with its place, reason and PR", () => {
    run("automate-2026-12-20-100000", "checkout fixes", "paused", [`- [x] ${A}`, `- [x] ${B}  # skipped: done in automate-2026-12-19-100000, PR 398`, `- [ ] ${C}`], [`- 2026-12-20T11:00:00Z closeout ${pr(12)}: stamped — ${A}`]);
    run("automate-2026-12-21-100000", "search", "running", [`- [ ] ${C}`]);
    expect(shown()).toEqual([
      ["automate-2026-12-21-100000", "running", 1, [[C, "open", 1]]],
      ["automate-2026-12-20-100000", "paused", 3, [[A, "done", 1], [B, "skipped", 2], [C, "open", 3]]],
    ]);
    const parked = readHoldingRuns(ws)[1];
    expect(parked).toMatchObject({ title: "checkout fixes", origin: "checkout" });
    expect(parked?.items.map((i) => [i.reason, i.pr?.number ?? null])).toEqual([[null, 12], ["done in automate-2026-12-19-100000, PR 398", null], [null, null]]);
  });

  it("names a finished run only for what it built and is still open, and only the newest such run", () => {
    item(A, "pending");
    item(B, "done");
    item(C, "pending");
    run("automate-2026-12-18-100000", "first try", "done", [`- [x] ${A}`]);
    run("automate-2026-12-19-100000", "second try", "done", [`- [x] ${A}`, `- [x] ${B}`, `- [x] ${C}  # skipped: later`]);
    expect(shown()).toEqual([["automate-2026-12-19-100000", "done", 3, [[A, "done", 1]]]]);
  });

  it("names a finished run for an item another run still holds open, whatever the item's own file says", () => {
    item(B, "done");
    run("automate-2026-12-19-100000", "built it", "done", [`- [x] ${B}`]);
    run("automate-2026-12-21-100000", "holds it", "paused", [`- [ ] ${B}`]);
    expect(shown()).toEqual([
      ["automate-2026-12-21-100000", "paused", 1, [[B, "open", 1]]],
      ["automate-2026-12-19-100000", "done", 1, [[B, "done", 1]]],
    ]);
  });

  it("never names a lane's own run file, which is its parent's, and answers nothing without a run folder", () => {
    expect(readHoldingRuns(ws)).toEqual([]);
    run("automate-2026-12-21-100000", "parent", "running", [`- [ ] ${A}`]);
    run("automate-2026-12-21-100000-L1", "lane one", "running", [`- [ ] ${A}`]);
    expect(shown()).toEqual([["automate-2026-12-21-100000", "running", 1, [[A, "open", 1]]]]);
  });
});
