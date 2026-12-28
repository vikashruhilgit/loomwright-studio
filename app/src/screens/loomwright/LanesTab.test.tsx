// @vitest-environment jsdom
// The Lanes page: one block per lane of a parallel run (state, step strip, times, tokens, wave, branch, PR, CI, recent
// progress), its question answered through the Queue tab's own answer route, Stop asked first and sent through the
// owner's one-lane stop route, and with no run picked the runs to pick from.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneDetail, LaneOwnerNote, LanePageView, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { ApiResult } from "../../api/contract";
import { LanesTab, clockText, compactCount, laneItemTitle, lanesAtOnceLastText, lanesAtOnceSaid, laneCompleted, laneElapsed, sortLanes, staleLanesText, waveText } from "./LanesTab";
import type { LaneSort } from "./LanesTab";
import { noteStandsText } from "./LaneNotes";
import { laneQuestionCard, refused } from "./test-fixtures";
import { IDLE_POLL_MS } from "./cockpit-api";

/** The lane blocks by lane number (L1, L2, …): the page lists them in its own sort (Working first by default). */
const byLaneNumber = (blocks: HTMLElement[]): HTMLElement[] => [...blocks].sort((a, b) => Number((a.dataset.lane ?? "").slice(1)) - Number((b.dataset.lane ?? "").slice(1)));


afterEach(cleanup);

const RUN = "automate-2026-12-08-223227";

function lane(over: Partial<LaneDetail> = {}): LaneDetail {
  return {
    lane: "L1",
    kernel_state: "running",
    state: "running",
    reason: null,
    item: ".supervisor/requirements/a.md",
    branch: "lw/item-a",
    pr: "https://github.com/o/r/pull/41",
    pr_state: "open",
    ci: "pending",
    ci_slot: { state: "none", position: null },
    started_at: "2026-12-08T17:05:00Z",
    ended_at: null,
    steps: [
      { id: "pick", name: "Pick", state: "done", started_at: null, ended_at: null },
      { id: "plan", name: "Plan", state: "active", started_at: "2026-12-08T17:06:00Z", ended_at: null },
      { id: "build", name: "Build", state: "pending", started_at: null, ended_at: null },
    ],
    wave: { wave: 1, state: "open", pr: "https://github.com/o/r/pull/40", branch: "lw/automate/w1" },
    counted_tokens: 1500,
    partial: false,
    holds: null,
    progress: [
      { kind: "text", at: "2026-12-08T17:10:00Z", tool: null, text: "Reading the requirement.", session: "s-1" },
      { kind: "tool", at: null, tool: "Bash", text: "Check the tree", session: "s-1" },
    ],
    questions: [],
    tell: "working",
    ...over,
  };
}

function page(over: Partial<LanePageView> = {}): LanePageView {
  return {
    lane_run: 1,
    parent_run_id: RUN,
    coordinator_session: 339,
    agent: "lw-manager",
    settled: false,
    counts: { total: 3, running: 1, waiting: 1, done: 1, abandoned: 0, stopped: 0 },
    generated_at: null,
    run_started_at: null,
    lanes: [
      lane(),
      lane({
        lane: "L2",
        kernel_state: "awaiting_input",
        state: "awaiting_input",
        pr: null,
        ci: null,
        branch: null,
        ci_slot: { state: "waiting", position: 2 },
        steps: [],
        wave: { wave: 2, state: "working", pr: null, branch: null },
        progress: [],
        questions: [{ lane: "L2", tool_use_id: "toolu_2", question: "Save it?", header: "LP-SAVE-NOTE", options: ["Save and exit", "Discard"], asked_at: null }],
        tell: "waiting_question",
      }),
      lane({ lane: "L3", kernel_state: "done", state: null, steps: [], wave: null, progress: [], counted_tokens: 0, tell: "closed" }),
    ],
    read_error: null,
    lane_states_read: true,
    ...over,
  };
}

const data = {} as LoomwrightWorkspaceResponse;
const props = (api: ReturnType<typeof fakeBridge>["bridge"], args: Record<string, string>) => ({ api, workspace: 5, data, reload: () => undefined, action: null, args, pollMs: 60_000 });

describe("the Lanes page", () => {
  it("S11: the wave's PR and the lane's PR open in the browser through api.openExternal", async () => {
    const fake = fakeBridge();
    const openExternal = vi.fn(async () => true);
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    render(<LanesTab {...props({ ...fake.bridge, openExternal }, { run: RUN })} />);
    const l1 = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(within(l1.getByTestId("lanes-wave")).getByRole("link", { name: "PR #40" }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/40"));
    fireEvent.click(within(l1.getByTestId("lanes-pr")).getByRole("link", { name: "PR #41" }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/41"));
  });

  it("shows one block per lane: state, steps, times, tokens, wave, branch, PR, CI and recent progress", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", (req) => {
      expect(req.params).toEqual({ id: 5, run_id: RUN });
      return ok({ workspace_id: 5, run: page() });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    expect(blocks.map((b) => [b.getAttribute("data-lane"), b.getAttribute("data-state")])).toEqual([["L1", "running"], ["L2", "awaiting_input"], ["L3", "done"]]);
    expect(screen.getByTestId("lanes-summary").getAttribute("aria-label")).toBe("3 lanes");
    expect(screen.getAllByTestId("lanes-count").map((c) => [c.getAttribute("data-kind"), c.textContent])).toEqual([
      ["running", "1 running"],
      ["waiting", "1 waiting on you"],
      ["done", "1 done"],
    ]);
    const l1 = within(blocks[0] as HTMLElement);
    expect(l1.getAllByTestId("lanes-step").map((s) => [s.textContent, s.getAttribute("data-state")])).toEqual([
      ["✓ Pick (done)", "done"],
      ["● Plan (active)", "active"],
      ["○ Build (pending)", "pending"],
    ]);
    expect(l1.getByTestId("lanes-tokens").textContent).toBe("1,500");
    expect(l1.getByTestId("lanes-wave").textContent).toBe("Wave 1 (open) PR #40Copy PR link"); // the link, then its Copy control's tooltip
    expect(l1.getByTestId("lanes-branch").textContent).toBe("lw/item-aCopy branch"); // the branch, then its Copy control's tooltip
    expect(within(l1.getByTestId("lanes-pr")).getByRole("link").getAttribute("href")).toBe("https://github.com/o/r/pull/41");
    expect(l1.getByTestId("lanes-ci").textContent).toBe("running");
    expect(l1.getByTestId("lanes-progress").textContent).toMatch(/Reading the requirement\..*Ran a command: Check the tree/);
    const l2 = within(blocks[1] as HTMLElement);
    expect(l2.getByTestId("lanes-wave").textContent).toBe("Wave 2, whose PR is not built yet");
    expect(l2.getByTestId("lanes-ci").textContent).toBe("No PR yet (waiting for a CI slot, position 2)");
    expect(l2.getByTestId("lanes-steps-none")).toBeTruthy();
    // A done lane has no Stop.
    expect(within(blocks[2] as HTMLElement).queryByTestId("lanes-stop-ask")).toBeNull();
  });

  it("an open run with no lane working says so; with one working, one waiting, a finished run or unread states it does not", async () => {
    const finished = [lane({ kernel_state: "done", state: null, tell: "closed" })];
    const shows = async (run: LanePageView): Promise<string | undefined> => {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run }));
      render(<LanesTab {...props(fake.bridge, { run: RUN, focus: "working" })} />);
      await screen.findByTestId("lanes-page");
      const said = screen.queryByTestId("lanes-idle")?.textContent;
      cleanup();
      return said;
    };
    expect(await shows(page({ lanes: finished }))).toBe("No lane is working right now. The run is still open, and its lanes so far are below.");
    expect(await shows(page())).toBeUndefined();
    expect(await shows(page({ lanes: [lane({ kernel_state: "awaiting_input", state: "awaiting_input" })] }))).toBeUndefined();
    expect(await shows(page({ lanes: finished, settled: true }))).toBeUndefined();
    expect(await shows(page({ lanes: finished, lane_states_read: false }))).toBeUndefined();
  });

  it("answers a lane's question through the Queue tab's own answer route", async () => {
    const fake = fakeBridge();
    let answered = false;
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: answered ? page({ lanes: [lane()] }) : page() }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L2", tool_use_id: "toolu_2", label: "Save and exit" });
      answered = true;
      return ok({ ok: true, line: "lane-answer: resumed L2" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    fireEvent.click(await screen.findByText("Save and exit"));
    await waitFor(() => expect(screen.queryByTestId("loomwright-lane-question")).toBeNull());
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(1);
  });

  it("answers a lane held scope_hold with the Queue tab's own scope row, through the same route", async () => {
    const fake = fakeBridge();
    const held = {
      lane: "L2",
      tool_use_id: "scope_hold",
      question: "L2 is held before its Supervisor phase (scope_hold)",
      header: "AUT-OVERLAP",
      options: ["Continue in parallel", "Serialize", "Defer to next wave", "Revise"],
      asked_at: null,
      scope: { gate: "AUT-OVERLAP", answerable: true, waits_for: null, check: ["shares app/x.ts with L1"] },
    };
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [lane(), lane({ lane: "L2", kernel_state: "stopped", questions: [held] })] }) }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L2", tool_use_id: "scope_hold", label: "Serialize" });
      return ok({ ok: true, line: "L2 waits for L1.", status: "held" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const row = await screen.findByTestId("loomwright-lane-scope-hold");
    expect(within(row).getByTestId("loomwright-lane-scope-check").textContent).toBe("shares app/x.ts with L1");
    fireEvent.click(within(row).getByText("Serialize"));
    expect((await screen.findByTestId("loomwright-lane-scope-outcome")).textContent).toBe("L2 waits for L1.");
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(1);
  });

  it("asks before Stop, sends the one-lane stop, and says what happened", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("POST /loomwright/workspaces/:id/lanes/stop", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L1" });
      return ok({ ok: true, outcome: { lane: "L1", outcome: "stopped", detail: "lane-remove: refused — dirty working tree" } });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l1 = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(l1.getByTestId("lanes-stop-ask"));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/stop")).toHaveLength(0);
    fireEvent.click(l1.getByTestId("lanes-stop-confirm"));
    await waitFor(() => expect(l1.getByTestId("lanes-stop-said").textContent).toBe("You stopped L1. Its work is kept."));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/stop")).toHaveLength(1);
  });

  it("shows a refused stop and an unknown run in the kernel's words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => refused(404, "not_found", "no kernel-started parallel run x in this workspace"));
    render(<LanesTab {...props(fake.bridge, { run: "x" })} />);
    await waitFor(() => expect(screen.getByTestId("lanes-state").textContent).toBe("No kernel-started parallel run x in this workspace."));
    cleanup();
    const fake2 = fakeBridge();
    fake2.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake2.route("POST /loomwright/workspaces/:id/lanes/stop", () => refused(409, "lane_not_live", "L1 is already removed"));
    render(<LanesTab {...props(fake2.bridge, { run: RUN })} />);
    const l1 = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(l1.getByTestId("lanes-stop-ask"));
    fireEvent.click(l1.getByTestId("lanes-stop-confirm"));
    await waitFor(() => expect(l1.getByRole("alert").textContent).toBe("L1 is already removed. Nothing was stopped."));
  });

  it("with no run picked, lists this checkout's parallel runs as links to their Lanes page", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () =>
      ok({
        workspace_id: 5,
        runs: [{ lane_run: 1, parent_run_id: RUN, coordinator_session: 339, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null }],
      }),
    );
    render(<LanesTab {...props(fake.bridge, {})} />);
    const link = within(await screen.findByTestId("lanes-runs")).getByRole("link");
    expect(link.getAttribute("href")).toBe(`#/loomwright/5/lanes?run=${RUN}`);
  });

  it("with no run picked, reads the runs again while one is unsettled, and at the idle interval once all are settled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeBridge();
      const run = (id: string, settled: boolean) => ({ lane_run: 1, parent_run_id: id, coordinator_session: 339, agent: "lw-manager", settled, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null });
      let runs = [run(RUN, false)];
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs }));
      // Running now reads each unfinished run's lane page; answered, so a missing route never re-reads every 10 ms.
      fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [] }) }));
      render(<LanesTab {...{ ...props(fake.bridge, {}), pollMs: 10 }} />);
      await screen.findByTestId("lanes-runs");
      await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes").length).toBeGreaterThan(2));
      runs = [run(RUN, true)];
      await waitFor(() => expect(screen.getByTestId("lanes-runs").textContent).toMatch(/finished/));
      const settled = fake.requestsTo("GET /loomwright/workspaces/:id/lanes").length;
      await new Promise((r) => setTimeout(r, 200));
      expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes")).toHaveLength(settled);
      // A new parallel run started later shows at the idle read.
      runs = [run("automate-2026-12-11-090000", false), run(RUN, true)];
      await vi.advanceTimersByTimeAsync(IDLE_POLL_MS);
      await waitFor(() => expect(within(screen.getByTestId("lanes-runs")).getAllByRole("link")).toHaveLength(2));
    } finally {
      vi.useRealTimers();
    }
  });

  it("words elapsed time and the wave", () => {
    const now = Date.parse("2026-12-08T17:15:30Z");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: null, kernel_state: "running", holds: null }, now)).toBe("10m 30s");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: "2026-12-08T19:05:00Z", kernel_state: "done", holds: [] }, now)).toBe("2h 00m");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: null, kernel_state: "stopped", holds: null }, now)).toBe("—");
    expect(laneElapsed({ started_at: null, ended_at: null, kernel_state: "running", holds: null }, now)).toBe("—");
    expect(waveText(null)).toBeNull();
    expect(waveText({ wave: null, state: "merged", pr: null, branch: null })).toBe("A wave (merged)");
  });

  // Seen live 2026-12-12 on automate-2026-12-09-005520 L7: started 2026-12-11T19:23:24Z, held from its scope_hold at
  // 19:48:54Z to the re-gate's release at 09:34:31Z (Serialize behind L9). The page read "17h49m" at 13:12:24Z and
  // "21h 31m" at lane-status's generated_at 16:54:27Z, the held hours counted as work.
  it("leaves L7's held hours out of its working time and shows them as waited", () => {
    const l7 = { started_at: "2026-12-11T19:23:24Z", ended_at: null, kernel_state: "running" as const, holds: [{ from: "2026-12-11T19:48:54Z", to: "2026-12-12T09:34:31Z" }] };
    expect(laneElapsed(l7, Date.parse("2026-12-12T16:54:27Z"))).toBe("working 7h 45m · waited 13h 45m");
    expect(laneElapsed(l7, Date.parse("2026-12-12T13:12:24Z"))).toBe("working 4h 03m · waited 13h 45m");
    // Still held: the open hold counts to now, so the working time stands still while it waits.
    const held = { ...l7, holds: [{ from: "2026-12-11T19:48:54Z", to: null }] };
    expect(laneElapsed(held, Date.parse("2026-12-12T06:00:00Z"))).toBe("working 25m 30s · waited 10h 11m");
    // A run file that can't be read: the whole span, never a guessed split.
    expect(laneElapsed({ ...l7, holds: null }, Date.parse("2026-12-12T16:54:27Z"))).toBe("21h 31m");
    // D222: the hours the Mac slept are not work either; its waiting keeps its own hours.
    const night = { started_at: "2026-12-25T20:48:00Z", ended_at: null, kernel_state: "running", holds: null, asleep: { total_ms: 437 * 60_000, working_ms: 437 * 60_000 } } as const;
    expect(laneElapsed(night, Date.parse("2026-12-26T05:17:00Z"))).toBe("working 1h 12m");
    expect(laneElapsed({ ...night, asleep: { total_ms: 0, working_ms: 0 } }, Date.parse("2026-12-26T05:17:00Z"))).toBe("8h 29m");
  });

  it("words the wave being worked now with its real number (L7's third wave)", () => {
    expect(waveText({ wave: 3, state: "working", pr: null, branch: null })).toBe("Wave 3, whose PR is not built yet");
    expect(waveText({ wave: null, state: "working", pr: null, branch: null })).toBe("A wave, whose PR is not built yet");
  });
});

