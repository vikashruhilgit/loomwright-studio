// @vitest-environment jsdom
// D202: a project's one Settings tab. Five sections behind one entry on the strip, each at the address its old tab had,
// so old links still land; only the open section is on screen (and reads); a count that isn't known says so instead of
// looking like nothing to do.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { navigation } from "../../shell/navigation";
import { placeName } from "../../shell/place-name";
import { setupCount } from "./model";
import { PROJECT_TABS, ProjectTabs } from "./ProjectTabs";
import { SETTINGS_SECTIONS } from "./SettingsArea";
import { parseLoomwrightHash } from "./route";
import type { LoomwrightTab } from "./route";
import { check, report, workspace } from "./test-fixtures";

afterEach(cleanup);

function show(tab: LoomwrightTab, read: LoomwrightWorkspaceResponse | null = workspace(5), state: string | null = "") {
  const data = read ?? undefined;
  const fake = fakeBridge();
  const props = { api: fake.bridge, workspace: 5, data, state, reload: () => undefined, action: null, args: {}, pollMs: 10_000 } as const;
  const view = render(<ProjectTabs {...props} tab={tab} />);
  return { fake, move: (next: LoomwrightTab) => view.rerender(<ProjectTabs {...props} tab={next} />) };
}
const strip = () => within(screen.getByRole("navigation", { name: "Project" }));
const list = () => within(screen.getByRole("navigation", { name: "Settings" }));
const readiness = (...checks: ReturnType<typeof check>[]): Partial<LoomwrightWorkspaceResponse> => {
  const base = workspace(5).readiness;
  return { readiness: { running: false, result: { ...(base.result as NonNullable<typeof base.result>), checks } } };
};

describe("the Settings tab", () => {
  it("is one entry on the strip, last before Actions, and marked on each of its sections", () => {
    expect(PROJECT_TABS.map((t) => t.label)).toEqual(["Requirements", "Runs", "Queue", "Lanes", "Insights", "Settings", "Actions"]);
    for (const s of SETTINGS_SECTIONS) {
      show(s.id);
      const entry = strip().getByRole("link", { name: /^Settings/ });
      expect(entry.getAttribute("href"), s.id).toBe("#/loomwright/5/run-settings");
      expect(entry.getAttribute("aria-current"), s.id).toBe("true");
      expect(strip().getAllByRole("link").filter((a) => a.hasAttribute("aria-current")), s.id).toHaveLength(1);
      cleanup();
    }
  });

  it("lists its sections in two groups, each a link to its own address, and marks the open one", () => {
    show("setup");
    expect(list().getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["run-settings", "manager", "ai-routing", "setup", "cleanup"].map((t) => `#/loomwright/5/${t}`));
    expect(within(list().getByRole("list", { name: "Settings" })).getAllByRole("link").map((a) => a.textContent)).toEqual(["Merging and lanes", "Manager and questions", "AI for each step"]);
    expect(within(list().getByRole("list", { name: "Upkeep" })).getAllByRole("link")).toHaveLength(2);
    expect(list().getByRole("link", { current: "page" }).getAttribute("href")).toBe("#/loomwright/5/setup");
    expect(screen.getByRole("heading", { level: 2, name: "Setup checks" })).toBeTruthy();
  });

  it("is not on show on the other tabs", () => {
    show("runs");
    expect(screen.queryByRole("navigation", { name: "Settings" })).toBeNull();
  });

  it("mounts only the open section, so the others read nothing", () => {
    const { fake, move } = show("manager");
    expect(screen.getByTestId("loomwright-manager-questions")).toBeTruthy();
    expect(screen.queryByTestId("loomwright-run-settings")).toBeNull();
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/merge-mode")).toHaveLength(0);
    move("run-settings");
    expect(screen.queryByTestId("loomwright-manager-questions")).toBeNull();
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/merge-mode")).toHaveLength(1);
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/ai-routing")).toHaveLength(0);
  });

  it("has the search box only on the sections with a list to filter", () => {
    const { move } = show("run-settings");
    expect(screen.getByTestId("loomwright-search").hidden).toBe(true);
    move("setup");
    expect(screen.getByTestId("loomwright-search").hidden).toBe(false);
    expect(screen.getByTestId("loomwright-search-input").getAttribute("placeholder")).toBe("Search setup checks");
    fireEvent.change(screen.getByTestId("loomwright-search-input"), { target: { value: "zzz" } });
    expect(screen.getByTestId("loomwright-search-none")).toBeTruthy();
  });

  it("keeps the list on screen while the project is read, and when it can't be", () => {
    show("cleanup", null, "Unknown until the kernel answers.");
    expect(list().getAllByRole("link")).toHaveLength(5);
    expect(screen.getByTestId("loomwright-panel-state").textContent).toBe("Unknown until the kernel answers.");
    expect(list().getByRole("link", { name: "Setup checks Not read" })).toBeTruthy();
    expect(list().getByRole("link", { name: "Cleanup Not read" })).toBeTruthy();
  });
});

describe("old links", () => {
  it("each old tab's address opens its section, and #/…/settings opens the first", () => {
    for (const tab of ["run-settings", "ai-routing", "cleanup", "setup", "manager"] as const) expect(parseLoomwrightHash(`#/loomwright/5/${tab}`), tab).toMatchObject({ workspace: 5, tab });
    expect(parseLoomwrightHash("#/loomwright/5/settings?x=1")).toMatchObject({ tab: "run-settings", args: { x: "1" } });
  });

  it("Back names the section", () => {
    for (const s of SETTINGS_SECTIONS) expect(placeName(`#/loomwright/5/${s.id}`)).toBe(s.label);
  });
});

