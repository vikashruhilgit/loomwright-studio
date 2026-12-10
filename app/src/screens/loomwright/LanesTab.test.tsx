// @vitest-environment jsdom
// The Lanes page: one block per lane of a parallel run (state, step strip, times, tokens, wave, branch, PR, CI, recent
// progress), its question answered through the Queue tab's own answer route, Stop asked first and sent through the
// owner's one-lane stop route, and with no run picked the runs to pick from.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneDetail, LanePageView, LoomwrightWorkspaceResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { ApiResult } from "../../api/contract";
import { LanesTab, clockText, laneElapsed, staleLanesText, waveText } from "./LanesTab";
import { refused } from "./test-fixtures";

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
    const l1 = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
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
    const blocks = await screen.findAllByTestId("lanes-lane");
    expect(blocks.map((b) => [b.getAttribute("data-lane"), b.getAttribute("data-state")])).toEqual([["L1", "running"], ["L2", "awaiting_input"], ["L3", "done"]]);
    expect(screen.getByTestId("lanes-summary").textContent).toBe("3 lanes: 1 running, 1 waiting on you, 1 done.");
    const l1 = within(blocks[0] as HTMLElement);
    expect(l1.getAllByTestId("lanes-step").map((s) => [s.textContent, s.getAttribute("data-state")])).toEqual([
      ["✓ Pick (done)", "done"],
      ["● Plan (active)", "active"],
      ["○ Build (pending)", "pending"],
    ]);
    expect(l1.getByTestId("lanes-tokens").textContent).toBe("1,500 tokens");
    expect(l1.getByTestId("lanes-wave").textContent).toBe("Wave 1 (open) PR #40");
    expect(l1.getByTestId("lanes-branch").textContent).toBe("lw/item-a");
    expect(within(l1.getByTestId("lanes-pr")).getByRole("link").getAttribute("href")).toBe("https://github.com/o/r/pull/41");
    expect(l1.getByTestId("lanes-ci").textContent).toBe("running");
    expect(l1.getByTestId("lanes-progress").textContent).toMatch(/Reading the requirement\..*Bash Check the tree/);
    const l2 = within(blocks[1] as HTMLElement);
    expect(l2.getByTestId("lanes-wave").textContent).toBe("Wave 2, being worked now");
    expect(l2.getByTestId("lanes-ci").textContent).toBe("— (waiting for a CI slot, position 2)");
    expect(l2.getByTestId("lanes-steps-none")).toBeTruthy();
    // A done lane has no Stop.
    expect(within(blocks[2] as HTMLElement).queryByTestId("lanes-stop")).toBeNull();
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
      scope: { gate: "AUT-OVERLAP" as const, waits_for: null, after: ["L1"], check: ["shares app/x.ts with L1"] },
    };
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page({ lanes: [lane(), lane({ lane: "L2", kernel_state: "stopped", questions: [held] })] }) }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L2", tool_use_id: "scope_hold", label: "Serialize", after: "L1" });
      return ok({ ok: true, line: "L2 waits for L1.", status: "held" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const row = await screen.findByTestId("loomwright-lane-scope-hold");
    expect(within(row).getByTestId("loomwright-lane-scope-check").textContent).toBe("shares app/x.ts with L1");
    fireEvent.click(within(row).getByText("Serialize after L1"));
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
    const l1 = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(l1.getByTestId("lanes-stop-ask"));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/stop")).toHaveLength(0);
    fireEvent.click(l1.getByTestId("lanes-stop-confirm"));
    await waitFor(() => expect(l1.getByTestId("lanes-stop-said").textContent).toMatch(/L1: it stopped; Loomwright kept its work/));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/stop")).toHaveLength(1);
  });

  it("shows a refused stop and an unknown run in the kernel's words", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => refused(404, "not_found", "no kernel-started parallel run x in this workspace"));
    render(<LanesTab {...props(fake.bridge, { run: "x" })} />);
    await waitFor(() => expect(screen.getByTestId("lanes-state").textContent).toBe("no kernel-started parallel run x in this workspace"));
    cleanup();
    const fake2 = fakeBridge();
    fake2.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    fake2.route("POST /loomwright/workspaces/:id/lanes/stop", () => refused(409, "lane_not_live", "L1 is already removed"));
    render(<LanesTab {...props(fake2.bridge, { run: RUN })} />);
    const l1 = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    fireEvent.click(l1.getByTestId("lanes-stop-ask"));
    fireEvent.click(l1.getByTestId("lanes-stop-confirm"));
    await waitFor(() => expect(l1.getByRole("alert").textContent).toBe("L1 is already removed"));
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

  it("words elapsed time and the wave", () => {
    const now = Date.parse("2026-12-08T17:15:30Z");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: null, kernel_state: "running" }, now)).toBe("10m 30s");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: "2026-12-08T19:05:00Z", kernel_state: "done" }, now)).toBe("2h 00m");
    expect(laneElapsed({ started_at: "2026-12-08T17:05:00Z", ended_at: null, kernel_state: "stopped" }, now)).toBe("—");
    expect(laneElapsed({ started_at: null, ended_at: null, kernel_state: "running" }, now)).toBe("—");
    expect(waveText(null)).toBeNull();
    expect(waveText({ wave: null, state: "merged", pr: null, branch: null })).toBe("A wave (merged)");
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
    expect(within(block).queryByTestId("lanes-stop")).toBeNull();
  });

  it("words a stale read: too slow, unreachable, or the kernel's refusal", () => {
    expect(staleLanesText({ kind: "unreachable", message: "the kernel took too long to answer", timedOut: true }, "08:41:02")).toBe("The lanes took too long to read; showing the read from 08:41:02. Reading again.");
    expect(staleLanesText({ kind: "unreachable", message: "the kernel could not be reached" }, "08:41:02")).toBe("The lanes can't be read again: the kernel could not be reached. Showing the read from 08:41:02.");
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
describe("Tell this lane", () => {
  /** A page with L4 parked and its tell state `tell`. */
  const parked = (tell: LaneDetail["tell"]): LanePageView => page({ lanes: [lane({ lane: "L4", kernel_state: "stopped", state: "parked", tell })] });

  it("a lane that can't be told now has a disabled box with the reason as a status; a done lane has none", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: page() }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const blocks = await screen.findAllByTestId("lanes-lane");
    const expected = ["The lane is working; it can be told once it parks.", "The lane is waiting on its own question: answer it, and add your note to the answer."];
    blocks.slice(0, 2).forEach((b, i) => {
      const l = within(b);
      expect((l.getByLabelText("Tell this lane") as HTMLTextAreaElement).disabled).toBe(true);
      expect((l.getByTestId("lanes-tell-send") as HTMLButtonElement).disabled).toBe(true);
      const status = l.getByTestId("lanes-tell-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.getAttribute("data-tone")).toBe("attention");
      expect(status.textContent).toBe(expected[i]);
    });
    expect(within(blocks[2] as HTMLElement).queryByTestId("lanes-tell")).toBeNull();
  });

  it("an install without the note path: disabled, saying it needs Loomwright 18.13.0 or later", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("needs_loomwright") }));
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
    expect((l.getByLabelText("Tell this lane") as HTMLTextAreaElement).disabled).toBe(true);
    expect(l.getByTestId("lanes-tell-status").textContent).toBe("Can't be sent: telling a lane something needs Loomwright 18.13.0 or later. Update Loomwright, then send it.");
  });

  it("a parked lane on a capable install: sends the note through the kernel and shows Loomwright's NOTE_QUEUED", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes/:run_id", () => ok({ workspace_id: 5, run: parked("ready") }));
    const note = "Re-check PR #1130 at its head; don't push.";
    fake.route("POST /loomwright/workspaces/:id/lanes/tell", (req) => {
      expect(req.body).toEqual({ parent_run_id: RUN, lane: "L4", note });
      return ok({ ok: true, note_id: "note-20261210T030559Z-0bd58d72", line: "lane-launch: NOTE_QUEUED — L4 — note-20261210T030559Z-0bd58d72 — queued" });
    });
    render(<LanesTab {...props(fake.bridge, { run: RUN })} />);
    const l = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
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
    const l = within((await screen.findAllByTestId("lanes-lane"))[0] as HTMLElement);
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