/** What the bridge answers when the kernel did not answer within the call's deadline. */
const timedOut = (): ApiResult<never> => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } });

describe("reading the Lanes page again (2026-12-10)", () => {
  it("Refresh reads the lanes again now, is busy while the read is in flight, and stamps the newest good read", async () => {
    const fake = fakeBridge();
    let release: (() => void) | undefined;
    let reads = 0;
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", async () => {
      reads += 1;
      if (reads === 2) await new Promise<void>((r) => (release = r));
      return ok({ workspace_id: 5, run: page() });
    });
    fake.route("GET /automate/paused-runs", () => ok({ runs: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findAllByTestId("lanes-lane");
    expect(screen.getByTestId("lanes-read-at").textContent).toMatch(/^Read at \d{2}:\d{2}:\d{2}$/);
    const refresh = screen.getByTestId("lanes-read-refresh");
    expect(refresh.textContent).toBe("Refresh");
    fireEvent.click(refresh);
    await waitFor(() => expect(screen.getByTestId("lanes-read-refresh").textContent).toBe("Reading…"));
    expect((screen.getByTestId("lanes-read-refresh") as HTMLButtonElement).disabled).toBe(true);
    release?.();
    await waitFor(() => expect(screen.getByTestId("lanes-read-refresh").textContent).toBe("Refresh"));
    expect(reads).toBe(2);
  });

  it("a read that took too long says so, never 'could not be reached', and the lanes show as the last read's, not as now", async () => {
    const fake = fakeBridge();
    let reads = 0;
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => {
      reads += 1;
      return reads === 1 ? ok({ workspace_id: 5, run: page({ lanes: [lane({ kernel_state: "stopped", state: "escalated" })] }) }) : timedOut();
    });
    fake.route("GET /automate/paused-runs", () => ok({ runs: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findAllByTestId("lanes-lane");
    fireEvent.click(screen.getByTestId("lanes-read-refresh"));
    const stale = await screen.findByTestId("lanes-stale");
    expect(stale.textContent).toMatch(/^The lanes took too long to read; showing the read from \d{2}:\d{2}:\d{2}\. Reading again\.$/);
    expect(stale.textContent).not.toMatch(/could not be reached/);
    const block = screen.getByTestId("lanes-lane");
    expect(block.getAttribute("data-stale")).toBe("true");
    // The old "stopped" is labelled with its read's time, never shown as the lane's state now.
    expect(within(block).getByText(/^last read \d{2}:\d{2}:\d{2}: stopped$/)).toBeTruthy();
  });

  it("keeps reading after a failed read while the run is live, and the page recovers by itself", async () => {
    const fake = fakeBridge();
    let reads = 0;
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => {
      reads += 1;
      if (reads === 2) return timedOut();
      return ok({ workspace_id: 5, run: page({ lanes: [lane({ kernel_state: reads === 1 ? "stopped" : "running" })] }) });
    });
    fake.route("GET /automate/paused-runs", () => ok({ runs: [] }));
    render(<LanesTab {...{ ...props(fake.bridge, { run: RUN }), pollMs: 10 }} />);
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(screen.getByTestId("lanes-lane").getAttribute("data-state")).toBe("running"));
    expect(screen.queryByTestId("lanes-stale")).toBeNull();
  });

  it("when the kernel could not read where the lanes stand, a lane reads 'can't be read now', never stopped", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ counts: null, lane_states_read: false, read_error: "where each lane stands can't be read now (its lane table, inbox or process)", lanes: [lane({ kernel_state: null })] }) }),
    );
    fake.route("GET /automate/paused-runs", () => ok({ runs: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = await screen.findByTestId("lanes-lane");
    expect(within(block).getByText("can't be read now")).toBeTruthy();
    expect(within(block).queryByText(/stopped|not on the lane table/)).toBeNull();
    expect(within(block).queryByTestId("lanes-stop-ask")).toBeNull();
  });

  it("words a stale read: too slow, unreachable, or the kernel's refusal", () => {
    expect(staleLanesText({ kind: "unreachable", message: "the kernel took too long to answer", timedOut: true }, "08:41:02", "the kernel took too long to answer")).toBe("The lanes took too long to read; showing the read from 08:41:02. Reading again.");
    expect(staleLanesText({ kind: "unreachable", message: "the kernel could not be reached" }, "08:41:02", "the kernel didn't answer")).toBe("The lanes can't be read again: the kernel didn't answer. Showing the read from 08:41:02.");
    expect(clockText(new Date(2026, 11, 10, 8, 4, 9).getTime())).toBe("08:04:09");
  });
});

describe("the run's coordinator on the Lanes page", () => {
  const coordinator = (over: Record<string, unknown> = {}) => ({
    agent: "lw-manager",
    checkout: "/Users/owner/studio-work/loomwright",
    repo: "o/r",
    run_id: RUN,
    title: "all open backlog items",
    pause_reason: null,
    item: null,
    pr: null,
    stranded: false,
    lanes: [{ lane: "L1", state: "running" }],
    lane_counts: null,
    workspace_id: 5,
    blocked: "lanes_running",
    resume_at: null,
    last_session: { id: 368, status: "completed", message: "L2 stalled after the outage.\nRelaunch it, or leave it?" },
    reply_blocked: null,
    ...over,
  });

  it("shows its last message and sends the owner's reply to that session (live, 2026-12-09, session 368)", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator()], unreadable: [], unclosed: [] }));
    fake.route("POST /automate/paused-runs/:run_id/reply", () => ok({ queue_id: 9, session: 368, run_id: RUN, agent: "lw-manager", checkout: "/x" }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const section = await screen.findByTestId("lanes-coordinator");
    expect(section.textContent).toContain("session #368");
    expect(screen.getByTestId("lanes-coordinator-last").textContent).toBe("L2 stalled after the outage.\nRelaunch it, or leave it?");
    fireEvent.change(within(section).getByTestId("parked-run-reply-text"), { target: { value: "Relaunch L2 from its last step." } });
    fireEvent.click(within(section).getByTestId("parked-run-reply-send"));
    await waitFor(() => expect(fake.requestsTo("POST /automate/paused-runs/:run_id/reply")).toHaveLength(1));
    expect(fake.requestsTo("POST /automate/paused-runs/:run_id/reply")[0]?.req).toEqual({
      method: "POST",
      path: "/automate/paused-runs/:run_id/reply",
      params: { run_id: RUN },
      body: { agent: "lw-manager", checkout: "/Users/owner/studio-work/loomwright", text: "Relaunch L2 from its last step." },
    });
    expect((await screen.findByTestId("parked-run-reply-note")).textContent).toBe("Sent to the coordinator. Not delivered to any lane: the coordinator can't pass it on.");
  });

  it("has its own Refresh that reads the coordinator again, with the time of its newest good read", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator()], unreadable: [], unclosed: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findByTestId("lanes-coordinator");
    expect(screen.getByTestId("lanes-coordinator-read-at").textContent).toMatch(/^Read at \d{2}:\d{2}:\d{2}$/);
    const before = fake.requestsTo("GET /automate/paused-runs").length;
    fireEvent.click(screen.getByTestId("lanes-coordinator-read-refresh"));
    await waitFor(() => expect(fake.requestsTo("GET /automate/paused-runs").length).toBe(before + 1));
  });

  it("offers no reply while the kernel says one can't be sent, and says why in plain words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator({ reply_blocked: "run_live" })], unreadable: [], unclosed: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findByTestId("lanes-coordinator");
    expect(screen.queryByTestId("parked-run-reply")).toBeNull();
    expect(screen.getByTestId("lanes-coordinator-blocked").textContent).toBe("It is working now, or something else holds the run; you can reply once its turn ends.");
  });

  it("2026-12-23: a coordinator awaiting the owner's reply shows at the top, outside Run details", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator()], unreadable: [], unclosed: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const section = await screen.findByTestId("lanes-coordinator");
    expect(screen.getByTestId("lanes-details").contains(section)).toBe(false);
    expect(within(section).getByTestId("parked-run-reply-text")).toBeTruthy();
    expect(screen.getByTestId("lanes-details").textContent).not.toContain("coordinator");
  });

  it("2026-12-23: a coordinator that can't be replied to stays inside Run details", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator({ reply_blocked: "run_live" })], unreadable: [], unclosed: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const section = await screen.findByTestId("lanes-coordinator");
    expect(screen.getByTestId("lanes-details").contains(section)).toBe(true);
    expect(screen.getAllByTestId("lanes-coordinator")).toHaveLength(1);
  });

  it("shows nothing for a run of another project or with no session to reply to", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [coordinator({ workspace_id: 6 }), coordinator({ run_id: "other", last_session: null })], unreadable: [], unclosed: [] }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findAllByTestId("lanes-lane");
    await waitFor(() => expect(fake.requestsTo("GET /automate/paused-runs")).toHaveLength(1));
    expect(screen.queryByTestId("lanes-coordinator")).toBeNull();
  });
});

