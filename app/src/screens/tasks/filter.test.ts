// The Tasks board's search and quick filters (D126): `./filter.ts`.
import { describe, expect, it } from "vitest";
import type { PausedRunView, RosterEntry, TaskBoardItem, TaskBoardKind, TaskTicketPr, UnclosedRunView } from "../../api/contract";
import { NO_FILTER, boardTally, cardInState, cardsIn, filterBoard, isFiltering, kindCounts, pausedRunInState, picksOf, stateCounts } from "./filter";
import type { FilterSource, TaskFilter } from "./filter";
import { buildBoard, cardOrder } from "./model";

/** A fixed "now": Fri 30 Oct 2026 14:22, local time. */
const NOW = new Date(2026, 9, 30, 14, 22, 0).getTime();
const at = (h: number, m: number): string => new Date(2026, 9, 30, h, m, 0).toISOString();

function item(kind: TaskBoardKind, id: number, state: string, overrides: Partial<TaskBoardItem> = {}): TaskBoardItem {
  return { kind, id, title: kind === "session" ? null : `Title ${id}`, state, agent: "mason", playbook: null, item_ref: null, session: null, tokens: null, started: at(13, 0), ended: null, updated: at(14, 0), creator_agent: null, creator_session: null, ticket_pr: null, auth_recovered_by: null, settled: null, ...overrides };
}

function pr(overrides: Partial<TaskTicketPr> = {}): TaskTicketPr {
  return { ticket: "clickup:86c1abc", repo: "vikashruhilgit/studio-sandbox", number: 21, url: "https://github.com/vikashruhilgit/studio-sandbox/pull/21", state: "open", head_sha: null, approvals: "none", ci: "green", owner_kind: null, merged_by_gate: false, updated: at(14, 0), ...overrides };
}

function paused(overrides: Partial<PausedRunView> = {}): PausedRunView {
  return { agent: "wright", checkout: "/Users/owner/code/loomwright", repo: "vikashruhilgit/loomwright", run_id: "automate-2026-12-09-005520", title: "Lanes catch up", pause_reason: "trail_pr_open", item: null, pr: null, stranded: false, blocked: null, resume_at: null, ...overrides };
}

const unclosed: UnclosedRunView = { agent: "wright", checkout: "/Users/owner/code/hub", run_id: "automate-2026-12-01-0900", title: "Old hub run", outcome: "failed", reason: "abandon script exited 1", pause_reason: null };

const ROSTER: readonly RosterEntry[] = [{ id: "mason", display_name: "Mason the Builder", avatar: { shape: "shark", hue: "teal" }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null } as RosterEntry];

const ITEMS: readonly TaskBoardItem[] = [
  item("task", 9, "waiting", { title: "Review the queue loop" }),
  item("task", 10, "working", { title: "Fix the retry reset", agent: null, creator_agent: "wright" }),
  item("task", 61, "parked", { title: "Add retry reset", ticket_pr: pr({ state: "parked" }) }),
  item("playbook_run", 3, "running", { title: "Nightly sweep", item_ref: "github:vikashruhilgit/hub#412", session: 41 }),
  item("playbook_run", 4, "failed", { title: "Morning digest", ended: at(9, 0) }),
  item("session", 41, "running", { agent: "wright" }),
  item("session", 42, "completed", { ended: at(10, 0) }),
  item("task", 12, "waiting on owner"),
];

function source(items: readonly TaskBoardItem[] = ITEMS, pausedRuns: readonly PausedRunView[] = [paused()], unclosedRuns: readonly UnclosedRunView[] = [unclosed]): FilterSource {
  return { board: buildBoard([{ state: "all", items }], NOW), pausedRuns, unclosedRuns, titles: new Map([[41, "Drain the backlog"]]), roster: ROSTER };
}

const f = (over: Partial<TaskFilter>): TaskFilter => ({ ...NO_FILTER, ...over });
/** The matching cards' keys, sorted (the board's own order is `buildBoard`'s, pinned in `model.test.ts`). */
const keys = (src: FilterSource, filter: TaskFilter): string[] => cardOrder(filterBoard(src, filter).board).map((c) => c.key).sort();
const runIds = (src: FilterSource, filter: TaskFilter): string[] => filterBoard(src, filter).pausedRuns.map((r) => r.run_id);

