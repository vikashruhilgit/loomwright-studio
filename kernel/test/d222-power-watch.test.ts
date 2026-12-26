// D222, part 4: the warnings to plug in the Mac. Every reading is a stand-in: nothing here asks this Mac for its power,
// and nothing changes a setting.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makePowerPart } from "../src/console/power.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { parseBatteryTime } from "../src/health/power.js";
import type { BatteryReading } from "../src/health/power.js";
import { isPowerAlertsWrite, readPowerAlerts, writePowerAlerts } from "../src/health/power-alerts.js";
import { readOpenRuns } from "../src/health/power-runs.js";
import type { OpenRun } from "../src/health/power-runs.js";
import { createPowerWatch, powerAlertText } from "../src/health/power-watch.js";
import { NO_REF, appendEvent } from "../src/loop/internal.js";
import { SYSTEM_WAKE_EVENT } from "../src/loop/system-wake.js";
import { listNotifications } from "../src/notifications/record.js";
import { resolvedPath } from "../src/protected-paths.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-26T18:00:00Z");
const BATTERY: BatteryReading = { lid_closed: false, plugged_in: false, battery_percent: 35, minutes_left: 50, charging: false, capabilities: 15 };
const CHARGER: BatteryReading = { ...BATTERY, plugged_in: true, minutes_left: null, charging: true };
const RUN: OpenRun = { checkout: "/w/app", run_id: "automate-2026-12-17-202218", workspace_id: 3, parallel: true, working: true, starts: [T0 - HOUR] };

let env: ToolEnv;
let now = T0;
let power: BatteryReading | undefined;
let runs: readonly OpenRun[];
let watch: ReturnType<typeof createPowerWatch>;
const fresh = () => createPowerWatch({ power: async () => power, runs: () => runs });

beforeEach(() => {
  env = toolEnv("studio-d222-power-");
  now = T0;
  power = BATTERY;
  runs = [RUN];
  watch = fresh();
});
afterEach(() => env.close());

/** `ms` go by awake, the watch looking every 15 s. */
async function pass(ms: number): Promise<void> {
  for (const end = now + ms; now < end; ) {
    now += 15 * S;
    await watch.look(env.store, new Date(now));
  }
}
/** The Mac sleeps for `ms`: nothing looks, and the kernel records the sleep on waking. */
async function sleep(ms: number): Promise<void> {
  const from = new Date(now).toISOString();
  now += ms;
  const to = new Date(now).toISOString();
  appendEvent(env.store, SYSTEM_WAKE_EVENT, NO_REF, { from, to, gap_ms: ms, kind: "sleep", asleep_ms: ms }, to);
  await watch.look(env.store, new Date(now));
}
const titles = (): string[] => listNotifications(env.store, 50).map((n) => n.title).reverse();
const kinds = (): string[] => (watch.view()?.warnings ?? []).map((w) => w.kind);
const events = (kind: string): unknown[] => env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p) as unknown);