// S9 (2026-12-09): run automate-2026-12-09-005520, the owner's instruction for L1 went to the coordinator, which
// relaunched L1 with `lane-launch --resume-run` and no message; the owner then pasted the lane-launch command by hand.
// Loomwright 18.13.0 adds `--owner-note-file`: the box sends the note through the kernel when the lane is parked and the
// active install has the flag, and otherwise stays disabled with the kernel's reason as a visible status.
describe("completed lanes collapse to one line (wave 2, 2026-12-10)", () => {
  /** Wave 1's finished lanes above wave 2's live ones, as the owner saw them. */
  const waves = (): LanePageView =>
    page({
      lanes: [
        lane({ lane: "L1", kernel_state: "done", state: "removed", item: ".supervisor/requirements/one.md", pr: "https://github.com/o/r/pull/11", pr_state: "MERGED", tell: "closed" }),
        lane({ lane: "L2", kernel_state: "abandoned", state: "abandoned", item: ".supervisor/requirements/two.md", pr: null, pr_state: null, tell: "closed" }),
        lane({ lane: "L3", kernel_state: "stopped", state: "merged", item: ".supervisor/requirements/three.md", pr: "https://github.com/o/r/pull/13", pr_state: "merged", tell: "ready" }),
        lane({ lane: "L4", kernel_state: "stopped", state: "parked", tell: "ready" }),
        lane({ lane: "L5", kernel_state: "running", tell: "working" }),
        lane({
          lane: "L6",
          kernel_state: "done",
          state: "removed",
          pr_state: "MERGED",
          questions: [{ lane: "L6", tool_use_id: "toolu_6", question: "Keep it?", header: null, options: ["Keep"], asked_at: null }],
          tell: "closed",
        }),
      ],
    });

  it("a done, abandoned or merged lane is one line by default: lane, state, item, PR and its state; live, parked and questioned lanes stay full", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: waves() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    expect(blocks.map((b) => [b.getAttribute("data-lane"), b.getAttribute("data-collapsed")])).toEqual([
      ["L1", "true"],
      ["L2", "true"],
      ["L3", "true"],
      ["L4", null],
      ["L5", null],
      ["L6", null],
    ]);
    const l1 = within(blocks[0] as HTMLElement);
    expect(l1.getByTestId("lanes-lane-summary").textContent).toBe("L1doneOnePR #11Copy PR link MERGED");
    // The short title carries the item's full path as its tooltip; the open block shows the path itself.
    expect(l1.getByTestId("lanes-title").getAttribute("title")).toBe(".supervisor/requirements/one.md");
    expect(l1.getByRole("button", { name: "Show L1 in full" }).getAttribute("aria-expanded")).toBe("false");
    for (const hidden of ["lanes-steps", "lanes-steps-none", "lanes-progress", "lanes-tokens", "lanes-tell", "lanes-stop-ask"]) expect(l1.queryByTestId(hidden)).toBeNull();
    expect(within(blocks[1] as HTMLElement).getByTestId("lanes-pr").textContent).toBe("no PR");
    expect(within(blocks[2] as HTMLElement).getByTestId("lanes-pr").textContent).toBe("PR #13Copy PR link merged");
    // Live, parked and questioned lanes: the full block.
    expect(within(blocks[3] as HTMLElement).getByTestId("lanes-tell")).toBeTruthy();
    expect(within(blocks[4] as HTMLElement).getByTestId("lanes-progress")).toBeTruthy();
    // 2026-12-23: every lane folds; a live one starts open.
    expect(within(blocks[4] as HTMLElement).getByTestId("lanes-lane-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(within(blocks[5] as HTMLElement).getByTestId("loomwright-lane-question")).toBeTruthy();
  });

  it("the owner opens a completed lane to its full block and folds it again; the PR link still opens in the browser", async () => {
    const fake = fakeBridge();
    const openExternal = vi.fn(async () => true);
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: waves() }));
    render(<LanesTab {...props({ ...fake.bridge, openExternal }, { run: RUN })} />);
    const first = () => within(byLaneNumber(screen.getAllByTestId("lanes-lane"))[0] as HTMLElement);
    await screen.findAllByTestId("lanes-lane");
    fireEvent.click(within(first().getByTestId("lanes-pr")).getByRole("link", { name: "PR #11" }));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/11"));
    fireEvent.click(first().getByRole("button", { name: "Show L1 in full" }));
    expect(byLaneNumber(screen.getAllByTestId("lanes-lane"))[0]?.getAttribute("data-collapsed")).toBeNull();
    const toggle = first().getByRole("button", { name: "Hide L1 in full" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")).not.toBeNull();
    expect(first().getByTestId("lanes-tokens").textContent).toBe("1,500");
    expect(first().getByTestId("lanes-progress")).toBeTruthy();
    // Other completed lanes stay folded.
    expect(byLaneNumber(screen.getAllByTestId("lanes-lane"))[1]?.getAttribute("data-collapsed")).toBe("true");
    fireEvent.click(toggle);
    expect(byLaneNumber(screen.getAllByTestId("lanes-lane"))[0]?.getAttribute("data-collapsed")).toBe("true");
  });

  it("which lanes count as completed", () => {
    const q = [{ lane: "L1", tool_use_id: "t", question: null, header: null, options: [], asked_at: null }];
    const at = (over: Partial<LaneDetail>) => laneCompleted(lane(over));
    expect(at({ kernel_state: "done" })).toBe(true);
    expect(at({ kernel_state: "abandoned" })).toBe(true);
    expect(at({ kernel_state: "stopped", pr_state: "MERGED" })).toBe(true);
    expect(at({ kernel_state: null, state: "merged", pr_state: null })).toBe(true);
    expect(at({ kernel_state: "stopped", state: "parked", pr_state: "open" })).toBe(false);
    expect(at({ kernel_state: null, state: null, pr_state: null })).toBe(false);
    // Working with a merged PR, or with a question pending, is never folded.
    for (const kernel_state of ["running", "awaiting_input", "resuming"] as const) expect(at({ kernel_state, pr_state: "MERGED" })).toBe(false);
    expect(at({ kernel_state: "done", questions: q })).toBe(false);
  });
});

describe("Tell this lane", () => {
  /** A page with L4 parked and its tell state `tell`. */
  const parked = (tell: LaneDetail["tell"]): LanePageView => page({ lanes: [lane({ lane: "L4", kernel_state: "stopped", state: "parked", tell })] });

  it("a lane that can't be told now has Send off with the reason as a status, before any send; a done lane has none", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    const expected = ["You can write to it once it pauses. This Loomwright can't pass a note to a working lane, so its PR may merge first.", "Answer its question first."];
    blocks.slice(0, 2).forEach((b, i) => {
      const l = within(b);
      // D116: the box itself stays on (a draft can wait for the lane to park); only Send follows the kernel's tell.
      expect((l.getByLabelText("Tell this lane") as HTMLTextAreaElement).disabled).toBe(false);
      expect((l.getByTestId("lanes-tell-send") as HTMLButtonElement).disabled).toBe(true);
      const status = l.getByTestId("lanes-tell-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.getAttribute("data-tone")).toBe("attention");
      expect(status.textContent).toBe(expected[i]);
    });
    expect(within(blocks[2] as HTMLElement).queryByTestId("lanes-tell")).toBeNull();
  });

  // D130: the box folds to one line (its reason) while the lane can't be told and nothing is drafted; it opens by itself
  // when the lane can be told, and folds again when it can't, unless the owner has a draft.
  it("starts folded while the lane can't be told and no draft waits, opens by itself when it can, and a lane read never folds it again", async () => {
    const fake = fakeBridge();
    let tell: LaneDetail["tell"] = "working";
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked(tell) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} pollMs={10} />);
    const block = byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement;
    const box = () => within(block).getByTestId("lanes-tell") as HTMLDetailsElement;
    expect(box().open).toBe(false);
    expect(within(block).getByTestId("lanes-tell-status").className).not.toContain("loomwright-problem");
    tell = "ready";
    await waitFor(() => expect(box().open).toBe(true));
    // D116: the lane reading away from ready with the box empty does not fold it; only the owner's click does.
    tell = "working";
    await waitFor(() => expect(box().getAttribute("data-tell")).toBe("working"));
    await new Promise((r) => setTimeout(r, 50));
    expect(box().open).toBe(true);
    box().open = false;
    fireEvent(box(), new Event("toggle"));
    await waitFor(() => expect(box().open).toBe(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(box().open).toBe(false);
    fireEvent.change(within(block).getByLabelText("Tell this lane"), { target: { value: "draft" } });
    expect(box().open).toBe(true);
  });

  it("the owner's fold holds while the lane stays ready, and a send's answer opens it again", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("ready") }));
    let answer: (() => void) | null = null;
    fake.route(
      "POST /loomwright/workspaces/:id/lanes/tell",
      () =>
        new Promise((resolve) => {
          answer = () => resolve(ok({ ok: true, note_id: "note-1", line: "lane-launch: NOTE_QUEUED — L4 — note-1 — queued" }));
        }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} pollMs={10} />);
    const block = byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement;
    const box = () => within(block).getByTestId("lanes-tell") as HTMLDetailsElement;
    const fold = (to: boolean) => {
      box().open = to;
      fireEvent(box(), new Event("toggle"));
    };
    expect(box().open).toBe(true);
    // Folded while ready, with nothing new: it stays folded across lane reads, and the DOM agrees.
    fold(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(box().open).toBe(false);
    // Open, write, send, and fold while the send runs: its answer is a new reason, so the box opens to show it.
    fold(true);
    fireEvent.change(within(block).getByLabelText("Tell this lane"), { target: { value: "carry on" } });
    fireEvent.click(within(block).getByTestId("lanes-tell-send"));
    await waitFor(() => expect(answer).not.toBeNull());
    fold(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(box().open).toBe(false);
    await act(async () => {
      answer?.();
    });
    await waitFor(() => expect(box().open).toBe(true));
    expect(within(block).getByTestId("lanes-tell-said").getAttribute("data-said")).toBe("sent");
  });

  it("D116: an owner who clicked into the empty box keeps it, and its focus, when the lane read changes", async () => {
    const fake = fakeBridge();
    let tell: LaneDetail["tell"] = "ready";
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked(tell) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} pollMs={10} />);
    const block = byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement;
    const box = () => within(block).getByTestId("lanes-tell") as HTMLDetailsElement;
    const area = within(block).getByLabelText("Tell this lane") as HTMLTextAreaElement;
    expect(box().open).toBe(true);
    fireEvent.click(area);
    area.focus();
    expect(document.activeElement).toBe(area);
    for (const next of ["working", "closed", "working"] as const) {
      tell = next;
      await waitFor(() => expect(box().getAttribute("data-tell")).toBe(next));
      expect(box().open).toBe(true);
      expect(area.disabled).toBe(false);
      expect(document.activeElement).toBe(area);
    }
  });

  it("an install without the note path: Send off, saying it needs Loomwright 18.13.0 or later", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("needs_loomwright") }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.change(l.getByLabelText("Tell this lane"), { target: { value: "carry on" } });
    expect((l.getByTestId("lanes-tell-send") as HTMLButtonElement).disabled).toBe(true);
    expect(l.getByTestId("lanes-tell-status").textContent).toBe("Can't be sent: telling a lane something needs Loomwright 18.13.0 or later. Update Loomwright, then send it.");
  });

  it("a parked lane on a capable install: sends the note through the kernel and shows Loomwright's NOTE_QUEUED", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("ready") }));
    const note = "Re-check PR #1130 at its head; don't push.";
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L4", note, client_note_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      return ok({ ok: true, note_id: "note-20261210T030559Z-0bd58d72", line: "lane-launch: NOTE_QUEUED — L4 — note-20261210T030559Z-0bd58d72 — queued" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    const box = l.getByLabelText("Tell this lane") as HTMLTextAreaElement;
    const sendButton = l.getByTestId("lanes-tell-send") as HTMLButtonElement;
    expect(box.disabled).toBe(false);
    expect(sendButton.disabled).toBe(true);
    expect(l.queryByTestId("lanes-tell-status")).toBeNull();
    fireEvent.change(box, { target: { value: "   " } });
    expect(sendButton.disabled).toBe(true);
    fireEvent.change(box, { target: { value: note } });
    expect(sendButton.disabled).toBe(false);
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByTestId("lanes-tell-said").textContent).toBe("Sent to L4. Loomwright queued your note (note-20261210T030559Z-0bd58d72) and resumed the lane; it reads it once, as your input."));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell")).toHaveLength(1);
    expect(box.value).toBe("");
  });

  it("a note over 8 KiB can't be sent; a refusal shows in the kernel's words and keeps the text", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("ready") }));
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", () => refused(409, "note_lane_running", "Not sent to L4: the lane is working now; it can be told once it parks."));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    const box = l.getByLabelText("Tell this lane") as HTMLTextAreaElement;
    const sendButton = l.getByTestId("lanes-tell-send") as HTMLButtonElement;
    fireEvent.change(box, { target: { value: "€".repeat(2731) } });
    expect(sendButton.disabled).toBe(true);
    expect(l.getByTestId("lanes-tell-size").textContent).toBe("8193 bytes; Loomwright takes at most 8192 (8 KiB).");
    fireEvent.change(box, { target: { value: "carry on" } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByRole("alert").textContent).toBe("Not sent to L4: the lane is working now; it can be told once it parks."));
    expect(box.value).toBe("carry on");
  });
});

