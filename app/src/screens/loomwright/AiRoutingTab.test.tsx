// @vitest-environment jsdom
// D147: the AI for each step section. It shows each step grouped by stage, what it runs on and why in words, the providers this
// Mac has with what this repo allows, and the can't-run setting; it shows why on an install that doesn't report
// routing. On an install that declares Loomwright's routing actions (step 3) the owner changes it: one Save for the
// steps and the setting, Allow… held on an approval card, Remove in one click. Without them it writes nothing.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AiRoutingView, AiRoutingWriteResponse, ApiResult, DetectResponse, LoomwrightActionRun, RoutingSeat, RoutingStatus, RoutingWrites } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { AiRoutingTab } from "./AiRoutingTab";
import { STAGES, choicesFor, draftOf, needsOf, routingSummary, saveBodyOf, saveCheckNote, stageSummary, whyOf } from "./ai-routing-model";
import { workspace as workspaceRead } from "./test-fixtures";

afterEach(cleanup);

const READ = ["plan_reviewer", "orchestrator", "rubric_grader", "heal_voter", "refute", "drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "postmortem_classifier", "dreaming_analysis", "capability_check", "red_team", "code_reviewer", "product_owner"];
const WRITE = ["worker", "heal_fix", "drain_fix"];

const seat = (id: string, over: Partial<RoutingSeat> = {}): RoutingSeat => ({ id, kind: WRITE.includes(id) ? "write" : "read", provider: "claude", model: null, source: "default", reason: null, on_unavailable: "fallback_to_default", configured: null, ...over });

function status(over: Record<string, Partial<RoutingSeat>> = {}, top: Partial<RoutingStatus> = {}): RoutingStatus {
  return { repo: "acme/widgets", routing_state: "absent", on_unavailable: null, grants: [], write_grants: {}, requested: [], seats: [...READ, ...WRITE].map((id) => seat(id, over[id])), ...top };
}

const READ_ONLY: RoutingWrites = { save: false, grants: false, why: "This Loomwright (18.29.0) can't change its AI routing from Studio yet. Loomwright's AI routing writes come in a release after 18.28.0; update Loomwright to change it here." };
const WRITABLE: RoutingWrites = { save: true, grants: true, why: null };

const available = (s: RoutingStatus, writes: RoutingWrites = READ_ONLY): AiRoutingView => ({ state: "available", status: s, plugin_version: "18.29.0", writes });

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

describe("the AI for each step section", () => {
  it("shows every step in its stage, in run order, with what it does, what it runs on and why", async () => {
    mount(kernel(available(status())));
    const plan = await screen.findByTestId("loomwright-routing-stage-plan");
    expect(plan.querySelector("summary")?.textContent).toBe("Plan Before any code is writtenAll 3 on Claude");
    // Folded: one line per stage until the owner opens one.
    expect(STAGES.map((st) => (screen.getByTestId(`loomwright-routing-stage-${st.id}`) as HTMLDetailsElement).open)).toEqual(STAGES.map(() => false));
    for (const stage of STAGES) {
      const panel = screen.getByTestId(`loomwright-routing-stage-${stage.id}`);
      expect(Array.from(panel.querySelectorAll("li")).map((li) => li.getAttribute("data-testid"))).toEqual(stage.seats.map((s) => `loomwright-routing-step-${s}`));
    }
    const worker = screen.getByTestId("loomwright-routing-step-worker");
    expect(worker.textContent).toBe("Edits the code for each taskEdits codeClaudeLoomwright's default");
    expect(worker.getAttribute("title")).toBe("Loomwright step: worker");
    // Only the three write steps carry the badge.
    expect(Array.from(document.querySelectorAll(".loomwright-routing-step")).filter((li) => li.textContent?.includes("Edits code")).map((li) => li.getAttribute("data-testid"))).toEqual(["worker", "heal_fix", "drain_fix"].map((s) => `loomwright-routing-step-${s}`));
    expect(screen.getByTestId("loomwright-routing-stage-pr").textContent).toContain("Once the PR is openAll 4 on Claude");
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
    // A closed stage still says that a step isn't where the project asked.
    expect(screen.getByTestId("loomwright-routing-stage-pr").querySelector("summary")?.textContent).toContain("2 not on the AI you chose");
    expect(screen.getByTestId("loomwright-routing-stage-one-off").querySelector("summary")?.textContent).toContain("1 stopped");
    expect(screen.getByTestId("loomwright-routing-stage-plan").querySelector("summary")?.textContent).not.toContain("you chose");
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

  it("an install without the routing writes is read only and says why: no control writes", async () => {
    const fake = kernel(available(status()));
    const sent: string[] = [];
    const request = fake.bridge.request.bind(fake.bridge);
    fake.bridge.request = (async (req: { method: string; path: string }) => {
      sent.push(`${req.method} ${req.path}`);
      return request(req as never);
    }) as typeof fake.bridge.request;
    mount(fake);
    await screen.findByTestId("loomwright-routing-stage-plan");
    expect(screen.getByTestId("loomwright-routing-readonly").textContent).toMatch(/^This Loomwright \(18\.29\.0\) can't change its AI routing from Studio yet/);
    expect(screen.queryByTestId("loomwright-routing-save")).toBeNull();
    expect(screen.queryByTestId("loomwright-routing-allow-grok")).toBeNull();
    expect(document.querySelectorAll("select, input")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("loomwright-routing-refresh"));
    await waitFor(() => expect(fake.state.fresh).toBe(1));
    expect(sent.every((r) => r.startsWith("GET "))).toBe(true);
  });
});

// ---- Changing it (step 3) -------------------------------------------------------------------------------------------

const GROK_MAC = detect([
  { id: "claude", found: true, version: "2.1.0", login: "logged_in" },
  { id: "grok", found: true, version: "0.9.1", login: null },
  { id: "codex", found: true, version: "0.1.0", login: null },
]);

const run = (over: Partial<LoomwrightActionRun> = {}): LoomwrightActionRun => ({
  id: 41,
  workspace_id: 5,
  action: "routing.grant",
  args: null,
  started_by: "owner",
  mode_at_start: "ask",
  approval_id: 77,
  session_id: null,
  status: "awaiting_approval",
  outcome: null,
  started_at: "2026-12-18T10:00:00.000Z",
  finished_at: null,
  ...over,
});

const refusedResult = (message: string): ApiResult<never> => ({ ok: false, status: 409, body: { error: "refused", message } }) as ApiResult<never>;

function writable(s: RoutingStatus = status(), mac: DetectResponse = GROK_MAC) {
  const fake = kernel(available(s, WRITABLE), mac);
  const sent: { method: string; path: string; body: unknown }[] = [];
  const request = fake.bridge.request.bind(fake.bridge);
  fake.bridge.request = (async (req: { method: string; path: string; body?: unknown }) => {
    if (req.method !== "GET") sent.push({ method: req.method, path: req.path, body: req.body });
    return request(req as never);
  }) as typeof fake.bridge.request;
  return { fake, sent };
}

const pick = (testId: string, value: string): void => {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
};

describe("changing the routing", () => {
  it("a step's menu lists Claude and what this Mac has; nothing saves until Save, which sends only the change", async () => {
    const { fake, sent } = writable();
    fake.route("PUT /loomwright/workspaces/:id/ai-routing", (req) => {
      fake.state.routing = available(status({ refute: { provider: "claude", source: "config", reason: "provider_not_granted", configured: "grok" } }), WRITABLE);
      return ok<AiRoutingWriteResponse>({ ok: true, runs: [], routing: fake.state.routing });
    });
    mount(fake);
    const menu = (await screen.findByTestId("loomwright-routing-pick-refute")) as HTMLSelectElement;
    expect(Array.from(menu.options).map((o) => o.textContent)).toEqual(["Claude (default)", "Grok", "Codex"]);
    // Nothing to save, so no Save bar.
    expect(screen.queryByTestId("loomwright-routing-save")).toBeNull();
    pick("loomwright-routing-pick-refute", "grok");
    expect(sent).toEqual([]);
    expect(screen.getByTestId("loomwright-routing-stage-self-heal").querySelector("summary")?.textContent).toContain("1 not saved");
    expect(screen.getByTestId("loomwright-routing-step-refute").getAttribute("data-changed")).toBe("true");
    expect(screen.getByTestId("loomwright-routing-step-unsaved-refute").textContent).toBe("Not saved yet. Now: Claude");
    expect(screen.getByTestId("loomwright-routing-needs-refute").textContent).toContain("Grok isn't allowed for this repo yet, so this step uses Claude until you allow it");
    expect(screen.getByTestId("loomwright-routing-foot-state").textContent).toBe("1 change not saved yet.");
    // Honest before the click: the check sends a test prompt to every installed tool, and Grok's measured cost.
    expect(screen.getByTestId("loomwright-routing-check-note").textContent).toContain("one short test prompt that holds no repo content");
    expect(screen.getByTestId("loomwright-routing-check-note").textContent).toContain("about 14,523 tokens");
    fireEvent.click(screen.getByTestId("loomwright-routing-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-said").textContent).toBe("Saved by Loomwright. The next run uses it."));
    expect(sent).toEqual([{ method: "PUT", path: "/loomwright/workspaces/:id/ai-routing", body: { seats: { refute: "grok" } } }]);
    expect(screen.queryByTestId("loomwright-routing-foot-state")).toBeNull();
  });

  it("a stage's one menu sets every step in it; Undo changes puts them back; the can't-run setting saves with them", async () => {
    const { fake, sent } = writable();
    fake.route("PUT /loomwright/workspaces/:id/ai-routing", () => ok<AiRoutingWriteResponse>({ ok: true, runs: [], routing: fake.state.routing }));
    mount(fake);
    await screen.findByTestId("loomwright-routing-stage-pick-pr");
    pick("loomwright-routing-stage-pick-pr", "codex");
    for (const id of ["drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "drain_fix"]) expect((screen.getByTestId(`loomwright-routing-pick-${id}`) as HTMLSelectElement).value).toBe("codex");
    expect(screen.getByTestId("loomwright-routing-needs-drain_fix").textContent).toContain("Codex isn't allowed to edit code here yet");
    pick("loomwright-routing-pick-fallback_reviewer", "");
    expect((screen.getByTestId("loomwright-routing-stage-pick-pr") as HTMLSelectElement).value).toBe("mixed");
    fireEvent.click(screen.getByTestId("loomwright-routing-undo"));
    expect((screen.getByTestId("loomwright-routing-pick-drain_reviewer") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByTestId("loomwright-routing-foot-state")).toBeNull();
    pick("loomwright-routing-pick-red_team", "codex");
    const cant = screen.getByTestId("loomwright-routing-unavailable-pick") as HTMLSelectElement;
    expect(Array.from(cant.options).map((o) => o.textContent)).toEqual(["Use Claude instead (default)", "Stop the step and tell me"]);
    fireEvent.change(cant, { target: { value: "strict" } });
    expect(screen.getByTestId("loomwright-routing-unavailable-now").textContent).toBe("Not saved yet.");
    expect(screen.getByTestId("loomwright-routing-foot-state").textContent).toBe("2 changes not saved yet.");
    fireEvent.click(screen.getByTestId("loomwright-routing-save"));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ seats: { red_team: "codex" }, on_unavailable: "strict" });
  });

  it("a refused Save says what Loomwright said and keeps the owner's changes", async () => {
    const { fake } = writable();
    fake.route("PUT /loomwright/workspaces/:id/ai-routing", () => refusedResult("Loomwright didn't save refute: apply routing: REFUSED (provider_not_usable)"));
    mount(fake);
    await screen.findByTestId("loomwright-routing-pick-refute");
    pick("loomwright-routing-pick-refute", "grok");
    fireEvent.click(screen.getByTestId("loomwright-routing-save"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-problem").textContent).toContain("REFUSED (provider_not_usable)"));
    expect((screen.getByTestId("loomwright-routing-pick-refute") as HTMLSelectElement).value).toBe("grok");
  });

  it("Allow… waits on its approval card, links to it, and reads the routing again once the owner decides", async () => {
    const { fake, sent } = writable();
    let decided = false;
    fake.route("POST /loomwright/workspaces/:id/ai-routing/grants", () => ({ ok: true, status: 202, body: { ok: false, awaiting_approval: true, run: run(), runs: [], routing: fake.state.routing } }) as ApiResult<AiRoutingWriteResponse>);
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: decided ? run({ status: "done", outcome: "the script ran; it acts on no rows; it said: apply grant: applied" }) : run() }));
    render(<AiRoutingTab api={fake.bridge} workspace={5} data={workspaceRead(5)} reload={() => undefined} action={null} args={{}} pollMs={20} />);
    fireEvent.click(await screen.findByTestId("loomwright-routing-allow-grok"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-held").textContent).toContain("Allow Grok: waiting for your OK in Approvals. Nothing is sent until you decide it there."));
    expect(screen.getByTestId("loomwright-routing-held-open").getAttribute("href")).toBe("#/approvals/77");
    expect(sent).toEqual([{ method: "POST", path: "/loomwright/workspaces/:id/ai-routing/grants", body: { op: "allow", provider: "grok" } }]);
    expect((screen.getByTestId("loomwright-routing-allow-grok") as HTMLButtonElement).disabled).toBe(true);
    const fresh = fake.state.fresh;
    decided = true;
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-said").textContent).toBe("Allow Grok: Loomwright said apply grant: applied"));
    expect(screen.queryByTestId("loomwright-routing-held")).toBeNull();
    expect(fake.state.fresh).toBeGreaterThan(fresh);
  });

  it("an approved card that Loomwright refuses (exit 0, so the run reads done) is shown as not allowed, never as done (review of #535)", async () => {
    const { fake } = writable();
    fake.route("POST /loomwright/workspaces/:id/ai-routing/grants", () => ({ ok: true, status: 202, body: { ok: false, awaiting_approval: true, run: run(), runs: [], routing: fake.state.routing } }) as ApiResult<AiRoutingWriteResponse>);
    const refused = "the script ran; it acts on no rows; it said: apply grant: REFUSED (provider_not_usable) — `setup-providers.sh check` reports 'grok' as: not usable; nothing was written.";
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: run({ status: "done", outcome: refused }) }));
    render(<AiRoutingTab api={fake.bridge} workspace={5} data={workspaceRead(5)} reload={() => undefined} action={null} args={{}} pollMs={20} />);
    fireEvent.click(await screen.findByTestId("loomwright-routing-allow-grok"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-problem").textContent).toMatch(/^Allow Grok: not allowed\. Loomwright refused it: .*REFUSED \(provider_not_usable\)/));
    expect(screen.queryByTestId("loomwright-routing-said")?.textContent ?? "").not.toContain("applied");
  });

  it("a declined card says nothing is sent", async () => {
    const { fake } = writable();
    fake.route("POST /loomwright/workspaces/:id/ai-routing/grants", () => ({ ok: true, status: 202, body: { ok: false, awaiting_approval: true, run: run(), runs: [], routing: fake.state.routing } }) as ApiResult<AiRoutingWriteResponse>);
    fake.route("GET /loomwright/action-runs/:id", () => ok({ run: run({ status: "denied" }) }));
    render(<AiRoutingTab api={fake.bridge} workspace={5} data={workspaceRead(5)} reload={() => undefined} action={null} args={{}} pollMs={20} />);
    fireEvent.click(await screen.findByTestId("loomwright-routing-allow-grok"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-said").textContent).toBe("Allow Grok: not allowed. You declined it in Approvals, so nothing is sent."));
  });

  it("Remove is one click; a write step's grant has its own Allow edits… and Remove", async () => {
    const s = status({ drain_fix: { provider: "grok", source: "config", configured: "grok" }, worker: { provider: "claude", source: "config", reason: "write_not_granted", configured: "codex" } }, { grants: ["grok", "codex"], write_grants: { drain_fix: ["grok"] } });
    const { fake, sent } = writable(s);
    fake.route("POST /loomwright/workspaces/:id/ai-routing/grants", () => ok<AiRoutingWriteResponse>({ ok: true, runs: [], routing: fake.state.routing }));
    mount(fake);
    fireEvent.click(await screen.findByTestId("loomwright-routing-remove-grok"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-said").textContent).toBe("Remove Grok: done. Nothing of this repo is sent to Grok now."));
    fireEvent.click(screen.getByTestId("loomwright-routing-remove-write-drain_fix-grok"));
    await waitFor(() => expect(sent).toHaveLength(2));
    // A one-step Remove says only what it took back: the provider may still read this repo (review of #535).
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-said").textContent).toBe("Stop Grok editing code for Fixes the PR's review findings: done. Grok no longer edits code for that step."));
    expect(screen.getByTestId("loomwright-routing-allow-write-worker").textContent).toBe("Allow edits…");
    // Saved, the step's own line already says why; the button stands without repeating it.
    expect(screen.getByTestId("loomwright-routing-needs-worker").textContent).toBe("Allow edits…");
    fireEvent.click(screen.getByTestId("loomwright-routing-allow-write-worker"));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((r) => r.body)).toEqual([
      { op: "remove", provider: "grok" },
      { op: "remove", provider: "grok", seat: "drain_fix" },
      { op: "allow", provider: "codex", seat: "worker" },
    ]);
  });
});

describe("when the section doesn't know", () => {
  const down = (): ApiResult<never> => ({ ok: false, status: 500, body: { error: "boom", message: "The report timed out." } }) as ApiResult<never>;

  it("a first read that fails never claims Claude: it says so, why, and offers another try", async () => {
    const fake = kernel(available(status()));
    fake.route("GET /loomwright/workspaces/:id/ai-routing", down);
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-state").textContent).toBe("Can't read which AI runs each step. It may not be Claude. Something failed inside the kernel. Try again"));
    expect(screen.queryByTestId("loomwright-routing-stage-plan")).toBeNull();
    expect(screen.getByTestId("loomwright-ai-routing").textContent).not.toContain("Claude runs every step");
  });

  it("a failed read of this Mac says so beside the list, and calls nothing missing", async () => {
    const fake = kernel(available(status()));
    fake.route("GET /detect", down);
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-detect-problem").textContent).toBe("Can't tell which AIs are on this Mac. Something failed inside the kernel. Try again"));
    expect(screen.queryByTestId("loomwright-routing-providers-absent")).toBeNull();
    expect(screen.getByTestId("loomwright-routing-provider-claude").textContent).toContain("Not checked");
  });

  it("an answer from an earlier read stays, and says when it was read", async () => {
    const fake = kernel(available(status()));
    render(<AiRoutingTab api={fake.bridge} workspace={5} data={workspaceRead(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} />);
    await screen.findByTestId("loomwright-routing-stage-plan");
    expect(screen.queryByTestId("loomwright-routing-old")).toBeNull();
    fake.route("GET /loomwright/workspaces/:id/ai-routing", down);
    fireEvent.click(screen.getByTestId("loomwright-routing-refresh"));
    await waitFor(() => expect(screen.getByTestId("loomwright-routing-old").textContent).toMatch(/^Read at \d\d:\d\d\. It may have changed since\. Try again$/));
    expect(screen.getByTestId("loomwright-routing-stage-plan")).toBeTruthy();
  });
});

describe("the routing in one line", () => {
  it("opens the section, and is absent until Loomwright answered", async () => {
    mount(kernel(available(status({ refute: { provider: "grok" } }))));
    expect(screen.queryByTestId("loomwright-routing-summary")).toBeNull();
    expect((await screen.findByTestId("loomwright-routing-summary")).textContent).toBe("16 of 17 steps on Claude · 1 on Grok.");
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

  it("a Save body holds only what changed; choices are what is real; a step names what it still needs", () => {
    const s = status({ refute: { configured: ["grok:m", "claude"] } }, { grants: ["grok"], write_grants: { worker: ["codex"] } });
    const base = draftOf(s);
    expect(base.seats.refute).toBe("grok:m");
    expect(saveBodyOf(base, base)).toEqual({});
    expect(saveBodyOf(base, { ...base, seats: { ...base.seats, refute: null, worker: "codex" }, onUnavailable: "strict" })).toEqual({ seats: { refute: null, worker: "codex" }, on_unavailable: "strict" });
    const mac = { ...GROK_MAC, models: { "api-key": { status: "ok", read_at: "x", rows: [{ value: "default", display_name: "Default" }, { value: "opus", display_name: "Opus" }, { value: "bad value[1m]", display_name: "Bad" }] } } } as unknown as DetectResponse;
    expect(choicesFor(null, mac).map((c) => c.label)).toEqual(["Claude (default)", "Claude · Opus", "Grok", "Codex"]);
    expect(choicesFor("gemini:pro", mac).at(-1)).toEqual({ value: "gemini:pro", label: "Gemini · pro (not on this Mac)" });
    // An installed provider's model that /detect doesn't list is not marked missing.
    expect(choicesFor("grok:grok-4", mac).at(-1)).toEqual({ value: "grok:grok-4", label: "Grok · grok-4" });
    expect(needsOf(seat("refute"), "grok", s)).toBeNull();
    expect(needsOf(seat("refute"), "codex", s)).toEqual({ kind: "allow", provider: "codex" });
    expect(needsOf(seat("worker"), "codex", s)).toBeNull();
    expect(needsOf(seat("heal_fix"), "grok", s)).toEqual({ kind: "allow_write", provider: "grok" });
    expect(needsOf(seat("worker"), "claude:opus", s)).toBeNull();
  });

  it("the check note names Grok's cost only when Grok is installed, and only for a Save that leaves Claude", () => {
    const base = draftOf(status());
    const toCodex = { ...base, seats: { ...base.seats, refute: "codex" } };
    expect(saveCheckNote(base, { ...base, onUnavailable: "strict" }, GROK_MAC)).toBeNull();
    expect(saveCheckNote(base, { ...base, seats: { ...base.seats, refute: "claude:opus" } }, GROK_MAC)).toBeNull();
    expect(saveCheckNote(base, toCodex, GROK_MAC)).toContain("about 14,523 tokens");
    expect(saveCheckNote(base, toCodex, detect([{ id: "codex", found: true }, { id: "grok", found: false }]))).not.toContain("Grok");
  });

  it("summaries count by provider", () => {
    expect(stageSummary([seat("worker")])).toBe("On Claude");
    expect(stageSummary([seat("a"), seat("b")])).toBe("All 2 on Claude");
    expect(stageSummary([seat("a", { provider: null }), seat("b")])).toBe("1 stopped · 1 on Claude");
    expect(routingSummary(status())).toBe("All 17 steps on Claude");
    // Each outcome off Claude gets its own count (review of #534): never one total over a joined list.
    expect(routingSummary(status({ refute: { provider: "grok" }, red_team: { provider: null } }))).toBe("15 of 17 steps on Claude · 1 on Grok · 1 stopped");
    expect(routingSummary(status({ refute: { provider: "grok" }, heal_voter: { provider: "grok" }, worker: { provider: "cursor" } }))).toBe("14 of 17 steps on Claude · 2 on Grok · 1 on Cursor");
  });
});
