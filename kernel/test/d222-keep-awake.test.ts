// D222, part 5: the owner's keep-awake choice and its hold. The hold is a stand-in, except in the one test that asks
// macOS for it for a moment, tied to a child process it then kills.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engageKillSwitch, releaseKillSwitch } from "../src/api/kill-switch.js";
import { createAppWatch } from "../src/console/app-watch.js";
import { makePowerPart } from "../src/console/power.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { KEEP_AWAKE_FILE, caffeinateHold, createKeepAwake, isKeepAwakeBody, isKeepAwakeWrite } from "../src/health/keep-awake.js";
import type { KeepAwake, KeepAwakeChoice, KeepAwakeFacts, KeepAwakeView, KeepAwakeWrite } from "../src/health/keep-awake.js";
import { writePowerAlerts } from "../src/health/power-alerts.js";
import type { BatteryReading } from "../src/health/power.js";
import type { OpenRun } from "../src/health/power-runs.js";
import { createPowerWatch } from "../src/health/power-watch.js";
import { listNotifications } from "../src/notifications/record.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-27T10:00:00Z");
const APP = 4242;
const RUN = "/w/app|automate-1";
const CHARGER: KeepAwakeFacts = { plugged_in: true, battery_percent: 64, working: [] };

let env: ToolEnv;
let now: number;
let facts: KeepAwakeFacts;
let alive: Set<number>;
let appPid: number | undefined;
let held: boolean;
let keep: KeepAwake;
/** A kernel start: nothing is held, and no app has beaten yet. */
const kernelStart = (): void => {
  held = false;
  keep = createKeepAwake({ facts: () => facts, appPid: () => appPid, isAlive: (p) => alive.has(p), hold: { start: () => void (held = true), stop: () => void (held = false), held: () => held } });
};

beforeEach(() => {
  env = toolEnv("studio-d222-keep-");
  now = T0;
  facts = CHARGER;
  alive = new Set([APP]);
  appPid = APP;
  kernelStart();
});
afterEach(() => env.close());

const at = (): Date => new Date(now);
const put = (body: KeepAwakeWrite) => keep.write(env.store, body, at());
const choose = (choice: KeepAwakeChoice): KeepAwakeView => {
  const r = put({ choice });
  if (!r.ok) throw new Error(r.message);
  return r.keep_awake;
};
const later = (ms: number): KeepAwakeView => {
  now += ms;
  keep.step(env.store, at());
  return keep.view(env.store);
};
const events = (kind: string): unknown[] => env.store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind).map((p) => JSON.parse(p) as unknown);
const ends = (): unknown[] => events("keep_awake_ended");

describe("the four choices", () => {
  it("starts Off and holds nothing, whatever runs", () => {
    facts = { ...CHARGER, working: [RUN] };
    expect(later(HOUR)).toMatchObject({ choice: "off", on_battery: "pause", state: "off", holding: false, ends_at: null });
    expect(held).toBe(false);
  });

  it("While a run is working holds only then, and stays chosen", () => {
    expect(choose("run")).toMatchObject({ state: "ready", holding: false });
    facts = { ...CHARGER, working: [RUN] };
    expect(later(S)).toMatchObject({ state: "on", holding: true });
    facts = CHARGER;
    expect(later(24 * HOUR)).toMatchObject({ choice: "run", state: "ready", holding: false });
    expect(ends()).toEqual([]);
    expect(events("keep_awake_held")).toHaveLength(1);
    expect(events("keep_awake_released")).toHaveLength(1);
  });

  it("For 1 hour ends on time and goes back to the choice before", () => {
    choose("run");
    expect(choose("hour")).toMatchObject({ choice: "hour", state: "on", holding: true, ends_at: new Date(T0 + HOUR).toISOString() });
    expect(later(HOUR - S)).toMatchObject({ choice: "hour", holding: true });
    expect(later(S)).toMatchObject({ choice: "run", state: "ready", holding: false, ends_at: null });
    expect(ends()).toEqual([{ choice: "hour", why: "hour_over", back_to: "run" }]);
  });

  it("the hour goes on over a kernel restart, and is over after a sleep past its end", () => {
    choose("hour");
    later(20 * MIN);
    kernelStart();
    expect(later(S)).toMatchObject({ choice: "hour", holding: true, ends_at: new Date(T0 + HOUR).toISOString() });
    expect(later(5 * HOUR)).toMatchObject({ choice: "off", state: "off", holding: false });
    choose("hour");
    now += 2 * HOUR;
    kernelStart();
    expect(later(0)).toMatchObject({ choice: "off", holding: false });
    expect(held).toBe(false);
  });

  it("a clock set back never makes it longer than an hour", () => {
    choose("hour");
    expect(later(-3 * HOUR).ends_at).toBe(new Date(T0 - 2 * HOUR).toISOString());
  });

  it("an hour, then until, still goes back to the lasting choice", () => {
    choose("run");
    choose("hour");
    expect(choose("until")).toMatchObject({ choice: "until", ends_at: null });
    alive.clear();
    expect(later(S)).toMatchObject({ choice: "run" });
    choose("off");
    expect(held).toBe(false);
  });
});

