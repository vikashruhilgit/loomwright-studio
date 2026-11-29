// @vitest-environment jsdom
// Discard attempt on a Parked or stranded run card (phase 8 item 23s, AC6): the plan read and its itemised, escaped
// confirm; the remote branch's own unchecked control and second confirm before `remote: true` is sent; Keep it sends
// nothing; each step's outcome; a 409 `plan_changed` reads the plan again; off while offline, live or queued, and (with
// Resume and Reply) while a Discard of the checkout runs; the calls' exact paths, params, query and four-key body.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, DiscardPlanResponse, DiscardResponse, PausedRunView } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { DiscardAttempt, discardAttempt, discardErrorText, readDiscardPlan, stepText, unsupportedText } from "./DiscardAttempt";
import type { DiscardCalls, DiscardChoice } from "./DiscardAttempt";
import { DISCARD_RUNNING_TEXT, ParkedRunCard } from "./ParkedRunCard";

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
    run_id: "automate-2026-11-17-001",
    title: "Tickets to PRs",
    pause_reason: null,
    item: null,
    pr: null,
    stranded: true,
    blocked: null,
    resume_at: null,
    ...overrides,
  };
}

function plan(overrides: Partial<DiscardPlanResponse> = {}): DiscardPlanResponse {
  return {
    run_id: "automate-2026-11-17-001",
    agent: "mason",
    checkout: "/Users/owner/code/sandbox",
    local_branch: ["feature/cheer-sh"],
    local_tips: [{ name: "feature/cheer-sh", sha: "8e705113153fed340635ec2a07d0c4e1986e652f" }],
    remote_branch: { name: "feature/cheer-sh", sha: "8e705113153fed340635ec2a07d0c4e1986e652f", needs_separate_confirm: true },
    approvals: [56],
    leftovers: [{ id: "cfg-1a2b", what: ".supervisor/config.backup for automate-2026-11-17-001", action: "config-restore" }],
    unsupported: [
      { what: ".supervisor/state.md (status: running, branch: feature/cheer-sh, session: 226)", reason: "no_sanctioned_step" },
      { what: "sweep of 3 worktrees", reason: "not_acted_by_discard: sweep-apply", id: "swp-9" },
      { what: "notes.tmp", reason: "untracked_not_removed" },
    ],
    refused: [{ name: "main", reason: "base_branch" }],
    plan_id: "plan-1",
    blocked: null,
    ...overrides,
  };
}

const DONE: DiscardResponse = {
  run_id: "automate-2026-11-17-001",
  agent: "mason",
  checkout: "/Users/owner/code/sandbox",
  steps: [
    { step: "withdraw", target: "56", outcome: "done" },
    { step: "janitor", target: "cfg-1a2b", outcome: "failed: row_still_listed" },
    { step: "local_branch", target: "feature/cheer-sh", outcome: "done" },
    { step: "remote_branch", target: "feature/cheer-sh", outcome: "skipped" },
  ],
};

interface Drawn {
  readonly planCalls: ReturnType<typeof vi.fn<DiscardCalls["plan"]>>;
  readonly discardCalls: ReturnType<typeof vi.fn<DiscardCalls["discard"]>>;
}

function draw(
  options: { plans?: DiscardPlanResponse[]; answer?: ApiResult<DiscardResponse> | ((choice: DiscardChoice) => ApiResult<DiscardResponse>); off?: boolean } = {},
): Drawn {
  const plans = options.plans ?? [plan()];
  let read = 0;
  const planCalls = vi.fn<DiscardCalls["plan"]>(async () => ok(plans[Math.min(read++, plans.length - 1)] as DiscardPlanResponse));
  const discardCalls = vi.fn<DiscardCalls["discard"]>(async (_run, choice) => {
    const answer = options.answer ?? ok(DONE);
    return typeof answer === "function" ? answer(choice) : answer;
  });
  render(
    <div className="ticket-foot">
      <DiscardAttempt run={run()} calls={{ plan: planCalls, discard: discardCalls }} off={options.off ?? false} />
    </div>,
  );
  return { planCalls, discardCalls };
}

