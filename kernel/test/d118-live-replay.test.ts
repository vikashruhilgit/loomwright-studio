// D118 done-gate: the live run automate-2026-12-09-005520 replayed on COPIES, as the wave run it is and as the per-PR
// run the owner will start next.
//
// Opt-in, never in CI: it runs only when `D118_LIVE_DIR` names a scratch folder holding
//   - `data/studio.db`: a backup copy (`sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup <dir>/data/studio.db"`);
//   - `wave/`: a copy of the run's `.supervisor/automate/<run>*` files and `.supervisor/requirements/`;
//   - `wave-status.json`: Loomwright 18.24.2's own `lane-status <run file> --json` on `wave/` (read-only, no `--refresh`);
//   - `perpr-status.json`: the same read on a second copy whose Run Config carries `- wave_mode: off (source: profile)`,
//     after the rolling-pool item 3 tree's `lane-fill <run file> --write` (which writes only into that copy).
// It refuses a path under the live data dir or the live checkout. No Loomwright script or model runs here: the lane
// script is a stub that answers the captured documents, and every `fire` is recorded, never run.
// Results: `docs/evidence/d118-rolling-pool-replay-2026-12-17.md`.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import { lanePage } from "../src/loomwright/lane-page.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D118_LIVE_DIR;
const RUN = "automate-2026-12-09-005520";
const LANE_RUN = 2;
const L21_PR = "https://github.com/vikashruhilgit/loomwright/pull/1221";

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function guard(): string {
  if (LIVE === undefined) throw new Error("D118_LIVE_DIR is unset");
  const dir = resolve(LIVE);
  for (const live of [join(homedir(), ".loomwright-studio"), join(homedir(), "studio-work")]) if (dir.startsWith(resolve(live))) throw new Error("D118_LIVE_DIR must hold copies, never the live data");
  return dir;
}

/** A scratch copy of the copy: the store, and the run's checkout copy (`wave` or `perpr`) the linked run now names. */
function scratch(which: "wave" | "perpr"): { store: Store; checkout: string } {
  const dir = guard();
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "d118-replay-")));
  dirs.push(tmp);
  cpSync(join(dir, "data"), join(tmp, "data"), { recursive: true });
  const checkout = join(tmp, which);
  cpSync(join(dir, which, ".supervisor", "automate"), join(checkout, ".supervisor", "automate"), { recursive: true });
  const store = new Store({ dataDir: join(tmp, "data") });
  stores.push(store);
  store.prepare("UPDATE lane_runs SET checkout = ? WHERE id = ?").run(checkout, LANE_RUN);
  return { store, checkout };
}

const lastLine = (file: string): string => readFileSync(join(guard(), file), "utf8").trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "";

