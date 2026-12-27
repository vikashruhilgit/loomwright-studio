// @vitest-environment jsdom
// The Parked run card (phase 8 item 23j): its fields, Resume enabled only when nothing blocks it (and the plain words
// when something does), off while the kernel is away, the POST's exact path and body, the 409 / 404 / connection
// errors in the card, and run-file text rendered inert. 27b: Retire, after one confirm, off while offline or while the
// run is live or a launch of it is queued, its POST's exact body, and a refusal in the card.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, PausedRunBlock, PausedRunRetireResponse, PausedRunView, UnclosedRunView } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { ParkedRunCard, SessionReport, UnclosedRunCard, sessionCommands, blockText, closeAgainFailure, closeRetiredRun, readPausedRuns, replyToRun, resumeFailure, resumePausedRun, retireFailure, retirePausedRun, unclosedText } from "./ParkedRunCard";

const ESC = String.fromCharCode(0x1b);
const RLO = "‮";

afterEach(() => {
  cleanup();
});

function run(overrides: Partial<PausedRunView> = {}): PausedRunView {
  return {
    agent: "mason",
    checkout: "/Users/owner/code/sandbox",
    repo: "vikashruhilgit/studio-sandbox",
    run_id: "2026-11-16-tickets",
    title: "Tickets to PRs",
    pause_reason: "trail_pr_open",
    item: null,
    pr: null,
    stranded: false,
    blocked: null,
    resume_at: null,
    ...overrides,
  };
}

const AGENT = { id: "mason", name: "Mason" };

type OnResume = (run: PausedRunView) => Promise<ApiResult<unknown>>;

function draw(view: PausedRunView, onResume = vi.fn<OnResume>(async () => ok({ queue_id: 1 })), offline = false) {
  render(
    <ul>
      <ParkedRunCard run={view} agent={AGENT} offline={offline} onResume={onResume} />
    </ul>,
  );
  return onResume;
}

function resumeButton(): HTMLButtonElement {
  return screen.getByTestId("parked-run-resume") as HTMLButtonElement;
}