// The card moves focus in a passive effect, and after an async stage change (the plan read, the POST) React runs it in
// the scheduler task after the commit's, while `waitFor` resolves on the commit's DOM through a `setTimeout(0)` that can
// run first. So a focus assertion after an async stage change waits for the focus the card promises
// (`docs/evidence/discard-attempt-focus-flake.md`); one after a `fireEvent` stays synchronous (act flushes effects).
async function openConfirm(): Promise<void> {
  fireEvent.click(screen.getByTestId("discard-attempt-open"));
  await waitFor(() => expect(screen.getByTestId("discard-attempt-confirm")).toBeTruthy());
}

function lines(testId: string): string[] {
  return screen.queryAllByTestId(`${testId}-line`).map((n) => n.textContent ?? "");
}

describe("the confirm lists the plan", () => {
  it("pressing Discard attempt reads the plan and lists each local branch, approval id, janitor row, unsupported item and refused branch; nothing is sent", async () => {
    const { planCalls, discardCalls } = draw();
    await openConfirm();
    expect(planCalls).toHaveBeenCalledTimes(1);
    expect(lines("discard-plan-local")).toEqual(["feature/cheer-sh"]);
    expect(lines("discard-plan-approvals")).toEqual(["#56"]);
    expect(lines("discard-plan-leftovers")).toEqual(["cfg-1a2b (config-restore): .supervisor/config.backup for automate-2026-11-17-001"]);
    expect(lines("discard-plan-unsupported")).toEqual([
      ".supervisor/state.md (status: running, branch: feature/cheer-sh, session: 226): Loomwright has no step that closes it; Studio leaves it and files a finding",
      "sweep of 3 worktrees: a janitor action Discard never runs (it acts on more than this run; use /janitor): sweep-apply",
      "notes.tmp: untracked; shown, never removed",
    ]);
    expect(lines("discard-plan-refused")).toEqual(["main: it is the base branch or main"]);
    expect(discardCalls).not.toHaveBeenCalled();
  });

  it("run-file and janitor text is shown escaped, as text: no control or bidi character and no element from it", async () => {
    const evil = `feature/x${ESC}[31m${RLO}<img src=x>`;
    draw({
      plans: [
        plan({
          local_branch: [evil],
          remote_branch: { name: evil, sha: "8e705113153fed340635ec2a07d0c4e1986e652f", needs_separate_confirm: true },
          leftovers: [{ id: `cfg${ESC}`, what: `<b>${RLO}bold</b>`, action: "lock-reclaim" }],
          unsupported: [{ what: `path${RLO}.md`, reason: `janitor_no_action: run not done${ESC}[0m` }],
          refused: [{ name: `dev${RLO}`, reason: "made_up_reason<script>" as never }],
        }),
      ],
    });
    await openConfirm();
    const box = screen.getByTestId("discard-plan-local").parentElement as HTMLElement;
    const text = box.textContent ?? "";
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(RLO);
    expect(lines("discard-plan-local")).toEqual(["feature/x\\x1b[31m\\u202e<img src=x>"]);
    expect(lines("discard-plan-leftovers")).toEqual(["cfg\\x1b (lock-reclaim): <b>\\u202ebold</b>"]);
    expect(lines("discard-plan-unsupported")).toEqual(["path\\u202e.md: janitor offers no action for it: run not done\\x1b[0m"]);
    expect(lines("discard-plan-refused")).toEqual(["dev\\u202e: made_up_reason<script>"]);
    expect(box.querySelector("img, b, script")).toBeNull();
    expect(screen.getByTestId("discard-remote-toggle").parentElement?.textContent).toBe(" Also delete feature/x\\x1b[31m\\u202e<img src=x> on origin");
  });

  it("an unknown unsupported code is shown escaped, never guessed", () => {
    expect(unsupportedText(`brand_new${ESC}: detail`)).toBe("brand_new\\x1b: detail");
    expect(unsupportedText("__proto__")).toBe("__proto__");
  });

  it("a plan that is blocked says why and keeps the confirm off", async () => {
    const { discardCalls } = draw({ plans: [plan({ blocked: "run_live" })] });
    await openConfirm();
    expect(screen.getByTestId("discard-attempt-blocked").textContent).toBe("Can't discard now: A run is going in this workspace.");
    expect((screen.getByTestId("discard-attempt-confirm-yes") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    expect(discardCalls).not.toHaveBeenCalled();
  });

  it("a plan read that fails says so in the card and opens no confirm", async () => {
    const planCalls = vi.fn<DiscardCalls["plan"]>(async () => ({ ok: false, status: 404, body: { error: "not_found" } }));
    render(<DiscardAttempt run={run()} calls={{ plan: planCalls, discard: vi.fn() }} off={false} />);
    fireEvent.click(screen.getByTestId("discard-attempt-open"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-error").textContent).toBe("Couldn't read the plan: this run is no longer listed here."));
    expect(screen.queryByTestId("discard-attempt-confirm")).toBeNull();
  });
});

describe("Keep it, and the button being off", () => {
  it("Keep it sends nothing and closes the confirm, focus back on Discard attempt", async () => {
    const { discardCalls } = draw();
    await openConfirm();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("discard-attempt-cancel")));
    fireEvent.click(screen.getByTestId("discard-attempt-cancel"));
    expect(discardCalls).not.toHaveBeenCalled();
    expect(screen.queryByTestId("discard-attempt-confirm")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("discard-attempt-open"));
  });

  it("focus is never dropped: each stage change moves it to the control that replaced the pressed one", async () => {
    const answers: ApiResult<DiscardResponse>[] = [{ ok: false, status: 409, body: { error: "plan_changed" } }, ok(DONE)];
    draw({ plans: [plan(), plan({ plan_id: "plan-2" })], answer: () => answers.shift() as ApiResult<DiscardResponse> });
    const focused = (): string | undefined => (document.activeElement as HTMLElement | null)?.dataset?.testid ?? document.activeElement?.tagName;
    screen.getByTestId("discard-attempt-open").focus();
    await openConfirm();
    await waitFor(() => expect(focused()).toBe("discard-attempt-cancel"));

    // The remote confirm: open it, then Keep it (the confirm closes too): focus goes back to Discard attempt, not to
    // the checkbox that went with the confirm.
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    expect(focused()).toBe("discard-remote-confirm-no");
    fireEvent.click(screen.getByTestId("discard-remote-confirm-no"));
    expect(focused()).toBe("discard-remote-toggle");
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    expect(focused()).toBe("discard-remote-confirm-no");
    fireEvent.click(screen.getByTestId("discard-attempt-cancel"));
    expect(focused()).toBe("discard-attempt-open");

    // A plan_changed re-read lands on the new confirm's Keep it.
    await openConfirm();
    screen.getByTestId("discard-attempt-confirm-yes").focus();
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-note")).toBeTruthy());
    await waitFor(() => expect(focused()).toBe("discard-attempt-cancel"));

    // Send → the result's Close; Close → Discard attempt.
    screen.getByTestId("discard-attempt-confirm-yes").focus();
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-result")).toBeTruthy());
    await waitFor(() => expect(focused()).toBe("discard-attempt-close"));
    fireEvent.click(screen.getByTestId("discard-attempt-close"));
    expect(focused()).toBe("discard-attempt-open");
  });

  it("off (kernel away, or the run live or queued): the button is disabled and reads no plan", () => {
    const { planCalls } = draw({ off: true });
    const open = screen.getByTestId("discard-attempt-open") as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    fireEvent.click(open);
    expect(planCalls).not.toHaveBeenCalled();
  });
});

describe("the remote branch", () => {
  it("the remote delete needs its own second confirm", async () => {
    const { discardCalls } = draw({ plans: [plan(), plan()] });
    await openConfirm();
    const toggle = screen.getByTestId("discard-remote-toggle") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.queryByTestId("discard-remote-confirm")).toBeNull();

    // Checking opens the second confirm; the Discard is off while it is open, and "Keep it on origin" leaves it unchecked.
    fireEvent.click(toggle);
    expect(screen.getByTestId("discard-remote-confirm").textContent).toContain("Delete feature/cheer-sh on origin too?");
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId("discard-attempt-confirm-yes") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("discard-remote-confirm-no"));
    expect(screen.queryByTestId("discard-remote-confirm")).toBeNull();
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(false);

    // Without the second confirm, the Discard sends remote: false.
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(discardCalls).toHaveBeenCalledTimes(1));
    expect(discardCalls.mock.calls[0]?.[1]).toEqual({ plan_id: "plan-1", remote: false });
    await waitFor(() => expect(screen.getByTestId("discard-attempt-result")).toBeTruthy());

    // Again, with the second confirm's "Delete on origin": only then remote: true.
    fireEvent.click(screen.getByTestId("discard-attempt-close"));
    await openConfirm();
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    fireEvent.click(screen.getByTestId("discard-remote-confirm-yes"));
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId("discard-attempt-confirm-yes").textContent).toBe("Discard, and delete on origin");
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(discardCalls).toHaveBeenCalledTimes(2));
    expect(discardCalls.mock.calls[1]?.[1]).toEqual({ plan_id: "plan-1", remote: true });
  });

  it("unchecking after the second confirm, or Keep it, clears the remote choice", async () => {
    const { discardCalls } = draw();
    await openConfirm();
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    fireEvent.click(screen.getByTestId("discard-remote-confirm-yes"));
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    fireEvent.click(screen.getByTestId("discard-remote-confirm-yes"));
    fireEvent.click(screen.getByTestId("discard-attempt-cancel"));
    await openConfirm();
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(discardCalls).toHaveBeenCalledTimes(1));
    expect(discardCalls.mock.calls[0]?.[1]).toEqual({ plan_id: "plan-1", remote: false });
  });

  it("no remote branch: no remote control at all", async () => {
    draw({ plans: [plan({ remote_branch: null })] });
    await openConfirm();
    expect(screen.queryByTestId("discard-remote-toggle")).toBeNull();
  });
});

