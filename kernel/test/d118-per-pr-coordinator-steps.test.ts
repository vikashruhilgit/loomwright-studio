// D118: a per-PR run's coordinator (Loomwright's lanes.md "Per-PR mode") runs two lane subcommands a wave run never
// needed: `lane-base-check` (the merge queue: which parked lane PRs fell behind the base, read-only) and `lane-fill
// --write` (rolling-pool item 3: the fill record the Lanes tab shows as running K of N with a reason per free slot).
// `automate-lanes.sh` is allow-only for the coordinator, so before D118 both were refused and a per-PR fill under Studio
// left no record. A safe-mode (single) run still runs neither. Never a real Loomwright: the matcher alone.
import { describe, expect, it } from "vitest";
import { matchLoomwrightScript } from "../src/sessions/loomwright-scripts.js";

describe("the per-PR coordinator's own steps (D118)", () => {
  const lw = "/lw/scripts";
  const admitted = ["automate-lanes.sh", "automate-helpers.sh"].map((s) => `${lw}/${s}`);
  const coord = (cmd: string): boolean => matchLoomwrightScript(cmd, admitted, "automate_run", undefined, true) !== undefined;
  const safe = (cmd: string): boolean => matchLoomwrightScript(cmd, admitted, "automate_run", undefined, false) !== undefined;

  it("admits lane-fill --write and lane-base-check for the coordinator, in either script's form", () => {
    for (const cmd of [
      `bash ${lw}/automate-lanes.sh lane-fill .supervisor/automate/r.md --write`,
      `bash ${lw}/automate-lanes.sh lane-fill .supervisor/automate/r.md`,
      `bash ${lw}/automate-lanes.sh lane-base-check .supervisor/automate/r.md`,
      `bash ${lw}/automate-helpers.sh lane-base-check .supervisor/automate/r.md`,
    ]) expect(coord(cmd), cmd).toBe(true);
  });

  it("still refuses them to a safe-mode run, and still refuses every merge", () => {
    expect(safe(`bash ${lw}/automate-lanes.sh lane-fill .supervisor/automate/r.md --write`)).toBe(false);
    expect(coord(`bash ${lw}/automate-helpers.sh gate-eval r.md`)).toBe(false);
  });
});
