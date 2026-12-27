// @vitest-environment jsdom
// D222, part 4: the strip, the Power card and the battery alerts row, in the approved words.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, PowerAlertsSetting, PowerReading, PowerView, StudioBridge } from "../../api/contract";
import { linkTarget } from "../menubar/links";
import { PowerCard } from "./PowerCard";
import { PowerSection } from "./PowerSection";
import { PowerStrip } from "./PowerStrip";
import { cardText, stripText } from "./model";

afterEach(cleanup);

const MIN = 60_000;
const SLEPT = { asleep_ms: 437 * MIN, of_ms: 465 * MIN };
const BATTERY: PowerReading = { lid_closed: false, plugged_in: false, battery_percent: 35, minutes_left: 50, charging: false };
const CHARGER: PowerReading = { ...BATTERY, plugged_in: true, battery_percent: 64, minutes_left: null, charging: true };
const viewOf = (over: Partial<PowerView>): PowerView => ({ read_at: "2026-12-26T18:00:00Z", power: BATTERY, run_working: true, warnings: [], sleep: null, ...over });
const DEFAULT: PowerAlertsSetting = { state: "unset", low_percent: 20, alerts: "all" };

function bridge(power: PowerView | null, status = 200): { readonly api: StudioBridge; readonly puts: unknown[] } {
  const puts: unknown[] = [];
  let alerts = DEFAULT;
  const request = vi.fn(async (r: ApiRequest) => {
    if (r.method === "PUT") {
      puts.push(r.body);
      alerts = { state: "set", ...(r.body as Omit<PowerAlertsSetting, "state">) };
      return { ok: true, status: 200, body: { alerts } };
    }
    return status === 200 ? { ok: true, status, body: { power, alerts } } : { ok: false, status, body: { error: "not_found" } };
  });
  return { api: { request } as unknown as StudioBridge, puts };
}

describe("the strip", () => {
  it("says what to do first, in the approved words", () => {
    expect(stripText({ kind: "unplugged", key: "a", slept: null }, BATTERY)).toEqual({
      title: "Plug in the Mac.",
      text: "It is on battery at 35%, about 50 minutes, and a run is working. Keep the lid open too: closing it puts the Mac to sleep and the run stops moving.",
      close: "Hide",
    });
    expect(stripText({ kind: "low", key: "a", slept: null }, { ...BATTERY, battery_percent: 11, minutes_left: 14 })).toEqual({
      title: "Plug in the Mac now. The battery is at 11%, about 14 minutes left.",
      text: "When it runs out, the Mac sleeps and the run stops until you plug in. Finished work is kept.",
      close: null,
    });
    expect(stripText({ kind: "slept", key: "a", slept: SLEPT }, { ...BATTERY, battery_percent: 24 })).toEqual({
      title: "Plug in the Mac and keep the lid open.",
      text: "It was asleep for 7 h 17 min of the last 7 h 45 min, so this run barely moved. The run is working again now. The battery is at 24%.",
      close: "Close",
    });
  });

  it("leaves out an estimate macOS has not made, and asks only for what still needs doing", () => {
    expect(stripText({ kind: "unplugged", key: "a", slept: null }, { ...BATTERY, minutes_left: null }).text).toMatch(/^It is on battery at 35% and a run is working\./);
    expect(stripText({ kind: "slept", key: "a", slept: { asleep_ms: 12 * MIN, of_ms: 40 * MIN } }, CHARGER)).toMatchObject({ title: "Keep the lid open.", text: "The Mac was asleep for 12 min of the last 40 min, so this run was slowed. The run is working again now." });
  });

  it("closes one event, not the next, and stays closed on the next page", async () => {
    const both = viewOf({ warnings: [{ kind: "slept", key: "slept:1", slept: SLEPT }, { kind: "unplugged", key: "unplugged:1", slept: null }] });
    render(<PowerStrip api={bridge(both).api} />);
    expect((await screen.findByTestId("power-strip")).dataset.kind).toBe("slept");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("power-strip").dataset.kind).toBe("unplugged");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("power-strip")).toBeNull();
    cleanup();
    render(<PowerStrip api={bridge(viewOf({ warnings: [{ kind: "unplugged", key: "unplugged:2", slept: null }, ...both.warnings] })).api} />);
    expect((await screen.findByTestId("power-strip")).dataset.kind).toBe("unplugged");
  });

  it("shows nothing with nothing to say, or on a kernel without the route", async () => {
    for (const b of [bridge(viewOf({ power: CHARGER, run_working: null })), bridge(null), bridge(null, 404)]) {
      render(<PowerStrip api={b.api} />);
      await waitFor(() => expect(b.api.request).toHaveBeenCalled());
      expect(screen.queryByTestId("power-strip")).toBeNull();
      cleanup();
    }
  });
});

