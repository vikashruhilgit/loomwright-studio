// @vitest-environment jsdom
// D184: every other place that lists or counts a run's lanes agrees with the Lanes page: an earlier try is under the lane
// that replaced it, a put-off lane waits, and only a dropped one is abandoned. The lanes are the live run
// automate-2026-12-17-202218's, as the kernel reads them.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LanePutOff, LaneRunView, LaneView } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { laneRowText, laneSummary } from "../tasks/ParkedRunCard";
import type { LoomwrightAutomateRun } from "../../api/contract";
import { RunCard } from "./RunCard";
import { runCards } from "./runs-model";
import { foldTries, putOffWords, rowCounts } from "./lane-tries";
import { itemPlaceWords, laneTally, laneTallyText, queueItems } from "./planRun";

afterEach(cleanup);

const RUN = "automate-2026-12-17-202218";
const CONFIG = ".supervisor/requirements/archive-approved/08a-config-check-core-cli-floor-hooks-loaded.md";
const ROUTING = ".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md";
const NO_PR = "Its plan stopped without a PR.";
const put = (as: string | null, over: Partial<LanePutOff> = {}): LanePutOff => ({ item: as === null ? "waiting" : "retried", retried_as: as, reason: NO_PR, ...over });
const lane = (name: string, item: string, over: Partial<LaneView> = {}): LaneView => ({ lane: name, item, state: "abandoned", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false, ...over });
/** The routing item tried five times, the config check put off and not tried again yet. */
const LANES: LaneView[] = [
  lane("L18", ROUTING, { put_off: put("L26") }),
  lane("L19", ROUTING, { put_off: put("L26") }),
  lane("L25", CONFIG, { put_off: put(null) }),
  lane("L26", ROUTING, { state: "running" }),
];

describe("the words and the fold", () => {
  it("says where the item went, for each thing the kernel can say", () => {
    expect(putOffWords(put("L26"))).toBe("deferred, retried as L26");
    expect((["waiting", "done", "dropped", "ended"] as const).map((item) => putOffWords(put(null, { item })))).toEqual([
      "deferred, waiting to be tried again",
      "deferred, its item is done",
      "deferred, its item was dropped later",
      "deferred, not tried again in this run",
    ]);
  });

  it("keeps a lane with no put_off, and a try whose newer lane is not listed, as rows of their own", () => {
    expect(foldTries([lane("L3", "a"), lane("L4", "a", { put_off: put("L9") })]).map((g) => [g.lane.lane, g.tries.length])).toEqual([["L3", 0], ["L4", 0]]);
    expect(foldTries(LANES).map((g) => [g.lane.lane, g.tries.map((t) => t.lane)])).toEqual([["L25", []], ["L26", ["L19", "L18"]]]);
  });

  it("counts rows: the tries out of the total, the put-off lanes out of the abandoned; an older kernel's counts as they are", () => {
    expect(rowCounts({ total: 29, abandoned: 7, retried: 5, deferred: 1 })).toEqual({ total: 24, abandoned: 1, deferred: 1, tries: 5 });
    expect(rowCounts({ total: 3, abandoned: 1 })).toEqual({ total: 3, abandoned: 1, deferred: 0, tries: 0 });
  });
});

describe("the other places that show lanes", () => {
  it("the Tasks card: its summary counts its rows, and a row names its earlier tries", () => {
    const s = laneSummary({ total: 4, running: 1, waiting: 0, done: 0, abandoned: 3, stopped: 0, retried: 2, deferred: 1 });
    expect(`${s.lead}${s.waiting}${s.tail}`).toBe("2 lanes: 1 running, 0 waiting on you, 0 done, 1 deferred (and 2 earlier tries)");
    const run = { lane: "L26", run_id: null, item: ROUTING, state: "running", pr: null };
    expect(laneRowText(run, [{ lane: "L19" }, { lane: "L18" }])).toBe("L26 · running · 2 earlier tries: L19, L18");
    expect(laneRowText({ ...run, lane: "L25", state: "abandoned", put_off: put(null) })).toBe(`L25 · deferred, waiting to be tried again: ${NO_PR}`);
    expect(laneRowText({ ...run, lane: "L7", state: "abandoned" })).toBe("L7 · abandoned");
  });

  it("the backlog row's tally leaves the tries out and calls a put-off lane deferred", () => {
    expect(laneTallyText(laneTally([...LANES, lane("L7", "x")]))).toBe("1 abandoned, 1 deferred, 1 running");
  });

  it("the Queue tab: an item waiting to be tried again is Next, never In progress", () => {
    const item = (path: string) => ({ path, check: "open" as const, reason: null, current: false, current_status: null, branch: null, prs: [] });
    const rows = queueItems({ items: [item(CONFIG), item(ROUTING)] } as unknown as Parameters<typeof queueItems>[0], LANES);
    expect(rows.map((r) => [r.lane?.lane, r.group])).toEqual([["L25", "next"], ["L26", "in_progress"]]);
  });

  it("a backlog item's place says it waits and why", () => {
    expect(itemPlaceWords(CONFIG, RUN, [{ parent_run_id: RUN, lanes: LANES, fill: null }])).toBe(`L25 in run ${RUN}: deferred, waiting to be tried again. ${NO_PR}`);
  });

  it("a run's card lists one line per item, its earlier tries closed under it", async () => {
    const fake = fakeBridge();
    const lanes: LaneRunView = { lane_run: 1, parent_run_id: RUN, coordinator_session: 339, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: LANES, questions: [], read_error: null, not_cli_login: [], last_stop: null, fill: null };
    const run: LoomwrightAutomateRun = { kind: "run", origin: "checkout", run_id: RUN, title: "", status: "running", pause_reason: null, source: null, parallel: 5, items: [], checked: 0, first_at: null, last_at: null };
    const reads = { paused: [], lanes: [lanes], running: null, known: true };
    render(<RunCard api={fake.bridge} workspace={5} pollMs={60_000} card={runCards([run], reads, [])[0]!} plan={undefined} reads={reads} items={[]} itemCtx={{ api: fake.bridge, workspace: 5, repo: null, lanes: [lanes] }} open={false} toggle={() => undefined} linked={false} />);
    const rows = await screen.findAllByTestId("loomwright-automate-lane");
    expect(rows.map((r) => r.dataset.lane)).toEqual(["L26", "L25"]);
    expect(rows[1]?.textContent).toContain(`deferred, waiting to be tried again`);
    const tries = within(rows[0] as HTMLElement).getByTestId("lane-earlier-tries") as HTMLDetailsElement;
    expect(tries.open).toBe(false);
    fireEvent.click(within(tries).getByText("2 earlier tries"));
    expect(within(tries).getAllByRole("listitem").map((t) => t.textContent)).toEqual([`L19 deferred, retried as L26. ${NO_PR}`, `L18 deferred, retried as L26. ${NO_PR}`]);
  });
});
