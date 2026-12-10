// @vitest-environment jsdom
// System health (D70): the page over a fake bridge. It shows the machine's numbers with no verdict, Loomwright's
// admission as Loomwright's, what Pause all and a hold each pause, and the processes with their owners, marking a
// leftover with the kernel's reason; it keeps the last reading through a failed read and says what failed.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthProcess, HealthReading } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { HealthScreen } from "./HealthScreen";
import { HEALTH_TEST_IDS as IDS } from "./model";

const proc = (over: Partial<HealthProcess>): HealthProcess => ({
  pid: 1,
  ppid: 1,
  started_at: "2026-12-09T17:00:00.000Z",
  age_s: 75_600,
  cpu_pct: 98.4,
  rss_mb: 512,
  command: "node vitest/dist/workers/forks.js",
  cmd_hash: "0123456789abcdef",
  cwd: "/Users/o/work/studio/.claude/worktrees/leak-e26c25",
  owner: { kind: "checkout", checkout: "/Users/o/work/studio", worktree: "/Users/o/work/studio/.claude/worktrees/leak-e26c25" },
  session_on_chain: false,
  kill: { offered: true, why: "No live session on its parent chain: a leftover in /Users/o/work/studio/.claude/worktrees/leak-e26c25." },
  ...over,
});

