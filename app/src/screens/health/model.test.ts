import { describe, expect, it } from "vitest";
import type { HealthReading } from "../../api/contract";
import { diskGroupLine, diskGroups, dockHealthTip, dockMachineText, folderWords, formatAge, formatLoad, formatMb, memoryView, ownerBadge, ownerText, processName, volumeName } from "./model";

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
      ({ memory: { total_mb: 24576, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "warn", swap_used_mb: 2656, swap_total_mb: 4096, ...memory } }) as HealthReading;
    expect(memoryView(reading({}))).toEqual({
      value: "16 GB of 24 GB used",
      detail: "Memory pressure (the OS's own level): warn · 8 GB available · 4.1 GB compressed",
      used_mb: 16413,
    });
    // No available figure (an older Loomwright, or the kernel's own macOS reading): used is not reported, and free_mb is not used.
    for (const missing of [{ available_mb: null }, { available_mb: undefined }]) {
      expect(memoryView(reading({ ...missing, compressed_mb: null }))).toEqual({
        value: "24 GB RAM",
        detail: "Used: not reported · Memory pressure (the OS's own level): warn",
        used_mb: null,
      });
    }
    expect(memoryView(reading({ available_mb: null })).detail).toBe("Used: not reported · Memory pressure (the OS's own level): warn · 4.1 GB compressed");
    // Available is reported but compressed is not: the compressed figure is left out, not shown as zero.
    expect(memoryView(reading({ compressed_mb: null, pressure: null })).detail).toBe("Memory pressure: not reported on this OS · 8 GB available");
    // A reading that says more is available than installed never draws a negative bar.
    expect(memoryView(reading({ available_mb: 30000 })).used_mb).toBe(0);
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
