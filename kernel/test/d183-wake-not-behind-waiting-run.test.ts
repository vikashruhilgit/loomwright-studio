// D183 (amends D55's checkout order): a live run's own coordinator wake never waits behind a queued NEW run that is
// itself waiting for that live run. That order is a deadlock: the new run starts only when the live run ends, and the
// live run can't go on without its coordinator.
//
// The live case (2026-12-23, checkout ~/studio-work/loomwright, run automate-2026-12-17-202218): queue row 16110 (the
// owner's archive-gaps start, a backlog run queued after its join timed out) waited `run_queued: run_live:
// automate-2026-12-17-202218`. Queue row 16111, that run's coordinator wake (lanes L26 stalled, L27 scope_hold),
// waited `run_queued: behind queued run 16110 in this checkout` from 17:12:19Z on. Neither could start. Before D183
// `queueGate` answered the wake `behind queued run <16110>`, so the first test below failed.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queueGate } from "../src/automate/run-queue.js";
import { enqueueEvent } from "../src/loop/index.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const LIVE = "2026-11-09-100000-stories";
const NOW = new Date("2026-12-23T17:12:19.000Z");

let tmp: string;
let store: Store;
let x: string;

const attribution = (checkout: string) => ({ repo: "o/x", checkout, workspace_id: 3, playbook: null, playbook_version: null, task: null, source_session: null, started_by: "owner" });

/** 16110's shape: the owner's page start of a new backlog run, queued as the join's fallback. */
const queueNewRun = (): number => enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: { kind: "backlog", ...attribution(x), backlog: join(x, "_BACKLOG.md") } } }).id;

/** 16111's shape: the live run's coordinator wake (D63), a resume of that run. */
const queueWake = (runId = LIVE, wake: number | undefined = 7): number =>
  enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: runId, ...attribution(x), ...(wake === undefined ? {} : { coordinator_wake: wake }) } } }).id;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d183-wake-"));
  store = new Store({ dataDir: join(tmp, "data") });
  x = makeCheckout(tmp, "x", "https://github.com/o/x.git");
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("a live run's own wake never waits behind a new run that waits for it (queueGate)", () => {
  it("the live pair: the coordinator wake of the running run passes the queued new run ahead of it", () => {
    installRunFiles(x, "live");
    const newRun = queueNewRun();
    const wake = queueWake();
    // The new run waits for the live run, as before.
    expect(queueGate(store, newRun, x, NOW)).toBeUndefined();
    // The wake is not held behind it.
    expect(queueGate(store, wake, x, NOW)).toBeUndefined();
  });

  it("a resume that is not the running run's own still keeps its place behind an earlier queued run", () => {
    installRunFiles(x, "live");
    const newRun = queueNewRun();
    const other = queueWake("automate-some-other-run", undefined);
    expect(queueGate(store, other, x, NOW)).toBe(`behind queued run ${newRun} in this checkout`);
  });

  it("with nothing live, the checkout order is unchanged: a wake behind a new run that can start waits its turn", () => {
    const newRun = queueNewRun();
    const wake = queueWake();
    expect(queueGate(store, wake, x, NOW)).toBe(`behind queued run ${newRun} in this checkout`);
  });
});
