// D80 in the built app against the fixture kernel: the Lanes page's files and the open PR that overlaps a live lane,
// the merge approval card's "Overlaps live lanes" row, and Merging and lanes' "If a merge clashes with a running lane". Every D80
// answer here is STUBBED (no installed Loomwright ships MERGE_OVERLAP_JSON yet; loomwright#1168 is unmerged): the
// fixture serves what the kernel would serve from Loomwright's `merge-overlap --json`, shaped as its schema example.
// It writes light and dark screenshots to the test's output dir, or to `OVERLAP_SHOTS=<dir>`. Run `npm run build` first.
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { LaneDetail, LanePageView, LanesOverlapView, LoomwrightWorkspaceResponse, MergeOverlapPolicyResponse, MergeOverlapReading, PausedRunsResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { approvalsKernel, approvalsRoutes, mergeApproval } from "./fixtures/approvals";

const CHECKOUT = "/Users/owner/code/studio-sandbox";
const REPO = "vikashruhilgit/studio-sandbox";
const RUN = "automate-2026-12-12-091500";
const THEMES = ["light", "dark"] as const;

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

const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1,
  path: CHECKOUT,
  repo: REPO,
  state: "ready",
  loomwright: { plugin_version: "18.18.0" },
  reports: [],
  signals: [],
  schedule: null,
  readiness: { running: false, result: null },
  catch_up: { plugin_version: "18.18.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] },
  actions: [],
  bodies: {},
  stale_bodies: {},
};

function lane(over: Partial<LaneDetail>): LaneDetail {
  return {
    lane: "L6",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/wave/ci-local.md",
    branch: "lw/ci-local",
    pr: `https://github.com/${REPO}/pull/1155`,
    pr_state: "OPEN",
    ci: "pending",
    ci_slot: null,
    started_at: "2026-12-12T09:15:00Z",
    ended_at: null,
    steps: ["Pick", "Plan", "Build"].map((name, i) => ({ id: name.toLowerCase(), name, state: i < 2 ? "done" : "active", started_at: null, ended_at: null })),
    wave: { wave: 1, state: "working", pr: null, branch: null },
    counted_tokens: 96_000,
    partial: false,
    holds: null,
    progress: [],
    questions: [],
    tell: "working",
    ...over,
  };
}

const run: LanePageView = {
  lane_run: 7,
  parent_run_id: RUN,
  coordinator_session: 412,
  agent: "lw-manager",
  settled: false,
  counts: { total: 2, running: 2, waiting: 0, done: 0, abandoned: 0, stopped: 0 },
  generated_at: "2026-12-12T10:04:00Z",
  run_started_at: "2026-12-12T09:00:00Z",
  lanes: [lane({}), lane({ lane: "L7", item: ".supervisor/requirements/wave/docs.md", branch: "lw/docs", pr: null, pr_state: null, ci: null })],
  read_error: null,
  lane_states_read: true,
};

const SHARED = ["scripts/ci-local.sh", "scripts/lib/common.sh", "tests/ci-local.bats", "docs/ci.md"];

function reading(pr: number, grade: "simple" | "complex" | null): MergeOverlapReading {
  return {
    pr,
    repo: REPO,
    base: "main",
    state: grade === null ? "clear" : "conflict",
    check_failed: false,
    why: null,
    policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } },
    conflict_grade: grade,
    waves: [{ parent_run_id: RUN, primary: CHECKOUT, found_by: "root", own_pr: false }],
    lanes:
      grade === null
        ? []
        : [
            {
              lane: "L6",
              run: RUN,
              primary: CHECKOUT,
              pr: `https://github.com/${REPO}/pull/1155`,
              shared: SHARED,
              regenerated: [],
              conflict: "yes",
              conflict_why: null,
              conflict_grade: grade,
              conflict_files: grade === "complex" ? [{ path: "scripts/ci-local.sh", hunks: 1, max_hunk_lines: 65 }] : [{ path: "scripts/ci-local.sh", hunks: 2, max_hunk_lines: 5 }],
            },
          ],
    unreadable: [],
    stale: [],
  };
}

const view = (noGithub: boolean): LanesOverlapView => ({
  supported: true,
  loomwright_version: "18.18.0",
  repo: REPO,
  scope: {
    state: "read",
    lanes: [
      { lane: "L6", read: "ok", why: null, base: "main", declared: [...SHARED, "scripts/lib/paths.sh"], changed: ["scripts/ci-local.sh", "tests/ci-local.bats"] },
      { lane: "L7", read: "ok", why: null, base: "main", declared: ["docs/ROADMAP.md"], changed: [] },
    ],
  },
  open_prs: noGithub
    ? { state: "no_github", why: "GitHub isn't connected in Studio, so the open PRs into the base can't be read." }
    : {
        state: "read",
        open_count: 2,
        cut: false,
        prs: [
          { number: 1150, title: "feat: ci-local timeouts", url: `https://github.com/${REPO}/pull/1150`, draft: false, check: { kind: "read", reading: reading(1150, "complex") } },
          { number: 1160, title: "docs: roadmap", url: `https://github.com/${REPO}/pull/1160`, draft: false, check: { kind: "read", reading: reading(1160, null) } },
        ],
      },
  read_at: "2026-12-12T10:05:00Z",
});

const policy: MergeOverlapPolicyResponse = {
  workspace_id: 1,
  repo: REPO,
  supported: true,
  why: null,
  policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } },
};

const ok = (body: unknown) => ({ status: 200, body });

