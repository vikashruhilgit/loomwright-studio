// @vitest-environment jsdom
// D298: a run whose every item left is being built in another run, in the same words wherever it shows.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { HeldElsewhere, PausedRunView } from "../../api/contract";
import { ParkedRunCard } from "../tasks/ParkedRunCard";
import { PlanRunBody } from "./PlanRunStatus";
import type { PlanRunCalls } from "./PlanRunStatus";
import { heldLines, heldSentence, plainPause } from "./held-elsewhere";

afterEach(cleanup);

const A = "automate-2026-12-30-080000";
const item = (n: number, run_id: string | null = A) => ({ item: `.supervisor/requirements/work/0${n}-x.md`, why: `being built in ${run_id ?? "?"}, PR ${n}`, run_id });
const held = (over: Partial<HeldElsewhere> = {}): HeldElsewhere => ({ items: [item(1)], more: 0, state: "going", ...over });
const SENTENCE = "Every item left is being built in another run. Resume once that run finishes.";
const run = (over: Partial<PausedRunView> = {}): PausedRunView => ({
  agent: "mason", checkout: "/work/sandbox", repo: "o/r", run_id: "automate-2026-12-30-090000", title: "Small fixes", pause_reason: "claimed_elsewhere",
  item: null, pr: null, stranded: false, blocked: null, resume_at: null, held_elsewhere: held(), ...over,
});

describe("the words", () => {
  it("the plain sentence while the other run goes on, can't be told, or an older kernel says nothing", () => {
    for (const h of [held(), held({ state: "unknown" }), undefined]) expect(heldSentence(h)).toBe(SENTENCE);
  });

  it("never tells the owner to wait for a run that waits for them, or for one that is over", () => {
    expect(heldSentence(held({ state: "stopped" }))).toBe("Every item left is being built in another run, but that run is paused or stopped too. Resume or retire it first, then resume this one once it has finished or been retired.");
    expect(heldSentence(held({ state: "merge" }))).toContain("waits for its PR to be merged");
    expect(heldSentence(held({ state: "finished" }))).toContain("You can resume this one now.");
    expect(heldLines(held({ state: "finished" }))).toEqual([]);
  });

  it("speaks of runs when more than one has the items", () => {
    const two = held({ items: [item(1), item(2, "automate-2026-12-30-070000")] });
    expect(heldSentence(two)).toBe("Every item left is being built in other runs. Resume once those runs finish.");
    expect(heldSentence({ ...two, state: "stopped" })).toContain("at least one of them is paused or stopped");
  });

  it("names three items and counts the rest", () => {
    expect(heldLines(held({ items: [1, 2, 3, 4].map((n) => item(n)), more: 2 }))).toEqual([`01-x: being built in ${A}, PR 1`, `02-x: being built in ${A}, PR 2`, `03-x: being built in ${A}, PR 3`, "and 3 more"]);
  });

  it("names an item another one waits for by its file, not its path", () => {
    const why = `needs .supervisor/requirements/work/01-x.md, which is not finished in ${A} yet`;
    expect(heldLines(held({ items: [{ item: ".supervisor/requirements/work/02-x.md", why, run_id: A }] }))).toEqual([`02-x: needs 01-x, which is not finished in ${A} yet`]);
  });

  it("takes the raw name out of run-file text, and leaves other text alone", () => {
    expect(plainPause("parked claimed_elsewhere — every item left is held: x.md (being built in r)")).toBe("paused — every item left is held: x.md (being built in r)");
    expect(plainPause("pause_reason: claimed_elsewhere")).toBe("pause_reason: every item left is being built in another run");
    expect(plainPause("parked trail_pr_open")).toBe("parked trail_pr_open");
  });
});

const CARD = (view: PausedRunView) =>
  render(
    <ul>
      <ParkedRunCard run={view} agent={{ id: "mason", name: "Mason" }} offline={false} onResume={async () => ({ ok: true, status: 200, body: {} })} />
    </ul>,
  );

describe("where it shows", () => {
  it("the Queue's and the Tasks board's card says it, names the run, and keeps Resume the owner's", () => {
    CARD(run());
    expect(screen.getByTestId("parked-run-reason").textContent).toBe(`${SENTENCE}01-x: being built in ${A}, PR 1`);
    expect((screen.getByTestId("parked-run-resume") as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toContain("claimed");
  });

  it("a parallel run says it beside its lanes' line", () => {
    CARD(run({ lane_counts: { total: 2, running: 0, waiting: 0, done: 1, abandoned: 0, stopped: 1 }, parked_lanes: [{ lane: "L2", state: "stopped" }] }));
    expect(screen.getByTestId("parked-run-reason").textContent).toContain(SENTENCE);
    expect(screen.getByTestId("parked-run-reason").textContent).toContain("2 lanes");
  });

  it("run-file text is shown as text", () => {
    CARD(run({ held_elsewhere: held({ items: [{ item: null, why: "<img src=x onerror=y> \u202e", run_id: null }] }) }));
    expect(screen.getByTestId("held-elsewhere-item").textContent).toContain("<img src=x onerror=y>");
    expect(screen.getByTestId("held-elsewhere-item").textContent).not.toContain("\u202e");
    expect(document.querySelector("img[src=x]")).toBeNull();
  });

  it("the plan's run says the same", () => {
    const view = run({ held_elsewhere: held({ state: "stopped" }) });
    render(<PlanRunBody state={{ kind: "parked", runId: view.run_id, run: view, waves: null } as never} plan={{ kind: "plan", origin: "checkout", path: "p.md", title: "P", items: [] }} start={undefined} calls={{} as PlanRunCalls} workspace={1} />);
    expect(screen.getByTestId("loomwright-plan-run-reason").textContent).toBe(`${heldSentence(view.held_elsewhere)}01-x: being built in ${A}, PR 1`);
  });
});
