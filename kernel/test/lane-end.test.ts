// D179: Loomwright's `end` of a lane that left the run without landing (loomwright#1293), read strictly and kept
// optional. The fixture is the live run automate-2026-12-17-202218's `lane-status --json` (L15 to L21), as #1293's
// `automate-lanes.sh` printed it on 2026-12-23 against a read-only copy of that run's files; machine paths scrubbed.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { laneEndOf } from "../src/loomwright/lane-end.js";
import { parseLaneStatusDetail } from "../src/loomwright/lane-page.js";

const LIVE = readFileSync(join(dirname(new URL(import.meta.url).pathname), "fixtures", "lane-end", "lane-status-202218.json"), "utf8");
const PR_1284 = "https://github.com/vikashruhilgit/loomwright/pull/1284";
const PR_1286 = "https://github.com/vikashruhilgit/loomwright/pull/1286";

describe("laneEndOf on the live run (automate-2026-12-17-202218)", () => {
  const detail = parseLaneStatusDetail(LIVE);
  const end = (lane: string) => detail?.lanes.find((l) => l.lane === lane)?.end;

  it("reads the document and leaves every landed lane's end null", () => {
    expect(detail?.lanes.map((l) => l.lane)).toEqual(["L15", "L16", "L17", "L18", "L19", "L20", "L21"]);
    expect(end("L15")).toBeNull();
    expect(end("L17")).toBeNull();
  });

  it("L16: deferred after a no-PR stop, its item done by L17 in #1286", () => {
    expect(end("L16")).toEqual({
      outcome: "deferred",
      reason_code: "no_pr_stop",
      reason: "Deferred to a later wave after its plan stopped with no PR",
      blocker: null,
      item_fate: { state: "done_by", lane: "L17", pr: PR_1286 },
      clears_when: "the owner refines the requirement; the next plan-waves plans it again",
    });
  });

  it("L18 to L20: deferred over a clash with L15 (#1284), cleared, the item retried as L21; L21 waits for a retry", () => {
    for (const lane of ["L19", "L20"]) {
      expect(end(lane)).toEqual({
        outcome: "deferred",
        reason_code: "AUT-OVERLAP",
        reason: "Deferred to a later wave: it changes the same files as L15 (loomwright/scripts/test-dispatch-pr-review.sh)",
        blocker: { lanes: [{ lane: "L15", pr: PR_1284 }], paths: ["loomwright/scripts/test-dispatch-pr-review.sh"], paths_total: 1, cleared: true },
        item_fate: { state: "requeued", lane: "L21", pr: null },
        clears_when: "it frees once L15 merges",
      });
    }
    expect(end("L18")?.blocker).toEqual({ lanes: [{ lane: "L15", pr: PR_1284 }, { lane: "L19", pr: null }], paths: expect.any(Array), paths_total: 6, cleared: true });
    expect(end("L21")?.item_fate).toEqual({ state: "requeued", lane: null, pr: null });
  });

  it("never carries the salvage path or the source", () => {
    expect(JSON.stringify(detail?.lanes.map((l) => l.end))).not.toMatch(/salvage|LANES_ROOT|"source"/);
  });
});

describe("laneEndOf is strict and optional", () => {
  const good = { outcome: "stopped", reason_code: "owner_stop", reason: "Stopped by the owner", blocker: null, item_fate: { state: "dropped", lane: null, pr: null }, clears_when: null };

  it("an install that does not emit end (18.34.0) reads null, as does end: null or a non-object", () => {
    const doc = JSON.parse(LIVE) as { lanes: Record<string, unknown>[] };
    const old = { ...doc, lanes: doc.lanes.map(({ end: _drop, ...rest }) => rest) };
    expect(parseLaneStatusDetail(JSON.stringify(old))?.lanes.every((l) => l.end === null)).toBe(true);
    for (const v of [undefined, null, "deferred", 3, [good]]) expect(laneEndOf(v)).toBeNull();
  });

  it("reads a well-formed end", () => {
    expect(laneEndOf(good)).toEqual({ ...good });
  });

  it("an unknown outcome is kept by its reason; with no reason either, nothing is shown", () => {
    expect(laneEndOf({ ...good, outcome: "vanished" })).toMatchObject({ outcome: null, reason: "Stopped by the owner" });
    expect(laneEndOf({ ...good, outcome: "vanished", reason: "" })).toBeNull();
  });

  it("drops each malformed part on its own, never guessing", () => {
    const e = laneEndOf({
      ...good,
      reason_code: "AUT OVERLAP; rm -rf",
      blocker: { lanes: [{ lane: "L15", pr: "javascript:alert(1)" }, { lane: "../x" }, "L3"], paths: ["a.ts", 4, ""], cleared: "yes" },
      item_fate: { state: "lost", lane: "L2" },
    });
    expect(e).toMatchObject({ reason_code: null, blocker: { lanes: [{ lane: "L15", pr: null }], paths: ["a.ts"], paths_total: 1, cleared: false }, item_fate: null });
    expect(laneEndOf({ ...good, item_fate: { state: "done_by", lane: "nope", pr: "https://github.com/o/r/pull/7" } })?.item_fate).toEqual({ state: "done_by", lane: null, pr: "https://github.com/o/r/pull/7" });
    expect(laneEndOf({ ...good, blocker: { lanes: [], paths: [] } })?.blocker).toBeNull();
  });

  it("treats every string as data: one line, control characters gone, bounded", () => {
    const e = laneEndOf({ ...good, reason: `line one\nline two\u0007${"x".repeat(400)}`, clears_when: "\u001b[31mred" });
    expect(e?.reason).not.toMatch(/[\n\u0007]/);
    expect(e?.reason?.length).toBe(300);
    expect(e?.clears_when).toBe("[31mred");
  });

  it("bounds the blocker's lanes and files", () => {
    const lanes = Array.from({ length: 30 }, (_, i) => ({ lane: `L${i + 1}`, pr: null }));
    const paths = Array.from({ length: 30 }, (_, i) => `f${i}.ts`);
    const e = laneEndOf({ ...good, blocker: { lanes, paths, cleared: true } });
    expect(e?.blocker?.lanes).toHaveLength(20);
    expect(e?.blocker?.paths).toHaveLength(20);
    expect(e?.blocker?.paths_total).toBe(30);
  });
});
