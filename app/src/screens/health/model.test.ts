import { describe, expect, it } from "vitest";
import type { HealthReading } from "../../api/contract";
import { admissionText, cpuView, diskGroupLine, diskGroups, dockHealthTip, dockMachineText, folderWords, formatAge, formatLoad, formatLoadBeside, formatMb, loadTrend, memoryView, ownerBadge, ownerText, processName, swapView, volumeName } from "./model";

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

  it("says memory used as total minus available, and 'not reported' rather than guessing from free memory", () => {
    const reading = (memory: Partial<HealthReading["memory"]>) =>
      ({ admission: { state: "ok", reason: null, busy_at: 24, overloaded_at: 36 }, memory: { total_mb: 24576, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "warn", swap_used_mb: 2656, swap_total_mb: 4096, ...memory } }) as HealthReading;
    expect(memoryView(reading({}))).toEqual({
      value: "The system says: getting tight",
      detail: "Loomwright goes by this answer, not by the GB used.",
      means: "Used is all memory that isn't free or inactive.",
      about: [
        "Memory pressure is the system's own measure of how tight memory is. Now: warn.",
        "4.1 GB is compressed: packed smaller so that more fits.",
        "8 GB is free or inactive. Activity Monitor counts used memory in another way, so its figure can differ.",
      ],
      used_mb: 16413,
    });
    // No available figure (an older Loomwright, or the kernel's own macOS reading): used is not reported, and free_mb is not used.
    for (const missing of [{ available_mb: null }, { available_mb: undefined }]) {
      expect(memoryView(reading({ ...missing, compressed_mb: null }))).toEqual({
        value: "The system says: getting tight",
        detail: "Loomwright goes by this answer, not by the GB used.",
        means: "The Mac has 24 GB. How much is in use was not reported.",
        about: ["Memory pressure is the system's own measure of how tight memory is. Now: warn."],
        used_mb: null,
      });
    }
    expect(memoryView(reading({ available_mb: null })).about).toContain("4.1 GB is compressed: packed smaller so that more fits.");
    expect(memoryView(reading({ pressure: "normal" })).value).toBe("The system says: fine");
    expect(memoryView(reading({ pressure: "critical" })).value).toBe("The system says: nearly full");
    // Available is reported but compressed is not: the compressed figure is left out, not shown as zero.
    expect(memoryView(reading({ compressed_mb: null, pressure: null }))).toMatchObject({ value: "The system gave no answer", detail: null, about: ["The system did not report its memory pressure level, its own measure of how tight memory is.", "8 GB is free or inactive. Activity Monitor counts used memory in another way, so its figure can differ."] });
    // Without Loomwright the card names nobody who goes by the answer, and an old reading speaks in the past.
    expect(memoryView({ ...reading({}), admission: null }).detail).toBe("Go by this answer, not by the GB used.");
    expect(memoryView(reading({}), "4 min")).toMatchObject({ value: "The system said: getting tight", detail: null });
    // A reading that says more is available than installed never shows less than none used.
    expect(memoryView(reading({ available_mb: 30000 })).used_mb).toBe(0);
  });
});

