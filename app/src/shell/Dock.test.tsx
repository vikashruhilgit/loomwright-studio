// @vitest-environment jsdom
// The window's bottom bar (`Dock.tsx`, from the cockpit mockup): the waiting-approvals badge, Pause/Unpause through
// the window's one set of menu-bar actions (`menubarActions.run`, whose failure is the menu bar's toast and its
// `lastFailure`), the theme cycle writing the preference, the weekly-limit words, and the Settings and API key jumps.
// The status is the live store's, read over a fake bridge in fake time, as the frame tests do.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, Approval, BudgetUsageResponse, StatusBody, UsageAlert, UsageAlertsResponse } from "../api/contract";
import { menubarActions } from "../screens/menubar/MenubarHost";
import { LIVE_THROTTLE_MS } from "../screens/budget/model";
import { UnusualUse } from "../screens/budget/UnusualUse";
import { fakeBridge, ok } from "../store/fake-bridge";
import type { FakeBridge } from "../store/fake-bridge";
import { liveStoreFor } from "../store/react";
import { BACKOFF_CAP_MS, REFETCH_THROTTLE_MS } from "../store/store";
import { Dock, weeklyLimitTip } from "./Dock";

const STATUS: StatusBody = {
  kernel: { version: "1.2.3", uptime_s: 1, pid: 7 },
  kill_switch: { engaged: false, since: null },
  auth: [],
  sessions: [],
  kill_unconfirmed: [],
  orphaned: [],
  queue: { pending: 0, events: [] },
  wakeups: { pending: 0, items: [] },
  tokens_today: { day: "2026-10-22", agents: [] },
  cap_state: [],
};

function approval(id: number, status: Approval["status"] = "pending"): Approval {
  return {
    id,
    requesting_agent: "wright",
    requesting_session: null,
    action: "comment",
    payload: {},
    requested_at: new Date(0).toISOString(),
    status,
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
  };
}

const limit = (status: string): StatusBody["cap_state"][number]["limits"][number] => ({ rate_limit_type: "seven_day", status, resets_at: null, utilization: null, reset_source: null });
const capped = (...statuses: string[]): StatusBody => ({ ...STATUS, cap_state: [{ account: "a", provider: "anthropic", limits: statuses.map(limit) }] });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-10-22T09:30:15Z"));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.location.hash = "";
  for (const t of menubarActions.getSnapshot().toasts) menubarActions.dismiss(t.id);
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Render the dock over `fake` and make its store live, so the status read lands. */
async function renderDock(fake: FakeBridge, onGo: (id: string) => void = () => undefined): Promise<void> {
  render(<Dock api={fake.bridge} onGo={onGo} />);
  await act(async () => undefined);
  act(() => fake.emit({ type: "heartbeat", latest_id: 0 }));
  await advance(REFETCH_THROTTLE_MS * 4);
  expect(liveStoreFor(fake.bridge).getSnapshot().connection).toEqual({ state: "live" });
}

function kernel(status: StatusBody = STATUS, approvals: Approval[] = []): FakeBridge {
  const fake = fakeBridge();
  fake.route("GET /status", () => ok(status));
  fake.route("GET /approvals", () => ok({ approvals }));
  return fake;
}

const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("the dock's approvals", () => {
  it("counts only the pending approvals on the badge and in the words, and goes to Approvals", async () => {
    const onGo = vi.fn();
    await renderDock(kernel(STATUS, [approval(1), approval(2), approval(3, "approved")]), onGo);
    const approvals = button("Approvals");
    expect(approvals.getAttribute("data-tip")).toBe("Approvals, 2 waiting");
    expect(approvals.querySelector(".dock-badge")?.textContent).toBe("2");
    fireEvent.click(approvals);
    expect(onGo).toHaveBeenCalledWith("approvals");
  });

  it("shows no badge when nothing waits", async () => {
    await renderDock(kernel(STATUS, [approval(1, "denied")]));
    expect(button("Approvals").getAttribute("data-tip")).toBe("Approvals");
    expect(button("Approvals").querySelector(".dock-badge")).toBeNull();
  });
});