describe("the card's fields", () => {
  it("shows the title, the crew member, the repo and the pause reason; no item or PR line without them", () => {
    draw(run());
    const card = screen.getByTestId("parked-run-2026-11-16-tickets");
    expect(card.textContent).toContain("Parked run");
    expect(screen.getByTestId("parked-run-title").textContent).toBe("Tickets to PRs");
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("Paused: trail_pr_open");
    expect(screen.getByTestId("parked-run-where").textContent).toBe("Mason · vikashruhilgit/studio-sandbox");
    expect(screen.queryByTestId("parked-run-item")).toBeNull();
    expect(screen.queryByTestId("parked-run-pr")).toBeNull();
    expect(screen.queryByTestId("parked-run-blocked")).toBeNull();
  });

  it("names the checkout when the repo is null, and shows the item and the PR (as text, never a link) when present", () => {
    draw(run({ repo: null, item: ".supervisor/requirements/14-retry.md", pr: "https://github.com/o/r/pull/21", pause_reason: null }));
    expect(screen.getByTestId("parked-run-where").textContent).toBe("Mason · /Users/owner/code/sandbox");
    expect(screen.getByTestId("parked-run-item").textContent).toBe("Item: .supervisor/requirements/14-retry.md");
    expect(screen.getByTestId("parked-run-pr").textContent).toBe("PR: https://github.com/o/r/pull/21");
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("Paused");
    expect(document.querySelector("a")).toBeNull();
  });

  it("badges a stranded run (23l) and says its session ended mid-item, with its item and Resume on", () => {
    draw(run({ stranded: true, pause_reason: null, item: ".supervisor/requirements/studio/ticket-a.md" }));
    const card = screen.getByTestId("parked-run-2026-11-16-tickets");
    expect(card.textContent).toContain("stranded");
    expect(card.textContent).not.toContain("paused");
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("Stopped mid-item: its session ended while the run was going");
    expect(screen.getByTestId("parked-run-item").textContent).toBe("Item: .supervisor/requirements/studio/ticket-a.md");
    expect((screen.getByTestId("parked-run-resume") as HTMLButtonElement).disabled).toBe(false);
  });

  // Seen live 2026-12-08 (automate-2026-12-08-223227): the coordinator of a parallel run ended while lane L1 waited on
  // the owner's answer, and the card called the run stranded and offered Resume. It is going: badged lanes running.
  it("badges a run with lanes in flight `lanes running`, names its lanes, and keeps Resume off", () => {
    draw(run({ stranded: false, pause_reason: null, blocked: "lanes_running", lanes: [{ lane: "L1", state: "awaiting_input" }, { lane: "L2", state: "running" }] }));
    const card = screen.getByTestId("parked-run-2026-11-16-tickets");
    expect(card.textContent).toContain("lanes running (2)");
    expect(card.textContent).not.toContain("stranded");
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("Lanes still working: L1 waiting for your answer on the Loomwright page's Queue tab, L2 running");
    expect(resumeButton().disabled).toBe(true);
    expect(screen.getByTestId("parked-run-blocked").textContent).toBe("Its lanes are still working; wait for them to finish");
  });

  it("sums up every lane in one line, the waiting count highlighted, linking to the run's lanes", () => {
    draw(
      run({
        stranded: false,
        blocked: "lanes_running",
        lanes: [{ lane: "L1", state: "awaiting_input" }, { lane: "L2", state: "running" }, { lane: "L3", state: "resuming" }],
        lane_counts: { total: 4, running: 2, waiting: 1, done: 0, abandoned: 0, stopped: 1 },
        workspace_id: 7,
      }),
    );
    const card = screen.getByTestId("parked-run-2026-11-16-tickets");
    expect(card.textContent).toContain("lanes running (3)");
    const summary = screen.getByTestId("parked-run-lanes");
    expect(summary.textContent).toBe("4 lanes: 2 running, 1 waiting on you, 0 done, 1 stopped");
    expect(summary.getAttribute("href")).toBe("#/loomwright/7/lanes?run=2026-11-16-tickets");
    expect(screen.getByTestId("parked-run-lanes-waiting").textContent).toBe("1 waiting on you");
    expect(resumeButton().disabled).toBe(true);
  });

  it("D168: counts a lane whose work finished and waits for its close-out as closing out, never stopped (the L8 case)", () => {
    draw(
      run({
        stranded: false,
        blocked: "lanes_running",
        lanes: [{ lane: "L7", state: "running" }],
        lane_counts: { total: 9, running: 1, waiting: 0, done: 6, closing: 1, abandoned: 0, stopped: 1 },
        workspace_id: 3,
      }),
    );
    expect(screen.getByTestId("parked-run-lanes").textContent).toBe("9 lanes: 1 running, 0 waiting on you, 6 done, 1 closing out, 1 stopped");
  });

  it("does not highlight 0 waiting, and is text when the checkout is no saved workspace", () => {
    draw(run({ blocked: "lanes_running", lanes: [{ lane: "L1", state: "running" }], lane_counts: { total: 1, running: 1, waiting: 0, done: 0, abandoned: 0, stopped: 0 }, workspace_id: null }));
    const summary = screen.getByTestId("parked-run-lanes");
    expect(summary.textContent).toBe("1 lane: 1 running, 0 waiting on you, 0 done");
    expect(summary.tagName).toBe("SPAN");
    expect(screen.queryByTestId("parked-run-lanes-waiting")).toBeNull();
  });

  // Live, 2026-12-10: run automate-2026-12-09-005520 (parallel 3) showed a second card for lane L2's run file, with its
  // own Resume and Retire. A lane is a row of its parent's card: lane, state, PR, and no control of its own.
  it("lists every lane as a row (lane, state, PR as text) with one Resume and one Retire for the whole run", () => {
    render(
      <ul>
        <ParkedRunCard
          run={run({
            run_id: "automate-2026-12-09-005520",
            stranded: true,
            pause_reason: null,
            lane_runs: [
              { lane: "L1", run_id: "automate-2026-12-09-005520-L1", item: "a.md", state: "running", pr: null },
              { lane: "L2", run_id: "automate-2026-12-09-005520-L2", item: "b.md", state: "awaiting_merge", pr: "https://github.com/o/r/pull/1129" },
              { lane: "L3", run_id: "automate-2026-12-09-005520-L3", item: "c.md", state: "stopped", pr: null },
            ],
          })}
          agent={AGENT}
          offline={false}
          onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))}
          onRetire={vi.fn<(r: PausedRunView) => Promise<ApiResult<unknown>>>(async () => ok({ run_id: "automate-2026-12-09-005520", items: [] }))}
        />
      </ul>,
    );
    const rows = screen.getByTestId("parked-run-lane-rows");
    expect(Array.from(rows.querySelectorAll("li")).map((li) => li.textContent)).toEqual(["L1 · running", "L2 · awaiting merge · PR: https://github.com/o/r/pull/1129", "L3 · stopped"]);
    expect(rows.querySelector("a, button")).toBeNull();
    expect(screen.getAllByTestId("parked-run-resume")).toHaveLength(1);
    expect(screen.getAllByTestId("parked-run-retire")).toHaveLength(1);
  });

  it("draws no lane rows for a run with none", () => {
    draw(run({ lane_runs: [] }));
    expect(screen.queryByTestId("parked-run-lane-rows")).toBeNull();
  });

  it("names the run by its id when its title is empty", () => {
    draw(run({ title: "  " }));
    expect(screen.getByTestId("parked-run-title").textContent).toBe("Run 2026-11-16-tickets");
    // The title already is the id: no second line repeating it.
    expect(screen.queryByTestId("parked-run-id")).toBeNull();
  });

  // 28n, seen live 2026-12-03: the owner was told to retire run 20261203-180000 and could not find it, because the
  // card named a titled run only by its title (the run file's, the same for every run of one backlog).
  it.each([false, true])("shows the run id under a titled run (stranded: %s), as inert text", (stranded) => {
    draw(run({ stranded, run_id: `2026-12-03-230008-studio-tickets${RLO}` }));
    expect(screen.getByTestId("parked-run-title").textContent).toBe("Tickets to PRs");
    expect(screen.getByTestId("parked-run-id").textContent).toBe("Run 2026-12-03-230008-studio-tickets\\u202e");
  });

  it("renders untrusted run-file text as inert text: no markup, controls and bidi escaped", () => {
    const html = '<img src=x onerror="alert(1)"><b>bold</b>';
    draw(run({ title: `${html}${ESC}[31m`, pause_reason: `<script>x()</script>${RLO}`, item: "<i>item</i>", pr: '"><a href="javascript:x">pr</a>', repo: null, checkout: "<u>/tmp</u>" }));
    const card = screen.getByTestId("parked-run-2026-11-16-tickets");
    expect(card.querySelector("img, b, script, i, a, u")).toBeNull();
    expect(screen.getByTestId("parked-run-title").textContent).toBe(`${html}\\x1b[31m`);
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("Paused: <script>x()</script>\\u202e");
    expect(screen.getByTestId("parked-run-item").textContent).toBe("Item: <i>item</i>");
    expect(screen.getByTestId("parked-run-pr").textContent).toBe('PR: "><a href="javascript:x">pr</a>');
    expect(screen.getByTestId("parked-run-where").textContent).toBe("Mason · <u>/tmp</u>");
  });
});

