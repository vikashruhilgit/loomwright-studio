// Phase 8 item 28c: a run the owner retired is never `live` or `parked` to the kernel,
// whatever its run file still reads. Observed 2026-12-03: run `20261124-133823` was
// retired (event 51521), its file still read `## Status: running`, and both ticket
// sessions read `kernel_automate_state` = live and started nothing.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readActiveRunState, recordRunRetired } from "../src/automate/retired-runs.js";
import { createAutomateRunnerTools } from "../src/automate/runner.js";
import { readRunState, summarizeRuns } from "../src/automate/run-state.js";
import { LIVE_RUN_ID, PARKED_RUN_ID, installRunFiles, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";
import { toolEnv } from "./fixtures/loomwright-run-files/harness.js";
import type { ToolEnv } from "./fixtures/loomwright-run-files/harness.js";

const tools = createAutomateRunnerTools();
let env: ToolEnv;
let live: { playbook: number };

beforeEach(() => {
  env = toolEnv();
  live = { playbook: env.playbook("live") };
});

afterEach(() => {
  env.close();
});

const state = async (): Promise<Record<string, unknown>> => {
  const answer = await env.call(tools, "kernel_automate_state", { repo: "o/r" }, live);
  if (answer.isError) throw new Error(`expected an answer, got an error: ${answer.text}`);
  return answer.value as Record<string, unknown>;
};

const retire = (runId: string): void => {
  recordRunRetired(env.store, { checkout: env.checkout, run_id: runId, items: [] }, "2026-12-02T14:10:48.929Z");
};

describe("28c: a retired run no longer reads live or parked", () => {
  it("a retired run whose file still reads running is idle to kernel_automate_state (the 2026-12-03 walk shape)", async () => {
    installRunFiles(env.checkout, "live");
    expect(await state()).toMatchObject({ state: "live", run_id: LIVE_RUN_ID });
    retire(LIVE_RUN_ID);
    // Loomwright's file is untouched: the raw read still sees it running.
    expect(summarizeRuns(readRunState(env.checkout) as Extract<ReturnType<typeof readRunState>, { ok: true }>).state).toBe("live");
    expect(await state()).toEqual({ repo: "o/r", state: "idle", run_id: null, parked: [] });
  });

  it("a retired paused run's parked item is no longer listed", async () => {
    installRunFiles(env.checkout, "parked");
    expect(await state()).toMatchObject({ state: "parked" });
    retire(PARKED_RUN_ID);
    expect(await state()).toEqual({ repo: "o/r", state: "idle", run_id: null, parked: [] });
  });

  it("retiring one run leaves another live run live", async () => {
    installRunFiles(env.checkout, "live", "parked");
    retire(PARKED_RUN_ID);
    expect(await state()).toMatchObject({ state: "live", run_id: LIVE_RUN_ID, parked: [] });
  });

  it("a live run lock still blocks, retired or not: it is a run running now", () => {
    installRunFiles(env.checkout, "live");
    retire(LIVE_RUN_ID);
    writeRunLock(env.checkout, process.pid);
    const read = readActiveRunState(env.store, env.checkout);
    if (!read.ok) throw new Error("unreadable");
    expect(read.runs).toEqual([]);
    expect(summarizeRuns(read)).toMatchObject({ state: "live", run_id: null });
  });

  it("a retire in another checkout changes nothing here", async () => {
    installRunFiles(env.checkout, "live");
    recordRunRetired(env.store, { checkout: `${env.checkout}-other`, run_id: LIVE_RUN_ID, items: [] }, "2026-12-02T14:10:48.929Z");
    expect(await state()).toMatchObject({ state: "live", run_id: LIVE_RUN_ID });
  });
});