describe("the result", () => {
  it("lists each step's outcome, a failure included, escaped", async () => {
    draw({ answer: ok({ ...DONE, steps: [...DONE.steps, { step: "finding", target: `/data/loomwright-findings/x${RLO}.md`, outcome: "done" }] }) });
    await openConfirm();
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-result")).toBeTruthy());
    const steps = screen.getAllByTestId("discard-attempt-step");
    expect(steps.map((s) => s.textContent)).toEqual([
      "Withdraw approval #56: done",
      "Janitor row cfg-1a2b: failed: row_still_listed",
      "Delete local branch feature/cheer-sh: done",
      "Delete feature/cheer-sh on origin: skipped",
      "File a Loomwright finding at /data/loomwright-findings/x\\u202e.md: done",
    ]);
    expect(steps.map((s) => s.dataset.outcome)).toEqual(["done", "failed", "done", "skipped", "done"]);
  });

  it("a 409 plan_changed reads the plan again, says nothing was done, and asks for a fresh confirm (the remote choice cleared)", async () => {
    const answers: ApiResult<DiscardResponse>[] = [{ ok: false, status: 409, body: { error: "plan_changed" } }, ok(DONE)];
    const { planCalls, discardCalls } = draw({ plans: [plan(), plan({ plan_id: "plan-2", approvals: [56, 57] })], answer: () => answers.shift() as ApiResult<DiscardResponse> });
    await openConfirm();
    fireEvent.click(screen.getByTestId("discard-remote-toggle"));
    fireEvent.click(screen.getByTestId("discard-remote-confirm-yes"));
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-note").textContent).toContain("The plan changed since it was read, and nothing was done."));
    expect(planCalls).toHaveBeenCalledTimes(2);
    expect(discardCalls).toHaveBeenCalledTimes(1);
    expect(lines("discard-plan-approvals")).toEqual(["#56", "#57"]);
    expect((screen.getByTestId("discard-remote-toggle") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(discardCalls).toHaveBeenCalledTimes(2));
    expect(discardCalls.mock.calls[1]?.[1]).toEqual({ plan_id: "plan-2", remote: false });
  });

  it("another refusal stays in the confirm with its words; a lost connection never claims nothing was done", async () => {
    draw({ answer: { ok: false, status: 409, body: { error: "discard_running" } } });
    await openConfirm();
    fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("discard-attempt-error").textContent).toBe("Nothing was discarded: A discard in this workspace is already running."));
    expect(screen.getByTestId("discard-attempt-confirm")).toBeTruthy();
    const lost = discardErrorText({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } });
    expect(lost).toContain("can't tell what was discarded");
    expect(lost).not.toContain("Nothing was discarded");
    expect(discardErrorText({ ok: false, status: 409, body: { error: "resume_queued" } })).toBe("Nothing was discarded: Resume queued.");
  });

  it("stepText escapes an unknown step and outcome", () => {
    expect(stepText({ step: `odd${ESC}` as never, target: "t", outcome: `failed: x${RLO}` })).toBe("odd\\x1b t: failed: x\\u202e");
  });
});

