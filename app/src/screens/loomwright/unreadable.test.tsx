// @vitest-environment jsdom
// What a Loomwright page says when the kernel's answer didn't come (D240): why in plain words, never a request, a status or
// a code in the sentence, and the actual error behind the info icon, which stays open while the page reads again.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, StudioBridge } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { installFailureLog } from "../../components/Failure/failure-log";
import { ReadOf } from "../../components/Failure/ReadFailure";
import type { FailureReport } from "../../components/Failure/failure-model";
import { type FakeBridge, fakeBridge } from "../../store/fake-bridge";
import { LaneLimit } from "./LaneLimit";
import { LaneRuns } from "./LaneRuns";
import { LaneWatchdog } from "./LaneWatchdog";
import { LanesTab } from "./LanesTab";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { MachineWatch } from "./MachineWatch";
import { ManagerAnswers } from "./ManagerAnswers";
import { ManagerStatus } from "./ManagerStatus";
import { ReadyCheck } from "./ReadyCheck";
import { RequirementPreview } from "./RequirementPreview";
import { RequirementsTab } from "./RequirementsTab";
import { RunLimit } from "./RunLimit";
import { RunMetrics } from "./RunMetrics";
import { RunQueueTab } from "./RunQueue";
import { RunsTab } from "./RunsTab";
import { StandingAnswers } from "./StandingAnswers";
import { UpdateLoomwright } from "./UpdateLoomwright";
import { row, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  installFailureLog(undefined);
  window.location.hash = "";
});

const TIMEOUT: ApiResult<never> = { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } };
const LOST: ApiResult<never> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };
const DROPPED: ApiResult<never> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_dropped" } };
const NOT_RUNNING: ApiResult<never> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
const BROKEN: ApiResult<never> = { ok: false, status: 500, body: { error: "boom_code", message: "db locked at /Users/someone/secret" } };
const NO: ApiResult<never> = { ok: false, status: 409, body: { error: "busy_code", message: "Another check is still running." } };

const data = workspace(5);
const tab = { workspace: 5, data, reload: () => undefined, pollMs: 10, args: {}, action: null } as const;

/** Each page or row, the read it stands on and where it says so. */
const PAGES: readonly (readonly [string, string, string, (api: StudioBridge) => ReactElement])[] = [
  ["the ready check", "GET /loomwright/workspaces/:id/ready-check", "loomwright-ready", (api) => <ReadyCheck api={api} workspace={5} pollMs={10} />],
  ["the Manager", "GET /loomwright/workspaces/:id/manager", "loomwright-manager", (api) => <ManagerStatus api={api} workspace={5} pollMs={10} />],
  ["the update", "GET /loomwright/plugin-update", "loomwright-update", (api) => <UpdateLoomwright api={api} pollMs={10} />],
  ["the Manager's answers", "GET /loomwright/workspaces/:id/manager/answers", "loomwright-answers-state", (api) => <ManagerAnswers api={api} workspace={5} pollMs={10} />],
  ["the standing answers", "GET /standing-answers", "loomwright-settings-standing-state", (api) => <StandingAnswers api={api} workspace={5} pollMs={10} />],
  ["the run queue", "GET /automate/run-queue", "loomwright-queue-state", (api) => <RunQueueTab {...tab} api={api} />],
  ["the runs", "GET /loomwright/workspaces/:id/automate-runs", "loomwright-automate-runs-state", (api) => <RunsTab {...tab} api={api} />],
  ["the requirements", "GET /loomwright/workspaces/:id/requirements", "lw-req-state", (api) => <RequirementsTab {...tab} api={api} />],
  ["the lanes", "GET /loomwright/workspaces/:id/lanes", "lanes-state", (api) => <LanesTab {...tab} api={api} />],
  ["a run's lanes", "GET /loomwright/workspaces/:id/lanes/:run_id", "lanes-state", (api) => <LanesTab {...tab} args={{ run: "automate-1" }} api={api} />],
  ["the lanes on the queue", "GET /loomwright/workspaces/:id/lanes", "loomwright-lanes-stale", (api) => <LaneRuns api={api} workspace={5} pollMs={10} />],
  ["the run limit", "GET /automate/run-queue", "loomwright-run-limit-state", (api) => <RunLimit api={api} pollMs={10} />],
  ["the lane limit", "GET /automate/lane-limit", "loomwright-lane-limit-state", (api) => <LaneLimit api={api} pollMs={10} />],
  ["the stuck lanes setting", "GET /automate/lane-watchdog", "loomwright-lane-watchdog-state", (api) => <LaneWatchdog api={api} pollMs={10} />],
  ["the machine watch", "GET /loomwright/machine-watch", "loomwright-watch-state", (api) => <MachineWatch api={api} pollMs={10} />],
  ["a run's figures", "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics", "loomwright-run-metrics-state", (api) => <RunMetrics api={api} workspace={5} runId="automate-1" />],
  ["a requirement file", "GET /loomwright/workspaces/:id/requirements/file", "lw-req-preview-unread", (api) => <RequirementPreview api={api} workspace={5} file={{ path: "a.md", place: "meta" }} />],
  ["the overview", "GET /loomwright/overview", "loomwright-overview-state", (api) => <LoomwrightScreen api={api} registry={createCommandRegistry()} pollMs={10} />],
];

