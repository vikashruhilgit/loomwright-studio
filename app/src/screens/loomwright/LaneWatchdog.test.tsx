// @vitest-environment jsdom
// D87's lane watchdog, on the Loomwright overview beside the run limit: one machine setting with one control. Its period
// and action are the owner's (invariant 1): unset shows the default that runs, a save writes exactly
// `PUT /automate/lane-watchdog`, "Use the default" sends `{setting: null}`, and a refusal shows in words.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { LaneWatchdog, WATCHDOG_ACTION_SHORT, WATCHDOG_ACTION_WORDS } from "./LaneWatchdog";
import { refused } from "./test-fixtures";

afterEach(cleanup);

const kernel = (): FakeBridge => fakeBridge();
const mount = (fake: FakeBridge) => render(<LaneWatchdog api={fake.bridge} pollMs={10_000} />);

describe("the overview's stuck lanes", () => {
  // D87: the lane watchdog's period and action are the owner's (invariant 1); unset shows the default that runs.
  it("shows the default that runs while unset, saves the owner's minutes and action, and goes back to the default", async () => {
    const fake = kernel();
    const DEFAULT = { after_minutes: 20, action: "wake_or_card" as const };
    let stored: { after_minutes: number; action: "wake_or_card" | "card" | "off" } | null = null;
    const view = () => ({ state: stored === null ? ("unset" as const) : ("set" as const), after_minutes: stored?.after_minutes ?? null, action: stored?.action ?? null, effective: stored ?? DEFAULT, default: DEFAULT });
    const puts: unknown[] = [];
    fake.route("GET /automate/lane-watchdog", () => ok({ setting: view(), waits: [] }));
    fake.route("PUT /automate/lane-watchdog", (req) => {
      puts.push(req.body);
      const b = req.body as { after_minutes?: number; action?: "card"; setting?: null };
      stored = b.setting === null ? null : { after_minutes: b.after_minutes as number, action: b.action as "card" };
      return ok({ setting: view() });
    });
    mount(fake);
    // D139: the controls show the period and the action; the status says only where they come from.
    expect((await screen.findByTestId("loomwright-lane-watchdog-now")).textContent).toBe("Not set, so the default runs.");
    expect((screen.getByTestId("loomwright-lane-watchdog-minutes") as HTMLInputElement).value).toBe("20");
    expect((screen.getByTestId("loomwright-lane-watchdog-action") as HTMLSelectElement).value).toBe("wake_or_card");
    expect((screen.getByTestId("loomwright-lane-watchdog-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("loomwright-lane-watchdog-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("false");
    expect(screen.queryByTestId("loomwright-lane-watchdog-default")).toBeNull();
    fireEvent.change(screen.getByTestId("loomwright-lane-watchdog-minutes"), { target: { value: "45" } });
    fireEvent.change(screen.getByTestId("loomwright-lane-watchdog-action"), { target: { value: "card" } });
    expect(screen.getByTestId("loomwright-lane-watchdog-save").closest("[data-shown]")?.getAttribute("data-shown")).toBe("true");
    fireEvent.click(screen.getByTestId("loomwright-lane-watchdog-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-lane-watchdog-now").textContent).toBe("Set by you. Use the default"));
    expect((screen.getByTestId("loomwright-lane-watchdog-minutes") as HTMLInputElement).value).toBe("45");
    expect((screen.getByTestId("loomwright-lane-watchdog-action") as HTMLSelectElement).value).toBe("card");
    fireEvent.click(screen.getByTestId("loomwright-lane-watchdog-default"));
    await waitFor(() => expect(screen.getByTestId("loomwright-lane-watchdog-form").getAttribute("data-state")).toBe("unset"));
    expect(puts).toEqual([{ after_minutes: 45, action: "card" }, { setting: null }]);
  });

  it("is a machine section that says it applies to every project, and shows a refused save in words", async () => {
    const fake = kernel();
    const DEFAULT = { after_minutes: 20, action: "wake_or_card" as const };
    fake.route("GET /automate/lane-watchdog", () => ok({ setting: { state: "unset", after_minutes: null, action: null, effective: DEFAULT, default: DEFAULT }, waits: [] }));
    fake.route("PUT /automate/lane-watchdog", () => refused(403, "session_refused", "only the owner sets this"));
    mount(fake);
    const section = await screen.findByTestId("loomwright-lane-watchdog");
    // D130: the row's title is "Stuck lanes"; the machine section's header says it applies to every project, and the
    // explanation (behind About) still says so in full.
    expect(section.querySelector("h3")?.textContent).toBe("Stuck lanes");
    const about = document.getElementById(screen.getByTestId("loomwright-lane-watchdog-about").getAttribute("aria-controls") ?? "");
    expect(about?.textContent).toContain("across every project; no project has its own");
    // D139: the picker names each action shortly; About says each in full, word for word.
    for (const [a, words] of Object.entries(WATCHDOG_ACTION_WORDS)) expect(about?.textContent).toContain(`${WATCHDOG_ACTION_SHORT[a as keyof typeof WATCHDOG_ACTION_SHORT]}: ${words}.`);
    expect([...(screen.getByTestId("loomwright-lane-watchdog-action") as HTMLSelectElement).options].map((o) => [o.textContent, o.title])).toEqual(Object.entries(WATCHDOG_ACTION_WORDS).map(([a, w]) => [WATCHDOG_ACTION_SHORT[a as keyof typeof WATCHDOG_ACTION_SHORT], w]));
    // D91: the same period covers a whole run that has gone still, and says so.
    expect(screen.getByTestId("loomwright-lane-watchdog-runs").textContent).toContain("a whole run that has gone still");
    fireEvent.change(await screen.findByTestId("loomwright-lane-watchdog-minutes"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("loomwright-lane-watchdog-save"));
    expect((await screen.findByRole("alert")).textContent).toBe("only the owner sets this. Nothing was changed.");
  });
});
