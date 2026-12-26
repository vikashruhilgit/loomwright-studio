// The Mac's sleep, read as the Mac reports it. Live, 2026-12-26: the battery ran out during a run, the Mac hibernated from
// 14:27:14 to 15:13:19 (+05:30, `pmset -g log`: "Entering Sleep state due to 'Low Power Sleep' … 2765 secs", then "Wake
// from Hibernate"), and the kernel recorded event 158201 as `pause`, as it had all 216 gaps since 2026-12-15.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectSystemWake, parseOsSleep } from "../src/loop/system-wake.js";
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
    detectSystemWake(store, new Date(LIVE_LAST_TICK), os);
    expect(detectSystemWake(store, new Date(LIVE_NEXT_TICK), os)).toMatchObject({ kind: "sleep", gap_ms: 2_765_389 });
  });
});
