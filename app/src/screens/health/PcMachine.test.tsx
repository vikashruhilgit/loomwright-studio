// @vitest-environment jsdom
// System health on Windows (D238): the PC's figures and Studio's Linux's stand apart, each under its own name; what
// Windows didn't say is said to be unknown; a failed read has its actual error behind the icon (D240). And the Mac's page
// has none of the Windows parts.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthComputer, HealthFreshness, HealthReading } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { HEALTH_TEST_IDS as IDS } from "./model";
import { PC_TEST_IDS as PC, linuxDisk, linuxDiskView, linuxMemoryView, pcMemoryView } from "./pc-model";

const AT = "2026-12-28T10:00:00.000Z";
const COMPUTER: HealthComputer = { at: AT, cpu_percent: 23.4, memory_total_mb: 16384, memory_free_mb: 5000, memory_low: false, disks: [{ name: "C:", free_mb: 92_000, total_mb: 486_000 }] };
const READING: HealthReading = {
  schema_version: 1,
  at: AT,
  source: "loomwright",
  fallback_reason: null,
  loomwright: { status: "ok", version: "19.3.0", machine_health: true, hold: true, message: null },
  load: { one: 2.4, five: 2, fifteen: 1 },
  cpus: 8,
  memory: { total_mb: 8192, use: null, free_mb: 1200, available_mb: 5120, pressure: "normal", swap_used_mb: 0, swap_total_mb: 2048 },
  disks: [{ mount: "/", holds: ["/home/studio", "/", "/tmp"], free_mb: 977_028, total_mb: 1_031_018, used_mb: 12_288 }],
  processes: [],
  processes_note: null,
  admission: { state: "ok", reason: null, busy_at: 16, overloaded_at: 24 },
  warnings: [],
  computer: COMPUTER,
};
/** What went in the record. */
let kept: string[] = [];
const FRESH = { age_s: 1, refreshing: false, note: null };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0): Promise<void> => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** The page as it loads on that computer: the words and the headings are read once, when the window loads. */
async function open(on: "mac" | "windows", answer: () => unknown, freshness: HealthFreshness = FRESH, groups: () => unknown = () => ok({ groups: { schema_version: 1, at: AT, groups: [], rest: { count: 0, cpu_pct: 0, memory_mb: 0 }, note: null }, freshness: FRESH })) {
  vi.stubGlobal("api", { platform: on });
  vi.resetModules();
  const { HealthScreen } = await import("./HealthScreen");
  const fake = fakeBridge();
  const log = await import("../../components/Failure/failure-log");
  kept = [];
  log.installFailureLog({ keep: (report) => void kept.push(`${report.action}: ${report.code}`), flush: async () => {} });
  fake.route("GET /health", () => {
    const a = answer();
    return (a !== null && typeof a === "object" && "schema_version" in a ? ok({ health: a, freshness }) : a) as never;
  });
  fake.route("GET /health/groups", groups as never);
  fake.route("GET /power", () => ok({ power: { read_at: AT, power: null, run_working: false, warnings: [], sleep: null } }) as never);
  const view = render(<HealthScreen api={fake.bridge} pollMs={1000} />);
  await settle();
  return view;
}

const words = (testId: string): (string | null)[] => [...screen.getByTestId(testId).querySelectorAll(".health-label, .health-value, .health-dial-value, .health-detail")].map((p) => p.textContent);
const dial = (testId: string): (string | null)[] => [...screen.getByTestId(testId).querySelectorAll("text")].map((t) => t.textContent);

