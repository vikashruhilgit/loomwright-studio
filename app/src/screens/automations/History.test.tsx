// @vitest-environment jsdom
// The History tab, one trigger's own history and one time's page (D326), over a scripted kernel that pages, filters and
// stops where the real one does (`kernel/test/gui-automation-history.test.ts`).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, AutomationHistoryRow, PlaybookRun, StudioBridge, Trigger } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { playbook, trigger } from "../chat/testkit";
import { SCHEDULES_TEST_IDS as IDS } from "../schedules/model";
import { screen as automations } from "./index";

const UNREACHABLE: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
const run = (o: Partial<PlaybookRun> = {}): PlaybookRun => ({ id: 1, playbook: 1, version: 2, kind: "fire", status: "completed", item_ref: null, item_revision: null, tokens: 1200, session: 33, started: "2026-12-31T08:00:00Z", ended: "2026-12-31T08:02:00Z", ...o });
const fired = (id: number, o: Partial<AutomationHistoryRow> = {}): AutomationHistoryRow => ({ id, kind: "trigger_fired", at: new Date(Date.now() - (1000 - id) * 60_000).toISOString(), trigger_id: 1, scheduled_at: null, reason: null, action: "run_playbook", name: "Review PRs", playbook: { id: 1, slug: "review", name: "Review PRs" }, state: "done", count: 1, started: [{ kind: "run", state: "done", run: run() }], ...o });
const missed = (id: number, reason: string | null, o: Partial<AutomationHistoryRow> = {}): AutomationHistoryRow => fired(id, { kind: "trigger_missed", reason, state: "missed", count: null, started: [], ...o });

interface Kernel {
  readonly fake: FakeBridge;
  rows: AutomationHistoryRow[];
  /** How many fires one request looks at. */
  looks: number;
  answer: ((req: ApiRequest) => ApiResult<unknown> | Promise<ApiResult<unknown>>) | undefined;
}

function mount(rows: AutomationHistoryRow[], o: { looks?: number; triggers?: Trigger[]; hash?: string } = {}): Kernel {
  const fake = fakeBridge();
  const kernel: Kernel = { fake, rows, looks: o.looks ?? 50, answer: undefined };
  (window as unknown as { api?: StudioBridge }).api = fake.bridge;
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /playbooks", () => ok({ playbooks: [playbook(1, { slug: "review", name: "Review PRs" })] }));
  fake.route("GET /triggers", () => ok({ triggers: o.triggers ?? [trigger(1, { playbook: "review", kind: "poll", spec: { source: "github.pulls", interval_seconds: 600 } as never })] }));
  fake.route("GET /schedule", () => ok({ entries: [] }));
  fake.route("GET /automations/history", (req) => {
    if (kernel.answer !== undefined) return kernel.answer(req);
    const { before, state, trigger: of, q } = req.query ?? {};
    const looked = kernel.rows.filter((r) => (before === undefined || r.id < Number(before)) && (of === undefined || r.trigger_id === Number(of))).slice(0, kernel.looks);
    const last = looked.at(-1);
    const older = last !== undefined && kernel.rows.some((r) => r.id < last.id);
    return ok({ rows: looked.filter((r) => (state === undefined || r.state === state) && (q === undefined || r.name.toLowerCase().includes(String(q).toLowerCase()))), newest: looked[0]?.id ?? null, next_before: older ? String(last.id) : null });
  });
  fake.route("GET /automations/history/:id", (req) => {
    const row = kernel.rows.find((r) => r.id === Number(req.params?.id));
    return row === undefined ? ({ ok: false, status: 404, body: { error: "not_found" } } as ApiResult<unknown>) : ok({ row });
  });
  window.location.hash = o.hash ?? "#/automations/history";
  render(<automations.Component />);
  return kernel;
}

const rows = (): HTMLElement[] => screen.queryAllByTestId(IDS.fire);
const ids = (): (string | undefined)[] => rows().map((r) => r.dataset.id);
const asked = (k: Kernel) => k.fake.requestsTo("GET /automations/history").map((r) => r.req.query);
const settle = (ms = 20): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const go = async (hash: string): Promise<void> => { act(() => { window.location.hash = hash; }); await settle(); };
let event = 1;
const emit = (k: Kernel, kind: string): void => act(() => k.fake.emit({ type: "event", id: (event += 1), at: new Date().toISOString(), kind, session_id: null, task_id: null, payload: {} }));