describe("the calls", () => {
  it("the plan read is GET …/discard-plan with the run id a param and the query exactly {agent, checkout}; a body that is no plan is a failed read", async () => {
    const fake = fakeBridge();
    fake.route("GET /automate/paused-runs/:run_id/discard-plan", () => ok(plan()));
    const result = await readDiscardPlan(fake.bridge, run());
    expect(result.ok).toBe(true);
    const req = fake.requestsTo("GET /automate/paused-runs/:run_id/discard-plan")[0]?.req;
    expect(req?.params).toEqual({ run_id: "automate-2026-11-17-001" });
    expect(req?.query).toEqual({ agent: "mason", checkout: "/Users/owner/code/sandbox" });
    expect(req?.body).toBeUndefined();
    fake.route("GET /automate/paused-runs/:run_id/discard-plan", () => ok({ plan_id: "x" }));
    expect(await readDiscardPlan(fake.bridge, run())).toEqual({ ok: false, status: 200, body: { error: "invalid_response" } });
  });

  it("the Discard is POST …/discard with exactly {agent, checkout, plan_id, remote}; a throw is a failed call", async () => {
    const fake = fakeBridge();
    fake.route("POST /automate/paused-runs/:run_id/discard", () => ok(DONE));
    await discardAttempt(fake.bridge, run(), { plan_id: "plan-1", remote: false });
    const req = fake.requestsTo("POST /automate/paused-runs/:run_id/discard")[0]?.req;
    expect(req?.params).toEqual({ run_id: "automate-2026-11-17-001" });
    expect(req?.body).toEqual({ agent: "mason", checkout: "/Users/owner/code/sandbox", plan_id: "plan-1", remote: false });
    expect(Object.keys(req?.body as object)).toHaveLength(4);
    const throwing = { ...fake.bridge, request: () => Promise.reject(new Error("boom")) };
    const failed = await discardAttempt(throwing, run(), { plan_id: "plan-1", remote: true });
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(0);
  });
});