describe("the charger out while a run works", () => {
  it("says it once, after one minute, and opens the run", async () => {
    await pass(MIN);
    expect(titles()).toEqual([]);
    expect(kinds()).toEqual([]);
    await pass(2 * HOUR);
    expect(titles()).toEqual(["Plug in the Mac"]);
    expect(kinds()).toEqual(["unplugged"]);
    expect(listNotifications(env.store, 1)[0]).toMatchObject({ source: "kernel:power:lanes:3:automate-2026-12-17-202218", body: "A run is working on battery: 35%, about 50 minutes." });
  });

  it("says nothing when it goes out and back in within the minute, however often", async () => {
    for (let i = 0; i < 10; i += 1) {
      power = BATTERY;
      await pass(45 * S);
      power = CHARGER;
      await pass(15 * S);
    }
    expect(titles()).toEqual([]);
    expect(events("power_stretch_started")).toEqual([]);
  });

  it("takes a charger back for under 10 minutes as the same stretch, and for 10 as its end", async () => {
    await pass(2 * MIN);
    power = CHARGER;
    await pass(9 * MIN);
    expect(kinds()).toEqual([]);
    power = BATTERY;
    await pass(5 * MIN);
    expect(kinds()).toEqual(["unplugged"]);
    expect(titles()).toHaveLength(1);
    power = CHARGER;
    await pass(11 * MIN);
    expect(events("power_stretch_ended")).toMatchObject([{ why: "plugged_in" }]);
    power = BATTERY;
    await pass(2 * MIN);
    expect(titles()).toEqual(["Plug in the Mac", "Plug in the Mac"]);
  });

  it("says low once more at the mark, and only that when it is low from the start", async () => {
    await pass(2 * MIN);
    power = { ...BATTERY, battery_percent: 20, minutes_left: 30 };
    await pass(HOUR);
    expect(titles()).toEqual(["Plug in the Mac", "Plug in the Mac now: 20% left"]);
    expect(kinds()).toEqual(["low"]);
    // macOS's percent can step back up.
    power = { ...BATTERY, battery_percent: 21 };
    await pass(MIN);
    power = { ...BATTERY, battery_percent: 19 };
    await pass(MIN);
    expect(titles()).toHaveLength(2);
    power = CHARGER;
    await pass(11 * MIN);
    power = { ...BATTERY, battery_percent: 12, minutes_left: null };
    await pass(HOUR);
    power = { ...BATTERY, battery_percent: 25 };
    await pass(MIN);
    expect(titles().slice(2)).toEqual(["Plug in the Mac now: 12% left"]);
  });

  it("repeats nothing after a kernel restart", async () => {
    await pass(2 * MIN);
    watch = fresh();
    await pass(10 * MIN);
    expect(titles()).toHaveLength(1);
    expect(kinds()).toEqual(["unplugged"]);
    expect(events("power_stretch_started")).toHaveLength(1);
  });
});

describe("no run working", () => {
  it("says nothing on battery, low or not, and nothing for a run that waits on the owner", async () => {
    runs = [];
    await pass(HOUR);
    runs = [{ ...RUN, working: false, starts: [] }];
    power = { ...BATTERY, battery_percent: 8 };
    await pass(HOUR);
    expect(titles()).toEqual([]);
    expect(watch.view()).toMatchObject({ run_working: false, warnings: [] });
  });

  it("goes quiet while the run waits, and is the same stretch when it works again; the run's end is its end", async () => {
    await pass(2 * MIN);
    runs = [{ ...RUN, working: false }];
    await pass(HOUR);
    expect(kinds()).toEqual([]);
    runs = [RUN];
    await pass(10 * MIN);
    expect(kinds()).toEqual(["unplugged"]);
    expect(titles()).toHaveLength(1);
    runs = [];
    await pass(MIN);
    expect(events("power_stretch_ended")).toMatchObject([{ why: "run_ended" }]);
    runs = [{ ...RUN, run_id: "next" }];
    await pass(MIN);
    expect(titles()).toHaveLength(2);
  });
});

