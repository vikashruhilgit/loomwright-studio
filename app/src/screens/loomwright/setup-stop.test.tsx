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
  item: null, pr: null, stranded: false, blocked: null, resume_at: null, setup_stop: { why: "drift", at: null }, setup_card: 7, ...over,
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
    expect(setupStopped(run({ setup_stop: undefined, lane_runs: [lane("L1"), lane("L2"), { lane: "L4", run_id: null, item: null, state: "running", pr: null }, lane("L3")] }))).toMatchObject({ whole: false, text: `${WAITS} One answer covers all 3 lanes.` });
  });

  it("asks for no yes where a yes changes nothing", () => {
    const old = setupStopped(run({ setup_stop: { why: "cli_below_min", at: null }, setup_card: undefined }));
    expect(old).toMatchObject({ waits: false, text: "This run stopped: the Claude tool on this computer is too old for Loomwright. Update it, then resume." });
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
