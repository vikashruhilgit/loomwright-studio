// @vitest-environment jsdom
// lq8 (D60): a Start's optional Loomwright flags (empty is Loomwright's default; the same bounds the kernel checks),
// and a parallel run's lanes on the Queue tab: state, tokens, a lane not on the API key, the last stop, and each lane
// question answered with one of its own options through the owner's route.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LaneQuestion, LaneRunView, LoomwrightBacklogPlan } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { LaneRuns, tokenWords } from "./LaneRuns";
import { NO_FLAGS, StartButton, parallelOffered, startFlagArgs, startRefusalText } from "./PageStart";
import type { StartContext } from "./PageStart";
import { refused, run } from "./test-fixtures";

afterEach(cleanup);

describe("a Start's Loomwright flags", () => {
  it("sends only the flags the owner set, each checked as the kernel checks it", () => {
    expect(startFlagArgs(NO_FLAGS)).toEqual({ args: [] });
    expect(startFlagArgs({ limit: "3", parallel: "2", maxTokens: "500000" })).toEqual({ args: ["--limit", "3", "--parallel", "2", "--max-tokens", "500000"] });
    expect(startFlagArgs({ ...NO_FLAGS, parallel: " 10 " })).toEqual({ args: ["--parallel", "10"] });
    expect(startFlagArgs({ ...NO_FLAGS, parallel: "11" })).toHaveProperty("problems.parallel");
    expect(startFlagArgs({ ...NO_FLAGS, parallel: "0" })).toHaveProperty("problems.parallel");
    expect(startFlagArgs({ ...NO_FLAGS, limit: "2.5" })).toHaveProperty("problems.limit");
    expect(startFlagArgs({ ...NO_FLAGS, maxTokens: "-1" })).toHaveProperty("problems.maxTokens");
    expect(startRefusalText("parallel_needs_cli_login", "x")).toMatch(/must use the CLI login/);
  });

  it("puts the flags after --backlog <path>, and a bad field keeps Start off", async () => {
    const fake = fakeBridge();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
      expect(req.body).toEqual({ args: ["--backlog", "p/_BACKLOG.md", "--parallel", "2", "--max-tokens", "900"] });
      return ok({ mode: "auto", run: run(7, { action: "automate", status: "done", outcome: "queued: run queue 4, lw-manager's run" }), step: null, deduped: false });
    });
    const ctx: StartContext = { api: fake.bridge, workspace: 5, blocked: null, mode: "auto", queue: undefined };
    const plan: Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items"> = { kind: "plan", origin: "checkout", path: "p/_BACKLOG.md", title: "P", items: [{ path: "a", checked: false }, { path: "b", checked: false }] };
    render(<StartButton ctx={ctx} plan={plan} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-options"));
    const parallel = within(screen.getByTestId("loomwright-start-parallel").closest(".loomwright-start-flags") as HTMLElement);
    fireEvent.change(screen.getByTestId("loomwright-start-parallel"), { target: { value: "12" } });
    expect((screen.getByTestId("loomwright-plan-start-button") as HTMLButtonElement).disabled).toBe(true);
    expect(parallel.getByText(/from 1 to 10/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("loomwright-start-parallel"), { target: { value: "2" } });
    fireEvent.change(screen.getByTestId("loomwright-start-max-tokens"), { target: { value: "900" } });
    fireEvent.click(screen.getByTestId("loomwright-plan-start-button"));
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/actions/:action/start")).toHaveLength(1));
  });

  it("never offers Parallel for a plan with fewer than two items still to do (owner, 2026-12-06)", () => {
    expect(parallelOffered([{ checked: false }, { checked: true }])).toBe(false);
    expect(parallelOffered([{ checked: false }, { checked: false }])).toBe(true);
    const ctx: StartContext = { api: fakeBridge().bridge, workspace: 5, blocked: null, mode: "auto", queue: undefined };
    render(<StartButton ctx={ctx} plan={{ kind: "plan", origin: "checkout", path: "p/_BACKLOG.md", title: "P", items: [{ path: "a", checked: false }, { path: "b", checked: true }] }} />);
    fireEvent.click(screen.getByTestId("loomwright-plan-start-options"));
    expect(screen.queryByTestId("loomwright-start-parallel")).toBeNull();
    expect(screen.getByTestId("loomwright-start-parallel-off").textContent).toMatch(/2 or more items/);
    expect(startRefusalText("parallel_single_item", "x")).toMatch(/2 or more items/);
  });
});