describe("sleep", () => {
  it("says it once when the Mac is really awake, with the whole night in it, not in each short wake", async () => {
    await pass(5 * MIN);
    expect(titles()).toHaveLength(1);
    power = { ...BATTERY, lid_closed: true, battery_percent: 25, capabilities: 9 };
    for (let i = 0; i < 28; i += 1) {
      await sleep(15 * MIN);
      await pass(45 * S);
    }
    expect(titles()).toHaveLength(1);
    power = { ...BATTERY, battery_percent: 24, minutes_left: 33 };
    await sleep(17 * MIN);
    expect(titles()).toEqual(["Plug in the Mac", "Plug in the Mac and keep the lid open"]);
    expect(listNotifications(env.store, 1)[0]?.body).toBe("It keeps sleeping, so your run is barely moving. Asleep 7 h 17 min so far.");
    expect(kinds()).toEqual(["slept", "unplugged"]);
    expect(watch.view()?.sleep?.asleep_ms).toBe(7 * HOUR + 17 * MIN);
    await pass(5 * MIN);
    await sleep(12 * MIN);
    await pass(3 * MIN);
    expect(titles()).toHaveLength(2);
    await pass(30 * MIN);
    expect(kinds()).toEqual(["unplugged"]);
    await sleep(12 * MIN);
    await pass(MIN);
    expect(titles()).toHaveLength(3);
  });

  it("says it with the lid still closed once the Mac has been up for two minutes", async () => {
    power = { ...BATTERY, lid_closed: true };
    await sleep(20 * MIN);
    await pass(MIN + 30 * S);
    expect(titles()).toEqual([]);
    await pass(MIN);
    expect(titles()).toContain("Open the lid and plug in the Mac");
  });

  it("says nothing for under 10 minutes, for a run that started after, or with no run working", async () => {
    power = CHARGER;
    await sleep(9 * MIN);
    await pass(40 * MIN);
    runs = [{ ...RUN, starts: [now + 20 * MIN] }];
    await sleep(20 * MIN);
    await pass(40 * MIN);
    runs = [];
    await sleep(20 * MIN);
    await pass(MIN);
    expect(titles()).toEqual([]);
  });

  it("starts the minute again after a sleep", async () => {
    await pass(45 * S);
    await sleep(3 * MIN);
    await pass(45 * S);
    expect(titles()).toEqual([]);
    await pass(30 * S);
    expect(titles()).toEqual(["Plug in the Mac"]);
  });
});

it("a Mac without a battery, or one that gives no reading, says nothing", async () => {
  power = { lid_closed: null, plugged_in: true, battery_percent: null, minutes_left: null, charging: false, capabilities: 15 };
  await pass(HOUR);
  power = { ...(power as BatteryReading), plugged_in: null };
  await pass(HOUR);
  power = undefined;
  await pass(HOUR);
  expect(titles()).toEqual([]);
  expect(watch.view()).toMatchObject({ power: null, warnings: [] });
});

describe("the owner's setting", () => {
  it("moves the mark, leaves only the low alert, or turns alerts off; the strip still says it", async () => {
    expect(readPowerAlerts(env.store.dataDir)).toEqual({ state: "unset", low_percent: 20, alerts: "all" });
    writePowerAlerts(env.store, { low_percent: 40, alerts: "off" }, new Date(now));
    await pass(5 * MIN);
    expect(titles()).toEqual([]);
    expect(kinds()).toEqual(["low"]);
    writePowerAlerts(env.store, { low_percent: 30, alerts: "low" }, new Date(now));
    await pass(5 * MIN);
    expect(titles()).toEqual([]);
    expect(kinds()).toEqual(["unplugged"]);
    power = { ...BATTERY, battery_percent: 30 };
    await pass(MIN);
    expect(titles()).toEqual(["Plug in the Mac now: 30% left"]);
    expect(writePowerAlerts(env.store, null, new Date(now))).toEqual({ state: "unset", low_percent: 20, alerts: "all" });
    writeFileSync(join(env.store.dataDir, "config", "power-alerts.json"), "{}");
    expect(readPowerAlerts(env.store.dataDir)).toEqual({ state: "invalid", low_percent: 20, alerts: "all" });
  });

  it("is written by the owner only, within its bounds", async () => {
    const put = makePowerPart({ power: async () => undefined, runs: () => [] }).routes[1];
    const send = async (body: unknown, client = "app") => (await put?.handler({ store: env.store, now: () => new Date(now), body, caller: { client }, params: {}, query: {} } as unknown as ContributedRouteRequest)) as { status: number; body: unknown };
    expect(await send({ low_percent: 30, alerts: "low" })).toEqual({ status: 200, body: { alerts: { state: "set", low_percent: 30, alerts: "low" } } });
    expect((await send({ low_percent: 10, alerts: "all" }, "session")).status).toBe(403);
    for (const bad of [null, {}, { low_percent: 4, alerts: "all" }, { low_percent: 51, alerts: "all" }, { low_percent: 20.5, alerts: "all" }, { low_percent: 20, alerts: "x" }]) expect((await send(bad)).status).toBe(400);
    expect(await send({ alerts: null })).toMatchObject({ status: 200, body: { alerts: { state: "unset" } } });
    expect(isPowerAlertsWrite("PUT", "/power/alerts")).toBe(true);
    expect(isPowerAlertsWrite("GET", "/power")).toBe(false);
  });
});

