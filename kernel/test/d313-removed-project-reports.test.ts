// D313: a project removed while its reports refresh: none starts after it, and its kept rows aren't left as running.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeSavedWorkspace, restoreSavedWorkspace } from "../src/console/workspaces.js";
import type { LoomwrightContract } from "../src/loomwright/contract.js";
import { refreshReports,  } from "../src/loomwright/reports.js";
import type { ReportRunner, ReportsDeps } from "../src/loomwright/reports.js";
import { Store } from "../src/store/store.js";

const T0 = new Date("2026-12-30T10:00:00.000Z");
let tmp: string, store: Store, installPath: string, wsPath: string, clock: Date;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "redteam-d-"));
  installPath = join(tmp, "install");
  mkdirSync(join(installPath, "scripts"), { recursive: true });
  wsPath = join(tmp, "ws");
  mkdirSync(wsPath);
  store = new Store({ dataDir: join(tmp, "data") });
  clock = T0;
});
afterEach(() => { if (store.isOpen) store.close(); rmSync(tmp, { recursive: true, force: true }); });
const NAMES = ["r1", "r2", "r3", "r4", "r5", "r6"];
const contract = (): LoomwrightContract => ({
  plugin_name: "loomwright", plugin_version: "18.3.0", contract_schema_version: 1, agents: [], commands: [], skills: [], result_schemas: [], hooks: [],
  host_switch: { env: "LOOMWRIGHT_HOST_MODE", state_dir_env: "LOOMWRIGHT_STATE_DIR", effect: "host mode" },
  cockpit: { reports: NAMES.map((name) => { writeFileSync(join(installPath, "scripts", `${name}.sh`), "#!/bin/bash\n"); return { name, script: `scripts/${name}.sh`, args: ["--json"], schema_version: null, typical_seconds: null, host_mode_safe: "yes", scope: null }; }), actions: null, setup: null, signals: null, command_effects_declared: false, dropped: [] },
} as unknown as LoomwrightContract);
const tick = () => new Promise((r) => setTimeout(r, 20));

it("a report still waiting for a seat when the project is removed is not started; Undo leaves no half-open row", async () => {
  const id = store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, NULL, ?, ?) RETURNING id").pluck().get(wsPath, T0.toISOString(), T0.toISOString()) as number;
  const waiting: (() => void)[] = [];
  const calls: string[] = [];
  const run: ReportRunner = (script) => { calls.push(script.split("/").pop()!); return new Promise((done) => waiting.push(() => done("{}"))); };
  const c = contract();
  const deps: ReportsDeps = { store, now: () => clock, resolveInstall: () => ({ installPath, contract: c }), run, baseEnv: { PATH: "/usr/bin:/bin" }, warn: () => undefined };
  // A first round records every report.
  for (const n of NAMES) store.prepare("INSERT INTO loomwright_report_results (workspace_id, report, source, plugin_version, started_at, finished_at, status, reason) VALUES (?, ?, 'contract', '18.3.0', ?, ?, 'timeout', 'timed out')").run(id, n, T0.toISOString(), T0.toISOString());
  clock = new Date(T0.getTime() + 60_000);
  const ans = refreshReports(deps, { id, path: wsPath });
  if (!ans.ok) throw new Error(ans.message);
  await tick();
  const beforeRemove = [...calls];
  removeSavedWorkspace(store, id, clock);
  while (waiting.length > 0) { waiting.splice(0).forEach((w) => w()); await tick(); }
  await ans.done;
  expect(calls).toEqual(beforeRemove);
  expect(restoreSavedWorkspace(store, id, join(tmp, "home"))?.ok).toBe(true);
  clock = new Date(T0.getTime() + 24 * 3_600_000);
  const rows = store.prepare("SELECT report, status, started_at, finished_at FROM loomwright_report_results").all();
  expect(rows.every((r) => (r as { finished_at: string | null }).finished_at !== null)).toBe(true);
});
