// @vitest-environment jsdom
// D119, D203: who merges this project's PRs, Loomwright's `merge` key. The three choices are in full view, and under
// them what will merge by itself and what waits for the owner, for the choice on screen. Those lists name a fact about
// lanes or paths only when Studio has read it. It saves only on the owner's Save through `PUT …/merge-mode`, shows
// Loomwright's refusal in words, and with no answer says so and never that PRs wait.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MergeModeValue, MergeModeView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { type MergeFacts, MergeSetting, mergeFacts, useMergeRead } from "./MergeSetting";

afterEach(cleanup);

const available = (value: MergeModeValue, source: "profile" | "default"): MergeModeView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "19.1.0" });

function kernel(first: MergeModeView): FakeBridge & { state: { merge: MergeModeView; sent: unknown[] } } {
  const fake = fakeBridge() as FakeBridge & { state: { merge: MergeModeView; sent: unknown[] } };
  fake.state = { merge: first, sent: [] };
  fake.route("GET /loomwright/workspaces/:id/merge-mode", () => ok({ workspace_id: 5, merge: fake.state.merge }));
  return fake;
}

const KNOWN: MergeFacts = { lanes: "wave", paths: 3 };

function Harness({ fake, facts, pollMs = 10_000 }: { readonly fake: FakeBridge; readonly facts: MergeFacts; readonly pollMs?: number }) {
  const polled = useMergeRead(fake.bridge, 5, pollMs);
  return <MergeSetting api={fake.bridge} workspace={5} polled={polled} facts={facts} />;
}
const mount = (fake: FakeBridge, facts: MergeFacts = KNOWN) => render(<Harness fake={fake} facts={facts} />);

const choice = (v: MergeModeValue): HTMLInputElement => screen.getByTestId(`loomwright-settings-merge-value-${v}`);
const self = () => screen.queryByTestId("loomwright-settings-merge-itself")?.textContent ?? null;
const waits = () => screen.getByTestId("loomwright-settings-merge-waits").textContent ?? "";

