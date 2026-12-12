// D80: Studio's reader of Loomwright's merge-overlap check (`kernel/src/loomwright/merge-overlap.ts`) and the Lanes
// page's overlap block (`kernel/src/loomwright/overlap-view.ts`). Every script run is a stub `ScriptRun`: the active
// install does not ship `merge-overlap` yet (loomwright#1168 is unmerged), so the documents here are the schema doc's
// own example (`fixtures/merge-overlap/schema-example.json`) and edits of it.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MERGE_OVERLAP_UNSUPPORTED,
  checkMergeOverlap,
  declaresMergeOverlap,
  isMergeOverlapPolicyWrite,
  overlapPolicyWriteOf,
  parseLaneScopes,
  parseMergeOverlap,
  parseOverlapPolicy,
  policyOwnerCommand,
  readLaneScopes,
  readOverlapPolicy,
  saveOverlapPolicy,
  worstGrade,
} from "../src/loomwright/merge-overlap.js";
import type { OverlapInstall } from "../src/loomwright/merge-overlap.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { SlowReads, lanesOverlapView } from "../src/loomwright/overlap-view.js";
import { FakeGitHubClient } from "./fixtures/github-fake.js";

/** The schema doc's example, compacted to one line as the script prints it. */
export const EXAMPLE = JSON.stringify(JSON.parse(readFileSync(new URL("./fixtures/merge-overlap/schema-example.json", import.meta.url), "utf8")));
const example = (): Record<string, unknown> => JSON.parse(EXAMPLE) as Record<string, unknown>;
const doc = (edit: (d: Record<string, unknown>) => void): string => {
  const d = example();
  edit(d);
  return JSON.stringify(d);
};

const WITH: OverlapInstall = { installPath: "/lw", contract: { plugin_version: "18.18.0", result_schemas: [{ name: "LANE_STATUS_JSON", schema_version: 1 }, { name: "MERGE_OVERLAP_JSON", schema_version: 1 }] } };
const WITHOUT: OverlapInstall = { installPath: "/lw", contract: { plugin_version: "18.16.1", result_schemas: [{ name: "LANE_STATUS_JSON", schema_version: 1 }] } };

/** A stub runner answering `answer` to every call, and the calls it saw. */
function stub(answer: Partial<ScriptResult> | ((args: readonly string[]) => Partial<ScriptResult>)): { run: ScriptRun; calls: { script: string; args: readonly string[]; cwd: string }[] } {
  const calls: { script: string; args: readonly string[]; cwd: string }[] = [];
  const run: ScriptRun = async (script, args, opts) => {
    calls.push({ script, args, cwd: opts.cwd });
    const a = typeof answer === "function" ? answer(args) : answer;
    return { code: a.code === undefined ? 0 : a.code, stdout: a.stdout ?? "", stderr: a.stderr ?? "" };
  };
  return { run, calls };
}

describe("the declaration", () => {
  it("is MERGE_OVERLAP_JSON at schema version 1 in capabilities.json's result_schemas, nothing else", () => {
    expect(declaresMergeOverlap(WITH.contract)).toBe(true);
    expect(declaresMergeOverlap(WITHOUT.contract)).toBe(false);
    expect(declaresMergeOverlap({ result_schemas: [{ name: "MERGE_OVERLAP_JSON", schema_version: 2 }] })).toBe(false);
    expect(declaresMergeOverlap({ result_schemas: [{ name: "MERGE_OVERLAP_JSON", schema_version: null }] })).toBe(false);
    expect(declaresMergeOverlap(null)).toBe(false);
  });

  it("without it nothing runs, and every read answers that this Loomwright doesn't check merges against lanes", async () => {
    const s = stub({ stdout: EXAMPLE });
    expect(await checkMergeOverlap(s.run, WITHOUT, { repo: "o/r", pr: 7, cwd: "/c", roots: [] })).toEqual({ kind: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED });
    expect(await readOverlapPolicy(s.run, WITHOUT, "o/r", "/c")).toEqual({ kind: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED });
    expect(await saveOverlapPolicy(s.run, WITHOUT, "o/r", "/c", { mode: "refuse", simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } })).toEqual({ ok: false, error: "unsupported", message: MERGE_OVERLAP_UNSUPPORTED });
    expect(await readLaneScopes(s.run, WITHOUT, "/c", "automate-1")).toEqual({ ok: false, why: MERGE_OVERLAP_UNSUPPORTED });
    expect(s.calls).toEqual([]);
    expect(MERGE_OVERLAP_UNSUPPORTED).toBe("This Loomwright doesn't check merges against lanes; update Loomwright.");
  });
});

