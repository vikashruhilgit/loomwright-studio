// @vitest-environment jsdom
// D170: a plan's Start on a checkout whose live run can take more items joins that run. The kernel answers the start
// `running` while Loomwright adds the items, then `added: <words>`; or it queues a run behind and says why it couldn't
// join (`queued: run queue N, <manager>'s run — <why>`). The row follows the start until it settles and shows either
// in plain words. There is no "Add to the running run" button and no separate route: the Start is the only control.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightBacklogPlan } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { runOutcomeWords, withLeftOut } from "./ActionCard";
import { MODE_WORDS, StartButton, queuedIdOf, startShownOf } from "./PageStart";
import type { StartContext } from "./PageStart";
import { run } from "./test-fixtures";

afterEach(cleanup);

const PLAN: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items"> = {
  kind: "plan",
  origin: "checkout",
  path: ".supervisor/requirements/p/_BACKLOG-p.md",
  title: "P",
  items: [
    { path: "a.md", checked: false },
    { path: "b.md", checked: false },
  ],
};
const ADDED = "added: Added 2 items to the running run automate-2026-12-21-100000; they start as lanes free up. 1 won't start in this run unless its limit (2) is raised.";
const FELL_BACK = "queued: run queue 14, lw-manager's run — You set a limit of 5; the running run automate-2026-12-21-100000 keeps its own (43), so it would ignore yours.";

describe("words", () => {
  it("reads an added start, a queued one with why it couldn't join, and a plain queued one", () => {
    expect(startShownOf({ status: "done", outcome: ADDED })).toEqual({ kind: "added", text: ADDED.slice("added: ".length) });
    expect(startShownOf({ status: "done", outcome: FELL_BACK })).toEqual({
      kind: "queued",
      queueId: 14,
      text: FELL_BACK,
      why: "You set a limit of 5; the running run automate-2026-12-21-100000 keeps its own (43), so it would ignore yours.",
    });
    expect(startShownOf({ status: "done", outcome: "queued: run queue 412, lw-manager's run" })).toEqual({ kind: "queued", queueId: 412, text: "queued: run queue 412, lw-manager's run" });
    expect(startShownOf({ status: "failed", outcome: "invalid_backlog: gone" })).toEqual({ kind: "problem", text: "The start ended failed: invalid_backlog: gone." });
    // D293: what the start left out is its own field, after any answer.
    const args = JSON.stringify({ source: "cockpit", left_out: 'Left out 1 item. In the run automate-1: "A".' });
    expect(startShownOf({ status: "done", outcome: ADDED, args })).toEqual({ kind: "added", text: ADDED.slice("added: ".length), leftOut: 'Left out 1 item. In the run automate-1: "A".' });
    expect(withLeftOut({ args }, "queued: run queue 3, m's run")).toBe('queued: run queue 3, m\'s run. Left out 1 item. In the run automate-1: "A".');
    expect(withLeftOut({ args: "not json" }, "Done")).toBe("Done");
    expect(queuedIdOf(FELL_BACK)).toBe(14);
    expect(runOutcomeWords(ADDED)).toBe(ADDED.slice("added: ".length));
    expect(MODE_WORDS.auto).toMatch(/or adds its items to the running run when that run can take them/);
  });
});

function kernel(settledOutcome: string, polls = 2) {
  const fake = fakeBridge();
  let reads = 0;
  fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "auto", run: run(31, { action: "automate", status: "running" }), step: null, deduped: false }));
  fake.route("GET /loomwright/action-runs/:id", () => {
    reads++;
    return ok({ run: reads < polls ? run(31, { action: "automate", status: "running" }) : run(31, { action: "automate", status: "done", outcome: settledOutcome }) });
  });
  return fake;
}

const ctx = (fake: ReturnType<typeof fakeBridge>): StartContext => ({ api: fake.bridge, workspace: 5, blocked: null, mode: "auto", pollMs: 5 });

describe("Start follows a start that is adding to the live run", () => {
  it("shows what was added once Loomwright settles it, and the button is busy meanwhile", async () => {
    const fake = kernel(ADDED);
    render(<StartButton ctx={ctx(fake)} plan={PLAN} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(screen.getByTestId("loomwright-plan-start-outcome").getAttribute("data-kind")).toBe("added"));
    expect(screen.getByTestId("loomwright-plan-start-outcome").textContent).toBe(ADDED.slice("added: ".length));
    expect(fake.requestsTo("GET /loomwright/action-runs/:id").length).toBe(2);
    // The start sent exactly the page start's words: the add is the kernel's decision, never a second control.
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start").map((r) => r.req.body)).toEqual([{ args: ["--backlog", PLAN.path] }]);
  });

  it("says why it couldn't join, then where the queued run stands", async () => {
    const fake = kernel(FELL_BACK, 1);
    render(<StartButton ctx={ctx(fake)} plan={PLAN} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(screen.getByTestId("loomwright-plan-start-outcome").getAttribute("data-kind")).toBe("queued"));
    expect(screen.getByTestId("loomwright-plan-start-outcome").textContent).toBe(
      "Couldn't join the running run: You set a limit of 5; the running run automate-2026-12-21-100000 keeps its own (43), so it would ignore yours. Queued. See the Queue tab for its place.",
    );
  });

  it("says what a plan start left out and where it is, after where the run stands (D293)", async () => {
    const left = 'Left out 1 item. In the run automate-1: "A".';
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => ok({ mode: "auto", run: run(31, { action: "automate", status: "done", outcome: "queued: run queue 14, m's run", args: JSON.stringify({ left_out: left }) }), step: null, deduped: false }));
    render(<StartButton ctx={ctx(fake)} plan={PLAN} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(screen.getByTestId("loomwright-plan-start-outcome").textContent).toBe(`Queued. See the Queue tab for its place. ${left}`));
  });

  it("offers no separate add control", () => {
    render(<StartButton ctx={ctx(kernel(ADDED))} plan={PLAN} />);
    expect(screen.queryByText(/Add to the running run/)).toBeNull();
    expect(screen.queryByText(/Queue after it/)).toBeNull();
  });
});
