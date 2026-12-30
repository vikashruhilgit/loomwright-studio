// @vitest-environment jsdom
// "Ask about these results" (D287). These pin that nothing is asked without a press, that the press carries the digest of
// what was shown, that an opinion is text beside its figures or "a guess", and that "Send to product owner" only opens a
// form the owner can edit.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LoomwrightDoingAsk, LoomwrightDoingAskResponse, LoomwrightDoingProject, LoomwrightDoingResponse } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { readDraft } from "../../shell/navigation";
import { featureText, findingDraft, findingText, loomwrightProject } from "./DoingAsk";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { AT, refused } from "./test-fixtures";

const project = (id: number, over: Partial<LoomwrightDoingProject> = {}): LoomwrightDoingProject => ({ workspace_id: id, path: `/code/p${id}`, repo: `acme/p${id}`, plugin_version: "19.4.0", problem: null, is_loomwright: false, reports: [], plain_verdicts: true, new_reports: [], ...over });
const LW = project(7, { is_loomwright: true });
const FIGURE = "Risk check, p1: ran in 47 of 60 runs on record, caught something in 28.";
const view = (projects = [project(1), LW]): LoomwrightDoingResponse => ({
  projects,
  workspace: null,
  totals: [],
  features: [{ id: "risk", name: "Risk check", about: null, together: { activity: "ran", ran: 47, caught: 28, last_used: null }, apart: null, parts: [{ workspace_id: 1, state: "on", state_reason: null, runs_when: null, activity: "ran", problem: null, ran: 47, runs_on_record: 60, caught: 28, last_used: null, cost: null, verdict: null, months: null, counted_in: null }] }],
  rules: [],
  steps: [],
  reviewers: [],
  misses: [],
  rounds: [],
  trials: [],
});
const opinion = (over: Partial<LoomwrightDoingAsk> = {}): LoomwrightDoingAsk => ({ id: 3, model: "opus", status: "done", outcome: null, started_at: AT, ended_at: AT, findings: [{ finding: "Keep <b>it</b>", why: "It catches often.", figures: [FIGURE] }, { finding: "It may cost a lot", why: "", figures: [] }], tokens: 4200, figures_changed: false, ...over });
const asked = (over: Partial<LoomwrightDoingAskResponse> = {}): LoomwrightDoingAskResponse => ({ sends: { text: "THE WHOLE TEXT\nline two", digest: "d1", figures: [{ id: "F1", feature: "risk", text: FIGURE }] }, running: null, opinion: null, failed: null, ...over });

async function open(state: LoomwrightDoingAskResponse, shown = view()): Promise<FakeBridge> {
  window.location.hash = "#/loomwright/doing";
  const fake = fakeBridge();
  fake.route("GET /loomwright/doing", () => ok(shown));
  fake.route("GET /loomwright/doing/ask", () => ok(state));
  fake.route("GET /detect", () => ok({ in_use: "api-key", models: { "api-key": { rows: [{ value: "opus", resolved: "claude-opus-5-6", display_name: "Claude Opus", description: "", effort: [] }] } } }) as never);
  fake.route("POST /loomwright/doing/ask", () => ok({ id: 4 }));
  fake.route("POST /loomwright/doing/ask/stop", () => ok({ id: 4 }));
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10_000} />);
  await screen.findByTestId("doing-ask");
  await waitFor(() => expect(fake.requests.some((r) => r.req.path === "/loomwright/doing/ask")).toBe(true));
  await act(async () => {});
  return fake;
}
const posts = (fake: FakeBridge) => fake.requests.filter((r) => r.req.method === "POST").map((r) => [r.req.path, r.req.body]);

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("asking", () => {
  it("shows what will be sent, sends nothing by itself, and needs a model and a press", async () => {
    const fake = await open(asked());
    expect(screen.getByTestId("doing-ask-sends").textContent).toContain("THE WHOLE TEXT\nline two");
    expect((screen.getByTestId("doing-ask-start") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "opus" } });
    expect(posts(fake)).toEqual([]);
    await act(async () => {
      fireEvent.click(screen.getByTestId("doing-ask-start"));
    });
    expect(posts(fake)).toEqual([["/loomwright/doing/ask", { workspace: null, model: "opus", digest: "d1" }]]);
  });

  it("says why a press sent nothing", async () => {
    const fake = await open(asked());
    fake.route("POST /loomwright/doing/ask", () => refused(409, "kill_switch", "The kill switch is on, so nothing was sent."));
    fireEvent.change(await screen.findByRole("combobox", { name: "Model" }), { target: { value: "opus" } });
    await act(async () => {
      fireEvent.click(screen.getByTestId("doing-ask-start"));
    });
    expect(screen.getByTestId("doing-ask-problem").textContent).toContain("kill switch");
  });

  it("offers only Stop while one runs, and nothing to ask with no figure", async () => {
    const fake = await open(asked({ running: { id: 4, model: "opus", started_at: AT, here: true } }));
    expect(screen.queryByTestId("doing-ask-start")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("doing-ask-stop"));
    });
    expect(posts(fake).map(([path]) => path)).toEqual(["/loomwright/doing/ask/stop"]);
    cleanup();
    await open(asked({ sends: null }));
    expect(screen.getByTestId("doing-ask-none")).toBeTruthy();
    expect(screen.queryByTestId("doing-ask-start")).toBeNull();
  });
});