describe("Resume", () => {
  it("is enabled when nothing blocks it, and sends the run once", async () => {
    const onResume = draw(run());
    expect(resumeButton().disabled).toBe(false);
    expect(resumeButton().textContent).toBe("Resume");
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onResume.mock.calls[0]?.[0]).toMatchObject({ agent: "mason", checkout: "/Users/owner/code/sandbox", run_id: "2026-11-16-tickets" });
    expect(screen.queryByTestId("parked-run-error")).toBeNull();
  });

  // One row per `PausedRunBlock`: the `satisfies` fails `npm run typecheck` when a block has no row.
  const BLOCK_ROWS = {
    discard_running: "A discard in this workspace is already running",
    retire_running: "A retire in this workspace is still closing its run",
    lanes_running: "Its lanes are still working; wait for them to finish",
    run_live: "A run is going in this workspace",
    no_kernel_run: "Studio didn't start this run",
    resume_queued: "Resume queued",
    continuation_queued: "Your reply or decision is queued; the run carries on from it next",
    playbook_not_live: "Its playbook isn't live",
    manager_not_assigned: "Its project no longer has this Manager",
    agent_not_active: "Its crew member is off",
    kill_switch_engaged: "Studio is stopped",
    lock_settling: "Waiting for the stopped run's lock to clear",
  } satisfies Record<PausedRunBlock, string>;
  const BLOCKS = Object.entries(BLOCK_ROWS) as [PausedRunBlock, string][];

  it("waiting on a stopped holder's run lock (D46), says when Resume opens, in local time", () => {
    const at = new Date(2026, 10, 17, 21, 17, 3);
    draw(run({ stranded: true, blocked: "lock_settling", resume_at: at.toISOString() }));
    expect(resumeButton().disabled).toBe(true);
    expect(screen.getByTestId("parked-run-blocked").textContent).toBe("Can resume at 21:17");
  });

  it.each(BLOCKS)("is disabled when blocked by %s, and says why in plain words", async (block, words) => {
    const onResume = draw(run({ blocked: block }));
    expect(resumeButton().disabled).toBe(true);
    expect(screen.getByTestId("parked-run-blocked").textContent).toBe(words);
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(onResume).not.toHaveBeenCalled();
  });

  it("is off while the kernel is away: marked disabled, and a click sends nothing", async () => {
    const onResume = draw(run(), undefined, true);
    expect(resumeButton().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(onResume).not.toHaveBeenCalled();
  });

  it("shows a 409 in the card in plain words", async () => {
    draw(run(), vi.fn<OnResume>(async () => ({ ok: false, status: 409, body: { error: "run_live" } })));
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(screen.getByTestId("parked-run-error").textContent).toBe("Couldn't resume: A run is going in this workspace.");
  });

  it("says a 409 discard_running in the Discard's own words, never the raw code", async () => {
    draw(run(), vi.fn<OnResume>(async () => ({ ok: false, status: 409, body: { error: "discard_running" } })));
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(screen.getByTestId("parked-run-error").textContent).toBe("Couldn't resume: A discard in this workspace is already running.");
  });

  it("shows a 404 and a connection failure in the card", async () => {
    draw(run(), vi.fn<OnResume>(async () => ({ ok: false, status: 404, body: { error: "not_found", message: "no paused run" } })));
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(screen.getByTestId("parked-run-error").textContent).toBe("Couldn't resume: this run is no longer paused here.");
    cleanup();
    draw(run(), vi.fn<OnResume>(async () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } })));
    await act(async () => {
      fireEvent.click(resumeButton());
    });
    expect(screen.getByTestId("parked-run-error").textContent).toBe("The kernel took too long to answer, so Studio can't tell if that worked. Look at where the run stands before you try again.");
  });
});

