// @vitest-environment jsdom
// The Loomwright overview (lc-3, AC1, AC3 and AC11) on the screen, against a scripted bridge (`fake-bridge.ts`)
// answering lc-2's routes: one row per saved workspace with its facts, the sort, a failed report's reason (never a
// 0), a workspace whose Loomwright does not resolve, each signal's explain line and link, the per-row and "Refresh all"
// refreshes (`POST …/refresh`) with a running report read again, and untrusted text rendered as text only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoomwrightOverviewResponse, LoomwrightWorkspaceOverview } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { IDLE_POLL_MS } from "./cockpit-api";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { report, row, signal } from "./test-fixtures";

beforeEach(() => {
  window.location.hash = "#/loomwright";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

function kernel(rows: () => readonly LoomwrightWorkspaceOverview[]): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /loomwright/overview", () => ok<LoomwrightOverviewResponse>({ workspaces: rows() }));
  fake.route("GET /loomwright/workspaces/:id/lanes", (req) => ok({ workspace_id: Number(req.params?.id), runs: [] }));
  fake.route("POST /loomwright/workspaces/:id/refresh", (req) => ok({ workspace_id: Number(req.params?.id), started: ["backlog"], joined: [], skipped: [] }));
  return fake;
}

async function open(fake: FakeBridge): Promise<HTMLElement[]> {
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
  return screen.findAllByTestId("loomwright-row");
}

describe("the overview", () => {
  it("shows one row per saved workspace with its name, repo, Loomwright version, refresh time and age, running now, readiness and attention", async () => {
    const fake = kernel(() => [
      row(1, { running: { loomwright: { state: "live", run_ids: ["automate-9", "automate-9-L2"] }, sessions: [{ id: 4, agent: "wright", status: "running" }] } }),
      row(2, { repo: null, path: "/Users/owner/code/other", signals: [signal("a", { severity: "info" })] }),
    ]);
    const rows = await open(fake);
    expect(rows).toHaveLength(2);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByRole("heading", { level: 2 }).textContent).toBe("owner/repo-1");
    expect(first.getByRole("link", { name: "owner/repo-1" }).getAttribute("href")).toBe("#/loomwright/1/requirements");
    // D131: the repo is the heading, so the path line is the folder alone.
    expect(first.getByTestId("loomwright-path").textContent).toBe("/Users/owner/code/repo-1");
    expect(first.getByTestId("loomwright-version").textContent).toBe("Loomwright 18.3.0");
    expect(first.getByTestId("loomwright-refreshed").textContent).toMatch(/^Refreshed \d\d:\d\d, 3 Dec \(5 min ago\)$/);
    // D131: what runs leads the card: the run links to its page, the lane to its block, the session is a line.
    const now = within(first.getByTestId("loomwright-running"));
    expect(now.getByRole("link", { name: "automate-9" }).getAttribute("href")).toBe("#/loomwright/1/runs?run=automate-9");
    // An id with no stamp is its own title, so it is not repeated beside the link.
    expect(now.getByTestId("loomwright-running-run").textContent).toBe("automate-9");
    expect(now.getByRole("link", { name: "L2" }).getAttribute("href")).toBe("#/loomwright/1/lanes?run=automate-9&lane=L2");
    expect(now.getByTestId("loomwright-running-session").textContent).toBe("Session 4 (wright, running)");
    expect(first.getByTestId("loomwright-readiness").textContent).toBe("5 of 8 ready");
    expect(first.getByTestId("loomwright-attention").textContent).toBe("No signals");
    const second = within(rows[1] as HTMLElement);
    expect(second.getByRole("heading", { level: 2 }).textContent).toBe("other");
    expect(second.getByTestId("loomwright-path").textContent).toBe("/Users/owner/code/other · no GitHub remote");
    expect(second.getByTestId("loomwright-attention").textContent).toBe("1 info");
  });

  it("sorts blocked rows first, then attention, then the rest", async () => {
    const fake = kernel(() => [row(1), row(2, { signals: [signal("a", { severity: "attention" })] }), row(3, { signals: [signal("b", { severity: "blocked" })] })]);
    const rows = await open(fake);
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual(["3", "2", "1"]);
    expect(within(rows[0] as HTMLElement).getByTestId("loomwright-attention").textContent).toBe("1 blocked");
  });

  it("a failed report shows its reason and no 0; a missing report says it has no result", async () => {
    const fake = kernel(() => [
      row(1, {
        reports: [report("backlog", { status: "failed", reason: "exit 1: backlog: no .supervisor/requirements/ under the root", has_result: false, age_seconds: 60 }), report("janitor", { status: null, has_result: false, finished_at: null, age_seconds: null })],
      }),
    ]);
    const [only] = await open(fake);
    const backlog = within(only as HTMLElement)
      .getAllByTestId("loomwright-report")
      .find((el) => el.getAttribute("data-report") === "backlog") as HTMLElement;
    // D131: the line opens with the report's plain name.
    expect(backlog.textContent).toBe("Backlog failed: exit 1: backlog: no .supervisor/requirements/ under the root");
    expect(backlog.getAttribute("data-kind")).toBe("failed");
    expect(backlog.textContent).not.toMatch(/\b0\b/);
    const janitor = within(only as HTMLElement)
      .getAllByTestId("loomwright-report")
      .find((el) => el.getAttribute("data-report") === "janitor") as HTMLElement;
    expect(janitor.textContent).toBe("Janitor: no result yet");
    // The tooltip is the kernel name and the full line.
    expect(janitor.getAttribute("title")).toBe("janitor: no result yet");
    expect(backlog.getAttribute("title")).toBe("backlog failed: exit 1: backlog: no .supervisor/requirements/ under the root");
    // A failed report opens the fold by itself.
    expect(within(only as HTMLElement).getByTestId("loomwright-reports").hasAttribute("open")).toBe(true);
  });

  it("a failed report that keeps an earlier good result is labelled stale with the failed refresh's age", async () => {
    const fake = kernel(() => [row(1, { reports: [report("backlog", { status: "failed", reason: "exit 1", has_result: true, stale: true, age_seconds: 7200 })] })]);
    const [only] = await open(fake);
    const backlog = within(only as HTMLElement)
      .getAllByTestId("loomwright-report")
      .find((el) => el.getAttribute("data-report") === "backlog") as HTMLElement;
    expect(backlog.textContent).toBe("Backlog failed: exit 1 (stale: the last refresh failed 2 h ago; an earlier good result is kept)");
    expect(backlog.getAttribute("data-kind")).toBe("failed");
  });

  it("a workspace whose Loomwright does not resolve shows the reason, never a count", async () => {
    const fake = kernel(() => [row(1, { loomwright: { error: "loomwright_unavailable", message: "no Loomwright install resolves for this folder" }, reports: [], signals: [] })]);
    const [only] = await open(fake);
    const r = within(only as HTMLElement);
    expect(r.getByTestId("loomwright-version").textContent).toBe("no Loomwright install resolves for this folder");
    // D131: the reason shows once, in the status line; no signal count stands beside it, and nothing reads 0.
    expect(r.queryByTestId("loomwright-attention")).toBeNull();
    expect((only as HTMLElement).textContent).not.toMatch(/\b0\b/);
  });

  it("each signal carries its explain line (none when null) and a link to the action in resolve, built by actionLink", async () => {
    const fake = kernel(() => [
      row(1, {
        signals: [
          signal("janitor-actionable"),
          signal("backlog-follow-up", { report: "backlog", explain: null, resolve: { command: "backlog", args: ["--state", "follow_up"] } }),
        ],
      }),
    ]);
    const [only] = await open(fake);
    const hits = within(only as HTMLElement).getAllByTestId("loomwright-signal");
    expect(within(hits[0] as HTMLElement).getByTestId("loomwright-explain").textContent).toBe("Janitor lists leftovers it can clear.");
    expect(within(hits[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("#/loomwright/1/actions?action=janitor-act");
    expect(within(hits[1] as HTMLElement).queryByTestId("loomwright-explain")).toBeNull();
    expect(within(hits[1] as HTMLElement).getByRole("link", { name: "Open backlog" }).getAttribute("href")).toBe("#/loomwright/1/actions?action=backlog&args=--state%20follow_up");
  });

  it("Refresh sends POST …/refresh for its row, Refresh all for each row, and a running report is read again until it ends", async () => {
    let running = true;
    const fake = kernel(() => [row(1, { reports: [report("backlog", { running })] }), row(2)]);
    const rows = await open(fake);
    await act(async () => {
      fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Refresh owner/repo-2" }));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/refresh").map((r) => r.req.params)).toEqual([{ id: 2 }]));
    await act(async () => {
      fireEvent.click(screen.getByTestId("loomwright-refresh-all"));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/refresh").map((r) => r.req.params)).toEqual([{ id: 2 }, { id: 1 }, { id: 2 }]));
    expect(within(rows[0] as HTMLElement).getByTestId("loomwright-refreshed").textContent).toContain("reports running");
    const reads = fake.requestsTo("GET /loomwright/overview").length;
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/overview").length).toBeGreaterThan(reads + 1));
    running = false;
    await waitFor(() => expect(screen.getAllByTestId("loomwright-refreshed")[0]?.textContent).not.toContain("reports running"));
    const settled = fake.requestsTo("GET /loomwright/overview").length;
    await new Promise((r) => setTimeout(r, 60));
    expect(fake.requestsTo("GET /loomwright/overview").length).toBe(settled);
  });

  it("Catch up posts for a Loomwright past the pin, and a pinned Loomwright shows no button", async () => {
    const pending = [{ kind: "report" as const, name: "janitor", script: "scripts/janitor-report.sh", reason: "same bytes as Loomwright 18.7.1" }];
    const withheld = [{ kind: "report" as const, name: "backlog", script: "scripts/automate-helpers.sh", reason: "its script differs" }];
    const catchUp = { plugin_version: "18.11.0", from_version: "18.7.1" as const, pending, withheld, effects: "unread" as const };
    const fake = kernel(() => [row(1, { loomwright: { plugin_version: "18.11.0" }, catch_up: catchUp }), row(2, { loomwright: { plugin_version: "18.11.0" }, catch_up: catchUp }), row(3)]);
    fake.route("POST /loomwright/workspaces/:id/catch-up", (req) =>
      ok({
        workspace_id: Number(req.params?.id),
        plugin_version: "18.11.0",
        from_version: "18.7.1",
        adopted: pending,
        withheld,
        effects: "unread",
        projects: [{ workspace_id: 1, started: ["janitor"], refresh_error: null, readiness_started: true }],
      }),
    );
    const rows = await open(fake);
    // D130: it re-runs reports on the installed version and installs nothing, so it never reads like an update, and it
    // is not the row's primary action.
    const button = within(rows[0] as HTMLElement).getByTestId("loomwright-catch-up");
    expect(button.textContent).toBe("Refresh reports on 18.11.0");
    expect(button.getAttribute("data-variant")).toBe("secondary");
    expect(button.getAttribute("title")).toContain("It installs nothing.");
    // The explanation is not hover-only: the button is described by it, so a screen reader reads it on focus.
    const why = document.getElementById(button.getAttribute("aria-describedby") ?? "");
    expect(why?.textContent).toContain("It installs nothing.");
    expect(screen.getAllByTestId("loomwright-catch-up-note")).toHaveLength(1);
    expect(within(rows[1] as HTMLElement).queryByTestId("loomwright-catch-up-note")).toBeNull();
    expect(within(rows[2] as HTMLElement).queryByTestId("loomwright-catch-up")).toBeNull();
    await act(async () => {
      fireEvent.click(within(rows[0] as HTMLElement).getByTestId("loomwright-catch-up"));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/catch-up").map((r) => r.req.params)).toEqual([{ id: 1 }]));
    expect(screen.getByTestId("loomwright-notice").className).toContain("loomwright-note");
    expect(screen.getByTestId("loomwright-notice").textContent).toContain("Caught up janitor.");
    expect(screen.getByTestId("loomwright-notice").textContent).toContain("Left out: backlog (scripts/automate-helpers.sh).");
  });

  it("D141: Loomwright's kept-for-later follow-ups read as a signal, not as needing the owner; only undecided drafts do", async () => {
    // The two backlog signals as vikashruhilgit/loomwright#1240 declares them (`docs/cockpit.json`), relayed unchanged.
    const keptForLater = signal("backlog-follow-up", {
      report: "backlog",
      severity: "info",
      source: "contract",
      explain: "Review findings are kept for later as follow-up drafts. Nothing waits on you: /backlog --state follow_up lists them; bundle the ones you want into one work item with followup-bundle, or drop the rest.",
      resolve: { command: "backlog", args: ["--state", "follow_up"] },
    });
    const undecided = signal("backlog-undecided-drafts", {
      report: "backlog",
      source: "contract",
      explain: "Some review findings still need your call: /backlog --state proposed lists them (the --dismissed- drafts). Keep each for later or drop it with dismissed-decide.",
      resolve: { command: "backlog", args: ["--state", "proposed"] },
    });
    const fake = kernel(() => [row(1, { reports: [report("backlog")], signals: [keptForLater] }), row(2, { reports: [report("backlog")], signals: [keptForLater, undecided] })]);
    const rows = await open(fake);
    // Only kept-for-later drafts: the section is "Signals", never "Needs you", and the row sorts after one that needs the owner.
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual(["2", "1"]);
    const quiet = within(rows[1] as HTMLElement);
    expect(quiet.getByRole("heading", { level: 3 }).textContent).toBe("Signals");
    expect(quiet.getByTestId("loomwright-attention").textContent).toBe("1 info");
    expect(quiet.getByTestId("loomwright-explain").textContent).not.toMatch(/waiting for a decision/);
    // Undecided drafts are what needs the owner.
    const busy = within(rows[0] as HTMLElement);
    expect(busy.getByRole("heading", { level: 3 }).textContent).toBe("Needs you");
    expect(busy.getByTestId("loomwright-attention").textContent).toBe("1 attention · 1 info");
    const lines = busy.getAllByTestId("loomwright-signal");
    expect(lines.map((l) => `${l.getAttribute("data-signal")}=${l.getAttribute("data-severity")}`)).toEqual(["backlog-follow-up=info", "backlog-undecided-drafts=attention"]);
  });

  it("D131: the card leads with what needs the owner, says a quiet workspace is quiet, and folds every report", async () => {
    const fake = kernel(() => [
      row(1, {
        reports: [report("backlog"), report("janitor"), report("automation-profile.get")],
        signals: [signal("b1", { report: "backlog", severity: "blocked", explain: "A lane is stuck." }), signal("b2", { report: "backlog" })],
      }),
      row(2, { running: { loomwright: { state: "parked", run_ids: [] }, sessions: [] } }),
    ]);
    const rows = await open(fake);
    const busy = within(rows[0] as HTMLElement);
    expect(busy.getByRole("heading", { level: 3 }).textContent).toBe("Needs you");
    expect(busy.getByTestId("loomwright-attention").textContent).toBe("1 blocked · 1 attention");
    const marks = busy.getAllByRole("img", { name: /blocked|attention/ });
    expect(marks.map((m) => m.getAttribute("aria-label"))).toEqual(["blocked", "attention"]);
    // Nothing runs on it: the status line says so, and no Running now panel shows.
    expect(busy.getByTestId("loomwright-running").textContent).toBe("Nothing running");
    // The fold is closed, counts what it holds, and keeps each report findable under its plain name.
    const fold = busy.getByTestId("loomwright-reports");
    expect(fold.hasAttribute("open")).toBe(false);
    expect(busy.getByTestId("loomwright-reports-summary").textContent).toBe("3 · 1 with signals · 2 found nothing");
    const quiet = within(fold)
      .getAllByTestId("loomwright-report")
      .find((el) => el.getAttribute("data-report") === "automation-profile.get") as HTMLElement;
    expect(quiet.textContent).toBe("Automation profile");
    expect(quiet.getAttribute("title")).toBe("automation-profile.get: 0 signals, 5 min ago");
    // The parked workspace links to its Queue, and has no signals to show.
    const parked = within(rows[1] as HTMLElement);
    expect(parked.getByRole("link", { name: "A run is parked" }).getAttribute("href")).toBe("#/loomwright/2/queue");
    expect(parked.getByTestId("loomwright-attention").textContent).toBe("No signals");
    expect(parked.queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("D131: a stale report that still carries signals counts \"with signals\" in the fold's summary, and opens the fold", async () => {
    const fake = kernel(() => [row(1, { reports: [report("backlog", { stale: true, status: "failed", reason: "exit 1", has_result: true }), report("janitor", { stale: true })], signals: [signal("j1")] })]);
    const [only] = await open(fake);
    const card = within(only as HTMLElement);
    expect(card.getByTestId("loomwright-reports-summary").textContent).toBe("2 · 1 with signals · 1 failed or stale");
    expect(card.getByTestId("loomwright-reports").hasAttribute("open")).toBe(true);
  });

  it("D131: a session still starting counts as running: the card shows it, never \"Nothing running\"", async () => {
    const fake = kernel(() => [row(1, { running: { loomwright: { state: "idle", run_ids: [] }, sessions: [{ id: 7, agent: "wright", status: "starting" }] } })]);
    const [only] = await open(fake);
    const card = within(only as HTMLElement);
    expect(card.getByTestId("loomwright-running-session").textContent).toBe("Session 7 (wright, starting)");
    expect(card.queryByText("Nothing running")).toBeNull();
  });

  it("says the kernel runs no cockpit when the overview answers 503 cockpit_unavailable", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/overview", () => ({ ok: false, status: 503, body: { error: "cockpit_unavailable", message: "no engine" } }));
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    expect((await screen.findByText("This kernel runs no Loomwright cockpit, so there is nothing to show.")).getAttribute("data-testid")).toBe("loomwright-overview-state");
  });

  it("with no saved workspace, links straight to Settings → Workspaces", async () => {
    const fake = kernel(() => []);
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    const save = await screen.findByTestId("loomwright-overview-save");
    expect(screen.getByTestId("loomwright-overview-state").textContent).toBe("No saved workspaces yet. Save one in Settings → Workspaces");
    expect(save.getAttribute("href")).toBe("#/settings/workspaces");
  });
});

describe("untrusted text", () => {
  it("a reason holding markup and a URL renders as text: no img element, no link built from it", async () => {
    const evil = '<img src=x onerror="alert(1)"> see https://evil.example/x';
    const fake = kernel(() => [
      row(1, {
        repo: '<b>o/r</b>',
        reports: [report("backlog", { status: "failed", reason: evil, has_result: false })],
        signals: [signal("s", { explain: evil })],
        running: { loomwright: { error: "run_state_unreadable", message: evil }, sessions: [] },
      }),
      row(2, { loomwright: { error: "workspace_unavailable", message: evil }, reports: [], signals: [] }),
    ]);
    const rows = await open(fake);
    expect(rows).toHaveLength(2);
    const el = screen.getByTestId("loomwright-overview");
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("b")).toBeNull();
    for (const r of rows) expect(r.textContent).toContain(evil);
    expect(within(rows[1] as HTMLElement).getByTestId("loomwright-version").textContent).toBe(evil);
    const hrefs = [...el.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.every((h) => h.startsWith("#/loomwright/"))).toBe(true);
    expect(hrefs.some((h) => h.includes("evil"))).toBe(false);
  });
});

// 2026-12-23 (owner): a running parallel run's card links to its Lanes tab, opened on the working lanes; a workspace
// with a running run leads the list.
describe("the overview's running runs (2026-12-23)", () => {
  const live = (ids: readonly string[]) => ({ loomwright: { state: "live" as const, run_ids: ids }, sessions: [] });
  const lanesOf = (fake: FakeBridge, runs: readonly { readonly parent_run_id: string; readonly settled: boolean; readonly questions?: number }[]) =>
    fake.route("GET /loomwright/workspaces/:id/lanes", (req) =>
      ok({
        workspace_id: Number(req.params?.id),
        runs: runs.map((r, i) => ({ lane_run: i + 1, parent_run_id: r.parent_run_id, coordinator_session: 1, agent: "lw-manager", settled: r.settled, coordinator_tokens: 0, lane_tokens: 0, lanes: [{ lane: "L1", item: null, state: "running", reason: null, pr: null, questions: r.questions ?? 0, counted_tokens: 0, partial: false }], questions: [], read_error: null, not_cli_login: [], last_stop: null })),
      }),
    );

  it("a workspace with a running run is listed first, ahead of one with signals", async () => {
    const fake = kernel(() => [row(1, { signals: [signal("s", { severity: "blocked" })] }), row(2), row(3, { running: live(["automate-2026-12-17-202218"]) })]);
    const rows = await open(fake);
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual(["3", "1", "2"]);
  });

  it("a running parallel run has a Lanes link to its Lanes tab, focused on the working lanes; a sequential run has none", async () => {
    const fake = kernel(() => [row(1, { running: live(["automate-2026-12-17-202218", "automate-2026-12-18-101010"]) })]);
    lanesOf(fake, [
      { parent_run_id: "automate-2026-12-17-202218", settled: false, questions: 1 },
      { parent_run_id: "automate-2026-12-01-000000", settled: true },
    ]);
    await open(fake);
    const link = await screen.findByTestId("loomwright-running-lanes-link");
    expect(link.getAttribute("href")).toBe("#/loomwright/1/lanes?run=automate-2026-12-17-202218&focus=working");
    expect(link.textContent).toBe("Lanes · a question waits");
    // One link: the second run is not a parallel run the kernel lists.
    expect(screen.getAllByTestId("loomwright-running-lanes-link")).toHaveLength(1);
    const runs = screen.getAllByTestId("loomwright-running-run");
    expect(within(runs[0] as HTMLElement).queryByTestId("loomwright-running-lanes-link")).not.toBeNull();
    expect(within(runs[1] as HTMLElement).queryByTestId("loomwright-running-lanes-link")).toBeNull();
  });

  it("until the lanes are read, a small loader named for a screen reader stands in the link's place, then the link", async () => {
    const fake = kernel(() => [row(1, { running: live(["automate-2026-12-17-202218"]) })]);
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const run = { lane_run: 1, parent_run_id: "automate-2026-12-17-202218", coordinator_session: 1, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null };
    fake.route("GET /loomwright/workspaces/:id/lanes", async () => {
      await held;
      return ok({ workspace_id: 1, runs: [run] });
    });
    await open(fake);
    const reading = screen.getByTestId("loomwright-running-lanes-reading");
    expect(within(reading).getByRole("status").textContent).toBe("Reading lanes…");
    expect(reading.querySelectorAll(".ld")).toHaveLength(1);
    expect(screen.queryByTestId("loomwright-running-lanes-link")).toBeNull();
    answer();
    await screen.findByTestId("loomwright-running-lanes-link");
    expect(screen.queryByTestId("loomwright-running-lanes-reading")).toBeNull();
  });

  it("a failed first read says so, with no loader; the next good read brings the link, and a later failure keeps it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fake = kernel(() => [row(1, { running: live(["automate-2026-12-17-202218"]) })]);
    const refuse = (): void => void fake.route("GET /loomwright/workspaces/:id/lanes", () => ({ ok: false, status: 500, error: "read_failed", message: "no" }) as never);
    refuse();
    await open(fake);
    expect((await screen.findByTestId("loomwright-running-lanes-failed")).textContent).toBe("Lanes can't be read");
    expect(screen.queryByTestId("loomwright-running-lanes-reading")).toBeNull();
    lanesOf(fake, [{ parent_run_id: "automate-2026-12-17-202218", settled: false }]);
    await screen.findByTestId("loomwright-running-lanes-link");
    expect(screen.queryByTestId("loomwright-running-lanes-failed")).toBeNull();
    refuse();
    const reads = fake.requestsTo("GET /loomwright/workspaces/:id/lanes").length;
    // A good read is read again on the slow timer.
    await act(() => vi.advanceTimersByTimeAsync(IDLE_POLL_MS));
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes").length).toBeGreaterThan(reads);
    expect(screen.queryByTestId("loomwright-running-lanes-link")).not.toBeNull();
    expect(screen.queryByTestId("loomwright-running-lanes-failed")).toBeNull();
  });

  it("a sequential run: once the lanes are read the loader ends and the place stays empty", async () => {
    const fake = kernel(() => [row(1, { running: live(["automate-2026-12-18-101010"]) })]);
    lanesOf(fake, []);
    await open(fake);
    await waitFor(() => expect(screen.queryByTestId("loomwright-running-lanes-reading")).toBeNull());
    expect(screen.queryByTestId("loomwright-running-lanes-link")).toBeNull();
    expect(screen.queryByTestId("loomwright-running-lanes-failed")).toBeNull();
    expect(screen.getByTestId("loomwright-running-run").textContent).not.toMatch(/lanes/i);
  });
});
