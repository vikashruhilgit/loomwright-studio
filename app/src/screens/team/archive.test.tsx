// @vitest-environment jsdom
// hk-1 on the Team screen: the usage state on each card, Archive and Restore in
// the inspector (a refusal shown in place with the kernel's reason), and "Show
// archived", which reads `GET /agents?archived=1` instead of the default roster.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult, RosterEntry, StatusBody } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { TeamView } from "./TeamView";

const STATUS: StatusBody = {
  kernel: { version: "1.0.0", uptime_s: 1, pid: 7 },
  kill_switch: { engaged: false, since: null },
  auth: [],
  sessions: [],
  kill_unconfirmed: [],
  orphaned: [],
  queue: { pending: 0, events: [] },
  wakeups: { pending: 0, items: [] },
  tokens_today: { day: "2026-12-04", agents: [] },
  cap_state: [],
};

function entry(id: string, overrides: Partial<RosterEntry> = {}): RosterEntry {
  return {
    id,
    display_name: id.charAt(0).toUpperCase() + id.slice(1),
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
    archived_at: null,
    usage: { state: "unused", last_used_at: null },
    ...overrides,
  };
}

const WRIGHT = entry("wright", { display_name: "Wright", avatar: { shape: "whale", hue: "accent" }, created_by: null, usage: { state: "in_use", last_used_at: "2026-12-03T09:00:00.000Z" } });
const ADA = entry("ada", { usage: { state: "in_use", last_used_at: "2026-12-02T09:00:00.000Z" } });
const OLD = entry("old", { status: "off", archived_at: "2026-12-04T10:00:00.000Z", usage: { state: "archived", last_used_at: "2026-10-01T09:00:00.000Z" } });
const WINDOW = { days: 14, set_by: "default" as const };

function refused(status: number, body: { readonly error: string } & Record<string, unknown>): ApiResult<unknown> {
  return { ok: false, status, body };
}

interface Kernel {
  readonly fake: FakeBridge;
  /** What `GET /agents` answers: the kernel leaves archived members out unless `archived=1`. */
  roster: RosterEntry[];
}

async function start(roster: RosterEntry[] = [WRIGHT, ADA, OLD]): Promise<Kernel> {
  const fake = fakeBridge();
  const kernel: Kernel = { fake, roster };
  fake.route("GET /status", () => ok(STATUS));
  fake.route("GET /agents", (req) => {
    const all = req.query?.archived === "1";
    return ok({ agents: kernel.roster.filter((a) => all || a.archived_at === null || a.archived_at === undefined), usage_window: WINDOW });
  });
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /agents/:id", (req) => refused(404, { error: "not_found", message: `no crew member ${String(req.params?.id)}` }));
  fake.route("GET /connectors", () => ok({ connectors: [] }));
  render(<TeamView api={fake.bridge} registry={createCommandRegistry()} />);
  await screen.findAllByTestId("team-card");
  return kernel;
}

function names(): string[] {
  return screen.getAllByTestId("team-card").map((c) => c.querySelector(".card-name")?.textContent ?? "");
}

function card(name: string): HTMLElement {
  const found = screen.getAllByTestId("team-card").find((c) => c.querySelector(".card-name")?.textContent === name);
  if (found === undefined) throw new Error(`no card named ${name}`);
  return found;
}

function requests(kernel: Kernel, key: string): ApiRequest[] {
  return kernel.fake.requestsTo(key).map((r) => r.req);
}