describe("the words", () => {
  it("escapes a block word it does not know, and a refusal's code and message", () => {
    expect(blockText(`new_word${ESC}`)).toBe("new_word\\x1b");
    expect(blockText("constructor")).toBe("constructor");
    expect(resumeFailure({ ok: false, status: 400, body: { error: "invalid_body", message: `bad${ESC}` } }).text).toBe("bad\\x1b. Nothing was resumed.");
  });
});

describe("the calls", () => {
  it("POSTs to the run's resume path with the body exactly {agent, checkout}", async () => {
    const fake = fakeBridge();
    fake.route("POST /automate/paused-runs/:run_id/resume", (req) => ok({ queue_id: 7, run_id: req.params?.run_id, agent: "mason", checkout: "/x" }));
    const result = await resumePausedRun(fake.bridge, run());
    expect(result.ok).toBe(true);
    const sent = fake.requestsTo("POST /automate/paused-runs/:run_id/resume").map((r) => r.req);
    expect(sent).toEqual([
      { method: "POST", path: "/automate/paused-runs/:run_id/resume", params: { run_id: "2026-11-16-tickets" }, body: { agent: "mason", checkout: "/Users/owner/code/sandbox" } },
    ]);
    expect(Object.keys(sent[0]?.body as object)).toEqual(["agent", "checkout"]);
  });

  it("reads the paused runs, and treats a body that is not the response (or a throw) as a failed read", async () => {
    const fake = fakeBridge();
    fake.route("GET /automate/paused-runs", () => ok({ runs: [run()], unreadable: [] }));
    const read = await readPausedRuns(fake.bridge);
    expect(read.ok && read.body.runs.length).toBe(1);
    fake.route("GET /automate/paused-runs", () => ok({ nope: true }));
    expect(await readPausedRuns(fake.bridge)).toEqual({ ok: false, status: 200, body: { error: "invalid_response" } });
    fake.route("GET /automate/paused-runs", () => {
      throw new Error("boom");
    });
    expect((await readPausedRuns(fake.bridge)).status).toBe(0);
  });
});