describe("the setup count", () => {
  const fix = { kind: "studio", place: "repo_policy", step: "Detect it." } as const;

  it("counts what can be fixed; a check Studio never runs is said apart", () => {
    const of = (...checks: ReturnType<typeof check>[]) => setupCount(workspace(5, readiness(...checks)).readiness);
    expect(of(check("a", "ok"), check("b", "missing"), check("c", "partial"), check("d", "unknown", { fix }), check("setup:providers", "unknown", { fix: null }))).toEqual({ ready: 1, toFix: 3, notChecked: 1 });
    expect(setupCount({ running: false, result: null })).toBeNull();
  });

  it("can be cleared: with only an unrun check left the strip has no number, and Setup says what wasn't checked", () => {
    show("setup", workspace(5, readiness(check("a", "ok"), check("setup:providers", "unknown", { fix: null }))));
    expect(strip().getByRole("link", { name: "Settings" })).toBeTruthy();
    const panel = within(screen.getByTestId("loomwright-panel-setup"));
    // "All … ready" is only for a finished check with nothing left open.
    expect(panel.getByTestId("loomwright-setup-progress").textContent).toBe("Nothing to fix. 1 ready, 1 not checked.");
  });

  it("shows on the strip and in the list", () => {
    show("runs");
    expect(strip().getByRole("link", { name: "Settings 3 to fix in Setup checks" }).querySelector(".badge")?.getAttribute("data-tone")).toBe("attention");
    cleanup();
    show("run-settings");
    expect(list().getByRole("link", { name: "Setup checks 3 to fix" })).toBeTruthy();
  });

  it("never checked is marked as not known, not as nothing to do", () => {
    show("run-settings", workspace(5, { readiness: { running: false, result: null } }));
    const mark = strip().getByRole("link", { name: "Settings Setup not checked" }).querySelector(".badge");
    expect(mark?.textContent).toBe("?");
    expect(mark?.getAttribute("data-tone")).toBe("neutral");
    expect(list().getByRole("link", { name: "Setup checks Not checked" })).toBeTruthy();
    cleanup();
    show("run-settings", workspace(5, { readiness: { running: true, result: null } }));
    expect(list().getByRole("link", { name: "Setup checks Checking" })).toBeTruthy();
  });
});

describe("a setup check that failed as a whole", () => {
  it("is said in the list and on the strip, never shown as nothing to fix", () => {
    show("run-settings", workspace(5, readiness(check("readiness", "unknown", { evidence: "the readiness run failed: boom" }))));
    expect(strip().getByRole("link", { name: "Settings Setup check failed" }).querySelector(".badge")?.textContent).toBe("?");
    expect(list().getByRole("link", { name: "Setup checks Check failed" })).toBeTruthy();
  });
});

describe("the Cleanup count", () => {
  const link = (over: Partial<LoomwrightWorkspaceResponse>): string | null => {
    show("run-settings", workspace(5, over));
    const text = list().getByRole("link", { name: /^Cleanup/ }).textContent;
    cleanup();
    return text;
  };

  it("is janitor's own count, in the list only", () => {
    const n = (workspace(5).bodies.janitor as { summary: { actionable: number } }).summary.actionable;
    expect(link({})).toBe(`Cleanup ${n}`);
  });

  it("says when it isn't known or isn't current, never a zero", () => {
    expect(link({ reports: [report("janitor", { has_result: false, status: null, finished_at: null })], bodies: {} })).toBe("Cleanup Not read");
    expect(link({ reports: [report("janitor", { status: "failed", has_result: false })], bodies: {} })).toBe("Cleanup Not read");
    expect(link({ reports: [report("janitor", { status: "failed", stale: true })] })).toBe("Cleanup Not current");
    expect(link({ bodies: { janitor: { nonsense: true } } })).toBe("Cleanup Not known");
    expect(link({ reports: [report("janitor", { declared: false })], bodies: {} })).toBe("Cleanup Not reported");
  });
});

describe("a section with changes that aren't saved", () => {
  it("is marked in the list until they are saved or undone, also from another section", async () => {
    const stop = navigation.install();
    try {
      const { fake, move } = show("run-settings");
      fake.route("GET /loomwright/workspaces/:id/merge-mode", () => ok({ workspace_id: 5, merge: { state: "available", value: "ask", source: "default", repo: null, advisory: null, plugin_version: "19.1.0" } }));
      move("cleanup");
      move("run-settings");
      fireEvent.click(await screen.findByTestId("loomwright-settings-merge-value-never"));
      expect(list().getByRole("link", { name: "Merging and lanes Unsaved" })).toBeTruthy();
      expect(list().getByRole("link", { name: "Manager and questions" })).toBeTruthy();
      move("cleanup");
      expect(list().getByRole("link", { name: "Merging and lanes Unsaved" })).toBeTruthy();
      move("run-settings");
      fireEvent.click(await screen.findByTestId("loomwright-settings-merge-undo"));
      expect(list().getByRole("link", { name: "Merging and lanes" })).toBeTruthy();
    } finally {
      cleanup();
      stop();
    }
  });
});