describe("why a Start is off, out loud", () => {
  const plan = (over: Partial<Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items">> = {}): Pick<LoomwrightBacklogPlan, "kind" | "origin" | "path" | "title" | "items"> => ({ kind: "plan", origin: "checkout", path: "p/_BACKLOG.md", title: "P", items: [{ path: "a", checked: false }], ...over });
  const ctx = (blocked: string | null = null): StartContext => ({ api: fakeBridge().bridge, workspace: 5, blocked, mode: "auto", queue: undefined });

  it("shows a folder backlog's reason as text the button points at, and offers no Options", () => {
    render(<StartButton ctx={ctx()} plan={plan({ kind: "folder", path: ".supervisor/requirements/f", title: "" })} />);
    const button = screen.getByTestId("loomwright-plan-start-button") as HTMLButtonElement;
    const why = screen.getByTestId("loomwright-plan-start-why");
    expect(button.disabled).toBe(true);
    expect(why.textContent).toMatch(/A folder backlog can't be started from the page/);
    expect(why.className).toBe("loomwright-quiet");
    expect(button.getAttribute("aria-describedby")).toBe(why.id);
    expect(screen.getByRole("button", { name: /Start a run of f/, description: /folder backlog/ })).toBe(button);
    expect(screen.queryByTestId("loomwright-plan-start-options")).toBeNull();
  });

  it("names a project-wide reason to assistive tech only, since the note above the list already shows it", () => {
    render(<StartButton ctx={ctx("Start needs a Manager: pick one first.")} plan={plan()} />);
    const button = screen.getByTestId("loomwright-plan-start-button") as HTMLButtonElement;
    const why = screen.getByTestId("loomwright-plan-start-why");
    expect(why.className).toBe("loomwright-sr-only");
    expect(button.getAttribute("aria-describedby")).toBe(why.id);
    expect(screen.getByTestId("loomwright-plan-start-options")).toBeTruthy();
  });

  it("says the options need fixing even with them hidden, and nothing when Start is on", () => {
    render(<StartButton ctx={ctx()} plan={plan()} />);
    expect(screen.queryByTestId("loomwright-plan-start-why")).toBeNull();
    expect(screen.getByTestId("loomwright-plan-start-button").getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-plan-start-options"));
    fireEvent.change(screen.getByTestId("loomwright-start-limit"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("loomwright-plan-start-options"));
    expect(screen.queryByTestId("loomwright-plan-start-flags")).toBeNull();
    expect(screen.getByTestId("loomwright-plan-start-why").textContent).toBe("Fix the run options first.");
    expect(screen.getByTestId("loomwright-plan-start-why").className).toBe("loomwright-quiet");
  });
});

const laneRun = (over: Partial<LaneRunView> = {}): LaneRunView => ({
  lane_run: 1,
  parent_run_id: "automate-2026-12-07-100000",
  coordinator_session: 51,
  agent: "lw-manager",
  settled: false,
  coordinator_tokens: 1200,
  lane_tokens: 3400,
  lanes: [
    { lane: "L1", item: "01-a.md", state: "running", reason: null, pr: "https://github.com/o/r/pull/7", questions: 0, counted_tokens: 3000, partial: false },
    { lane: "L2", item: "02-b.md", state: "awaiting_input", reason: "question toolu_9", pr: "javascript:alert(1)", questions: 1, counted_tokens: 400, partial: true },
  ],
  questions: [{ lane: "L2", tool_use_id: "toolu_9", question: "Which approach?", header: "LP-APPROACH", options: ["Plan A", "Plan B"], asked_at: null }],
  read_error: null,
  not_cli_login: [],
  last_stop: null,
  ...over,
});

describe("the Queue tab's lanes", () => {
  it("shows nothing while no parallel run exists", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [] }));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/workspaces/:id/lanes")).toHaveLength(1));
    expect(screen.queryByTestId("loomwright-lane-runs")).toBeNull();
  });

  it("shows each lane's state and tokens, links only a GitHub PR, and answers a question with one of its options", async () => {
    const fake = fakeBridge();
    let answered = false;
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun(answered ? { questions: [] } : {})] }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      expect(req.body).toEqual({ parent_run_id: "automate-2026-12-07-100000", lane: "L2", tool_use_id: "toolu_9", label: "Plan B" });
      answered = true;
      return ok({ ok: true, line: "lane-answer: resumed L2" });
    });
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const lanes = await screen.findAllByTestId("loomwright-lane");
    expect(lanes.map((l) => l.getAttribute("data-state"))).toEqual(["running", "awaiting_input"]);
    expect(within(lanes[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("https://github.com/o/r/pull/7");
    expect(within(lanes[1] as HTMLElement).queryByRole("link")).toBeNull();
    expect(lanes[1]?.textContent).toMatch(/400 tokens or more/);
    expect(screen.getByTestId("loomwright-lane-tokens").textContent).toBe(" Lanes 3,400 tokens, coordinator 1,200 tokens; both count against lw-manager.");
    const q = screen.getByTestId("loomwright-lane-question");
    expect(q.textContent).toMatch(/L2 asks LP-APPROACH Which approach\?/);
    fireEvent.click(within(q).getByText("Plan B"));
    await waitFor(() => expect(screen.queryByTestId("loomwright-lane-question")).toBeNull());
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(1);
  });

  it("D215: a waiver asks for its note first, and its button stays off until the note has words", async () => {
    const fake = fakeBridge();
    const waive = { lane: "L2", tool_use_id: "toolu_9", question: "Waive this running-system step?", asked_at: null, header: "AUT-WAIVE", options: ["Waive this step", "Keep parked"] };
    const posted: unknown[] = [];
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [waive] })] }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
      posted.push(req.body);
      return ok({ ok: true, line: "answered" });
    });
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    fireEvent.click(within(q).getByText("Waive this step"));
    const note = within(q).getByLabelText("Why you are waiving it (required)") as HTMLInputElement;
    expect(document.activeElement).toBe(note);
    expect(q.textContent).toContain("asks again without one");
    const send = within(q).getByRole("button", { name: "Send: Waive this step" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect((within(q).getByRole("button", { name: "Keep parked" }) as HTMLButtonElement).disabled).toBe(false);
    expect(posted).toEqual([]);
    fireEvent.change(note, { target: { value: "I will run it after the merge." } });
    fireEvent.click(send);
    await waitFor(() => expect(posted).toEqual([{ parent_run_id: "automate-2026-12-07-100000", lane: "L2", tool_use_id: "toolu_9", label: "Waive this step", note: "I will run it after the merge." }]));
  });

  it("D215: in a question with several parts, Submit waits for the waiver's note", async () => {
    const fake = fakeBridge();
    const parts = [
      { header: "AUT-WAIVE", question: "Waive this step?", options: ["Waive this step", "Keep parked"] },
      { header: "AUT-PENDING", question: "Go on?", options: ["Go on", "Wait"] },
    ];
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [{ lane: "L2", tool_use_id: "toolu_9", question: "Waive this step?", asked_at: null, header: "AUT-WAIVE", options: parts[0]!.options, parts }] })] }));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    fireEvent.click(within(q).getByLabelText("Go on"));
    fireEvent.click(within(q).getByLabelText("Waive this step"));
    const submit = within(q).getByTestId("loomwright-lane-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(q).getByLabelText("Why you are waiving it (required)"), { target: { value: "Needs the deployed app." } });
    expect(submit.disabled).toBe(false);
    fireEvent.change(within(q).getByTestId("loomwright-lane-note"), { target: { value: "" } });
    fireEvent.click(within(q).getByLabelText("Keep parked"));
    expect(submit.disabled).toBe(false);
  });

  it("S2: a note typed before an option goes with the answer, word for word; a blank one is not sent", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun()] }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", () => refused(409, "question_not_pending", "L2 has no pending question toolu_9"));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    const note = within(q).getByTestId("loomwright-lane-note") as HTMLInputElement;
    expect(within(q).getByLabelText("Note (optional)")).toBe(note);
    expect(note.maxLength).toBe(2000);
    expect(q.textContent).toMatch(/Goes to the lane with the option you choose, word for word\./);
    fireEvent.change(note, { target: { value: "  run Validation 2 first" } });
    fireEvent.click(within(q).getByText("Plan B"));
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(1));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")[0]?.req.body).toEqual({ parent_run_id: "automate-2026-12-07-100000", lane: "L2", tool_use_id: "toolu_9", label: "Plan B", note: "  run Validation 2 first" });
    // The note stays after a refusal, so it can be sent again; a blank one is never sent.
    await waitFor(() => expect(note.disabled).toBe(false));
    expect(note.value).toBe("  run Validation 2 first");
    fireEvent.change(note, { target: { value: "   " } });
    fireEvent.click(within(q).getByText("Plan A"));
    await waitFor(() => expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(2));
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")[1]?.req.body).not.toHaveProperty("note");
  });

  it("shows a refused answer, a lane not on the API key and the last stop's outcomes in words", async () => {
    const fake = fakeBridge();
    const r = laneRun({
      not_cli_login: [{ lane: "L2", api_key_source: "ANTHROPIC_API_KEY" }],
      last_stop: { at: "t", why: "stop_all", lanes: [{ lane: "L1", outcome: "stopped", detail: "lane-remove: refused — L1 — dirty working tree" }, { lane: "L2", outcome: "removed", detail: "" }, { lane: "L3", outcome: "started_again", detail: "" }] },
    });
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [r] }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", () => refused(409, "question_not_pending", "L2 has no pending question toolu_9"));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    expect((await screen.findByTestId("loomwright-lane-auth")).textContent).toBe("L2 (ANTHROPIC_API_KEY) ran on a key, not the CLI login, so Studio stopped this run.");
    const stop = screen.getByTestId("loomwright-lane-stop");
    expect(stop.textContent).toMatch(/Last stop \(Stop all\)/);
    expect(within(stop).getAllByTestId("loomwright-lane-stop-outcome").map((o) => o.getAttribute("data-outcome"))).toEqual(["stopped", "removed", "started_again"]);
    expect(stop.textContent).toContain("L3 was started again after the stop, and left running");
    expect(stop.textContent).toMatch(/kept its work; it can be continued/);
    fireEvent.click(screen.getByText("Plan A"));
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => /no pending question/.test(a.textContent ?? ""))).toBe(true));
  });

  describe("a lane held before it writes code (scope_hold)", () => {
    const LP_SCOPE_TEXT = "L6 (28m.md) plans files outside its Touches: app/src/x.tsx. Extend its Touches to cover them, revise the plan to stay inside them, or stop this item?";
    const hold = (over: Partial<LaneQuestion> = {}): LaneQuestion => ({
      lane: "L6",
      tool_use_id: "scope_hold",
      question: LP_SCOPE_TEXT,
      header: "LP-SCOPE",
      options: ["Extend Touches", "Revise plan", "Stop"],
      asked_at: "2026-12-10T13:23:05Z",
      scope: { gate: "LP-SCOPE", answerable: true, in_approvals: true, waits_for: null, check: ["clear", "widening — app/src/x.tsx"] },
      ...over,
    });

    it("shows Loomwright's own question and options, and sends the owner's pick (Loomwright 18.15.0+)", async () => {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [hold()] })] }));
      fake.route("POST /loomwright/workspaces/:id/lanes/answer", (req) => {
        expect(req.body).toEqual({ parent_run_id: "automate-2026-12-07-100000", lane: "L6", tool_use_id: "scope_hold", label: "Extend Touches" });
        return ok({ ok: true, status: "released", line: "L6 is released and relaunched.", lines: ["lane-answer: L6 LP-SCOPE — Extend Touches ⇒ lane-scope-decide continue"] });
      });
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const row = await screen.findByTestId("loomwright-lane-scope-hold");
      expect(row.getAttribute("data-answerable")).toBe("true");
      expect(row.textContent).toMatch(/L6 saved a plan that reaches files outside its item's Touches/);
      expect(within(row).getByTestId("loomwright-lane-scope-question").textContent).toBe(LP_SCOPE_TEXT);
      expect(within(row).getByTestId("loomwright-lane-scope-check").textContent).toMatch(/widening — app\/src\/x\.tsx/);
      expect(within(row).getAllByTestId("loomwright-lane-answer").map((b) => b.textContent)).toEqual(["Extend Touches", "Revise plan", "Stop"]);
      expect(row.textContent).toMatch(/Also in Approvals\./);
      // S2: a held lane's decision takes no note (it has no lane session to carry one), so none is offered.
      expect(within(row).queryByTestId("loomwright-lane-note")).toBeNull();
      expect(screen.queryByTestId("loomwright-lane-question")).toBeNull();
      fireEvent.click(within(row).getByText("Extend Touches"));
      expect((await screen.findByTestId("loomwright-lane-scope-outcome")).textContent).toBe("L6 is released and relaunched.");
    });

    // D87 gap 2 (live, 2026-12-12): L12's box said "Also in Approvals" for 7 hours with no card there.
    it("says Also in Approvals only while the hold's own card is pending there", async () => {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [hold({ scope: { gate: "AUT-OVERLAP", answerable: true, in_approvals: false, waits_for: null, check: null } })] })] }));
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const row = await screen.findByTestId("loomwright-lane-scope-hold");
      expect(row.getAttribute("data-answerable")).toBe("true");
      expect(row.textContent).not.toMatch(/Also in Approvals/);
    });

    it("AUT-OVERLAP's Serialize is one button: Loomwright's question names the lane, so no lane picker", async () => {
      const fake = fakeBridge();
      const overlap = hold({ header: "AUT-OVERLAP", question: "L6 shares app/src/x.tsx with L2 in this wave. Serialize after L2 …?", options: ["Serialize", "Continue in parallel", "Defer to next wave", "Revise"], scope: { gate: "AUT-OVERLAP", answerable: true, waits_for: null, check: null } });
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [overlap] })] }));
      fake.route("POST /loomwright/workspaces/:id/lanes/answer", () => ok({ ok: true, status: "integrate", line: "L6 stays held.", lines: ["lane-scope-decide: integrate — …", "git merge --no-ff abc -m \"m\""] }));
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const row = await screen.findByTestId("loomwright-lane-scope-hold");
      expect(within(row).queryByTestId("loomwright-lane-scope-after")).toBeNull();
      fireEvent.click(within(row).getByText("Serialize"));
      const out = await screen.findByTestId("loomwright-lane-scope-outcome");
      expect(out.getAttribute("data-status")).toBe("integrate");
      expect(out.textContent).toMatch(/git merge --no-ff abc/);
      expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")[0]?.req.body).toEqual({ parent_run_id: "automate-2026-12-07-100000", lane: "L6", tool_use_id: "scope_hold", label: "Serialize" });
    });

    it("shows Loomwright's refusal in its words", async () => {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [hold()] })] }));
      fake.route("POST /loomwright/workspaces/:id/lanes/answer", () => refused(409, "lane_scope_refused", "Loomwright didn't change L6: L6 is not held at the scope re-gate"));
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const row = await screen.findByTestId("loomwright-lane-scope-hold");
      fireEvent.click(within(row).getByText("Stop"));
      await waitFor(() => expect(within(row).getByRole("alert").textContent).toBe("Loomwright didn't change L6: L6 is not held at the scope re-gate. Nothing was sent."));
    });

    it("an install older than 18.15.0: read-only, says what Studio needs, sends nothing", async () => {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [hold({ scope: { gate: "LP-SCOPE", answerable: false, waits_for: null, check: ["clear"] } })] })] }));
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const row = await screen.findByTestId("loomwright-lane-scope-hold");
      expect(row.getAttribute("data-answerable")).toBe("false");
      expect(within(row).queryAllByTestId("loomwright-lane-answer")).toHaveLength(0);
      expect(within(row).getByTestId("loomwright-lane-scope-readonly").textContent).toBe("Deciding a held lane here needs Loomwright 18.15.0 or later. Update Loomwright, or decide it with Loomwright.");
      expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(0);
    });

    it("a chosen Serialize and a clear hold take no answer: words only, no button", async () => {
      const fake = fakeBridge();
      const waiting = hold({ header: "scope_wait", options: [], question: "L6 waits for L2 (Serialize): re-run …", scope: { gate: "scope_wait", answerable: false, waits_for: "L2", check: null } });
      const clear = hold({ lane: "L7", header: "scope_clear", options: [], question: "L7 is held … clear", scope: { gate: "scope_clear", answerable: false, waits_for: null, check: ["clear"] } });
      fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun({ questions: [waiting, clear] })] }));
      render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
      const rows = await screen.findAllByTestId("loomwright-lane-scope-hold");
      expect(rows[0]?.textContent).toMatch(/L6 waits for L2 \(you chose Serialize\)/);
      expect(rows[1]?.textContent).toMatch(/the run's coordinator continues it\. Nothing to decide\./);
      for (const row of rows) {
        expect(within(row).queryAllByTestId("loomwright-lane-answer")).toHaveLength(0);
        expect(within(row).queryByTestId("loomwright-lane-scope-readonly")).toBeNull();
      }
    });
  });

  it("words tokens", () => {
    expect(tokenWords(1)).toBe("1 token");
    expect(tokenWords(12345)).toBe("12,345 tokens");
  });
});

