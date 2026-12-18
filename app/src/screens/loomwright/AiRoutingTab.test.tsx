// @vitest-environment jsdom
// D147: the AI routing tab, read only. It shows each step grouped by stage, what it runs on and why in words, the
// providers this Mac has with what this repo allows, and the can't-run setting; it shows why on an install that
// doesn't report routing, and it never writes anything (no PUT, no POST).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AiRoutingView, DetectResponse, RoutingSeat, RoutingStatus } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { AiRoutingSummaryRow, AiRoutingTab } from "./AiRoutingTab";
import { STAGES, routingSummary, stageSummary, whyOf } from "./ai-routing-model";
import { workspace as workspaceRead } from "./test-fixtures";

afterEach(cleanup);

const READ = ["plan_reviewer", "orchestrator", "rubric_grader", "heal_voter", "refute", "drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "postmortem_classifier", "dreaming_analysis", "capability_check", "red_team", "code_reviewer", "product_owner"];
const WRITE = ["worker", "heal_fix", "drain_fix"];

const seat = (id: string, over: Partial<RoutingSeat> = {}): RoutingSeat => ({ id, kind: WRITE.includes(id) ? "write" : "read", provider: "claude", model: null, source: "default", reason: null, on_unavailable: "fallback_to_default", configured: null, ...over });

function status(over: Record<string, Partial<RoutingSeat>> = {}, top: Partial<RoutingStatus> = {}): RoutingStatus {
  return { repo: "acme/widgets", routing_state: "absent", on_unavailable: null, grants: [], write_grants: {}, requested: [], seats: [...READ, ...WRITE].map((id) => seat(id, over[id])), ...top };
}

const available = (s: RoutingStatus): AiRoutingView => ({ state: "available", status: s, plugin_version: "18.29.0" });

const detect = (ai: { id: string; found: boolean; version?: string; login?: "logged_in" | "not_logged_in" | "unknown" | null }[]): DetectResponse =>
  ({
    checked_at: "2026-12-18T10:00:00.000Z",
    shell_ok: true,
    ai: ai.map((a) => ({ id: a.id, name: a.id, kind: "routed", found: a.found, dir: a.found ? "/opt/bin" : null, version: a.version ?? null, login: a.login ?? null })),
    tools: [],
    env: [],
    files: [],
    mcp_servers: [],
    apps: [],
    models: {},
  }) as unknown as DetectResponse;

function kernel(first: AiRoutingView, mac: DetectResponse = detect([{ id: "claude", found: true, version: "2.1.0", login: "logged_in" }])): FakeBridge & { state: { routing: AiRoutingView; fresh: number; writes: number } } {
  const fake = fakeBridge() as FakeBridge & { state: { routing: AiRoutingView; fresh: number; writes: number } };
  fake.state = { routing: first, fresh: 0, writes: 0 };
  fake.route("GET /loomwright/workspaces/:id/ai-routing", (req) => {
    if ((req.query as { fresh?: string } | undefined)?.fresh === "1") fake.state.fresh += 1;
    return ok({ workspace_id: 5, routing: fake.state.routing });
  });
  fake.route("GET /detect", () => ok(mac));
  return fake;
}

const mount = (fake: FakeBridge) => render(<AiRoutingTab api={fake.bridge} workspace={5} data={workspaceRead(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);

describe("the AI routing tab", () => {
  it("shows every step in its stage, in run order, with what it does, what it runs on and why", async () => {
    mount(kernel(available(status())));
    const plan = await screen.findByTestId("loomwright-routing-stage-plan");
    expect(within(plan).getByRole("heading").textContent).toBe("Plan");
    for (const stage of STAGES) {
      const panel = screen.getByTestId(`loomwright-routing-stage-${stage.id}`);
      expect(Array.from(panel.querySelectorAll("li")).map((li) => li.getAttribute("data-testid"))).toEqual(stage.seats.map((s) => `loomwright-routing-step-${s}`));
    }
    const worker = screen.getByTestId("loomwright-routing-step-worker");
    expect(worker.textContent).toBe("Edits the code for each taskEdits codeClaudeLoomwright's default");
    expect(worker.getAttribute("title")).toBe("Loomwright step: worker");
    // Only the three write steps carry the badge.
    expect(Array.from(document.querySelectorAll(".loomwright-routing-step")).filter((li) => li.textContent?.includes("Edits code")).map((li) => li.getAttribute("data-testid"))).toEqual(["worker", "heal_fix", "drain_fix"].map((s) => `loomwright-routing-step-${s}`));
    expect(screen.getByTestId("loomwright-routing-stage-pr").textContent).toContain("Once the PR is open · All on Claude");
    expect(screen.getByTestId("loomwright-routing-intro").textContent).toMatch(/^acme\/widgets/);
  });

  it("says why a step isn't where the project asked, in words, never a code", async () => {
    const s = status(
      {
        refute: { provider: "grok", model: "grok-4", source: "config", configured: "grok:grok-4" },
        drain_fix: { provider: "claude", source: "config", reason: "write_not_granted", configured: "grok" },
        drain_reviewer: { provider: "claude", source: "config", reason: "provider_not_granted", configured: ["cursor:gpt-5", "claude"] },
        red_team: { provider: null, source: "config", reason: "provider_unavailable_strict", configured: "gemini", on_unavailable: "strict" },
      },
      { routing_state: "present", on_unavailable: "strict", grants: ["grok"], requested: ["grok", "cursor"] },
    );
    mount(kernel(available(s)));
    expect((await screen.findByTestId("loomwright-routing-step-refute")).textContent).toContain("Grok · grok-4Set for this project");
    expect(screen.getByTestId("loomwright-routing-step-drain_fix").textContent).toContain("Uses Claude: Grok isn't allowed to edit code here");
    expect(screen.getByTestId("loomwright-routing-step-drain_fix").getAttribute("data-tone")).toBe("fallback");
    expect(screen.getByTestId("loomwright-routing-step-drain_reviewer").textContent).toContain("Uses Claude: Cursor isn't allowed for this repo");
    const red = screen.getByTestId("loomwright-routing-step-red_team");
    expect(red.textContent).toContain("StoppedStops: Gemini isn't installed where runs start, and Strict is on");
    expect(red.getAttribute("data-tone")).toBe("stopped");
    expect(screen.getByTestId("loomwright-routing-stage-self-heal").textContent).toContain("3 on Claude · 1 on Grok");
    expect(screen.getByTestId("loomwright-routing-unavailable-now").textContent).toBe("Stop the step and tell me. Set for this project.");
    expect(document.body.textContent).not.toMatch(/provider_not_granted|write_not_granted|_strict/);
  });

  it("lists the providers that apply, with what this repo allows; the rest are one quiet line", async () => {
    const s = status({}, { grants: ["grok"], write_grants: { drain_fix: ["grok"] }, requested: ["grok", "cursor"] });
    const mac = detect([
      { id: "claude", found: true, version: "2.1.0", login: "logged_in" },
      { id: "grok", found: true, version: "0.9.1", login: null },
      { id: "cursor-agent", found: false },
      { id: "codex", found: false },
      { id: "gemini", found: false },
      { id: "copilot", found: false },
    ]);
    mount(kernel(available(s), mac));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-provider-grok").textContent).toContain("Installed · 0.9.1"));
    const list = screen.getByTestId("loomwright-routing-providers");
    expect(Array.from(list.querySelectorAll("li")).map((li) => li.getAttribute("data-testid"))).toEqual(["loomwright-routing-provider-claude", "loomwright-routing-provider-grok", "loomwright-routing-provider-cursor"]);
    expect(screen.getByTestId("loomwright-routing-provider-claude").textContent).toBe("ClaudeInstalled · 2.1.0 · Logged inAlways allowed");
    expect(screen.getByTestId("loomwright-routing-provider-grok").textContent).toContain("Allowed · may edit code");
    expect(screen.getByTestId("loomwright-routing-provider-cursor").textContent).toContain("Asked for, not allowed");
    expect(screen.getByTestId("loomwright-routing-providers-absent").textContent).toBe("Not on this Mac: Codex, Gemini, Copilot.");
  });

  it("an install that doesn't report routing says why, offers a fresh read, and shows nothing else", async () => {
    const fake = kernel({ state: "absent", why: "This Loomwright (18.28.0) doesn't report its AI routing. Update Loomwright to see it here.", plugin_version: "18.28.0" });
    mount(fake);
    expect((await screen.findByTestId("loomwright-routing-why")).textContent).toMatch(/18\.28\.0/);
    expect(screen.queryByTestId("loomwright-routing-providers")).toBeNull();
    expect(screen.queryByTestId("loomwright-routing-stage-plan")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-routing-absent-refresh"));
    await waitFor(() => expect(fake.state.fresh).toBe(1));
  });

  it("is read only: no control writes, and it says so", async () => {
    const fake = kernel(available(status()));
    const sent: string[] = [];
    const request = fake.bridge.request.bind(fake.bridge);
    fake.bridge.request = (async (req: { method: string; path: string }) => {
      sent.push(`${req.method} ${req.path}`);
      return request(req as never);
    }) as typeof fake.bridge.request;
    mount(fake);
    await screen.findByTestId("loomwright-routing-stage-plan");
    expect(screen.getByTestId("loomwright-routing-readonly").textContent).toMatch(/^View only for now/);
    expect(document.querySelectorAll("select, input")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("loomwright-routing-refresh"));
    await waitFor(() => expect(fake.state.fresh).toBe(1));
    expect(sent.every((r) => r.startsWith("GET "))).toBe(true);
  });
});

describe("Run settings' AI routing row", () => {
  it("says the routing in one line and links to the tab", async () => {
    render(<AiRoutingSummaryRow api={kernel(available(status({ refute: { provider: "grok" } }))).bridge} workspace={5} pollMs={10_000} />);
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-routing-now").textContent).toBe("16 of 17 steps on Claude · 1 on Grok"));
    expect(screen.getByTestId("loomwright-settings-routing-open").getAttribute("href")).toBe("#/loomwright/5/ai-routing");
  });
});

describe("the words (pure)", () => {
  it("every reason Loomwright names has words; an unknown one is still said, never dropped", () => {
    expect(whyOf(seat("worker", { reason: "provider_unavailable", configured: "codex" })).text).toBe("Uses Claude: Codex isn't installed where runs start");
    expect(whyOf(seat("worker", { reason: "config_unparseable" })).tone).toBe("fallback");
    expect(whyOf(seat("worker", { reason: "brand_new_reason" })).text).toBe("Uses Claude: brand new reason");
    expect(whyOf(seat("worker", { provider: null, reason: null })).text).toBe("Stops: Strict is on");
    expect(whyOf(seat("heal_voter", { provider: "cursor", source: "voter_provider_alias" })).text).toBe("Set by the self-heal second-review setting");
  });

  it("summaries count by provider", () => {
    expect(stageSummary([seat("worker")])).toBe("On Claude");
    expect(stageSummary([seat("a", { provider: null }), seat("b")])).toBe("1 stopped · 1 on Claude");
    expect(routingSummary(status())).toBe("All 17 steps on Claude");
    // Each outcome off Claude gets its own count (review of #534): never one total over a joined list.
    expect(routingSummary(status({ refute: { provider: "grok" }, red_team: { provider: null } }))).toBe("15 of 17 steps on Claude · 1 on Grok · 1 stopped");
    expect(routingSummary(status({ refute: { provider: "grok" }, heal_voter: { provider: "grok" }, worker: { provider: "cursor" } }))).toBe("14 of 17 steps on Claude · 2 on Grok · 1 on Cursor");
  });
});