// The CPU card (D70, in the words the owner approved on 2026-12-25).
describe("the CPU card", () => {
  type Admission = HealthReading["admission"];
  const LW: Admission = { state: "ok", reason: null, busy_at: 24, overloaded_at: 36 };
  /** A steady machine at this load. */
  const at = (one: number, admission: Admission = LW, cpus = 12) => cpuView({ load: { one, five: one, fifteen: one }, cpus, admission } as HealthReading);
  const over = (state: string): Admission => ({ ...LW, state }) as Admission;

  it("says each headline up to and exactly on its limit", () => {
    const headlines = ([0, 11.99, 12, 23.99, 24, 35.99] as const).map((n) => [n, at(n).value]);
    expect(headlines).toEqual([
      [0, "Room to spare"],
      [11.99, "Room to spare"],
      [12, "All 12 cores in use"],
      [23.99, "All 12 cores in use"],
      [24, "Busy: things will feel slower"],
      [35.99, "Busy: things will feel slower"],
    ]);
    expect(at(36, over("overloaded")).value).toBe("Overloaded: Loomwright is holding new lanes");
  });

  it("takes the limits from Loomwright's reading, whatever they are", () => {
    const own: Admission = { state: "ok", reason: null, busy_at: 6, overloaded_at: 19.5 };
    // A busy limit under the core count: Loomwright calls it busy, so the card does too.
    expect(at(7, own)).toMatchObject({ value: "Busy: things will feel slower", detail: "About 5 of 12 cores are free. Steady for the last 15 minutes.", lanes: null });
    expect(at(19.7, { ...own, state: "overloaded" })).toMatchObject({ value: "Overloaded: Loomwright is holding new lanes", lanes: null });
  });

  it("says lanes are held only when Loomwright's reading says so", () => {
    // Its state is read a moment apart from the load, and can be unreadable: then the card says what it does at the level.
    for (const state of ["busy", "ok", "unknown"]) expect(at(40, over(state)).value).toBe("Overloaded: Loomwright holds new lanes at this level");
    // Memory pressure alone makes Loomwright hold lanes at a low load: the card must not read as if none were held.
    expect(at(5, over("overloaded"))).toMatchObject({ value: "Room to spare", lanes: "Loomwright is holding new lanes. For CPU load alone it does so at 36. Now: 5." });
    // Busy is not holding: only a lane that comes right after another one waits.
    expect(at(30, over("busy")).lanes).toBeNull();
  });

  it("speaks of an old reading in the past, with its age and nothing about now", () => {
    const old = (one: number) => cpuView({ load: { one, five: one, fifteen: one }, cpus: 12, admission: LW } as HealthReading, "4 min");
    expect([5, 13, 27, 44].map((n) => old(n).value)).toEqual(["Had room to spare 4 min ago", "All 12 cores were in use 4 min ago", "Was busy 4 min ago", "Was overloaded 4 min ago"]);
    expect(old(27)).toMatchObject({ detail: null, lanes: null });
  });

  it("without both of Loomwright's limits, has two headlines and never mentions lanes or Loomwright", () => {
    const none: Admission[] = [null, { state: "overloaded", reason: null }, { state: "overloaded", reason: null, busy_at: null, overloaded_at: null }, { state: "overloaded", reason: null, busy_at: 24, overloaded_at: null }];
    for (const admission of none) {
      expect(at(3, admission).value).toBe("Room to spare");
      for (const n of [12, 24, 90]) expect(at(n, admission).value).toBe("All 12 cores in use");
      expect(at(90, admission).lanes).toBeNull();
      expect(Object.values(at(90, admission)).flat().join(" ")).not.toMatch(/lane|Loomwright/);
    }
  });

  it("counts what waits or is free, one or many", () => {
    const amount = (n: number, cpus?: number) => at(n, LW, cpus).detail?.replace(" Steady for the last 15 minutes.", "");
    expect([12, 12.4, 13, 14.2].map((n) => amount(n))).toEqual(["Almost nothing is waiting.", "Almost nothing is waiting.", "About 1 task is waiting.", "About 2 tasks are waiting."]);
    expect([0.2, 5, 11.2, 11.8].map((n) => amount(n))).toEqual(["Most of the CPU is free.", "About 7 of 12 cores are free.", "About 1 of 12 cores is free.", "Less than one core is free."]);
  });

  it("reads right on one core", () => {
    const one: Admission = { state: "ok", reason: null, busy_at: 2, overloaded_at: 3 };
    expect(at(0.3, one, 1)).toMatchObject({ value: "Room to spare", detail: "Most of the CPU is free. Steady for the last 15 minutes." });
    expect(at(0.8, one, 1).detail).toBe("Less than one core is free. Steady for the last 15 minutes.");
    expect(at(1, one, 1)).toMatchObject({ value: "The only core is in use", detail: "Almost nothing is waiting. Steady for the last 15 minutes." });
    expect(at(1, one, 1).about[1]).toBe("Load over the last 1, 5 and 15 minutes: 1 · 1 · 1, on 1 core.");
  });

  it("says so when the load, or the core count, was not reported", () => {
    const reading = (over: object) => cpuView({ load: null, cpus: 12, admission: LW, ...over } as HealthReading);
    expect(reading({})).toMatchObject({ value: "Not reported", detail: "12 cores.", lanes: null });
    expect(reading({ cpus: 1 }).detail).toBe("1 core.");
    expect(reading({ cpus: 0, load: { one: 3, five: 3, fifteen: 3 } })).toMatchObject({ value: "Not reported", detail: null, lanes: null });
  });

  it("never rounds a load across a limit it has not reached", () => {
    expect([13.2, 5.94, 35.7, 35.97, 36, 40.4].map((n) => formatLoadBeside(n, [12, 24, 36]))).toEqual(["13", "5.9", "35.7", "35.9", "36", "40"]);
    expect(formatLoadBeside(19.52, [19.55])).toBe("19.5");
    expect(formatLoadBeside(19.57, [19.55])).toBe("20");
    expect(at(35.7, { ...LW, state: "overloaded" } as Admission).lanes).toBe("Loomwright is holding new lanes. For CPU load alone it does so at 36. Now: 35.7.");
  });

  it("the trend: the last minute against the last 5, then the last 15; a move is over a quarter, and over 1", () => {
    const trend = (one: number, five: number, fifteen: number) => loadTrend({ one, five, fifteen });
    expect(trend(13, 11, 12)).toBe("Steady for the last 15 minutes.");
    // Exactly a quarter is not a move; just over is.
    expect(trend(25, 20, 20)).toBe("Steady for the last 15 minutes.");
    expect(trend(25.1, 20, 20)).toBe("Rising in the last few minutes.");
    expect(trend(14.9, 20, 20)).toBe("Falling in the last few minutes.");
    // Level with 5 minutes ago, but moved since 15.
    expect(trend(25, 22, 12)).toBe("Rising over the last 15 minutes.");
    expect(trend(12, 13, 25)).toBe("Falling over the last 15 minutes.");
    // The newest move wins: up on 15 minutes ago, but already falling.
    expect(trend(30, 50, 20)).toBe("Falling in the last few minutes.");
    // Under one task is noise on a quiet machine.
    expect(trend(1, 0.1, 0)).toBe("Steady for the last 15 minutes.");
    expect(trend(1.2, 0.1, 0)).toBe("Rising in the last few minutes.");
  });
});

