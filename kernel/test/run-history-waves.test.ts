// 2026-12-11: the Queue row's progress line ("wave 1 done") is read from the run file only: `## Current`'s `wave:` and
// the `wave built:`, `auto-resume: wave_closed` and `fleet closeout:` Progress lines Loomwright writes. The fixture's
// lines are run automate-2026-12-09-005520's own (Loomwright 18.13.1 to 18.16.0), with its paths shortened.
import { describe, expect, it } from "vitest";
import { parseRunHistory, wavesOf } from "../src/automate/run-history.js";

const RUN = "automate-2026-12-09-005520";
const WAVE_PR = "https://github.com/o/r/pull/1148";

function runFile(opts: { readonly parallel?: boolean; readonly current?: string; readonly progress?: readonly string[] } = {}): string {
  return [
    `# Automate Run: ${RUN} — all open backlog items (parallel 3)`,
    "## Status: running",
    "## Source",
    "- backlog .supervisor/requirements/_BACKLOG-all-open-items.md",
    "## Run Config",
    "- mode: safe | limit: 43 | trust_unprotected: false",
    ...(opts.parallel === false ? [] : ["- parallel: 3"]),
    "## Queue",
    "- [x] .supervisor/requirements/a.md",
    "- [ ] .supervisor/requirements/d.md",
    "## Current",
    "- item: null | status: running | pr: null | branch: null",
    "- pause_reason: null",
    ...(opts.current === undefined ? [] : [opts.current]),
    "## Progress",
    "- 2026-12-09T00:55:20Z run created from backlog .supervisor/requirements/_BACKLOG-all-open-items.md (43 items, limit 43, parallel 3)",
    ...(opts.progress ?? []),
  ].join("\n");
}

const WAVE_1 = [
  `- 2026-12-10T12:07:49Z wave built: wave/${RUN}-w1-r2 — PR ${WAVE_PR} (lanes: L1 PR #1130, L2 PR #1129, L3 PR #1135; ci pass; release v18.14.0; overlap 1 file(s) changed by 2+ lanes)`,
  `- 2026-12-10T12:44:15Z auto-resume: wave_closed — ${WAVE_PR} merged — resumed the coordinator (pid 59303): /loomwright:automate --resume ${RUN}`,
  "- fleet closeout: L1 .supervisor/requirements/a.md done (PR https://github.com/o/r/pull/1130)",
  "- fleet closeout: L2 .supervisor/requirements/b.md done (PR https://github.com/o/r/pull/1129)",
  "- fleet closeout: L3 .supervisor/requirements/c.md done (PR https://github.com/o/r/pull/1135)",
  "- fleet closeout leaks: leaks: none (vs snapshot <primary>/.supervisor/automate/x.leaks-snapshot)",
];

function wavesOfText(text: string) {
  const row = parseRunHistory(RUN, text, null);
  if (row?.kind !== "run") throw new Error("not a run row");
  return row.waves;
}

describe("a parallel run's waves, read from its run file", () => {
  it("wave 1 built and merged, its three lanes closed out, wave 2 current (the live run's own lines)", () => {
    expect(wavesOfText(runFile({ current: "- wave: 2 | items: .supervisor/requirements/d.md", progress: WAVE_1 }))).toEqual({
      current: 2,
      built: [{ wave: 1, round: 2, pr: 1148, merged: true }],
      closed_out: 3,
      mode: null,
    });
  });

  it("a wave built but not merged reads merged: false, with nothing closed out", () => {
    expect(wavesOfText(runFile({ current: "- wave: 1 | items: a", progress: [WAVE_1[0] as string] }))).toEqual({ current: 1, built: [{ wave: 1, round: 2, pr: 1148, merged: false }], closed_out: 0, mode: null });
  });

  it("a wave_closed line that does not read merged leaves the wave unmerged; a merge of another PR does not count", () => {
    const held = `- 2026-12-10T12:44:15Z auto-resume: wave_closed — held — pause_after_wave is on`;
    const other = `- 2026-12-10T12:45:00Z auto-resume: wave_closed — https://github.com/o/r/pull/9999 merged — resumed the coordinator (pid 1)`;
    expect(wavesOfText(runFile({ progress: [WAVE_1[0] as string, held, other] }))?.built).toEqual([{ wave: 1, round: 2, pr: 1148, merged: false }]);
  });

  it("a parallel run before its first wave: no current wave, nothing built", () => {
    expect(wavesOfText(runFile())).toEqual({ current: null, built: [], closed_out: 0, mode: null });
  });

  it("D99: a per-PR run (`- wave_mode: off` in Run Config, loomwright#1200) reads mode off; its lanes close out with no wave built", () => {
    const text = runFile({ progress: ["- 2026-12-16T01:00:00Z wave mode: off (source: profile) — each lane parks on its own PR", "- fleet closeout: L1 .supervisor/requirements/a.md done (PR https://github.com/o/r/pull/1130)"] }).replace(
      "- parallel: 3",
      "- parallel: 3\n- wave_mode: off (source: profile)",
    );
    expect(wavesOfText(text)).toEqual({ current: null, built: [], closed_out: 1, mode: "off" });
  });

  it("D99: read as Loomwright reads it: first line wins, any value but off reads on; a line outside Run Config is not read", () => {
    expect(wavesOfText(runFile().replace("- parallel: 3", "- parallel: 3\n- wave_mode: on"))?.mode).toBe("on");
    expect(wavesOfText(runFile().replace("- parallel: 3", "- parallel: 3\n- wave_mode: maybe"))?.mode).toBe("on");
    expect(wavesOfText(runFile().replace("- parallel: 3", "- parallel: 3\n-wave_mode: off\n- wave_mode: on"))?.mode).toBe("off");
    expect(wavesOfText(runFile({ progress: ["- wave_mode: off"] }))?.mode).toBeNull();
  });

  it("a run with no `- parallel:` line has no waves", () => {
    expect(wavesOfText(runFile({ parallel: false, progress: WAVE_1 }))).toBeNull();
  });

  it("a wave branch name with no round, and one with no wave number at all, still record the PR", () => {
    const lines = runFile().split("\n");
    expect(wavesOf(lines, [`- t wave built: wave/${RUN}-w3 — PR https://github.com/o/r/pull/7 (lanes: L7 PR #8)`, "- t wave built: wave/other — PR https://github.com/o/r/pull/9"]).built).toEqual([
      { wave: 3, round: null, pr: 7, merged: false },
      { wave: null, round: null, pr: 9, merged: false },
    ]);
  });
});
