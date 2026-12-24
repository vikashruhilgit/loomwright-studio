// @vitest-environment jsdom
// D179: a lane that left the run without landing shows how it ended and what became of its item (Loomwright's
// `lane-status --json` `end`, loomwright#1293), never a bare "abandoned". The ends below are the live run
// automate-2026-12-17-202218's, as the kernel's `laneEndOf` reads them (kernel/test/fixtures/lane-end/).
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LaneDetail, LaneEnd, LanePageView, LanePutOff, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { timeText } from "./model";
import { LanesTab, laneEndBadge, laneFateText, laneRetryable } from "./LanesTab";

afterEach(cleanup);

const RUN = "automate-2026-12-17-202218";
const PR_1284 = "https://github.com/vikashruhilgit/loomwright/pull/1284";
const PR_1286 = "https://github.com/vikashruhilgit/loomwright/pull/1286";
const ROUTING = ".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md";
const GUARD = ".supervisor/requirements/archive-approved/07-unattended-runs-refuse-to-continue-with-the-test-integrity-guard-unarmed.md";

const clash = (lanes: { lane: string; pr: string | null }[], cleared = true): LaneEnd["blocker"] => ({ lanes, paths: ["loomwright/scripts/test-dispatch-pr-review.sh"], paths_total: 1, cleared });
const DEFER_L15 = (retry: string | null): LaneEnd => ({
  outcome: "deferred",
  reason_code: "AUT-OVERLAP",
  reason: "Deferred to a later wave: it changes the same files as L15 (loomwright/scripts/test-dispatch-pr-review.sh)",
  blocker: clash([{ lane: "L15", pr: PR_1284 }]),
  item_fate: { state: "requeued", lane: retry, pr: null },
  clears_when: "it frees once L15 merges",
});
const L16_END: LaneEnd = {
  outcome: "deferred",
  reason_code: "no_pr_stop",
  reason: "Deferred to a later wave after its plan stopped with no PR",
  blocker: null,
  item_fate: { state: "done_by", lane: "L17", pr: PR_1286 },
  clears_when: "the owner refines the requirement; the next plan-waves plans it again",
};

function lane(name: string, over: Partial<LaneDetail> = {}): LaneDetail {
  const n = Number(name.slice(1));
  return {
    lane: name,
    kernel_state: "abandoned",
    state: "abandoned",
    reason: null,
    item: ROUTING,
    branch: null,
    pr: null,
    pr_state: null,
    ci: null,
    ci_slot: null,
    started_at: `2026-12-22T00:${String(n).padStart(2, "0")}:00Z`,
    ended_at: null,
    steps: [],
    wave: null,
    counted_tokens: 0,
    partial: false,
    holds: null,
    progress: [],
    questions: [],
    tell: "closed",
    end: null,
    ...over,
  };
}

const CONFIG = ".supervisor/requirements/archive-approved/08a-config-check-core-cli-floor-hooks-loaded.md";
/** What the kernel's `laneTriesOf` reads off the live run (kernel/test/d184-lane-tries.test.ts). */
const NO_PR = "Its plan stopped without a PR.";
const SAME_FILE = "It changes the same file as L15: loomwright/scripts/test-dispatch-pr-review.sh.";
const retried = (as: string, reason: string): LanePutOff => ({ item: "retried", retried_as: as, reason });
const LIVE: LaneDetail[] = [
  lane("L15", { kernel_state: "done", state: "removed", item: ".supervisor/requirements/budget.md", pr: PR_1284, pr_state: "MERGED" }),
  lane("L16", { item: GUARD, end: L16_END, put_off: retried("L17", NO_PR) }),
  lane("L17", { kernel_state: "done", state: "removed", item: GUARD, pr: PR_1286, pr_state: "MERGED" }),
  lane("L18", { end: { ...DEFER_L15("L26"), blocker: { lanes: [{ lane: "L15", pr: PR_1284 }, { lane: "L19", pr: null }], paths: ["a.sh", "b.sh"], paths_total: 6, cleared: true } }, put_off: retried("L26", "It changes the same files as L15 and L19: a.sh and 5 more.") }),
  lane("L19", { end: DEFER_L15("L26"), put_off: retried("L26", SAME_FILE) }),
  lane("L20", { end: DEFER_L15("L26"), put_off: retried("L26", SAME_FILE) }),
  lane("L21", { end: DEFER_L15("L26"), put_off: retried("L26", SAME_FILE) }),
  lane("L25", { item: CONFIG, end: { ...L16_END, item_fate: { state: "requeued", lane: "L27", pr: null } }, put_off: retried("L27", NO_PR) }),
  lane("L26", { kernel_state: "running", state: "running", pr: "https://github.com/vikashruhilgit/loomwright/pull/1306" }),
  lane("L27", { kernel_state: "running", state: "running", item: CONFIG }),
];