describe("the answer", () => {
  it("is that model's opinion as plain text, each finding with its figures or a guess", async () => {
    await open(asked({ opinion: opinion({ figures_changed: true }) }));
    const box = screen.getByTestId("doing-opinion");
    await waitFor(() => expect(box.textContent).toContain("Claude Opus's opinion"));
    expect(box.textContent).toContain("4,200 tokens");
    expect(screen.getByTestId("doing-opinion-old")).toBeTruthy();
    const [first, second] = within(box).getAllByTestId("doing-finding");
    expect(first?.textContent).toContain("Keep <b>it</b>");
    expect(first?.textContent).toContain(FIGURE);
    expect(second?.textContent).toContain("A guess");
  });

  it("says why the last one gave none, beside the earlier opinion", async () => {
    await open(asked({ opinion: opinion(), failed: opinion({ id: 4, status: "failed", outcome: "took_too_long", findings: [] }) }));
    expect(screen.getByTestId("doing-ask-ended").textContent).toContain("took too long");
    expect(screen.getByTestId("doing-opinion")).toBeTruthy();
  });
});

describe("Send to product owner", () => {
  it("opens the new-requirement form of Loomwright's own project, filled in and editable, and starts nothing", async () => {
    const fake = await open(asked({ opinion: opinion() }));
    fake.route("GET /loomwright/workspaces/:id", () => refused(404, "x", "x"));
    const link = screen.getAllByTestId("doing-send")[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("#/loomwright/7/requirements?finding=ask-3-1");
    await act(async () => {
      fireEvent.click(link);
    });
    expect(readDraft<string>(findingDraft(7, "ask-3-1"))).toContain(FIGURE);
    expect(posts(fake)).toEqual([]);
  });

  it("is on an opened feature with that feature's figures", async () => {
    await open(asked());
    expect(screen.queryByTestId("doing-send")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Risk check" }));
    expect(screen.getByTestId("doing-send").getAttribute("href")).toBe("#/loomwright/7/requirements?finding=feature-risk");
  });

  it("says what is missing when Loomwright's project isn't saved", async () => {
    await open(asked({ opinion: opinion() }), view([project(1)]));
    expect(screen.queryByTestId("doing-send")).toBeNull();
    expect(screen.getByTestId("doing-no-loomwright")).toBeTruthy();
  });

  it("picks the Loomwright project on show, else the first that opens", () => {
    const gone = project(5, { is_loomwright: true, problem: "workspace_unavailable" });
    expect(loomwrightProject([gone, LW, project(8, { is_loomwright: true })], null)).toBe(7);
    expect(loomwrightProject([LW, project(8, { is_loomwright: true })], 8)).toBe(8);
    expect(loomwrightProject([project(1), gone], 1)).toBeNull();
  });

  it("writes the finding, whose opinion it is, and its figures or that it is a guess", () => {
    const [based, guess] = opinion().findings;
    expect(findingText(based!, "Claude Opus", AT)).toMatch(/Claude Opus's opinion[^]*- Risk check, p1: ran in 47/);
    expect(findingText(guess!, "Claude Opus", AT)).toContain("so it is a guess");
    expect(featureText(view().features[0]!, [FIGURE])).toContain(`- ${FIGURE}`);
  });
});