describe("who merges a PR", () => {
  it("shows all three choices with what each means, and marks Loomwright's own default", async () => {
    mount(kernel(available("ask", "default")));
    const group = await screen.findByRole("radiogroup", { name: "Who merges a PR" });
    expect(within(group).getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual(["auto", "ask", "never"]);
    expect(choice("ask").checked).toBe(true);
    expect(within(group).getByRole("radio", { name: /^Loomwright merges when everything is green/ })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: /^Loomwright gets each PR ready and I merge it This is Loomwright's own default\./ })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: /^I merge every PR by hand/ })).toBeTruthy();
    expect(screen.queryByTestId("loomwright-settings-merge-save")).toBeNull();
    const about = document.getElementById(screen.getByTestId("loomwright-settings-merge-about").getAttribute("aria-controls") ?? "")?.textContent;
    expect(about).toContain("Studio itself never merges.");
    expect(about).toContain("Loomwright keeps this for acme/widgets");
    expect(about).toContain("A lane reads it once, when it is created.");
  });

  it("says what merges by itself and what waits, and follows the choice before it is saved", async () => {
    const fake = kernel(available("ask", "default"));
    mount(fake);
    await screen.findByRole("radiogroup");
    expect(self()).toBeNull();
    expect(waits()).toContain("Every PR.");
    expect(waits()).toContain("One exception: a run you start yourself in a terminal");
    fireEvent.click(choice("auto"));
    expect(self()).toContain("A PR from an ordinary run");
    expect(self()).toContain("every check on GitHub passed");
    expect(self()).not.toContain("Each lane's own PR");
    expect(waits()).toContain("A PR that changes one of your 3 paths below");
    expect(waits()).toContain("a protected file such as CLAUDE.md");
    expect(waits()).toContain("The one PR that joins a wave's lanes, always");
    fireEvent.click(choice("never"));
    expect(self()).toBeNull();
    // `never` beats a run's own merge option, so there is no exception to name.
    expect(waits()).not.toContain("exception");
    expect(fake.state.sent).toEqual([]);
  });

  it("with one PR for each lane, a lane's PR merges by itself; with no list, Loomwright's own check decides", async () => {
    mount(kernel(available("auto", "profile")), { lanes: "each", paths: 0 });
    await screen.findByRole("radiogroup");
    expect(self()).toContain("Each lane's own PR");
    expect(waits()).not.toContain("joins a wave's lanes");
    expect(waits()).toContain("A PR Loomwright's own check calls risky");
  });

  it("never claims a fact about lanes or paths it hasn't read", async () => {
    mount(kernel(available("auto", "profile")), { lanes: "unknown", paths: "unknown" });
    await screen.findByRole("radiogroup");
    expect(self()).not.toContain("lane");
    expect(waits()).toContain("How lanes open their PRs is not known here, so a lane's PR may merge by itself or wait.");
    expect(waits()).toContain("your list, which is not known here");
    expect(waits()).not.toMatch(/\d+ paths/);
  });

  it("saves only on Save, through the one route; Undo puts the stored choice back", async () => {
    const fake = kernel(available("ask", "default"));
    fake.route("PUT /loomwright/workspaces/:id/merge-mode", (req) => {
      fake.state.sent.push(req.body);
      fake.state.merge = available("auto", "profile");
      return ok({ ok: true, merge: fake.state.merge });
    });
    mount(fake);
    await screen.findByRole("radiogroup");
    fireEvent.click(choice("never"));
    expect(screen.getByTestId("loomwright-settings-merge-unsaved").textContent).toBe("Not saved yet. New lanes will follow it. A lane already running keeps what it started with.");
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-undo"));
    expect(choice("ask").checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-merge-save")).toBeNull();
    fireEvent.click(choice("auto"));
    expect(fake.state.sent).toEqual([]);
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-merge").getAttribute("data-value")).toBe("auto"));
    expect(fake.state.sent).toEqual([{ value: "auto" }]);
    expect(screen.getByTestId("loomwright-settings-merge-saved").textContent).toBe("Saved. An ordinary run follows it from its next item, and new lanes follow it. A lane already running keeps what it started with.");
  });

  it("shows Loomwright's refusal in words, and the value stays", async () => {
    const fake = kernel(available("auto", "profile"));
    fake.route("PUT /loomwright/workspaces/:id/merge-mode", () => refused(409, "refused", "Loomwright didn't save it: held writer lock"));
    mount(fake);
    await screen.findByRole("radiogroup");
    fireEvent.click(choice("never"));
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-save"));
    expect((await screen.findByTestId("loomwright-settings-merge-problem")).textContent).toMatch(/held writer lock/);
    expect(screen.getByTestId("loomwright-settings-merge").getAttribute("data-value")).toBe("auto");
    expect(choice("never").checked).toBe(true);
  });

  it("an install that doesn't answer the key shows why, no choice and no list", async () => {
    mount(kernel({ state: "absent", why: "This Loomwright (18.0.0) has no merge setting. Update Loomwright to set it here.", plugin_version: "18.0.0" }));
    expect((await screen.findByTestId("loomwright-settings-merge-why")).textContent).toMatch(/has no merge setting/);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-merge-waits")).toBeNull();
  });

  it("not read: says not to assume PRs wait, with no choice shown, and Try again reads it", async () => {
    const fake = kernel(available("auto", "profile"));
    fake.route("GET /loomwright/workspaces/:id/merge-mode", () => refused(500, "boom", "no"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-merge-state").textContent).toContain("Can't read who merges this project's PRs, so don't assume they wait for you."));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-merge-waits")).toBeNull();
    fake.route("GET /loomwright/workspaces/:id/merge-mode", () => ok({ workspace_id: 5, merge: fake.state.merge }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("radiogroup");
    expect(choice("auto").checked).toBe(true);
    expect(screen.queryByTestId("loomwright-settings-merge-old")).toBeNull();
  });

  it("an old reading keeps the choice and says when it was read", async () => {
    const fake = kernel(available("auto", "profile"));
    fake.route("PUT /loomwright/workspaces/:id/merge-mode", () => refused(409, "refused", "no"));
    mount(fake);
    await screen.findByRole("radiogroup");
    fake.route("GET /loomwright/workspaces/:id/merge-mode", () => refused(500, "boom", "no"));
    fireEvent.click(choice("ask"));
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-save"));
    expect((await screen.findByTestId("loomwright-settings-merge-old")).textContent).toMatch(/^Read at \d\d:\d\d\. It may have changed since\./);
    expect(screen.getByTestId("loomwright-settings-merge").getAttribute("data-value")).toBe("auto");
  });
});

describe("mergeFacts", () => {
  const wave = (value: "on" | "off") => ({ state: "available", value, source: "default", repo: null, advisory: null, plugin_version: "19.1.0" }) as const;
  const list = (value: readonly string[]) => ({ state: "available", value, source: "profile", repo: null, advisory: null, plugin_version: "19.1.0" }) as const;
  it("is unknown for anything but a value Loomwright gave", () => {
    expect(mergeFacts(undefined, undefined)).toEqual({ lanes: "unknown", paths: "unknown" });
    expect(mergeFacts({ state: "reading", plugin_version: "19.1.0" }, { state: "absent", why: "x", plugin_version: "19.1.0" })).toEqual({ lanes: "unknown", paths: "unknown" });
    expect(mergeFacts(wave("on"), list(["a/", "b/"]))).toEqual({ lanes: "wave", paths: 2 });
    // An install with no path list key has only its own check, so "none" is known.
    expect(mergeFacts(wave("off"), { state: "undeclared", why: "x", plugin_version: "18.0.0" })).toEqual({ lanes: "each", paths: 0 });
  });
});
