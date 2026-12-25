// @vitest-environment jsdom
// D175: the project's lanes-at-once default in Merging and lanes, Loomwright's owner-only key `parallel`. Unset reads "Not
// set: one item at a time" (Studio proposes no count), 1 is never offered (single-lane mode is a per-run choice), it
// saves only on the owner's Save through its one route, shows Loomwright's refusal in words, turns off under Wave PR on
// and says why, and renders nothing on an install that doesn't declare the key.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneDefaultView, WaveModeView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { LANE_DEFAULT_CHOICES, LaneDefaultSetting, laneDefaultHelp } from "./LaneDefaultSetting";

afterEach(cleanup);

const ROUTE = "/loomwright/workspaces/:id/lane-default";
const available = (value: number, source: "profile" | "default"): LaneDefaultView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "18.34.0" });
const wave = (value: "on" | "off"): WaveModeView => ({ state: "available", value, source: "profile", repo: "acme/widgets", advisory: null, plugin_version: "18.34.0" });

type Fake = FakeBridge & { state: { view: LaneDefaultView; wave: WaveModeView; sent: unknown[] } };

function kernel(first: LaneDefaultView, w: WaveModeView = wave("off")): Fake {
  const fake = fakeBridge() as Fake;
  fake.state = { view: first, wave: w, sent: [] };
  fake.route(`GET ${ROUTE}`, () => ok({ workspace_id: 5, parallel: fake.state.view, wave: fake.state.wave }));
  return fake;
}

const mount = (fake: FakeBridge) => render(<LaneDefaultSetting api={fake.bridge} workspace={5} pollMs={10_000} />);
const pick = () => screen.getByTestId("loomwright-settings-lane-default-value") as HTMLSelectElement;
const save = () => screen.getByTestId("loomwright-settings-lane-default-save") as HTMLButtonElement;

describe("the lanes-at-once default", () => {
  it("words: unset is one item at a time; the choices are that and 2 to 10, never 1", () => {
    expect(LANE_DEFAULT_CHOICES).toEqual([0, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(laneDefaultHelp(0, wave("off"))).toBe("A run works on one item at a time, unless you choose more when you start it.");
    expect(laneDefaultHelp(3, wave("off"))).toBe("A new run works on up to 3 items side by side. Your limit on lanes for this Mac still applies.");
    expect(laneDefaultHelp(3, wave("on"))).toBe("Off, because lanes share one PR. Choose one PR for each lane to use this.");
  });

  it("unset: shows Loomwright's default, fills in nothing, and Save stays off", async () => {
    mount(kernel(available(0, "default")));
    expect((await screen.findByTestId("loomwright-settings-lane-default-source")).textContent).toBe("Loomwright's default.");
    expect(screen.getByTestId("loomwright-settings-lane-default-help").textContent).toMatch(/one item at a time/);
    expect(pick().value).toBe("0");
    expect([pick().options[0]?.textContent, pick().options[1]?.textContent]).toEqual(["One at a time (default)", "2 lanes"]);
    expect(Array.from(pick().options).map((o) => o.value)).toEqual(["0", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(save().disabled).toBe(true);
  });

  it("saves the owner's pick only on Save, then shows it set for the repo", async () => {
    const fake = kernel(available(0, "default"));
    fake.route(`PUT ${ROUTE}`, (req) => {
      fake.state.sent.push(req.body);
      fake.state.view = available((req.body as { value: number }).value, "profile");
      return ok({ ok: true, parallel: fake.state.view });
    });
    mount(fake);
    await screen.findByTestId("loomwright-settings-lane-default-value");
    fireEvent.change(pick(), { target: { value: "4" } });
    expect(fake.state.sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-lane-default-unsaved").textContent).toBe("Not saved yet. It counts from the next run.");
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-lane-default").getAttribute("data-value")).toBe("4"));
    expect(fake.state.sent).toEqual([{ value: 4 }]);
    expect(screen.getByTestId("loomwright-settings-lane-default-saved").textContent).toBe("Saved. It counts from the next run.");
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-lane-default-source").textContent).toBe("Set for this repo."));
  });

  it("shows Loomwright's refusal in words", async () => {
    const fake = kernel(available(3, "profile"));
    fake.route(`PUT ${ROUTE}`, () => refused(409, "profile_refused", "Loomwright refused it: in_run — owner-only keys can't be set from inside a run"));
    mount(fake);
    await screen.findByTestId("loomwright-settings-lane-default-value");
    fireEvent.change(pick(), { target: { value: "0" } });
    fireEvent.click(save());
    expect((await screen.findByTestId("loomwright-settings-lane-default-problem")).textContent).toMatch(/can't be set from inside a run/);
  });

  it("while lanes share one PR: the picker is off, keeps its value and says why", async () => {
    mount(kernel(available(3, "profile"), wave("on")));
    expect((await screen.findByTestId("loomwright-settings-lane-default-help")).textContent).toMatch(/^Off, because lanes share one PR/);
    expect(pick().disabled).toBe(true);
    expect(pick().value).toBe("3");
    expect(screen.getByTestId("loomwright-settings-lane-default").getAttribute("data-wave")).toBe("on");
  });

  it("follows the section's own newer reading of how lanes open PRs", async () => {
    const fake = kernel(available(3, "profile"), wave("on"));
    render(<LaneDefaultSetting api={fake.bridge} workspace={5} pollMs={10_000} wave={wave("off")} />);
    await screen.findByTestId("loomwright-settings-lane-default-value");
    expect(pick().disabled).toBe(false);
  });

  it("doesn't say that nothing merges by itself: a lane's PR follows who merges a PR", async () => {
    mount(kernel(available(3, "profile")));
    const row = await screen.findByTestId("loomwright-settings-lane-default");
    expect(row.textContent).not.toMatch(/nothing merges/);
    expect(row.textContent).toContain("Whether a lane's PR merges by itself is set by who merges a PR, above.");
  });

  it("an install without the key: no row at all", async () => {
    const fake = kernel({ state: "undeclared", why: "this install has no parallel key", plugin_version: "18.33.0" });
    const { container } = mount(fake);
    await waitFor(() => expect(fake.requestsTo(`GET ${ROUTE}`).length).toBeGreaterThan(0));
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