// The screen adds the year to a date that isn't this year's, so every test runs with `Date` pinned to one instant near
// the fixtures. Only `Date` is faked: the real timers that `waitFor` and `findBy*` use keep running.
const NOW = new Date(2026, 11, 4, 12, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Team: usage state and archive (hk-1)", () => {
  it("shows each card's usage state with its last use; the default roster has no archived member, Show archived reads ?archived=1", async () => {
    const kernel = await start();
    expect(names()).toEqual(["Wright", "Ada"]);
    const usage = within(card("Ada")).getByTestId("team-card-usage");
    expect(usage.dataset.state).toBe("in_use");
    expect(usage.textContent).toMatch(/^In use · last used (2 Dec|Dec 2)$/);
    expect(usage.getAttribute("title")).toBe("Recent means the last 14 days. Change it in Settings, This Mac.");

    fireEvent.click(screen.getByTestId("team-show-archived"));
    await waitFor(() => expect(names()).toEqual(["Wright", "Ada", "Old"]));
    expect(requests(kernel, "GET /agents").some((r) => r.query?.archived === "1")).toBe(true);
    expect(within(card("Old")).getByTestId("team-card-usage").textContent).toMatch(/^Archived · last used (1 Oct|Oct 1)$/);

    fireEvent.click(screen.getByTestId("team-show-archived"));
    await waitFor(() => expect(names()).toEqual(["Wright", "Ada"]));
  });

  it("Archive posts the owner's route; a refusal is shown in the inspector with the kernel's reason, and nothing changes", async () => {
    const kernel = await start();
    kernel.fake.route("POST /agents/:id/archive", () =>
      refused(409, { error: "in_use_by_playbook", message: "ada is used by enabled playbook #21 ticket-runner: turn it off or archive it first", playbooks: [21] }),
    );
    fireEvent.click(card("Ada"));
    const inspector = await screen.findByTestId("team-inspector");
    expect(within(inspector).getByTestId("team-insp-usage").textContent).toMatch(/^In use/);
    fireEvent.click(within(inspector).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(within(inspector).getByTestId("team-insp-notice").textContent).toBe("ada is used by enabled playbook #21 ticket-runner: turn it off or archive it first. Nothing was changed."));
    expect(requests(kernel, "POST /agents/:id/archive")[0]).toMatchObject({ params: { id: "ada" } });
    expect(names()).toEqual(["Wright", "Ada"]);
  });

  it("a done archive: the screen says so and the member leaves the roster when the feed refetches it", async () => {
    const kernel = await start([WRIGHT, ADA]);
    kernel.fake.route("POST /agents/:id/archive", () => {
      kernel.roster = kernel.roster.map((a) => (a.id === "ada" ? { ...a, status: "off", archived_at: "2026-12-04T11:00:00.000Z", usage: { state: "archived", last_used_at: a.usage?.last_used_at ?? null } } : a));
      return ok({ agent: {}, changed: true });
    });
    fireEvent.click(card("Ada"));
    const inspector = await screen.findByTestId("team-inspector");
    fireEvent.click(within(inspector).getByRole("button", { name: "Archive" }));
    await waitFor(() => expect(screen.getByTestId("team-notice").textContent).toBe("Ada was archived: turned off, its history kept."));
    kernel.fake.emit({ type: "event", id: 1, at: "2026-12-04T11:00:00.000Z", kind: "agent_archived", session_id: null, task_id: null, payload: {} });
    await waitFor(() => expect(names()).toEqual(["Wright"]));
  });

  it("an archived member offers Restore, never Turn on, and Wright offers neither", async () => {
    const kernel = await start();
    kernel.fake.route("POST /agents/:id/restore", () => ok({ agent: {}, changed: true }));
    fireEvent.click(screen.getByTestId("team-show-archived"));
    await waitFor(() => expect(names()).toContain("Old"));
    fireEvent.click(card("Old"));
    let inspector = await screen.findByTestId("team-inspector");
    expect(within(inspector).queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(within(inspector).queryByRole("button", { name: "Archive" })).toBeNull();
    expect(within(inspector).getByText("Crew member · off · archived")).toBeTruthy();
    fireEvent.click(within(inspector).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(requests(kernel, "POST /agents/:id/restore")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("team-notice").textContent).toBe("Old was restored. It is still off."));

    fireEvent.click(card("Wright"));
    inspector = await screen.findByTestId("team-inspector");
    expect(within(inspector).queryByRole("button", { name: "Archive" })).toBeNull();
    expect(within(inspector).queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("a roster from a kernel before hk-1 (no usage) shows no usage state rather than a guessed one", async () => {
    const { usage: _u, archived_at: _a, ...bare } = ADA;
    await start([WRIGHT, bare as RosterEntry]);
    expect(within(card("Ada")).queryByTestId("team-card-usage")).toBeNull();
  });
});
