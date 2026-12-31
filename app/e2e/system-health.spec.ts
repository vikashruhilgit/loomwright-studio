// System health (D70) in the built app against the fixture kernel: the Dock's first icon is a button whose words are
// the kernel word and the machine's numbers, and it opens the page; the page shows how busy the CPU is in words, memory pressure
// as the OS's, RAM and swap, disk per volume, Loomwright's admission as Loomwright's, what Pause all and a hold each
// pause, and what is using the Mac, one line for each group of processes (D227). It writes the
// page's light and dark screenshots: to the test's output dir, or to `HEALTH_SHOTS=<dir>`. Run `npm run build` first.
//
// The e2e project has no `jsx`, so the test ids below are repeated from `src/screens/health/model.ts`.
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import type { HealthGroup, HealthGroupsResponse, HealthHoldRun, HealthKillRecord, HealthProcess, HealthReading, HealthStorageResponse, HealthSummaryResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const THEMES = ["light", "dark"] as const;
const CHECKOUT = "/Users/owner/code/studio";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

const proc = (over: Partial<HealthProcess>): HealthProcess => ({
  pid: 10550,
  ppid: 1,
  started_at: "2026-12-09T17:00:00.000Z",
  age_s: 75_600,
  cpu_pct: 98.4,
  rss_mb: 512,
  command: "/usr/local/bin/node node_modules/vitest/dist/workers/forks.js",
  cmd_hash: "0123456789abcdef",
  cwd: `${CHECKOUT}/.claude/worktrees/lane-inbox-e26c25`,
  owner: { kind: "checkout", checkout: CHECKOUT, worktree: `${CHECKOUT}/.claude/worktrees/lane-inbox-e26c25` },
  session_on_chain: false,
  kill: { offered: true, why: `No live session on its parent chain: a leftover in ${CHECKOUT}/.claude/worktrees/lane-inbox-e26c25.` },
  ...over,
});

const STUDIO_APP = "/Users/owner/Applications/Loomwright Studio.app/Contents/Frameworks";
const STUDIO_ROWS: HealthProcess[] = [
  proc({ pid: 27833, cpu_pct: 8.9, rss_mb: 182, age_s: 90_000, command: "/Users/owner/.nvm/versions/node/v24.11.1/bin/node /Users/owner/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd", cwd: "/", owner: { kind: "studio", part: "kernel" }, kill: { offered: false, why: "Studio's own kernel: never killed from here. Quit Studio from its menu to stop it." } }),
  proc({ pid: 2456, cpu_pct: 6.1, rss_mb: 240, age_s: 90_000, command: `${STUDIO_APP}/Loomwright Studio Helper.app/Contents/MacOS/Loomwright Studio Helper --type=gpu-process --user-data-dir=/Users/owner/Library/Application Support/Loomwright Studio --gpu-preferences=UAAAAAAAAAAgAAAEAAAAAAAAAAAAAAAAAABgAAEAAAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`, cwd: "/", owner: { kind: "studio", part: "app" }, kill: { offered: false, why: "Part of the Studio app: never killed from here. Quit Studio to stop it." } }),
  proc({ pid: 2458, cpu_pct: 4.7, rss_mb: 310, age_s: 90_000, command: `${STUDIO_APP}/Loomwright Studio Helper (Renderer).app/Contents/MacOS/Loomwright Studio Helper (Renderer) --type=renderer --user-data-dir=/Users/owner/Library/Application Support/Loomwright Studio --app-path=/Users/owner/Applications/Loomwright Studio.app/Contents/Resources/app.asar`, cwd: "/", owner: { kind: "studio", part: "app" }, kill: { offered: false, why: "Part of the Studio app: never killed from here. Quit Studio to stop it." } }),
];

const READING: HealthReading = {
  schema_version: 1,
  at: "2026-12-10T13:53:00.000Z",
  source: "kernel",
  fallback_reason: null,
  loomwright: { status: "ok", version: "18.13.1", machine_health: false, hold: false, message: null },
  load: { one: 44.1, five: 38.6, fifteen: 27.2 },
  cpus: 12,
  memory: { total_mb: 24576, free_mb: 423, pressure: "warn", swap_used_mb: 2867, swap_total_mb: 4096 },
  disks: [
    { mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 41984, total_mb: 471482 },
    { mount: "/", holds: ["root"], free_mb: 41984, total_mb: 471482 },
  ],
  processes: [
    proc({}),
    proc({ pid: 56497, age_s: 75_400, cpu_pct: 97.1 }),
    proc({
      pid: 61144,
      cpu_pct: 72.2,
      rss_mb: 522,
      age_s: 3_600,
      command: "/Applications/Xcode.app/Contents/MacOS/Xcode",
      cwd: "/",
      owner: { kind: "other" },
      kill: { offered: false, why: "Not Studio's or Loomwright's: report only. Close it in its own app or in Activity Monitor." },
    }),
    proc({
      pid: 70211,
      cpu_pct: 41.5,
      rss_mb: 380,
      age_s: 1_260,
      command: "claude -p --output-format stream-json",
      cwd: `${CHECKOUT}-lanes/automate-2026-12-09-005520/L6`,
      owner: { kind: "lane", checkout: CHECKOUT, run_id: "automate-2026-12-09-005520", lane: "L6" },
      session_on_chain: true,
      kill: { offered: false, why: "Lane L6's live session owns it: Loomwright stops a lane (lane-remove --stop)." },
    }),
    proc({
      pid: 70400,
      cpu_pct: 12.3,
      rss_mb: 210,
      age_s: 540,
      command: "/usr/local/bin/node build.js",
      cwd: `${CHECKOUT}/app`,
      owner: { kind: "studio_session", session_id: 412, agent: "wright" },
      session_on_chain: true,
      kill: { offered: false, why: "Studio session 412's process: stop it from that session." },
    }),
    // The live case (2026-12-17): Studio's own kernel and app helpers, with their full command lines.
    ...STUDIO_ROWS,
  ],
  processes_note: null,
  admission: { state: "overloaded", reason: "its defaults: busy at load 24, overloaded at 36", busy_at: 24, overloaded_at: 36 },
  warnings: [],
};

// The approved mockup's crowd (2026-12-26): one Claude session with 32 test runs, a lane's tests, two leftovers, and
// enough small groups to fold some into "Everything else".
const AT_MS = Date.parse(READING.at);
const SESSION = { kind: "claude_session", pid: 5000, title: "Fix flaky tests", folder: `${homedir()}/Documents/shop/.claude/worktrees/flaky-tests`, lane: null } as const;
const LANE = { kind: "claude_session", pid: 70211, title: null, folder: `${CHECKOUT}-lanes/automate-2026-12-09-005520/L6`, lane: { run_id: "automate-2026-12-09-005520", lane: "L6" } } as const;
const members = (n: number, name: string, age_s: number, cpu = 38, mb = 342) => Array.from({ length: Math.min(n, 40) }, (_, i) => ({ pid: 4127 + i * 7 + n * 1000, started_at: new Date(AT_MS - age_s * 1000).toISOString(), name, cpu_pct: Math.max(0, cpu - i / 2), memory_mb: Math.max(20, mb - i * 8) }));
const group = (over: Partial<HealthGroup> & Pick<HealthGroup, "key" | "kind" | "name" | "count" | "cpu_pct" | "memory_mb" | "age_s" | "started_by">): HealthGroup => ({ runs: null, memory_from: "system", folders: [], processes: members(over.count, over.name, over.age_s, over.cpu_pct / over.count, over.memory_mb / over.count), ...over });
const appGroup = (name: string, count: number, cpu_pct: number, memory_mb: number, age_s: number): HealthGroup => group({ key: `app:${name}`, kind: "app", name, count, cpu_pct, memory_mb, age_s, started_by: { kind: "app", name } });
const LEFT = READING.processes.filter((p) => p.kill.offered);
const GROUPS: HealthGroupsResponse = {
  groups: {
    schema_version: 1,
    at: READING.at,
    groups: [
      group({ key: "tests:claude:5000", kind: "tests", name: "Vitest", runs: 32, count: 64, cpu_pct: 962, memory_mb: 7270, age_s: 360, started_by: SESSION, folders: [SESSION.folder], processes: members(64, "node vitest", 360) }),
      group({ key: "tests:ended", kind: "tests", name: "Vitest", runs: 2, count: 2, cpu_pct: 195.5, memory_mb: 1024, age_s: 75_180, started_by: { kind: "ended" }, folders: [LEFT[0]?.cwd as string], processes: LEFT.map((p) => ({ pid: p.pid, started_at: p.started_at, name: "node forks.js", cpu_pct: p.cpu_pct, memory_mb: p.rss_mb })) }),
      group({ key: "tests:claude:70211", kind: "tests", name: "Vitest", runs: 3, count: 9, cpu_pct: 74, memory_mb: 1331, age_s: 240, started_by: LANE, folders: [LANE.folder], processes: members(9, "node vitest", 240, 31, 226) }),
      appGroup("Browser", 24, 31, 3277, 21_600),
      group({ key: "claude:5000", kind: "session", name: "Claude Code", count: 7, cpu_pct: 22, memory_mb: 690, age_s: 7_200, started_by: SESSION, folders: [SESSION.folder] }),
      group({ key: "studio", kind: "studio", name: "Loomwright Studio", count: 5, cpu_pct: 9, memory_mb: 810, age_s: 21_600, started_by: { kind: "studio" } }),
      group({ key: "unknown:mds_stores", kind: "program", name: "mds_stores", count: 1, cpu_pct: 6, memory_mb: 560, age_s: 260_000, started_by: { kind: "unknown" } }),
      appGroup("Mail", 3, 2, 420, 21_600),
      appGroup("Notes", 2, 1, 210, 10_800),
      appGroup("Music", 2, 1, 190, 3_600),
    ],
    rest: { count: 502, cpu_pct: 46, memory_mb: 6154 },
    note: null,
  },
  freshness: { age_s: 0, refreshing: false, note: null },
};

const SUMMARY: HealthSummaryResponse = { summary: { at: READING.at, load1: 44.1, cpus: 12, swap_used_mb: 2867, pressure: "warn", warnings: [] } };

const ok = (body: unknown) => ({ status: 200, body });

const HOLDS: HealthHoldRun[] = [
  { lane_run: 5, checkout: CHECKOUT, run_id: "automate-2026-12-09-005520", run_file: `${CHECKOUT}/.supervisor/automate/automate-2026-12-09-005520.md`, hold: null, status_note: null },
];

const KILLS: HealthKillRecord[] = [{ approval_id: 38, pid: 48211, status: "approved", outcome: "terminated", text: "PID 48211 ended after TERM." }];

const STORAGE: HealthStorageResponse = {
  storage: {
    at: READING.at,
    total_mb: 31_900,
    rows: [
      { id: `worktrees:${CHECKOUT}`, what: "Claude Code worktrees of studio", path: `${CHECKOUT}/.claude/worktrees`, size_mb: 18_432, action: "report", why: "Claude Code's, not Studio's: remove a worktree from its own session or with git worktree remove.", workspace_id: 1 },
      { id: `lanes:${CHECKOUT}`, what: "Loomwright lanes of studio", path: `${CHECKOUT}-lanes`, size_mb: 9_216, action: "janitor", why: "Loomwright's lanes: a finished lane's folder is a janitor row under Cleanup in the project's Settings.", workspace_id: 1 },
      { id: "plugin-version:18.13.1", what: "Loomwright 18.13.1 in Claude Code's plugin cache", path: "/Users/owner/.claude/plugins/cache/loomwright/loomwright/18.13.1", size_mb: 38, action: "report", why: "The active install: never removable.", workspace_id: null },
      { id: "plugin-version:17.36.2", what: "Loomwright 17.36.2 in Claude Code's plugin cache", path: "/Users/owner/.claude/plugins/cache/loomwright/loomwright/17.36.2", size_mb: 36, action: "report", why: "An old version. This Loomwright's janitor has no storage group yet, so Studio offers no delete; it appears under Cleanup in the project's Settings once janitor has one.", workspace_id: null },
      { id: "studio-data", what: "Studio's database and settings", path: "/Users/owner/.loomwright-studio", size_mb: 4_178, action: "report", why: "The rest of Studio's data folder: the live database and settings. Report only: Studio deletes nothing here until a check proves nothing is lost (D71).", workspace_id: null },
    ],
  },
};

// Loomwright 18.16.1's machine-health.sh memory block, as it read on the owner's machine on 2026-12-11, with the kernel's own read of the memory in use.
const LW_MEMORY_READING: HealthReading = {
  ...READING,
  source: "loomwright",
  loomwright: { ...READING.loomwright, version: "18.16.1", machine_health: true },
  memory: { total_mb: 24576, use: { used_mb: 16413, app_mb: 9400, wired_mb: 2812, compressed_mb: 4201 }, free_mb: 336, available_mb: 8163, compressed_mb: 4201, pressure: "warn", swap_used_mb: 2656, swap_total_mb: 4096 },
};

async function open(withActions = false, reading: HealthReading = READING, freshness?: unknown, routes: Record<string, unknown> = {}): Promise<Page> {
  const health = withActions ? { health: { ...reading, loomwright: { ...reading.loomwright, version: "18.20.0", hold: true } }, kills: KILLS, holds: HOLDS } : { health: reading, ...(freshness === undefined ? {} : { freshness }) };
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()),
      "GET /health": ok(health),
      "GET /health/summary": ok(SUMMARY),
      "GET /health/groups": ok(GROUPS),
      "POST /health/kill": ok({ approval_id: 42, deduped: false }),
      "GET /health/storage": ok(STORAGE),
      ...routes,
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1200 });
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.HEALTH_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `system-health-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await page.screenshot({ path, fullPage: true, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("System health: the Dock's first icon says the machine's numbers and opens the page, which shows them with what is using the Mac", async ({}, testInfo) => {
  const page = await open();
  const health = page.getByRole("button", { name: "System health" });
  await expect(health).toHaveAttribute("data-tip", "System health · idle · load 44/12, swap 2.8 GB");
  await health.click();
  await expect(page.getByTestId("health-screen")).toBeVisible();
  await expect(page.getByTestId("health-load")).toContainText("Overloaded: Loomwright is holding new lanes");
  await expect(page.getByTestId("health-memory")).toContainText("The system says: getting tight");
  // This reading has no figure for the memory in use: it is not reported, never guessed from free memory.
  await expect(page.getByTestId("health-memory")).toContainText("How much is in use was not reported.");
  await expect(page.getByRole("img", { name: "Memory: no reading" })).toBeVisible();
  await expect(page.getByTestId("health-admission")).toContainText("Loomwright is holding new lanes: overloaded");
  await expect(page.getByTestId("health-pause")).toContainText("does not touch Loomwright's lanes");
  const rows = page.getByTestId("health-group");
  await expect(rows).toHaveCount(8);
  await expect(rows.nth(0)).toContainText("32 test runs 64 processes");
  await expect(rows.nth(0)).toContainText("Claude session “Fix flaky tests”");
  await expect(rows.nth(1)).toHaveAttribute("data-leftover", "yes");
  await expect(page.getByTestId("health-group-rest")).toContainText("Everything else 506 processes");
  // Closed lines show no Kill…; nothing is measured or held until the owner asks.
  await expect(page.getByRole("button", { name: /kill/i })).toHaveCount(0);
  await expect(page.getByTestId("health-storage-row")).toHaveCount(0);
  await expect(page.getByTestId("health-holds")).toHaveCount(0);
  await screenshots(page, "page", testInfo);
});

test("System health's actions: Kill… asks for an approval card, Optimise measures storage on request, and Hold shows when Loomwright has automate-hold.sh", async ({}, testInfo) => {
  const page = await open(true);
  // Tall enough that the whole page, Optimise's storage rows included, fits one screenshot without the inner scroll.
  await page.setViewportSize({ width: 1280, height: 2100 });
  await page.getByRole("button", { name: "System health" }).click();
  await expect(page.getByTestId("health-screen")).toBeVisible();
  await page.getByTestId("health-group").nth(1).getByTestId("health-group-toggle").click();
  await expect(page.getByRole("button", { name: /kill/i })).toHaveCount(2);
  await page.getByRole("button", { name: "Kill process 10550…" }).click();
  await expect(page.getByTestId("health-kill-asked")).toHaveText("Card #42 is waiting in Approvals. Nothing is signalled until you approve it.");
  await expect(page.getByTestId("health-kill-row")).toHaveCount(1);
  await expect(page.getByTestId("health-hold-row")).toHaveAttribute("data-held", "no");
  await expect(page.getByTestId("health-hold-button")).toHaveText("Hold run");
  await page.getByTestId("health-measure").click();
  const rows = page.getByTestId("health-storage-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(1).getByRole("link", { name: "Open Cleanup" })).toHaveAttribute("href", "#/loomwright/1/cleanup");
  await expect(page.getByRole("button", { name: /delete|remove/i })).toHaveCount(0);
  await screenshots(page, "actions", testInfo);
});

test("System health's Memory card: used of total from the kernel's own read, on a dial without coloured zones", async ({}, testInfo) => {
  const page = await open(false, LW_MEMORY_READING);
  await page.getByRole("button", { name: "System health" }).click();
  const card = page.getByTestId("health-memory");
  await expect(card).toContainText("The system says: getting tight");
  await expect(card).toContainText("Loomwright goes by this answer, not by the GB used.");
  const dial = page.getByRole("meter", { name: "Memory", exact: true });
  await expect(dial).toHaveAttribute("aria-valuetext", "16.0 GB of 24 GB used. The system says: getting tight");
  await expect(dial.locator('[data-zone]:not([data-zone="none"])')).toHaveCount(0);
  await screenshots(page, "memory", testInfo);
});

// The 2026-12-11 hang: on a busy machine the kernel serves its last good reading at once while it takes a newer one,
// so the page shows numbers stamped with their age, never an endless "Reading the machine…".
test("System health on a busy machine: the last good reading, stamped with its age while the kernel refreshes", async ({}, testInfo) => {
  const page = await open(false, LW_MEMORY_READING, { age_s: 14, refreshing: true, note: null });
  await page.getByRole("button", { name: "System health" }).click();
  await expect(page.getByTestId("health-source")).toHaveText(/^Read by Loomwright 18\.16\.1's machine-health\.sh, plus Studio's own sessions\. Read 14 s ago \(\d\d:\d\d:\d\d\), refreshing…$/);
  await expect(page.getByTestId("health-load")).toContainText("Overloaded: Loomwright is holding new lanes");
  await screenshots(page, "refreshing", testInfo);
});

// D227 part 3: a crowd is one line, closed and open, wide and narrow, light and dark.
test("What is using this Mac: a crowd of processes is one line that opens to what is inside", async ({}, testInfo) => {
  const page = await open();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.getByRole("button", { name: "System health" }).click();
  const list = page.getByTestId("health-processes");
  const dir = process.env.HEALTH_LIST_SHOTS;
  const both = async (name: string): Promise<void> => {
    for (const [size, width] of [["wide", 1280], ["narrow", 800]] as const) {
      await page.setViewportSize({ width, height: 1600 });
      // Every line's numbers are inside the page, and Started by is said once at either width.
      expect(await list.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await expect(list.getByText("Claude session “Fix flaky tests”", { exact: true }).filter({ visible: true })).toHaveCount(2);
      await shotsOf(list, `list-${name}-${size}`, dir, testInfo);
    }
    await page.setViewportSize({ width: 1280, height: 1600 });
  };
  await expect(page.getByTestId("health-group")).toHaveCount(8);
  await both("crowd");
  const rows = page.getByTestId("health-group");
  await rows.nth(0).getByTestId("health-group-toggle").click();
  await expect(page.getByText("Ask that session to stop its tests. Studio only shows them.")).toBeVisible();
  await expect(page.getByTestId("health-group-member").filter({ visible: true })).toHaveCount(5);
  await both("crowd-open");
  await rows.nth(0).getByTestId("health-group-toggle").click();
  await rows.nth(1).getByTestId("health-group-toggle").click();
  await expect(page.getByTestId("health-leftover").filter({ visible: true })).toHaveCount(2);
  await both("leftover-open");
  if (dir !== undefined) {
    await rows.nth(1).getByTestId("health-group-toggle").click();
    await page.setViewportSize({ width: 1280, height: 1100 });
    await shotsOf(page.getByTestId("health-screen"), "list-page-wide", dir, testInfo);
  }
});

// D303: a process that looks stuck stands above the list, with what is sure and what isn't. D318: Stop… asks for its card.
const STUCK_FOLDER = `${homedir()}/Documents/shop/.claude/worktrees/old-search`;
const STUCK: HealthGroupsResponse = {
  ...GROUPS,
  groups: {
    ...GROUPS.groups,
    groups: [group({ key: "tests:ended", kind: "tests", name: "Vitest", runs: 1, count: 1, cpu_pct: 99, memory_mb: 212, age_s: 2_400, started_by: { kind: "ended" }, folders: [STUCK_FOLDER] }), ...GROUPS.groups.groups.filter((g) => g.kind !== "tests")],
    stuck: { after_min: 10, can_tell: true, count: 1, processes: [{ pid: 2210, started_at: new Date(AT_MS - 2_400_000).toISOString(), name: "node vitest", test: "Vitest", under_another: false, busy_s: 2_400, cpu_s: 2_390, from_start: true, folder: STUCK_FOLDER, group: "tests:ended", cmd_hash: "0123456789abcdef", kill: { offered: true, why: "" } }] },
  },
};

test("What is using this Mac: a process that looks stuck stands above the list, and the owner's minutes are in Settings", async ({}, testInfo) => {
  let after_min = 10;
  const asked: unknown[] = [];
  const page = await open(false, READING, undefined, {
    "POST /health/kill": ({ body }: { readonly body: unknown }) => {
      asked.push(body);
      return ok({ approval_id: 43, deduped: false });
    },
    "GET /health/groups": ok(STUCK),
    "GET /health/stuck": () => ok({ stuck: { after_min, state: "set" } }),
    "PUT /health/stuck": ({ body }: { readonly body: unknown }) => {
      ({ after_min } = body as { after_min: number });
      return ok({ stuck: { after_min, state: "set" } });
    },
  });
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.getByRole("button", { name: "System health" }).click();
  const list = page.getByTestId("health-processes");
  const card = page.getByTestId("health-stuck");
  await expect(card).toContainText("A test run has kept one core busy for 40 minutes, and what started it has ended.");
  await expect(card).toContainText("Whether it is still doing something useful.");
  await expect(list.getByRole("button", { name: /kill|stop/i })).toHaveCount(1);
  await card.getByRole("button", { name: /^Stop process/ }).click();
  await expect(card).toContainText("Nothing is stopped until you say yes there.");
  expect(asked).toEqual([{ pid: 2210, started_at: STUCK.groups.stuck?.processes[0]?.started_at, cmd_hash: "0123456789abcdef", stuck: true }]);
  for (const [size, width] of [["wide", 1280], ["narrow", 800]] as const) {
    await page.setViewportSize({ width, height: 1600 });
    expect(await list.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    await shotsOf(list, `stuck-${size}`, process.env.HEALTH_STUCK_SHOTS, testInfo);
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate(() => {
    location.hash = "#/settings/mac";
  });
  const minutes = page.getByTestId("settings-stuck-minutes");
  await expect(minutes).toHaveValue("10");
  await minutes.fill("30");
  await minutes.press("Enter");
  await expect(minutes).toBeEnabled();
  await expect(minutes).toHaveValue("30");
  expect(after_min).toBe(30);
});

// The live case: `HEALTH_LIVE_READING=<file>` is a HealthReading the kernel's `readHealth` read from this Mac's own
// Loomwright `machine-health.sh --json`. Only the Memory card is captured, so the machine's process list stays out of
// the evidence. Skipped without the file.
test("System health's Memory card from a live reading", async ({}, testInfo) => {
  const file = process.env.HEALTH_LIVE_READING;
  test.skip(file === undefined, "HEALTH_LIVE_READING is not set");
  const live = JSON.parse(readFileSync(file as string, "utf8")) as HealthReading;
  const page = await open(false, live);
  await page.getByRole("button", { name: "System health" }).click();
  const card = page.getByTestId("health-memory");
  const use = live.memory.use ?? null;
  if (use !== null) await expect(page.getByRole("meter", { name: "Memory", exact: true })).toHaveAttribute("aria-valuenow", String(use.used_mb / 1024));
  else await expect(card).toContainText("How much is in use was not reported.");
  const dir = process.env.HEALTH_SHOTS;
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const name = `system-health-memory-live-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(name) : join(dir, name);
    await card.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${name} was written`).toBeGreaterThan(500);
  }
});

// D139: the Disk free card in the owner's state of 2026-12-18: Loomwright's reading, "/" and its Data volume one APFS
// container (the same numbers twice), the home (the app's own, so it reads as "your home") and temp folders as full paths. Only the machine's cards are captured.
const OWNER_DISKS: HealthReading = {
  ...LW_MEMORY_READING,
  disks: [
    { mount: "/", holds: ["/"], free_mb: 64307, total_mb: 471040 },
    { mount: "/System/Volumes/Data", holds: [homedir(), "/var/folders/jh/x3k9q2l15d7b_0000gn/T/"], free_mb: 64307, total_mb: 471040 },
  ],
};

test("System health's Disk free card: one card like the others, the shared volume said once, its detail behind info", async ({}, testInfo) => {
  const page = await open(false, OWNER_DISKS);
  await page.getByRole("button", { name: "System health" }).click();
  const machine = page.getByTestId("health-machine");
  await expect(page.getByTestId("health-disks")).toContainText("62.8 GB free");
  const dir = process.env.HEALTH_SHOTS;
  await shotsOf(machine, "disk-card", dir, testInfo);
  // About opens each volume in full under the card; Details stays a compact link to the disk detail page.
  await expect(page.getByTestId("health-disk-group")).toHaveText(["of 460 GB · / and Data volume · your home and temp files"]);
  await expect(page.getByTestId("health-disk-volume")).toHaveCount(2);
  await expect(page.getByTestId("health-disk-volume").first()).toBeHidden();
  await page.getByTestId("health-disk-about").click();
  await expect(page.getByTestId("health-disk-volume").nth(1)).toContainText("holds ~, /var/folders/jh/x3k9q2l15d7b_0000gn/T/");
  await expect(page.getByTestId("health-disk-warning")).toBeVisible();
  await shotsOf(machine, "disk-card-about", dir, testInfo);
});

// The CPU card in the owner's words (2026-12-25), in each state, wide and narrow: only the machine's cards are captured.
const CPU_STATES = [
  { name: "normal", load: { one: 5.2, five: 5.6, fifteen: 6.1 }, state: "ok", words: ["Room to spare", "About 7 of 12 cores are free. Steady for the last 15 minutes."]  },
  { name: "in-use", load: { one: 13.2, five: 11.4, fifteen: 12.3 }, state: "ok", words: ["All 12 cores in use", "About 1 task is waiting. Steady for the last 15 minutes."]  },
  { name: "busy", load: { one: 27.4, five: 19.8, fifteen: 14.1 }, state: "busy", words: ["Busy: things will feel slower", "About 15 tasks are waiting. Rising in the last few minutes."]  },
  { name: "overloaded", load: { one: 44.1, five: 38.6, fifteen: 27.2 }, state: "overloaded", words: ["Overloaded: Loomwright is holding new lanes", "About 32 tasks are waiting. Rising over the last 15 minutes."]  },
] as const;

for (const cpu of CPU_STATES) {
  test(`System health's CPU card in plain words: ${cpu.name}`, async ({}, testInfo) => {
    const page = await open(false, { ...OWNER_DISKS, load: cpu.load, admission: { state: cpu.state, reason: null, busy_at: 24, overloaded_at: 36 } });
    await page.getByRole("button", { name: "System health" }).click();
    const card = page.getByTestId("health-load");
    for (const words of cpu.words) await expect(card.getByText(words, { exact: true })).toBeVisible();
    const machine = page.getByTestId("health-machine");
    const dir = process.env.HEALTH_CPU_SHOTS;
    await shotsOf(machine, `cpu-${cpu.name}-wide`, dir, testInfo);
    if (cpu.name === "in-use") {
      await page.getByTestId("health-load-about").click();
      await expect(card.getByText("Load over the last 1, 5 and 15 minutes: 13 · 11 · 12, on 12 cores.")).toBeVisible();
      await page.getByTestId("health-memory-about").click();
      await shotsOf(machine, "cpu-about-wide", dir, testInfo);
      await page.getByTestId("health-load-about").click();
      await page.getByTestId("health-memory-about").click();
    }
    await page.setViewportSize({ width: 800, height: 1200 });
    await shotsOf(machine, `cpu-${cpu.name}-narrow`, dir, testInfo);
  });
}