// D116, the live case of 2026-12-16: the note to L19 was queued (event 129620 lane_note_sent, ok) 16 s after Send, the
// app's 10 s deadline had passed, and the card said "the kernel took too long to answer", then "The lane is working; it
// can be told once it parks" once the next read saw L19 running. The owner would have sent it again.
describe("Tell this lane: a send whose answer never arrived (D116)", () => {
  const TIMED_OUT: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } } as ApiResult<unknown>;
  const QUEUED_ID = "note-20261216T170642Z-b707fb41";
  const L19 = (tell: LaneDetail["tell"], kernel_state: LaneDetail["kernel_state"] = tell === "working" ? "running" : "stopped"): LanePageView =>
    page({ lanes: [lane({ lane: "L19", kernel_state, state: kernel_state === "running" ? "running" : "awaiting_merge", tell })] });

  async function openL19(fake: ReturnType<typeof fakeBridge>, pollMs = 60_000) {
    render(<LanesTab {...{ ...props(fake.bridge, { run: RUN }), pollMs }} />);
    const block = byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement;
    const l = within(block);
    return { l, box: l.getByLabelText("Tell this lane") as HTMLTextAreaElement, sendButton: l.getByTestId("lanes-tell-send") as HTMLButtonElement };
  }

  it("a timeout followed by a delivered note shows Sent, and no 'lane is working' error once the lane runs", async () => {
    const fake = fakeBridge();
    let resumed = false;
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: resumed ? L19("working") : L19("ready") }));
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", () => {
      resumed = true;
      return TIMED_OUT as never;
    });
    fake.route("GET /loomwright/workspaces/:id/lanes/tell/:note", (req) => ok({ client_note_id: req.params?.note, state: "sent", note_id: QUEUED_ID, line: `lane-launch: NOTE_QUEUED — L19 — ${QUEUED_ID} — queued` }));
    const { l, box, sendButton } = await openL19(fake);
    fireEvent.change(box, { target: { value: "Merge origin/main, renumber AL-660." } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByTestId("lanes-tell-said").textContent).toBe(`Sent to L19. Loomwright queued your note (${QUEUED_ID}) and resumed the lane; it reads it once, as your input.`));
    const posted = fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell");
    expect(posted).toHaveLength(1);
    const cid = (posted[0]?.req.body as { client_note_id: string }).client_note_id;
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes/tell/:note")[0]?.req).toMatchObject({ params: { id: 5, note: cid }, query: { parent_run_id: RUN, lane: "L19" } });
    // The re-read after the send sees L19 running: that is what the note did, never an error after it.
    await waitFor(() => expect(l.getByTestId("lanes-tell").getAttribute("data-tell")).toBe("working"));
    expect(l.queryByTestId("lanes-tell-status")).toBeNull();
    expect(l.queryByRole("alert")).toBeNull();
    expect(l.getByTestId("lanes-tell-size").textContent).toBe("L19 is working on your note; you can write to it again once it pauses.");
    expect(box.value).toBe("");
  });

  it("while Loomwright's launch still runs the box says it is sending, then Sent", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: L19("ready") }));
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", () => TIMED_OUT as never);
    let asks = 0;
    fake.route("GET /loomwright/workspaces/:id/lanes/tell/:note", (req) => {
      asks += 1;
      return ok(asks < 3 ? { client_note_id: req.params?.note, state: "pending" } : { client_note_id: req.params?.note, state: "sent", note_id: QUEUED_ID, line: "" });
    });
    const { l, box, sendButton } = await openL19(fake, 20);
    fireEvent.change(box, { target: { value: "carry on" } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByTestId("lanes-tell-said").textContent).toBe("Sending to L19: Loomwright is still starting the lane with your note."));
    await waitFor(() => expect(l.getByTestId("lanes-tell-said").getAttribute("data-said")).toBe("sent"));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell")).toHaveLength(1);
  });

  it("a note the kernel never got says so; Send again resends it with the same id, and an edited note gets a new one", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: L19("ready") }));
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", () => TIMED_OUT as never);
    fake.route("GET /loomwright/workspaces/:id/lanes/tell/:note", (req) => ok({ client_note_id: req.params?.note, state: "none" }));
    const { l, box, sendButton } = await openL19(fake);
    fireEvent.change(box, { target: { value: "carry on" } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByRole("alert").textContent).toBe("Not sent to L19: the kernel never got the note. Send it again; the same note is never queued twice."));
    expect(box.value).toBe("carry on");
    fireEvent.click(sendButton);
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell")).toHaveLength(2));
    await waitFor(() => expect(sendButton.getAttribute("aria-busy")).toBeNull());
    fireEvent.change(box, { target: { value: "carry on, and rebase" } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell")).toHaveLength(3));
    const ids = fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell").map((r) => (r.req.body as { client_note_id: string }).client_note_id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("when the kernel can't be asked either, it says it can't tell yet, never 'not sent'", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: L19("ready") }));
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", () => TIMED_OUT as never);
    fake.route("GET /loomwright/workspaces/:id/lanes/tell/:note", () => TIMED_OUT as never);
    const { l, box, sendButton } = await openL19(fake, 10);
    fireEvent.change(box, { target: { value: "carry on" } });
    fireEvent.click(sendButton);
    await waitFor(() => expect(l.getByRole("alert").textContent).toBe("Studio can't tell yet whether L19 got the note. Read the lane before sending again; sending this same note again never queues it twice."));
    expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes/tell/:note")).toHaveLength(5);
  });

  it("the box keeps its focus and its text across a lane read that turns the lane untellable (the box is never disabled)", async () => {
    const fake = fakeBridge();
    let reads = 0;
    // Under load a read can come back with the lanes' states unread: L19 then reads closed.
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => {
      reads += 1;
      return ok({ workspace_id: 5, run: reads === 1 ? L19("ready") : { ...L19("closed", null), lane_states_read: false } });
    });
    const { l, box } = await openL19(fake, 20);
    box.focus();
    fireEvent.change(box, { target: { value: "Merge origin/main" } });
    await waitFor(() => expect(l.getByTestId("lanes-tell").getAttribute("data-tell")).toBe("closed"));
    expect(box.disabled).toBe(false);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("Merge origin/main");
    expect((l.getByTestId("lanes-tell-send") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a note to a working lane", () => {
  const NOTE = "Say in the changelog that two checks never ran.";
  const LEFT = { ok: true as const, note_id: "note-9", line: "lane-note: NOTE_QUEUED — L4 — note-9 — the lane is handed it with its next step" };
  const note = (over: Partial<LaneOwnerNote> = {}): LaneOwnerNote => ({ id: "note-9", text: `${NOTE}\n`, queued_at: "2026-12-25T10:15:00Z", state: "waiting", read_at: null, closed_at: null, holds_merge: true, ...over });
  const working = (over: Partial<LaneDetail> = {}): LaneDetail => lane({ lane: "L4", tell: "ready_working", wave: null, notes: [], ...over });

  /** The page on L4, whose state `now` holds; every read answers from it. */
  async function openL4(now: { lane: LaneDetail }, tell?: (body: unknown) => ApiResult<never>) {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [now.lane] }) }));
    if (tell !== undefined) fake.route("POST /loomwright/workspaces/:id/lanes/tell", (req) => tell(req.body));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} pollMs={10} />);
    return { fake, l4: within(await screen.findByTestId("lanes-lane")) };
  }
  const box = (l4: ReturnType<typeof within>) => l4.getByLabelText("Tell this lane") as HTMLTextAreaElement;

  it("sends while the lane works, says when it is read, then shows Loomwright's state for it", async () => {
    const now = { lane: working() };
    const { fake, l4 } = await openL4(now, () => {
      now.lane = working({ notes: [note()] });
      return ok(LEFT) as never;
    });
    expect(l4.queryByTestId("lanes-tell-status")).toBeNull();
    expect(l4.queryByTestId("lanes-notes")).toBeNull();
    expect(l4.getByTestId("lanes-tell-size").textContent).toBe("L4 is working. It reads this when its current step ends, and its PR won't merge on its own before then. Plain text; no home-folder paths, e-mail addresses or tokens.");
    fireEvent.change(box(l4), { target: { value: NOTE } });
    fireEvent.click(l4.getByTestId("lanes-tell-send"));
    await waitFor(() => expect(l4.getByTestId("lanes-tell-said").textContent).toBe("Sent to L4."));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/tell")[0]?.req.body).toEqual({ parent_run_id: RUN, lane: "L4", note: NOTE, client_note_id: expect.any(String) });
    expect(box(l4).value).toBe("");
    await waitFor(() => expect(l4.getByTestId("lanes-note").getAttribute("data-state")).toBe("waiting"));
    expect(l4.getByTestId("lanes-note").textContent).toContain(NOTE);
    now.lane = working({ notes: [note({ state: "read", read_at: "2026-12-25T10:20:00Z", holds_merge: false })] });
    await waitFor(() => expect(l4.getByTestId("lanes-note").getAttribute("data-state")).toBe("read"));
  });

  it("says where a note stands, and that the merge waits only when Loomwright says it does", () => {
    const says = (l: Partial<LaneDetail>, n: Partial<LaneOwnerNote>) => noteStandsText(working(l), note(n));
    expect(says({}, {})).toBe("L4 reads it when its current step ends. Its PR won't merge on its own before then.");
    expect(says({ kernel_state: "stopped" }, {})).toBe("L4 stopped before reading it, and reads it when it starts again. Its PR won't merge on its own before then.");
    expect(says({ kernel_state: "awaiting_input" }, { holds_merge: false })).toBe("L4 reads it when it goes on after your answer.");
    expect(says({ wave: lane().wave }, {})).toContain("the wave's PR doesn't wait for it.");
    expect(says({}, { state: "read", read_at: "2026-12-25T10:20:00Z" })).toMatch(/^L4 was handed it at .* and has not reported back yet\. Its PR won't merge on its own until it does\.$/);
    expect(says({}, { state: "read", read_at: "2026-12-25T10:20:00Z", holds_merge: false })).toMatch(/^L4 was handed it at .*\. That does not mean it did what you asked\.$/);
    expect(says({ kernel_state: "done" }, { state: "closed_unread", closed_at: "2026-12-25T10:20:00Z", holds_merge: false })).toMatch(/^L4 ended before reading it, at .*\.$/);
  });

  it("keeps the newest note and every one that holds the merge in view, folds the rest, and never reads 'unreadable' as none", async () => {
    const now = { lane: working({ notes: [note({ id: "a", state: "read", holds_merge: false, queued_at: "2026-12-25T09:00:00Z" }), note({ id: "b", queued_at: "2026-12-25T09:30:00Z" }), note({ id: "c", text: null, state: "read", holds_merge: false })] }) };
    const { l4 } = await openL4(now);
    expect(l4.getAllByTestId("lanes-note").map((n) => n.getAttribute("data-state"))).toEqual(["read", "waiting", "read"]);
    expect(within(l4.getByTestId("lanes-notes-earlier")).getAllByTestId("lanes-note")).toHaveLength(1);
    expect(l4.getByTestId("lanes-notes-earlier").textContent).toContain("Earlier notes (1)");
    expect(l4.getAllByTestId("lanes-note")[0]?.textContent).toContain("it was not sent from Studio");
    now.lane = working({ notes: null });
    expect((await l4.findByTestId("lanes-notes-unread")).textContent).toBe("Where your notes to L4 stand can't be read right now. A note it hasn't read still keeps its PR from merging on its own.");
  });

  it("a note that came too late says so and keeps the words, also once the lane reads finished", async () => {
    const now = { lane: working() };
    const { l4 } = await openL4(now, () => {
      now.lane = working({ kernel_state: "done", state: "merged", tell: "closed", notes: [] });
      return refused(409, "note_already_merged", "Not sent: PR #1313 had already merged, so L4 can no longer act on it.") as never;
    });
    fireEvent.change(box(l4), { target: { value: NOTE } });
    fireEvent.click(l4.getByTestId("lanes-tell-send"));
    await waitFor(() => expect(l4.getByTestId("lanes-tell-status").textContent).toBe("This lane has finished, so it can't read a note."));
    expect(l4.getByTestId("lanes-tell-said").textContent).toBe("Not sent: PR #1313 had already merged, so L4 can no longer act on it.");
    expect(box(l4).value).toBe(NOTE);
    expect((l4.getByTestId("lanes-tell-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box(l4), { target: { value: "" } });
    expect(l4.queryByTestId("lanes-tell")).toBeNull();
  });
});

describe("Running now and History (2026-12-11)", () => {
  const listed = (id: string, settled: boolean, n = 0) => ({ lane_run: settled ? 2 : 1, parent_run_id: id, coordinator_session: 339, agent: "lw-manager", settled, coordinator_tokens: 0, lane_tokens: 0, lanes: Array.from({ length: n }, () => ({ lane: "L", item: null, state: "done", reason: null, pr: null, questions: 0, counted_tokens: 0, partial: false })), questions: [], read_error: null, not_cli_login: [], last_stop: null });

  it("puts each working lane of an unfinished run first, one click from its block: state, step, question, item and newest log line; finished runs go under History", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN, false), listed("automate-2026-12-01-000000", true, 4)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const now = await screen.findByTestId("lanes-now");
    await waitFor(() => expect(within(now).getAllByTestId("lanes-now-lane").map((l) => l.getAttribute("data-lane"))).toEqual(["L1", "L2"]));
    const [l1, l2] = within(now).getAllByTestId("lanes-now-lane") as [HTMLElement, HTMLElement];
    expect(within(l1).getByTestId("lanes-now-open").getAttribute("href")).toBe(`#/loomwright/5/lanes?run=${RUN}&lane=L1`);
    expect(within(l1).getByTestId("lanes-now-step").textContent).toBe("Step: Plan");
    expect(within(l1).getByTestId("lanes-now-log-text").textContent).toBe("Check the tree");
    expect(l2.textContent).toContain("A question waits");
    expect(within(now).getByTestId("lanes-now-run").textContent).toContain("2 lanes working, 1 finished");
    const history = screen.getByTestId("lanes-history");
    expect(within(history).getByTestId("lanes-history-run").textContent).toBe("automate-2026-12-01-000000 4 lanes, finished");
    expect(within(history).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/lanes?run=automate-2026-12-01-000000");
  });

  it("2026-12-12: a waiting lane's question is answered on its Running now row with the Approvals form, and leaves once answered", async () => {
    const fake = fakeBridge();
    let decided = false;
    const posted: unknown[] = [];
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN, false)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /approvals", () => ok({ approvals: [laneQuestionCard(130, "L2", RUN, "Save it?", decided ? { status: "approved" } : {})] }));
    fake.route("POST /approvals/:id/approve", (req) => {
      posted.push({ id: req.params?.id, body: req.body });
      decided = true;
      return ok({ approval: laneQuestionCard(130, "L2", RUN, "Save it?", { status: "approved" }) });
    });
    render(<LanesTab {...props(fake.bridge, {})} />);
    const now = await screen.findByTestId("lanes-now");
    await waitFor(() => expect(within(now).getAllByTestId("lanes-now-lane")).toHaveLength(2));
    const l2 = within(now).getAllByTestId("lanes-now-lane")[1] as HTMLElement;
    const form = await within(l2).findByTestId("lane-question-answer");
    expect(within(form).getByTestId("question-text").textContent).toBe("Save it?");
    expect(within(form).getByTestId("lane-question-answer-card").getAttribute("href")).toBe("#/approvals/130");
    expect(within(within(now).getAllByTestId("lanes-now-lane")[0] as HTMLElement).queryByTestId("lane-question-answer")).toBeNull();
    fireEvent.click(within(form).getByRole("radio", { name: /Save and exit/ }));
    fireEvent.click(within(form).getByTestId("lane-question-answer-send"));
    await waitFor(() => expect(within(l2).queryByTestId("lane-question-answer")).toBeNull());
    expect(posted).toEqual([{ id: 130, body: { decision: "once", answers: { "Save it?": "Save and exit" } } }]);
  });

  it("2026-12-12: a waiting question with no card (a scope hold) links straight to the lane's block", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN, false)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake.route("GET /approvals", () => ok({ approvals: [] }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const link = await screen.findByTestId("lanes-now-answer-link");
    expect(link.textContent).toBe("Answer L2's question");
    expect(link.getAttribute("href")).toBe(`#/loomwright/5/lanes?run=${RUN}&lane=L2`);
  });

  // Live 2026-12-19, run automate-2026-12-17-202218: L6 waited for L5 after the Manager answered AUT-OVERLAP with
  // Serialize. Loomwright 18.29.0 listed the wait in the inbox ("no owner question"); the row said "stopped", "A question
  // waits" and "Answer L6's question". The entry below is that inbox entry, with the kernel's scope view.
  it("a lane that waits for another lane after Serialize: waiting for L5, no question and no answer link", async () => {
    const wait = {
      lane: "L6",
      tool_use_id: "scope_hold",
      question: "L6 waits for L5 (Serialize): no owner question — the coordinator re-runs lane-scope-decide L6 serialize --after L5 --gate AUT-OVERLAP --owner-command <cmd> once L5 reads ready_for_release or closes out",
      asked_at: "2026-12-19T03:52:22Z",
      header: "scope_wait",
      options: [],
      scope: { gate: "scope_wait", answerable: false, in_approvals: false, waits_for: "L5", check: null },
    };
    const l6 = lane({ lane: "L6", kernel_state: "stopped", state: "scope_hold", pr: null, ci: null, steps: [], wave: null, progress: [], questions: [wait], next: { who: "coordinator", words: "Loomwright's coordinator: it decides whether the lane may go on" } });
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN, false)] }));
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [lane(), l6] }) }));
    fake.route("GET /approvals", () => ok({ approvals: [] }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const now = await screen.findByTestId("lanes-now");
    await waitFor(() => expect(within(now).getAllByTestId("lanes-now-lane")).toHaveLength(2));
    const row = within(now).getAllByTestId("lanes-now-lane")[1] as HTMLElement;
    expect(row.textContent).not.toContain("question waits");
    expect(row.textContent).not.toContain("stopped");
    expect(within(row).queryByTestId("lanes-now-answer-link")).toBeNull();
    expect(within(row).getByText("waiting for L5")).toBeTruthy();
    expect(within(row).getByTestId("lanes-now-waits").textContent).toBe("L6 waits for L5 (you chose Serialize). It goes on once L5 is ready for release or finished. Nothing to answer.");
    expect(within(row).getByTestId("lanes-now-next").textContent).toBe("Next: Loomwright's coordinator: it decides whether the lane may go on");
  });

  it("says so when nothing runs now, or nothing has finished yet", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [listed(RUN, true, 1)] }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    expect((await screen.findByTestId("lanes-now-none")).textContent).toBe("No parallel run is working in this project now.");
    expect(screen.queryByTestId("lanes-history-none")).toBeNull();
  });

  it("&lane= opens that lane in full, even a completed one, and marks it", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN, lane: "L3" })} />);
    await screen.findAllByTestId("lanes-lane");
    const l3 = byLaneNumber(screen.getAllByTestId("lanes-lane")).find((l) => l.getAttribute("data-lane") === "L3") as HTMLElement;
    expect(l3.getAttribute("data-focused")).toBe("true");
    expect(l3.getAttribute("data-collapsed")).toBeNull();
    expect(byLaneNumber(screen.getAllByTestId("lanes-lane")).filter((l) => l.getAttribute("data-focused") === "true")).toHaveLength(1);
  });
});