describe("the swap card and the New lanes line", () => {
  it("says how much memory is on disk and what that means", () => {
    const swap = (used: number | null, total: number | null) => swapView({ memory: { swap_used_mb: used, swap_total_mb: total } } as HealthReading);
    expect(swap(2867, 4096)).toEqual({ value: "2.8 GB", detail: "The system moves memory to disk (swap) when it runs short. Disk is slower. 4 GB is set aside for it." });
    expect(swap(2867, null).detail).toBe("The system moves memory to disk (swap) when it runs short. Disk is slower.");
    expect(swap(0, 0)).toEqual({ value: "None", detail: "The system moves memory to disk (swap) when it runs short." });
    expect(swap(null, null)).toEqual({ value: "Not reported", detail: null });
  });

  it("says Loomwright holds new lanes at overloaded, and only spaces them out at busy", () => {
    const line = (state: string) => admissionText({ admission: { state, reason: null } } as HealthReading);
    expect(line("overloaded")).toBe("Loomwright is holding new lanes: overloaded.");
    expect(line("busy")).toBe("Loomwright starts new lanes one at a time, with a wait between them: busy.");
  });
});

describe("processName: what the process table leads with", () => {
  it("names an app by its executable, an interpreter by its script, and anything else by its program", () => {
    expect(processName("/Applications/Xcode.app/Contents/MacOS/Xcode")).toBe("Xcode");
    expect(processName("/Applications/Loomwright Studio.app/Contents/Frameworks/Loomwright Studio Helper (Renderer).app/Contents/MacOS/Loomwright Studio Helper (Renderer) --type=renderer --user-data-dir=/Users/o/Library/Application Support/Loomwright Studio")).toBe("Loomwright Studio Helper (Renderer)");
    expect(processName("/Users/o/.nvm/versions/node/v24.11.1/bin/node /Users/o/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd")).toBe("node daemon.js");
    expect(processName("/usr/local/bin/node --max-old-space-size=4096 node_modules/vitest/dist/workers/forks.js")).toBe("node forks.js");
    expect(processName("claude -p --output-format stream-json")).toBe("claude");
    expect(processName("/bin/zsh")).toBe("zsh");
  });

  it("gives Studio's own processes and every other owner one short badge", () => {
    expect(ownerBadge({ kind: "studio", part: "kernel" })).toBe("Studio kernel");
    expect(ownerBadge({ kind: "studio", part: "app" })).toBe("Studio app");
    expect(ownerText({ kind: "studio", part: "kernel" })).toBe("Studio's own kernel");
    expect(ownerBadge({ kind: "other" })).toBe("Other");
    expect(ownerBadge({ kind: "checkout", checkout: "/x/studio", worktree: "/x/studio/.claude/worktrees/w1" })).toBe("Worktree w1");
  });
});