describe("reply to the run's last message", () => {
  type OnReply = (run: PausedRunView, text: string) => Promise<ApiResult<unknown>>;
  const ASKED = { id: 235, status: "completed", message: "PR #19 was closed.\nRedo it, reopen it, or drop the item?" };

  function drawWithReply(view: PausedRunView, onReply = vi.fn<OnReply>(async () => ok({ queue_id: 9, session: 235 })), offline = false) {
    render(
      <ul>
        <ParkedRunCard run={view} agent={AGENT} offline={offline} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} onReply={onReply} />
      </ul>,
    );
    return onReply;
  }

  it("shows the run's last message with its line breaks, as inert text", () => {
    drawWithReply(run({ stranded: true, last_session: { ...ASKED, message: `<b>x</b>${ESC}\nline two` } }));
    const text = screen.getByTestId("parked-run-last-text");
    expect(text.textContent).toBe("<b>x</b>\\x1b\nline two");
    expect(text.querySelector("b")).toBeNull();
    expect(screen.getByTestId("parked-run-last").textContent).toContain("Session #235's report, in its own words (Studio hasn't checked it)");
  });

  it("sends the trimmed reply once, clears the box, and says the run carries on", async () => {
    const onReply = drawWithReply(run({ stranded: true, last_session: ASKED }));
    const box = screen.getByTestId("parked-run-reply-text") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "  Redo it.  " } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-reply-send"));
    });
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply.mock.calls[0]?.[1]).toBe("Redo it.");
    expect(box.value).toBe("");
    expect(screen.getByTestId("parked-run-reply-note").textContent).toContain("carries on");
  });

  it("offers no reply box without a kernel session, while one is live, or when a block other than a settling lock applies", () => {
    for (const view of [run({ last_session: null }), run({ last_session: { ...ASKED, status: "running" } }), run({ last_session: ASKED, blocked: "run_live" }), run({ last_session: ASKED, blocked: "continuation_queued" }), run()]) {
      drawWithReply(view);
      expect(screen.queryByTestId("parked-run-reply")).toBeNull();
      cleanup();
    }
    drawWithReply(run({ last_session: ASKED, blocked: "lock_settling" }));
    expect(screen.getByTestId("parked-run-reply")).toBeTruthy();
  });

  // Live, 2026-12-09 08:50 IST: a parallel run's coordinator (session 368) ended its turn asking how to handle a stalled
  // lane; its lanes kept the run `lanes_running`, so the card offered nowhere to answer.
  it("offers the coordinator a reply while the run's own lanes work (reply_blocked null), saying where it goes", async () => {
    const lanes = run({ blocked: "lanes_running", reply_blocked: null, lanes: [{ lane: "L2", state: "running" }], last_session: { id: 368, status: "completed", message: "L2 stalled. Relaunch it?" } });
    const onReply = drawWithReply(lanes);
    expect(resumeButton().disabled).toBe(true);
    expect(screen.getByTestId("parked-run-reply").textContent).toContain("Reply to the run's coordinator");
    // S9 (2026-12-09): a reply reaches the coordinator, not a lane; a lane is told from the Lanes tab (Loomwright 18.13.0's owner note).
    expect(screen.getByTestId("parked-run-reply-lanes").textContent).toBe("Its lanes keep working. Your reply goes to the session that runs them, which carries on from it.");
    const limit = screen.getByTestId("parked-run-reply-lane-limit");
    expect(limit.getAttribute("role")).toBe("status");
    expect(limit.getAttribute("data-tone")).toBe("attention");
    expect(limit.textContent).toBe("Not delivered to lanes: this reply goes to the run's coordinator, not to a lane. To steer a lane, use Tell this lane on the Lanes tab, or answer its own question there.");
    fireEvent.change(screen.getByTestId("parked-run-reply-text"), { target: { value: "Relaunch L2." } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-reply-send"));
    });
    expect(onReply.mock.calls[0]?.[1]).toBe("Relaunch L2.");
    // S9: what was sent says where it went, as a visible status: the coordinator, not a lane.
    const sent = screen.getByTestId("parked-run-reply-note");
    expect(sent.getAttribute("data-tone")).toBe("attention");
    expect(sent.textContent).toBe("Sent to the coordinator. Not delivered to any lane: the coordinator can't pass it on.");
  });

  it("follows the kernel's reply_blocked over blocked: a held lock or live session (run_live) offers no reply", () => {
    for (const block of ["run_live", "continuation_queued", "lanes_running"] as const) {
      drawWithReply(run({ blocked: null, reply_blocked: block, last_session: ASKED }));
      expect(screen.queryByTestId("parked-run-reply"), block).toBeNull();
      cleanup();
    }
  });

  it("shows a refusal in plain words and keeps the draft", async () => {
    const onReply = vi.fn<OnReply>(async () => ({ ok: false, status: 409, body: { error: "no_run_session" } }));
    drawWithReply(run({ last_session: ASKED }), onReply);
    const box = screen.getByTestId("parked-run-reply-text") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Redo it." } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-reply-send"));
    });
    expect(screen.getByTestId("parked-run-reply-note").textContent).toContain("no session for this run");
    expect(box.value).toBe("Redo it.");
  });

  it("says a 409 discard_running in the Discard's own words and keeps the draft", async () => {
    const onReply = vi.fn<OnReply>(async () => ({ ok: false, status: 409, body: { error: "discard_running" } }));
    drawWithReply(run({ last_session: ASKED }), onReply);
    const box = screen.getByTestId("parked-run-reply-text") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Redo it." } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-reply-send"));
    });
    expect(screen.getByTestId("parked-run-reply-note").textContent).toBe("Couldn't send: A discard in this workspace is already running.");
    expect(box.value).toBe("Redo it.");
  });

  it("POSTs to the run's reply path with the body exactly {agent, checkout, text}", async () => {
    const fake = fakeBridge();
    fake.route("POST /automate/paused-runs/:run_id/reply", () => ok({ queue_id: 9, session: 235, run_id: "2026-11-16-tickets", agent: "mason", checkout: "/x" }));
    expect((await replyToRun(fake.bridge, run(), "Redo it.")).ok).toBe(true);
    const sent = fake.requestsTo("POST /automate/paused-runs/:run_id/reply").map((r) => r.req);
    expect(sent).toEqual([
      { method: "POST", path: "/automate/paused-runs/:run_id/reply", params: { run_id: "2026-11-16-tickets" }, body: { agent: "mason", checkout: "/Users/owner/code/sandbox", text: "Redo it." } },
    ]);
  });
});

