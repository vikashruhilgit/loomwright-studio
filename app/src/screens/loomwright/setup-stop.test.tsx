// @vitest-environment jsdom
// D304: a run or lanes stopped for a changed setup, in the same words wherever they show, with a way to the card.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PausedRunView } from "../../api/contract";
import { ParkedRunCard } from "../tasks/ParkedRunCard";
import { plainPause } from "./held-elsewhere";
import { PlanRunBody } from "./PlanRunStatus";
import type { PlanRunCalls } from "./PlanRunStatus";
import { setupStopped } from "./setup-stop";

afterEach(cleanup);

const run = (over: Partial<PausedRunView> = {}): PausedRunView => ({
  agent: "mason", checkout: "/work/sandbox", repo: "o/r", run_id: "automate-2026-12-30-090000", title: "Small fixes", pause_reason: "config_integrity_refused",
  item: null, pr: null, stranded: false, blocked: null, resume_at: null, setup_stop: { why: "drift", at: null }, setup_cards: [{ lane: null, card: 7 }], ...over,
});
const lane = (name: string) => ({ lane: name, run_id: null, item: null, state: "config_integrity_refused", pr: null, setup_stop: { why: "drift" as const, at: null } });
const WAITS = "Waiting for your yes: your setup or instructions changed.";

const draw = (view: PausedRunView) =>
  render(
    <ul>
      <ParkedRunCard run={view} agent={{ id: "mason", name: "Mason" }} offline={false} onResume={async () => ({ ok: true, status: 200, body: {} })} />
    </ul>,
  );