function page(lanes: LaneDetail[], over: Partial<LanePageView> = {}): LanePageView {
  return { lane_run: 1, parent_run_id: RUN, coordinator_session: 339, agent: "lw-manager", settled: false, counts: { total: lanes.length, running: 2, waiting: 0, done: 2, abandoned: 6, stopped: 0, retried: 6, deferred: 0 }, generated_at: null, run_started_at: null, lanes, read_error: null, lane_states_read: true, ...over };
}
const data = {} as LoomwrightWorkspaceResponse;
async function mount(view: LanePageView, args: Record<string, string> = { run: RUN }) {
  const fake = fakeBridge();
  fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: view }));
  render(<LanesTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={60_000} />);
  return screen.findAllByTestId("lanes-lane");
}
/** A lane's start as the page writes it. */
const started = (name: string): string => timeText(LIVE.find((l) => l.lane === name)?.started_at as string);
const rowOf = (blocks: HTMLElement[], name: string) => within(blocks.find((b) => b.dataset.lane === name) as HTMLElement);

describe("the words (D179)", () => {
  it("badge: the outcome and the short why", () => {
    expect(laneEndBadge(DEFER_L15("L21"))).toEqual({ words: "deferred — clash with L15, cleared", tone: "neutral" });
    expect(laneEndBadge({ ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: null }], false) })).toEqual({ words: "deferred — clash with L15", tone: "neutral" });
    expect(laneEndBadge({ ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: null }, { lane: "L19", pr: null }, { lane: "L20", pr: null }]) }).words).toBe("deferred — clash with L15 and 2 more, cleared");
    expect(laneEndBadge(L16_END).words).toBe("deferred — no PR");
    expect(laneEndBadge({ ...L16_END, outcome: "stopped", reason_code: "owner_stop" })).toEqual({ words: "stopped — you stopped it", tone: "parked" });
    expect(laneEndBadge({ ...L16_END, outcome: "failed", reason_code: "escalated" }).words).toBe("failed");
    // An outcome Studio does not know reads "ended"; its reason is shown in the block.
    expect(laneEndBadge({ ...L16_END, outcome: null, reason_code: null }).words).toBe("ended");
  });

  it("fate: retried as, done by, queued again, dropped", () => {
    expect(laneFateText({ state: "requeued", lane: "L21", pr: null })).toBe("retried as L21");
    expect(laneFateText({ state: "requeued", lane: null, pr: null })).toBe("queued to run again");
    expect(laneFateText({ state: "done_by", lane: "L17", pr: PR_1286 })).toBe("done by L17");
    expect(laneFateText({ state: "done_by", lane: null, pr: null })).toBe("done");
    expect(laneFateText({ state: "dropped", lane: null, pr: null })).toBe("dropped");
  });

  it("Retry only for an item really given up on: stopped or failed, and dropped", () => {
    const dropped = { state: "dropped" as const, lane: null, pr: null };
    expect(laneRetryable({ end: { ...L16_END, outcome: "stopped", item_fate: dropped } })).toBe(true);
    expect(laneRetryable({ end: { ...L16_END, outcome: "failed", item_fate: dropped } })).toBe(true);
    expect(laneRetryable({ end: { ...L16_END, outcome: "deferred", item_fate: dropped } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "failed", item_fate: { state: "requeued", lane: null, pr: null } } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "stopped", item_fate: { state: "done_by", lane: "L43", pr: null } } })).toBe(false);
    expect(laneRetryable({ end: { ...L16_END, outcome: "superseded", item_fate: dropped } })).toBe(false);
    expect(laneRetryable({ end: null })).toBe(false);
    expect(laneRetryable({})).toBe(false);
  });
});

