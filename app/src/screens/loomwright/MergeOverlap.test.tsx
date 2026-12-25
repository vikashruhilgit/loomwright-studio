// @vitest-environment jsdom
// D80: the Lanes page's files and overlapping open PRs, and the merge approval card's "Overlaps live lanes" row, each
// drawn from Loomwright's merge-overlap check as the kernel serves it (stubbed here: no Loomwright install ships the
// check yet, loomwright#1168).
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneDetail, LanePageView, LanesOverlapView, LoomwrightWorkspaceResponse, MergeOverlapCheck, MergeOverlapReading, OverlapLane } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { LanesTab } from "./LanesTab";
import { MergeApprovalCard } from "../approvals/MergeApprovalCard";
import { OverlapRow, cardLaneLine, conflictWords, pathList, prLaneLine } from "./MergeOverlap";

/** The lane blocks by lane number (L1, L2, …): the page lists them in its own sort (Working first by default). */
const byLaneNumber = (blocks: HTMLElement[]): HTMLElement[] => [...blocks].sort((a, b) => Number((a.dataset.lane ?? "").slice(1)) - Number((b.dataset.lane ?? "").slice(1)));


afterEach(cleanup);

const RUN = "automate-2026-12-09-005520";

function overlapLane(over: Partial<OverlapLane> = {}): OverlapLane {
  return {
    lane: "L6",
    run: RUN,
    primary: "/work/lw",
    pr: "https://github.com/o/r/pull/1155",
    shared: ["a.sh", "b.sh", "c.sh", "d.sh"],
    regenerated: [],
    conflict: "yes",
    conflict_why: null,
    conflict_grade: "simple",
    conflict_files: [{ path: "a.sh", hunks: 2, max_hunk_lines: 5 }],
    ...over,
  };
}

function reading(over: Partial<MergeOverlapReading> = {}): MergeOverlapReading {
  return {
    pr: 1157,
    repo: "o/r",
    base: "main",
    state: "conflict",
    check_failed: false,
    why: null,
    policy: { mode: "warn", source: "default", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } },
    conflict_grade: "simple",
    waves: [{ parent_run_id: RUN, primary: "/work/lw", found_by: "root", own_pr: false }],
    lanes: [overlapLane()],
    unreadable: [],
    stale: [],
    ...over,
  };
}

describe("the words", () => {
  it("say the PR, the lane, the files and the grade with its size", () => {
    expect(prLaneLine({ number: 1157 }, overlapLane())).toBe("PR #1157 (not in this wave) shares 4 files with L6: a.sh, b.sh, c.sh, d.sh, conflict: simple (1 file, 2 hunks, largest 5 lines)");
    expect(cardLaneLine(overlapLane({ conflict_grade: "complex", conflict_files: [{ path: "a.sh", hunks: 1, max_hunk_lines: 65 }, { path: "b.sh", hunks: 1, max_hunk_lines: 5 }] }))).toBe(
      `L6 of ${RUN} (PR #1155) shares 4 files: a.sh, b.sh, c.sh, d.sh, conflict: complex (2 files, 2 hunks, largest 65 lines)`,
    );
    expect(conflictWords(overlapLane({ conflict: "no", conflict_grade: "clean", conflict_files: null }))).toBe("no conflict");
    expect(conflictWords(overlapLane({ conflict: "unknown", conflict_grade: "unknown", conflict_files: null, conflict_why: "the lane has no commit of its own yet" }))).toBe("conflict unknown (the lane has no commit of its own yet)");
    expect(pathList(["1", "2", "3", "4", "5", "6", "7", "8"])).toBe("1, 2, 3, 4, 5, 6 and 2 more");
  });
});