describe("the battery", () => {
  const out = (battery_percent: number): KeepAwakeFacts => ({ plugged_in: false, battery_percent, working: [RUN] });

  it("pauses every choice until plugged in, while the hour keeps counting", () => {
    for (const choice of ["run", "hour", "until"] as const) {
      facts = { ...CHARGER, working: [RUN] };
      choose(choice);
      facts = out(80);
      expect(later(S)).toMatchObject({ choice, state: "paused", holding: false });
      facts = { ...CHARGER, working: [RUN] };
      expect(later(S)).toMatchObject({ choice, state: "on", holding: true });
    }
    choose("hour");
    facts = out(80);
    expect(later(HOUR)).toMatchObject({ choice: "run", state: "paused" });
  });

  it("keeps going until the owner's low mark when they chose so, and stays let go if the percent steps up", () => {
    put({ on_battery: "low" });
    facts = out(21);
    expect(choose("run")).toMatchObject({ on_battery: "low", state: "on", holding: true });
    facts = out(20);
    expect(later(S)).toMatchObject({ choice: "run", state: "low", holding: false });
    facts = out(21);
    expect(later(S)).toMatchObject({ state: "low" });
    writePowerAlerts(env.store, { low_percent: 10, alerts: "all" }, at());
    expect(later(S)).toMatchObject({ state: "on" });
    facts = out(10);
    later(S);
    facts = { ...CHARGER, battery_percent: 11, working: [RUN] };
    expect(later(S)).toMatchObject({ state: "on", holding: true });
  });

  it("the low mark ends an hour or until, and neither can start there", () => {
    for (const choice of ["hour", "until"] as const) {
      facts = CHARGER;
      later(S);
      choose(choice);
      facts = out(20);
      expect(later(S)).toMatchObject({ choice: "off", holding: false });
      expect(put({ choice })).toMatchObject({ ok: false, error: "battery_low", message: "The battery is at 20%. Plug in the Mac first." });
    }
    expect(ends()).toMatchObject([{ why: "low_battery" }, { why: "low_battery" }]);
    facts = { plugged_in: false, battery_percent: null, working: [] };
    expect(put({ choice: "hour" })).toMatchObject({ ok: false, message: "The battery is low. Plug in the Mac first." });
  });
});

describe("Studio quits, and the kill switch", () => {
  it("quitting ends an hour and until, and leaves While a run is working on", () => {
    facts = { ...CHARGER, working: [RUN] };
    choose("until");
    expect(later(24 * HOUR)).toMatchObject({ choice: "until", holding: true });
    alive.clear();
    expect(later(S)).toMatchObject({ choice: "off", holding: false });
    expect(ends()).toEqual([{ choice: "until", why: "app_gone", back_to: "off" }]);
    choose("run");
    expect(later(24 * HOUR)).toMatchObject({ choice: "run", holding: true });
  });

  it("an app opened again is not the one it was chosen in", () => {
    choose("until");
    appPid = APP + 1;
    alive.add(APP + 1);
    expect(later(S)).toMatchObject({ choice: "off" });
  });

  it("over a kernel restart it waits a minute for the app, and a pid alone is no proof", () => {
    choose("until");
    kernelStart();
    appPid = undefined;
    expect(later(S)).toMatchObject({ choice: "until", holding: true });
    appPid = APP;
    expect(later(HOUR)).toMatchObject({ choice: "until", holding: true });
    kernelStart();
    appPid = undefined;
    later(S);
    expect(later(MIN)).toMatchObject({ choice: "off", holding: false });
  });

  it("takes the first app it sees when none had beaten yet", () => {
    appPid = undefined;
    choose("until");
    appPid = APP;
    later(5 * S);
    expect(later(HOUR)).toMatchObject({ choice: "until" });
    alive.clear();
    expect(later(S)).toMatchObject({ choice: "off" });
  });

  it("the app's last beat is known, also after it closed", async () => {
    const watch = createAppWatch();
    expect(watch.lastPid()).toBeUndefined();
    const beat = (body: unknown) => watch.routes[0]?.handler({ store: env.store, now: at, body, caller: { client: "app" } } as unknown as ContributedRouteRequest);
    await beat({ pid: APP });
    await beat({ pid: APP, closing: true });
    expect(watch.lastPid()).toBe(APP);
  });

  it("the kill switch lets go, ends an hour, and leaves While a run is working chosen", () => {
    facts = { ...CHARGER, working: [RUN] };
    choose("run");
    choose("hour");
    engageKillSwitch(env.store, at().toISOString());
    expect(later(S)).toMatchObject({ choice: "run", state: "ready", holding: false });
    expect(ends()).toMatchObject([{ why: "kill_switch" }]);
    expect(put({ choice: "until" })).toMatchObject({ ok: false, error: "kill_switch" });
    releaseKillSwitch(env.store, at().toISOString());
    expect(later(S)).toMatchObject({ choice: "run", state: "on", holding: true });
  });
});

