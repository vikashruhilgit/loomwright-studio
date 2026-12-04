// @vitest-environment jsdom
// lc-6: the Automate runs tab: every /automate run, newest first, a page at a time; a run opens to its items with
// their check-off or reason, the live item, their PRs (opened only through the bridge) and the job each stamp records.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoomwrightAutomateRun, LoomwrightAutomateRunsResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { AUTOMATE_RUNS_PAGE, AutomateRunsTab } from "./AutomateRunsTab";
import { workspace } from "./test-fixtures";

const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;

const DONE: LoomwrightAutomateRun = {
  kind: "run",
  run_id: "automate-2026-12-03-162227",
  title: "backlog the cockpit",
  status: "done",
  pause_reason: null,
  source: { kind: "backlog", value: ".supervisor/requirements/lw-cockpit/_BACKLOG.md" },
  parallel: 2,
  items: [
    { path: ".supervisor/requirements/lw-cockpit/lc-1.md", check: "done", reason: null, current: false, current_status: null, branch: null, prs: [{ url: PR(348), number: 348, kind: "item" }, { url: PR(351), number: 351, kind: "wave" }], brief: ".supervisor/jobs/done/lc-1.md" },
    { path: ".supervisor/requirements/lw-cockpit/lc-2.md", check: "done", reason: null, current: false, current_status: null, branch: null, prs: [], brief: null },
  ],
  checked: 2,
  first_at: "2026-12-03T10:52:27Z",
  last_at: "2026-12-04T04:19:47Z",
};

const PAUSED: LoomwrightAutomateRun = {
  kind: "run",
  run_id: "automate-2026-11-30-080000",
  title: "folder work",
  status: "paused",
  pause_reason: "awaiting_merge",
  source: { kind: "folder", value: ".supervisor/requirements/work" },
  parallel: null,
  items: [
    { path: "work/01-skip.md", check: "skipped", reason: "moved to a separate session", current: false, current_status: null, branch: null, prs: [], brief: null },
    { path: "work/03-live.md", check: "open", reason: null, current: true, current_status: "awaiting_merge", branch: "feature/03-live", prs: [{ url: PR(31), number: 31, kind: "item" }], brief: null },
  ],
  checked: 1,
  first_at: "2026-11-30T08:00:00Z",
  last_at: "2026-11-30T09:15:00Z",
};

const PROBLEM: LoomwrightAutomateRun = { kind: "problem", run_id: "automate-2026-11-01-000000", error: "run_file_too_large", message: "this run file is larger than 1048576 bytes" };

function page(runs: readonly LoomwrightAutomateRun[], over: Partial<LoomwrightAutomateRunsResponse> = {}): LoomwrightAutomateRunsResponse {
  return { workspace_id: 5, total: runs.length, offset: 0, limit: AUTOMATE_RUNS_PAGE, runs, ...over };
}

function mount(answer: (offset: number) => LoomwrightAutomateRunsResponse, args: Record<string, string> = {}) {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/automate-runs", (req) => ok(answer(Number(req.query?.offset ?? "0"))));
  const openExternal = vi.fn(async () => true);
  const api = { ...fake.bridge, openExternal };
  render(<AutomateRunsTab api={api} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={args} pollMs={10} />);
  return { fake, openExternal };
}

afterEach(() => {
  cleanup();
});

