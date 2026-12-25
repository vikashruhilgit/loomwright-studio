// The Lanes page around a note to a lane that is working, in the built app against the fixture kernel, with invented
// data: every state in light and dark, in a wide and a narrow window. Live 2026-12-24 the owner could not write to L31
// while it worked, and its PR merged by itself before it ever paused. `LANE_NOTE_SHOTS=<dir>` writes the pictures.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import type { LaneDetail, LaneOwnerNote, LanePageView, LoomwrightWorkspaceResponse } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { cannedStatus, startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";

const RUN = "automate-2026-12-10-091500";
const SHOTS = process.env.LANE_NOTE_SHOTS;
let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
test.afterEach(async () => {
  await app?.close();
  await fixture?.close();
});
const workspace: LoomwrightWorkspaceResponse = {
  workspace_id: 1, path: "/Users/owner/code/studio-sandbox", repo: "vikashruhilgit/studio-sandbox", state: "ready", loomwright: { plugin_version: "19.3.0" }, reports: [], signals: [], schedule: null,
  readiness: { running: false, result: null }, catch_up: { plugin_version: "19.3.0", from_version: null, pending: [], withheld: [], effects: "unread" },
  running: { loomwright: { state: "live", run_ids: [RUN] }, sessions: [] }, actions: [], bodies: {}, stale_bodies: {},
};
const steps: LaneDetail["steps"] = ["Pick", "Plan", "Build", "Heal", "Drain", "Decide", "Merge"].map((name, i) => ({ id: name.toLowerCase(), name, state: i < 4 ? "done" : i === 4 ? "active" : "pending", started_at: null, ended_at: null }));
const lane = (over: Partial<LaneDetail>): LaneDetail => ({
  lane: "L5", kernel_state: "running", state: "running", reason: null, item: ".supervisor/requirements/2026-12-06-090003-search-needs-a-real-end-to-end-run.md", branch: "lw/search-end-to-end-run",
  pr: "https://github.com/vikashruhilgit/studio-sandbox/pull/61", pr_state: "OPEN", ci: "pending", ci_slot: null, started_at: "2026-12-10T09:15:00Z", ended_at: null, steps, wave: null, counted_tokens: 182_400, partial: false, holds: null,
  next: { who: "loomwright", words: "The lane: it is working" },
  progress: [{ kind: "text", at: "2026-12-10T10:04:00Z", tool: null, text: "Two tests need a real index. Building one now.", session: "s-1" }],
  questions: [], tell: "ready_working", notes: [], ...over,
});
const ok = (body: unknown) => ({ status: 200, body });
const WORDS = "Say in the changelog that the slow-disk test and the two index tests were skipped, and why.";
const note = (over: Partial<LaneOwnerNote> = {}): LaneOwnerNote => ({ id: "note-1", text: `${WORDS}\n`, queued_at: "2026-12-10T10:05:00Z", state: "waiting", read_at: null, closed_at: null, holds_merge: true, ...over });

async function open(width: number, theme: "light" | "dark", now: { lane: LaneDetail }, tell: () => { status: number; body: unknown }): Promise<{ page: Page; l5: Locator }> {
  const view = (): LanePageView => ({
    lane_run: 7, parent_run_id: RUN, coordinator_session: 412, agent: "lw-manager", settled: false, counts: { total: 1, running: 1, waiting: 0, done: 0, abandoned: 0, stopped: 0 },
    generated_at: null, run_started_at: "2026-12-10T07:30:00Z", read_error: null, lane_states_read: true, lanes: [now.lane],
  });
  fixture = await startFixtureKernel({
    routes: {
      "GET /status": ok(cannedStatus()), "GET /loomwright/overview": ok({ workspaces: [workspace] }), "GET /loomwright/workspaces/:id": ok(workspace),
      "GET /loomwright/workspaces/:id/lanes/:run_id": () => ok({ workspace_id: 1, run: view() }), "GET /loomwright/workspaces/:id/lanes": ok({ workspace_id: 1, runs: [] }),
      "GET /automate/paused-runs": ok({ runs: [], unreadable: [] }), "POST /loomwright/workspaces/:id/lanes/tell": tell,
    } as never,
  });
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await page.setViewportSize({ width, height: 1100 });
  await page.evaluate((h) => { window.location.hash = h; }, `#/loomwright/1/lanes?run=${RUN}&lane=L5`);
  const l5 = page.locator('[data-testid="lanes-lane"][data-lane="L5"]');
  await expect(l5.getByTestId("lanes-tell")).toBeVisible();
  return { page, l5 };
}