describe("Retire (27b)", () => {
  type OnRetire = (run: PausedRunView) => Promise<ApiResult<unknown>>;

  function drawWithRetire(view: PausedRunView, onRetire = vi.fn<OnRetire>(async () => ok({ run_id: view.run_id, items: [] })), offline = false) {
    render(
      <ul>
        <ParkedRunCard run={view} agent={AGENT} offline={offline} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} onRetire={onRetire} />
      </ul>,
    );
    return onRetire;
  }
  const retireButton = (): HTMLButtonElement => screen.getByTestId("parked-run-retire") as HTMLButtonElement;

  it("is not drawn without onRetire", () => {
    draw(run());
    expect(screen.queryByTestId("parked-run-retire")).toBeNull();
  });

  it("asks once, then sends the run; Keep it sends nothing", async () => {
    const onRetire = drawWithRetire(run());
    expect(retireButton().disabled).toBe(false);
    fireEvent.click(retireButton());
    expect(screen.getByTestId("parked-run-retire-confirm").textContent).toContain("never hands its unfinished items to a later run");
    expect(onRetire).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("parked-run-retire-cancel"));
    expect(screen.queryByTestId("parked-run-retire-confirm")).toBeNull();
    expect(onRetire).not.toHaveBeenCalled();
    fireEvent.click(retireButton());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    expect(onRetire).toHaveBeenCalledTimes(1);
    expect(onRetire.mock.calls[0]?.[0]).toMatchObject({ agent: "mason", checkout: "/Users/owner/code/sandbox", run_id: "2026-11-16-tickets" });
    expect(screen.queryByTestId("parked-run-retire-error")).toBeNull();
  });

  it.each(["lanes_running", "run_live", "resume_queued", "continuation_queued", "discard_running", "retire_running"] as const)("Retire disabled while the run is %s", (block) => {
    const onRetire = drawWithRetire(run({ blocked: block }));
    expect(retireButton().disabled).toBe(true);
    fireEvent.click(retireButton());
    expect(screen.queryByTestId("parked-run-retire-confirm")).toBeNull();
    expect(onRetire).not.toHaveBeenCalled();
  });

  it("Retire disabled while offline", () => {
    const onRetire = drawWithRetire(run(), undefined, true);
    expect(retireButton().disabled).toBe(true);
    fireEvent.click(retireButton());
    expect(onRetire).not.toHaveBeenCalled();
  });

  it.each(["no_kernel_run", "playbook_not_live", "agent_not_active", "kill_switch_engaged", "lock_settling"] as const)("stays on while only Resume is blocked (%s)", (block) => {
    drawWithRetire(run({ blocked: block }));
    expect(retireButton().disabled).toBe(false);
    expect(resumeButton().disabled).toBe(true);
  });

  it("shows a refusal in the card in plain words, and a connection failure", async () => {
    drawWithRetire(run(), vi.fn<OnRetire>(async () => ({ ok: false, status: 409, body: { error: "run_live" } })));
    fireEvent.click(retireButton());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    expect(screen.getByTestId("parked-run-retire-error").textContent).toBe("Couldn't retire: A run is going in this workspace.");
    expect(retireButton()).toBeTruthy();
    cleanup();
    drawWithRetire(run(), vi.fn<OnRetire>(async () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } })));
    fireEvent.click(retireButton());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    expect(screen.getByTestId("parked-run-retire-error").textContent).toBe("The kernel took too long to answer, so Studio can't tell if that worked. Look at where the run stands before you try again.");
  });

  it("never drops focus: the confirm takes it, Keep it and a refusal hand it back to Retire", async () => {
    drawWithRetire(run(), vi.fn<OnRetire>(async () => ({ ok: false, status: 409, body: { error: "approval_pending" } })));
    retireButton().focus();
    fireEvent.click(retireButton());
    expect(document.activeElement).toBe(screen.getByTestId("parked-run-retire-confirm-yes"));
    fireEvent.click(screen.getByTestId("parked-run-retire-cancel"));
    expect(document.activeElement).toBe(retireButton());
    fireEvent.click(retireButton());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    expect(screen.getByTestId("parked-run-retire-error").textContent).toBe("Couldn't retire: A held call of its run is waiting for your decision in Approvals.");
    expect(document.activeElement).toBe(retireButton());
  });

  it("leaves focus where the owner moved it when the confirm closes", async () => {
    let finish: (r: ApiResult<unknown>) => void = () => undefined;
    const onRetire = vi.fn<OnRetire>(() => new Promise((resolve) => (finish = resolve)));
    render(
      <>
        <button type="button" data-testid="elsewhere">
          Elsewhere
        </button>
        <ul>
          <ParkedRunCard run={run()} agent={AGENT} offline={false} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} onRetire={onRetire} />
        </ul>
      </>,
    );
    fireEvent.click(retireButton());
    fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    const elsewhere = screen.getByTestId("elsewhere");
    elsewhere.focus();
    await act(async () => {
      finish(ok({ run_id: "x", items: [] }));
    });
    expect(document.activeElement).toBe(elsewhere);
  });

  it("reports its key when it leaves the board holding focus (a retired run's card goes), and not otherwise", () => {
    const onFocusLost = vi.fn<(key: string) => void>();
    const card = (shown: boolean) => (
      <ul>{shown ? <ParkedRunCard run={run()} agent={AGENT} offline={false} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} onRetire={vi.fn<OnRetire>()} onFocusLost={onFocusLost} /> : null}</ul>
    );
    const { rerender } = render(card(true));
    rerender(card(false));
    expect(onFocusLost).not.toHaveBeenCalled();
    rerender(card(true));
    retireButton().focus();
    rerender(card(false));
    expect(onFocusLost).toHaveBeenCalledTimes(1);
    expect(onFocusLost).toHaveBeenCalledWith("paused:mason:/Users/owner/code/sandbox:2026-11-16-tickets");
  });

  it("words a 404 and an unknown refusal, escaped", () => {
    expect(retireFailure({ ok: false, status: 404, body: { error: "not_found" } }).text).toBe("Couldn't retire: this run is no longer listed here.");
    expect(retireFailure({ ok: false, status: 409, body: { error: `run_file_unreadable${ESC}` } }).text).toBe("Couldn't retire: run_file_unreadable\\x1b.");
    expect(retireFailure({ ok: false, status: 400, body: { error: "invalid_body", message: "the body is {agent, checkout}" } }).text).toBe("the body is {agent, checkout}. Nothing was retired.");
  });

  it("Retire posts exactly {agent, checkout} to the run's retire path", async () => {
    const fake = fakeBridge();
    fake.route("POST /automate/paused-runs/:run_id/retire", (req) => ok({ run_id: req.params?.run_id, agent: "mason", checkout: "/x", items: [] }));
    expect((await retirePausedRun(fake.bridge, run())).ok).toBe(true);
    const sent = fake.requestsTo("POST /automate/paused-runs/:run_id/retire").map((r) => r.req);
    expect(sent).toEqual([
      { method: "POST", path: "/automate/paused-runs/:run_id/retire", params: { run_id: "2026-11-16-tickets" }, body: { agent: "mason", checkout: "/Users/owner/code/sandbox" } },
    ]);
    expect(Object.keys(sent[0]?.body as object)).toEqual(["agent", "checkout"]);
  });
});