describe("the merge card's Overlaps live lanes row", () => {
  const row = (check: MergeOverlapCheck | null, reading = false) => render(<OverlapRow check={check} reading={reading} />);

  it("names each lane, its PR, files and grade, and the repo's mode", () => {
    row({ kind: "read", reading: reading({ policy: { mode: "refuse", source: "config", note: null, simple: { max_files: 2, max_hunks: 3, max_hunk_lines: 20 } } }) });
    expect(screen.getByTestId("merge-overlap-state").getAttribute("data-state")).toBe("overlap");
    expect(screen.getByTestId("merge-overlap-lane").textContent?.trim()).toBe(cardLaneLine(overlapLane()));
    expect(screen.getByTestId("merge-overlap-mode").textContent).toContain("Refuse: Loomwright holds a merge with a complex conflict");
  });

  it("says No live lane shares a file when Loomwright found none", () => {
    row({ kind: "read", reading: reading({ state: "clear", lanes: [], conflict_grade: null }) });
    expect(screen.getByTestId("merge-overlap-state").textContent).toBe("No live lane shares a file.");
  });

  it("says Couldn't check: <why> for a failed check, a check_failed document and an install without the check", () => {
    row({ kind: "failed", why: "Loomwright's merge-overlap check took too long" });
    expect(screen.getByTestId("merge-overlap-state").textContent).toBe("Couldn't check: Loomwright's merge-overlap check took too long");
    cleanup();
    row({ kind: "read", reading: reading({ state: "unreadable", check_failed: true, why: "PR #1157 unreadable (gh api failed)", lanes: [] }) });
    expect(screen.getByTestId("merge-overlap-state").textContent).toContain("Couldn't check: PR #1157 unreadable (gh api failed)");
    cleanup();
    row({ kind: "unsupported", why: "This Loomwright doesn't check merges against lanes; update Loomwright." });
    expect(screen.getByTestId("merge-overlap-state").textContent).toBe("Couldn't check: This Loomwright doesn't check merges against lanes; update Loomwright.");
  });

  it("is read from the kernel for the card's repo and PR, and approving still only lets Loomwright's gate run", async () => {
    const fake = fakeBridge();
    const asked: unknown[] = [];
    fake.route("GET /loomwright/merge-overlap/pr", (req) => {
      asked.push(req.query);
      return ok({ repo: "o/r", pr: 1157, overlap: { check: { kind: "read", reading: reading() }, read_at: "2026-12-12T12:00:00Z" }, reading: false });
    });
    render(<MergeApprovalCard merge={{ repo: "o/r", pr: 1157, headSha: "a".repeat(40), ci: "green", readyAt: undefined, policy: undefined }} api={fake.bridge} />);
    await waitFor(() => expect(screen.getByTestId("merge-overlap-state").getAttribute("data-state")).toBe("overlap"));
    expect(asked[0]).toEqual({ repo: "o/r", pr: "1157" });
    expect(screen.getByTestId("merge-gate").textContent).toContain("Approving does not merge.");
    expect(screen.queryAllByRole("button").map((b) => b.textContent ?? "").filter((t) => /merge/i.test(t))).toEqual([]);
  });
});

// ---- The Lanes page ---------------------------------------------------------------------------------------------------

function lane(over: Partial<LaneDetail> = {}): LaneDetail {
  return {
    lane: "L6",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/l6.md",
    branch: "lw/l6",
    pr: "https://github.com/o/r/pull/1155",
    pr_state: "open",
    ci: null,
    ci_slot: null,
    started_at: null,
    ended_at: null,
    steps: [],
    wave: null,
    counted_tokens: 0,
    partial: false,
    holds: null,
    progress: [],
    questions: [],
    tell: "working",
    ...over,
  };
}

const page = (): LanePageView => ({
  lane_run: 1,
  parent_run_id: RUN,
  coordinator_session: 9,
  agent: "lw-manager",
  settled: false,
  counts: null,
  generated_at: null,
  run_started_at: null,
  lanes: [lane(), lane({ lane: "L7", pr: null })],
  read_error: null,
  lane_states_read: true,
});

function view(over: Partial<LanesOverlapView> = {}): LanesOverlapView {
  return {
    supported: true,
    loomwright_version: "18.18.0",
    repo: "o/r",
    scope: {
      state: "read",
      lanes: [
        { lane: "L6", read: "ok", why: null, base: "main", declared: ["a.sh", "b.sh", "c.sh", "d.sh", "e.sh"], changed: ["a.sh"] },
        { lane: "L7", read: "ok", why: null, base: "main", declared: ["z.ts"], changed: [] },
      ],
    },
    open_prs: {
      state: "read",
      open_count: 2,
      cut: false,
      prs: [
        { number: 1157, title: "feat: x", url: "https://github.com/o/r/pull/1157", draft: false, check: { kind: "read", reading: reading() } },
        { number: 1160, title: "docs", url: "https://github.com/o/r/pull/1160", draft: false, check: { kind: "read", reading: reading({ pr: 1160, state: "clear", lanes: [], conflict_grade: null }) } },
      ],
    },
    read_at: "2026-12-12T12:00:00Z",
    ...over,
  };
}

