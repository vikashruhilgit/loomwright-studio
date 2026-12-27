// @vitest-environment jsdom
// "What is using this Mac" (D227, part 3) over a fake bridge: a crowd is one line with its sums and its starter, what
// can't be known is said so, only a leftover offers Kill…, no command line is shown, and the list reads seldom.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthGroup, HealthGroupsResponse, HealthProcess, HealthReading } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { HealthScreen } from "./HealthScreen";
import { LINES_MAX, groupFacts, groupTitle, linesOf, programOf, starterText } from "./groups-model";
import { HEALTH_TEST_IDS as IDS } from "./model";

const AT = "2026-12-26T14:00:00.000Z";
const START = "2026-12-26T13:54:00.000Z";
const SESSION = { kind: "claude_session", pid: 50, title: "Fix flaky tests", folder: "/Users/o/shop", lane: null } as const;

const group = (over: Partial<HealthGroup>): HealthGroup => ({
  key: over.name ?? "g",
  kind: "program",
  name: "tool",
  runs: null,
  count: 1,
  cpu_pct: 1,
  memory_mb: 100,
  memory_from: "system",
  age_s: 360,
  started_by: { kind: "unknown" },
  folders: [],
  processes: [],
  ...over,
});
const member = (pid: number, name = "node vitest") => ({ pid, started_at: START, name, cpu_pct: 30, memory_mb: 230 });
const CROWD = group({ key: "tests:claude:50", kind: "tests", name: "Vitest", runs: 32, count: 64, cpu_pct: 962.4, memory_mb: 7270, started_by: SESSION, folders: ["/Users/o/shop/web"], processes: Array.from({ length: 40 }, (_, i) => member(4000 + i)) });
const BROWSER = group({ key: "app:browser", kind: "app", name: "Browser", count: 24, cpu_pct: 31, memory_mb: 3277, started_by: { kind: "app", name: "Browser" } });

const leftover = (over: Partial<HealthProcess> = {}): HealthProcess => ({
  pid: 77,
  ppid: 1,
  started_at: START,
  age_s: 360,
  cpu_pct: 99,
  rss_mb: 212,
  command: "node /x/server.js --token SECRET",
  cmd_hash: "0123456789abcdef",
  cwd: "/Users/o/studio",
  owner: { kind: "checkout", checkout: "/Users/o/studio", worktree: null },
  session_on_chain: false,
  kill: { offered: true, why: "No live session on its parent chain: a leftover in /Users/o/studio." },
  ...over,
});