// D123, live 2026-12-17: coordinator 714 was killed after delivering L21's answer; the relaunched L21 died too. The
// Lanes tab showed "L21 stopped · Step: Decide · result: success" with no control, and the Manager told the owner to
// run a CLI command. A stalled lane now says so, says why, and has Continue.
describe("a stalled lane (D123)", () => {
  const REASON = "process gone after answer toolu_019aYaSkQVbvBNHv5whEip1U written 03:09:27Z, no resumed process — resume once with lane-launch --continue";
  const stalled = (over: Partial<LaneDetail> = {}): LaneDetail =>
    lane({
      lane: "L21",
      kernel_state: "stopped",
      state: "stalled",
      reason: REASON,
      steps: [{ id: "decide", name: "Decide", state: "active", started_at: null, ended_at: null }],
      progress: [{ kind: "text", at: "2026-12-17T02:52:40Z", tool: null, text: "result: success", session: "s-21" }],
      tell: "ready",
      continue: { state: "ready", why: null },
      ...over,
    });

  it("is never 'stopped': a stalled badge, why in plain words with Loomwright's reason, and Continue sends one wake", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [stalled()] }) }));
    fake.route("POST /loomwright/workspaces/:id/lanes/continue", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L21" });
      return ok({ ok: true, outcome: "queued", queue_id: 15461, lane: "L21" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect(block.queryByText("stopped")).toBeNull();
    expect(block.getByText("stalled")).toBeTruthy();
    expect(block.getByTestId("lanes-stalled").textContent).toContain("L21 ended before it finished. Its work is kept. Continue picks it up where it left off.");
    expect(block.getByTestId("lanes-reason").textContent).toBe(`Loomwright says: ${REASON}`);
    fireEvent.click(block.getByTestId("lanes-continue-button"));
    await waitFor(() => expect(block.getByTestId("lanes-continue-said").textContent).toBe("Continuing L21: the run's coordinator was woken and picks it up."));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/continue")).toHaveLength(1);
    // Off once it worked: a second click sends nothing.
    expect((block.getByTestId("lanes-continue-button") as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([["started", "L21 is running again."], ["waiting", "L21 starts by itself once this Mac has room for it."]])("D208: says what became of a lane the owner had stopped (%s)", async (outcome, words) => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [stalled()] }) }));
    fake.route("POST /loomwright/workspaces/:id/lanes/continue", () => ok({ ok: true, outcome, lane: "L21" }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(block.getByTestId("lanes-continue-button"));
    await waitFor(() => expect(block.getByTestId("lanes-continue-said").textContent).toBe(words));
  });

  it("D156: Continue once with the guard off asks first, sends nothing on Cancel, and relaunches once on the owner's yes", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [stalled()] }) }));
    fake.route("POST /loomwright/workspaces/:id/lanes/guard-off-relaunch", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L21" });
      return ok({ ok: true, form: "continue", line: "lane-launch: launched L21 (pid 9001, session s) continue" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(block.getByTestId("lanes-guard-off-ask"));
    expect(block.getByTestId("lanes-guard-off-question").textContent).toContain("Its later resumes, Continue included, run with the guard on.");
    fireEvent.click(block.getByText("Cancel"));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/guard-off-relaunch")).toHaveLength(0);
    fireEvent.click(block.getByTestId("lanes-guard-off-ask"));
    fireEvent.click(block.getByTestId("lanes-guard-off-confirm"));
    await waitFor(() => expect(block.getByTestId("lanes-guard-off-said").textContent).toContain("L21 was relaunched once with the test-integrity guard off"));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/guard-off-relaunch")).toHaveLength(1);
    expect((block.getByTestId("lanes-guard-off-ask") as HTMLButtonElement).disabled).toBe(true);
  });

  it("D156: a lane relaunched with the guard off says so, and that it was the owner's choice; a working lane offers no relaunch", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L21", guard_off: { at: "2026-12-19T05:10:00Z", by: "owner", form: "continue" } })] }) }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect(block.getByTestId("lanes-guard-off-note").textContent).toMatch(/^L21 was relaunched with the test-integrity guard off at .+: your choice, for that one launch\. Its later resumes run with the guard on\.$/);
    expect(block.queryByTestId("lanes-guard-off-ask")).toBeNull();
  });

  it("D163: a lane stopped on the network says so plainly in each state, and offers Retry only when parked", async () => {
    const ERR = "pr-claim.sh renew-if-due exited 12: unreadable reason=error connecting to api.github.com";
    const parked = (state: "waiting" | "exhausted", used: number) =>
      lane({ lane: "L6", kernel_state: "stopped", state: "escalated", reason: "claim_lost", network: { state, used, max: 3, step: "pr-claim.sh renew-if-due", error: ERR } });
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [parked("waiting", 1), { ...parked("exhausted", 3), lane: "L7" }, lane({ lane: "L8", network: { state: "retrying", used: 2, max: 3, step: null, error: null } }), lane({ lane: "L9" })] }) }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l6, l7, l8, l9] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((b) => within(b));
    expect(l6?.getByTestId("lanes-network-said").textContent).toBe("L6 stopped: network — GitHub could not be reached (pr-claim.sh renew-if-due). Loomwright retries it on its own once GitHub answers (1 of 3 retries used). Retry now runs that retry yourself.");
    expect(l6?.getByTestId("lanes-network-error").textContent).toBe(`Loomwright: ${ERR}`);
    expect(l7?.getByTestId("lanes-network-said").textContent).toBe("L7 stopped: network — GitHub could not be reached (pr-claim.sh renew-if-due), and all 3 of Loomwright's retries are used, so it will not retry on its own. Retry once GitHub is reachable again.");
    expect(l8?.getByTestId("lanes-network-said").textContent).toBe("L8 is retrying: GitHub could not be reached earlier, and Loomwright is re-running its review drain (retry 2 of 3).");
    expect(l6?.queryByTestId("lanes-network-retry-go")).not.toBeNull();
    expect(l7?.queryByTestId("lanes-network-retry-go")).not.toBeNull();
    // Re-draining now, or no network state at all: no Retry.
    expect(l8?.queryByTestId("lanes-network-retry-go")).toBeNull();
    expect(l9?.queryByTestId("lanes-network")).toBeNull();
    expect(l9?.queryByTestId("lanes-network-retry-go")).toBeNull();
    expect(screen.queryByText(/Claude Code/)).toBeNull();
  });

  it("D163: Retry now sends one request for the lane and says what Loomwright did; a refusal shows its words", async () => {
    const fake = fakeBridge();
    const net = { state: "exhausted" as const, used: 3, max: 3, step: "gh pr view", error: null };
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L6", kernel_state: "stopped", state: "escalated", network: net }), lane({ lane: "L7", kernel_state: "stopped", state: "escalated", network: net })] }) }),
    );
    fake.route("POST /loomwright/workspaces/:id/lanes/network-retry", (req) => {
      const body = req.body as { lane: string };
      expect(req.body).toEqual({ parent_run_id: RUN, lane: body.lane });
      return body.lane === "L6" ? ok({ ok: true, line: "lane-launch: launched L6 (pid 9101, session s) resume" }) : refused(409, "lane_launch_held", "L7 was not retried: Loomwright held the launch (HELD — L7 — memory_pressure). Try again once it clears.");
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l6, l7] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((b) => within(b));
    fireEvent.click(l6?.getByTestId("lanes-network-retry-go") as HTMLElement);
    await waitFor(() => expect(l6?.getByTestId("lanes-network-retry-said").textContent).toBe("L6 is retrying: Loomwright retook its PR and is re-running its review drain (lane-launch: launched L6 (pid 9101, session s) resume)."));
    expect((l6?.getByTestId("lanes-network-retry-go") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(l7?.getByTestId("lanes-network-retry-go") as HTMLElement);
    await waitFor(() => expect(l7?.getByTestId("lanes-network-retry-said").textContent).toContain("Loomwright held the launch"));
    expect((l7?.getByTestId("lanes-network-retry-go") as HTMLButtonElement).disabled).toBe(false);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/network-retry")).toHaveLength(2);
  });

  it("D174: a lane whose PR moved since it parked says so plainly and offers Re-check; any other lane offers none", async () => {
    const PARKED = "9484f12371c9991f580ad383ba6d1c16968a3408";
    const PUSHED = "1f0c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293";
    const PR = "https://github.com/vikashruhilgit/loomwright/pull/1268";
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({
        workspace_id: 5,
        run: page({
          lanes: [
            lane({ lane: "L9", kernel_state: "stopped", state: "awaiting_merge", pr: PR, recheck: { pr: PR, parked_sha: PARKED, head_sha: PUSHED } }),
            // Parked at the same head (the kernel sends no recheck), and an older kernel that sends neither field.
            lane({ lane: "L10", kernel_state: "stopped", state: "awaiting_merge", pr: PR, recheck: null }),
            lane({ lane: "L11" }),
          ],
        }),
      }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l9, l10, l11] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((b) => within(b));
    expect(l9?.getByTestId("lanes-recheck-why").textContent).toBe("Its PR changed since it parked (was 9484f12, now 1f0c2d3). Re-check runs Loomwright's review on the new version; it never merges.");
    expect(l9?.getByTestId("lanes-recheck-go").textContent).toBe("Re-check this PR");
    expect(l10?.queryByTestId("lanes-recheck-go")).toBeNull();
    expect(l11?.queryByTestId("lanes-recheck")).toBeNull();
    expect(screen.queryByText(/Claude Code/)).toBeNull();
  });

  it("D174: Re-check sends one request for the lane, says what Loomwright did, and shows a refusal in the kernel's words", async () => {
    const PR = "https://github.com/vikashruhilgit/loomwright/pull/1268";
    const recheck = { pr: PR, parked_sha: "9484f12371c9991f580ad383ba6d1c16968a3408", head_sha: "1f0c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293" };
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L9", kernel_state: "stopped", state: "awaiting_merge", pr: PR, recheck }), lane({ lane: "L12", kernel_state: "stopped", state: "awaiting_merge", pr: PR, recheck })] }) }),
    );
    fake.route("POST /loomwright/workspaces/:id/lanes/recheck", (req) => {
      const body = req.body as { lane: string };
      expect(req.body).toEqual({ parent_run_id: RUN, lane: body.lane });
      return body.lane === "L9"
        ? ok({ ok: true, line: "lane-launch: launched L9 (pid 9101, session s) resume", parked_sha: recheck.parked_sha, head_sha: recheck.head_sha })
        : refused(409, "head_unchanged", "L12's PR is still at 9484f12, the version it parked on; there is nothing new to re-check.");
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l9, l12] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((b) => within(b));
    fireEvent.click(l9?.getByTestId("lanes-recheck-go") as HTMLElement);
    fireEvent.click(l9?.getByTestId("lanes-recheck-go") as HTMLElement);
    await waitFor(() => expect(l9?.getByTestId("lanes-recheck-said").textContent).toBe("L9 is being re-checked: Loomwright is reviewing 1f0c2d3 and parks it again for your merge when it is done (lane-launch: launched L9 (pid 9101, session s) resume)."));
    expect((l9?.getByTestId("lanes-recheck-go") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(l12?.getByTestId("lanes-recheck-go") as HTMLElement);
    await waitFor(() => expect(l12?.getByRole("alert").textContent).toBe("L12's PR is still at 9484f12, the version it parked on; there is nothing new to re-check."));
    expect((l12?.getByTestId("lanes-recheck-go") as HTMLButtonElement).disabled).toBe(false);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/recheck").filter((r) => (r.req.body as { lane: string }).lane === "L9")).toHaveLength(1);
  });

  it("D174: the lane shows the newest Re-check and how it went", async () => {
    const fake = fakeBridge();
    const sha = { parked_sha: "9484f12371c9991f580ad383ba6d1c16968a3408", head_sha: "1f0c2d3e4a5b6c7d8e9f0a1b2c3d4e5f60718293" };
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({
        workspace_id: 5,
        run: page({
          lanes: [
            lane({ lane: "L9", recheck_last: { at: "2026-12-22T10:40:00Z", ok: true, said: "lane-launch: launched L9", ...sha } }),
            lane({ lane: "L12", recheck_last: { at: "2026-12-22T10:41:00Z", ok: false, said: "L12 was not re-checked: Loomwright held the launch (HELD — L12 — memory_pressure). Try again once it clears.", ...sha } }),
          ],
        }),
      }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l9, l12] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((b) => within(b));
    expect(l9?.getByTestId("lanes-recheck-last").textContent).toMatch(/^You re-checked L9's PR at .+ \(9484f12 → 1f0c2d3\): Loomwright started its review on the new version\.$/);
    expect(l12?.getByTestId("lanes-recheck-last").textContent).toMatch(/^Your re-check of L12's PR at .+ \(9484f12 → 1f0c2d3\) did not start: L12 was not re-checked: Loomwright held the launch/);
  });

  it("D158: an AUT-OPTOUT question says it is the owner's alone, and the owner's answer goes on the Lanes tab's own path", async () => {
    const fake = fakeBridge();
    const options = ["Relaunch with the opt-out", "Go on without it", "Abort the item"];
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L7", questions: [{ lane: "L7", tool_use_id: "toolu_7", question: "Relaunch with the guard's opt-out?", header: "AUT-OPTOUT", options, asked_at: null }] })] }) }),
    );
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L7", tool_use_id: "toolu_7", label: "Relaunch with the opt-out" });
      return ok({ ok: true, line: "lane-launch: launched L7 (pid 9001)" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect(block.getByTestId("lanes-optout-owner-only").textContent).toBe("Only you answer this: the Manager never does. Relaunching with the opt-out runs this lane once with the test-integrity guard off. Its later launches run with the guard on.");
    fireEvent.click(block.getByText("Relaunch with the opt-out"));
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(1));
  });

  it("D158: another lane question carries no owner-only line; a kept AUT-OPTOUT relaunch says it waits for the run's load", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L7", guard_off: { at: "2026-12-19T09:30:00Z", by: "owner", form: "aut_optout", kept: true } })] }) }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect(block.queryByTestId("lanes-optout-owner-only")).toBeNull();
    expect(block.getByTestId("lanes-guard-off-note").textContent).toMatch(/^You chose at .+ to relaunch L7 once with the test-integrity guard off\. Loomwright kept the answer and relaunches it that way when the run's load allows\. Its later resumes run with the guard on\.$/);
  });

  it("is off with the kernel's reason while something will move the run anyway, and shows a refusal in the kernel's words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [stalled({ continue: { state: "coming", why: "A resume of this run is queued; it picks this lane up." } }), stalled({ lane: "L22" })] }) }),
    );
    fake.route("POST /loomwright/workspaces/:id/lanes/continue", () => refused(409, "coordinator_live", "the run's coordinator (session 716) is working now; it reconciles L22 itself. Nothing was continued."));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const [l21, l22] = byLaneNumber(await screen.findAllByTestId("lanes-lane")).map((e) => within(e));
    expect((l21?.getByTestId("lanes-continue-button") as HTMLButtonElement).disabled).toBe(true);
    expect(l21?.getByTestId("lanes-continue-why").textContent).toBe("A resume of this run is queued; it picks this lane up.");
    fireEvent.click(l22?.getByTestId("lanes-continue-button") as HTMLElement);
    await waitFor(() => expect(l22?.getByRole("alert").textContent).toBe("the run's coordinator (session 716) is working now; it reconciles L22 itself. Nothing was continued."));
  });

  it("on Running now: stalled at its step with Continue, never the dead session's last log line", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () =>
      ok({ workspace_id: 5, runs: [{ lane_run: 1, parent_run_id: RUN, coordinator_session: 714, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, lanes: [], questions: [], read_error: null, not_cli_login: [], last_stop: null }] }),
    );
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [stalled()] }) }));
    render(<LanesTab {...props(fake.bridge, {})} />);
    const row = within(await screen.findByTestId("lanes-now-lane"));
    expect(row.getByText("stalled")).toBeTruthy();
    expect(row.getByTestId("lanes-now-stalled").textContent).toBe("Stalled at Decide: its session ended without finishing, and nothing is running it.");
    expect(row.queryByTestId("lanes-now-log")).toBeNull();
    expect(row.queryByTestId("lanes-now-step")).toBeNull();
    expect(row.getByTestId("lanes-continue-button")).toBeTruthy();
  });
});