describe("on the Parked run card", () => {
  const AGENT = { id: "mason", name: "Mason" };
  const calls = (): DiscardCalls => ({ plan: vi.fn(async () => ok(plan())), discard: vi.fn(async () => ok(DONE)) });

  it("no onDiscard: no Discard attempt; with it: the button, off while the run is live or queued or the kernel is away", () => {
    const onResume = vi.fn(async () => ok({ queue_id: 1 }));
    const { rerender } = render(
      <ul>
        <ParkedRunCard run={run()} agent={AGENT} offline={false} onResume={onResume} />
      </ul>,
    );
    expect(screen.queryByTestId("discard-attempt-open")).toBeNull();
    rerender(
      <ul>
        <ParkedRunCard run={run()} agent={AGENT} offline={false} onResume={onResume} onDiscard={calls()} />
      </ul>,
    );
    expect((screen.getByTestId("discard-attempt-open") as HTMLButtonElement).disabled).toBe(false);
    for (const blocked of ["run_live", "resume_queued", "continuation_queued"] as const) {
      rerender(
        <ul>
          <ParkedRunCard run={run({ blocked })} agent={AGENT} offline={false} onResume={onResume} onDiscard={calls()} />
        </ul>,
      );
      expect((screen.getByTestId("discard-attempt-open") as HTMLButtonElement).disabled).toBe(true);
    }
    rerender(
      <ul>
        <ParkedRunCard run={run({ blocked: "no_kernel_run" })} agent={AGENT} offline={true} onResume={onResume} onDiscard={calls()} />
      </ul>,
    );
    expect((screen.getByTestId("discard-attempt-open") as HTMLButtonElement).disabled).toBe(true);
  });

  it("while a Discard of the checkout runs (blocked: discard_running), Discard attempt, Resume and Reply are off and the card says why in plain words", () => {
    const onResume = vi.fn(async () => ok({ queue_id: 1 }));
    const onReply = vi.fn(async () => ok({ queue_id: 2 }));
    const ended = { last_session: { id: 226, status: "completed", message: "Should I redo it?" } } as const;
    const wired = calls();
    // The control: with nothing blocking, the same run offers all three.
    const { rerender } = render(
      <ul>
        <ParkedRunCard run={run(ended)} agent={AGENT} offline={false} onResume={onResume} onReply={onReply} onDiscard={wired} />
      </ul>,
    );
    expect((screen.getByTestId("discard-attempt-open") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("parked-run-resume") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("parked-run-reply")).toBeTruthy();
    expect(screen.queryByTestId("parked-run-blocked")).toBeNull();
    rerender(
      <ul>
        <ParkedRunCard run={run({ ...ended, blocked: "discard_running" })} agent={AGENT} offline={false} onResume={onResume} onReply={onReply} onDiscard={wired} />
      </ul>,
    );
    expect((screen.getByTestId("discard-attempt-open") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("parked-run-resume") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("parked-run-reply")).toBeNull();
    expect(screen.getByTestId("parked-run-blocked").textContent).toBe(DISCARD_RUNNING_TEXT);
    fireEvent.click(screen.getByTestId("discard-attempt-open"));
    fireEvent.click(screen.getByTestId("parked-run-resume"));
    expect(wired.plan).not.toHaveBeenCalled();
    expect(onResume).not.toHaveBeenCalled();
  });

  it("the card's confirm lives in its foot and its Discard sends through the wired calls", async () => {
    const wired = calls();
    render(
      <ul>
        <ParkedRunCard run={run()} agent={AGENT} offline={false} onResume={vi.fn(async () => ok({ queue_id: 1 }))} onDiscard={wired} />
      </ul>,
    );
    fireEvent.click(screen.getByTestId("discard-attempt-open"));
    await waitFor(() => expect(screen.getByTestId("parked-run-foot").contains(screen.getByTestId("discard-attempt-confirm"))).toBe(true));
    await act(async () => {
      fireEvent.click(screen.getByTestId("discard-attempt-confirm-yes"));
    });
    expect(wired.discard).toHaveBeenCalledTimes(1);
  });
});