const data = {} as LoomwrightWorkspaceResponse;
const props = (api: ReturnType<typeof fakeBridge>["bridge"]) => ({ api, workspace: 5, data, reload: () => undefined, action: null, args: { run: RUN }, pollMs: 60_000 });

function mount(overlap: LanesOverlapView | null, reading = false) {
  const fake = fakeBridge();
  const asked: unknown[] = [];
  fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
  fake.route("GET /loomwright/workspaces/:id/merge-overlap", (req) => {
    asked.push(req.query);
    return ok({ workspace_id: 5, run_id: RUN, overlap, reading });
  });
  render(<LanesTab {...props(fake.bridge)} />);
  return asked;
}

describe("the Lanes page's merge overlap", () => {
  it("shows each live lane's files and the open PR that shares them, in Loomwright's words", async () => {
    const asked = mount(view());
    await waitFor(() => expect(screen.getAllByTestId("lanes-files")).toHaveLength(2));
    expect(asked[0]).toEqual({ run: RUN });
    const [l6, l7] = byLaneNumber(screen.getAllByTestId("lanes-lane")).map((b) => within(b));
    expect(l6!.getByTestId("lanes-files-declared").textContent).toBe("Plans 5 files: a.sh, b.sh, c.sh, d.sh, e.sh");
    expect(l6!.getByTestId("lanes-files-changed").textContent).toBe("Has changed 1 file: a.sh");
    // Only the paths are in the code font, not the sentence around them.
    expect(l6!.getByTestId("lanes-files-changed").className).not.toContain("mono");
    expect(l6!.getByTestId("lanes-files-changed").querySelector(".loomwright-mono")?.textContent).toBe("a.sh");
    expect(l6!.getByTestId("lanes-overlap-pr").textContent).toBe("PR #1157 (not in this wave) shares 4 files with L6: a.sh, b.sh, c.sh, d.sh, conflict: simple (1 file, 2 hunks, largest 5 lines)");
    expect(l7!.queryByTestId("lanes-overlap-pr")).toBeNull();
    expect(screen.getByTestId("lanes-overlap-summary").textContent).toBe("Merges into the base: 2 open PRs checked: 1 shares files with a live lane.");
  });

  it("marks a complex conflict for attention", async () => {
    mount(view({ open_prs: { state: "read", open_count: 1, cut: false, prs: [{ number: 1150, title: "x", url: "https://github.com/o/r/pull/1150", draft: false, check: { kind: "read", reading: reading({ pr: 1150, conflict_grade: "complex", lanes: [overlapLane({ conflict_grade: "complex" })] }) } }] } }));
    const pr = await screen.findByTestId("lanes-overlap-pr");
    expect(pr.getAttribute("data-grade")).toBe("complex");
    expect(pr.textContent).toContain("complex conflict");
  });

  it("without GitHub says the open PRs can't be read, and still shows the lanes' files (invariant 5)", async () => {
    mount(view({ open_prs: { state: "no_github", why: "GitHub isn't connected in Studio, so the open PRs into the base can't be read." } }));
    await waitFor(() => expect(screen.getByTestId("lanes-overlap-summary").textContent).toBe("Merges into the base: GitHub isn't connected in Studio, so the open PRs into the base can't be read."));
    expect(screen.getAllByTestId("lanes-files")).toHaveLength(2);
    expect(screen.queryByTestId("lanes-overlap-pr")).toBeNull();
  });

  it("on a Loomwright without the check says so once, and shows no files block", async () => {
    mount(view({ supported: false, scope: { state: "unsupported", why: "This Loomwright doesn't check merges against lanes; update Loomwright." }, open_prs: { state: "unsupported", why: "This Loomwright doesn't check merges against lanes; update Loomwright." } }));
    await waitFor(() => expect(screen.getByTestId("lanes-overlap").getAttribute("data-state")).toBe("unsupported"));
    expect(screen.getAllByText("This Loomwright doesn't check merges against lanes; update Loomwright.")).toHaveLength(1);
    expect(screen.queryByTestId("lanes-files")).toBeNull();
  });

  it("says it is checking while the kernel's first read runs", async () => {
    mount(null, true);
    await waitFor(() => expect(screen.getByTestId("lanes-overlap").getAttribute("data-state")).toBe("reading"));
    expect(screen.getByTestId("lanes-overlap-note").textContent).toBe("Checking open PRs against these lanes' files with Loomwright…");
  });
});