const READING: HealthReading = {
  schema_version: 1,
  at: "2026-12-10T13:53:00.000Z",
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "ok", version: "18.13.1", machine_health: false, hold: false, message: null },
  load: { one: 44.1, five: 30.2, fifteen: 9.95 },
  cpus: 12,
  memory: { total_mb: 24576, free_mb: 423, pressure: "warn", swap_used_mb: 2867, swap_total_mb: 4096 },
  disks: [{ mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 41984, total_mb: 471482 }],
  processes: [
    proc({ pid: 10550 }),
    proc({ pid: 30, command: "/Applications/Xcode.app/Contents/MacOS/Xcode", cwd: "/", owner: { kind: "other" }, kill: { offered: false, why: "Not Studio's or Loomwright's: report only. Close it in its own app or in Activity Monitor." } }),
    proc({ pid: 41, owner: { kind: "studio_session", session_id: 7, agent: "wright" }, kill: { offered: false, why: "Studio session 7's process: stop it from that session." } }),
    proc({ pid: 77, owner: { kind: "lane", checkout: "/Users/o/work/studio", run_id: "automate-2026-12-09-005520", lane: "L6" }, kill: { offered: false, why: "Lane L6's live session owns it." } }),
  ],
  processes_note: null,
  admission: { state: "overloaded", reason: "its defaults: busy at load 24, overloaded at 36" },
  warnings: [],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("System health", () => {
  it("shows the machine's numbers, Loomwright's admission as Loomwright's, and which pause pauses what", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.source).textContent).toContain("The kernel's own reading: Loomwright 18.13.1 has no machine-health.sh.");
    expect(screen.getByTestId(IDS.load).textContent).toContain("44 on 12 cores");
    expect(screen.getByTestId(IDS.load).textContent).toContain("1, 5, 15 min: 44 · 30 · 10");
    expect(screen.getByTestId(IDS.memory).textContent).toContain("24 GB RAM");
    expect(screen.getByTestId(IDS.swap).textContent).toContain("2.8 GB of 4 GB");
    expect(screen.getByTestId(IDS.memory).textContent).toContain("Memory pressure (the OS's own level): warn");
    expect(screen.getByTestId(IDS.disks).textContent).toContain("41 GB free of 460 GB");
    expect(screen.getByTestId(IDS.admission).textContent).toBe("Loomwright is holding new lanes: overloaded (its defaults: busy at load 24, overloaded at 36). This is Loomwright's own behaviour, not a Studio setting.");
    const pause = screen.getByTestId(IDS.pause).textContent ?? "";
    expect(pause).toContain("Pause all (in the bottom bar) pauses Studio's own sessions");
    expect(pause).toContain("does not touch Loomwright's lanes");
    expect(pause).toContain("Loomwright 18.13.1 has no automate-hold.sh, so Studio can't hold a run yet");
    // No verdict colour anywhere: no number is marked as a warning.
    expect(document.querySelector('[data-tone="attention"], [data-tone="danger"]')).toBeNull();
  });

  it("lists each process with its owner; only a leftover is marked, with the kernel's reason, and nothing offers a kill yet", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const rows = screen.getAllByTestId(IDS.processRow);
    expect(rows.map((r) => [r.getAttribute("data-pid"), r.getAttribute("data-owner"), r.getAttribute("data-leftover")])).toEqual([
      ["10550", "checkout", "yes"],
      ["30", "other", "no"],
      ["41", "studio_session", "no"],
      ["77", "lane", "no"],
    ]);
    const leak = within(rows[0] as HTMLElement);
    expect(leak.getByText("Worktree leak-e26c25 in studio")).toBeTruthy();
    expect(leak.getByText("leftover")).toBeTruthy();
    expect(leak.getByText("21 h")).toBeTruthy();
    expect(leak.getByText("98.4%")).toBeTruthy();
    expect(leak.getByText("512 MB")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("Not Studio's or Loomwright's")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/report only/)).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("Studio session 7 (wright)")).toBeTruthy();
    expect(within(rows[3] as HTMLElement).getByText("Lane L6 of automate-2026-12-09-005520")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /kill/i })).toBeNull();
  });

  it("reads again on its interval and on Refresh, keeps the last reading through a failed read, and says what failed", async () => {
    const fake = fakeBridge();
    let answer: "ok" | "down" = "ok";
    fake.route("GET /health", () => (answer === "ok" ? ok({ health: READING }) : { ok: false, status: 500, body: { error: "internal", message: "ps broke" } }));
    render(<HealthScreen api={fake.bridge} pollMs={5_000} />);
    await settle();
    expect(fake.requestsTo("GET /health")).toHaveLength(1);
    await settle(5_000);
    expect(fake.requestsTo("GET /health")).toHaveLength(2);
    answer = "down";
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await settle();
    expect(fake.requestsTo("GET /health")).toHaveLength(3);
    expect(screen.getByTestId(IDS.problem).textContent).toBe("The kernel answered 500: ps broke The numbers below are the last ones read.");
    expect(screen.getByTestId(IDS.load).textContent).toContain("44 on 12 cores");
  });

  it("shows Loomwright's own warnings as Loomwright's, and says where a low-disk warning comes from (D70 ruling 2)", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, source: "loomwright", warnings: ["disk_low: / has 41 GB free"] } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const warned = screen.getByTestId(IDS.warnings);
    expect(warned.textContent).toBe("Loomwright warns disk_low: / has 41 GB free");
    expect(warned.querySelector('[data-tone="attention"]')).not.toBeNull();
    expect(screen.getByTestId(IDS.diskWarning).textContent).toContain("A low-disk warning is Loomwright's, at its own level");
  });

  it("with the kernel's own reading, ships no disk level and says the warning is Loomwright's", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, warnings: [] } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.queryByTestId(IDS.warnings)).toBeNull();
    expect(screen.getByTestId(IDS.diskWarning).textContent).toBe("A low-disk warning comes from Loomwright's machine-health.sh, which this install doesn't have: Studio shows the numbers only.");
  });

  it("says plainly when the kernel has no System health reading", async () => {
    const fake = fakeBridge();
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.problem).textContent).toBe("This kernel has no System health reading. Update Studio's kernel to see it.");
    expect(screen.queryByTestId(IDS.machine)).toBeNull();
  });

  it("names Loomwright's machine-health.sh as the source when it is, and the hold as available when Loomwright has it", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, source: "loomwright", loomwright: { ...READING.loomwright, version: "18.20.0", machine_health: true, hold: true } } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.source).textContent).toContain("Read by Loomwright 18.20.0's machine-health.sh, plus Studio's own sessions.");
    expect(screen.getByTestId(IDS.pause).textContent).toContain("Hold run pauses Loomwright's lanes: nothing new starts in a held run, and running steps finish.");
  });
});