// S10 (owner, 2026-12-09): run automate-2026-12-09-005520, L3's question toolu_01MzHe5ycVhbAJtxBfj9RMyX had 3 parts, and
// each button sent one answer, which Loomwright's lane-answer refused ("need exactly one answer for each of the 3
// question(s)"). A question with several parts is one card: one choice per part, one Submit, all parts sent together.
describe("a lane question with several parts (S10)", () => {
  const ID = "toolu_01MzHe5ycVhbAJtxBfj9RMyX";
  const PARTS = [
    { question: "Which branch should L3 rebase onto?", header: "L3-BASE", options: ["main", "the wave branch"] },
    { question: "Keep the stale finalize marker?", header: "L3-MARKER", options: ["Re-write it", "Delete it", "Keep it"] },
    { question: "Push after the rebase?", header: "L3-PUSH", options: ["Push", "Don't push"] },
  ];
  const threeParts: LaneQuestion = { lane: "L3", tool_use_id: ID, ...(PARTS[0] as (typeof PARTS)[number]), asked_at: null, parts: PARTS };
  const withThreeParts = () => laneRun({ lanes: [{ lane: "L3", item: "03-c.md", state: "awaiting_input", reason: null, pr: null, questions: 1, counted_tokens: 10, partial: false }], questions: [threeParts] });

  it("shows one card with every part's options, and Submit stays off until each part has a choice", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [withThreeParts()] }));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    expect(screen.getAllByTestId("loomwright-lane-question")).toHaveLength(1);
    const parts = within(q).getAllByTestId("loomwright-lane-part");
    expect(parts.map((p) => within(p).getAllByRole("radio").map((r) => r.getAttribute("value")))).toEqual(PARTS.map((p) => p.options));
    expect(parts[1]?.textContent).toMatch(/L3-MARKER/);
    expect(parts[1]?.textContent).toMatch(/Keep the stale finalize marker\?/);
    const submit = within(q).getByTestId("loomwright-lane-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(q.textContent).toMatch(/Choose one option for each of the 3 parts/);
    fireEvent.click(within(parts[0] as HTMLElement).getByLabelText("main"));
    fireEvent.click(within(parts[1] as HTMLElement).getByLabelText("Delete it"));
    expect(submit.disabled).toBe(true);
    fireEvent.click(within(parts[2] as HTMLElement).getByLabelText("Push"));
    expect(submit.disabled).toBe(false);
    expect(fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer")).toHaveLength(0);
  });

  it("Submit sends every part together, in order, with the optional note", async () => {
    const fake = fakeBridge();
    let answered = false;
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [answered ? laneRun({ questions: [] }) : withThreeParts()] }));
    fake.route("POST /loomwright/workspaces/:id/lanes/answer", () => {
      answered = true;
      return ok({ ok: true, line: "lane-launch: launched L3" });
    });
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    const parts = within(q).getAllByTestId("loomwright-lane-part");
    fireEvent.click(within(parts[0] as HTMLElement).getByLabelText("the wave branch"));
    fireEvent.click(within(parts[1] as HTMLElement).getByLabelText("Re-write it"));
    fireEvent.click(within(parts[2] as HTMLElement).getByLabelText("Don't push"));
    fireEvent.change(within(q).getByTestId("loomwright-lane-note"), { target: { value: "rebase first" } });
    fireEvent.click(within(q).getByTestId("loomwright-lane-submit"));
    await waitFor(() => expect(screen.queryByTestId("loomwright-lane-question")).toBeNull());
    const sent = fake.requestsTo("POST /loomwright/workspaces/:id/lanes/answer");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.req.body).toEqual({ parent_run_id: "automate-2026-12-07-100000", lane: "L3", tool_use_id: ID, label: "the wave branch", labels: ["the wave branch", "Re-write it", "Don't push"], note: "rebase first" });
  });

  it("a one-part question keeps its one-click buttons", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun()] }));
    render(<LaneRuns api={fake.bridge} workspace={5} pollMs={10_000} />);
    const q = await screen.findByTestId("loomwright-lane-question");
    expect(within(q).queryByTestId("loomwright-lane-submit")).toBeNull();
    expect(within(q).getAllByTestId("loomwright-lane-answer").map((b) => b.textContent)).toEqual(["Plan A", "Plan B"]);
  });
});

// S11 (owner, 2026-12-09): a lane's PR link did nothing. The window denies every new window and navigation (`lockDown`
// in electron/main.ts), so a plain `target="_blank"` anchor was swallowed; a PR opens through the allowlisted channel.
describe("a lane's PR link (S11)", () => {
  it("opens the PR in the browser through api.openExternal, and the window never navigates", async () => {
    const fake = fakeBridge();
    const openExternal = vi.fn(async () => true);
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [laneRun()] }));
    render(<LaneRuns api={{ ...fake.bridge, openExternal }} workspace={5} pollMs={10_000} />);
    const lanes = await screen.findAllByTestId("loomwright-lane");
    const link = within(lanes[0] as HTMLElement).getByRole("link", { name: "PR #7" });
    expect(link.getAttribute("target")).toBeNull();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://github.com/o/r/pull/7"));
  });
});