describe("a retired run Loomwright did not close", () => {
  const unclosed = (o: Partial<UnclosedRunView> = {}): UnclosedRunView => ({
    agent: "mason",
    checkout: "/Users/owner/code/sandbox",
    run_id: "automate-2026-12-08-223227",
    title: "All open items",
    outcome: "failed",
    reason: "run_file_not_done: Loomwright answered done but the run file does not read ## Status: done",
    pause_reason: null,
    ...o,
  });
  const answer = (closed: boolean, note: string | null = null): PausedRunRetireResponse => ({
    run_id: "automate-2026-12-08-223227",
    agent: "mason",
    checkout: "/x",
    items: [],
    loomwright: { abandoned: [], close: { outcome: closed ? "done" : "failed" } },
    loomwright_closed: closed,
    note,
  });

  it("says why, in plain words, with script text escaped", () => {
    expect(unclosedText(unclosed())).toBe("Closing it for Loomwright failed: run_file_not_done: Loomwright answered done but the run file does not read ## Status: done");
    expect(unclosedText(unclosed({ outcome: "parked", reason: null, pause_reason: "lanes_waiting" }))).toBe("Loomwright paused it instead of closing it: lanes_waiting");
    expect(unclosedText(unclosed({ outcome: "unsupported", reason: `x${ESC}` }))).toBe("Studio couldn't ask Loomwright to close it: x\\x1b");
  });

  it("Try closing again posts exactly {agent, checkout} to the run's close path", async () => {
    const fake = fakeBridge();
    fake.route("POST /automate/paused-runs/:run_id/close", () => ok(answer(true)));
    expect((await closeRetiredRun(fake.bridge, unclosed())).ok).toBe(true);
    expect(fake.requestsTo("POST /automate/paused-runs/:run_id/close").map((r) => r.req)).toEqual([
      { method: "POST", path: "/automate/paused-runs/:run_id/close", params: { run_id: "automate-2026-12-08-223227" }, body: { agent: "mason", checkout: "/Users/owner/code/sandbox" } },
    ]);
  });

  it("the card shows the run and why, and its button runs the close; a close that still fails shows the kernel's note", async () => {
    const onCloseAgain = vi.fn(async (): Promise<ApiResult<PausedRunRetireResponse>> => ok(answer(false, "Studio retired the run, but closing it for Loomwright failed (x).")));
    render(<ul><UnclosedRunCard run={unclosed()} offline={false} onCloseAgain={onCloseAgain} /></ul>);
    expect(screen.getByTestId("unclosed-run-title").textContent).toBe("All open items");
    expect(screen.getByTestId("unclosed-run-reason").textContent).toContain("You retired it, but Loomwright still has it open.");
    await act(async () => {
      fireEvent.click(screen.getByTestId("unclosed-run-close"));
    });
    expect(onCloseAgain).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("unclosed-run-note").textContent).toBe("Studio retired the run, but closing it for Loomwright failed (x).");
  });

  it("offline, the button runs nothing; a refusal is worded in the card", async () => {
    const onCloseAgain = vi.fn(async (): Promise<ApiResult<PausedRunRetireResponse>> => ({ ok: false, status: 409, body: { error: "run_live" } }));
    const { rerender } = render(<ul><UnclosedRunCard run={unclosed()} offline={true} onCloseAgain={onCloseAgain} /></ul>);
    await act(async () => {
      fireEvent.click(screen.getByTestId("unclosed-run-close"));
    });
    expect(onCloseAgain).not.toHaveBeenCalled();
    rerender(<ul><UnclosedRunCard run={unclosed()} offline={false} onCloseAgain={onCloseAgain} /></ul>);
    await act(async () => {
      fireEvent.click(screen.getByTestId("unclosed-run-close"));
    });
    expect(screen.getByTestId("unclosed-run-note").textContent).toMatch(/^Couldn't try again now: /);
    expect(closeAgainFailure({ ok: false, status: 404, body: { error: "not_found" } }).text).toBe("This run isn't listed as unfinished any more.");
  });
});