it("reads macOS's estimate only while the battery runs down", () => {
  const line = (rest: string): string => ` -InternalBattery-0 (id=1)\t35%; ${rest} present: true\n`;
  expect(parseBatteryTime(line("discharging; 0:50 remaining"))).toEqual({ minutes_left: 50, charging: false });
  expect(parseBatteryTime(line("discharging; 2:05 remaining"))).toEqual({ minutes_left: 125, charging: false });
  expect(parseBatteryTime(line("discharging; 0:00 remaining"))).toEqual({ minutes_left: null, charging: false });
  expect(parseBatteryTime(line("discharging; (no estimate)"))).toEqual({ minutes_left: null, charging: false });
  expect(parseBatteryTime(line("charging; 3:02 remaining"))).toEqual({ minutes_left: null, charging: true });
});

it("words an alert without what the Mac didn't say, and a sleep alert by what still needs doing", () => {
  expect(powerAlertText("unplugged", { ...BATTERY, minutes_left: null }, null).body).toBe("A run is working on battery: 35%.");
  const slept = { asleep_ms: HOUR, of_ms: 2 * HOUR };
  const title = (lid_closed: boolean, plugged_in: boolean): string => powerAlertText("slept", { ...BATTERY, lid_closed, plugged_in }, slept).title;
  expect([title(true, false), title(false, false), title(true, true), title(false, true)]).toEqual(["Open the lid and plug in the Mac", "Plug in the Mac and keep the lid open", "Open the Mac's lid", "Keep the Mac's lid open"]);
});

describe("which runs work", () => {
  const RUN_ID = "automate-2026-12-26-180000";
  const at = (): readonly OpenRun[] => readOpenRuns(env.store, new Date(now), () => undefined);
  const session = (status: string): void => {
    env.store.prepare("INSERT OR REPLACE INTO sessions (id, agent, status, cwd, started_at) VALUES (9, 'wright', ?, ?, ?)").run(status, env.checkout, new Date(T0).toISOString());
    env.store
      .prepare("INSERT OR IGNORE INTO work_steps (key, status, result_json) VALUES ('event:1:automate-run', 'done', ?)")
      .run(JSON.stringify({ session_id: 9 }));
  };

  it("a run without lanes works while its session does, not while it waits on a card or once it ended", () => {
    expect(at()).toEqual([]);
    session("running");
    expect(at()).toMatchObject([{ checkout: resolvedPath(env.checkout), working: true, parallel: false, starts: [T0] }]);
    env.store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json, status, requested_at) VALUES ('wright', 9, 'x', '{}', 'pending', ?)").run(new Date(T0).toISOString());
    expect(at()).toMatchObject([{ working: false }]);
    session("completed");
    expect(at()).toEqual([]);
  });

  it("a parallel run's coordinator alone is not work", () => {
    session("running");
    const dir = join(resolvedPath(env.checkout), ".supervisor", "automate");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${RUN_ID}.md`), `# Automate Run: x\n\n## Status: running\n\n## Queue\n- [ ] a.md\n`);
    env.store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 9, 'wright', 'x', ?)").run(resolvedPath(env.checkout), RUN_ID, new Date(T0).toISOString());
    expect(at()).toMatchObject([{ run_id: RUN_ID, parallel: true, working: false }]);
  });
});