describe("System health on Windows", () => {
  it("a PC with 16 GB and a Linux with 8 GB: both show, each in its own part, the PC first", async () => {
    await open("windows", () => READING);
    expect(screen.getAllByRole("heading", { level: 2 }).slice(0, 3).map((h) => h.textContent)).toEqual(["This PC", "Studio's Linux", "What is running in Studio's Linux"]);
    const pc = screen.getByTestId(PC.pc);
    const linux = screen.getByTestId(PC.linux);
    expect(words(PC.cpu)).toEqual(["CPU", "23% busy", "Everything on this PC, Studio's Linux too."]);
    expect(dial(PC.cpuGauge)).toEqual(["0", "25", "50", "75", "100", "23 %", "of the PC's CPU in use"]);
    expect(words(PC.memory)).toEqual(["Memory", "Windows says: fine", "Everything on this PC, Studio's Linux too."]);
    expect(dial(PC.memoryGauge)).toEqual(["0", "4", "8", "12", "16", "11.1 GB", "of 16 GB used"]);
    expect(words(PC.disk)).toEqual(["Disk free", "89.8 GB free", "of 475 GB on C:"]);
    expect(within(pc).getByTestId("health-power").textContent).toBe("PowerNo readingThis PC didn't say how it is powered.");

    expect(words(IDS.load)).toEqual(["CPU", "Room to spare", "About 6 of 8 cores are free. Rising over the last 15 minutes."]);
    expect(words(IDS.memory)).toEqual(["Memory", "5 GB free to use", "Files kept in memory only for speed count as free.", "Windows lends this memory to Studio's Linux."]);
    expect(dial(IDS.memoryGauge)).toEqual(["0", "2", "4", "6", "8", "3.0 GB", "of 8 GB used"]);
    expect(words(PC.linuxDisk)).toEqual(["Disk used", "12 GB", "It grows on this PC's own disk, which has 89.8 GB free."]);
    for (const id of [IDS.load, IDS.memory, IDS.swap, PC.linuxDisk]) expect(linux.contains(screen.getByTestId(id))).toBe(true);
    for (const id of [PC.cpu, PC.memory, PC.disk]) expect(pc.contains(screen.getByTestId(id))).toBe(true);
    expect(pc.textContent).not.toContain("8 GB used");
    expect(linux.textContent).not.toMatch(/16 GB|975|954/);
    // No level is Studio's: none of the PC's dials has a coloured zone.
    expect([...pc.querySelectorAll("[data-zone]")].map((z) => z.getAttribute("data-zone"))).toEqual(["none", "none"]);
    expect(screen.getByTestId(IDS.screen).textContent).not.toMatch(/\bMac\b|macOS|Activity Monitor/);
  });

  it("when Windows sent nothing it says so: no number, no needle, no zero, and never the Linux's figures in their place", async () => {
    await open("windows", () => ({ ...READING, computer: null }));
    for (const id of [PC.cpu, PC.memory, PC.disk]) expect(words(id).slice(1)).toEqual(["Not known", "Windows hasn't given this figure yet."]);
    for (const id of [PC.cpuGauge, PC.memoryGauge]) {
      expect(dial(id)).toEqual(["No reading"]);
      expect(screen.getByTestId(id).querySelector(".health-gauge-needle")).toBeNull();
    }
    expect(screen.getByTestId(PC.pc).textContent).not.toMatch(/\d/);
    expect(words(PC.linuxDisk)[2]).toBe("It grows on this PC's own disk.");
    expect(words(IDS.memory)[1]).toBe("5 GB free to use");
  });

  it("an old reading is said as past, on grey dials", async () => {
    await open("windows", () => READING, { age_s: 240, refreshing: false, note: "machine-health.sh timed out." });
    expect(words(PC.cpu)).toEqual(["CPU", "Was 23% busy", "Read 4 min ago. Studio has no newer reading yet. It will try again.", "Everything on this PC, Studio's Linux too."]);
    expect(words(PC.memory)[1]).toBe("Windows said: fine");
    expect(words(IDS.memory)[1]).toBe("5 GB was free to use");
    for (const id of [PC.cpuGauge, PC.memoryGauge, IDS.memoryGauge]) expect(screen.getByTestId(id).getAttribute("data-state")).toBe("old");
  });

  it("a failed read is one plain sentence with the actual error behind the icon, which stays open while it fails again", async () => {
    let up = true;
    await open("windows", () => (up ? READING : { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }));
    up = false;
    await settle(1000);
    expect(screen.getByTestId(IDS.problem).textContent).toBe("The kernel took too long to answer. The numbers below are the last ones read.");
    fireEvent.click(screen.getByTestId("failure-info"));
    const details = screen.getByTestId("failure-details").textContent;
    expect(details).toContain("StepRead System health");
    expect(details).toContain("ResultNothing was read");
    expect(details).toContain("Errortimeout");
    await settle(3000);
    expect(screen.getByTestId("failure-details").textContent).toBe(details);
    expect(kept).toEqual(["Read System health: timeout"]);
    up = true;
    await settle(1000);
    up = false;
    await settle(2000);
    // It failed the same way within the minute: one failure in the record.
    expect(kept).toEqual(["Read System health: timeout"]);
    up = true;
    await settle(1000);
    expect(screen.queryByTestId(IDS.problem)).toBeNull();
    expect(screen.queryByTestId("failure-info")).toBeNull();
  });

  it("many failed reads in a row leave one record, and a different error leaves a second", async () => {
    let answer: unknown = { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } };
    await open("windows", () => answer);
    await settle(5000);
    expect(kept).toEqual(["Read System health: timeout"]);
    answer = { ok: false, status: 500, body: { error: "health_failed" } };
    await settle(5000);
    expect(kept).toEqual(["Read System health: timeout", "Read System health: health_failed"]);
  });

  it.each(["windows", "mac"] as const)("a kernel that is down is the window's own message: plain words here, no icon and no record (%s)", async (on) => {
    const gone = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
    let up = true;
    await open(on, () => (up ? READING : gone), FRESH, () => gone);
    expect(screen.getByTestId(IDS.processesProblem).textContent).toBe("The process list could not be read. Studio will try again in a few seconds.");
    up = false;
    await settle(1000);
    expect(screen.getByTestId(IDS.problem).textContent).toBe("The kernel can't be reached. The numbers below are the last ones read.");
    expect(screen.queryByTestId("failure-info")).toBeNull();
    expect(kept).toEqual([]);
  });

  it("the list that can't be read says it the same way", async () => {
    await open("windows", () => READING, FRESH, () => ({ ok: false, status: 500, body: { error: "groups_failed" } }));
    expect(screen.getByTestId(IDS.processesProblem).textContent).toBe("The process list couldn't be read: something failed inside the kernel. Studio will try again in a few seconds.");
    fireEvent.click(screen.getByTestId("failure-info"));
    expect(screen.getByTestId("failure-details").textContent).toContain("groups_failed (status 500)");
    await settle(40_000);
    expect(kept).toEqual(["Read the processes: groups_failed"]);
  });
});

