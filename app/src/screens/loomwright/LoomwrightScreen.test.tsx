// @vitest-environment jsdom
// The Loomwright screen (lc-1's skeleton, built by lc-3): the screen definition the shell discovers (a "Loomwright"
// sidebar entry after Tasks, no shortcut, a glyph), the overview at `#/loomwright`, and a workspace's page: its facts
// and ProjectTabs (the project tabs and the Actions area, each its own component, chosen by the hash), its Refresh, and
// the four palette commands registered while the screen is mounted, each reaching the screen's own handler.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCREENS, screenForHash } from "../../App";
import { createCommandRegistry } from "../../commands/registry";
import { NAV_GLYPHS } from "../../shell/Sidebar";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { LOOMWRIGHT_COMMANDS } from "./commands";
import { screen as loomwrightScreen } from "./index";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { PROJECT_TABS, ProjectTabs } from "./ProjectTabs";
import { actionLink } from "./route";
import { row, workspace } from "./test-fixtures";

function kernel(): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /loomwright/overview", () => ok({ workspaces: [row(5)] }));
  fake.route("GET /loomwright/workspaces/:id", (req) => ok(workspace(Number(req.params?.id))));
  fake.route("POST /loomwright/workspaces/:id/refresh", (req) => ok({ workspace_id: Number(req.params?.id), started: [], joined: [], skipped: [] }));
  return fake;
}

beforeEach(() => {
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the Loomwright screen definition", () => {
  it("is the loomwright screen: a Loomwright sidebar entry at order 6.5 (after Tasks, before Automations), no shortcut, with a glyph", () => {
    expect(loomwrightScreen.id).toBe("loomwright");
    expect(loomwrightScreen.title).toBe("Loomwright");
    expect(loomwrightScreen.nav).toEqual({ label: "Loomwright", order: 6.5 });
    expect(NAV_GLYPHS.loomwright).toBeDefined();
    const entries = SCREENS.filter((s) => s.nav !== undefined).map((s) => s.id);
    expect(entries.slice(entries.indexOf("tasks"), entries.indexOf("tasks") + 3)).toEqual(["tasks", "loomwright", "automations"]);
  });

  it("the shell routes every #/loomwright hash, deep links included, to it", () => {
    for (const hash of ["#/loomwright", "#/loomwright/3", "#/loomwright/3/cleanup", actionLink(3, "a b", { x: "1" })]) {
      expect(screenForHash(hash).id, hash).toBe("loomwright");
    }
  });
});