describe("AutomateRunsTab", () => {
  it("lists each run newest first with its status, facts and a problem row for a file it can't show; runs start closed", async () => {
    mount(() => page([DONE, PAUSED, PROBLEM]));
    const runs = await screen.findAllByTestId("loomwright-automate-run");
    expect(runs.map((r) => [r.getAttribute("data-run"), r.getAttribute("data-status")])).toEqual([
      ["automate-2026-12-03-162227", "done"],
      ["automate-2026-11-30-080000", "paused"],
    ]);
    expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toBe("3 runs · showing 1 to 3, newest first");
    expect(within(runs[0] as HTMLElement).getByTestId("loomwright-automate-facts").textContent).toContain("From backlog .supervisor/requirements/lw-cockpit/_BACKLOG.md · 2 lanes at once · 2 of 2 items checked off");
    expect(within(runs[1] as HTMLElement).getByText("Paused: awaiting_merge")).toBeTruthy();
    expect(screen.getByTestId("loomwright-automate-problem").textContent).toContain("Can't be shown: this run file is larger than 1048576 bytes");
    expect(screen.queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
  });

  it("opens a run to its items: check-off or reason, the live item, PRs and the job its stamp records, never a guess", async () => {
    const { openExternal } = mount(() => page([DONE, PAUSED]));
    const [done, paused] = await screen.findAllByTestId("loomwright-automate-run");
    fireEvent.click(within(done as HTMLElement).getByRole("button", { expanded: false }));
    const items = within(done as HTMLElement).getAllByTestId("loomwright-automate-item");
    expect(within(items[0] as HTMLElement).getAllByTestId("loomwright-automate-pr").map((b) => b.textContent)).toEqual(["PR #348", "Wave PR #351"]);
    expect(items.map((i) => within(i).getByTestId("loomwright-automate-brief").textContent)).toEqual(["Job: .supervisor/jobs/done/lc-1.md", "No job recorded"]);
    fireEvent.click(within(items[0] as HTMLElement).getByText("Wave PR #351"));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(PR(351)));

    fireEvent.click(within(paused as HTMLElement).getByRole("button", { expanded: false }));
    const live = within(paused as HTMLElement).getAllByTestId("loomwright-automate-item");
    expect(live[0]?.textContent).toContain("Skipped: moved to a separate session");
    expect(live[1]?.getAttribute("data-current")).toBe("true");
    expect(within(live[1] as HTMLElement).getByTestId("loomwright-automate-current").textContent).toBe("Now: awaiting_merge on feature/03-live");
    // The word "job" is only ever the brief line: outside those lines, nothing on the tab says it.
    const root = screen.getByTestId("loomwright-automate-runs").cloneNode(true) as HTMLElement;
    for (const brief of root.querySelectorAll('[data-testid="loomwright-automate-brief"]')) brief.remove();
    expect(root.textContent).not.toMatch(/job/i);
  });

  it("opens the run a deep link's ?run= names", async () => {
    mount(() => page([DONE, PAUSED]), { run: "automate-2026-11-30-080000" });
    const [done, paused] = await screen.findAllByTestId("loomwright-automate-run");
    expect(within(done as HTMLElement).queryAllByTestId("loomwright-automate-item")).toHaveLength(0);
    expect(within(paused as HTMLElement).getAllByTestId("loomwright-automate-item")).toHaveLength(2);
  });

  it("pages to older and newer runs by offset", async () => {
    const { fake } = mount((offset) => page(offset === 0 ? [DONE] : [PAUSED], { total: AUTOMATE_RUNS_PAGE + 1, offset }));
    await screen.findByText("automate-2026-12-03-162227", { exact: false });
    expect(screen.queryByTestId("loomwright-automate-newer")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-older"));
    await screen.findByText("automate-2026-11-30-080000", { exact: false });
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/automate-runs").map((r) => r.req.query?.offset)).toContain(String(AUTOMATE_RUNS_PAGE));
    expect(screen.queryByTestId("loomwright-automate-older")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-automate-newer"));
    await screen.findByText("automate-2026-12-03-162227", { exact: false });
  });

  it("says when there are no runs, and why when the read is refused", async () => {
    mount(() => page([]));
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toBe("No /automate run has run in this workspace yet."));
    cleanup();
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ({ ok: false, status: 409, body: { error: "workspace_unavailable", message: "/x reads missing" } }));
    render(<AutomateRunsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-automate-runs-state").textContent).toContain("The runs can't be read"));
  });
});