// D149, live 2026-12-18 (run automate-2026-12-17-202218): L3 waited behind L1 on a Serialize answer and L2 waited for
// the owner's merge with its merge watcher running, and the stuck-lane watchdog carded both. The kernel now names such a
// wait, and the lane block says it, so the owner sees the lane is not stuck.
describe("a lane that waits on purpose (D149)", () => {
  it("says what it waits for and that the watchdog leaves it; a lane with no such wait says nothing", async () => {
    const fake = fakeBridge();
    const words = "L1 first: a Serialize answer runs L3 after L1, and L1 reads running";
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () =>
      ok({ workspace_id: 5, run: page({ lanes: [lane({ lane: "L1", state: "running" }), lane({ lane: "L3", state: "scope_hold", waiting_for: words })] }) }),
    );
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = byLaneNumber(await screen.findAllByTestId("lanes-lane"));
    const l3 = blocks.find((b) => b.textContent?.includes("L3")) as HTMLElement;
    const l1 = blocks.find((b) => b !== l3) as HTMLElement;
    expect(within(l3).getByTestId("lanes-waiting-for").textContent).toBe(`Waiting on purpose for ${words}. The stuck-lane watchdog leaves it alone.`);
    expect(within(l1).queryByTestId("lanes-waiting-for")).toBeNull();
  });
});

