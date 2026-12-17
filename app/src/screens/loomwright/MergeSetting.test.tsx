// @vitest-environment jsdom
// D119: the project's one merge setting in Run settings, Loomwright's `merge` key. It shows Loomwright's value (its
// default said as such), names the three choices in the owner's words, saves only on the owner's Save through
// `PUT …/merge-mode`, shows Loomwright's refusal in words, and on an install that doesn't answer the key shows why and
// no control. Before D119 the section was a placeholder ("not set up in Studio yet; merge PRs by hand").
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { MergeModeValue, MergeModeView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { MERGE_WORDS, MergeSetting } from "./MergeSetting";

afterEach(cleanup);

const available = (value: MergeModeValue, source: "profile" | "default"): MergeModeView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "18.24.2" });

function kernel(first: MergeModeView): FakeBridge & { state: { merge: MergeModeView; sent: unknown[] } } {
  const fake = fakeBridge() as FakeBridge & { state: { merge: MergeModeView; sent: unknown[] } };
  fake.state = { merge: first, sent: [] };
  fake.route("GET /loomwright/workspaces/:id/merge-mode", () => ok({ workspace_id: 5, merge: fake.state.merge }));
  return fake;
}

const mount = (fake: FakeBridge) => render(<MergeSetting api={fake.bridge} workspace={5} pollMs={10_000} />);

describe("the merge setting", () => {
  it("shows Loomwright's default as its default, and offers the owner's two words first", async () => {
    mount(kernel(available("ask", "default")));
    expect((await screen.findByTestId("loomwright-settings-merge-now")).textContent).toBe(`acme/widgets: ${MERGE_WORDS.ask}. Nothing is set, so this is Loomwright's default.`);
    const pick = screen.getByTestId("loomwright-settings-merge-value") as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => [o.value, o.textContent])).toEqual([
      ["auto", "Merge automatically when everything is green"],
      ["never", "I merge by hand"],
      ["ask", "Park each PR ready for me (Loomwright's default)"],
    ]);
    expect((screen.getByTestId("loomwright-settings-merge-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("loomwright-settings-merge-help").textContent).toMatch(/Studio itself never merges/);
  });

  it("saves auto only on Save, through the one route, then shows what Loomwright now says", async () => {
    const fake = kernel(available("ask", "default"));
    fake.route("PUT /loomwright/workspaces/:id/merge-mode", (req) => {
      fake.state.sent.push(req.body);
      fake.state.merge = available("auto", "profile");
      return ok({ ok: true, merge: fake.state.merge });
    });
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-merge-value"), { target: { value: "auto" } });
    expect(fake.state.sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-merge-help").textContent).toMatch(/merges a PR only when every check it runs passes/);
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-merge").getAttribute("data-value")).toBe("auto"));
    expect(fake.state.sent).toEqual([{ value: "auto" }]);
    expect(screen.getByTestId("loomwright-settings-merge-saved").textContent).toMatch(/Saved by Loomwright\. A run reads it at its next item; a parallel run.s lanes started before now keep the value they started with\./);
  });

  it("shows Loomwright's refusal in words, and the value stays", async () => {
    const fake = kernel(available("auto", "profile"));
    fake.route("PUT /loomwright/workspaces/:id/merge-mode", () => refused(409, "refused", "Loomwright didn't save it: automation_profile_refused — held writer lock"));
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-merge-value"), { target: { value: "never" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-merge-save"));
    expect((await screen.findByTestId("loomwright-settings-merge-problem")).textContent).toMatch(/held writer lock/);
    expect(screen.getByTestId("loomwright-settings-merge").getAttribute("data-value")).toBe("auto");
  });

  it("an install that doesn't answer the key shows why and no control", async () => {
    mount(kernel({ state: "absent", why: "This Loomwright (18.0.0) has no merge setting. Update Loomwright to set it here.", plugin_version: "18.0.0" }));
    expect((await screen.findByTestId("loomwright-settings-merge-why")).textContent).toMatch(/has no merge setting/);
    expect(screen.queryByTestId("loomwright-settings-merge-value")).toBeNull();
  });
});