describe("the Lanes page on the live run (D179)", () => {
  it("one row per item: L16 folds under L17, L18 to L21 under L26, L25 under L27, closed until opened (D184)", async () => {
    const blocks = await mount(page(LIVE));
    expect(blocks.map((b) => b.dataset.lane)).toEqual(["L27", "L26", "L17", "L15"]);
    expect(blocks.map((b) => within(b).queryByTestId("lanes-tries-toggle")?.textContent ?? null)).toEqual(["1 earlier try", "4 earlier tries", "1 earlier try", null]);
    expect(within(screen.getByTestId("lanes-list")).queryByText(/abandoned/)).toBeNull();
    // The head counts the rows: four lanes, and the six tries apart.
    expect(screen.getByTestId("lanes-summary").getAttribute("aria-label")).toBe("4 lanes");
    expect(screen.getAllByTestId("lanes-count").map((c) => c.textContent)).toEqual(["2 running", "0 waiting on you", "2 done", "6 earlier tries"]);
  });

  it("opening the fold shows each try, why it was put off, and the detail its row had (D184)", async () => {
    const blocks = await mount(page(LIVE));
    const l26 = rowOf(blocks, "L26");
    fireEvent.click(l26.getByTestId("lanes-tries-toggle"));
    const tries = within(l26.getByRole("list", { name: "Earlier tries of L26's item" })).getAllByTestId("lanes-lane");
    expect(tries.map((t) => t.dataset.lane)).toEqual(["L21", "L20", "L19", "L18"]);
    const l20 = rowOf(tries, "L20");
    expect(l20.getByText("deferred, retried as L26")).toBeTruthy();
    expect(l20.getByTestId("lanes-put-off").textContent).toBe("It changes the same file as L15: loomwright/scripts/test-dispatch-pr-review.sh.");
    expect(l20.queryByTestId("lanes-row-fate")).toBeNull();
    fireEvent.click(l20.getByTestId("lanes-lane-toggle"));
    expect(l20.getByTestId("lanes-started").textContent).toBe(started("L20"));
    expect(within(l20.getByTestId("lanes-end-blocker")).getByRole("link", { name: "PR #1284" })).toBeTruthy();
    expect(l20.getByTestId("lanes-end-cleared").textContent).toBe(" · cleared since");
    expect(l20.queryByTestId("lanes-end-retry")).toBeNull();
    // The replacement that is done keeps its own row and PR; its try says why it stopped.
    const l17 = rowOf(blocks, "L17");
    expect(within(l17.getByTestId("lanes-pr")).getByRole("link", { name: "PR #1286" })).toBeTruthy();
    fireEvent.click(l17.getByTestId("lanes-tries-toggle"));
    expect(l17.getByText("deferred, retried as L17")).toBeTruthy();
    expect(l17.getByTestId("lanes-put-off").textContent).toBe("Its plan stopped without a PR.");
    fireEvent.click(l17.getByTestId("lanes-tries-toggle"));
    expect(l17.queryByTestId("lanes-put-off")).toBeNull();
  });

  it("a link to an earlier try opens its fold and the try; Expand all and Collapse all act on the folds too (D184)", async () => {
    await mount(page(LIVE), { run: RUN, lane: "L19" });
    const l19 = () => screen.queryAllByTestId("lanes-lane").find((b) => b.dataset.lane === "L19");
    expect(l19()?.dataset.focused).toBe("true");
    expect(l19()?.dataset.collapsed).toBeUndefined();
    fireEvent.click(screen.getByTestId("lanes-collapse-all"));
    expect(l19()).toBeUndefined();
    fireEvent.click(screen.getByTestId("lanes-expand-all"));
    expect(screen.getAllByTestId("lanes-lane")).toHaveLength(10);
  });

  it("a put-off lane with nothing after it keeps its row, says it waits and why, and sorts above the done lanes (D184)", async () => {
    const waiting = LIVE.filter((l) => l.lane !== "L27").map((l) => (l.lane === "L25" ? { ...l, put_off: { item: "waiting" as const, retried_as: null, reason: "Its plan stopped without a PR." } } : l));
    const blocks = await mount(page(waiting, { counts: { total: 9, running: 1, waiting: 0, done: 2, abandoned: 6, stopped: 0, retried: 5, deferred: 1 } }));
    expect(blocks.map((b) => b.dataset.lane)).toEqual(["L26", "L25", "L17", "L15"]);
    expect(rowOf(blocks, "L25").getByText("deferred, waiting to be tried again")).toBeTruthy();
    expect(rowOf(blocks, "L25").getByTestId("lanes-put-off").textContent).toBe("Its plan stopped without a PR.");
    expect(screen.getAllByTestId("lanes-count").map((c) => c.textContent)).toEqual(["1 running", "0 waiting on you", "2 done", "1 deferred", "5 earlier tries"]);
  });

  it("a dropped lane says abandoned and its item dropped, never deferred, even beside a later lane of the item (D184)", async () => {
    const dropped = lane("L18", { put_off: null, end: { ...L16_END, outcome: "stopped", reason: "Stopped by the owner; the item is checked off as skipped", item_fate: { state: "dropped", lane: null, pr: null } } });
    const blocks = await mount(page([dropped, lane("L26", { kernel_state: "running", state: "running" })], { counts: { total: 2, running: 1, waiting: 0, done: 0, abandoned: 1, stopped: 0 } }));
    expect(blocks.map((b) => b.dataset.lane)).toEqual(["L26", "L18"]);
    expect(rowOf(blocks, "L18").getByText("abandoned — no PR")).toBeTruthy();
    expect(rowOf(blocks, "L18").getByTestId("lanes-row-fate").textContent).toBe("dropped");
    expect(screen.getAllByTestId("lanes-count").map((c) => c.textContent)).toContain("1 abandoned");
  });

  it("Running now does not count a put-off lane as finished (D184)", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page(LIVE) }));
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [{ lane_run: 1, parent_run_id: RUN, coordinator_session: 339, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null, fill: null }] }));
    render(<LanesTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={{}} pollMs={60_000} />);
    expect((await screen.findByTestId("lanes-now-count")).textContent).toBe("2 lanes working, 2 finished");
  });

  it("a requeued no-PR defer says the owner's step; a clash still holding says when it frees", async () => {
    const blocks = await mount(page([lane("L5", { item: GUARD, end: { ...L16_END, item_fate: { state: "requeued", lane: null, pr: null } } }), lane("L6", { end: { ...DEFER_L15(null), blocker: clash([{ lane: "L15", pr: PR_1284 }], false) } })]));
    const l5 = rowOf(blocks, "L5");
    fireEvent.click(l5.getByTestId("lanes-lane-toggle"));
    expect(l5.getByTestId("lanes-end-clears").textContent).toBe("the owner refines the requirement; the next plan-waves plans it again");
    const l6 = rowOf(blocks, "L6");
    fireEvent.click(l6.getByTestId("lanes-lane-toggle"));
    expect(l6.getByTestId("lanes-end-cleared").textContent).toBe(" · it frees once L15 merges");
    expect(l6.getByTestId("lanes-end-files").textContent).toContain("Shared 1 file");
  });

  it("offers Retry from Requirements for a dropped item, and not once the run is settled", async () => {
    const dropped = lane("L7", { kernel_state: "done", state: "removed", end: { outcome: "stopped", reason_code: "owner_stop", reason: "Stopped by the owner; its item was checked off as skipped", blocker: null, item_fate: { state: "dropped", lane: null, pr: null }, clears_when: null } });
    let blocks = await mount(page([dropped]));
    let l7 = rowOf(blocks, "L7");
    expect(l7.getByText("stopped — you stopped it")).toBeTruthy();
    expect(l7.getByTestId("lanes-row-fate").textContent).toBe("dropped");
    fireEvent.click(l7.getByTestId("lanes-lane-toggle"));
    expect(l7.getByTestId("lanes-end-retry-go").getAttribute("href")).toBe("#/loomwright/5/requirements");
    cleanup();
    blocks = await mount(page([dropped], { settled: true }));
    l7 = rowOf(blocks, "L7");
    fireEvent.click(l7.getByTestId("lanes-lane-toggle"));
    expect(l7.queryByTestId("lanes-end-retry")).toBeNull();
  });

  it("a lane with no end (an older Loomwright or kernel) keeps today's badge", async () => {
    const { end: _none, ...old } = lane("L8");
    const blocks = await mount(page([old as LaneDetail]));
    expect(rowOf(blocks, "L8").getByText("abandoned")).toBeTruthy();
    expect(rowOf(blocks, "L8").queryByTestId("lanes-row-fate")).toBeNull();
  });

  it("renders Loomwright's words as text, never markup", async () => {
    const blocks = await mount(page([lane("L9", { end: { ...DEFER_L15(null), reason: "<img src=x onerror=alert(1)>" } })]));
    const l9 = rowOf(blocks, "L9");
    fireEvent.click(l9.getByTestId("lanes-lane-toggle"));
    expect(l9.getByTestId("lanes-end-reason").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });
});