describe("parseMergeOverlap", () => {
  it("reads the schema doc's example whole", () => {
    const r = parseMergeOverlap(EXAMPLE);
    expect(r).toEqual({
      pr: 1150,
      repo: "vikashruhilgit/loomwright",
      base: "main",
      state: "conflict",
      check_failed: false,
      why: null,
      policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } },
      conflict_grade: "complex",
      waves: [{ parent_run_id: "automate-2026-12-09-005520", primary: "/Users/me/studio-work/loomwright", found_by: "index", own_pr: false }],
      lanes: [
        {
          lane: "L6",
          run: "automate-2026-12-09-005520",
          primary: "/Users/me/studio-work/loomwright",
          pr: "https://github.com/vikashruhilgit/loomwright/pull/1155",
          shared: ["loomwright/scripts/automate-lanes.d/scope.sh", "loomwright/scripts/automate-lanes.d/status.sh"],
          regenerated: [],
          conflict: "yes",
          conflict_why: null,
          conflict_grade: "complex",
          conflict_files: [
            { path: "loomwright/scripts/automate-lanes.d/scope.sh", hunks: 1, max_hunk_lines: 65 },
            { path: "loomwright/scripts/automate-lanes.d/status.sh", hunks: 1, max_hunk_lines: 5 },
          ],
        },
      ],
      unreadable: [],
      stale: [],
    });
    expect(worstGrade(r as NonNullable<typeof r>)).toBe("complex");
  });

  it("ignores keys it does not know, and takes the last JSON line after any notice", () => {
    const extra = doc((d) => {
      d.added_later = { anything: true };
      (d.lanes as Record<string, unknown>[])[0]!.new_key = 1;
    });
    expect(parseMergeOverlap(`merge-overlap: a notice\n${extra}`)?.lanes[0]?.lane).toBe("L6");
  });

  it("reads check_failed with its why", () => {
    const r = parseMergeOverlap(doc((d) => Object.assign(d, { state: "unreadable", check_failed: true, why: "PR #1150 unreadable (the time budget ran out)", lanes: [], conflict_grade: null, base: null })));
    expect(r).toMatchObject({ state: "unreadable", check_failed: true, why: "PR #1150 unreadable (the time budget ran out)", lanes: [], conflict_grade: null });
  });

  it("is unreadable, never half read, when a known key is the wrong shape", () => {
    const bad = [
      doc((d) => (d.schema_version = 2)),
      doc((d) => (d.state = "fine")),
      doc((d) => ((d.policy as Record<string, unknown>).mode = "block")),
      doc((d) => ((d.lanes as Record<string, unknown>[])[0]!.lane = "lane six")),
      doc((d) => ((d.lanes as Record<string, unknown>[])[0]!.shared = "scope.sh")),
      doc((d) => ((d.lanes as Record<string, unknown>[])[0]!.conflict_grade = "medium")),
      doc((d) => (((d.lanes as Record<string, unknown>[])[0]!.conflict_files as Record<string, unknown>[])[0]!.hunks = -1)),
      doc((d) => (d.lanes = null)),
      "not json",
      "",
    ];
    for (const b of bad) expect(parseMergeOverlap(b), b).toBeUndefined();
  });

  it("strips control characters from Loomwright's text", () => {
    const r = parseMergeOverlap(doc((d) => ((d.lanes as Record<string, unknown>[])[0]!.shared = ["a\u001b[31m.sh"])));
    expect(r?.lanes[0]?.shared).toEqual(["a [31m.sh"]);
  });
});

