// @vitest-environment jsdom
// The two Upkeep sections of a project's Settings (the third Settings change). Setup checks puts what can be fixed first, in plain words, and
// folds what is ready; a check nobody ran is said apart. Cleanup stands the rows one click clears together together,
// says when and by which Loomwright its list was read, and never says "nothing" without a good read.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightReadinessCheck, LoomwrightWorkspaceResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { CleanupTab } from "./CleanupTab";
import { SetupTab } from "./SetupTab";
import { AT, check, report, workspace } from "./test-fixtures";
import { cleanupParts, rowWords, setupWords, sizeWords } from "./upkeep-model";
import { readJanitor } from "./model";

afterEach(cleanup);

const withChecks = (checks: readonly LoomwrightReadinessCheck[], running = false): Partial<LoomwrightWorkspaceResponse> => ({
  readiness: { running, result: { workspace_id: 5, path: "/Users/owner/code/repo-5", started_at: AT, finished_at: AT, checks } },
});

const props = (data: LoomwrightWorkspaceResponse, fake: FakeBridge = fakeBridge(), query = "") => ({ api: fake.bridge, workspace: 5, data, reload: () => undefined, action: null, args: {}, pollMs: 10, query });
const setup = (over: Partial<LoomwrightWorkspaceResponse>, query = "") => render(<SetupTab {...props(workspace(5, over), undefined, query)} />);
const clean = (over: Partial<LoomwrightWorkspaceResponse>, fake?: FakeBridge, query = "") => render(<CleanupTab {...props(workspace(5, over), fake, query)} />);

const PROVIDERS = check("setup:providers", "unknown", { evidence: "not run: setup-providers.sh check starts each provider's CLI", fix: { kind: "action", action: "setup", args: ["providers"], step: "Run it." } });