for (const width of [1180, 900]) {
  for (const theme of ["light", "dark"] as const) {
    test(`a note to a working lane, from Send to read, and one that came too late, ${width} ${theme}`, async () => {
      test.setTimeout(90_000);
      const now = { lane: lane({}) };
      let late = false;
      const { page, l5 } = await open(width, theme, now, () => {
        if (late) {
          now.lane = lane({ kernel_state: "done", state: "merged", pr_state: "MERGED", tell: "closed", ended_at: "2026-12-10T10:19:00Z", notes: [note({ state: "read", read_at: "2026-12-10T10:09:00Z", holds_merge: false })] });
          return { status: 409, body: { error: "note_already_merged", message: "Not sent: PR #61 had already merged, so L5 can no longer act on it." } };
        }
        now.lane = lane({ notes: [note()] });
        return ok({ ok: true, note_id: "note-1", line: "lane-note: NOTE_QUEUED — L5 — note-1 — the lane is handed it with its next step" });
      });
      const shot = async (name: string): Promise<void> => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
        if (SHOTS === undefined) return;
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: join(SHOTS, `${name}-${width}-${theme}.png`), animations: "disabled" });
      };
      const box = l5.getByTestId("lanes-tell-text");
      await box.fill(WORDS);
      await shot("1-writing");
      await l5.getByTestId("lanes-tell-send").click();
      await expect(l5.getByTestId("lanes-tell-said")).toHaveText("Sent to L5.");
      await expect(l5.getByTestId("lanes-note-stands")).toHaveText("L5 reads it when its current step ends. Its PR won't merge on its own before then.", { timeout: 15_000 });
      await shot("2-waiting");
      now.lane = lane({ notes: [note({ state: "read", read_at: "2026-12-10T10:09:00Z" })] });
      await expect(l5.getByTestId("lanes-note-stands")).toContainText("has not reported back yet. Its PR won't merge on its own until it does.", { timeout: 15_000 });
      await shot("3-read");
      late = true;
      await box.fill("One more: name the ticket.");
      await l5.getByTestId("lanes-tell-send").click();
      await expect(l5.getByTestId("lanes-tell-said")).toHaveText("Not sent: PR #61 had already merged, so L5 can no longer act on it.");
      await expect(l5.getByTestId("lanes-tell-status")).toHaveText("This lane has finished, so it can't read a note.", { timeout: 15_000 });
      await expect(box).toHaveValue("One more: name the ticket.");
      await shot("4-too-late");
    });
  }
}

test("a Loomwright that can't pass a note to a working lane keeps Send off and says why", async () => {
  const { notes: _none, ...old } = lane({ tell: "working" });
  for (const theme of ["light", "dark"] as const) {
    const { page, l5 } = await open(1180, theme, { lane: old }, () => ({ status: 500, body: {} }));
    await expect(l5.getByTestId("lanes-tell-status")).toHaveText("You can write to it once it pauses. This Loomwright can't pass a note to a working lane, so its PR may merge first.");
    await expect(l5.getByTestId("lanes-notes")).toHaveCount(0);
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, `5-older-loomwright-1180-${theme}.png`), animations: "disabled" });
    await app?.close();
    await fixture?.close();
  }
});