describe("the offer", () => {
  const working = (...runs: string[]): void => void (facts = { ...CHARGER, working: runs });

  it("comes once per run while the choice is Off, and any answer settles it", () => {
    expect(keep.view(env.store).offer).toBe(false);
    working(RUN);
    expect(keep.view(env.store).offer).toBe(true);
    put({ offer: "declined" });
    expect(keep.view(env.store)).toMatchObject({ choice: "off", offer: false });
    kernelStart();
    expect(keep.view(env.store).offer).toBe(false);
    working("/w/app|automate-2");
    expect(keep.view(env.store).offer).toBe(true);
    expect(choose("run").offer).toBe(false);
    expect(choose("off").offer).toBe(false);
  });

  it("does not come for a run without its file yet, where it would only pause, or when all is stopped", () => {
    working("/w/app|");
    expect(keep.view(env.store).offer).toBe(false);
    facts = { plugged_in: false, battery_percent: 80, working: [RUN] };
    expect(keep.view(env.store).offer).toBe(false);
    put({ on_battery: "low" });
    expect(keep.view(env.store).offer).toBe(true);
    engageKillSwitch(env.store, at().toISOString());
    expect(keep.view(env.store).offer).toBe(false);
  });
});

it("a damaged file is Off: a timed choice without its times would never end", () => {
  choose("off");
  for (const bad of ["{", "null", "[]", `{"choice":"on"}`, `{"choice":"until"}`, `{"choice":"hour","set_at":"${at().toISOString()}"}`]) {
    writeFileSync(join(env.store.dataDir, KEEP_AWAKE_FILE), bad);
    expect(later(S)).toMatchObject({ choice: "off", on_battery: "pause", holding: false });
  }
});

it("a hold macOS refused is not claimed", () => {
  keep = createKeepAwake({ facts: () => facts, appPid: () => APP, isAlive: () => true, hold: { start: () => undefined, stop: () => undefined, held: () => false } });
  expect(choose("until")).toMatchObject({ state: "on", holding: false });
});

describe("the route", () => {
  it("is the owner's: one change at a time, never a session's", async () => {
    const part = makePowerPart({ power: async () => undefined, runs: () => [], appPid: () => APP, isAlive: () => true, hold: { start: () => void (held = true), stop: () => void (held = false), held: () => held } });
    const route = (path: string) => part.routes.find((r) => r.path === path && (path !== "/power" || r.method === "GET"));
    const send = async (path: string, body: unknown, client = "app") => (await route(path)?.handler({ store: env.store, now: at, body, caller: { client }, params: {}, query: {} } as unknown as ContributedRouteRequest)) as { status: number; body: { keep_awake?: KeepAwakeView } };
    expect((await send("/power/keep-awake", { choice: "until" }, "session")).status).toBe(403);
    for (const bad of [null, {}, [], { choice: "x" }, { on_battery: "x" }, { offer: "yes" }, { choice: "run", on_battery: "low" }]) {
      expect(isKeepAwakeBody(bad)).toBe(false);
      expect((await send("/power/keep-awake", bad)).status).toBe(400);
    }
    expect(await send("/power/keep-awake", { choice: "until" })).toMatchObject({ status: 200, body: { keep_awake: { choice: "until", holding: true } } });
    expect((await send("/power", undefined, "session")).body.keep_awake).toMatchObject({ choice: "until", on_battery: "pause", state: "on" });
    expect(JSON.parse(readFileSync(join(env.store.dataDir, KEEP_AWAKE_FILE), "utf8"))).toMatchObject({ choice: "until", app_pid: APP });
    engageKillSwitch(env.store, at().toISOString());
    expect((await send("/power/keep-awake", { choice: "hour" })).status).toBe(409);
    expect([isKeepAwakeWrite("PUT", "/power/keep-awake"), isKeepAwakeWrite("GET", "/power")]).toEqual([true, false]);
  });
});