describe("checkMergeOverlap", () => {
  it("runs merge-overlap by exact install path with --repo, a --root per live run, --json and the budget", async () => {
    const s = stub({ stdout: EXAMPLE });
    const r = await checkMergeOverlap(s.run, WITH, { repo: "vikashruhilgit/loomwright", pr: 1150, cwd: "/work/lw", roots: ["/work/lw", "/work/other"] });
    expect(r.kind).toBe("read");
    expect(s.calls).toEqual([
      { script: "/lw/scripts/automate-lanes.sh", args: ["merge-overlap", "1150", "--repo", "vikashruhilgit/loomwright", "--root", "/work/lw", "--root", "/work/other", "--json", "--budget", "10"], cwd: "/work/lw" },
    ]);
  });

  it("a timeout, an unreadable document, a usage exit or a throw is failed with why, never a throw", async () => {
    expect(await checkMergeOverlap(stub({ code: null }).run, WITH, { repo: "o/r", pr: 7, cwd: "/c", roots: [] })).toEqual({ kind: "failed", why: "Loomwright's merge-overlap check took too long" });
    const usage = await checkMergeOverlap(stub({ code: 1, stderr: "merge-overlap: unknown option --budget" }).run, WITH, { repo: "o/r", pr: 7, cwd: "/c", roots: [] });
    expect(usage).toEqual({ kind: "failed", why: "Loomwright's merge-overlap check printed no MERGE_OVERLAP_JSON v1 (merge-overlap: unknown option --budget)" });
    const thrown = await checkMergeOverlap(async () => Promise.reject(new Error("spawn EACCES")), WITH, { repo: "o/r", pr: 7, cwd: "/c", roots: [] });
    expect(thrown).toEqual({ kind: "failed", why: "Loomwright's merge-overlap check could not run (spawn EACCES)" });
  });

  it("refuses a repo or PR number Loomwright can't read before running anything", async () => {
    const s = stub({ stdout: EXAMPLE });
    for (const [repo, pr] of [["o/r/x", 7], ["../r", 7], ["o/r", 0], ["o/r", 1.5]] as const) {
      expect((await checkMergeOverlap(s.run, WITH, { repo, pr, cwd: "/c", roots: [] })).kind).toBe("failed");
    }
    expect(s.calls).toEqual([]);
  });
});

