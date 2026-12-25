// @vitest-environment jsdom
// D99: the wave PR switch in Merging and lanes. It shows Loomwright's value (its default said as such), saves only on the
// owner's Save through `PUT …/wave-mode`, shows Loomwright's refusal in words, and on an install that doesn't answer
// the key (18.22.0) shows why and no control.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { WaveModeView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { WaveSetting, useWaveRead } from "./WaveSetting";

afterEach(cleanup);

const available = (value: "on" | "off", source: "profile" | "default"): WaveModeView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "18.23.0" });

function kernel(first: WaveModeView): FakeBridge & { state: { wave: WaveModeView; sent: unknown[]; fresh: number } } {
  const fake = fakeBridge() as FakeBridge & { state: { wave: WaveModeView; sent: unknown[]; fresh: number } };
  fake.state = { wave: first, sent: [], fresh: 0 };
  fake.route("GET /loomwright/workspaces/:id/wave-mode", (req) => {
    if ((req.query as { fresh?: string } | undefined)?.fresh === "1") fake.state.fresh += 1;
    return ok({ workspace_id: 5, wave: fake.state.wave });
  });
  return fake;
}

function Harness({ fake }: { readonly fake: FakeBridge }) {
  return <WaveSetting api={fake.bridge} workspace={5} polled={useWaveRead(fake.bridge, 5, 10_000)} />;
}
const mount = (fake: FakeBridge) => render(<Harness fake={fake} />);

describe("PRs from lanes", () => {
  it("shows Loomwright's default as its default, and what it does", async () => {
    mount(kernel(available("on", "default")));
    expect((await screen.findByTestId("loomwright-settings-wave-now")).textContent).toBe("The lanes of a wave join into one PR, and you always merge that one. Loomwright's default.");
    const pick = screen.getByRole("combobox", { name: "PRs from lanes" }) as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => [o.value, o.textContent])).toEqual([
      ["off", "One PR for each lane"],
      ["on", "One PR for the whole wave (default)"],
    ]);
    expect(screen.getByTestId("loomwright-settings-wave").querySelector("[data-testid='loomwright-settings-repo']")?.textContent).toMatch(/for acme\/widgets/);
    expect((screen.getByTestId("loomwright-settings-wave-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("loomwright-settings-wave-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
  });

  it("saves off only on Save, through the one route, then shows what Loomwright now says", async () => {
    const fake = kernel(available("on", "default"));
    fake.route("PUT /loomwright/workspaces/:id/wave-mode", (req) => {
      fake.state.sent.push(req.body);
      fake.state.wave = available("off", "profile");
      return ok({ ok: true, wave: fake.state.wave });
    });
    mount(fake);
    const pick = (await screen.findByTestId("loomwright-settings-wave-value")) as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: "off" } });
    expect(fake.state.sent).toEqual([]);
    // The status shows what the pick does, and that it isn't saved; the consequence of off is in view before Save.
    expect(screen.getByTestId("loomwright-settings-wave-unsaved")).toBeTruthy();
    expect(screen.getByTestId("loomwright-settings-wave-now").textContent).toBe("Every lane opens its own PR. More checks and reviews run. Not saved yet. It counts for runs that start from now.");
    fireEvent.click(screen.getByTestId("loomwright-settings-wave-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-wave").getAttribute("data-value")).toBe("off"));
    expect(fake.state.sent).toEqual([{ value: "off" }]);
    expect(screen.getByTestId("loomwright-settings-wave-saved").textContent).toBe("Saved. It counts for runs that start from now.");
    expect(screen.getByTestId("loomwright-settings-wave-now").textContent).not.toMatch(/default/);
    expect(screen.getByTestId("loomwright-settings-wave-now").textContent).toBe("Every lane opens its own PR. More checks and reviews run. Set for this repo.");
  });

  it("shows Loomwright's refusal in words, and the value stays", async () => {
    const fake = kernel(available("on", "profile"));
    fake.route("PUT /loomwright/workspaces/:id/wave-mode", () => refused(409, "refused", "Loomwright didn't save it: automation_profile_refused — held writer lock"));
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-wave-value"), { target: { value: "off" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-wave-save"));
    expect((await screen.findByTestId("loomwright-settings-wave-problem")).textContent).toMatch(/held writer lock/);
    expect(screen.getByTestId("loomwright-settings-wave").getAttribute("data-value")).toBe("on");
  });

  it("a write held on an Approvals card (202) is never shown as saved, and the draft stays", async () => {
    const fake = kernel(available("on", "default"));
    fake.route("PUT /loomwright/workspaces/:id/wave-mode", () => ({ ok: true, status: 202, body: { ok: false, awaiting_approval: true, wave: fake.state.wave } }));
    mount(fake);
    fireEvent.change(await screen.findByTestId("loomwright-settings-wave-value"), { target: { value: "off" } });
    fireEvent.click(screen.getByTestId("loomwright-settings-wave-save"));
    expect((await screen.findByTestId("loomwright-settings-wave-saved")).textContent).toBe("Not saved yet: it waits for your approval in Approvals.");
    expect(screen.getByTestId("loomwright-settings-wave").getAttribute("data-value")).toBe("on");
    expect((screen.getByTestId("loomwright-settings-wave-value") as HTMLSelectElement).value).toBe("off");
  });

  it("an install without the key (18.22.0) shows why and no control; Read it again asks for a fresh read", async () => {
    const fake = kernel({ state: "absent", why: "This Loomwright (18.22.0) has no wave PR setting. Loomwright's wave PR setting comes in a release after 18.22.0; update Loomwright to set it here.", plugin_version: "18.22.0" });
    mount(fake);
    expect((await screen.findByTestId("loomwright-settings-wave-why")).textContent).toMatch(/18\.22\.0\) has no wave PR setting/);
    expect(screen.queryByTestId("loomwright-settings-wave-value")).toBeNull();
    expect(screen.queryByTestId("loomwright-settings-wave-save")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-settings-wave-refresh"));
    await waitFor(() => expect(fake.state.fresh).toBe(1));
  });

  it("says it is reading while Loomwright's read runs", async () => {
    mount(kernel({ state: "reading", plugin_version: "18.23.0" }));
    expect((await screen.findByTestId("loomwright-settings-wave-state")).textContent).toMatch(/Reading this setting…/);
  });

  it("not read: says what Loomwright will do is not known, with no picker", async () => {
    const fake = kernel(available("on", "default"));
    fake.route("GET /loomwright/workspaces/:id/wave-mode", () => refused(500, "boom", "no"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-wave-state").textContent).toContain("Can't read this setting. What Loomwright will do is not known here."));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
