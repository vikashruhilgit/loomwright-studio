// @vitest-environment jsdom
// Settings › AI providers (D143 ruling 1, D201) against a scripted bridge: who pays for each AI, the four answers about a
// tool kept apart, the way to use Grok, and that the AIs are asked only while this page is on screen.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiResult, AuthHealth, DetectResponse, RoutingSeat, SignInRow, SignInsResponse } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { grokPaidBy, lookedText, modelsLine, otherAis, projectNames, toolState } from "./ai-providers-model";
import { SETTINGS_TEST_IDS as IDS } from "./model";
import { SettingsScreen, settingsPaneFromHash } from "./SettingsScreen";
import { STATUS, UNREACHABLE, settingsBody } from "./test-support";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const GROK: SignInRow = { id: "grok", name: "Grok", found: true, login: "logged_in", via: "account", models: [{ id: "grok-4.6", label: "Grok 4.6", default: false }, { id: "grok-4.7", label: "Grok 4.7", default: true }] };
const CURSOR: SignInRow = { id: "cursor-agent", name: "Cursor", found: true, login: "logged_in", via: null, models: Array.from({ length: 398 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}`, default: i === 0 })) };
const signs = (grok: Partial<SignInRow> = {}, cursor: Partial<SignInRow> = {}): SignInsResponse => ({ checked_at: new Date().toISOString(), tools: [{ ...GROK, ...grok }, { ...CURSOR, ...cursor }] });
const cli = (id: string, name: string, kind: "anthropic" | "routed" | "listed", found: boolean, version: string | null = null) => ({ id, name, kind, found, dir: null, version, login: null });
const detect = (over: Partial<DetectResponse> = {}): DetectResponse => ({
  checked_at: new Date().toISOString(),
  shell_ok: true,
  ai: [cli("claude", "Claude", "anthropic", true, "2.1.355"), cli("grok", "Grok", "routed", true, "1.0.97"), cli("codex", "Codex", "routed", false), cli("ollama", "Ollama", "listed", false), cli("cursor-agent", "Cursor", "routed", true, "2026.11.22")],
  tools: [],
  env: [],
  files: [],
  mcp_servers: [],
  apps: [],
  models: {},
  in_use: "api-key",
  ...over,
});
const seat = (id: string, provider: string): RoutingSeat => ({ id, kind: "read", provider, model: null, source: null, reason: null, on_unavailable: null, configured: null });
const routing = (seats: readonly RoutingSeat[], grants: readonly string[] = [], write: Record<string, readonly string[]> = {}) => ({
  routing: { state: "available", plugin_version: "19.1.0", writes: { save: true, grants: true, why: null }, status: { repo: null, routing_state: "present", on_unavailable: null, grants, write_grants: write, requested: [], seats } },
});
const CLAUDE_ONLY = [seat("worker", "claude"), seat("drain_reviewer", "claude")];

const PROVIDERS = (health: AuthHealth = { status: "ok" }) => ({
  id: "api-key",
  health,
  created: null,
  extra: {
    providers: [
      { id: "api-key", account: null, health, in_use: true },
      { id: "cli-login", account: null, health: { status: "ok" }, in_use: false },
    ],
    runs_provider: { in_use: "cli-login", chosen: "cli-login" },
  },
});

interface Script {
  readonly signIns?: () => ApiResult<unknown> | Promise<ApiResult<unknown>>;
  readonly routes?: Readonly<Record<string, unknown>>;
  readonly health?: AuthHealth;
  readonly detect?: DetectResponse;
  readonly settings?: () => ApiResult<unknown>;
}

function open(script: Script = {}): FakeBridge {
  const fake = fakeBridge();
  const routes = script.routes ?? { "1": routing(CLAUDE_ONLY, ["grok"], { worker: ["grok"] }), "2": routing(CLAUDE_ONLY) };
  fake.route("GET /status", () => ok(STATUS));
  fake.route("GET /settings", script.settings ?? (() => ok(settingsBody(PROVIDERS(script.health)))));
  fake.route("GET /detect", () => ok(script.detect ?? detect()));
  fake.route("POST /detect/refresh", () => ok(script.detect ?? detect()));
  fake.route("GET /detect/sign-ins", script.signIns ?? (() => ok(signs())));
  fake.route("POST /detect/sign-ins/refresh", script.signIns ?? (() => ok(signs())));
  fake.route("GET /workspaces", () => ok({ workspaces: Object.keys(routes).map((id) => ({ id: Number(id), path: `/w/project-${id}`, repo: `me/project-${id}`, added_at: "", last_used_at: "", state: "ready" })) }));
  fake.route("GET /loomwright/workspaces/:id/ai-routing", (req) => ok({ workspace_id: 1, ...(routes[String((req as { params?: { id: number } }).params?.id)] as object) }));
  render(<SettingsScreen api={fake.bridge} registry={createCommandRegistry()} />);
  return fake;
}

const rowOf = (id: string): HTMLElement => {
  const row = screen.getAllByTestId(IDS.aiRow).find((r) => r.dataset.ai === id);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return row;
};
const ready = async (): Promise<void> => {
  await waitFor(() => rowOf("grok"));
  await waitFor(() => expect(screen.getAllByTestId(IDS.aiProject).length).toBeGreaterThan(0));
};
const stateOf = (id: string): string => within(rowOf(id)).getByTestId(IDS.aiState).textContent ?? "";
const paidBy = (id: string): string => within(rowOf(id)).getByTestId(IDS.aiPaidBy).textContent ?? "";

describe("who pays", () => {
  it("Claude's payment is inside Claude's row, says it covers only Claude, and names both accounts in words", async () => {
    open();
    await ready();
    const pay = within(rowOf("claude")).getByRole("region", { name: "How Claude is paid for" });
    expect(pay.textContent).toContain("This is only about Claude. Other AIs use their own accounts, shown in their rows.");
    const rows = within(pay).getAllByTestId(IDS.aiPayRow).map((r) => r.querySelector(".settings-pay-line")?.textContent);
    expect(rows[0]).toContain("Anthropic API keyYour Anthropic account is billed for what is used");
    expect(rows[1]).toContain("Claude login on this MacCounts against that login's Claude subscription");
    expect(screen.queryByText(/which account pays/i)).toBeNull();
    for (const id of ["grok", "cursor-agent"]) expect(within(rowOf(id)).queryByText(/anthropic|subscription/i)).toBeNull();
  });

  it("each other AI says who pays, and only what its own answer said", async () => {
    open();
    await ready();
    expect(paidBy("grok")).toBe("Paid by Your Grok account, the one signed in on grok.com. Studio can't see which plan.");
    expect(paidBy("cursor-agent")).toBe("Paid by Its own Cursor sign-in, never your Claude account. Studio can't see which plan.");
    expect(grokPaidBy("signed_in", null)).toMatch(/can't see which account/);
    expect(grokPaidBy("unknown", null)).toMatch(/isn't known this time/);
  });

  it("Change opens the same controls as before, keeps them mounted, and sends the owner's choice", async () => {
    const fake = open();
    await ready();
    fake.route("PUT /settings/runs-auth-provider", () => ok({}));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Loomwright runs bill to" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change: Loomwright runs" }));
    expect(screen.getByRole("heading", { name: "Loomwright runs bill to" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use for Loomwright runs" }));
    await waitFor(() => expect(fake.requestsTo("PUT /settings/runs-auth-provider")).toHaveLength(1));
    expect(fake.requestsTo("PUT /settings/runs-auth-provider")[0]?.req).toMatchObject({ body: { provider: null } });
  });

  it("a refused API key opens the field that fixes it; a missing subscription token opens the commands", async () => {
    open({ health: { status: "rejected", at: "2026-12-24T10:00:00.000Z" } });
    await ready();
    expect(screen.getByRole("button", { name: "Close: Studio's own sessions" })).toBeTruthy();
    expect(screen.getByTestId(IDS.apiKeyInput).closest("[hidden]")).toBeNull();
    expect(stateOf("claude")).toBe("Needs you");
    cleanup();
    open({ settings: () => ok(settingsBody({ health: { status: "missing" } })) });
    await ready();
    expect(screen.getByRole("region", { name: "Set it up in your terminal" })).toBeTruthy();
  });

  it("stays usable while the look is running or failed", async () => {
    open({ signIns: () => new Promise(() => undefined) });
    await waitFor(() => expect(screen.getByRole("button", { name: "Change: Studio's own sessions" })).toBeTruthy());
    expect(screen.getByTestId(IDS.aiLooking)).toBeTruthy();
    expect(screen.queryByText("Not installed")).toBeNull();
  });
});

describe("the answers about a tool stay apart", () => {
  it.each([
    [{}, "Signed in, not used yet"],
    [{ login: "not_logged_in", via: null }, "Not signed in"],
    [{ login: "unknown", via: null, models: null }, "Installed, sign-in not known"],
    [{ found: false, login: null, via: null, models: null }, "Not installed"],
  ] as const)("Grok %j reads %s", async (over, words) => {
    open({ signIns: () => ok(signs(over as Partial<SignInRow>)) });
    await ready();
    await waitFor(() => expect(stateOf("grok")).toBe(words));
    expect(rowOf("grok").textContent).not.toMatch(/API key/);
  });

  it("a Mac that could not be read is never 'not installed'", async () => {
    const none = { found: null, login: null, via: null, models: null };
    open({ signIns: () => ok(signs(none, none)), detect: detect({ shell_ok: false, ai: detect().ai.map((a) => ({ ...a, found: false })) }) });
    await screen.findByTestId(IDS.aiFailed);
    expect(screen.queryByText("Not installed")).toBeNull();
    expect(screen.queryByTestId(IDS.aiAbsent)).toBeNull();
    expect(rowOf("claude")).toBeTruthy();
    expect(toolState(undefined)).toBe("unread");
  });

  it("a failed look says so and offers another; a later failure keeps the last answer and says that too", async () => {
    let answer: () => ApiResult<unknown> = () => ({ ok: false, status: 500, body: { error: "boom" } });
    const fake = open({ signIns: () => answer() });
    await screen.findByTestId(IDS.aiFailed);
    answer = () => ok(signs());
    fireEvent.click(screen.getByTestId(IDS.aiCheck));
    await waitFor(() => rowOf("grok"));
    expect(fake.requestsTo("POST /detect/sign-ins/refresh")).toHaveLength(1);
    expect(fake.requestsTo("POST /detect/refresh")).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId(IDS.aiChecked).textContent).toMatch(/^Looked today at/));
    answer = () => ({ ok: false, status: 500, body: { error: "boom" } });
    fireEvent.click(screen.getByTestId(IDS.aiCheck));
    await waitFor(() => expect(screen.getByTestId(IDS.aiChecked).textContent).toMatch(/^Last look failed\. Looked today/));
    expect(rowOf("grok")).toBeTruthy();
  });

  it("Cursor signed in never reads as usable; missing, it joins the ones not on this Mac", async () => {
    open();
    await ready();
    expect(stateOf("cursor-agent")).toBe("Signed in");
    expect(rowOf("cursor-agent").querySelector(".settings-dot")?.getAttribute("data-tone")).toBe("neutral");
    expect(rowOf("cursor-agent").textContent).toContain("isn't known yet");
    cleanup();
    open({ signIns: () => ok(signs({}, { found: false, login: null, models: null })) });
    await ready();
    expect(screen.getAllByTestId(IDS.aiRow).map((r) => r.dataset.ai)).toEqual(["claude", "grok"]);
    expect(within(screen.getByTestId(IDS.aiAbsent)).getByText("Cursor, Codex, Ollama")).toBeTruthy();
  });
});

describe("Use Grok", () => {
  it("signed in: two steps done, the third names the projects, the allowed one first, and opens its steps", async () => {
    open({ routes: { "1": routing(CLAUDE_ONLY), "2": routing(CLAUDE_ONLY, ["grok"], { worker: ["grok"] }) } });
    await ready();
    await waitFor(() => expect(screen.getAllByTestId(IDS.aiProject)).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Use Grok" }));
    const path = screen.getByTestId(IDS.aiGrokPath);
    expect(within(path).getAllByText("Done")).toHaveLength(2);
    expect(within(path).queryByTestId(IDS.aiCommand)).toBeNull();
    expect(within(path).getAllByRole("button").map((b) => b.textContent)).toEqual(["Choose in project-2", "Choose in project-1"]);
    expect(path.textContent).toContain("Grok may read and edit code here");
    expect(path.textContent).toContain("Grok isn't allowed here yet");
    expect(path.textContent).toContain("The run around it stays on Claude");
    expect(path.textContent).toContain("if Grok fails while writing code, that step stops after a second try");
    expect(path.textContent).toContain("It can't be a crew member");
    fireEvent.click(within(path).getByRole("button", { name: "Choose in project-2" }));
    expect(window.location.hash).toBe("#/loomwright/2/ai-routing");
  });

  it("not installed, then not signed in: one line to paste at a time, and it moves on after a check", async () => {
    let grok: Partial<SignInRow> = { found: false, login: null, via: null, models: null };
    const fake = open({ signIns: () => ok(signs(grok)) });
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Use Grok" }));
    expect(screen.getByTestId(IDS.aiCommand).textContent).toBe("curl -fsSL https://x.ai/cli/install.sh | bash");
    grok = { login: "not_logged_in", via: null };
    fireEvent.click(screen.getByRole("button", { name: "I've done this, check again" }));
    await waitFor(() => expect(screen.getByTestId(IDS.aiCommand).textContent).toBe("grok login"));
    grok = {};
    fireEvent.click(screen.getByRole("button", { name: "I've done this, check again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose in project-1" })).toBeTruthy());
    expect(fake.requestsTo("POST /detect/sign-ins/refresh")).toHaveLength(2);
  });

  it("in use: says how many steps and where", async () => {
    open({ routes: { "1": routing([seat("worker", "claude"), seat("drain_reviewer", "grok"), seat("refute", "grok")], ["grok"]) } });
    await ready();
    await waitFor(() => expect(stateOf("grok")).toBe("Signed in, in use"));
    expect(rowOf("grok").textContent).toContain("Takes 2 steps of a Loomwright run, in project-1.");
    expect(screen.getByTestId(IDS.aiProject).textContent).toContain("1 of 3 steps on Claude · 2 on Grok.");
  });

  it("Details says which account, and lists the models with the default first", async () => {
    open();
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Details: Grok" }));
    expect(rowOf("grok").textContent).toContain("The grok.com account it is signed in with.");
    expect(rowOf("grok").textContent).not.toMatch(/API key/);
    expect(rowOf("grok").textContent).toContain("Grok 4.7 (its default), Grok 4.6");
    expect(modelsLine(CURSOR.models)).toBe("398 choices");
  });
});

describe("what it asks, and when", () => {
  it("asks nothing about AIs while another pane is open, and asks when this one opens", async () => {
    window.location.hash = "#/settings/kernel";
    const fake = open();
    await waitFor(() => expect(fake.requestsTo("GET /settings").length).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    for (const route of ["GET /detect", "GET /detect/sign-ins", "GET /loomwright/workspaces/:id/ai-routing"]) expect(fake.requestsTo(route), route).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "AI providers" }));
    await ready();
    expect(fake.requestsTo("GET /detect/sign-ins")).toHaveLength(1);
    expect(fake.requestsTo("POST /detect/sign-ins/refresh")).toHaveLength(0);
  });

  it("the kernel down: the last answer stays, marked last known, and the checks are off", async () => {
    let down = false;
    const fake = open({ settings: () => (down ? UNREACHABLE : ok(settingsBody(PROVIDERS()))) });
    await ready();
    down = true;
    act(() => fake.emit({ type: "event", id: 9, at: new Date().toISOString(), kind: "auth_health_changed", session_id: null, task_id: null, payload: {} }));
    await waitFor(() => expect((screen.getByTestId(IDS.aiCheck) as HTMLButtonElement).disabled).toBe(true), { timeout: 4000 });
    expect(rowOf("grok")).toBeTruthy();
    expect(screen.getByTestId(IDS.aiChecked).textContent).toContain("last known");
  });

  it("the old Account link opens this page", () => {
    for (const hash of ["#/settings", "#/settings/account", "#/settings/ai-providers", "#/settings/nope"]) expect(settingsPaneFromHash(hash), hash).toBe("ai-providers");
    expect(settingsPaneFromHash("#/settings/away")).toBe("away");
  });

  it("projects that can't show their steps are folded away with the reason", async () => {
    open({ routes: { "1": routing(CLAUDE_ONLY), "2": { routing: { state: "absent", why: "Update Loomwright <b>now</b>", plugin_version: null } } } });
    await ready();
    const note = await screen.findByText("1 project can't show its steps");
    expect(note.closest("details")?.textContent).toContain("project-2: Update Loomwright <b>now</b>");
  });
});

describe("the words", () => {
  it("names projects by repo, and by folder too when two share one", () => {
    const w = (id: number, path: string, repo: string | null) => ({ id, path, repo, added_at: "", last_used_at: "", state: "ready" as const });
    expect([...projectNames([w(1, "/a/one", "me/app"), w(2, "/a/two", "me/app"), w(3, "/a/solo", null)]).values()]).toEqual(["app (one)", "app (two)", "solo"]);
  });

  it("lists the other AIs by whether this Mac has them, and not at all when it could not be read", () => {
    const split = otherAis(detect({ ai: [cli("codex", "Codex", "routed", true, "0.9"), cli("ollama", "Ollama", "listed", false)] }));
    expect(split?.here.map((a) => a.name)).toEqual(["Codex"]);
    expect(split?.absent.map((a) => a.name)).toEqual(["Ollama"]);
    expect(otherAis(detect({ shell_ok: false }))).toBeNull();
    expect(lookedText("nope", new Date())).toBe("");
  });
});