describe("the policy", () => {
  const GET = JSON.stringify({ schema_version: 1, repo: "o/r", mode: "refuse", source: "config", note: null, simple: { max_files: 1, max_hunks: 2, max_hunk_lines: 10 } });

  it("get reads merge-overlap-policy get --json for the project's repo", async () => {
    const s = stub({ stdout: GET });
    expect(await readOverlapPolicy(s.run, WITH, "o/r", "/c")).toEqual({ kind: "read", policy: { mode: "refuse", source: "config", note: null, simple: { max_files: 1, max_hunks: 2, max_hunk_lines: 10 } } });
    expect(s.calls[0]?.args).toEqual(["merge-overlap-policy", "get", "--repo", "o/r", "--json"]);
    expect(parseOverlapPolicy(GET.replace('"refuse"', '"maybe"'))).toBeUndefined();
  });

  it("set passes the mode, the three limits and the owner's own command to Loomwright's one writer", async () => {
    const s = stub({ stdout: "merge-overlap-policy: o/r set to refuse (a simple conflict: at most 2 file(s), 3 hunk(s), 20 line(s) a hunk)\n" });
    const write = { mode: "refuse", simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } } as const;
    expect(await saveOverlapPolicy(s.run, WITH, "o/r", "/c", write)).toEqual({ ok: true, line: "merge-overlap-policy: o/r set to refuse (a simple conflict: at most 2 file(s), 3 hunk(s), 20 line(s) a hunk)" });
    expect(s.calls[0]?.args).toEqual([
      "merge-overlap-policy",
      "set",
      "refuse",
      "--repo",
      "o/r",
      "--simple-max-files",
      "2",
      "--simple-max-hunks",
      "3",
      "--simple-max-hunk-lines",
      "20",
      "--owner-command",
      "Save merge-overlap policy refuse for o/r, simple conflict at most 2 files, 3 hunks, 20 lines a hunk (Studio, project settings)",
    ]);
    expect(policyOwnerCommand("o/r", write)).toContain("(Studio, project settings)");
  });

  it("Loomwright's BLOCKED or any other refusal comes back in its own words", async () => {
    const s = stub({ code: 3, stdout: "merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner\n" });
    expect(await saveOverlapPolicy(s.run, WITH, "o/r", "/c", { mode: "warn", simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } })).toEqual({ ok: false, error: "refused", message: "merge-overlap-policy: BLOCKED — no owner-invoked command — need the owner" });
  });

  it("the body is a mode and three whole numbers, nothing else", () => {
    expect(overlapPolicyWriteOf({ mode: "off", simple: { max_files: 0, max_hunks: 0, max_hunk_lines: 0 } })).toEqual({ mode: "off", simple: { max_files: 0, max_hunks: 0, max_hunk_lines: 0 } });
    for (const bad of [null, [], { mode: "block", simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } }, { mode: "warn" }, { mode: "warn", simple: { max_files: -1, max_hunks: 3, max_hunk_lines: 20 } }, { mode: "warn", simple: { max_files: 2.5, max_hunks: 3, max_hunk_lines: 20 } }, { mode: "warn", simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 10_000 } }]) {
      expect("error" in overlapPolicyWriteOf(bad), JSON.stringify(bad)).toBe(true);
    }
  });

  it("the API server refuses the Save to a kernel-started session by its path", () => {
    expect(isMergeOverlapPolicyWrite("PUT", "/loomwright/workspaces/3/merge-overlap/policy")).toBe(true);
    expect(isMergeOverlapPolicyWrite("GET", "/loomwright/workspaces/3/merge-overlap/policy")).toBe(false);
    expect(isMergeOverlapPolicyWrite("PUT", "/loomwright/workspaces/3/merge-overlap")).toBe(false);
  });
});

describe("each lane's files", () => {
  const STATUS = JSON.stringify({
    schema_version: 1,
    lanes: [
      { lane: "L1", state: "running", scope: { read: "ok", why: null, base: "main", declared: ["a.ts", "b.ts"], changed: ["a.ts"] } },
      { lane: "L2", state: "removed", scope: null },
      { lane: "L3", state: "held_for_load", scope: { read: "unreadable", why: "no merge-base with origin/main", base: "main", declared: ["c.ts"], changed: [] } },
    ],
  });

  it("reads lane-status --json --scope, leaving out a lane that is not live", async () => {
    const s = stub({ stdout: STATUS });
    expect(await readLaneScopes(s.run, WITH, "/c", "automate-1")).toEqual({
      ok: true,
      lanes: [
        { lane: "L1", read: "ok", why: null, base: "main", declared: ["a.ts", "b.ts"], changed: ["a.ts"] },
        { lane: "L3", read: "unreadable", why: "no merge-base with origin/main", base: "main", declared: ["c.ts"], changed: [] },
      ],
    });
    expect(s.calls[0]?.args).toEqual(["lane-status", ".supervisor/automate/automate-1.md", "--json", "--scope"]);
    expect(parseLaneScopes('{"lanes":[{"lane":"L1","scope":{"read":"maybe","declared":[],"changed":[]}}]}')).toBeUndefined();
  });
});