describe("ProjectTabs", () => {
  it("shows the project tabs and the Actions area, in order, each a link to its route", () => {
    expect(PROJECT_TABS.map((t) => t.label)).toEqual(["Requirements", "Runs", "Queue", "Lanes", "Insights", "Settings", "Actions"]);
    render(<ProjectTabs api={fakeBridge().bridge} workspace={5} tab="requirements" data={undefined} state="" reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const strip = screen.getByRole("navigation", { name: "Project" });
    const links = within(strip).getAllByRole("link");
    expect(links.map((a) => a.childNodes[0]?.textContent)).toEqual(["Requirements", "Runs", "Queue", "Lanes", "Insights", "Settings", "Actions"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "#/loomwright/5/requirements",
      "#/loomwright/5/runs",
      "#/loomwright/5/queue",
      "#/loomwright/5/lanes",
      "#/loomwright/5/insights",
      "#/loomwright/5/run-settings",
      "#/loomwright/5/actions",
    ]);
  });

  it("marks Runs with the live count and Settings with the setup checks to fix", () => {
    const data = workspace(5, { running: { loomwright: { state: "live", run_ids: ["automate-1", "automate-1-L2"] }, sessions: [{ id: 3, agent: "wright", status: "running" }] } });
    render(<ProjectTabs api={fakeBridge().bridge} workspace={5} tab="runs" data={data} state="" reload={() => undefined} action={null} args={{}} pollMs={10} />);
    const strip = screen.getByRole("navigation", { name: "Project" });
    const runs = within(strip).getByRole("link", { name: "Runs 1 run live" });
    const setup = within(strip).getByRole("link", { name: "Settings 3 to fix in Setup checks" });
    expect(runs.querySelector(".badge")?.getAttribute("data-tone")).toBe("accent");
    expect(setup.querySelector(".badge")?.getAttribute("data-tone")).toBe("attention");
    expect(within(strip).getByRole("link", { name: "Requirements" }).querySelector(".badge")).toBeNull();
  });

  it("each entry, on show, marks its link and shows its own component in the panel", () => {
    const expected: Record<string, string> = {
      requirements: "lw-req-state",
      runs: "loomwright-runs",
      queue: "loomwright-queue",
      lanes: "lanes-state",
      "run-settings": "loomwright-run-settings",
      insights: "loomwright-insights-none",
      actions: "loomwright-actions",
    };
    for (const tab of PROJECT_TABS) {
      const { unmount } = render(<ProjectTabs api={fakeBridge().bridge} workspace={5} tab={tab.id} data={workspace(5)} state="" reload={() => undefined} action={null} args={{}} pollMs={10} />);
      const panel = screen.getByTestId(`loomwright-panel-${tab.id}`);
      expect(within(panel).getByTestId(expected[tab.id] as string), tab.id).toBeTruthy();
      const strip = screen.getByRole("navigation", { name: "Project" });
      expect(within(strip).getAllByRole("link").filter((a) => a.hasAttribute("aria-current")).map((a) => a.childNodes[0]?.textContent), tab.id).toEqual([tab.label]);
      unmount();
    }
  });
});

describe("LoomwrightScreen", () => {
  it("at #/loomwright shows the overview and no project tabs", async () => {
    window.location.hash = "#/loomwright";
    render(<LoomwrightScreen api={kernel().bridge} registry={createCommandRegistry()} pollMs={10} />);
    const root = screen.getByTestId("screen-loomwright");
    expect(root.getAttribute("data-route")).toBe("overview");
    expect(await screen.findAllByTestId("loomwright-row")).toHaveLength(1);
    expect(screen.queryByRole("navigation", { name: "Project" })).toBeNull();
    expect(root.querySelector("h1")).toBeNull();
  });

  // 2026-12-13: D55's run limit is one machine setting, so its one control is the overview's, beside "Watch this
  // machine"; a project's page never has it.
  it("the overview has the run limit beside Watch this machine, and a project's page has no run-limit control", async () => {
    const fake = kernel();
    fake.route("GET /automate/run-queue", () => ok({ limit: { state: "set", runs_at_once: 2, effective: 2 }, running: [], queued: [], checkouts: [] }));
    window.location.hash = "#/loomwright";
    const { unmount } = render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    const limit = screen.getByTestId("loomwright-run-limit");
    // Adjacent: the run limit, then D119's lane limit (the other machine-wide limit), then the machine watch.
    expect(limit.nextElementSibling?.getAttribute("data-testid")).toBe("loomwright-lane-limit");
    // D139: every machine setting is one row from its first render, its loading state on the status line.
    expect(limit.nextElementSibling?.nextElementSibling?.getAttribute("data-testid")).toBe("loomwright-watch");
    expect(within(limit.nextElementSibling?.nextElementSibling as HTMLElement).getByTestId("loomwright-watch-state").textContent).toBe("Reading the machine watch…");
    await waitFor(() => expect(screen.getByTestId("loomwright-run-limit-now").textContent).toBe("None running now."));
    expect((screen.getByTestId("loomwright-run-limit-input") as HTMLInputElement).value).toBe("2");
    unmount();
    window.location.hash = "#/loomwright/5/run-settings";
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    await screen.findByTestId("loomwright-run-settings");
    expect(screen.queryByTestId("loomwright-run-limit")).toBeNull();
    expect(screen.queryByLabelText("Runs at once")).toBeNull();
    // D87: the stuck-lane watchdog is a machine setting too: the overview's, never a project's.
    expect(screen.queryByTestId("loomwright-lane-watchdog")).toBeNull();
  });

  it("the overview has the stuck-lane watchdog (D87), a machine setting", async () => {
    window.location.hash = "#/loomwright";
    render(<LoomwrightScreen api={kernel().bridge} registry={createCommandRegistry()} pollMs={10} />);
    // D130: one "This machine" section holds every machine-wide setting, and its header says it applies to every project.
    const machine = screen.getByTestId("loomwright-machine");
    expect(within(machine).getByRole("heading", { name: "This machine" })).toBeTruthy();
    expect(machine.textContent).toContain("Applies to every project");
    expect(within(machine).getByTestId("loomwright-lane-watchdog").textContent).toContain("Stuck lanes");
  });

  it("follows the hash: a deep link opens the workspace's Actions area on its card, and a hash change moves to another tab", async () => {
    window.location.hash = actionLink(5, "janitor-act", { ids: "r1" });
    render(<LoomwrightScreen api={kernel().bridge} registry={createCommandRegistry()} pollMs={10} />);
    expect(screen.getByTestId("screen-loomwright").getAttribute("data-route")).toBe("workspace");
    const panel = screen.getByTestId("loomwright-panel-actions");
    const marked = await waitFor(() => within(panel).getAllByTestId("loomwright-card").find((c) => c.getAttribute("data-selected") === "true") as HTMLElement);
    expect(marked.getAttribute("data-action")).toBe("janitor-act");
    expect((within(marked).getByLabelText("Row ids") as HTMLInputElement).value).toBe("r1");
    await act(async () => {
      window.location.hash = "#/loomwright/5/cleanup";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByTestId("loomwright-panel-cleanup")).toBeTruthy();
    expect(screen.getByRole("link", { current: "page" }).childNodes[0]?.textContent).toBe("Cleanup");
  });

  it("a second deep link to the same card with other args replaces its args, and Run sends the new ones", async () => {
    window.location.hash = actionLink(5, "janitor-act", { ids: "r1" });
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "manual", run: null, step: "Run it yourself.", inputs: [], forced_manual: "manual_only" }));
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    const panel = screen.getByTestId("loomwright-panel-actions");
    const marked = () => within(panel).getAllByTestId("loomwright-card").find((c) => c.getAttribute("data-selected") === "true") as HTMLElement;
    await waitFor(() => expect((within(marked()).getByLabelText("Row ids") as HTMLInputElement).value).toBe("r1"));
    await act(async () => {
      window.location.hash = actionLink(5, "janitor-act", { ids: "r2" });
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect((within(marked()).getByLabelText("Row ids") as HTMLInputElement).value).toBe("r2");
    expect(document.activeElement).toBe(marked());
    await act(async () => {
      fireEvent.click(within(marked()).getByTestId("loomwright-run"));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")[0]?.req.body).toEqual({ input: { ids: "r2" } });
  });

  it("a workspace page shows its facts, and its Refresh sends POST …/refresh for it", async () => {
    window.location.hash = "#/loomwright/5/requirements";
    const fake = kernel();
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    const head = await screen.findByTestId("loomwright-page-head");
    expect(within(head).getByTestId("loomwright-readiness").textContent).toBe("5 of 8 ready");
    await act(async () => {
      fireEvent.click(within(head).getByRole("button", { name: "Refresh owner/repo-5" }));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/refresh").map((r) => r.req.params)).toEqual([{ id: 5 }]));
  });

  it("D131: the workspace page's head shares the card's catch-up: a secondary \"Refresh reports on <version>\" that says it installs nothing", async () => {
    window.location.hash = "#/loomwright/5/requirements";
    const fake = kernel();
    const catchUp = { plugin_version: "18.11.0", from_version: "18.7.1", pending: [{ kind: "report" as const, name: "janitor", script: null, reason: "new" }], withheld: [], effects: "declared" as const };
    fake.route("GET /loomwright/workspaces/:id", (req) => ok({ ...workspace(Number(req.params?.id)), loomwright: { plugin_version: "18.11.0" }, catch_up: catchUp }));
    render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
    const head = await screen.findByTestId("loomwright-page-head");
    const button = await within(head).findByTestId("loomwright-catch-up");
    expect(button.textContent).toBe("Refresh reports on 18.11.0");
    expect(button.getAttribute("data-variant")).toBe("secondary");
    expect(button.getAttribute("title")).toMatch(/It installs nothing\.$/);
  });

  it("registers the four palette commands while mounted, each reaching the screen's own handler, and drops them on unmount", async () => {
    window.location.hash = "#/loomwright/5/requirements";
    const fake = kernel();
    const registry = createCommandRegistry();
    const { unmount } = render(<LoomwrightScreen api={fake.bridge} registry={registry} pollMs={10} />);
    expect(registry.list().map((c) => c.title)).toEqual(Object.values(LOOMWRIGHT_COMMANDS).map((c) => c.title));
    await screen.findByTestId("loomwright-page-head");
    await act(async () => {
      await registry.get(LOOMWRIGHT_COMMANDS.refresh.id)?.run();
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/refresh").map((r) => r.req.params)).toEqual([{ id: 5 }]));
    await act(async () => {
      await registry.get(LOOMWRIGHT_COMMANDS.run.id)?.run();
    });
    expect(window.location.hash).toBe("#/loomwright/5/actions");
    await waitFor(() => expect(document.activeElement?.getAttribute("data-role")).toBe("run"));
    await act(async () => {
      await registry.get(LOOMWRIGHT_COMMANDS.open.id)?.run();
    });
    expect(window.location.hash).toBe("#/loomwright");
    expect(screen.getByTestId("screen-loomwright").getAttribute("data-route")).toBe("overview");
    unmount();
    expect(registry.list()).toHaveLength(0);
  });
});

it("what a Refresh said stays with the project it was pressed on, also when it answers after the owner left (D312)", async () => {
  const fake = kernel();
  let answer: (reply: unknown) => void = () => undefined;
  fake.route("POST /loomwright/workspaces/:id/refresh", () => new Promise((resolve) => { answer = resolve; }) as never);
  window.location.hash = "#/loomwright/5";
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={60_000} />);
  fireEvent.click(await screen.findByRole("button", { name: "Refresh owner/repo-5" }));
  const goTo = async (id: number) => {
    await act(async () => {
      window.location.hash = `#/loomwright/${id}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await screen.findByRole("button", { name: `Refresh owner/repo-${id}` });
  };
  await goTo(6);
  await act(async () => answer({ ok: false, status: 409, body: { error: "busy", message: "a read is running" } }));
  expect(screen.queryByTestId("loomwright-notice")).toBeNull();
  await goTo(5);
  expect(screen.getByTestId("loomwright-notice").textContent).toContain("a read is running");
  await goTo(6);
  expect(screen.queryByTestId("loomwright-notice")).toBeNull();
});
