// @vitest-environment jsdom
// The Loomwright screen's skeleton (lc-1): the screen definition the shell discovers (a "Loomwright" sidebar entry
// after Tasks, no shortcut, a glyph), the overview at `#/loomwright`, and a workspace's ProjectTabs: the five tabs
// and the Actions area, each its own component showing one "not built yet" line, chosen by the hash.
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCREENS, screenForHash } from "../../App";
import { NAV_GLYPHS } from "../../shell/Sidebar";
import { screen as loomwrightScreen } from "./index";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { PROJECT_TABS, ProjectTabs } from "./ProjectTabs";
import { actionLink } from "./route";

beforeEach(() => {
  window.location.hash = "";
});

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the Loomwright screen definition", () => {
  it("is the loomwright screen: a Loomwright sidebar entry at order 6.5 (after Tasks, before Playbooks), no shortcut, with a glyph", () => {
    expect(loomwrightScreen.id).toBe("loomwright");
    expect(loomwrightScreen.title).toBe("Loomwright");
    expect(loomwrightScreen.nav).toEqual({ label: "Loomwright", order: 6.5 });
    expect(NAV_GLYPHS.loomwright).toBeDefined();
    const entries = SCREENS.filter((s) => s.nav !== undefined).map((s) => s.id);
    expect(entries.slice(entries.indexOf("tasks"), entries.indexOf("tasks") + 3)).toEqual(["tasks", "loomwright", "playbooks"]);
  });

  it("the shell routes every #/loomwright hash, deep links included, to it", () => {
    for (const hash of ["#/loomwright", "#/loomwright/3", "#/loomwright/3/cleanup", actionLink(3, "a b", { x: "1" })]) {
      expect(screenForHash(hash).id, hash).toBe("loomwright");
    }
  });
});

describe("ProjectTabs", () => {
  it("shows the five tabs and the Actions area, in order, each a link to its route", () => {
    expect(PROJECT_TABS.map((t) => t.label)).toEqual(["Backlog", "Runs", "Cleanup", "Setup", "Insights", "Actions"]);
    render(<ProjectTabs workspace={5} tab="backlog" />);
    const strip = screen.getByRole("navigation", { name: "Project" });
    const links = within(strip).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["Backlog", "Runs", "Cleanup", "Setup", "Insights", "Actions"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "#/loomwright/5/backlog",
      "#/loomwright/5/runs",
      "#/loomwright/5/cleanup",
      "#/loomwright/5/setup",
      "#/loomwright/5/insights",
      "#/loomwright/5/actions",
    ]);
  });

  it("each entry, on show, marks its link and shows its own component's one 'not built yet' line", () => {
    const expected: Record<string, string> = {
      backlog: "Backlog is not built yet.",
      runs: "Runs is not built yet.",
      cleanup: "Cleanup is not built yet.",
      setup: "Setup is not built yet.",
      insights: "Insights is not built yet.",
      actions: "The Actions area is not built yet.",
    };
    for (const tab of PROJECT_TABS) {
      const { unmount } = render(<ProjectTabs workspace={5} tab={tab.id} />);
      const panel = screen.getByTestId(`loomwright-panel-${tab.id}`);
      expect(within(panel).getByTestId(`loomwright-${tab.id}`).textContent, tab.id).toBe(expected[tab.id]);
      expect(panel.querySelectorAll("p")).toHaveLength(1);
      expect(screen.getByRole("link", { current: "page" }).textContent, tab.id).toBe(tab.label);
      unmount();
    }
  });
});

describe("LoomwrightScreen", () => {
  it("at #/loomwright shows the overview's one 'not built yet' line and no project tabs", () => {
    window.location.hash = "#/loomwright";
    render(<LoomwrightScreen />);
    const root = screen.getByTestId("screen-loomwright");
    expect(root.getAttribute("data-route")).toBe("overview");
    expect(screen.getByTestId("loomwright-overview").textContent).toBe("The Loomwright overview is not built yet.");
    expect(screen.queryByRole("navigation", { name: "Project" })).toBeNull();
    expect(root.querySelector("h1")).toBeNull();
  });

  it("follows the hash: a deep link opens the workspace's Actions area, and a hash change moves to another tab", async () => {
    window.location.hash = actionLink(5, "janitor-act", { ids: "r1" });
    render(<LoomwrightScreen />);
    expect(screen.getByTestId("screen-loomwright").getAttribute("data-route")).toBe("workspace");
    expect(screen.getByTestId("loomwright-panel-actions")).toBeTruthy();
    await act(async () => {
      window.location.hash = "#/loomwright/5/cleanup";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(screen.getByTestId("loomwright-panel-cleanup")).toBeTruthy();
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Cleanup");
  });
});
