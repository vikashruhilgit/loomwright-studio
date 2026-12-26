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
  admission: { state: "overloaded", reason: "its defaults: busy at load 24, overloaded at 36", busy_at: 24, overloaded_at: 36 },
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

/** What an About button opens. */
const aboutOf = (testId: string): HTMLElement => document.getElementById(screen.getByTestId(testId).getAttribute("aria-controls") ?? "") as HTMLElement;

/** A card's words in view, line by line: its label, its headline and its quiet lines. */
const cardWords = (testId: string): (string | null)[] => [...screen.getByTestId(testId).querySelectorAll(".health-label, .health-value, .health-dial-value, .health-detail")].map((p) => p.textContent);

/** What a dial prints: its scale, then its number and what it is out of. */
const dialText = (dial: HTMLElement): (string | null)[] => [...dial.querySelectorAll("text")].map((t) => t.textContent);

const needle = (testId: string): string => (screen.getByTestId(testId).querySelector(".health-gauge-needle") as SVGGElement).style.transform;

const NORMAL_MEMORY = { total_mb: 24576, use: { used_mb: 16413, app_mb: 9400, wired_mb: 2812, compressed_mb: 4201 }, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "normal" as const, swap_used_mb: 0, swap_total_mb: 0 };

describe("System health", () => {
  it("the CPU dial shows the measured load on a scale with Loomwright's limits, and turns only when the load changes", async () => {
    const fake = fakeBridge();
    let one = 27.44;
    fake.route("GET /health", () => ok({ health: { ...READING, load: { one, five: 20, fifteen: 14 }, admission: { state: "busy", reason: null, busy_at: 24, overloaded_at: 36 } } }));
    render(<HealthScreen api={fake.bridge} pollMs={1000} />);
    await settle();
    const dial = screen.getByTestId(IDS.loadGauge);
    expect(dialText(dial)).toEqual(["0", "12", "24", "36", "48", "27.4", "tasks for 12 cores"]);
    expect([...dial.querySelectorAll("[data-zone]")].map((z) => z.getAttribute("data-zone"))).toEqual(["ok", "ok", "attention", "danger"]);
    expect(dial.getAttribute("aria-valuetext")).toBe("27.4 tasks for 12 cores. Busy: things will feel slower");
    expect(needle(IDS.loadGauge)).toBe("rotate(17.2deg)");
    await settle(1000);
    expect(needle(IDS.loadGauge)).toBe("rotate(17.2deg)");
    // Past the end of the scale the needle stops there and the number stays true.
    one = 120.6;
    await settle(1000);
    expect(needle(IDS.loadGauge)).toBe("rotate(120.0deg)");
    expect(dialText(dial)).toContain("120");
  });

  it("an old reading keeps its number, greyed, with its age, and never reads as now", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, load: { one: 27.4, five: 20, fifteen: 14 }, memory: NORMAL_MEMORY }, freshness: { age_s: 240, refreshing: false, note: "machine-health.sh timed out." } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.loadGauge).getAttribute("data-state")).toBe("old");
    expect(screen.getByTestId(IDS.memoryGauge).getAttribute("data-state")).toBe("old");
    expect(cardWords(IDS.load)).toEqual(["CPU", "Was busy 4 min ago", "Read 4 min ago. Studio has no newer reading yet. It will try again."]);
    expect(cardWords(IDS.memory).slice(1, 3)).toEqual(["The system said: fine", "Read 4 min ago. Studio has no newer reading yet. It will try again."]);
    expect(screen.getByTestId(IDS.loadGauge).getAttribute("aria-valuetext")).toBe("Read 4 min ago. 27.4 tasks for 12 cores. Was busy 4 min ago");
  });

  it("the shown reading turns old as soon as the kernel can't be reached, and comes back with the next good one", async () => {
    const fake = fakeBridge();
    let up = true;
    fake.route("GET /health", () => (up ? ok({ health: READING, freshness: { age_s: 1, refreshing: false, note: null } }) : { ok: false as const, status: 0 as const, connection: { state: "unreachable" as const, reason: "timeout" as const } }));
    render(<HealthScreen api={fake.bridge} pollMs={1000} />);
    await settle();
    expect(screen.getByTestId(IDS.loadGauge).getAttribute("data-state")).toBe("now");
    up = false;
    await settle(1000);
    expect(screen.getByTestId(IDS.loadGauge).getAttribute("data-state")).toBe("old");
    up = true;
    await settle(1000);
    expect(screen.getByTestId(IDS.loadGauge).getAttribute("data-state")).toBe("now");
  });

  it("with no load the CPU dial has no number and no needle, never a zero", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, load: null } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const dial = screen.getByTestId(IDS.loadGauge);
    expect([dial.getAttribute("role"), dial.getAttribute("aria-label"), dial.hasAttribute("aria-valuenow")]).toEqual(["img", "CPU: no reading", false]);
    expect(dialText(dial)).toEqual(["0", "12", "24", "36", "48", "No reading"]);
    expect(dial.querySelector(".health-gauge-needle")).toBeNull();
  });

  it("the CPU card says the answer first, in the owner's words, with the raw load numbers behind About", async () => {
    const fake = fakeBridge();
    // The owner's screenshot of 2026-12-25.
    fake.route("GET /health", () => ok({ health: { ...READING, load: { one: 13.2, five: 11.4, fifteen: 12.3 }, admission: { state: "ok", reason: null, busy_at: 24, overloaded_at: 36 } } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(cardWords(IDS.load)).toEqual(["CPU", "All 12 cores in use", "About 1 task is waiting. Steady for the last 15 minutes."]);
    const button = screen.getByTestId(IDS.loadAbout);
    const body = aboutOf(IDS.loadAbout);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect([...body.children].map((p) => p.textContent)).toEqual([
      "Load is how many tasks are running or waiting for a core, on average.",
      "Load over the last 1, 5 and 15 minutes: 13 · 11 · 12, on 12 cores.",
      "Loomwright counts 24 as busy and 36 as overloaded on this machine.",
    ]);
    expect(screen.getByTestId(IDS.load).querySelector("[data-tone]")).toBeNull();
  });

  it("without Loomwright the CPU card says nothing about lanes, however high the load", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: { ...READING, admission: null, loomwright: { ...READING.loomwright, status: "absent", version: null } } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(cardWords(IDS.load)).toEqual(["CPU", "All 12 cores in use", "About 32 tasks are waiting. Rising in the last few minutes."]);
    expect(screen.queryByTestId(IDS.loadLanes)).toBeNull();
    expect(screen.getByTestId(IDS.load).textContent).not.toMatch(/lane|Loomwright/);
  });

  it("the Memory card's dial shows the GB used of the GB installed, and the system's answer in words decides", async () => {
    const fake = fakeBridge();
    // Loomwright 18.16.1's memory block on the owner's machine, 2026-12-11, with the kernel's own read of the memory in use.
    const health = { ...READING, memory: { total_mb: 24576, use: { used_mb: 16413, app_mb: 9400, wired_mb: 2812, compressed_mb: 4201 }, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "normal" as const, swap_used_mb: 2656, swap_total_mb: 4096 } };
    fake.route("GET /health", () => ok({ health }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const card = screen.getByTestId(IDS.memory);
    expect(cardWords(IDS.memory)).toEqual(["Memory", "The system says: fine", "Loomwright goes by this answer, not by the GB used.", "Used is apps, plus memory the system locked, plus compressed memory."]);
    expect(aboutOf(IDS.memoryAbout).textContent).toBe("Memory pressure is the system's own measure of how tight memory is. Now: normal.Apps 9.2 GB, wired (locked by the system) 2.7 GB, compressed 4.1 GB. Activity Monitor lists the same three parts under Memory Used.Files kept in memory only for speed are not counted: the system drops them when it needs the room.");
    const dial = screen.getByTestId(IDS.memoryGauge);
    expect(dial.getAttribute("role")).toBe("meter");
    expect(dial.getAttribute("aria-valuemax")).toBe("24");
    expect(dial.getAttribute("aria-valuetext")).toBe("16.0 GB of 24 GB used. The system says: fine");
    expect(dialText(dial)).toEqual(["0", "6", "12", "18", "24", "16.0 GB", "of 24 GB used"]);
    // High use can still be fine, so the amount has no coloured zone.
    expect([...dial.querySelectorAll("[data-zone]")].map((z) => z.getAttribute("data-zone"))).toEqual(["none"]);
    expect(card.contains(dial)).toBe(true);
  });

  it("shows the machine's numbers, Loomwright's admission as Loomwright's, and which pause pauses what", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.source).textContent).toContain("The kernel's own reading: Loomwright 18.13.1 has no machine-health.sh.");
    expect(cardWords(IDS.load)).toEqual(["CPU", "Overloaded: Loomwright is holding new lanes", "About 32 tasks are waiting. Rising in the last few minutes."]);
    expect(screen.getByTestId(IDS.memory).textContent).toContain("The Mac has 24 GB.");
    // This reading has no figure for the memory in use: no number and no needle (it is never guessed from free memory).
    expect(screen.getByTestId(IDS.memory).textContent).toContain("How much is in use was not reported.");
    expect(screen.getByTestId(IDS.memoryGauge).getAttribute("aria-label")).toBe("Memory: no reading");
    expect(screen.getByTestId(IDS.memoryGauge).querySelector(".health-gauge-needle, .health-gauge-number")).toBeNull();
    expect(screen.getByTestId(IDS.swap).textContent).toBe("Memory moved to disk2.8 GBThe system moves memory to disk (swap) when it runs short. Disk is slower. 4 GB is set aside for it.");
    expect(screen.getByTestId(IDS.memory).textContent).toContain("The system says: getting tight");
    // D139: the Disk card is a card like the others: the figure, one line, About and a compact Details link.
    expect(screen.getByTestId(IDS.disks).querySelector(".health-value")?.textContent).toBe("41 GB free");
    expect(screen.getAllByTestId(IDS.diskGroup).map((p) => p.textContent)).toEqual(["of 460 GB · Data volume · your home and temp files"]);
    expect(screen.getByTestId(IDS.disks).textContent).toContain("41 GB free of 460 GB");
    expect(screen.getByTestId(IDS.disks).querySelector("a")?.getAttribute("href")).toBe("#/health/disk");
    expect(screen.getByTestId("health-disk-link").textContent).toBe("Details");
    expect(screen.getByTestId("health-disk-link").getAttribute("title")).toBe("What is using the space, and what is safe to clean.");
    // About holds each volume in full, with what it holds, and where a low-disk warning comes from.
    const about = screen.getByTestId(IDS.diskAbout);
    const body = document.getElementById(about.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(body.hidden).toBe(true);
    expect(body.contains(screen.getByTestId(IDS.diskWarning))).toBe(true);
    expect(screen.getAllByTestId(IDS.diskVolume).map((v) => v.textContent)).toEqual(["41 GB free of 460 GBon /System/Volumes/Data · holds home, tmp"]);
    fireEvent.click(about);
    expect(about.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(screen.getByTestId(IDS.admission).textContent).toBe("Loomwright is holding new lanes: overloaded (its defaults: busy at load 24, overloaded at 36). This is Loomwright's own behaviour, not a Studio setting.");
    const pause = screen.getByTestId(IDS.pause).textContent ?? "";
    expect(pause).toContain("Pause all (in the bottom bar) pauses Studio's own sessions");
    expect(pause).toContain("does not touch Loomwright's lanes");
    expect(pause).toContain("Loomwright 18.13.1 has no automate-hold.sh, so Studio can't hold a run yet");
    // The only judged colours are the CPU dial's zones, which are Loomwright's limits: no number or word is toned.
    expect(document.querySelector('[data-tone="attention"], [data-tone="danger"]')).toBeNull();
  });

  it("lists each process with its owner; only a leftover is marked, with the kernel's reason, and only a leftover offers Kill…", async () => {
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
    // Each row leads with a short name, its PID and one owner badge; the full owner line is the badge's tooltip.
    const leak = within(rows[0] as HTMLElement);
    expect(leak.getByTestId(IDS.processToggle).textContent).toBe("node forks.js");
    expect(leak.getByTestId(IDS.processToggle).getAttribute("title")).toBe("node vitest/dist/workers/forks.js");
    expect(leak.getByText("Worktree leak-e26c25").getAttribute("title")).toBe("Worktree leak-e26c25 in studio");
    expect(leak.getByText("leftover")).toBeTruthy();
    expect(leak.getByText("21 h")).toBeTruthy();
    expect(leak.getByText("98.4%")).toBeTruthy();
    expect(leak.getByText("512 MB")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByTestId(IDS.processToggle).textContent).toBe("Xcode");
    // "Other" is said once, on the badge; the advice is in the row's details, not repeated on the row.
    expect(within(rows[1] as HTMLElement).getByText("Other").getAttribute("title")).toBe("Not Studio's or Loomwright's");
    expect(within(rows[1] as HTMLElement).queryByText(/report only/)).toBeNull();
    expect(within(rows[2] as HTMLElement).getByText("Session 7").getAttribute("title")).toBe("Studio session 7 (wright)");
    expect(within(rows[3] as HTMLElement).getByText("Lane L6").getAttribute("title")).toBe("Lane L6 of automate-2026-12-09-005520");
    expect(screen.getAllByRole("button", { name: /kill/i }).map((b) => b.getAttribute("aria-label"))).toEqual(["Kill process 10550…"]);
  });

  it("opens a row's details for its full command, folder, owner and the kernel's reason; the list's explanation is one About", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const toggle = within(screen.getAllByTestId(IDS.processRow)[1] as HTMLElement).getByTestId(IDS.processToggle);
    const details = document.getElementById(toggle.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(details.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(details.hidden).toBe(false);
    expect(within(details).getByTestId(`${IDS.processCommand}-text`).textContent).toBe("/Applications/Xcode.app/Contents/MacOS/Xcode");
    expect(within(details).getByTestId(IDS.processWhy).textContent).toBe("Not Studio's or Loomwright's: report only. Close it in its own app or in Activity Monitor.");
    expect(within(details).getByText("Not Studio's or Loomwright's")).toBeTruthy();
    // The cwd is a labelled Folder fact in the details, never a bare "/" under the command.
    expect(within(details).getByText("Folder")).toBeTruthy();
    const about = screen.getByTestId(IDS.processesAbout);
    expect(about.tagName).toBe("DETAILS");
    expect(about.textContent).toContain("A leftover is a process in one of your saved checkouts");
    expect(screen.getAllByText(/A leftover is a process/)).toHaveLength(1);
  });

  it("labels Studio's own kernel and app as Studio's, with no Kill… (the 2026-12-17 live case)", async () => {
    const fake = fakeBridge();
    const kernel = proc({ pid: 27833, command: "/Users/o/.nvm/versions/node/v24.11.1/bin/node /Users/o/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd", cwd: "/", owner: { kind: "studio", part: "kernel" }, kill: { offered: false, why: "Studio's own kernel: never killed from here. Quit Studio from its menu to stop it." } });
    const gpu = proc({ pid: 2456, command: "/Applications/Loomwright Studio.app/Contents/Frameworks/Loomwright Studio Helper.app/Contents/MacOS/Loomwright Studio Helper --type=gpu-process", cwd: "/", owner: { kind: "studio", part: "app" }, kill: { offered: false, why: "Part of the Studio app: never killed from here. Quit Studio to stop it." } });
    fake.route("GET /health", () => ok({ health: { ...READING, processes: [kernel, gpu] } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const [k, g] = screen.getAllByTestId(IDS.processRow) as HTMLElement[];
    expect(within(k as HTMLElement).getByTestId(IDS.processToggle).textContent).toBe("node daemon.js");
    expect(within(k as HTMLElement).getByText("Studio kernel")).toBeTruthy();
    expect(within(g as HTMLElement).getByTestId(IDS.processToggle).textContent).toBe("Loomwright Studio Helper");
    expect(within(g as HTMLElement).getByText("Studio app")).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /kill/i })).toHaveLength(0);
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
    expect(screen.getByTestId(IDS.load).textContent).toContain("44.1tasks for 12 cores");
  });

  it("a read slower than the poll is waited for, never overlapped or dropped, and its answer shows (the 2026-12-11 hang)", async () => {
    const fake = fakeBridge();
    let out = 0;
    let most = 0;
    // 12 s per answer, as GET /health took on the live kernel at load 15 to 20 on 12 cores, against a 5 s poll.
    fake.route("GET /health", async () => {
      out += 1;
      most = Math.max(most, out);
      await new Promise((done) => setTimeout(done, 12_000));
      out -= 1;
      return ok({ health: READING, freshness: { age_s: 0, refreshing: false, note: null } });
    });
    render(<HealthScreen api={fake.bridge} pollMs={5_000} />);
    await settle(11_000);
    expect(screen.getByTestId("health-loading").textContent).toContain("Reading the machine…");
    expect(fake.requestsTo("GET /health")).toHaveLength(1);
    await settle(1_000);
    // The first answer is shown, not thrown away because two polls came while it was out.
    expect(screen.getByTestId(IDS.load).textContent).toContain("44.1tasks for 12 cores");
    await settle(60_000);
    expect(most).toBe(1);
    // One read at a time: about one per 12 s answer plus the poll that follows it, never one per 5 s poll.
    expect(fake.requestsTo("GET /health").length).toBeLessThanOrEqual(6);
  });

  it("stamps the cached reading with its age while the kernel refreshes, and says when the newest read failed", async () => {
    const fake = fakeBridge();
    let freshness = { age_s: 14, refreshing: true, note: null as string | null };
    fake.route("GET /health", () => ok({ health: { ...READING, source: "loomwright", loomwright: { ...READING.loomwright, version: "18.16.1", machine_health: true } }, freshness }));
    render(<HealthScreen api={fake.bridge} pollMs={5_000} />);
    await settle();
    expect(screen.getByTestId(IDS.source).textContent).toMatch(/^Read by Loomwright 18\.16\.1's machine-health\.sh, plus Studio's own sessions\. Read 14 s ago \(\d\d:\d\d:\d\d\), refreshing…$/);
    freshness = { age_s: 0, refreshing: false, note: null };
    await settle(5_000);
    expect(screen.getByTestId(IDS.source).textContent).toMatch(/Read just now \(\d\d:\d\d:\d\d\)\.$/);
    freshness = { age_s: 95, refreshing: false, note: "Loomwright's machine-health.sh gave no answer: timed out after 30 s." };
    await settle(5_000);
    expect(screen.getByTestId(IDS.source).textContent).toMatch(/Read 1 min ago \(\d\d:\d\d:\d\d\)\. The newest read failed, so these are the last good numbers: Loomwright's machine-health\.sh gave no answer: timed out after 30 s\.$/);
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
    expect(screen.getByTestId(IDS.pause).textContent).toContain("Hold run pauses a Loomwright run's lanes through Loomwright's automate-hold.sh: nothing new starts in a held run, and running steps finish.");
  });
});

describe("System health's actions", () => {
  it("Kill… only asks for an approval card with the process's identity, then points at the card", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING, kills: [] }));
    fake.route("POST /health/kill", () => ok({ approval_id: 42, deduped: false }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    fireEvent.click(screen.getByTestId(IDS.kill));
    await settle();
    expect(fake.requestsTo("POST /health/kill").map((r) => r.req.body)).toEqual([{ pid: 10550, started_at: "2026-12-09T17:00:00.000Z", cmd_hash: "0123456789abcdef" }]);
    const asked = screen.getByTestId(IDS.killAsked);
    expect(asked.textContent).toBe("Card #42 is waiting in Approvals. Nothing is signalled until you approve it.");
    expect(within(asked).getByRole("link").getAttribute("href")).toBe("#/approvals/42");
    // The page reads again, so the new card shows in the kills list.
    expect(fake.requestsTo("GET /health").length).toBeGreaterThan(1);
  });

  it("says the kernel's refusal word for word when the re-check fails", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    fake.route("POST /health/kill", () => ({ ok: false, status: 409, body: { error: "changed", message: "PID 10550 now runs another program, so nothing was asked." } }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    fireEvent.click(screen.getByTestId(IDS.kill));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("PID 10550 now runs another program, so nothing was asked.");
    expect(screen.queryByTestId(IDS.killAsked)).toBeNull();
  });

  it("lists the kills asked for with what the kernel did", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () =>
      ok({
        health: READING,
        kills: [
          { approval_id: 43, pid: 10550, status: "pending", outcome: null, text: null },
          { approval_id: 41, pid: 9001, status: "approved", outcome: "terminated", text: "Ended after TERM." },
        ],
      }),
    );
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    const rows = screen.getAllByTestId(IDS.killRow);
    expect(rows.map((r) => [r.getAttribute("data-outcome"), r.textContent])).toEqual([
      ["pending", "Card #43PID 10550Waiting for your approval."],
      ["terminated", "Card #41PID 9001Ended after TERM."],
    ]);
  });

  it("Optimise names the leftovers and measures storage only on the owner's press, each row saying who can clear it", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    fake.route("GET /health/storage", () =>
      ok({
        storage: {
          at: READING.at,
          total_mb: 3072,
          rows: [
            { id: "lanes:/Users/o/work/studio", what: "Loomwright lanes of studio", path: "/Users/o/work/studio-lanes", size_mb: 2048, action: "janitor", why: "Loomwright's lanes.", workspace_id: 3 },
            { id: "plugin-version:17.0.0", what: "Loomwright 17.0.0 in Claude Code's plugin cache", path: "/cache/17.0.0", size_mb: 1024, action: "report", why: "An old version. No storage group yet.", workspace_id: null },
            { id: "scratch:/tmp/claude-501", what: "Claude Code's scratch space", path: "/tmp/claude-501", size_mb: null, action: "report", why: "Claude Code's.", workspace_id: null },
          ],
        },
      }),
    );
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.leftovers).textContent).toContain("1 leftover process (PID 10550)");
    expect(fake.requestsTo("GET /health/storage")).toHaveLength(0);
    expect(screen.queryAllByTestId(IDS.storageRow)).toHaveLength(0);
    fireEvent.click(screen.getByTestId(IDS.measure));
    await settle();
    const rows = screen.getAllByTestId(IDS.storageRow);
    expect(rows.map((r) => [r.getAttribute("data-id"), r.getAttribute("data-action")])).toEqual([
      ["lanes:/Users/o/work/studio", "janitor"],
      ["plugin-version:17.0.0", "report"],
      ["scratch:/tmp/claude-501", "report"],
    ]);
    expect(within(rows[0] as HTMLElement).getByRole("link", { name: "Open Cleanup" }).getAttribute("href")).toBe("#/loomwright/3/cleanup");
    expect(within(rows[1] as HTMLElement).queryByRole("link")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByText("Report only: Studio doesn't clear it")).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getByText("not measured")).toBeTruthy();
    // Nothing on the page deletes: no button names a delete.
    expect(screen.queryByRole("button", { name: /delete|remove|clean/i })).toBeNull();
    fireEvent.click(screen.getByTestId(IDS.measure));
    await settle();
    expect(fake.requestsTo("GET /health/storage").map((r) => r.req.query)).toEqual([undefined, { fresh: "1" }]);
  });

  it("offers no Hold while the installed Loomwright has no automate-hold.sh", async () => {
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING, holds: [] }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.queryByTestId(IDS.holds)).toBeNull();
    expect(screen.queryByTestId(IDS.holdButton)).toBeNull();
  });

  it("holds and releases a linked run through the kernel when Loomwright has automate-hold.sh", async () => {
    const fake = fakeBridge();
    let held = false;
    const run = { lane_run: 5, checkout: "/Users/o/work/studio", run_id: "automate-2026-12-10-1", run_file: "/Users/o/work/studio/.supervisor/automate/automate-2026-12-10-1.md", status_note: null };
    fake.route("GET /health", () =>
      ok({ health: { ...READING, loomwright: { ...READING.loomwright, hold: true } }, holds: [{ ...run, hold: held ? { state: "held", by: "owner", since: READING.at, reason: "load" } : null }] }),
    );
    fake.route("POST /health/hold", (req) => {
      held = (req.body as { verb: string }).verb === "hold";
      return ok({ output: "" });
    });
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.holdRow).getAttribute("data-held")).toBe("no");
    fireEvent.click(screen.getByTestId(IDS.holdButton));
    await settle();
    expect(fake.requestsTo("POST /health/hold").map((r) => r.req.body)).toEqual([{ lane_run: 5, verb: "hold" }]);
    expect(screen.getByTestId(IDS.holdRow).getAttribute("data-held")).toBe("yes");
    expect(screen.getByTestId(IDS.holdRow).textContent).toContain("held by owner: load");
    fireEvent.click(screen.getByTestId(IDS.holdButton));
    await settle();
    expect(fake.requestsTo("POST /health/hold").map((r) => r.req.body)).toEqual([{ lane_run: 5, verb: "hold" }, { lane_run: 5, verb: "release" }]);
    expect(screen.getByTestId(IDS.holdRow).getAttribute("data-held")).toBe("no");
  });

  it("offers no button while Loomwright is releasing a run (waiting for calm)", async () => {
    const fake = fakeBridge();
    const run = { lane_run: 5, checkout: "/Users/o/work/studio", run_id: "automate-2026-12-10-1", run_file: "/x.md", status_note: null, hold: { state: "releasing", by: "rule", since: READING.at, reason: "calm" } };
    fake.route("GET /health", () => ok({ health: { ...READING, loomwright: { ...READING.loomwright, hold: true } }, holds: [run] }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.holdRow).getAttribute("data-held")).toBe("releasing");
    expect(screen.getByTestId(IDS.holdRow).textContent).toContain("releasing by rule: calm");
    expect(screen.queryByTestId(IDS.holdButton)).toBeNull();
  });
});
