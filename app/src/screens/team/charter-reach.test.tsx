// @vitest-environment jsdom
// D115: the Team card and inspector flag a crew member that works outside its charter (a project's Manager slot,
// sessions started in a folder no listed workspace holds), and "Add to charter…" opens a draft whose only send is the
// owner's "Add workspace" (`POST /agents/:id/workspaces/add`). The live case: LW Manager, charter studio-sandbox only,
// Manager of loomwright (project 3).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentDetailResponse, EventFrame, RosterEntry, StatusBody, WorkspaceMismatch } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { REACH_HEADING } from "./Inspector";
import { TeamView, reachText } from "./TeamView";

const SANDBOX = "/Users/o/studio-work/studio-sandbox";
const LOOMWRIGHT = "/Users/o/studio-work/loomwright";

const STATUS: StatusBody = {
  kernel: { version: "1.0.0", uptime_s: 1, pid: 7 },
  kill_switch: { engaged: false, since: null },
  auth: [],
  sessions: [],
  kill_unconfirmed: [],
  orphaned: [],
  queue: { pending: 0, events: [] },
  wakeups: { pending: 0, items: [] },
  tokens_today: { day: "2026-12-16", agents: [] },
  cap_state: [],
};

function entry(overrides: Partial<RosterEntry> & Pick<RosterEntry, "id" | "display_name">): RosterEntry {
  return {
    avatar: { shape: "shark", hue: "crew-teal" },
    status: "active",
    created_by: "owner",
    approval_id: null,
    model: "claude-sonnet",
    settings_error: null,
    tokens_today: 0,
    tokens_per_day: null,
    sessions_running: 0,
    sessions_at_once: null,
    ...overrides,
  };
}

const WRIGHT = entry({ id: "wright", display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, created_by: null, workspace_mismatches: 0 });

const MISMATCH: WorkspaceMismatch = {
  path: LOOMWRIGHT,
  workspace_id: 3,
  repo: "o/loomwright",
  manager_slot: true,
  sessions: 131,
  last_session_at: "2026-12-16T13:16:29.482Z",
  blocked: null,
  line: `LW Manager is loomwright's Manager and has run 131 sessions there (latest 2026-12-16 13:16Z), but its charter doesn't list ${LOOMWRIGHT}.`,
};

function detail(agent: RosterEntry, workspaces: readonly string[], mismatches: readonly WorkspaceMismatch[]): AgentDetailResponse {
  return {
    agent,
    settings: { file: `/Users/o/.loomwright-studio/config/agents/${agent.id}.json`, content: { model: agent.model, workspaces }, error: null },
    never: [],
    workspaces,
    memory: { dir: `/Users/o/.loomwright-studio/memory/${agent.id}`, files: [] },
    charter: { persona: "Answers run questions.", duties: [], boundaries: [] },
    serves: [
      { workspace_id: 1, path: SANDBOX, repo: "o/studio-sandbox", listed: true, auto_mode: false, allowed_kinds: 0 },
      { workspace_id: 3, path: LOOMWRIGHT, repo: "o/loomwright", listed: workspaces.includes(LOOMWRIGHT), auto_mode: true, allowed_kinds: 0 },
    ],
    workspace_mismatches: mismatches,
  };
}

interface Kernel {
  readonly fake: FakeBridge;
  manager: RosterEntry;
  detail: AgentDetailResponse;
}

let nextEventId = 1;
function feedEvent(kind: string): EventFrame {
  const id = nextEventId++;
  return { type: "event", id, at: new Date(id * 1000).toISOString(), kind, session_id: null, task_id: null, payload: {} };
}