describe("the warnings with keep awake on and no run", () => {
  const BATTERY: BatteryReading = { lid_closed: false, plugged_in: false, battery_percent: 35, minutes_left: 50, charging: false, capabilities: 15 };
  let power: BatteryReading;
  let runs: readonly OpenRun[];
  let watch: ReturnType<typeof createPowerWatch>;
  const pass = async (ms: number): Promise<void> => {
    for (const end = now + ms; now < end; ) {
      now += 15 * S;
      await watch.look(env.store, at());
      keep.step(env.store, at());
    }
  };
  const alerts = () => listNotifications(env.store, 50).map((n) => [n.source, n.title, n.body]).reverse();

  beforeEach(() => {
    power = BATTERY;
    runs = [];
    watch = createPowerWatch({ power: async () => power, runs: () => runs, keepAwake: (store) => keep.view(store) });
    keep = createKeepAwake({ facts: watch.facts, appPid: () => APP, isAlive: () => true, hold: { start: () => void (held = true), stop: () => void (held = false), held: () => held } });
  });

  it("tells the owner to plug in, then that keep awake has stopped", async () => {
    choose("until");
    await pass(2 * MIN);
    expect(held).toBe(false);
    expect(watch.view()).toMatchObject({ run_working: false, warnings: [{ kind: "unplugged" }] });
    power = { ...BATTERY, battery_percent: 20, minutes_left: 30 };
    await pass(5 * MIN);
    expect(alerts()).toEqual([
      ["kernel:power", "Plug in the Mac", "Keep awake is on, and the Mac is on battery: 35%, about 50 minutes."],
      ["kernel:power", "Plug in the Mac now: 20% left", "About 30 minutes until it sleeps. Keep awake has stopped."],
    ]);
    expect(keep.view(env.store).choice).toBe("off");
    expect(events("power_stretch_ended")).toMatchObject([{ why: "keep_awake_ended" }]);
    expect(watch.view()?.warnings).toEqual([]);
  });

  it("a stretch ends for whichever ended last, the run or keep awake", async () => {
    const run: OpenRun = { checkout: "/w/app", run_id: "automate-1", workspace_id: 3, parallel: true, working: true, starts: [now] };
    for (const last of ["keep_awake_ended", "run_ended"]) {
      runs = [run];
      await pass(2 * MIN);
      choose("until");
      await pass(MIN);
      if (last === "run_ended") choose("off");
      else runs = [];
      await pass(MIN);
      runs = [];
      choose("off");
      await pass(MIN);
    }
    expect(events("power_stretch_ended")).toMatchObject([{ why: "keep_awake_ended" }, { why: "run_ended" }]);
  });

  it("While a run is working brings no warning by itself, and is named in a run's low alert", async () => {
    choose("run");
    await pass(HOUR);
    expect(alerts()).toEqual([]);
    runs = [{ checkout: "/w/app", run_id: "automate-1", workspace_id: 3, parallel: true, working: true, starts: [now] }];
    power = { ...BATTERY, battery_percent: 11, minutes_left: 14 };
    await pass(2 * MIN);
    expect(alerts()).toEqual([["kernel:power:lanes:3:automate-1", "Plug in the Mac now: 11% left", "About 14 minutes until it sleeps and the run stops. Keep awake has stopped."]]);
    expect(keep.view(env.store)).toMatchObject({ choice: "run", state: "low" });
  });

  it("a run that can't be read keeps nothing awake", async () => {
    power = { ...BATTERY, plugged_in: true };
    runs = [{ checkout: "/w/app", run_id: "automate-1", workspace_id: 3, parallel: true, working: true, starts: [now] }];
    let broken = false;
    watch = createPowerWatch({ power: async () => power, runs: () => (broken ? (JSON.parse("{") as never) : runs) });
    keep = createKeepAwake({ facts: watch.facts, appPid: () => APP, isAlive: () => true, hold: { start: () => void (held = true), stop: () => void (held = false), held: () => held } });
    choose("run");
    await pass(15 * S);
    expect(held).toBe(true);
    broken = true;
    await expect(watch.look(env.store, at())).rejects.toThrow();
    expect(later(S)).toMatchObject({ state: "ready", holding: false });
  });
});

it.runIf(process.platform === "darwin")("macOS drops the real request when the process it is tied to is killed", async () => {
  const until = async (ok: () => boolean): Promise<void> => {
    for (let i = 0; i < 100 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(ok()).toBe(true);
  };
  const kernel = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const hold = caffeinateHold(kernel.pid);
  const asked = (): boolean => {
    const mine = execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").find((l) => l.includes(`caffeinate -i -w ${kernel.pid}`));
    return mine !== undefined && execFileSync("/usr/bin/pmset", ["-g", "assertions"], { encoding: "utf8" }).includes(`pid ${mine.trim().split(" ")[0]}(caffeinate)`);
  };
  try {
    hold.start(now);
    await until(asked);
    hold.stop();
    await until(() => !asked());
    hold.start(now);
    await until(asked);
    kernel.kill("SIGKILL");
    await until(() => !asked() && !hold.held());
  } finally {
    hold.stop();
    kernel.kill("SIGKILL");
  }
});