describe("the Lanes page's overlap block", () => {
  const SCOPES = JSON.stringify({ schema_version: 1, lanes: [{ lane: "L6", scope: { read: "ok", why: null, base: "main", declared: ["loomwright/scripts/automate-lanes.d/scope.sh"], changed: [] } }] });
  const runner = stub((args) => (args[0] === "lane-status" ? { stdout: SCOPES } : { stdout: args[1] === "1150" ? EXAMPLE : doc((d) => Object.assign(d, { pr: Number(args[1]), state: "clear", lanes: [], conflict_grade: null })) }));
  const github = new FakeGitHubClient({
    pulls: {
      "o/r": [
        { number: 1151, title: "fix: y", author: "a", draft: false, head_sha: "b".repeat(40), url: "https://github.com/o/r/pull/1151", updated_at: "2026-12-12T09:00:00Z", body: "", state: "open", base_ref: "main", head_ref: "y", labels: [] },
        { number: 1150, title: "feat: x", author: "a", draft: false, head_sha: "a".repeat(40), url: "https://github.com/o/r/pull/1150", updated_at: "2026-12-12T10:00:00Z", body: "", state: "open", base_ref: "main", head_ref: "x", labels: [] },
      ],
    },
  });
  const base = { run: runner.run, install: WITH, checkout: "/c", parentRunId: "automate-2026-12-09-005520", repo: "o/r", roots: ["/c"], now: () => new Date("2026-12-12T12:00:00Z") };

  it("shows each live lane's files and Loomwright's answer for every open PR, newest first", async () => {
    const v = await lanesOverlapView({ ...base, github: () => ({ client: github }) });
    expect(v.supported).toBe(true);
    expect(v.scope).toEqual({ state: "read", lanes: [{ lane: "L6", read: "ok", why: null, base: "main", declared: ["loomwright/scripts/automate-lanes.d/scope.sh"], changed: [] }] });
    expect(v.open_prs.state).toBe("read");
    if (v.open_prs.state !== "read") return;
    expect(v.open_prs.prs.map((p) => [p.number, p.check.kind === "read" ? p.check.reading.state : p.check.kind])).toEqual([
      [1150, "conflict"],
      [1151, "clear"],
    ]);
    expect(v.open_prs.cut).toBe(false);
  });

  it("without a connected GitHub it says the open PRs can't be read, and still shows the lanes' files (invariant 5)", async () => {
    const v = await lanesOverlapView({ ...base, github: () => ({ why: "GitHub isn't connected in Studio, so the open PRs into the base can't be read." }) });
    expect(v.open_prs).toEqual({ state: "no_github", why: "GitHub isn't connected in Studio, so the open PRs into the base can't be read." });
    expect(v.scope.state).toBe("read");
  });

  it("on an install without the declaration it reads nothing and says so once", async () => {
    const s = stub({ stdout: EXAMPLE });
    const v = await lanesOverlapView({ ...base, run: s.run, install: WITHOUT, github: () => ({ client: github }) });
    expect(v).toMatchObject({ supported: false, loomwright_version: "18.16.1", scope: { state: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED }, open_prs: { state: "unsupported", why: MERGE_OVERLAP_UNSUPPORTED } });
    expect(s.calls).toEqual([]);
  });
});

describe("SlowReads", () => {
  it("serves the last value at once, starts one read per key at a time, and refreshes only on the slow timer or a fresh ask", async () => {
    let now = 0;
    let reads = 0;
    const slow = new SlowReads<number>({ refreshMs: 1000, minRefreshMs: 100, clock: () => now });
    const read = async (): Promise<number> => ++reads;
    expect(slow.serve("k", read)).toEqual({ value: undefined, reading: true });
    expect(slow.serve("k", read)).toEqual({ value: undefined, reading: true });
    await slow.flight("k");
    expect(reads).toBe(1);
    now = 50;
    expect(slow.serve("k", read, true)).toEqual({ value: 1, reading: false });
    now = 500;
    expect(slow.serve("k", read)).toEqual({ value: 1, reading: false });
    expect(slow.serve("k", read, true)).toEqual({ value: 1, reading: true });
    await slow.flight("k");
    now = 1600;
    expect(slow.serve("k", read)).toEqual({ value: 2, reading: true });
    await slow.flight("k");
    expect(reads).toBe(3);
  });
});
