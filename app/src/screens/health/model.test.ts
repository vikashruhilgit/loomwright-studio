import { describe, expect, it } from "vitest";
import { dockHealthTip, dockMachineText, formatAge, formatLoad, formatMb, ownerText } from "./model";

describe("the System health words", () => {
  it("says sizes, loads and ages as people do", () => {
    expect([formatMb(512), formatMb(2867), formatMb(41984), formatMb(471482), formatMb(3 * 1024 * 1024)]).toEqual(["512 MB", "2.8 GB", "41 GB", "460 GB", "3 TB"]);
    expect([formatLoad(5.94), formatLoad(44.1)]).toEqual(["5.9", "44"]);
    expect([formatAge(40), formatAge(720), formatAge(5400), formatAge(75_600), formatAge(273_600)]).toEqual(["40 s", "12 min", "1 h 30 min", "21 h", "3 d 4 h"]);
  });

  it("puts the machine's numbers after the kernel word, and nothing when none were read", () => {
    const summary = { at: "", load1: 44.1, cpus: 12, swap_used_mb: 2867, pressure: null, warnings: [] };
    expect(dockMachineText(summary)).toBe("load 44/12, swap 2.8 GB");
    expect(dockHealthTip("working", summary)).toBe("System health · working · load 44/12, swap 2.8 GB");
    expect(dockHealthTip("idle", undefined)).toBe("System health · idle");
    expect(dockHealthTip("idle", { ...summary, load1: null, swap_used_mb: null })).toBe("System health · idle");
    // Loomwright's warnings join the numbers, in its words (D70 ruling 2).
    expect(dockHealthTip("working", { ...summary, warnings: ["disk_low: / has 41 GB free"] })).toBe("System health · working · load 44/12, swap 2.8 GB, Loomwright warns: disk_low: / has 41 GB free");
  });

  it("names every owner", () => {
    expect(ownerText({ kind: "checkout", checkout: "/w/studio", worktree: null })).toBe("Checkout studio");
    expect(ownerText({ kind: "loomwright", detail: "CI slot" })).toBe("Loomwright (CI slot)");
    expect(ownerText({ kind: "host_session" })).toBe("Claude Code session");
    expect(ownerText({ kind: "studio_session", session_id: 3, agent: null })).toBe("Studio session 3");
  });
});