describe("the dock's Pause", () => {
  it("is off until the kernel has answered", () => {
    render(<Dock api={fakeBridge().bridge} onGo={() => undefined} />);
    expect(button("Pause all").disabled).toBe(true);
  });

  it("sends pause-all through the menu bar's actions while running, and unpause while paused", async () => {
    const run = vi.spyOn(menubarActions, "run").mockResolvedValue(undefined);
    const running = kernel();
    await renderDock(running);
    fireEvent.click(button("Pause all"));
    expect(run).toHaveBeenCalledWith(running.bridge, "pause-all");
    cleanup();
    const paused = kernel({ ...STATUS, paused: true });
    await renderDock(paused);
    expect(button("Unpause").getAttribute("data-tip")).toBe("Unpause");
    fireEvent.click(button("Unpause"));
    expect(run).toHaveBeenLastCalledWith(paused.bridge, "unpause");
  });

  it("sends one POST /pause, and a refusal is said in the menu bar's toast and kept as its last failure", async () => {
    const fake = kernel();
    fake.route("POST /pause", () => ({ ok: false, status: 409, body: { error: "busy", message: "The kernel is busy." } }));
    await renderDock(fake);
    fireEvent.click(button("Pause all"));
    await advance(0);
    expect(fake.requestsTo("POST /pause")).toHaveLength(1);
    const snapshot = menubarActions.getSnapshot();
    expect(snapshot.lastFailure).toEqual({ action: "pause-all", text: "Pause all didn't go through. The kernel is busy." });
    expect(snapshot.toasts.at(-1)).toMatchObject({ title: "Pause all didn't go through.", body: "The kernel is busy.", status: { state: "failed" } });
  });
});

describe("the dock's theme", () => {
  it("cycles System, Light, Dark and back, writing each choice to the preferences", async () => {
    const fake = kernel();
    await renderDock(fake);
    fireEvent.click(button("Theme · System"));
    await advance(0);
    expect(fake.prefsSets.at(-1)).toEqual({ theme: "light" });
    fireEvent.click(button("Theme · Light"));
    await advance(0);
    expect(fake.prefsSets.at(-1)).toEqual({ theme: "dark" });
    fireEvent.click(button("Theme · Dark"));
    await advance(0);
    expect(fake.prefsSets.at(-1)).toEqual({ theme: "system" });
    expect(button("Theme · System")).toBeTruthy();
  });
});

describe("weeklyLimitTip", () => {
  it("reads no status as the bare name, no recorded cap as none, a rejected limit as the cap, anything else as in use", () => {
    expect(weeklyLimitTip(undefined)).toBe("Weekly limit");
    expect(weeklyLimitTip(STATUS)).toBe("Weekly limit · None");
    expect(weeklyLimitTip({ ...STATUS, cap_state: [{ account: "a", provider: "anthropic", limits: [] }] })).toBe("Weekly limit · None");
    expect(weeklyLimitTip(capped("allowed", "rejected"))).toBe("Weekly limit · at cap");
    expect(weeklyLimitTip(capped("allowed_warning"))).toBe("Weekly limit · in use");
  });

  it("D143: with a usage read, the in-use account's live weekly window: its percent and reset day", () => {
    const now = new Date(2026, 9, 22, 11, 30);
    const reset = new Date(2026, 9, 26, 10, 30).toISOString();
    const weekly = (o: Record<string, unknown> = {}) => ({ rate_limit_type: "seven_day", status: "allowed", resets_at: reset, utilization: 0.54, reset_source: null, ...o });
    expect(weeklyLimitTip(STATUS, [{ account: "c", provider: "cli-login", in_use: true, limits: [weekly()] }], now)).toBe("Weekly limit · 54% · resets Mon");
    // An account not in use is skipped for the one in use.
    expect(
      weeklyLimitTip(STATUS, [{ account: "s", provider: "subscription-token", in_use: false, limits: [weekly({ utilization: 0.89 })] }, { account: "c", provider: "cli-login", in_use: true, limits: [weekly()] }], now),
    ).toBe("Weekly limit · 54% · resets Mon");
    // The row's figure missing: the event's own windows fill it.
    expect(
      weeklyLimitTip(STATUS, [{ account: "c", provider: "cli-login", limits: [weekly({ utilization: null })], windows: { read_at: reset, list: [{ rate_limit_type: "seven_day", utilization: 0.6, resets_at: reset, status: "allowed" }] } }], now),
    ).toBe("Weekly limit · 60% · resets Mon");
    expect(weeklyLimitTip(STATUS, [{ account: "c", provider: "cli-login", limits: [weekly({ status: "rejected" })] }], now)).toBe("Weekly limit · at cap · resets Mon");
    // An ended week, or only old accounts: back to the live status's words.
    expect(weeklyLimitTip(STATUS, [{ account: "c", provider: "cli-login", limits: [weekly({ resets_at: new Date(2026, 9, 20).toISOString() })] }], now)).toBe("Weekly limit · None");
    expect(weeklyLimitTip(STATUS, [{ account: "s", provider: "subscription-token", in_use: false, limits: [weekly()] }], now)).toBe("Weekly limit · None");
  });

  it("is the Weekly limit button's words", async () => {
    await renderDock(kernel(capped("rejected")));
    expect(button("Weekly limit").getAttribute("data-tip")).toBe("Weekly limit · at cap");
  });
});

