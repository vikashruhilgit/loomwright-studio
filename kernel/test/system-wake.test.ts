// The Mac's sleep, read as the Mac reports it. Live, 2026-12-26: the battery ran out during a run, the Mac hibernated from
// 14:27:14 to 15:13:19 (+05:30, `pmset -g log`: "Entering Sleep state due to 'Low Power Sleep' … 2765 secs", then "Wake
// from Hibernate"), and the kernel recorded event 158201 as `pause`, as it had all 216 gaps since 2026-12-15.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseAsleepSinceBoot, parseBattery, parseRootDomain } from "../src/health/power.js";
import { asleepMsBetween, detectSystemWake, parseOsSleep } from "../src/loop/system-wake.js";
import { Store } from "../src/store/index.js";

/** `sysctl -n kern.sleeptime kern.waketime` on the owner's Mac after that wake, byte for byte. */
const LIVE_OS_SLEEP = "{ sec = 1798275443, usec = 644196 } Sat Dec 26 14:27:23 2026\n{ sec = 1798278195, usec = 585276 } Sat Dec 26 15:13:15 2026\n";
/** Event 158201's own last tick and first tick after. */
const LIVE_LAST_TICK = "2026-12-26T08:57:15.668Z";
const LIVE_NEXT_TICK = "2026-12-26T09:43:21.057Z";

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "system-wake-"));
  store = new Store({ dataDir: dir });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the live hibernation of 2026-12-26", () => {
  it("reads the OS's sleep and wake times, not the sleep time's microseconds", () => {
    expect(parseOsSleep(LIVE_OS_SLEEP)).toEqual({ slept_at: "2026-12-26T08:57:23.000Z", woke_at: "2026-12-26T09:43:15.000Z" });
  });

  it("is a sleep, not a pause", () => {
    const os = () => parseOsSleep(LIVE_OS_SLEEP);
    detectSystemWake(store, new Date(LIVE_LAST_TICK), { os });
    expect(detectSystemWake(store, new Date(LIVE_NEXT_TICK), { os })).toMatchObject({ kind: "sleep", gap_ms: 2_765_389 });
  });
});

describe("the counter macOS stops while the Mac sleeps", () => {
  // `sysctl kern.boottime kern.monotonicclock_usecs hw.tbfrequency` on the owner's Mac at 2026-12-26 15:25 (+05:30): its only
  // sleep since that boot was the hibernation above.
  const LIVE_CLOCK = "kern.boottime: { sec = 1798262074, usec = 521110 } Sat Dec 26 10:44:34 2026\nkern.monotonicclock_usecs: 52281858803985 338241390196\nhw.tbfrequency: 24000000\n";
  const AT = 1798262074521.11 + 16834209.889892578;

  it("gives the live hibernation's length within 30 s of the power log's 2,765 s", () => {
    const asleep = parseAsleepSinceBoot(LIVE_CLOCK, AT);
    expect(asleep).toBeGreaterThan(2_735_000);
    expect(asleep).toBeLessThan(2_795_000);
  });

  it("the live gap, both live readings together: one sleep, with the OS's own start and end", () => {
    let asleep: number | undefined = 0;
    const readers = { os: () => parseOsSleep(LIVE_OS_SLEEP), asleepSinceBoot: () => asleep };
    detectSystemWake(store, new Date(LIVE_LAST_TICK), readers);
    asleep = parseAsleepSinceBoot(LIVE_CLOCK, AT);
    expect(detectSystemWake(store, new Date(LIVE_NEXT_TICK), readers)).toMatchObject({ kind: "sleep", from: "2026-12-26T08:57:23.000Z", to: "2026-12-26T09:43:15.000Z", asleep_ms: 2_740_819 });
  });

  it("says nothing where the Mac does not give it", () => {
    expect(parseAsleepSinceBoot("", AT)).toBeUndefined();
    expect(parseAsleepSinceBoot("kern.boottime: { sec = 1798262074, usec = 521110 } x\n", AT)).toBeUndefined();
  });

  const HOUR = 3_600_000;
  const T0 = Date.parse("2026-12-25T21:00:00.000Z");
  const POWER = { lid_closed: true, plugged_in: false, battery_percent: 25, capabilities: 1 };

  it("calls a short-wake night's gap a sleep even when the OS's own times never move, and keeps the power reading", () => {
    let asleep = 5 * HOUR;
    const readers = { os: () => ({ slept_at: "2026-12-24T00:00:00.000Z", woke_at: "2026-12-24T01:00:00.000Z" }), asleepSinceBoot: () => asleep, power: () => POWER };
    detectSystemWake(store, new Date(T0), readers);
    asleep += 900_000;
    const wake = detectSystemWake(store, new Date(T0 + 928_000), readers);
    expect(wake).toEqual({ from: "2026-12-25T21:00:00.000Z", to: "2026-12-25T21:15:28.000Z", gap_ms: 928_000, kind: "sleep", asleep_ms: 900_000, power: POWER });
    expect(JSON.parse(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'system_wake_detected'").pluck().get() ?? "{}")).toEqual(wake);
  });

  it("calls a stalled kernel on an awake Mac a pause, and a short sleep before it is not counted in it", () => {
    let asleep = 0;
    const readers = { asleepSinceBoot: () => asleep };
    detectSystemWake(store, new Date(T0), readers);
    asleep += 100_000;
    expect(detectSystemWake(store, new Date(T0 + 110_000), readers)).toBeUndefined();
    expect(detectSystemWake(store, new Date(T0 + 260_000), readers)).toMatchObject({ kind: "pause", asleep_ms: 0 });
  });

  it("asleepMsBetween counts recorded sleep only, and only the part inside the stretch", () => {
    let asleep = 0;
    const readers = { asleepSinceBoot: () => asleep };
    detectSystemWake(store, new Date(T0), readers);
    asleep += HOUR;
    detectSystemWake(store, new Date(T0 + HOUR), readers);
    detectSystemWake(store, new Date(T0 + 2 * HOUR), readers);
    expect(asleepMsBetween(store, T0, T0 + 3 * HOUR)).toBe(HOUR);
    expect(asleepMsBetween(store, T0 + HOUR / 2, T0 + 3 * HOUR)).toBe(HOUR / 2);
    expect(asleepMsBetween(store, T0 + HOUR, T0 + 3 * HOUR)).toBe(0);
  });
});

describe("the lid, the charger and the battery", () => {
  it("reads what the owner's Mac printed on 2026-12-26", () => {
    expect(parseRootDomain('      "AppleClamshellCausesSleep" = No\n      "AppleClamshellState" = No\n      "System Capabilities" = 15\n')).toEqual({ lid_closed: false, capabilities: 15 });
    expect(parseBattery("Now drawing from 'AC Power'\n -InternalBattery-0 (id=22872163)\t13%; charging; 3:02 remaining present: true\n")).toEqual({ plugged_in: true, battery_percent: 13 });
  });

  it("reads a closed lid on battery, a Mac with neither, and says null for what is missing", () => {
    expect(parseRootDomain('"AppleClamshellState" = Yes')).toEqual({ lid_closed: true, capabilities: null });
    expect(parseBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t100%; discharging; (no estimate) present: true\n")).toEqual({ plugged_in: false, battery_percent: 100 });
    expect(parseBattery("Now drawing from 'AC Power'\n")).toEqual({ plugged_in: true, battery_percent: null });
    expect(parseBattery("")).toEqual({ plugged_in: null, battery_percent: null });
    expect(parseRootDomain("")).toEqual({ lid_closed: null, capabilities: null });
  });
});