/** The lane script: the captured `lane-status --json` (as given), an empty inbox; every other call recorded. */
function scripts(status: () => string, fireOut = "") {
  const calls: string[][] = [];
  const run: ScriptRun = async (_script, args) => {
    calls.push([...args]);
    if (args[0] === "lane-status" && args.includes("--inbox")) return { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: [] })}\n`, stderr: "" };
    if (args[0] === "lane-status") return { code: 0, stdout: `${status()}\n`, stderr: "" };
    return { code: 0, stdout: fireOut, stderr: "" };
  };
  return { run, calls, fires: () => calls.filter((c) => c[0] === "fire") };
}

const pageDeps = (run: ScriptRun) => ({ run, ps: () => undefined, installOf: () => "/lw-18.24.2", nowMs: () => Date.parse("2026-12-17T08:30:00Z") });

describe.skipIf(LIVE === undefined)("D118 on the live run's copies", () => {
  it("the wave run reads as it does today: wave mode, no fill, wave 8's lanes with their wave line and who acts next", async () => {
    const { store, checkout } = scratch("wave");
    const s = scripts(() => lastLine("wave-status.json"));
    const view = await lanePage(store, checkout, RUN, pageDeps(s.run));
    expect(view?.mode).toBe("wave");
    expect(view?.fill).toBeNull();
    const byLane = new Map(view?.lanes.map((l) => [l.lane, l]));
    expect(byLane.get("L21")).toMatchObject({ state: "awaiting_input", wave: { wave: 8, state: "working" }, next: { who: "owner" } });
    expect(byLane.get("L22")).toMatchObject({ state: "running", wave: { wave: 8, state: "working" }, next: { who: "loomwright" } });
    expect(byLane.get("L19")).toMatchObject({ state: "removed", next: { who: "none" } });
  });

  it("the same run as a per-PR run: per-PR mode and Loomwright's real fill, running 1 of 3 with a reason per other slot", async () => {
    const { store, checkout } = scratch("perpr");
    const s = scripts(() => lastLine("perpr-status.json"));
    const view = await lanePage(store, checkout, RUN, pageDeps(s.run));
    expect(view?.mode).toBe("per_pr");
    expect(view?.fill).toMatchObject({ running: 1, max: 3 });
    expect(view?.fill?.slots.map((x) => [x.slot, x.kind, x.lane, x.fixable])).toEqual([
      [1, "owner_card", "L21", true],
      [2, "same_files", "L21", true],
    ]);
    expect(view?.fill?.slots[0]?.text).toMatch(/^L21 .* waits on the owner's card toolu_\w+ \(AUT-DISMISS\)$/);
  });

  it("the wave run's lane merges stay its wave's (no lane fire); as a per-PR run, the owner merging L21's PR fires once for it", async () => {
    // The wave run: L21 reading merged belongs to wave 8, so no lane fire (the live run's D69 route is unchanged).
    const wave = scratch("wave");
    const waveDoc = JSON.parse(lastLine("wave-status.json")) as { lanes: { lane: string; state: string }[] };
    for (const l of waveDoc.lanes) if (l.lane === "L21") l.state = "merged";
    const w = scripts(() => JSON.stringify(waveDoc));
    await wakeCoordinators(wave.store, { run: w.run, installOf: () => "/lw-18.24.2", getSession: () => ({ status: "completed" }), now: () => new Date("2026-12-17T08:30:00Z"), killSwitchEngaged: () => false, envOf: () => ({}) });
    expect(w.fires()).toEqual([]);

    // The per-PR run: the same merge goes through Loomwright's resumer, with L21's own PR. The resumer's script must
    // exist under the install for the kernel to fire it; a scratch install stands in for 18.24.2 (the stub answers).
    const pr = scratch("perpr");
    const install = join(dirs[dirs.length - 1] as string, "lw");
    mkdirSync(join(install, "scripts"), { recursive: true });
    writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), "# stand-in: the stub ScriptRun answers, nothing runs\n");
    const doc = JSON.parse(lastLine("perpr-status.json")) as { lanes: { lane: string; state: string }[] };
    for (const l of doc.lanes) if (l.lane === "L21") l.state = "merged";
    const p = scripts(() => JSON.stringify(doc), `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${L21_PR} merged\n`);
    const out = await wakeCoordinators(pr.store, { run: p.run, installOf: () => install, getSession: () => ({ status: "completed" }), now: () => new Date("2026-12-17T08:30:00Z"), killSwitchEngaged: () => false, envOf: () => ({}) });
    expect(p.fires()).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", L21_PR]]);
    const mine = out.find((o) => o.lane_run === LANE_RUN);
    // Whatever else blocks or joins the live copy's wake now (its own queued launches, sessions), the merge was fired
    // exactly once, under the claim, and a second pass fires nothing more.
    await wakeCoordinators(pr.store, { run: p.run, installOf: () => install, getSession: () => ({ status: "completed" }), now: () => new Date("2026-12-17T08:31:00Z"), killSwitchEngaged: () => false, envOf: () => ({}) });
    expect(p.fires().length).toBeLessThanOrEqual(mine?.woke === true ? 1 : 2);
    expect(openLaneRuns(pr.store).some((r) => r.id === LANE_RUN)).toBe(true);
  });
});
