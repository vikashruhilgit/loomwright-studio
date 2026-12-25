// @vitest-environment jsdom
// D151: the project's close-out cleanup setting in Merging and lanes, Loomwright's `cleanup` key. It shows Loomwright's value
// (its default said as such), names the two choices in the owner's words, saves only on the owner's Save through
// `PUT …/cleanup-mode`, shows Loomwright's refusal in words, and on an install that doesn't answer the key shows why and
// no control. Before D151 the key could be set only with Loomwright's `/setup automate`.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CleanupModeValue, CleanupModeView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { CLEANUP_SHORT, CLEANUP_WORDS, CleanupSetting } from "./CleanupSetting";

afterEach(cleanup);

const available = (value: CleanupModeValue, source: "profile" | "default"): CleanupModeView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "18.28.0" });

function kernel(first: CleanupModeView): FakeBridge & { state: { cleanup: CleanupModeView; sent: unknown[] } } {
  const fake = fakeBridge() as FakeBridge & { state: { cleanup: CleanupModeView; sent: unknown[] } };
  fake.state = { cleanup: first, sent: [] };
  fake.route("GET /loomwright/workspaces/:id/cleanup-mode", () => ok({ workspace_id: 5, cleanup: fake.state.cleanup }));
  return fake;
}

const mount = (fake: FakeBridge) => render(<CleanupSetting api={fake.bridge} workspace={5} pollMs={10_000} />);

describe("the cleanup setting", () => {
  it("shows Loomwright's default as its default, and offers the owner's words first", async () => {
    mount(kernel(available("ask", "default")));
    expect((await screen.findByTestId("loomwright-settings-cleanup-now")).textContent).toBe(
      "Loomwright asks you about each leftover after a merge. A run with nobody to ask pauses until you answer, and a lane waits. Studio itself cleans nothing. Loomwright's default.",
    );
    const pick = screen.getByTestId("loomwright-settings-cleanup-value") as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => [o.value, o.textContent, o.title])).toEqual([
      ["auto", CLEANUP_SHORT.auto, "Clean up safe leftovers after a merge without asking"],
      ["ask", CLEANUP_SHORT.ask, "Ask me before cleaning up (Loomwright's default)"],
    ]);
    const about = document.getElementById(screen.getByTestId("loomwright-settings-cleanup-about").getAttribute("aria-controls") ?? "");
    for (const words of Object.values(CLEANUP_WORDS)) expect(about?.textContent).toContain(words);
    expect(about?.textContent).toContain("Loomwright reads it at each close-out");
    expect(about?.textContent).toContain("Loomwright keeps this for acme/widgets");
    expect((screen.getByTestId("loomwright-settings-cleanup-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("saves auto only on Save, through the one route, then shows what Loomwright now says", async () => {
    const fake = kernel(available("ask", "default"));
    fake.route("PUT /loomwright/workspaces/:id/cleanup-mode", (req) => {
      fake.state.sent.push(req.body);
      fake.state.cleanup = available("auto", "profile");
      return ok({ ok: true, cleanup: fake.state.cleanup });
    });
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-cleanup-value"), { target: { value: "auto" } });
    expect(fake.state.sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-cleanup-help").textContent).toMatch(/removes the leftovers it judges safe/);
    expect(screen.getByTestId("loomwright-settings-cleanup-unsaved").textContent).toBe("Not saved yet.");
    fireEvent.click(screen.getByTestId("loomwright-settings-cleanup-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-cleanup").getAttribute("data-value")).toBe("auto"));
    expect(fake.state.sent).toEqual([{ value: "auto" }]);
    expect(screen.getByTestId("loomwright-settings-cleanup-saved").textContent).toBe("Saved by Loomwright. The next close-out reads it, in runs and lanes already going too.");
  });

  it("shows Loomwright's refusal in words, and the value stays", async () => {
    const fake = kernel(available("auto", "profile"));
    fake.route("PUT /loomwright/workspaces/:id/cleanup-mode", () => refused(409, "refused", "Loomwright didn't save it: automation_profile_refused — held writer lock"));
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-cleanup-value"), { target: { value: "ask" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-cleanup-save"));
    expect((await screen.findByTestId("loomwright-settings-cleanup-problem")).textContent).toMatch(/held writer lock/);
    expect(screen.getByTestId("loomwright-settings-cleanup").getAttribute("data-value")).toBe("auto");
  });

  it("an install that doesn't answer the key shows why and no control", async () => {
    mount(kernel({ state: "absent", why: "This Loomwright (18.0.0) has no cleanup setting. Update Loomwright to set it here.", plugin_version: "18.0.0" }));
    expect((await screen.findByTestId("loomwright-settings-cleanup-why")).textContent).toMatch(/has no cleanup setting/);
    expect(screen.queryByTestId("loomwright-settings-cleanup-value")).toBeNull();
  });
});