// D97, live 2026-12-15 (`automate-2026-12-09-005520`): lanes parked at `awaiting_merge` read "stranded", and session
// 602's last words, a command for the owner to type among them, read as the run's state.
describe("a parallel run whose lanes are parked (D97)", () => {
  const RUN_ID = "automate-2026-12-09-005520";
  const parked = (over: Partial<PausedRunView> = {}): PausedRunView =>
    run({
      run_id: RUN_ID,
      title: `${RUN_ID} — all open backlog items (parallel 3)`,
      pause_reason: null,
      lanes: [],
      lane_counts: { total: 18, running: 0, waiting: 0, done: 15, abandoned: 1, stopped: 2 },
      lane_runs: [
        { lane: "L16", run_id: `${RUN_ID}-L16`, item: "l16.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1193" },
        { lane: "L17", run_id: `${RUN_ID}-L17`, item: "l17.md", state: "awaiting_merge", pr: "https://github.com/vikashruhilgit/loomwright/pull/1195" },
      ],
      parked_lanes: [
        { lane: "L16", state: "awaiting_merge" },
        { lane: "L17", state: "awaiting_merge" },
      ],
      last_session: { id: 602, status: "completed", message: `The wave PR is yours to merge. After you merge it, run \`/automate --resume ${RUN_ID}\` to close the wave out.` },
      reply_blocked: null,
      ...over,
    });

  it("badges it lanes parked, never stranded, keeps Resume on, and frames the reply for its coordinator", () => {
    render(
      <ul>
        <ParkedRunCard run={parked()} agent={AGENT} offline={false} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} onReply={async () => ok({ queue_id: 2 })} />
      </ul>,
    );
    const card = screen.getByTestId(`parked-run-${RUN_ID}`);
    expect(card.textContent).toContain("lanes parked (2)");
    expect(card.textContent).not.toContain("stranded");
    expect(screen.getByTestId("parked-run-reason").textContent).toBe("18 lanes: 0 running, 0 waiting on you, 15 done, 2 stopped, 1 abandoned");
    expect(resumeButton().disabled).toBe(false);
    expect(screen.getByTestId("parked-run-reply").textContent).toContain("Reply to the run's coordinator");
    expect(screen.getByTestId("parked-run-reply-lanes").textContent).toBe("Its lanes are parked, waiting for it. Your reply goes to the session that runs them, which carries on from it.");
    expect(screen.getByTestId("parked-run-lane-L16").textContent).toBe("L16 · awaiting merge · PR: https://github.com/vikashruhilgit/loomwright/pull/1193");
  });

  it("labels the session's last words its own report, and turns its resume command into Resume", () => {
    render(
      <ul>
        <ParkedRunCard run={parked()} agent={AGENT} offline={false} onResume={vi.fn<OnResume>(async () => ok({ queue_id: 1 }))} />
      </ul>,
    );
    expect(screen.getByTestId("parked-run-last").textContent).toContain("Session #602's report, in its own words (Studio hasn't checked it)");
    expect(screen.getByTestId("session-report-command").textContent).toBe(`It asks you to run /automate --resume ${RUN_ID}. You don't type commands in Studio: Resume does exactly that.`);
  });

  it("says why Resume is off when the command's Resume is blocked", () => {
    render(<SessionReport run={parked({ blocked: "resume_queued" })} message={parked().last_session?.message ?? ""} testId="x" />);
    expect(screen.getByTestId("session-report-command").textContent).toBe(`It asks you to run /automate --resume ${RUN_ID}. You don't type commands in Studio: Resume does exactly that. Resume is off now: Resume queued.`);
  });

  it("names any other command as one Studio has no button for, and points to the reply", () => {
    render(<SessionReport run={parked()} message={"Run `/loomwright:janitor --apply` and then `/automate --resume automate-2026-01-01-000000`. Paths like /Users/owner/x.md are not commands."} testId="x" />);
    expect(screen.getAllByTestId("session-report-command").map((n) => n.textContent)).toEqual([
      "It asks you to run /loomwright:janitor --apply. Studio has no button for that and you don't type commands here: reply to the run to have it do this.",
      "It asks you to run /automate --resume automate-2026-01-01-000000. Studio has no button for that and you don't type commands here: reply to the run to have it do this.",
    ]);
  });

  it("finds each command once, its namespaced resume form included, and none in plain text", () => {
    expect(sessionCommands(`Run /loomwright:automate --resume ${RUN_ID} now; again: /loomwright:automate --resume ${RUN_ID}`, RUN_ID)).toEqual([{ command: `/loomwright:automate --resume ${RUN_ID}`, resume: true }]);
    expect(sessionCommands("No command here, only a/b and https://x.y/z and 1/2.", RUN_ID)).toEqual([]);
  });
});