describe("the Mac's page", () => {
  it("stays the same whatever the Windows fields say, and has none of the Windows parts", async () => {
    const { computer: _computer, ...mac } = READING;
    const plain = (await open("mac", () => ({ ...mac, disks: [{ mount: "/", holds: ["home"], free_mb: 9000, total_mb: 90_000 }] }))).container.innerHTML;
    cleanup();
    const other = (await open("mac", () => READING.computer && { ...READING, disks: [{ mount: "/", holds: ["home"], free_mb: 9000, total_mb: 90_000, used_mb: 1 }] })).container.innerHTML;
    const ids = (html: string): string => html.replace(/_r_\w+_/g, "id");
    expect(ids(other)).toBe(ids(plain));
    expect(screen.queryByTestId(PC.pc)).toBeNull();
    expect(screen.getByTestId(IDS.machine)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What is using this Mac" })).toBeTruthy();
  });

  it("says a failed read the same way", async () => {
    await open("mac", () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }));
    expect(screen.getByTestId(IDS.problem).textContent).toBe("The kernel took too long to answer.");
    expect(screen.getByTestId("failure-info")).toBeTruthy();
  });
});

describe("the figures one by one", () => {
  it("the PC's memory: each figure Windows leaves out is said, never guessed", () => {
    expect(pcMemoryView({ ...COMPUTER, memory_low: true }, null).value).toBe("Windows says: running low");
    expect(pcMemoryView({ ...COMPUTER, memory_low: null }, null).value).toBe("4.9 GB free");
    const half = pcMemoryView({ ...COMPUTER, memory_free_mb: null }, null);
    expect([half.value, half.detail, half.gauge.value]).toEqual(["Windows says: fine", "Windows hasn't said how much is in use.", null]);
    expect(pcMemoryView({ ...COMPUTER, memory_free_mb: null, memory_low: null }, null).value).toBe("Not known");
  });

  it("the Linux's memory without Linux's own figure is not known", () => {
    const view = linuxMemoryView({ ...READING, memory: { ...READING.memory, available_mb: null } }, null);
    expect([view.value, view.used_mb]).toEqual(["Not known", null]);
  });

  it("the Linux's disk: used is Linux's own count, never total less free; which of several PC disks holds it is not guessed", () => {
    const disk = READING.disks[0];
    const unread = { mount: "/", holds: ["home"], free_mb: 977_028, total_mb: 1_031_018 };
    expect(linuxDiskView(unread, COMPUTER)).toEqual({ value: "Not known", detail: "Linux didn't say how much it uses. It grows on this PC's own disk, which has 89.8 GB free." });
    expect(linuxDiskView(disk, { ...COMPUTER, disks: [...COMPUTER.disks, { name: "D:", free_mb: 1, total_mb: 2 }] }).detail).toBe("It grows on this PC's own disk.");
    const home = { mount: "/home", holds: ["home"], free_mb: 1, total_mb: 2 };
    expect(linuxDisk([...READING.disks, home], undefined)).toBe(home);
  });
});