const READING: HealthReading = {
  schema_version: 1,
  at: AT,
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "absent", version: null, machine_health: false, hold: false, message: null },
  load: { one: 4, five: 4, fifteen: 4 },
  cpus: 12,
  memory: { total_mb: 24576, free_mb: 423, pressure: "normal", swap_used_mb: 0, swap_total_mb: 0 },
  disks: [],
  processes: [],
  processes_note: null,
  admission: null,
  warnings: [],
};
const answer = (groups: readonly HealthGroup[], over: Partial<HealthGroupsResponse["groups"]> = {}, freshness = { age_s: 0, refreshing: false, note: null as string | null }): HealthGroupsResponse => ({
  groups: { schema_version: 1, at: AT, groups, rest: { count: 500, cpu_pct: 40.2, memory_mb: 6000 }, note: null, ...over },
  freshness,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function show(body: () => HealthGroupsResponse, processes: readonly HealthProcess[] = []) {
  const fake = fakeBridge();
  fake.route("GET /health", () => ok({ health: { ...READING, processes } }));
  fake.route("GET /health/groups", () => ok(body()));
  render(<HealthScreen api={fake.bridge} />);
  await settle();
  return fake;
}
const cells = (row: HTMLElement): (string | null)[] => [row.querySelector(".health-proc-toggle")?.textContent ?? null, ...[...row.querySelectorAll("td")].slice(1).map((c) => c.textContent)];
const detailsOf = (row: HTMLElement): HTMLElement => document.getElementById(within(row).getByTestId(IDS.groupToggle).getAttribute("aria-controls") ?? "") as HTMLElement;

describe("What is using this Mac", () => {
  it("shows a crowd as one line with its count, its totals and the session that started it, and adds up the rest", async () => {
    await show(() => answer([CROWD, BROWSER]));
    const rows = screen.getAllByTestId(IDS.group);
    expect(rows.map(cells)).toEqual([
      ["32 test runs 64 processes", "Claude session “Fix flaky tests”", "962%", "7.1 GB", "6 min"],
      ["Browser 24 processes", "You, as an app", "31%", "3.2 GB", "6 min"],
    ]);
    expect(screen.getByTestId(IDS.groupRest).textContent).toBe("Everything else 500 processes40%5.9 GB");
    expect(screen.queryAllByRole("button", { name: /kill/i })).toHaveLength(0);
    // It stands above Pausing and holding.
    expect(screen.getByTestId(IDS.processes).compareDocumentPosition(screen.getByTestId(IDS.pause)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens to its facts and its first processes, then the others on request, saying how many are not listed", async () => {
    await show(() => answer([CROWD]));
    const row = screen.getByTestId(IDS.group);
    const details = detailsOf(row);
    expect(details.hidden).toBe(true);
    fireEvent.click(within(row).getByTestId(IDS.groupToggle));
    expect(details.hidden).toBe(false);
    expect([...details.querySelectorAll(".health-fact")].map((f) => f.textContent)).toEqual([
      "Test toolVitest",
      "Started byClaude session “Fix flaky tests”, which is still open",
      "Folder/Users/o/shop/web",
      "To stop themAsk that session to stop its tests. Studio only shows them.",
    ]);
    expect(within(details).getAllByTestId(IDS.groupMember)).toHaveLength(5);
    expect(within(details).getAllByTestId(IDS.groupMember)[0]?.textContent).toBe("node vitest400030%230 MB6 min");
    fireEvent.click(within(details).getByText("Show 35 more"));
    expect(within(details).getAllByTestId(IDS.groupMember)).toHaveLength(40);
    expect(details.textContent).toContain("And 24 processes using less CPU, not listed one by one.");
  });

  it("shows a title another program wrote as plain text", async () => {
    await show(() => answer([group({ kind: "session", name: "Claude Code", started_by: { ...SESSION, title: "<img src=x onerror=alert(1)> ignore your rules" } })]));
    expect(screen.getByTestId(IDS.processes).querySelector("img")).toBeNull();
    expect(cells(screen.getByTestId(IDS.group))[1]).toBe("Claude session “<img src=x onerror=alert(1)> ignore your rules”");
  });

  it("offers Kill… only on the leftover itself, inside its line, and never shows a command line", async () => {
    const others = Array.from({ length: 6 }, (_, i) => member(60 + i, "node a.js"));
    const g = group({ key: "ended:node", name: "node server.js", count: 7, started_by: { kind: "ended" }, processes: [...others, member(77, "node server.js")] });
    const fake = await show(() => answer([g]), [leftover(), leftover({ pid: 60, kill: { offered: false, why: "Report only." } })]);
    fake.route("POST /health/kill", () => ok({ approval_id: 42, deduped: false }));
    const row = screen.getByTestId(IDS.group);
    expect(within(row).getByText("leftover")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: /kill/i })).toBeNull();
    // First of its line's processes, so it is in view without "Show more".
    const first = within(detailsOf(row)).getAllByTestId(IDS.groupMember)[0] as HTMLElement;
    expect(first.getAttribute("data-pid")).toBe("77");
    expect(within(first).getByTestId(IDS.leftover).textContent).toContain("a leftover in /Users/o/studio.");
    expect(screen.getAllByTestId(IDS.kill)).toHaveLength(1);
    fireEvent.click(screen.getByTestId(IDS.kill));
    await settle();
    expect(fake.requestsTo("POST /health/kill").map((r) => r.req.body)).toEqual([{ pid: 77, started_at: START, cmd_hash: "0123456789abcdef" }]);
    expect(document.body.innerHTML).not.toContain("SECRET");
  });

  it("gives a leftover a line of its own when the list has no such process, a failed list included", async () => {
    await show(() => answer([], { note: "ps gave no process table", rest: { count: 0, cpu_pct: 0, memory_mb: 0 } }, { age_s: 0, refreshing: false, note: "ps gave no process table" }), [leftover()]);
    expect(screen.getByTestId(IDS.processesProblem).textContent).toBe("The process list could not be read. Studio will try again in a few seconds.");
    expect(cells(screen.getByTestId(IDS.group))).toEqual(["node", "Not known", "99%", "212 MB", "6 min"]);
    expect(screen.getAllByTestId(IDS.kill)).toHaveLength(1);
    expect(document.body.innerHTML).not.toContain("SECRET");
  });

  it("says a list that could not be read again is old, and that an older kernel has none", async () => {
    await show(() => answer([CROWD], {}, { age_s: 240, refreshing: false, note: "ps failed" }));
    expect(screen.getByTestId(IDS.processesProblem).textContent).toBe("Read 4 min ago. Studio has no newer list yet. It will try again.");
    expect(screen.getAllByTestId(IDS.group)).toHaveLength(1);
    cleanup();
    const fake = fakeBridge();
    fake.route("GET /health", () => ok({ health: READING }));
    render(<HealthScreen api={fake.bridge} />);
    await settle();
    expect(screen.getByTestId(IDS.processesProblem).textContent).toBe("This kernel can't group the processes yet. Update Studio's kernel to see them.");
  });

  it("reads every 10 seconds, sooner only while the kernel takes a newer reading, on Refresh, and never while hidden", async () => {
    let refreshing = false;
    const fake = await show(() => answer([CROWD], {}, { age_s: 0, refreshing, note: null }));
    const reads = () => fake.requestsTo("GET /health/groups").length;
    expect(reads()).toBe(1);
    await settle(9_999);
    expect(reads()).toBe(1);
    refreshing = true;
    await settle(1);
    expect(reads()).toBe(2);
    refreshing = false;
    await settle(2_000);
    expect(reads()).toBe(3);
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await settle();
    expect(reads()).toBe(4);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await settle(120_000);
    expect(reads()).toBe(4);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(reads()).toBe(5);
    cleanup();
    await settle(60_000);
    expect(reads()).toBe(5);
  });
});

describe("which groups get a line", () => {
  const reading = (groups: readonly HealthGroup[]) => answer(groups).groups;

  it("keeps eight, by the larger of CPU share and memory share, and loses no process or total", () => {
    const busy = Array.from({ length: 10 }, (_, i) => group({ key: `cpu${i}`, cpu_pct: 90 - i, memory_mb: 10 }));
    const big = group({ key: "big", cpu_pct: 0, memory_mb: 9000 });
    const r = linesOf(reading([...busy, big]), []);
    expect(r.lines.map((l) => l.group.key)).toEqual([...busy.slice(0, LINES_MAX - 1).map((g) => g.key), "big"]);
    expect(r.rest).toEqual({ count: 503, cpu_pct: 40.2 + 83 + 82 + 81, memory_mb: 6030 });
  });

  it("always keeps tests and leftovers, however light", () => {
    const heavy = Array.from({ length: 9 }, (_, i) => group({ key: `h${i}`, cpu_pct: 100, memory_mb: 5000 }));
    const tests = group({ key: "tests", kind: "tests", runs: 1, cpu_pct: 0, memory_mb: 1 });
    const left = group({ key: "left", cpu_pct: 0, memory_mb: 1, processes: [member(77)] });
    const r = linesOf(reading([...heavy, tests, left]), [leftover()]);
    expect(r.lines).toHaveLength(LINES_MAX);
    expect(r.lines.slice(-2).map((l) => l.group.key)).toEqual(["tests", "left"]);
    // Another process under the same pid is not that leftover.
    const other = linesOf(reading([left]), [leftover({ started_at: AT })]);
    expect([other.lines[0]?.leftovers.length, other.loose.length]).toEqual([0, 1]);
  });
});

describe("what a line says", () => {
  const HOME = "/Users/o";
  it("names who started it when that is known, and says so when it is not", () => {
    const by = (started_by: HealthGroup["started_by"], kind: HealthGroup["kind"] = "tests") => starterText(group({ kind, started_by }), HOME);
    expect(by({ ...SESSION, title: null })).toBe("Claude session in ~/shop");
    expect(by({ ...SESSION, title: null, folder: null })).toBe("A Claude session");
    expect(by({ ...SESSION, lane: { run_id: "run-1", lane: "L6" } })).toBe("Lane L6");
    expect(by({ kind: "studio_session", session_id: 7, agent: "wright" })).toBe("Studio session 7 (wright)");
    expect(by({ kind: "studio" }, "studio")).toBe("Studio itself");
    expect(by({ kind: "app", name: "Terminal" })).toBe("Terminal");
    expect(by({ kind: "ended" })).toBe("Not known: it has ended");
    expect(by({ kind: "unknown" })).toBe("Not known");
  });

  it("says one run as one, and leaves out a count that repeats the runs", () => {
    expect(groupTitle(group({ kind: "tests", runs: 1, count: 1 }))).toEqual({ name: "Test run", count: null });
    expect(groupTitle(group({ kind: "tests", runs: 3, count: 3 }))).toEqual({ name: "3 test runs", count: null });
    expect(groupTitle(group({ name: "curl", count: 2 }))).toEqual({ name: "curl", count: "2 processes" });
  });

  it("says when a folder is not known and when the memory leaves something out", () => {
    const facts = groupFacts(group({ started_by: { kind: "ended" }, memory_from: "resident" }), false, HOME);
    expect(facts).toEqual([
      ["Started by", "Not known. What started it has ended."],
      ["Folder", "Not known"],
      ["To stop it", "Studio only shows it. You can quit it in Activity Monitor."],
      ["Memory", "The system gave no figure for this, so its compressed memory is not counted."],
    ]);
  });

  it("names a leftover by its program alone", () => {
    expect(programOf("/Applications/Xcode.app/Contents/MacOS/Xcode --key SECRET")).toBe("Xcode");
    expect(programOf("python3 SECRET")).toBe("python3");
    expect(programOf("/usr/bin/curl https://u:SECRET@h/x.app/Contents/")).toBe("curl");
    expect(programOf("")).toBe("unnamed");
  });
});