describe("the dock's System health (D70)", () => {
  it("is a button that opens System health; its words are the kernel word and the machine's numbers, no verdict", async () => {
    const onGo = vi.fn();
    const fake = kernel();
    fake.route("GET /health/summary", () => ok({ summary: { at: "2026-10-22T09:30:15.000Z", load1: 44.2, cpus: 12, swap_used_mb: 2867, pressure: "warn", warnings: [] } }));
    await renderDock(fake, onGo);
    const health = button("System health");
    expect(health.getAttribute("data-tip")).toBe("System health · idle · load 44/12, swap 2.8 GB");
    // The colour is the kernel word's only: no threshold ships.
    expect(health.getAttribute("data-state")).toBe("idle");
    expect(screen.getByRole("status", { name: "Kernel: idle" }).textContent).toBe("idle");
    fireEvent.click(health);
    expect(onGo).toHaveBeenCalledWith("health");
  });

  it("says the kernel word alone when the kernel has no summary route, and reads it again on its interval", async () => {
    const fake = kernel();
    await renderDock(fake);
    expect(button("System health").getAttribute("data-tip")).toBe("System health · idle");
    const before = fake.requestsTo("GET /health/summary").length;
    expect(before).toBeGreaterThan(0);
    await advance(15_000);
    expect(fake.requestsTo("GET /health/summary").length).toBe(before + 1);
  });
});

describe("the dock's jumps", () => {
  it("API key opens the account settings and Settings opens the Mac settings", async () => {
    await renderDock(kernel());
    fireEvent.click(button("API key"));
    expect(window.location.hash).toBe("#/settings/ai-providers");
    fireEvent.click(button("Settings"));
    expect(window.location.hash).toBe("#/settings/mac");
  });

  it("each budget figure opens its own section of the budget screen (D143); the two cost figures are one icon", async () => {
    await renderDock(kernel());
    const hashes: string[] = [];
    for (const name of ["Tokens today", "Weekly limit", "Spend at API rates"]) {
      fireEvent.click(button(name));
      hashes.push(window.location.hash);
    }
    expect(hashes).toEqual(["#/budget/tokens", "#/budget/limits", "#/budget/spend"]);
    expect(screen.queryByRole("button", { name: "API rates today" })).toBeNull();
    expect(screen.queryByRole("button", { name: "API rates this month" })).toBeNull();
  });
});