// D227: the two dials in every state, wide and narrow, light and dark. The numbers are the approved mockup's.
const GB = 1024;
const memoryOf = (usedGb: number, pressure: "normal" | "warn") => ({ total_mb: 24 * GB, use: { used_mb: Math.round(usedGb * GB), app_mb: Math.round(usedGb * GB) - 7013, wired_mb: 2812, compressed_mb: 4201 }, free_mb: 336, available_mb: Math.round((24 - usedGb) * GB), compressed_mb: 4201, pressure, swap_used_mb: 0, swap_total_mb: 0 });
const FRESH = { age_s: 0, refreshing: false, note: null };
const LIMITS = { reason: null, busy_at: 24, overloaded_at: 36 };
const DIALS = [
  { name: "quiet", over: { load: { one: 2.1, five: 2.2, fifteen: 2.4 }, memory: memoryOf(11.2, "normal"), admission: { ...LIMITS, state: "ok" } }, freshness: FRESH, cpu: "2.1 tasks for 12 cores. Room to spare", memory: "11.2 GB of 24 GB used. The system says: fine" },
  { name: "busy", over: { load: { one: 27.4, five: 19.8, fifteen: 14.1 }, memory: memoryOf(20.9, "normal"), admission: { ...LIMITS, state: "busy" } }, freshness: FRESH, cpu: "27.4 tasks for 12 cores. Busy: things will feel slower", memory: "20.9 GB of 24 GB used. The system says: fine" },
  { name: "overloaded", over: { load: { one: 120.2, five: 60, fifteen: 31 }, memory: memoryOf(22.6, "warn"), admission: { ...LIMITS, state: "overloaded" } }, freshness: FRESH, cpu: "120 tasks for 12 cores. Overloaded: Loomwright is holding new lanes", memory: "22.6 GB of 24 GB used. The system says: getting tight" },
  { name: "old", over: { load: { one: 27.4, five: 19.8, fifteen: 14.1 }, memory: memoryOf(20.9, "normal"), admission: { ...LIMITS, state: "busy" } }, freshness: { age_s: 240, refreshing: false, note: "machine-health.sh timed out." }, cpu: "Read 4 min ago. 27.4 tasks for 12 cores. Was busy 4 min ago", memory: "Read 4 min ago. 20.9 GB of 24 GB used. The system said: fine" },
  { name: "missing", over: { load: null, memory: { ...memoryOf(0, "normal"), use: null, available_mb: null, compressed_mb: null, pressure: null }, admission: { ...LIMITS, state: "unknown" } }, freshness: FRESH, cpu: null, memory: null },
] as const;

