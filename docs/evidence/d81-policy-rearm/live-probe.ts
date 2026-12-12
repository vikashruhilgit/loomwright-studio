// D81 live-case probe. Classifies the live run automate-2026-12-09-005520 with the kernel's own D81 code, read-only:
// it never opens the live store. Take a snapshot first, with the sqlite3 CLI in read-only mode:
//   sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup '<dir>/data/studio.db'"
// then, from kernel/:
//   npx tsx ../docs/evidence/d81-policy-rearm/live-probe.ts <dir>/data <kernel start ISO>[,<another>…] [parent run id]
// Each start time is classified (`policyRearm`); the last one is then applied (`applyWake`, twice: the dedupe).
// The lane states are the ones the kernel itself holds as current for the run (`seenKeys`); the probe does not run
// Loomwright's `lane-status`. `applyWake` then runs against the SNAPSHOT only (its queue row and events land there).
import { applyWake, policyRearm, seenKeys, wakeBlock } from "../../../kernel/src/loomwright/coordinator-wake.js";
import type { WakeDoc } from "../../../kernel/src/loomwright/coordinator-wake.js";
import { openLaneRuns } from "../../../kernel/src/loomwright/lane-watch.js";
import { Store } from "../../../kernel/src/store/index.js";

const [dataDir, startedIso, runId = "automate-2026-12-09-005520"] = process.argv.slice(2);
if (dataDir === undefined || startedIso === undefined) throw new Error("usage: live-probe.ts <snapshot data dir> <kernel start ISO> [run id]");
const starts = startedIso.split(",").map((t) => new Date(t));
const kernelStartedAt = starts[starts.length - 1] as Date;
const store = new Store({ dataDir });
const run = openLaneRuns(store).find((r) => r.parent_run_id === runId);
if (run === undefined) throw new Error(`no open linked run ${runId}`);
const keys = [...seenKeys(store, run.id)].sort();
const doc: WakeDoc = {
  run_status: "running",
  lanes: keys.flatMap((k) => {
    const m = /^state (L\d+) (\S+)$/.exec(k);
    return m === null ? [] : [{ lane: m[1] as string, state: m[2] as string }];
  }),
  // A merged wave the kernel holds as seen stays merged (Loomwright's resumer owns it; D81 never re-arms it).
  waves: keys.flatMap((k) => {
    const m = /^wave (\S+) merged$/.exec(k);
    return m === null ? [] : [{ pr: m[1] as string, state: "merged", lanes: [] }];
  }),
};
const getSession = (id: number): { status: string } | undefined => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const deps = { getSession, now: () => new Date(), killSwitchEngaged: () => false, holderAlive: () => true };
const report = {
  run: { lane_run: run.id, parent_run_id: run.parent_run_id, coordinator_session: run.coordinator_session, checkout: run.checkout },
  seen_keys: keys,
  block: wakeBlock(store, run, doc, deps) ?? null,
  classified: starts.map((t) => ({ kernel_started_at: t.toISOString(), rearm: policyRearm(store, run, doc, keys, { kernelStartedAt: t }) ?? null })),
  apply_on_snapshot: applyWake(store, run, doc, { ...deps, kernelStartedAt }),
  apply_again_on_snapshot: applyWake(store, run, doc, { ...deps, kernelStartedAt }),
};
console.log(JSON.stringify(report, null, 2));
store.close();