/** Every read fails the same way: the pages stand on several. */
function kernel(answer: ApiResult<never>, route: string): FakeBridge {
  const fake = fakeBridge();
  fake.route(route, () => answer);
  return fake;
}

describe.each(PAGES)("%s", (name, route, testId, page) => {
  it.each([
    ["took too long", TIMEOUT, /the kernel took too long to answer/i, "timeout"],
    ["failed inside", BROKEN, /something failed inside the kernel/i, "boom_code (status 500)"],
    ["refused", NO, /Another check is still running/, "busy_code (status 409)"],
  ] as const)("the kernel %s", async (_how, answer, words, code) => {
    const fake = kernel(answer, route);
    render(page(fake.bridge));
    // Until the first answer the same place says it is reading.
    await waitFor(() => expect(screen.getByTestId(testId).textContent).toMatch(words));
    const line = screen.getByTestId(testId);
    expect(line.textContent).not.toMatch(/GET |POST |\b[45]\d\d\b|boom_code|busy_code|secret/);
    const beside = line.closest(".failure-line") ?? line;
    fireEvent.click(beside.querySelector('[data-testid="failure-info"]') as HTMLElement);
    const details = (): string => (screen.getByTestId(testId).closest(".failure-line") ?? screen.getByTestId(testId)).querySelector('[data-testid="failure-details"]')?.textContent ?? "";
    expect(details()).toContain(code);
    expect(details()).toContain(route);
    expect(details()).toContain("Nothing was read");
    expect(details()).not.toContain("secret");
    // The page reads again and again: what the owner opened stays open.
    await act(async () => void (await new Promise((r) => setTimeout(r, 60))));
    expect(details()).toContain(code);
  });

  it.each([
    ["lost the connection", LOST, /the kernel didn't answer/i],
    ["isn't running", NOT_RUNNING, /couldn't reach the kernel/i],
  ] as const)("the kernel %s: the window's band says so for every page, so here the words have no icon and no record", async (_how, answer, words) => {
    const kept: FailureReport[] = [];
    installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
    render(page(kernel(answer, route).bridge));
    await waitFor(() => expect(screen.getByTestId(testId).textContent).toMatch(words));
    const line = (screen.getByTestId(testId).closest(".failure-line") ?? screen.getByTestId(testId)) as HTMLElement;
    expect(line.querySelector('[data-testid="failure-info"]')).toBeNull();
    expect(kept.filter((k) => k.request === route)).toEqual([]);
  });

  it("one read's connection dropped while the kernel is there: its details open and it is recorded", async () => {
    const kept: FailureReport[] = [];
    installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
    render(page(kernel(DROPPED, route).bridge));
    await waitFor(() => expect(screen.getByTestId(testId).textContent).toMatch(/the connection to the kernel broke off/i));
    const line = screen.getByTestId(testId);
    fireEvent.click((line.closest(".failure-line") ?? line).querySelector('[data-testid="failure-info"]') as HTMLElement);
    expect(screen.getByTestId("failure-details").textContent).toContain("connection_dropped");
    // Two pages can stand on one read: its failure is kept once, by the first of them.
    const first = PAGES.find((p) => p[1] === route)?.[0] === name;
    expect(kept.filter((k) => k.request === route)).toEqual(first ? [expect.objectContaining({ code: "connection_dropped", happened: "no" })] : []);
  });
});

it("keeps one record of a read that fails again and again", async () => {
  const kept: FailureReport[] = [];
  installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
  const fake = kernel({ ok: false, status: 500, body: { error: "again_and_again" } }, "GET /automate/lane-limit");
  render(<LaneLimit api={fake.bridge} pollMs={5} />);
  await waitFor(() => expect(fake.requestsTo("GET /automate/lane-limit").length).toBeGreaterThan(3));
  cleanup();
  render(<LaneLimit api={fake.bridge} pollMs={5} />);
  await screen.findByTestId("loomwright-lane-limit-state");
  await waitFor(() => expect(kept).toEqual([expect.objectContaining({ code: "again_and_again", request: "GET /automate/lane-limit" })]));
});

const METRICS = "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics";
/** Two runs of one project and a run of another, whose reads all fail the same way at once. */
function siblings(answer: ApiResult<never>): FailureReport[] {
  const kept: FailureReport[] = [];
  installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
  const fake = kernel(answer, METRICS);
  render(
    <>
      <RunMetrics api={fake.bridge} workspace={5} runId="automate-7" />
      <RunMetrics api={fake.bridge} workspace={5} runId="automate-8" />
      <ReadOf.Provider value="6">
        <RunMetrics api={fake.bridge} workspace={6} runId="automate-8" />
      </ReadOf.Provider>
    </>,
  );
  return kept;
}
const allSaid = (): Promise<void> => waitFor(() => expect(screen.getAllByTestId("failure-info")).toHaveLength(3));

it("keeps a refusal about each run and each project", async () => {
  const kept = siblings({ ok: false, status: 409, body: { error: "run_busy", message: "This run is busy." } });
  await allSaid();
  await waitFor(() => expect(kept).toHaveLength(3));
  // What was read tells them apart, and is never in the record.
  expect(JSON.stringify(kept)).not.toContain("automate-8");
});

it.each([
  ["no answer", { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } } as ApiResult<never>, "timeout"],
  ["a failure inside the kernel", { ok: false, status: 503, body: { error: "starting_up" } } as ApiResult<never>, "starting_up"],
])("keeps an outage once, however many runs it hits: %s", async (_how, answer, code) => {
  // Later than the cases above, so none of them told this one already.
  const now = Date.now;
  vi.spyOn(Date, "now").mockImplementation(() => now() + 10 * 60_000);
  const kept = siblings(answer);
  await allSaid();
  // The words show a moment before the record is written; the empty act lets a second record show up too, if there is one.
  await waitFor(() => expect(kept).not.toHaveLength(0));
  await act(async () => undefined);
  expect(kept).toEqual([expect.objectContaining({ code, request: METRICS })]);
});

it("a page that moves to another run tells that run's refusal as a new one", async () => {
  const kept: FailureReport[] = [];
  installFailureLog({ keep: (r) => void kept.push(r), flush: async () => undefined });
  const fake = kernel({ ok: false, status: 409, body: { error: "run_moved" } }, METRICS);
  const { rerender } = render(<RunMetrics api={fake.bridge} workspace={5} runId="automate-7" />);
  await waitFor(() => expect(kept).toHaveLength(1));
  rerender(<RunMetrics api={fake.bridge} workspace={5} runId="automate-8" />);
  await waitFor(() => expect(kept).toHaveLength(2));
});

it("an overview shown from an earlier read says why the last one failed", async () => {
  const fake = fakeBridge();
  let answer: ApiResult<unknown> = { ok: true, status: 200, body: { workspaces: [row(1, { running: { loomwright: { state: "live", run_ids: ["automate-9"] }, sessions: [] }, readiness: { ...row(1).readiness, running: true } })] } };
  fake.route("GET /loomwright/overview", () => answer);
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
  await waitFor(() => expect(screen.getAllByTestId("loomwright-row")).toHaveLength(1));
  answer = NO;
  const line = await screen.findByTestId("loomwright-overview-stale", {}, { timeout: 4_000 });
  expect(line.textContent).toMatch(/Another check is still running/);
  expect(line.textContent).not.toMatch(/did not answer/);
});