describe("the Power card", () => {
  it("says how the Mac is powered, what to do, and the last sleep", async () => {
    const at = (h: number, m: number): string => new Date(2026, 11, 26, h, m).toISOString();
    render(<PowerCard api={bridge(viewOf({ power: { ...BATTERY, battery_percent: 24, minutes_left: 33 }, sleep: { asleep_ms: SLEPT.asleep_ms, from: at(3, 2), to: at(10, 42) } })).api} />);
    expect((await screen.findByTestId("health-power")).textContent).toBe("PowerOn battery, 24%About 33 minutes left. A run is working, so plug in the Mac.Lid open. Asleep for 7 h 17 min, from 03:02 to 10:42.");
  });

  it("says only what is known: charging, full, no run, no battery, no reading", () => {
    expect(cardText(viewOf({ power: CHARGER, run_working: null }))).toEqual({ value: "Charging, 64%", detail: null, quiet: "Lid open." });
    expect(cardText(viewOf({ power: { ...CHARGER, charging: false, battery_percent: 100 } })).value).toBe("Plugged in, 100%");
    expect(cardText(viewOf({ run_working: false })).detail).toBe("About 50 minutes left.");
    expect(cardText(viewOf({ power: { ...CHARGER, lid_closed: null, charging: false, battery_percent: null } }))).toEqual({ value: "Plugged in", detail: "This Mac has no battery.", quiet: null });
    expect(cardText(viewOf({ power: null })).value).toBe("No reading");
  });
});

describe("Settings, This Mac, Power", () => {
  it("saves the percent on leaving the field and the choice at once, and refuses a percent out of range", async () => {
    const { api, puts } = bridge(viewOf({ power: CHARGER }));
    render(<PowerSection api={api} offline={false} active />);
    expect((await screen.findByTestId("settings-power-caption")).textContent).toBe("While a run works, and once after the Mac slept through one. Charging now, 64%.");
    const low = screen.getByTestId<HTMLInputElement>("settings-power-low");
    expect(low.value).toBe("20");
    fireEvent.change(low, { target: { value: "3" } });
    fireEvent.blur(low);
    expect(screen.getByText("5 to 50")).toBeTruthy();
    expect(puts).toEqual([]);
    fireEvent.change(low, { target: { value: "30" } });
    fireEvent.blur(low);
    await waitFor(() => expect(puts).toEqual([{ low_percent: 30, alerts: "all" }]));
    await waitFor(() => expect(screen.getByTestId<HTMLSelectElement>("settings-power-alerts").disabled).toBe(false));
    fireEvent.change(screen.getByTestId("settings-power-alerts"), { target: { value: "off" } });
    await waitFor(() => expect(puts[1]).toEqual({ low_percent: 30, alerts: "off" }));
    await waitFor(() => expect(screen.getByTestId("settings-power-caption").textContent).toBe("No alerts. Studio still shows it on the page. Charging now, 64%."));
  });

  it("Enter saves the percent once, though locking the field also blurs it", async () => {
    const { api, puts } = bridge(viewOf({ power: CHARGER }));
    render(<PowerSection api={api} offline={false} active />);
    const low = await screen.findByTestId<HTMLInputElement>("settings-power-low");
    fireEvent.change(low, { target: { value: "30" } });
    fireEvent.submit(low.closest("form")!);
    expect(low.disabled).toBe(true);
    fireEvent.blur(low);
    // The browser's blur can also land after the reply, before React has drawn the unlocked field.
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(low.disabled).toBe(true);
    fireEvent.blur(low);
    await waitFor(() => expect(low.disabled).toBe(false));
    fireEvent.blur(low);
    expect(puts).toEqual([{ low_percent: 30, alerts: "all" }]);
    expect(low.value).toBe("30");
  });

  it("a late save of the percent doesn't undo the choice just made", async () => {
    const { api, puts } = bridge(viewOf({ power: CHARGER }));
    render(<PowerSection api={api} offline={false} active />);
    const low = await screen.findByTestId<HTMLInputElement>("settings-power-low");
    fireEvent.change(low, { target: { value: "35" } });
    fireEvent.change(screen.getByTestId("settings-power-alerts"), { target: { value: "off" } });
    fireEvent.blur(low);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    fireEvent.blur(low);
    await waitFor(() => expect(low.disabled).toBe(false));
    fireEvent.blur(low);
    expect(puts).toEqual([{ low_percent: 35, alerts: "off" }]);
    expect(screen.getByTestId<HTMLSelectElement>("settings-power-alerts").value).toBe("off");
  });

  it("a Mac without a battery has no percent to set", async () => {
    render(<PowerSection api={bridge(viewOf({ power: { ...CHARGER, battery_percent: null, charging: false } })).api} offline={false} active />);
    expect((await screen.findByTestId("settings-power-caption")).textContent).toContain("This Mac has no battery.");
    expect(screen.queryByTestId("settings-power-low")).toBeNull();
  });
});

it("a click on an alert opens the run it is about", () => {
  const open = (source: string) => linkTarget({ ok: true, status: 200, body: { notification: { source, title: "Plug in the Mac" } } } as never);
  expect(open("kernel:power:lanes:3:automate-2026-12-17-202218")).toEqual({ kind: "open", hash: "#/loomwright/3/lanes?run=automate-2026-12-17-202218" });
  expect(open("kernel:power:runs:3:automate-1")).toEqual({ kind: "open", hash: "#/loomwright/3/runs?run=automate-1" });
  expect(open("kernel:power")).toEqual({ kind: "open", hash: "#/health" });
  expect(open("kernel:power:lanes:3:../x")).toEqual({ kind: "stay" });
});