describe("a lane whose work finished and that waits only for its close-out (D168)", () => {
  // The live case, 2026-12-21: run automate-2026-12-17-202218's L8. PR #1262 merged, its run file read done and
  // Loomwright read `L8 done`, but its close-out was still to run, so it stayed on the lane table. The page said
  // "stopped" in the parked tone, as if its work had halted.
  const PR = "https://github.com/vikashruhilgit/loomwright/pull/1262";
  const l8 = (over: Partial<LaneDetail> = {}): LaneDetail =>
    lane({
      lane: "L8",
      kernel_state: "closing",
      state: "done",
      item: ".supervisor/requirements/archive-approved/02-telemetry-privacy-list-catches-every-github-token-prefix.md",
      pr: PR,
      pr_state: null,
      ci: null,
      wave: null,
      ended_at: "2026-12-21T13:32:01Z",
      tell: "closed",
      next: { who: "coordinator", words: "Loomwright's coordinator: it closes the lane out and fills the free slot" },
      ...over,
    });

  it("the L8 case reads merged and closing out, in the done tone, never stopped; one line, no Stop and no note box", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [l8()] }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const row = byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement;
    expect(row.dataset.state).toBe("closing");
    expect(row.dataset.collapsed).toBe("true");
    const block = within(row);
    expect(block.queryByText("stopped")).toBeNull();
    const badge = block.getByText("merged — Loomwright is closing it out");
    expect(badge.closest("[data-tone]")?.getAttribute("data-tone") ?? badge.getAttribute("data-tone")).toBe("ok");
    // The badge already says Loomwright's done: no second "Loomwright: done".
    expect(block.queryByTestId("lanes-lw-state")).toBeNull();
    fireEvent.click(block.getByTestId("lanes-lane-toggle"));
    expect(block.queryByTestId("lanes-stop-ask")).toBeNull();
    expect(block.queryByTestId("lanes-tell")).toBeNull();
  });

  it("says finished, not merged, when nothing read says it merged (no PR)", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [l8({ pr: null })] }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const block = within(byLaneNumber(await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect(block.getByText("finished — Loomwright is closing it out")).toBeTruthy();
  });

  it("is completed; a genuinely halted lane is not", () => {
    expect(laneCompleted(l8())).toBe(true);
    expect(laneCompleted({ kernel_state: "stopped", state: "escalated", pr_state: "open", questions: [] })).toBe(false);
  });
});

describe("D175: a live per-PR run's lanes at once", () => {
  const AT_ONCE = { value: 5, changeable: true, why: null, min: 2, max: 10 };

  it("shows the count and a Change from 2 to 10; a run that can't change says why and offers none", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes_at_once: AT_ONCE }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const box = await screen.findByTestId("lanes-at-once");
    expect(within(box).getByTestId("lanes-at-once-value").textContent).toBe("5 lanes at once");
    const pick = within(box).getByTestId("lanes-at-once-pick") as HTMLSelectElement;
    expect(Array.from(pick.options).map((o) => o.value)).toEqual(["2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect((within(box).getByTestId("lanes-at-once-change") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const wave = fakeBridge();
    wave.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes_at_once: { ...AT_ONCE, changeable: false, why: "A wave run's count can't change while it runs." } }) }));
    render(<LanesTab {...props(wave.bridge, { run: RUN })} />);
    expect((await screen.findByTestId("lanes-at-once-why")).textContent).toBe("A wave run's count can't change while it runs.");
    expect(screen.queryByTestId("lanes-at-once-change")).toBeNull();
  });

  it("Change sends the run and the new count, says what Loomwright did, and shows a refusal in the kernel's words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes_at_once: AT_ONCE }) }));
    const sent: unknown[] = [];
    fake.route("POST /loomwright/workspaces/:id/lanes/parallel", (req) => {
      sent.push(req.body);
      const lanes = (req.body as { lanes: number }).lanes;
      return lanes === 7
        ? ok({ ok: true, line: "lane-parallel: changed x from 5 to 7 — raised", from: 5, to: 7, effect: "raised", wake: "woke: queue 12" })
        : refused(409, "lane_parallel_run_busy", "Loomwright is changing this run's state now; try again in a moment.");
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const pick = (await screen.findByTestId("lanes-at-once-pick")) as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: "7" } });
    fireEvent.click(screen.getByTestId("lanes-at-once-change"));
    await waitFor(() => expect(screen.getByTestId("lanes-at-once-said").textContent).toBe("Changed to 7 lanes at once (was 5). Loomwright starts lanes in the new free slots at its next fill. Loomwright resumed the run's coordinator to start them."));
    expect(sent).toEqual([{ parent_run_id: RUN, lanes: 7 }]);
    fireEvent.change(pick, { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("lanes-at-once-change"));
    await waitFor(() => expect(screen.getByTestId("lanes-at-once-said").textContent).toBe("Loomwright is changing this run's state now; try again in a moment. Nothing was changed."));
    expect(screen.getByTestId("lanes-at-once-said").getAttribute("role")).toBe("alert");
  });

  it("words a lower, an unchanged count and the newest Change", () => {
    const body = { ok: true as const, line: "l", from: 5, to: 3, effect: "lowered" as const, wake: null };
    expect(lanesAtOnceSaid({ kind: "ok", status: 200, body }).text).toMatch(/^Changed to 3 lanes at once \(was 5\)\. Running lanes keep running/);
    expect(lanesAtOnceSaid({ kind: "ok", status: 200, body: { ...body, effect: "unchanged", from: null, to: 5 } }).text).toBe("The run already runs 5 lanes at once; nothing changed.");
    expect(lanesAtOnceLastText({ at: "2026-12-22T10:40:00Z", ok: true, from: 5, to: 7, said: "l" })).toMatch(/^You changed this run to 7 lanes at once at .+ \(was 5\)\.$/);
    expect(lanesAtOnceLastText({ at: "2026-12-22T10:40:00Z", ok: false, from: null, to: 7, said: "Loomwright refused (run_busy)." })).toMatch(/didn't happen: Loomwright refused \(run_busy\)\.$/);
  });
});