describe("the dock's unusual-use badge (D161)", () => {
  const usage = (alerts: BudgetUsageResponse["alerts"]): BudgetUsageResponse => ({ rows: [], limits: [], cap_state: [], ...(alerts === undefined ? {} : { alerts }) });
  const withUsage = (body: BudgetUsageResponse): FakeBridge => {
    const fake = kernel();
    fake.route("GET /budget/usage", () => ok(body));
    return fake;
  };

  it("shows no badge at rest, and opens the Unusual use section", async () => {
    await renderDock(withUsage(usage({ open: 0, burning: 0, newest: null })));
    const b = button("Unusual use");
    expect(b.querySelector(".dock-badge")).toBeNull();
    expect(b.dataset.tip).toBe("Unusual use · nothing open");
    fireEvent.click(b);
    expect(window.location.hash).toBe("#/budget/unusual");
  });

  it("counts the open alerts in amber, and the tooltip names the newest in one line", async () => {
    await renderDock(withUsage(usage({ open: 2, burning: 0, newest: { id: 7, rule: "repeat_wake", title: '"state L7 stalled" woke the coordinator 9 times', opened_at: "2026-10-22T09:00:00Z" } })));
    const b = button("Unusual use, 2 open");
    expect(b.querySelector(".dock-badge")?.textContent).toBe("2");
    expect(b.querySelector<HTMLElement>(".dock-badge")?.dataset.tone).toBe("attention");
    expect(b.dataset.tip).toBe('Unusual use, 2 open · "state L7 stalled" woke the coordinator 9 times');
  });

  it("turns red while an alert names a running session", async () => {
    await renderDock(withUsage(usage({ open: 1, burning: 1, newest: { id: 7, rule: "heavy_session", title: "Session 200 used 12,000,000 tokens", opened_at: "2026-10-22T09:00:00Z" } })));
    expect(button("Unusual use, 1 open").querySelector<HTMLElement>(".dock-badge")?.dataset.tone).toBe("danger");
  });
});

