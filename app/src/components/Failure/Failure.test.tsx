// @vitest-environment jsdom
// D240: a failure's sentence, its actual error one click away, and the record of it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult, KernelUnreachableReason } from "../../api/contract";
import { FailureLine, FailureText, HIDE_ERROR, SHOW_ERROR } from "./Failure";
import { MAX_WAITING, createFailureLog, failed, installFailureLog } from "./failure-log";
import { type FailedStep, type FailureReport, asSentence, failureOf, readFailureOf, recordOf, reportText, safeWords } from "./failure-model";

const STEP: FailedStep = { action: "Retire a run", request: "POST /automate/paused-runs/:run_id/retire", undone: "nothing was retired", check: "Look at the run first." };
const AT = new Date("2026-12-28T09:12:00.000Z");
const lost = (reason: KernelUnreachableReason): ApiResult<unknown> => ({ ok: false, status: 0, connection: { state: "unreachable", reason } });
const no = (status: number, body: { error: string; message?: string }): ApiResult<unknown> => ({ ok: false, status, body });

afterEach(() => {
  cleanup();
  installFailureLog(undefined);
});

describe("the sentence", () => {
  it.each(["daemon_not_running", "api_info_unreadable", "token_unavailable"] as const)("%s: nothing left the app, so nothing was done", (reason) => {
    expect(failureOf(lost(reason), STEP, AT)).toEqual({ text: "Couldn't reach the kernel, so nothing was retired.", report: { action: STEP.action, request: STEP.request, at: AT.toISOString(), happened: "no", code: reason } });
  });

  it.each([
    ["a deadline", lost("timeout"), "The kernel took too long to answer"],
    ["a lost connection", lost("connection_failed"), "The kernel didn't answer"],
    ["one call's dropped connection", lost("connection_dropped"), "The connection to the kernel broke off"],
    ["a failure inside the kernel", no(500, { error: "internal_error" }), "Something failed inside the kernel"],
    ["a yes nobody can read", { ok: true, status: 200, body: {} } as ApiResult<unknown>, "Studio couldn't read the kernel's answer"],
    ["an answer nobody can read", no(200, { error: "invalid_response" }), "Studio couldn't read the kernel's answer"],
  ])("%s: it may have been done, and the words never say it wasn't", (_what, result, why) => {
    const { text, report } = failureOf(result, STEP, AT);
    expect(text).toBe(`${why}, so Studio can't tell if that worked. Look at the run first.`);
    expect(report.happened).toBe("unknown");
  });

  it("a refusal: the step's own words, the kernel's, or neither, and never a code", () => {
    expect(failureOf(no(409, { error: "run_live" }), { ...STEP, refused: () => "A run is going." }).text).toBe("A run is going.");
    expect(failureOf(no(409, { error: "run_live", message: "a run is going" }), STEP).text).toBe("a run is going. Nothing was retired.");
    expect(failureOf(no(409, { error: "run_live" }), STEP).text).toBe("The kernel refused, so nothing was retired.");
    // Words that already say it was not done are not told so twice, and a hidden path never opens a sentence.
    expect(failureOf(no(409, { error: "merged", message: "Not sent: the PR had already merged" }), STEP).text).toBe("Not sent: the PR had already merged.");
    expect(failureOf(no(409, { error: "link", message: "/Users/someone/x is a link" }), STEP).text).toBe("That path is a link. Nothing was retired.");
    expect(failureOf(undefined, STEP).text).toBe("Studio couldn't ask the kernel, so nothing was retired.");
  });
});

describe("a card that had its answer already", () => {
  const card = (status: unknown) => failureOf({ ok: false, status: 409, body: { error: "approval_not_pending", status } as { error: string } }, STEP);

  it.each([
    ["approved", "Already approved."],
    ["denied", "Already denied."],
    [null, "This card no longer waits for an answer."],
  ])("%s: says so, and never that nothing was done", (status, words) => {
    const { text, report } = card(status);
    expect(text).toBe(words);
    expect(reportText(report)).toContain("Result: The card had its answer before this press");
    expect(reportText(report)).not.toMatch(/nothing/i);
  });
});

describe("a read that failed", () => {
  const step = { action: "Read System health", request: "GET /health" };
  const no = (status: number, body: object): ApiResult<unknown> => ({ ok: false, status, body }) as ApiResult<unknown>;

  it("says why, and never that something may have been done", () => {
    const lost = readFailureOf({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } }, step);
    expect(lost.why).toBe("the kernel took too long to answer");
    expect(lost.report).toMatchObject({ happened: "no", result: "Nothing was read", code: "timeout" });
    expect(readFailureOf(no(500, { error: "boom", message: "SQLITE_BUSY" }), step).why).toBe("something failed inside the kernel");
    expect(readFailureOf(undefined, step).why).toBe("Studio couldn't ask the kernel");
    expect(readFailureOf(no(409, { error: "busy" }), step).why).toBe("the kernel refused");
  });

  it("takes the screen's own words for a refusal it knows, before the kernel's", () => {
    const known = { ...step, refused: (_code: string, status: number) => (status === 404 ? "This kernel has no System health reading." : undefined) };
    expect(asSentence(readFailureOf(no(404, { error: "not_found", message: "no route" }), known).why)).toBe("This kernel has no System health reading.");
    expect(asSentence(readFailureOf(no(409, { error: "busy", message: "another read is running." }), known).why)).toBe("Another read is running.");
  });
});