beforeEach(() => settle());
afterEach(async () => {
  cleanup();
  delete (window as unknown as { api?: StudioBridge }).api;
  window.location.hash = "";
  await settle();
});

describe("the list", () => {
  it("says when, what happened, for which playbook and what came of it", async () => {
    mount([fired(9), missed(8, "connector_missing")]);
    const table = await screen.findByRole("table", { name: "History" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "What happened", "Playbook", "Result"]);
    await waitFor(() => expect(rows()[0]?.textContent).toContain("A pull request changed"));
    expect(rows()[0]?.textContent).toContain("Review PRs");
    expect(within(rows()[1]!).getByTestId(IDS.fireBadge).textContent).toBe("No connector");
    expect(within(rows()[0]!).getByRole("link").getAttribute("href")).toBe("#/automations/history/9");
  });

  it("asks the kernel for each filter and for what is typed", async () => {
    const k = mount([fired(9), missed(8, "paused"), fired(7, { state: "failed", name: "Other", started: [] })]);
    await waitFor(() => expect(ids()).toEqual(["9", "8", "7"]));
    for (const [name, state, left] of [["Failed", "failed", ["7"]], ["Not fired", "missed", ["8"]], ["Done", "done", ["9"]]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(ids()).toEqual(left));
      expect(asked(k).at(-1)?.state).toBe(state);
    }
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find in the history" }), { target: { value: "other" } });
    await waitFor(() => expect(ids()).toEqual(["7"]));
    expect(asked(k).at(-1)?.q).toBe("other");
    fireEvent.click(screen.getByRole("button", { name: "Running now" }));
    expect((await screen.findByTestId(IDS.historyEmpty)).textContent).toBe("Nothing in the history matches.");
  });

  it("goes on by itself while a filtered page comes back short", async () => {
    const k = mount([...Array.from({ length: 6 }, (_, i) => fired(20 - i)), missed(3, "paused")], { looks: 2, hash: "#/automations/history/missed" });
    await waitFor(() => expect(ids()).toEqual(["3"]));
    expect(asked(k).map((q) => q?.before)).toEqual([undefined, "19", "17", "15"]);
    expect(screen.getByRole("button", { name: "Not fired" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Not fired" }));
  });

  it("Load older brings the next page, none twice, and hands on the focus when it goes away", async () => {
    mount(Array.from({ length: 60 }, (_, i) => fired(100 - i)));
    await waitFor(() => expect(rows()).toHaveLength(50));
    const older = screen.getByTestId(IDS.loadOlder);
    older.focus();
    fireEvent.click(older);
    await waitFor(() => expect(rows()).toHaveLength(60));
    expect(new Set(ids()).size).toBe(60);
    expect(screen.queryByTestId(IDS.loadOlder)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(rows()[50]!).getByRole("link")));
  });

  it("hands on the focus also when Load older is pressed the moment it appears", async () => {
    // Pressed inside the change that draws it, before React has run that drawing's effects.
    const act = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const before = act.IS_REACT_ACT_ENVIRONMENT;
    let pressed = false;
    const seen = new MutationObserver(() => {
      const older = screen.queryByTestId<HTMLButtonElement>(IDS.loadOlder);
      if (pressed || older === null || older.disabled || rows().length !== 50) return;
      pressed = true;
      older.focus();
      older.click();
    });
    seen.observe(document.body, { childList: true, subtree: true, attributes: true });
    try {
      act.IS_REACT_ACT_ENVIRONMENT = false;
      mount(Array.from({ length: 60 }, (_, i) => fired(100 - i)));
      await waitFor(() => expect(rows()).toHaveLength(60));
      expect(pressed).toBe(true);
      await waitFor(() => expect(document.activeElement).toBe(within(rows()[50]!).getByRole("link")));
    } finally {
      seen.disconnect();
      act.IS_REACT_ACT_ENVIRONMENT = before;
    }
  });

  it("folds one trigger's same misses, and opens the fold", async () => {
    mount([missed(9, "paused"), missed(8, "paused"), missed(7, "paused"), fired(6)]);
    await waitFor(() => expect(ids()).toEqual(["9", "6"]));
    const fold = screen.getByRole("button", { name: /^3 times since/ });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(ids()).toEqual(["9", "8", "7", "6"]);
  });

  it("a new fire comes in on top, and the older pages stay", async () => {
    const k = mount(Array.from({ length: 60 }, (_, i) => fired(100 - i)));
    await waitFor(() => expect(rows()).toHaveLength(50));
    fireEvent.click(screen.getByTestId(IDS.loadOlder));
    await waitFor(() => expect(rows()).toHaveLength(60));
    k.rows = [fired(101, { state: "running" }), ...k.rows];
    emit(k, "trigger_fired");
    await waitFor(() => expect(ids()[0]).toBe("101"));
    expect(rows()).toHaveLength(61);
  });

  it("keeps the last rows when the kernel stops, also after leaving the tab, and never says there is nothing", async () => {
    const k = mount([fired(9)]);
    await waitFor(() => expect(ids()).toEqual(["9"]));
    k.answer = () => UNREACHABLE;
    await go("#/automations");
    await go("#/automations/history");
    expect(ids()).toEqual(["9"]);
    expect(screen.queryByTestId(IDS.historyEmpty)).toBeNull();
  });

  it("says why it couldn't be read, and that nothing has fired yet", async () => {
    const k = mount([]);
    expect((await screen.findByTestId(IDS.historyEmpty)).textContent).toBe("Nothing has fired yet.");
    k.answer = () => ({ ok: false, status: 500, body: { error: "internal" } }) as ApiResult<unknown>;
    emit(k, "trigger_fired");
    expect((await screen.findByTestId(IDS.historyError)).textContent).toMatch(/^Couldn't read the history again: /);
  });

  it("shows stored text as text", async () => {
    mount([fired(9, { name: "<b>x</b>", playbook: null, trigger_id: 5, reason: null })]);
    await waitFor(() => expect(rows()[0]?.textContent).toContain("<b>x</b>"));
    expect(rows()[0]?.querySelector("b")).toBeNull();
  });
});

describe("one time", () => {
  it("opens from its row: when, what started it, the playbook, and each run with its session", async () => {
    mount([fired(9, { count: 2, state: "failed", scheduled_at: new Date(0).toISOString(), started: [{ kind: "run", state: "failed", run: run({ status: "failed", why: "It ran out of its tokens", item_ref: "o/r#4" }) }, { kind: "run", state: "done", run: run({ id: 2, session: 34 }) }] })]);
    await waitFor(() => expect(ids()).toEqual(["9"]));
    await go(within(rows()[0]!).getByRole("link").getAttribute("href")!);
    const page = await screen.findByTestId("automations-fire");
    await waitFor(() => expect(within(page).getAllByTestId("automations-started")).toHaveLength(2));
    expect(within(page).getByTestId("automations-fire-title").textContent).toBe("2 pull requests changed");
    expect(within(page).getByRole("link", { name: "Open session #33" }).getAttribute("href")).toBe("#/sessions/33");
    expect(within(page).getByRole("link", { name: "Open session #34" })).toBeTruthy();
    expect(within(page).getByRole("link", { name: "Review PRs" }).getAttribute("href")).toBe("#/automations/playbook/1");
    expect(page.querySelector('a[href="#/automations/schedule/1"]')).toBeTruthy();
    expect(page.textContent).toContain("It ran out of its tokens");
    expect(page.textContent).toContain("Was due");
    fireEvent.click(within(page).getByRole("button", { name: "History" }));
    await settle();
    expect(window.location.hash).toBe("#/automations/history");
  });

  it("a miss says why, with the way to Integrations when that is the reason", async () => {
    mount([missed(9, "connector_missing")], { hash: "#/automations/history/9" });
    const page = await screen.findByTestId("automations-fire");
    await waitFor(() => expect(page.textContent).toContain("What it looks at isn't connected."));
    expect(within(page).getByTestId(IDS.fireLink).getAttribute("href")).toBe("#/integrations");
    expect(page.textContent).not.toContain("connector_missing");
  });

  it("says when what it led to wasn't kept, and when there is no such time", async () => {
    mount([fired(9, { count: null, state: "unknown", started: [] })], { hash: "#/automations/history/9" });
    await waitFor(() => expect(screen.getByTestId("automations-fire").textContent).toContain("before Studio kept what each start led to"));
    await go("#/automations/history/77");
    await waitFor(() => expect(screen.getByTestId("automations-fire").textContent).toContain("isn't in the history any more"));
  });
});

describe("one trigger's own", () => {
  it("is on its page, asks for that trigger alone, and leaves out the playbook column", async () => {
    const k = mount([fired(9), fired(8, { trigger_id: 2 })], { hash: "#/automations/schedule/1" });
    await waitFor(() => expect(ids()).toEqual(["9"]));
    expect(asked(k)[0]?.trigger).toBe("1");
    expect(within(screen.getByRole("table", { name: "History" })).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "What happened", "Result"]);
  });
});