describe("a run stopped for a changed setup", () => {
  it("says it waits for a yes and links to the card, without Loomwright's own word", () => {
    draw(run());
    expect(screen.getByTestId("parked-run-reason").textContent).toBe(`${WAITS} Review the change`);
    expect(screen.getByTestId("setup-stop-link").getAttribute("href")).toBe("#/approvals/7");
    expect(document.body.textContent).not.toMatch(/config.integrity/);
  });

  it("the same for one that stopped after it had picked its item, whose file still says running", () => {
    draw(run({ stranded: true, pause_reason: null }));
    expect(screen.getByTestId("parked-run-reason").textContent).toBe(`${WAITS} Review the change`);
    expect(document.body.textContent).not.toContain("stranded");
  });

  it("counts the lanes that one answer covers", () => {
    expect(setupStopped(run({ setup_stop: undefined, setup_cards: ["L1", "L2", "L3"].map((l) => ({ lane: l, card: 7 })), lane_runs: [lane("L1"), lane("L2"), { lane: "L4", run_id: null, item: null, state: "running", pr: null }, lane("L3")] }))).toMatchObject({ whole: false, parts: [{ card: 7, text: "Lanes L1, L2 and L3 are waiting for your yes: your setup or instructions changed. One answer covers all 3 lanes." }] });
  });

  it("lanes with a card each are said one by one, each with its own link; one without a card is no part of them", () => {
    draw(run({ setup_stop: undefined, setup_cards: [{ lane: "L1", card: 8 }, { lane: "L2", card: 9 }], lane_runs: [lane("L1"), lane("L2"), lane("L3")] }));
    expect(screen.getAllByTestId("setup-stop-link").map((a) => a.getAttribute("href"))).toEqual(["#/approvals/8", "#/approvals/9"]);
    const text = screen.getByTestId("setup-stop").textContent;
    expect(text).toBe("Lane L1 is waiting for your yes: your setup or instructions changed. Review the change Lane L2 is waiting for your yes: your setup or instructions changed. Review the change Lane L3 stopped: your setup or instructions changed. If no card for it comes up in Approvals, resume it yourself.");
    expect(text).not.toContain("One answer");
  });

  it("lanes that stopped for different reasons are each given their own", () => {
    const old = { ...lane("L2"), setup_stop: { why: "cli_below_min" as const, at: null } };
    expect(setupStopped(run({ setup_stop: undefined, setup_cards: [{ lane: "L1", card: 8 }], lane_runs: [lane("L1"), old] }))).toMatchObject({ waits: true, parts: [{ card: 8 }, { card: undefined, text: "Lane L2 stopped: the Claude tool on this computer is too old for Loomwright. Update it, then resume." }] });
  });

  const whys = ["drift", "unreadable", "cli_below_min", "hooks_not_loaded", "unknown"] as const;
  const stops = whys.map((why, i) => ({ ...lane(`L${i + 1}`), setup_stop: { why, at: null } }));
  const working = { lane: "L9", run_id: null, item: null, state: "running", pr: null };
  const rows = (): (string | null)[] => screen.queryAllByTestId(/^parked-run-lane-L/).map((r) => r.textContent);

  it.each([
    ["one lane with a card", [lane("L1")], [{ lane: "L1", card: 8 }]],
    ["a card each", [lane("L1"), lane("L2")], [{ lane: "L1", card: 8 }, { lane: "L2", card: 9 }]],
    ["one card for all", [lane("L1"), lane("L2")], [{ lane: "L1", card: 8 }, { lane: "L2", card: 8 }]],
    ["every reason there is, no card", stops, []],
  ])("each stop is said once: no list below for %s", (_what, lane_runs, setup_cards) => {
    draw(run({ setup_stop: undefined, setup_cards, lane_runs }));
    expect(screen.queryByTestId("parked-run-lane-rows")).toBeNull();
    for (const l of lane_runs) expect(screen.getByTestId("setup-stop").textContent).toContain(l.lane);
    expect(screen.getByTestId("setup-stop").textContent).toContain("your setup or instructions changed");
    expect(screen.queryAllByTestId("setup-stop-link")).toHaveLength(new Set(setup_cards.map((c) => c.card)).size);
    expect(screen.getByTestId("parked-run-resume")).toBeTruthy();
  });

  it.each([
    ["another lane", [lane("L1"), working], "L9 · running"],
    ["a pull request", [{ ...lane("L1"), pr: "#12" }], "L1 · stopped, its setup changed · PR: #12"],
    ["a lane put off", [lane("L1"), { ...lane("L2"), put_off: { reason: "later" } as never }], "later"],
    ["a reason of its own under a shared card", [lane("L1"), { ...lane("L2"), setup_stop: { why: "unreadable" as const, at: null } }], "L2 · stopped, its setup couldn't be read"],
  ])("the whole list stays when it says more: %s", (_what, lane_runs, more) => {
    draw(run({ setup_stop: undefined, setup_cards: [{ lane: "L1", card: 8 }, { lane: "L2", card: 8 }], lane_runs }));
    expect(rows()).toHaveLength(lane_runs.length);
    expect(rows().join("\n")).toContain(more);
  });

  it("the list stays when the run itself stopped: its line names no lane", () => {
    draw(run({ lane_runs: [lane("L1")] }));
    expect(rows()).toEqual(["L1 · stopped, its setup changed"]);
  });

  it("a lane's own row gives its own reason", () => {
    draw(run({ setup_stop: undefined, setup_cards: [], lane_runs: [...stops, working] }));
    const text = document.body.textContent;
    for (const row of ["L1 · stopped, its setup changed", "L2 · stopped, its setup couldn't be read", "L3 · stopped, the Claude tool is too old", "L4 · stopped, Loomwright's checks didn't load", "L5 · stopped, its setup changed"]) expect(text).toContain(row);
  });

  it("asks for no yes where a yes changes nothing", () => {
    const old = setupStopped(run({ setup_stop: { why: "cli_below_min", at: null }, setup_cards: undefined }));
    expect(old).toMatchObject({ waits: false, parts: [{ text: "This run stopped: the Claude tool on this computer is too old for Loomwright. Update it, then resume." }] });
    expect(setupStopped(run({ setup_stop: undefined }))).toBeUndefined();
  });

  it("the plan's row says it too", () => {
    const calls = {} as PlanRunCalls;
    render(<PlanRunBody state={{ kind: "parked", runId: "automate-2026-12-30-090000", run: run(), waves: undefined } as never} plan={{ kind: "folder", origin: "x", path: "x", title: "x", items: [] } as never} start={undefined} calls={calls} workspace={1} />);
    expect(screen.getByTestId("loomwright-plan-run-setup").textContent).toBe(`${WAITS} Review the change`);
    expect(screen.queryByTestId("loomwright-plan-run-reason")).toBeNull();
  });

  it("run-file text loses the command it ends in", () => {
    expect(plainPause("parked config_integrity_refused: in a terminal, run the approve script")).toBe("stopped: your setup or instructions changed, or Loomwright couldn't check them");
  });
});
