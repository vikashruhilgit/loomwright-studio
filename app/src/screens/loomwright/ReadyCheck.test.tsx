// @vitest-environment jsdom
// D61: the project's Ready check above the tabs: its rows as the kernel sends them, the link to the tab that has a
// row's fix, Check again as the owner's POST only, and the hint beside Start that never blocks it.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadyCheckResponse, ReadyCheckRow } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { IDLE_POLL_MS } from "./cockpit-api";
import { ReadyHint } from "./PageStart";
import { ReadyCheck, readySummary } from "./ReadyCheck";

afterEach(cleanup);

const OK_ROWS: readonly ReadyCheckRow[] = [
  { id: "base_branch", state: "ok", text: "Base branch main: .supervisor/config.json pins none, so main is used.", fix_tab: null },
  { id: "checkout_branch", state: "ok", text: "This checkout is on main.", fix_tab: null },
  { id: "github", state: "ok", text: "Local main matches GitHub's.", fix_tab: null },
  { id: "runs", state: "ok", text: "No run is open.", fix_tab: null },
  { id: "lanes", state: "ok", text: "No parallel run is still out.", fix_tab: null },
];

const answer = (rows: readonly ReadyCheckRow[] = OK_ROWS, extra: Partial<ReadyCheckResponse> = {}): ReadyCheckResponse => ({
  workspace_id: 3,
  base_branch: "main",
  base_source: "default",
  rows,
  remote: { checked_at: "2026-12-08T09:00:00.000Z", commit: "a".repeat(40), reason: null },
  remote_running: false,
  attention: rows.filter((r) => r.state !== "ok").length,
  ...extra,
});

const WARN_ROWS: readonly ReadyCheckRow[] = OK_ROWS.map((r) =>
  r.id === "runs"
    ? { id: "runs", state: "warn", text: "1 run is not marked done: automate-2026-10-15-163325-L5 (paused). A new run may resume it first.", fix_tab: "queue" }
    : r.id === "github"
      ? { id: "github", state: "warn", text: "Local main is 93 commits behind GitHub's.", fix_tab: null }
      : r,
);

describe("readySummary", () => {
  it("reads ready, or how many rows to check", () => {
    expect(readySummary({ attention: 0, remote_running: false })).toBe("Ready to run.");
    expect(readySummary({ attention: 0, remote_running: true })).toBe("Ready to run (asking GitHub…).");
    expect(readySummary({ attention: 1, remote_running: false })).toBe("1 thing to check before a run.");
    expect(readySummary({ attention: 2, remote_running: false })).toBe("2 things to check before a run.");
  });
});

describe("ReadyCheck", () => {
  it("is closed when every row reads ok", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok(answer()));
    render(<ReadyCheck api={fake.bridge} workspace={3} pollMs={10_000} />);
    const panel = await screen.findByTestId("loomwright-ready");
    expect(panel.hasAttribute("open")).toBe(false);
    expect(screen.getByTestId("loomwright-ready-summary").textContent).toBe("Ready to run.");
    expect(screen.getAllByTestId("loomwright-ready-row")).toHaveLength(5);
  });

  it("opens on a row to check, shows its text as given and links the run row to Queue", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok(answer(WARN_ROWS)));
    render(<ReadyCheck api={fake.bridge} workspace={3} pollMs={10_000} />);
    const panel = await screen.findByTestId("loomwright-ready");
    expect(panel.hasAttribute("open")).toBe(true);
    expect(screen.getByTestId("loomwright-ready-summary").textContent).toBe("2 things to check before a run.");
    const runs = screen.getAllByTestId("loomwright-ready-row").find((r) => r.getAttribute("data-id") === "runs");
    expect(runs?.getAttribute("data-state")).toBe("warn");
    expect(runs?.textContent).toContain("automate-2026-10-15-163325-L5 (paused)");
    const fixes = screen.getAllByTestId("loomwright-ready-fix");
    expect(fixes).toHaveLength(1);
    expect(fixes[0]?.getAttribute("href")).toBe("#/loomwright/3/queue");
    expect(fixes[0]?.textContent).toBe("Open Queue");
  });

  it("Check again sends the owner's POST once, then reads again; it writes nothing else", async () => {
    const fake = fakeBridge();
    let rows = WARN_ROWS;
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok(answer(rows)));
    fake.route("POST /loomwright/workspaces/:id/ready-check", () => {
      rows = OK_ROWS;
      return ok(answer(rows));
    });
    render(<ReadyCheck api={fake.bridge} workspace={3} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-ready-recheck"));
    await waitFor(() => expect(screen.getByTestId("loomwright-ready-summary").textContent).toBe("Ready to run."));
    expect(fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path}`)).toEqual(["POST /loomwright/workspaces/:id/ready-check"]);
  });

  it("reads again while GitHub is being asked", async () => {
    const fake = fakeBridge();
    let reads = 0;
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => {
      reads += 1;
      return ok(reads === 1 ? answer(OK_ROWS, { remote: null, remote_running: true }) : answer());
    });
    render(<ReadyCheck api={fake.bridge} workspace={3} pollMs={5} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-ready-remote").textContent).toContain("GitHub read at"));
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  it("says why when the check can't be read", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => ({ ok: false as const, status: 409, body: { error: "workspace_unavailable", message: "/x reads missing" } }));
    render(<ReadyCheck api={fake.bridge} workspace={3} pollMs={10_000} />);
    expect((await screen.findByTestId("loomwright-ready")).textContent).toMatch(/^Ready check: /);
  });
});

describe("ReadyHint", () => {
  it("is one line beside Start when rows need a look, and nothing when the check reads clean", async () => {
    const fake = fakeBridge();
    let rows = WARN_ROWS;
    fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok(answer(rows)));
    const { unmount } = render(<ReadyHint api={fake.bridge} workspace={3} />);
    expect((await screen.findByTestId("loomwright-start-ready")).textContent).toBe("Ready check: 2 things to check first, in the panel above the tabs. Start still works.");
    unmount();
    rows = OK_ROWS;
    render(<ReadyHint api={fake.bridge} workspace={3} />);
    await waitFor(() => expect(fake.requests.length).toBe(2));
    expect(screen.queryByTestId("loomwright-start-ready")).toBeNull();
  });

  it("reads the check again at the idle interval, so rows that need a look later still show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeBridge();
      let rows = OK_ROWS;
      fake.route("GET /loomwright/workspaces/:id/ready-check", () => ok(answer(rows)));
      render(<ReadyHint api={fake.bridge} workspace={3} />);
      await waitFor(() => expect(fake.requests.length).toBe(1));
      rows = WARN_ROWS;
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      expect((await screen.findByTestId("loomwright-start-ready")).textContent).toMatch(/^Ready check: 2 things/);
    } finally {
      vi.useRealTimers();
    }
  });
});