function routes(noGithub = false) {
  const parked: PausedRunsResponse = { runs: [], unreadable: [] };
  return {
    "GET /status": ok(cannedStatus()),
    "GET /loomwright/overview": ok({ workspaces: [workspace] }),
    "GET /loomwright/workspaces/:id": ok(workspace),
    "GET /loomwright/workspaces/:id/lanes/:run_id": ok({ workspace_id: 1, run }),
    "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
    "GET /loomwright/workspaces/:id/merge-overlap": ok({ workspace_id: 1, run_id: RUN, overlap: view(noGithub), reading: false }),
    "GET /loomwright/workspaces/:id/merge-overlap/policy": ok(policy),
    "GET /loomwright/merge-overlap/pr": ok({ repo: REPO, pr: 1150, overlap: { check: { kind: "read", reading: reading(1150, "complex") }, read_at: "2026-12-12T10:05:00Z" }, reading: false }),
    "GET /automate/paused-runs": ok(parked),
  };
}

async function open(hash: string, extra: Record<string, unknown> = {}): Promise<Page> {
  fixture = await startFixtureKernel({ routes: { ...routes(), ...extra } as never });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function screenshots(page: Page, name: string, testInfo: TestInfo, target?: string): Promise<void> {
  const dir = process.env.OVERLAP_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of THEMES) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const file = `merge-overlap-${name}-${theme}.png`;
    const path = dir === undefined ? testInfo.outputPath(file) : join(dir, file);
    if (target === undefined) await page.screenshot({ path, fullPage: true, animations: "disabled" });
    else await page.getByTestId(target).screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
}

test("Lanes: each live lane's files, and the open PR that overlaps one with Loomwright's grade", async ({}, testInfo) => {
  const page = await open(`#/loomwright/1/lanes?run=${RUN}`);
  const l6 = page.locator('[data-testid="lanes-lane"][data-lane="L6"]');
  await expect(l6.getByTestId("lanes-files-declared")).toHaveText("Plans 5 files: scripts/ci-local.sh, scripts/lib/common.sh, tests/ci-local.bats, docs/ci.md, scripts/lib/paths.sh");
  await expect(l6.getByTestId("lanes-overlap-pr")).toHaveAttribute("data-grade", "complex");
  await expect(l6.getByTestId("lanes-overlap-pr")).toContainText("PR #1150 (not in this wave) shares 4 files with L6");
  await expect(page.locator('[data-testid="lanes-lane"][data-lane="L7"]').getByTestId("lanes-overlap-pr")).toHaveCount(0);
  await expect(page.getByTestId("lanes-overlap-summary")).toHaveText("Merges into the base: 2 open PRs checked: 1 shares files with a live lane.");
  await screenshots(page, "lanes", testInfo);
});

test("Lanes without GitHub: the open PRs can't be read, the files still show", async ({}, testInfo) => {
  const page = await open(`#/loomwright/1/lanes?run=${RUN}`, { "GET /loomwright/workspaces/:id/merge-overlap": ok({ workspace_id: 1, run_id: RUN, overlap: view(true), reading: false }) });
  await expect(page.getByTestId("lanes-overlap-summary")).toHaveText("Merges into the base: GitHub isn't connected in Studio, so the open PRs into the base can't be read.");
  await expect(page.getByTestId("lanes-files")).toHaveCount(2);
  // The merge check sits in the closed Run details fold; open it so the element screenshot has something to show.
  await page.getByTestId("lanes-details").locator("summary").click();
  await expect(page.getByTestId("lanes-overlap")).toBeVisible();
  await screenshots(page, "lanes-no-github", testInfo, "lanes-overlap");
});

test("the merge card: Overlaps live lanes names L6, its files and the complex conflict; approving still does not merge", async ({}, testInfo) => {
  const kernel = approvalsKernel({ approvals: [mergeApproval(7, { fields: { repo: REPO, pr: 1150 } })] });
  const page = await open("#/approvals/7", approvalsRoutes(kernel));
  const card = page.getByTestId("merge-card");
  await expect(card.getByTestId("merge-overlap-state")).toHaveAttribute("data-state", "overlap");
  await expect(card.getByTestId("merge-overlap-lane")).toContainText(`L6 of ${RUN} (PR #1155) shares 4 files`);
  await expect(card.getByTestId("merge-overlap-lane")).toContainText("conflict: complex (1 file, 1 hunk, largest 65 lines)");
  await expect(card.getByTestId("merge-gate")).toContainText("Approving does not merge.");
  await screenshots(page, "merge-card", testInfo, "merge-card");
});

test("Merging and lanes: what happens when a merge clashes with a running lane, Loomwright's default shown and nothing saved unasked", async ({}, testInfo) => {
  const page = await open("#/loomwright/1/run-settings");
  const form = page.getByTestId("loomwright-settings-overlap");
  await expect(form).toHaveAttribute("data-mode", "warn");
  await expect(form.getByTestId("loomwright-settings-overlap-save")).toBeDisabled();
  await expect(form.getByTestId("loomwright-settings-overlap-save")).toBeHidden();
  await page.getByTestId("loomwright-settings-overlap-mode").selectOption("refuse");
  await expect(form.getByTestId("loomwright-settings-overlap-save")).toBeVisible();
  await expect(form.getByTestId("loomwright-settings-overlap-unsaved")).toBeVisible();
  // The limits of a small clash are folded until asked for.
  await expect(form.getByTestId("loomwright-settings-overlap-files")).toHaveCount(0);
  await form.getByRole("button", { name: "What counts as a small clash" }).click();
  await expect(form.getByTestId("loomwright-settings-overlap-files")).toHaveValue(/^\d+$/);
  expect(fixture?.requests.some((r) => r.method === "PUT")).toBe(false);
  await screenshots(page, "settings", testInfo, "loomwright-settings-overlap");
});