async function startTeam(mismatches: readonly WorkspaceMismatch[] = [MISMATCH]): Promise<Kernel> {
  const fake = fakeBridge();
  const manager = entry({ id: "lw-manager", display_name: "LW Manager", workspace_mismatches: 1 });
  const kernel: Kernel = { fake, manager, detail: detail(manager, [SANDBOX], mismatches) };
  fake.route("GET /status", () => ok(STATUS));
  fake.route("GET /agents", () => ok({ agents: [WRIGHT, kernel.manager] }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /connectors", () => ok({ connectors: [] }));
  fake.route("GET /agents/:id", () => ok(kernel.detail));
  fake.route("POST /agents/:id/workspaces/add", () => {
    // The kernel's answer, then the change reaches the screen through the feed (`agent_settings_set`).
    kernel.manager = { ...kernel.manager, workspace_mismatches: 0 };
    kernel.detail = detail(kernel.manager, [SANDBOX, LOOMWRIGHT], []);
    return ok({ agent: {}, field: "workspaces", old: [SANDBOX], new: [SANDBOX, LOOMWRIGHT], changed: true });
  });
  render(<TeamView api={fake.bridge} registry={createCommandRegistry()} />);
  await screen.findAllByTestId("team-card");
  return kernel;
}

function card(name: string): HTMLElement {
  const found = screen.getAllByTestId("team-card").find((c) => within(c).queryByText(name, { selector: ".card-name" }) !== null);
  if (found === undefined) throw new Error(`no card named ${name}`);
  return found;
}

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("works outside its charter (D115)", () => {
  it("the card flags it; Wright's never does", async () => {
    await startTeam();
    expect(within(card("LW Manager")).getByTestId("team-card-reach").textContent).toBe("Works in 1 folder its charter doesn't list");
    expect(within(card("Wright")).queryByTestId("team-card-reach")).toBeNull();
    expect(reachText(entry({ id: "x", display_name: "X", workspace_mismatches: null }))).toBeUndefined();
    expect(reachText(entry({ id: "x", display_name: "X" }))).toBeUndefined();
    expect(reachText(entry({ id: "x", display_name: "X", workspace_mismatches: 2 }))).toBe("Works in 2 folders its charter doesn't list");
  });

  it("the inspector names the mismatch; nothing is sent until the owner confirms the draft, and then the list has it", async () => {
    const kernel = await startTeam();
    fireEvent.click(card("LW Manager"));
    const insp = await screen.findByTestId("team-inspector");
    const reach = await within(insp).findByTestId("team-insp-reach");
    expect(within(reach).getByText(REACH_HEADING)).toBeTruthy();
    expect(within(reach).getByTestId("team-insp-reach-line").textContent).toContain(MISMATCH.line);
    expect(within(insp).getByTestId("team-insp-serves").textContent).toBe("Serves as Manager: studio-sandbox, loomwright (not in its charter)");

    // Opening the draft sends nothing; it shows the list as it would be.
    fireEvent.click(within(reach).getByRole("button", { name: "Add to charter…" }));
    const draft = within(reach).getByTestId("team-insp-reach-draft");
    expect([...draft.querySelectorAll("li")].map((li) => li.textContent)).toEqual([SANDBOX, `+ ${LOOMWRIGHT}`]);
    expect(kernel.fake.requestsTo("POST /agents/:id/workspaces/add")).toHaveLength(0);

    // Cancel closes it, still sending nothing.
    fireEvent.click(within(draft).getByRole("button", { name: "Cancel" }));
    expect(within(reach).queryByTestId("team-insp-reach-draft")).toBeNull();
    expect(kernel.fake.requestsTo("POST /agents/:id/workspaces/add")).toHaveLength(0);

    // The owner's confirm is the one send.
    fireEvent.click(within(reach).getByRole("button", { name: "Add to charter…" }));
    await act(async () => {
      fireEvent.click(within(within(reach).getByTestId("team-insp-reach-draft")).getByRole("button", { name: "Add workspace" }));
    });
    await waitFor(() => expect(kernel.fake.requestsTo("POST /agents/:id/workspaces/add")).toHaveLength(1));
    expect(kernel.fake.requestsTo("POST /agents/:id/workspaces/add")[0]?.req).toMatchObject({ params: { id: "lw-manager" }, body: { path: LOOMWRIGHT } });
    expect((await within(insp).findByTestId("team-insp-notice")).textContent).toBe(`Added ${LOOMWRIGHT} to LW Manager's workspaces.`);

    // The feed's event refetches: the list has it and the flag is gone.
    act(() => kernel.fake.emit(feedEvent("agent_settings_set")));
    await waitFor(() => expect(within(insp).queryByTestId("team-insp-reach")).toBeNull(), { timeout: 3000 });
    expect([...within(insp).getByTestId("team-insp-workspace-list").querySelectorAll("li")].map((li) => li.textContent)).toEqual([SANDBOX, LOOMWRIGHT]);
  });

  it("an unreadable settings file leaves the served projects unannotated, never \"not in its charter\"", async () => {
    const fake = fakeBridge();
    const manager = entry({ id: "lw-manager", display_name: "LW Manager", settings_error: "settings_invalid", workspace_mismatches: null });
    const unread: AgentDetailResponse = {
      ...detail(manager, [], []),
      settings: { file: "/Users/o/.loomwright-studio/config/agents/lw-manager.json", content: null, error: { error: "settings_invalid", message: "not JSON" } },
      workspaces: null,
      serves: [
        { workspace_id: 1, path: SANDBOX, repo: "o/studio-sandbox", listed: null, auto_mode: false, allowed_kinds: 0 },
        { workspace_id: 3, path: LOOMWRIGHT, repo: "o/loomwright", listed: null, auto_mode: true, allowed_kinds: 0 },
      ],
      workspace_mismatches: null,
    };
    fake.route("GET /status", () => ok(STATUS));
    fake.route("GET /agents", () => ok({ agents: [WRIGHT, manager] }));
    fake.route("GET /approvals", () => ok({ approvals: [] }));
    fake.route("GET /messages", () => ok({ messages: [] }));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    fake.route("GET /connectors", () => ok({ connectors: [] }));
    fake.route("GET /agents/:id", () => ok(unread));
    render(<TeamView api={fake.bridge} registry={createCommandRegistry()} />);
    await screen.findAllByTestId("team-card");
    expect(within(card("LW Manager")).queryByTestId("team-card-reach")).toBeNull();
    fireEvent.click(card("LW Manager"));
    const serves = await screen.findByTestId("team-insp-serves");
    expect(serves.textContent).toBe("Serves as Manager: studio-sandbox, loomwright");
    expect(screen.queryByTestId("team-insp-reach")).toBeNull();
  });

  it("a folder the kernel says can't be a workspace is flagged with no Add", async () => {
    await startTeam([{ ...MISMATCH, blocked: "inside a macOS-protected folder", line: `${MISMATCH.line} It can't be added: inside a macOS-protected folder.` }]);
    fireEvent.click(card("LW Manager"));
    const reach = await screen.findByTestId("team-insp-reach");
    expect(within(reach).queryByRole("button", { name: "Add to charter…" })).toBeNull();
    expect(within(reach).getByTestId("team-insp-reach-line").textContent).toContain("It can't be added");
  });
});