for (const dial of DIALS) {
  test(`System health's dials: ${dial.name}`, async ({}, testInfo) => {
    const page = await open(false, { ...OWNER_DISKS, ...dial.over }, dial.freshness);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "System health" }).click();
    for (const [name, text] of [["CPU", dial.cpu], ["Memory", dial.memory]] as const) {
      if (text === null) await expect(page.getByRole("img", { name: `${name}: no reading` })).toBeVisible();
      else await expect(page.getByRole("meter", { name, exact: true })).toHaveAttribute("aria-valuetext", text);
    }
    const machine = page.getByTestId("health-machine");
    const dir = process.env.HEALTH_DIAL_SHOTS;
    for (const [size, width] of [["wide", 1280], ["narrow", 800]] as const) {
      await page.setViewportSize({ width, height: 1200 });
      // Nothing on a dial prints over its number, and no card is wider than its box.
      expect(await page.evaluate(() => [...document.querySelectorAll(".health-gauge")].flatMap((dialEl) => {
        const box = (e: Element) => e.getBoundingClientRect();
        const number = dialEl.querySelector(".health-gauge-number");
        if (number === null) return [];
        const n = box(number);
        return [...dialEl.querySelectorAll(".health-gauge-mark, .health-gauge-needle path, .health-gauge-of")].filter((e) => { const b = box(e); return b.left < n.right && n.left < b.right && b.top < n.bottom - 6 && n.top + 7 < b.bottom; }).map((e) => e.textContent);
      }))).toEqual([]);
      expect(await machine.evaluate((m) => [m, ...m.querySelectorAll(".health-stat, .health-dial-words")].filter((e) => e.scrollWidth > e.clientWidth + 1).length)).toBe(0);
      await shotsOf(machine, `dials-${dial.name}-${size}`, dir, testInfo);
    }
  });
}

async function shotsOf(machine: Locator, name: string, dir: string | undefined, testInfo: TestInfo): Promise<void> {
  const page = machine.page();
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `system-health-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    await machine.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(500);
  }
}