describe("Setup checks", () => {
  it("puts what can be fixed first, each with a plain name, what it means and its fix; ready ones fold", () => {
    setup(
      withChecks([
        check("install", "ok", { evidence: "Loomwright 19.2.0 at /x" }),
        check("base_branch", "missing", { evidence: ".supervisor/config.json pins no base_branch", fix: { kind: "action", action: "setup", args: ["base-branch"], step: "Run Loomwright's setup for base-branch in this project." } }),
        check("github_remote", "ok"),
        check("required_checks", "unknown", { fix: { kind: "studio", place: "repo_policy", step: "Detect it." } }),
        PROVIDERS,
      ]),
    );
    expect(screen.getByTestId("loomwright-setup-progress").textContent).toBe("2 to fix, 2 ready, 1 not checked.");
    const fix = screen.getByRole("list", { name: "To fix" });
    expect(within(fix).getAllByTestId("loomwright-check").map((c) => c.querySelector(".loomwright-upkeep-title")?.textContent)).toEqual(["No main branch chosen", "GitHub's required checks haven't been read"]);
    expect(fix.textContent).toContain("Runs guess which branch PRs go to.");
    const link = within(fix).getByTestId("loomwright-fix-link");
    expect(link.textContent).toBe("Choose it");
    expect(link.getAttribute("href")).toBe("#/loomwright/5/actions?action=setup&args=base-branch");
    // What the check itself said stays, as a small detail.
    expect(fix.textContent).toContain(".supervisor/config.json pins no base_branch");
    const ready = screen.getByTestId("loomwright-setup-ready") as HTMLDetailsElement;
    expect(ready.open).toBe(false);
    expect(within(ready).getAllByTestId("loomwright-check").map((c) => c.getAttribute("data-check"))).toEqual(["install", "github_remote"]);
    expect(ready.querySelector("summary")?.textContent).toBe("Ready2");
  });

  it("a check Studio never runs by itself is under Not checked, with why, and isn't something to fix", () => {
    setup(withChecks([check("install", "ok"), PROVIDERS]));
    expect(screen.getByTestId("loomwright-setup-progress").textContent).toBe("Nothing to fix. 1 ready, 1 not checked.");
    expect(screen.queryByRole("list", { name: "To fix" })).toBeNull();
    const row = screen.getByTestId("loomwright-setup-unchecked");
    expect(row.textContent).toContain("Whether the other AIs answer");
    expect(row.textContent).toContain("Checking sends each one a message, which uses tokens, so Studio never does it by itself.");
    // Nothing is left to fix, so what is ready is open.
    expect((screen.getByTestId("loomwright-setup-ready") as HTMLDetailsElement).open).toBe(true);
  });

  it("says all is ready only when every check ran and is ready", () => {
    setup(withChecks([check("install", "ok"), check("github_remote", "ok")]));
    expect(screen.getByTestId("loomwright-setup-progress").textContent).toBe("All 2 checks are ready.");
  });

  it("a check that failed as a whole says nothing here is known, never that nothing is left", () => {
    setup(withChecks([check("readiness", "unknown", { evidence: "the readiness run failed: boom" })]));
    expect(screen.getByTestId("loomwright-setup-failed").textContent).toBe("The check failed, so nothing here is known to be ready. (the readiness run failed: boom)");
    expect(screen.queryByTestId("loomwright-setup-progress")).toBeNull();
    expect(screen.getByTestId("loomwright-check-setup").textContent).toBe("Check again");
  });

  it("never checked, and checking for the first time, say so", () => {
    setup({ readiness: { running: false, result: null } });
    expect(screen.getByTestId("loomwright-setup-none").textContent).toBe("Not checked since Studio started, so what is ready isn't known.");
    expect(screen.getByTestId("loomwright-check-setup").textContent).toBe("Check now");
    cleanup();
    setup({ readiness: { running: true, result: null } });
    expect(screen.getByTestId("loomwright-setup-none").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("Checking the setup…");
  });

  it("a search keeps what matches, by plain name or by the check's own id, and opens the fold it is in", () => {
    const over = withChecks([check("install", "ok"), check("base_branch", "missing"), check("github_remote", "ok")]);
    setup(over, "github");
    expect(screen.getAllByTestId("loomwright-check").map((c) => c.getAttribute("data-check"))).toEqual(["github_remote"]);
    expect((screen.getByTestId("loomwright-setup-ready") as HTMLDetailsElement).open).toBe(true);
    cleanup();
    setup(over, "main branch");
    expect(screen.getAllByTestId("loomwright-check").map((c) => c.getAttribute("data-check"))).toEqual(["base_branch"]);
    cleanup();
    setup(over, "nothing like it");
    expect(screen.getByTestId("loomwright-search-none")).toBeTruthy();
    // The count is the check's, not the search's.
    expect(screen.getByTestId("loomwright-setup-progress").textContent).toBe("1 to fix, 2 ready.");
  });

  it("a check this Studio has no name for still shows, in the check's own words", () => {
    expect(setupWords(check("setup:brand-new", "partial"))).toEqual({ title: "Loomwright's brand new setup: Partly ready", means: null, fix: "Set it up" });
    expect(setupWords(check("gh_auth", "missing")).title).toBe("Gh auth: Missing");
  });
});

// ---- Cleanup ------------------------------------------------------------------------------------------------------

const r = (id: string, action: string, over: Record<string, unknown> = {}) => ({ id, group: "g", what: `${id} what`, action, reason: `${id} reason`, state: "", evidence: "", ...over });
const janitor = (rows: object[], over: Record<string, unknown> = {}) => ({
  bodies: {
    janitor: {
      schema_version: 1,
      generated_at: AT,
      summary: { rows: rows.length, actionable: rows.filter((x) => !["none", "force-unlock"].includes((x as { action: string }).action)).length },
      groups: [{ group: "g", title: "Worktrees and branches", notes: ["sweep: summary"], rows }],
      ...over,
    },
  },
  reports: [report("janitor", { plugin_version: "18.34.0" })],
});
const SWEEP = [r("br-1", "sweep-apply", { what: "branch a" }), r("br-2", "sweep-apply", { what: "branch b" })];
const PRUNE = [r("wtp-1", "worktree-prune"), r("wtp-2", "worktree-prune"), r("wtp-3", "worktree-prune")];
const OLD = [r("plugv-1", "plugin-version-remove", { what: "loomwright 18.1.0 in the plugin cache", size_mb: 600 }), r("plugv-2", "plugin-version-remove", { what: "loomwright 18.2.0 in the plugin cache", size_mb: 526 })];

describe("Cleanup", () => {
  it("says how many can be cleared, and when and by which Loomwright the list was read", () => {
    clean(janitor([...SWEEP, r("x", "none")]));
    expect(screen.getByTestId("loomwright-cleanup-count").textContent).toBe("2 can be cleared. Each is checked again before it goes.");
    expect(screen.getByTestId("loomwright-cleanup-read").textContent).toMatch(/^Read at \d\d:\d\d, 3 Dec, by Loomwright 18\.34\.0\.$/);
  });

  it("rows one click clears together are one row with one button, which sends one of them", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "auto", run: { id: 7, status: "done", outcome: "done", approval_id: null, session_id: null }, step: null, deduped: false }));
    clean(janitor([...SWEEP, ...PRUNE]), fake);
    expect(screen.getAllByTestId("loomwright-row-run")).toHaveLength(2);
    const branches = screen.getByTestId("loomwright-cleanup-together-sweep-apply");
    expect(branches.textContent).toContain("2 merged branches");
    expect(branches.textContent).toContain("One click clears all 2.");
    const records = screen.getByTestId("loomwright-cleanup-together-worktree-prune");
    expect(records.textContent).toContain("3 records of folders already gone");
    expect(records.textContent).toContain("Only git's own note is left. No file or branch is touched.");
    // Every row it stands for is still listed, with Loomwright's own reason.
    expect(within(records).getAllByTestId("loomwright-janitor-row").map((x) => x.getAttribute("data-id"))).toEqual(["wtp-1", "wtp-2", "wtp-3"]);
    expect(records.textContent).toContain("wtp-3 reason");
    await act(async () => {
      fireEvent.click(within(branches).getByRole("button", { name: "Clear all 2: 2 merged branches" }));
    });
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start").map((x) => x.req.body)).toEqual([{ input: { ids: "br-1" } }]));
  });

  it("old Loomwright versions fold into one line with their size, each still cleared by itself", () => {
    clean(janitor(OLD));
    const fold = screen.getByTestId("loomwright-cleanup-versions") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("2 old Loomwright versions 1.1 GB, nothing uses themOne at a time");
    expect(within(fold).getAllByRole("button", { hidden: true }).map((b) => b.getAttribute("aria-label"))).toEqual(["Clear Loomwright 18.1.0", "Clear Loomwright 18.2.0"]);
  });

  it("stopping a process says so on its button and keeps Loomwright's reason in view", () => {
    const why = "orphaned, but it is a live host session — reaping ends that session";
    clean(janitor([r("reg-1", "reap", { what: "worker process pid 10", reason: why, state: "orphaned" })]));
    const row = screen.getByTestId("loomwright-janitor-row");
    expect(within(row).getByRole("button").textContent).toBe("Stop it");
    const seen = within(row).getByText(why);
    expect(seen.closest("details")).toBeNull();
  });

  it("an action this Studio doesn't know keeps Loomwright's words and its Run", () => {
    clean(janitor([r("new-1", "brand-new")]));
    const row = screen.getByTestId("loomwright-janitor-row");
    expect(row.textContent).toContain("new-1 what");
    expect(row.textContent).toContain("new-1 reason");
    expect(within(row).getByRole("button").textContent).toBe("Run brand-new");
  });

  it("rows that are only reported fold into one line, by group, each with its reason, and offer no button", () => {
    clean(janitor([...SWEEP, r("lane-1", "none", { reason: "Its run removes it after the merge" })]));
    const kept = screen.getByTestId("loomwright-cleanup-kept") as HTMLDetailsElement;
    expect(kept.open).toBe(false);
    expect(kept.querySelector("summary")?.textContent).toBe("1 row only reportedIn use, or not Loomwright's");
    expect(kept.textContent).toContain("Worktrees and branches");
    expect(kept.textContent).toContain("Its run removes it after the merge");
    expect(kept.textContent).toContain("sweep: summary");
    expect(within(kept).queryAllByRole("button", { hidden: true })).toHaveLength(0);
  });

  it("nothing to clear is said only after a good read, and points at what happens after a merge", () => {
    clean(janitor([r("x", "none")]));
    const empty = screen.getByTestId("loomwright-cleanup-empty");
    expect(empty.textContent).toContain("Nothing to clear");
    expect(within(empty).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/run-settings");
    cleanup();
    // A part Loomwright couldn't look at: not "nothing".
    clean(janitor([r("unk-1", "none", { state: "unknown — run-lock.sh missing" })]));
    expect(screen.queryByTestId("loomwright-cleanup-empty")).toBeNull();
    expect(screen.getByTestId("loomwright-cleanup-partial").textContent).toBe("Loomwright couldn't look at 1 part, so there may be more to clear than is listed. It is under the rows only reported.");
  });

  it("an old list says so, and doesn't claim the failed read's Loomwright version", () => {
    clean({ ...janitor(SWEEP), reports: [report("janitor", { status: "failed", reason: "exit 1", stale: true, plugin_version: "19.2.0" })] });
    expect(screen.getByTestId("loomwright-cleanup-old").textContent).toBe("The last read failed. This list may be out of date. (exit 1)");
    expect(screen.getByTestId("loomwright-cleanup-read").textContent).toMatch(/^Read at \d\d:\d\d, 3 Dec\.$/);
    cleanup();
    // Nothing in an old list is not "nothing to clear".
    clean({ ...janitor([]), reports: [report("janitor", { status: "failed", reason: "exit 1", stale: true })] });
    expect(screen.queryByTestId("loomwright-cleanup-empty")).toBeNull();
  });

  it("never read, reading for the first time, and failed say which it is", () => {
    const absent = () => screen.getByTestId("loomwright-cleanup-absent").textContent;
    clean({ bodies: {}, reports: [report("janitor", { has_result: false, status: null, finished_at: null })] });
    expect(absent()).toBe("Not looked for yet, so what is left behind isn't known.");
    expect(screen.getByTestId("loomwright-refresh-cleanup").textContent).toBe("Look now");
    cleanup();
    clean({ bodies: {}, reports: [report("janitor", { has_result: false, status: null, running: true })] });
    expect(screen.getByRole("status").textContent).toBe("Looking for leftovers…");
    cleanup();
    clean({ bodies: {}, reports: [report("janitor", { has_result: false, status: "failed", reason: "exit 1" })] });
    expect(absent()).toBe("Can't read the leftovers. There may be some. (exit 1)");
    expect(screen.getByTestId("loomwright-refresh-cleanup").textContent).toBe("Read again");
  });

  it("a search keeps a set whole: its button clears every row in it, so its count never shrinks", () => {
    clean(janitor([...SWEEP, ...PRUNE, r("lane-1", "none")]), undefined, "br-1");
    expect(screen.getAllByTestId("loomwright-row-run")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Clear all 2: 2 merged branches" })).toBeTruthy();
    expect(screen.queryByTestId("loomwright-cleanup-kept")).toBeNull();
    cleanup();
    clean(janitor([...SWEEP, r("lane-1", "none")]), undefined, "lane-1");
    expect((screen.getByTestId("loomwright-cleanup-kept") as HTMLDetailsElement).open).toBe(true);
    expect(screen.queryAllByTestId("loomwright-row-run")).toHaveLength(0);
  });
});