describe("the dock's usage numbers stay current with the window left open", () => {
  const UNREACHABLE: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
  const alert = (id: number): UsageAlert => ({
    id,
    rule: "heavy_session",
    title: `Session ${id} used 17,802,250 tokens`,
    status: "open",
    severity: "unusual",
    evidence: { sessions: [id], tokens: 17_802_250, cost_usd: null, threshold: "over 5,100,000 tokens", detail: "wright" },
    workspace_id: null,
    opened_at: "2026-10-22T09:00:00Z",
    cleared_at: null,
    cleared_by: null,
  });

  /** A kernel that holds open alerts, clears them on the owner's actions, and writes the events the real one writes (`usage-checks.ts`). */
  function alertKernel(ids: number[]) {
    const fake = kernel();
    const state = { open: ids.map(alert), cost: 1, up: true, eventId: 0 };
    const event = (kind: string): void => {
      state.eventId += 1;
      fake.emit({ type: "event", id: state.eventId, at: new Date().toISOString(), kind, session_id: null, task_id: null, payload: {} });
    };
    const clear = (gone: (a: UsageAlert) => boolean): ApiResult<unknown> => {
      const cleared = state.open.filter(gone);
      state.open = state.open.filter((a) => !gone(a));
      for (const _ of cleared) event("usage_alert_cleared");
      return ok({});
    };
    const checks = { every_minutes: 5, heavy_session: { max_tokens: 5_100_000 } };
    fake.route("GET /budget/usage", () => {
      if (!state.up) return UNREACHABLE;
      const newest = state.open.at(-1);
      const row = { day: "2026-10-22", agent: "wright", playbook: null, counted_tokens: 1, cache_read_tokens: 0, cost_estimate_usd: state.cost };
      return ok({ rows: [row], limits: [], cap_state: [], alerts: { open: state.open.length, burning: 0, newest: newest === undefined ? null : { id: newest.id, rule: newest.rule, title: newest.title, opened_at: newest.opened_at } } } satisfies BudgetUsageResponse);
    });
    fake.route("GET /budget/alerts", () => ok({ setting: { state: "set", checks }, proposal: { checks, basis: [], sessions_read: 0 }, alerts: state.open, recent: [] } satisfies UsageAlertsResponse));
    fake.route("POST /budget/alerts/:id/dismiss", (req) => clear((a) => String(a.id) === String(req.params?.id)));
    fake.route("POST /budget/alerts/:id/mute", () => clear((a) => a.rule === "heavy_session"));
    fake.route("POST /budget/alerts/dismiss-all", () => clear(() => true));
    const open = (id: number): void => {
      state.open = [...state.open, alert(id)];
      event("usage_alert_opened");
    };
    return { fake, state, event, open, reads: () => fake.requestsTo("GET /budget/usage").length };
  }

  const badge = (): string | undefined => button(/^Unusual use/).querySelector(".dock-badge")?.textContent ?? undefined;

  it.each([
    ["Dismiss", [1245]],
    ["Dismiss all 2", [1245, 1246]],
    ["Mute this rule", [1245]],
  ])("the badge goes after %s", async (action, ids) => {
    const { fake } = alertKernel(ids);
    await renderDock(fake);
    render(<UnusualUse api={fake.bridge} refreshKey={undefined} />);
    await advance(0);
    expect(badge()).toBe(String(ids.length));
    fireEvent.click(button(action));
    await advance(LIVE_THROTTLE_MS);
    expect(badge()).toBeUndefined();
    expect(button("Unusual use").dataset.tip).toBe("Unusual use · nothing open");
  });

  it("the badge appears when a new alert opens", async () => {
    const { fake, open } = alertKernel([]);
    await renderDock(fake);
    expect(badge()).toBeUndefined();
    act(() => open(1245));
    await advance(0);
    expect(badge()).toBe("1");
    expect(button("Unusual use, 1 open").dataset.tip).toBe("Unusual use · Session 1245 used 17,802,250 tokens");
  });

  it("the spend is read again when a session's status moves", async () => {
    const { fake, state, event } = alertKernel([]);
    await renderDock(fake);
    expect(button("Spend at API rates").dataset.tip).toContain("$1.00");
    state.cost = 2;
    act(() => event("session_status"));
    await advance(0);
    expect(button("Spend at API rates").dataset.tip).toContain("$2.00");
  });

  it("a kernel that was unreachable at the first read is read again once it is back", async () => {
    const { fake, state } = alertKernel([1245]);
    state.up = false;
    fake.connectionAnswer = { state: "unreachable", reason: "daemon_not_running" };
    render(<Dock api={fake.bridge} onGo={() => undefined} />);
    await advance(1_000);
    expect(button("Unusual use").dataset.tip).toBe("Unusual use · not read yet");
    state.up = true;
    fake.connectionAnswer = { state: "connected", port: 1 };
    await advance(BACKOFF_CAP_MS);
    act(() => fake.emit({ type: "heartbeat", latest_id: 0 }));
    await advance(0);
    expect(badge()).toBe("1");
  });

  it("a kernel that went away and came back with an alert opened meanwhile shows it", async () => {
    const { fake, state, event } = alertKernel([]);
    await renderDock(fake);
    state.up = false;
    act(() => fake.emit({ type: "closed", code: 1006, reason: "" }));
    await advance(100);
    state.up = true;
    state.open = [alert(1245)];
    await advance(BACKOFF_CAP_MS);
    // The feed resumes after the last id seen, so what happened meanwhile is replayed.
    act(() => event("usage_alert_opened"));
    await advance(0);
    expect(badge()).toBe("1");
  });

  it("reads nothing while nothing changes, nor for events that move none of its numbers, and at most once per throttle window", async () => {
    const { fake, event, open, reads } = alertKernel([]);
    await renderDock(fake);
    const before = reads();
    await advance(60_000);
    act(() => {
      for (const kind of ["tool_decision", "event_done", "agent_message_sent", "notify"]) event(kind);
    });
    await advance(60_000);
    expect(reads()).toBe(before);
    act(() => {
      for (let id = 1; id <= 20; id += 1) open(id);
    });
    await advance(0);
    act(() => {
      for (let id = 21; id <= 40; id += 1) open(id);
    });
    await advance(LIVE_THROTTLE_MS - 1);
    expect(reads()).toBe(before + 1);
    await advance(60_000);
    expect(reads()).toBe(before + 2);
    expect(badge()).toBe("40");
  });
});