describe("FailureText", () => {
  it("draws nothing without a failure, words alone without an actual error, and both with one", () => {
    const { container, rerender } = render(<FailureText failure={null} testId="said" />);
    expect(container.textContent).toBe("");
    rerender(<FailureText failure={{ text: "Pick a folder first." }} testId="said" />);
    expect(screen.getByTestId("said").textContent).toBe("Pick a folder first.");
    expect(screen.queryByRole("button", { name: SHOW_ERROR })).toBeNull();
    rerender(<FailureText failure={failureOf(lost("timeout"), STEP, AT)} className="note" testId="said" />);
    expect(screen.getByRole("alert").className).toBe("note");
    fireEvent.click(screen.getByRole("button", { name: SHOW_ERROR }));
    expect(document.body.textContent).toContain("timeout");
  });
});

describe("the actual error", () => {
  const { report, text } = failureOf(no(409, { error: "run_live", message: "ask owner@example.test about /Users/someone/key.txt, ghp_0123456789abcdefABCDEF" }), STEP, AT);

  it("carries no address, path or key, however long the text is", () => {
    expect(report.said).toBe("ask [address] about [path], [hidden]");
    // The kernel's words are the sentence too when the step has none of its own: cleaned the same way.
    expect(text).toBe("ask [address] about [path], [hidden]. Nothing was retired.");
    expect(safeWords("run automate-2026-12-09-005520 is live")).toBe("run automate-2026-12-09-005520 is live");
    // A key of letters only or digits only is hidden too; words joined by separators are not.
    expect(safeWords(`key ${"fake".repeat(6)} refused`)).toBe("key [hidden] refused");
    expect(safeWords(`key ${"1234".repeat(6)} refused`)).toBe("key [hidden] refused");
    expect(safeWords("see docs/architecture/app-overview.md")).toBe("see docs/architecture/app-overview.md");
    expect(safeWords("needs_confirmation_before_running")).toBe("needs_confirmation_before_running");
    expect(safeWords("x".repeat(5000)).length).toBeLessThanOrEqual(301);
    expect(safeWords("a\u202eb\nc")).not.toContain("\u202e");
  });

  it("opens on a press, not before, names itself, and Escape closes it with focus on the icon", () => {
    render(<FailureLine report={report}><p role="status">Nope.</p></FailureLine>);
    expect(screen.queryByTestId("failure-details")).toBeNull();
    const icon = screen.getByRole("button", { name: SHOW_ERROR });
    expect(icon.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(icon);
    const details = screen.getByRole("group", { name: "The actual error" });
    expect(details.textContent).toContain("run_live (status 409)");
    expect(details.textContent).toContain("Nothing was done");
    expect(screen.getByRole("button", { name: HIDE_ERROR }).getAttribute("aria-controls")).toBe(details.id);
    // The sentence is all that is announced.
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toEqual(["Nope.", ""]);
    fireEvent.keyDown(screen.getByTestId("failure-copy"), { key: "Escape" });
    fireEvent.keyDown(details, { key: "Escape" });
    expect(screen.queryByTestId("failure-details")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("failure-info"));
  });

  it("a line without a report has no icon", () => {
    render(<FailureLine report={undefined}><p>Fine.</p></FailureLine>);
    expect(screen.queryByTestId("failure-info")).toBeNull();
  });

  it("copies line by line what it shows", () => {
    expect(reportText(report).split("\n")).toEqual([
      "Step: Retire a run",
      expect.stringMatching(/^When: .*2026/),
      "Result: Nothing was done",
      "Error: run_live (status 409)",
      "Request: POST /automate/paused-runs/:run_id/retire",
      "Answer: ask [address] about [path], [hidden]",
    ]);
  });
});

describe("the record", () => {
  const report = (n: number): FailureReport => ({ action: `Step ${"i".repeat(n)}`, happened: "no", at: AT.toISOString(), code: "busy" });

  it("takes codes and the app's own words, never what was answered", () => {
    const { report: full } = failureOf(no(409, { error: "Odd Code!", message: "secret words" }), STEP, AT);
    expect(recordOf(full)).toEqual({ action: "Retire a run", happened: "no", code: "other", at: AT.toISOString(), request: STEP.request, status: 409 });
  });

  it("waits while the kernel is gone, goes once it is back, in order, and reports no failure of its own", async () => {
    let up = false;
    const sent: string[] = [];
    const request = vi.fn(async (req: ApiRequest): Promise<ApiResult<unknown>> => {
      if (!up) return lost("daemon_not_running");
      sent.push((req.body as { action: string }).action);
      return { ok: true, status: 200, body: {} };
    });
    const log = createFailureLog({ request });
    log.keep(report(1));
    await log.flush();
    log.keep(report(2));
    await log.flush();
    expect(sent).toEqual([]);
    up = true;
    await log.flush();
    expect(sent).toEqual(["Step i", "Step ii"]);
    await log.flush();
    expect(sent).toHaveLength(2);
  });

  it("drops one the kernel refuses, and holds at most so many", async () => {
    const refuse = vi.fn(async (): Promise<ApiResult<unknown>> => no(400, { error: "invalid_body" }));
    const log = createFailureLog({ request: refuse });
    log.keep(report(1));
    await log.flush();
    await log.flush();
    expect(refuse).toHaveBeenCalledTimes(1);

    const down = createFailureLog({ request: async () => Promise.reject(new Error("ipc")) });
    for (let i = 0; i < MAX_WAITING + 5; i += 1) down.keep(report(1));
    await expect(down.flush()).resolves.toBeUndefined();
  });

  it("`failed` keeps what it words, once", () => {
    const keep = vi.fn();
    installFailureLog({ keep, flush: async () => undefined });
    const failure = failed(lost("timeout"), STEP);
    expect(keep).toHaveBeenCalledExactlyOnceWith(failure.report);
  });
});