describe("the words (pure)", () => {
  const rowOf = (raw: object) => {
    const view = readJanitor({ groups: [{ group: "g", rows: [raw] }] });
    if (view.kind !== "ok") throw new Error("not understood");
    return view.groups[0]?.rows[0] as Parameters<typeof rowWords>[0];
  };

  it("each action Loomwright can take has a plain name and button", () => {
    const words = (action: string, over = {}) => {
      const w = rowWords(rowOf(r("a", action, over)));
      return [w.title, w.run];
    };
    expect(words("wave-prune")).toEqual(["Folder of a finished run", "Clear"]);
    expect(words("lane-remove")).toEqual(["Folder of a finished lane", "Clear"]);
    expect(words("lock-reclaim")).toEqual(["A run lock nobody holds", "Clear"]);
    expect(words("run-finalize")).toEqual(["A finished run still marked paused", "Mark it done"]);
    expect(words("config-restore")).toEqual(["Loomwright's settings, left changed by a run that ended", "Put them back"]);
    expect(words("reap", { state: "finished", what: "3 finished registry entries" })).toEqual(["3 finished process notes", "Clear"]);
    expect(words("stop-unregistered")).toEqual(["A process left running", "Stop it"]);
  });

  it("a set of branches and folders names both; one row is not 'all 1'", () => {
    const parts = (rows: object[]) => {
      const view = readJanitor({ groups: [{ group: "g", rows }] });
      if (view.kind !== "ok") throw new Error("not understood");
      return cleanupParts(view);
    };
    expect(parts([r("br-1", "sweep-apply", { what: "branch a" }), r("wt-1", "sweep-apply", { what: "worktree /x" })]).together[0]?.title).toBe("1 merged branch and 1 finished work folder");
    expect(parts([r("br-1", "sweep-apply", { what: "branch a" })]).together[0]).toMatchObject({ title: "1 merged branch", run: "Clear" });
  });

  it("sizes read in MB, then GB", () => {
    expect([sizeWords(23), sizeWords(680), sizeWords(1126), sizeWords(0)]).toEqual(["23 MB", "680 MB", "1.1 GB", "under 1 MB"]);
  });
});