// D139: the Disk free card says a shared APFS container once, and what it holds in a few words (full paths in About).
describe("disk card words", () => {
  const HOME = "/Users/owner";
  const owner = [
    { mount: "/", holds: ["/"], free_mb: 64307, total_mb: 471040 },
    { mount: "/System/Volumes/Data", holds: ["/Users/owner", "/var/folders/jh/x3k9q2l15d7b_0000gn/T/"], free_mb: 64307, total_mb: 471040 },
  ];
  it("groups volumes that read the same numbers, in order", () => {
    expect(diskGroups(owner)).toEqual([{ free_mb: 64307, total_mb: 471040, mounts: ["/", "/System/Volumes/Data"], holds: ["/", "/Users/owner", "/var/folders/jh/x3k9q2l15d7b_0000gn/T/"] }]);
    const two = diskGroups([...owner, { mount: "/Volumes/Ext", holds: [], free_mb: 1000, total_mb: 2000 }]);
    expect(two.map((g) => g.mounts)).toEqual([["/", "/System/Volumes/Data"], ["/Volumes/Ext"]]);
  });
  it("says each folder shortly: the kernel's labels and Loomwright's paths alike", () => {
    expect(folderWords("home", HOME)).toBe("your home");
    expect(folderWords("/Users/owner/", HOME)).toBe("your home");
    expect(folderWords("tmp", HOME)).toBe("temp files");
    expect(folderWords("/var/folders/jh/x/T/", HOME)).toBe("temp files");
    expect(folderWords("/private/tmp", HOME)).toBe("temp files");
    expect(folderWords("root", HOME)).toBe("the system");
    expect(folderWords("/", HOME)).toBe("the system");
    expect(folderWords("/Volumes/Work", HOME)).toBe("/Volumes/Work");
    expect(volumeName("/System/Volumes/Data")).toBe("Data volume");
    expect(volumeName("/")).toBe("/");
  });
  it("puts a group in one line under the figure, and a second group with its own free figure", () => {
    const [head] = diskGroups(owner);
    expect(diskGroupLine(head as never, HOME, false)).toBe("of 460 GB · / and Data volume · your home and temp files");
    expect(diskGroupLine({ free_mb: 1024, total_mb: 2048, mounts: ["/Volumes/Ext"], holds: [] }, HOME, true)).toBe("1 GB free of 2 GB · /Volumes/Ext");
  });
});