describe("nothing narrowing", () => {
  it("hands back the very board and run lists, every card counted", () => {
    const src = source();
    const out = filterBoard(src, NO_FILTER);
    expect(out.board).toBe(src.board);
    expect(out.pausedRuns).toBe(src.pausedRuns);
    expect(out.unclosedRuns).toBe(src.unclosedRuns);
    expect(out.shown).toBe(ITEMS.length + 2);
    expect(out.total).toBe(ITEMS.length + 2);
    expect(isFiltering(NO_FILTER)).toBe(false);
  });

  it("a search of only spaces narrows nothing", () => {
    expect(isFiltering(f({ query: "   " }))).toBe(false);
    expect(filterBoard(source(), f({ query: "  " })).shown).toBe(ITEMS.length + 2);
  });
});

describe("the search box", () => {
  it("finds a card by its title, case-insensitive, every word required", () => {
    expect(keys(source(), f({ query: "RETRY" }))).toEqual(["task:10", "task:61"]);
    expect(keys(source(), f({ query: "retry fix" }))).toEqual(["task:10"]);
    expect(keys(source(), f({ query: "retry nothing-like-this" }))).toEqual([]);
  });

  it("finds a card by its kind and number as the card writes it", () => {
    expect(keys(source(), f({ query: "task #9" }))).toEqual(["task:9"]);
    expect(keys(source(), f({ query: "session #42" }))).toEqual(["session:42"]);
  });

  it("finds a session card by the kernel's session title, matched by id", () => {
    expect(keys(source(), f({ query: "drain the backlog" }))).toEqual(["session:41"]);
  });

  it("finds a card by its agent id, the roster's name for it, and the creator agent", () => {
    expect(keys(source(), f({ query: "builder" }))).toContain("task:9");
    expect(keys(source(), f({ query: "wright" }))).toEqual(["session:41", "task:10"]);
  });

  it("finds a run by its item ref (the project) and its session; the session's own card too", () => {
    expect(keys(source(), f({ query: "hub#412" }))).toEqual(["playbook_run:3"]);
    expect(keys(source(), f({ query: "session #41" }))).toEqual(["playbook_run:3", "session:41"]);
  });

  it("finds a ticket's PR card by its repo, its number, its ticket and its link", () => {
    expect(keys(source(), f({ query: "studio-sandbox" }))).toEqual(["task:61"]);
    expect(keys(source(), f({ query: "#21" }))).toEqual(["task:61"]);
    expect(keys(source(), f({ query: "pr #21" }))).toEqual(["task:61"]);
    expect(keys(source(), f({ query: "86c1abc" }))).toEqual(["task:61"]);
  });

  it("finds a card by its state word, the Other group's included", () => {
    expect(keys(source(), f({ query: "waiting on owner" }))).toEqual(["task:12"]);
  });

  it("finds a Parked run by its run id, workspace folder, repo, item, PR number, pause reason and lanes", () => {
    const run = paused({ item: "lw-item4-lane-catchup", pr: "https://github.com/vikashruhilgit/loomwright/pull/1228", lane_runs: [{ lane: "L21", run_id: "automate-l21", item: "lane-item", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1230" }] });
    const src = source(ITEMS, [run]);
    for (const query of ["005520", "code/loomwright", "vikashruhilgit/loomwright", "lane-catchup", "#1228", "trail_pr_open", "L21", "#1230", "awaiting_merge"]) {
      expect(runIds(src, f({ query })), query).toEqual([run.run_id]);
    }
    expect(runIds(src, f({ query: "#21" }))).toEqual([]);
  });

  it("finds a Retired run by its run id, title and Loomwright's reason", () => {
    const src = source();
    expect(filterBoard(src, f({ query: "0900" })).unclosedRuns).toEqual([unclosed]);
    expect(filterBoard(src, f({ query: "abandon script" })).unclosedRuns).toEqual([unclosed]);
    expect(filterBoard(src, f({ query: "retry" })).unclosedRuns).toEqual([]);
  });
});

describe("the state chips", () => {
  it("Needs you, Working, Parked and Done today are the board's own columns", () => {
    const src = source();
    expect(keys(src, f({ state: "wait" }))).toEqual(["task:9"]);
    expect(keys(src, f({ state: "work" }))).toEqual(["playbook_run:3", "session:41", "task:10"]);
    expect(keys(src, f({ state: "park" }))).toEqual(["task:61"]);
    expect(keys(src, f({ state: "done" }))).toEqual(["playbook_run:4", "session:42"]);
    expect(keys(src, f({ state: "other" }))).toEqual(["task:12"]);
  });

  it("Failed is every card whose badge is red, an unrecovered failed:auth session included", () => {
    const authFailed = item("session", 50, "failed:auth");
    const src = source([...ITEMS, authFailed]);
    expect(keys(src, f({ state: "failed" }))).toEqual(["playbook_run:4", "session:50"]);
    expect(cardInState(cardOrder(src.board).find((c) => c.key === "session:42")!, "failed")).toBe(false);
  });

  it("Parked keeps the Parked and Retired run cards; Needs you keeps a Parked run only while a lane waits on the owner", () => {
    const quiet = paused({ run_id: "quiet" });
    const asking = paused({ run_id: "asking", lane_counts: { total: 3, running: 1, waiting: 1, done: 1, abandoned: 0, stopped: 0 } });
    const askingLane = paused({ run_id: "asking-lane", lanes: [{ lane: "L2", state: "awaiting_input" }] });
    const src = source(ITEMS, [quiet, asking, askingLane]);
    expect(runIds(src, f({ state: "park" }))).toEqual(["quiet", "asking", "asking-lane"]);
    expect(filterBoard(src, f({ state: "park" })).unclosedRuns).toEqual([unclosed]);
    expect(runIds(src, f({ state: "wait" }))).toEqual(["asking", "asking-lane"]);
    expect(filterBoard(src, f({ state: "wait" })).unclosedRuns).toEqual([]);
    for (const state of ["work", "done", "failed", "other"] as const) {
      expect(runIds(src, f({ state })), state).toEqual([]);
      expect(pausedRunInState(asking, state)).toBe(false);
    }
  });

  it("D129: a Working run card is Working, never Parked; an older kernel's run (no board_column) stays Parked", () => {
    const going = paused({ run_id: "going", lanes: [{ lane: "L1", state: "running" }], blocked: "lanes_running", board_column: "working" });
    const old = paused({ run_id: "old", lanes: [{ lane: "L1", state: "running" }], blocked: "lanes_running" });
    const src = source(ITEMS, [going, old]);
    expect(runIds(src, f({ state: "work" }))).toEqual(["going"]);
    expect(runIds(src, f({ state: "park" }))).toEqual(["old"]);
    expect(runIds(src, f({ state: "wait" }))).toEqual([]);
    expect(stateCounts(src, NO_FILTER)).toMatchObject({ work: 4, park: 3 });
    expect(filterBoard(src, f({ query: "working run" })).pausedRuns.map((r) => r.run_id)).toEqual(["going"]);
  });

  it("every column stays, emptied, Other included: a search or a pick never closes one", () => {
    const out = filterBoard(source(), f({ state: "wait" }));
    expect(out.board.columns.map((c) => [c.column.id, c.cards.length])).toEqual([["wait", 1], ["work", 0], ["park", 0], ["done", 0], ["other", 0]]);
    expect(out.board.waiting).toBe(1);
    expect(out.board.working).toBe(0);
  });
});

describe("the page's tally", () => {
  it("is the All, Working and Needs you chips' counts with nothing narrowing the board: run cards count", () => {
    const going = paused({ run_id: "going", lanes: [{ lane: "L1", state: "running" }], blocked: "lanes_running", board_column: "working" });
    const asking = paused({ run_id: "asking", lanes: [{ lane: "L2", state: "awaiting_input" }] });
    const src = source(ITEMS, [going, asking]);
    const counts = stateCounts(src, NO_FILTER);
    expect(boardTally(src)).toEqual({ total: counts.all, working: counts.work, waiting: counts.wait });
    // The board's own rows count fewer: the line used to read these, and disagreed with the chips.
    expect(boardTally(src).total).toBe(src.board.total + 2 + src.unclosedRuns.length);
    expect(boardTally(src).working).toBe(src.board.working + 1);
    expect(boardTally(src).waiting).toBe(src.board.waiting + 1);
  });

  it("ignores the filter: it is what the board holds", () => {
    const src = source();
    expect(boardTally(src).total).toBe(filterBoard(src, NO_FILTER).total);
  });
});

describe("the kind chips", () => {
  it("Tasks leaves out a ticket's PR card; Pull requests is only those", () => {
    expect(keys(source(), f({ kind: "task" }))).toEqual(["task:10", "task:12", "task:9"]);
    expect(keys(source(), f({ kind: "pr" }))).toEqual(["task:61"]);
  });

  it("Playbook runs and Sessions are their kinds; Loomwright runs are only the Parked and Retired run cards", () => {
    expect(keys(source(), f({ kind: "playbook_run" }))).toEqual(["playbook_run:3", "playbook_run:4"]);
    expect(keys(source(), f({ kind: "session" }))).toEqual(["session:41", "session:42"]);
    const runs = filterBoard(source(), f({ kind: "loomwright_run" }));
    expect(cardOrder(runs.board)).toEqual([]);
    expect(runs.shown).toBe(2);
    expect(filterBoard(source(), f({ kind: "task" })).pausedRuns).toEqual([]);
    expect(filterBoard(source(), f({ kind: "task" })).unclosedRuns).toEqual([]);
  });
});

describe("together", () => {
  it("the search, a state chip and a kind chip all have to hold", () => {
    const out = filterBoard(source(), { query: "retry", state: "work", kind: "task" });
    expect(cardOrder(out.board).map((c) => c.key)).toEqual(["task:10"]);
    expect(out.shown).toBe(1);
    expect(out.total).toBe(ITEMS.length + 2);
    expect(filterBoard(source(), { query: "retry", state: "done", kind: "task" }).shown).toBe(0);
  });

  it("each chip counts what it would show with the search and the other group's chip as they are", () => {
    const src = source();
    expect(stateCounts(src, NO_FILTER)).toEqual({ all: 10, wait: 1, work: 3, park: 3, done: 2, failed: 1, other: 1 });
    expect(kindCounts(src, NO_FILTER)).toEqual({ all: 10, task: 3, pr: 1, playbook_run: 2, session: 2, loomwright_run: 2 });
    // The state chip pressed narrows the kind counts, and the search narrows both; a chip's own pick never zeroes its siblings.
    const working = f({ state: "work" });
    expect(kindCounts(src, working)).toEqual({ all: 3, task: 1, pr: 0, playbook_run: 1, session: 1, loomwright_run: 0 });
    expect(stateCounts(src, working).wait).toBe(1);
    expect(stateCounts(src, f({ query: "retry" }))).toEqual({ all: 2, wait: 0, work: 1, park: 1, done: 0, failed: 0, other: 0 });
  });
});

describe("the field's short list", () => {
  const offered = (src: FilterSource, query = "", trust: "known" | "partial" = "known"): [string, number][] => picksOf(src, query, trust).map((p) => [p.id, p.count]);

  it("offers only what the board holds, and Needs you only for a run that asks", () => {
    expect(offered(source())).toEqual([["task", 3], ["pr", 1], ["playbook_run", 2], ["session", 2], ["loomwright_run", 2], ["failed", 1]]);
    const asking = paused({ run_id: "asking", lanes: [{ lane: "L2", state: "awaiting_input" }] });
    expect(offered(source(ITEMS, [asking]))).toContainEqual(["wait", 2]);
  });

  it("counts under the search, and leaves out what it finds none of", () => {
    expect(offered(source(), "retry")).toEqual([["task", 1], ["pr", 1]]);
  });

  it("keeps Loomwright runs while they are not known, and no other empty kind (D196)", () => {
    const none = { ...source(ITEMS, []), unclosedRuns: [] };
    expect(offered(none).map(([id]) => id)).not.toContain("loomwright_run");
    expect(offered(none, "", "partial")).toContainEqual(["loomwright_run", 0]);
  });

  it("a pressed heading narrows nothing by itself: the other columns keep their counts", () => {
    const only = filterBoard(source(), f({ only: "done" }));
    expect(only.shown).toBe(ITEMS.length + 2);
    expect(cardsIn(only, "park").count).toBe(3);
    expect(isFiltering(f({ only: "done" }))).toBe(true);
  });
});