// 2026-12-23 (owner): the live run had 24 lanes, its 3 working ones at the bottom under 16 done and 5 abandoned.
describe("the lane list's sort and folds (2026-12-23)", () => {
  const q = { lane: "L4", tool_use_id: "toolu_4", question: "Keep it?", header: null, options: ["Keep"], asked_at: null };
  const run24 = () =>
    page({
      counts: { total: 6, running: 2, waiting: 1, done: 2, abandoned: 1, stopped: 0 },
      lanes: [
        lane({ lane: "L1", kernel_state: "done", state: "removed", pr_state: "MERGED", tell: "closed", item: ".supervisor/requirements/2026-11-13-220042-park-notices-say-why.md" }),
        lane({ lane: "L2", kernel_state: "abandoned", state: "abandoned", pr: null, pr_state: null, tell: "closed" }),
        lane({ lane: "L3", kernel_state: "running", item: ".supervisor/requirements/archive-approved/01-drain-refuses-to-heal.md" }),
        lane({ lane: "L4", kernel_state: "awaiting_input", state: "awaiting_input", questions: [q], tell: "waiting_question" }),
        lane({ lane: "L5", kernel_state: "done", state: "removed", pr_state: "MERGED", tell: "closed" }),
        lane({ lane: "L6", kernel_state: "running" }),
      ],
    });
  const order = () => screen.getAllByTestId("lanes-lane").map((b) => b.dataset.lane);
  const folded = () => screen.getAllByTestId("lanes-lane").map((b) => [b.dataset.lane, b.dataset.collapsed === "true"]);
  const open24 = async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: run24() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    await screen.findAllByTestId("lanes-lane");
    return fake;
  };

  it("sortLanes: Working first puts what waits on you, then what runs, then done, then abandoned, newest first within each", () => {
    const ids = (sort: LaneSort) => sortLanes(run24().lanes, sort).map((l) => l.lane);
    expect(ids("working")).toEqual(["L4", "L6", "L3", "L5", "L1", "L2"]);
    expect(ids("newest")).toEqual(["L6", "L5", "L4", "L3", "L2", "L1"]);
    expect(ids("oldest")).toEqual(["L1", "L2", "L3", "L4", "L5", "L6"]);
    // L10 is newer than L9 (by number, never by text).
    expect(sortLanes([lane({ lane: "L9" }), lane({ lane: "L10" })], "newest").map((l) => l.lane)).toEqual(["L10", "L9"]);
    // A stalled lane waits on the owner (Continue), so it leads.
    expect(sortLanes([lane({ lane: "L1" }), lane({ lane: "L2", kernel_state: "stopped", state: "stalled" })], "working").map((l) => l.lane)).toEqual(["L2", "L1"]);
  });

  it("the page opens on Working first, and the Sort control reorders the list", async () => {
    await open24();
    expect((screen.getByTestId("lanes-sort") as HTMLSelectElement).value).toBe("working");
    expect(order()).toEqual(["L4", "L6", "L3", "L5", "L1", "L2"]);
    fireEvent.change(screen.getByTestId("lanes-sort"), { target: { value: "oldest" } });
    expect(order()).toEqual(["L1", "L2", "L3", "L4", "L5", "L6"]);
    fireEvent.change(screen.getByTestId("lanes-sort"), { target: { value: "newest" } });
    expect(order()).toEqual(["L6", "L5", "L4", "L3", "L2", "L1"]);
  });

  it("done and abandoned lanes start folded, working and waiting ones open; each folds on its own and Expand all / Collapse all act on every lane", async () => {
    await open24();
    expect(folded()).toEqual([
      ["L4", false],
      ["L6", false],
      ["L3", false],
      ["L5", true],
      ["L1", true],
      ["L2", true],
    ]);
    // A folded lane is one row: lane, state, short title, PR. No steps, no log, no note box.
    const l1 = within(screen.getAllByTestId("lanes-lane")[4] as HTMLElement);
    expect(l1.getByTestId("lanes-title").textContent).toBe("Park notices say why");
    expect(l1.queryByTestId("lanes-progress")).toBeNull();
    // An open running lane's row carries its step and Stop.
    const l3 = within(screen.getAllByTestId("lanes-lane")[2] as HTMLElement);
    expect(within(l3.getByTestId("lanes-lane-summary")).getByTestId("lanes-row-step").textContent).toBe("● Plan");
    expect(within(l3.getByTestId("lanes-lane-summary")).getByTestId("lanes-stop-ask")).toBeTruthy();
    expect(l3.getByTestId("lanes-title").textContent).toBe("Drain refuses to heal");
    // The owner folds a running lane.
    fireEvent.click(l3.getByRole("button", { name: "Hide L3 in full" }));
    expect(folded().find(([l]) => l === "L3")?.[1]).toBe(true);
    fireEvent.click(screen.getByTestId("lanes-expand-all"));
    expect(folded().every(([, f]) => f === false)).toBe(true);
    fireEvent.click(screen.getByTestId("lanes-collapse-all"));
    expect(folded().every(([, f]) => f === true)).toBe(true);
  });

  it("the head is one line of counts, tokens and lanes at once; the pool, coordinator and merge check fold behind Run details", async () => {
    await open24();
    expect(screen.getAllByTestId("lanes-count").map((c) => c.textContent)).toEqual(["2 running", "1 waiting on you", "2 done", "1 abandoned"]);
    expect(screen.getByTestId("lanes-total-tokens").textContent).toBe("9,000 tokens");
    const details = screen.getByTestId("lanes-details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
  });

  it("what waits on you heads the page whatever the sort or folds, and Show opens that lane", async () => {
    await open24();
    const needs = screen.getByTestId("lanes-needs-you");
    expect(within(needs).getAllByTestId("lanes-needs-you-lane").map((r) => r.textContent?.replace(/Show L\d+$/, ""))).toEqual(["L4 asks you a question · A"]);
    fireEvent.click(screen.getByTestId("lanes-collapse-all"));
    fireEvent.change(screen.getByTestId("lanes-sort"), { target: { value: "oldest" } });
    expect(screen.getByTestId("lanes-needs-you")).toBeTruthy();
    fireEvent.click(within(needs).getByRole("button", { name: "Show L4" }));
    expect(folded().find(([l]) => l === "L4")?.[1]).toBe(false);
  });

  it("laneItemTitle drops the folder, date stamp or list number and the extension; compactCount shortens big counts", () => {
    expect(laneItemTitle(".supervisor/requirements/archive-approved/09-headless-runs-end-with-a-named-outcome.md")).toBe("Headless runs end with a named outcome");
    expect(laneItemTitle(".supervisor/requirements/2026-12-06-090001-review-loop-honours-the-repos-routing.md")).toBe("Review loop honours the repos routing");
    expect(laneItemTitle("plain.md")).toBe("Plain");
    expect(compactCount(101_660_119)).toBe("101.7M");
    expect(compactCount(9_000)).toBe("9,000");
    expect(compactCount(45_000)).toBe("45K");
  });
});

// Live 2026-12-25: the owner stopped L35. The question split the lane's head over three lines, the page said "the kernel
// took too long to answer" in red while the stop worked, then "stalled" with a blue Continue, in the "waiting on you" strip.
describe("a lane the owner stops", () => {
  const STOPPED = { state: "stopped", at: "2026-12-25T07:46:12Z", detail: "lane-remove: refused — L35 — metadata not pushed (local_ahead 1); its _lane-run wrapper was sent TERM and ended" } as const;
  const died = (over: Partial<LaneDetail> = {}): LaneDetail =>
    lane({ lane: "L35", kernel_state: "stopped", state: "died", reason: "process exited with no result", pr: null, pr_state: null, wave: null, ci: null, tell: "ready", continue: { state: "ready", why: null }, owner_stop: STOPPED, ...over });
  /** The page with `now()`'s lane, read again on Refresh. */
  const show = async (now: () => LaneDetail, fake = fakeBridge()) => {
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [now()] }) }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    return within(await screen.findByTestId("lanes-lane"));
  };

  it("asks in a block of its own: the head holds the same things, with Stop off, and Cancel closes it", async () => {
    const l = await show(() => lane({ lane: "L35" }));
    const head = l.getByTestId("lanes-lane-summary");
    const before = head.textContent;
    fireEvent.click(l.getByTestId("lanes-stop-ask"));
    const question = l.getByTestId("lanes-stop-question");
    expect(head.contains(question)).toBe(false);
    expect(head.textContent).toBe(before);
    expect((l.getByTestId("lanes-stop-ask") as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(question);
    fireEvent.click(l.getByTestId("lanes-stop-cancel"));
    expect(l.queryByTestId("lanes-stop-question")).toBeNull();
    expect((l.getByTestId("lanes-stop-ask") as HTMLButtonElement).disabled).toBe(false);
  });

  it("says it is stopping until the answer comes, with nothing red and no Continue, though its process is already gone", async () => {
    const fake = fakeBridge();
    let answer: (r: ApiResult<unknown>) => void = () => undefined;
    fake.route("POST /loomwright/workspaces/:id/lanes/stop", () => new Promise<ApiResult<unknown>>((r) => { answer = r; }));
    let now = lane({ lane: "L35" });
    const l = await show(() => now, fake);
    fireEvent.click(l.getByTestId("lanes-stop-ask"));
    fireEvent.click(l.getByTestId("lanes-stop-confirm"));
    expect(l.getByTestId("lanes-stopping").textContent).toBe("Stopping L35. This can take up to 3 minutes. You can leave this page.");
    expect(l.getByText("stopping")).toBeTruthy();
    now = died({ owner_stop: null });
    fireEvent.click(screen.getByTestId("lanes-read-refresh"));
    await waitFor(() => expect(l.queryByText("You can write to it once it pauses.")).toBeNull());
    expect(l.queryByTestId("lanes-stalled")).toBeNull();
    expect(l.queryByTestId("lanes-continue")).toBeNull();
    expect(l.queryByRole("alert")).toBeNull();
    expect(l.getByTestId("lanes-tell-status").textContent).toBe("It is stopping.");
    now = died();
    await act(async () => answer(ok({ ok: true, outcome: { lane: "L35", outcome: "stopped", detail: STOPPED.detail } })));
    await waitFor(() => expect(l.getByTestId("lanes-owner-stopped")).toBeTruthy());
    // One block says it, not two.
    expect(l.queryByTestId("lanes-stop-said")).toBeNull();
  });

  it("still says it is stopping when the page is opened again, from the kernel's word alone", async () => {
    const l = await show(() => died({ owner_stop: { state: "stopping", at: "2026-12-25T07:46:00Z", detail: "" } }));
    expect(l.getByTestId("lanes-stopping")).toBeTruthy();
    expect(l.getByText("stopping")).toBeTruthy();
    expect(l.queryByTestId("lanes-stalled")).toBeNull();
    expect(screen.queryByTestId("lanes-needs-you")).toBeNull();
  });

  it("says the owner stopped it, and when; Continue is not the main button, and it is not in the strip that waits on them", async () => {
    const l = await show(() => died());
    expect(l.getByText("stopped by you")).toBeTruthy();
    expect(l.queryByText("stalled")).toBeNull();
    const said = l.getByTestId("lanes-owner-stopped").textContent ?? "";
    expect(said).toMatch(/^You stopped L35 at .+\. Its work is kept\. Continue picks it up where it left off\. The run's coordinator may also start it again\./);
    // Nothing holds this one (`held` absent), so the page never promises that it stays stopped.
    expect(said).not.toMatch(/stays stopped/i);
    expect(l.getByTestId("lanes-owner-stopped-detail").textContent).toBe("Its latest notes are not saved to GitHub yet, so Loomwright kept the lane.");
    expect(l.getByTestId("lanes-continue-button").getAttribute("data-variant")).toBe("secondary");
    expect(l.queryByTestId("lanes-stop-ask")).toBeNull();
    expect(screen.queryByTestId("lanes-needs-you")).toBeNull();
  });

  it("D208: promises that it stays stopped only when it is held, and says so whatever Loomwright reads", async () => {
    for (const state of ["died", "held_for_load"]) {
      const l = await show(() => died({ state, owner_stop: { ...STOPPED, held: true } }));
      expect(l.getByText("stopped by you")).toBeTruthy();
      const said = l.getByTestId("lanes-owner-stopped").textContent ?? "";
      expect(said).toMatch(/^You stopped L35 at .+\. It stays stopped until you continue it\. Its work is kept, and Continue picks it up where it left off\./);
      expect(said).not.toMatch(/start it again/);
      cleanup();
    }
  });

  it("stays where the owner stopped it, above an older lane that works", () => {
    expect(sortLanes([lane({ lane: "L34" }), died()], "working").map((l) => l.lane)).toEqual(["L35", "L34"]);
  });

  it("a lane that ended by itself is still stalled, in the strip, with Continue as its main button", async () => {
    const l = await show(() => died({ owner_stop: null }));
    expect(l.getByText("stalled")).toBeTruthy();
    expect(l.getByTestId("lanes-continue-button").getAttribute("data-variant")).toBe("primary");
    expect(screen.getByTestId("lanes-needs-you-lane").textContent).toContain("stalled: Continue picks it up");
  });

  it("a stop that did not work says so and offers it again; no answer never reads as a failure", async () => {
    const fake = fakeBridge();
    const replies: ApiResult<unknown>[] = [ok({ ok: true, outcome: { lane: "L35", outcome: "term_sent", detail: "its _lane-run wrapper was sent TERM and still runs" } })];
    fake.route("POST /loomwright/workspaces/:id/lanes/stop", () => replies.shift() ?? timedOut());
    const l = await show(() => lane({ lane: "L35" }), fake);
    fireEvent.click(l.getByTestId("lanes-stop-ask"));
    fireEvent.click(l.getByTestId("lanes-stop-confirm"));
    await waitFor(() => expect(l.getByRole("alert").textContent).toBe("L35 is still running. It was asked to stop and has not stopped yet."));
    fireEvent.click(l.getByTestId("lanes-stop-again"));
    await waitFor(() => expect(l.getByTestId("lanes-stop-said").textContent).toContain("The kernel took too long to answer, so Studio can't tell if that worked. The state beside L35 is read again every few seconds."));
    expect(l.queryByRole("alert")).toBeNull();
  });

  it("puts a question before the lane's facts, and its long values in rows of their own", async () => {
    const l = await show(() => page().lanes[1] as LaneDetail);
    const at = (id: string): Element => l.getByTestId(id);
    expect(at("loomwright-lane-question").compareDocumentPosition(at("lanes-started")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(at("lanes-started").closest("dl")?.querySelectorAll("dt").length).toBeLessThanOrEqual(4);
    expect(at("lanes-item").closest("dl")).not.toBe(at("lanes-started").closest("dl"));
  });
});
