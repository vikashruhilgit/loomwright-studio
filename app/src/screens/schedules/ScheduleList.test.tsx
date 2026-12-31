// @vitest-environment jsdom
// Schedules & triggers against a scripted bridge (phase 7 item 16, D326): the "playbook off: fires are skipped" note, two-line
// titles that keep their full text as a tooltip, the title bar's count line (`Subtitle`), the search and filters of the
// list, one trigger's page, and the last data kept per bridge so a screen mounted again while the kernel is stopped still
// shows it. What fired is `../automations/History.test.tsx`.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, PlaybookListing, ScheduleEntry, StatusBody, Trigger } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { SCHEDULES_TEST_IDS as IDS, PLAYBOOK_OFF_TEXT } from "./model";
import { SchedulesScreen } from "./SchedulesScreen";
import { SubtitleFor } from "./Subtitle";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const STATUS: StatusBody = {
  kernel: { version: "1.0.0", uptime_s: 1, pid: 7 },
  kill_switch: { engaged: false, since: null },
  auth: [],
  sessions: [],
  kill_unconfirmed: [],
  orphaned: [],
  queue: { pending: 0, events: [] },
  wakeups: { pending: 0, items: [] },
  tokens_today: { day: "2026-11-01", agents: [] },
  cap_state: [],
};

const UNREACHABLE: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
const minutes = (n: number): string => new Date(Date.now() + n * 60_000).toISOString();

function trigger(id: number, o: Partial<Trigger> = {}): Trigger {
  return {
    id,
    owning_agent: "mason",
    playbook: null,
    kind: "cron",
    spec: { cron: "0 9 * * 5", tz: "UTC" },
    action: "message",
    text: `Trigger ${id}`,
    enabled: true,
    enabled_changed_by: null,
    enabled_changed_at: null,
    next_fire_at: minutes(10 * id),
    last_fired_at: null,
    last_result: null,
    created_by: "wright",
    created_at: "2026-10-21T09:00:00.000Z",
    ...o,
  };
}

function entry(id: number, o: Partial<ScheduleEntry> = {}): ScheduleEntry {
  return { kind: "trigger", id, at: minutes(10 * id), agent: "mason", playbook: null, action: "message", text: `Trigger ${id}`, task_id: null, ...o };
}

function playbook(slug: string, name: string, status = "enabled"): PlaybookListing {
  return {
    id: 1,
    slug,
    name,
    owning_agent: "mason",
    intent: "",
    status,
    version: 1,
    dedupe_key_spec: null,
    dedupe_key_set_by: null,
    priority: "normal",
    priority_set_by: null,
    model: null,
    model_set_by: null,
    effort: null,
    effort_set_by: null,
    token_limit_per_day: null,
    token_limit_set_by: null,
    api_key_fallback_json: null,
    api_key_fallback_set_by: null,
    created_at: "2026-10-21T09:00:00.000Z",
    updated_at: "2026-10-21T09:00:00.000Z",
    mode: "draft",
    mode_set_by: null,
    merge_requirement: null,
    merge_requirement_set_by: null,
    trigger_id: null,
    next_fire_at: null,
  } as PlaybookListing;
}

interface Kernel {
  readonly fake: FakeBridge;
  triggers: Trigger[];
  playbooks: PlaybookListing[];
  entries: ScheduleEntry[];
  down: boolean;
}

function createKernel(setup: Partial<Omit<Kernel, "fake" | "down">> = {}): Kernel {
  const fake = fakeBridge();
  const kernel: Kernel = { fake, triggers: [], playbooks: [], entries: [], down: false, ...setup };
  const answer = (body: () => ApiResult<unknown>) => (): ApiResult<unknown> => (kernel.down ? UNREACHABLE : body());
  fake.route("GET /status", () => ok(STATUS));
  fake.route("GET /triggers", answer(() => ok({ triggers: kernel.triggers })));
  fake.route("GET /playbooks", answer(() => ok({ playbooks: kernel.playbooks })));
  fake.route("GET /schedule", answer(() => ok({ entries: kernel.entries })));
  fake.route("GET /automations/history", answer(() => ok({ rows: [], newest: null, next_before: null })));
  return kernel;
}

/** The screen over `kernel`, with the title bar's count line beside it (the shell draws that one). */
function mount(kernel: Kernel): void {
  render(
    <>
      <SubtitleFor api={kernel.fake.bridge} />
      <SchedulesScreen api={kernel.fake.bridge} />
    </>,
  );
}

async function start(setup: Partial<Omit<Kernel, "fake" | "down">>): Promise<Kernel> {
  const kernel = createKernel(setup);
  mount(kernel);
  await waitFor(() => expect(screen.queryByTestId(IDS.loading)).toBeNull());
  return kernel;
}

/** Four triggers: a poll whose playbook is enabled, one whose playbook is off, one with no playbook, one whose playbook is missing. */
function mixed(): Partial<Omit<Kernel, "fake" | "down">> {
  return {
    triggers: [
      trigger(1, { playbook: "review-prs", kind: "poll", spec: { source: "github", repos: ["sandbox"], filters: {}, interval_seconds: 600 }, text: "review" }),
      trigger(2, { playbook: "weekly", text: "weekly" }),
      trigger(3, { text: "Friday wrap-up" }),
      trigger(4, { playbook: "gone", text: "orphan" }),
    ],
    playbooks: [playbook("review-prs", "Review PRs", "enabled"), playbook("weekly", "Weekly changelog", "disabled")],
    entries: [entry(1, { playbook: "review-prs", text: "review" }), entry(2, { playbook: "weekly", text: "weekly" }), entry(3, { text: "Friday wrap-up" }), entry(4, { playbook: "gone", text: "orphan" })],
  };
}

// ---- A playbook that is off ------------------------------------------------------------------------------------------------

describe("a trigger that is on whose playbook is off", () => {
  it("AC5: the note shows on a playbook-off trigger's row and upcoming entry, and not for an enabled or null playbook", async () => {
    await start(mixed());
    await waitFor(() => expect(screen.getAllByTestId(IDS.playbookOff).length).toBeGreaterThan(0));
    const rowOf = (id: number) => screen.getAllByTestId(IDS.trigger).find((li) => li.getAttribute("data-id") === String(id)) as HTMLElement;
    const entryOf = (id: number) => screen.getAllByTestId(IDS.entry).find((li) => li.getAttribute("data-id") === String(id)) as HTMLElement;
    // Trigger 2 (playbook disabled) and trigger 4 (playbook missing: the kernel's gate skips it as well) say so, on the row and in the upcoming list.
    for (const id of [2, 4]) {
      expect(within(rowOf(id)).getByTestId(IDS.playbookOff).textContent).toBe(PLAYBOOK_OFF_TEXT);
      expect(within(entryOf(id)).getByTestId(IDS.playbookOff).textContent).toBe(PLAYBOOK_OFF_TEXT);
    }
    // An enabled playbook and no playbook at all: no note.
    for (const id of [1, 3]) {
      expect(within(rowOf(id)).queryByTestId(IDS.playbookOff)).toBeNull();
      expect(within(entryOf(id)).queryByTestId(IDS.playbookOff)).toBeNull();
    }
    expect(screen.getAllByTestId(IDS.playbookOff)).toHaveLength(4);
    // The words are the accessible name of the row's description, not colour alone.
    expect(rowOf(2).querySelector("[aria-describedby]")?.getAttribute("aria-describedby")).toContain("schedules-off-2");
  });

  it("claims nothing while the playbooks have not loaded", async () => {
    const kernel = createKernel(mixed());
    kernel.fake.route("GET /playbooks", () => new Promise<never>(() => undefined));
    mount(kernel);
    await screen.findByTestId(IDS.timeline);
    await screen.findByTestId(IDS.triggers);
    expect(screen.queryByTestId(IDS.playbookOff)).toBeNull();
  });

  it("shows no note on a trigger that is off: it fires nothing, so there is nothing to skip", async () => {
    const setup = mixed();
    setup.triggers = setup.triggers?.map((t) => (t.id === 2 ? { ...t, enabled: false, next_fire_at: null } : t));
    setup.entries = setup.entries?.filter((e) => e.id !== 2);
    await start(setup);
    await screen.findByTestId(IDS.triggers);
    await waitFor(() => expect(screen.getAllByTestId(IDS.playbookOff).length).toBeGreaterThan(0));
    const row = screen.getAllByTestId(IDS.trigger).find((li) => li.getAttribute("data-id") === "2") as HTMLElement;
    expect(within(row).queryByTestId(IDS.playbookOff)).toBeNull();
  });
});

// ---- The list, and one of them ---------------------------------------------------------------------------------------------

describe("the list", () => {
  const ids = () => screen.queryAllByTestId(IDS.trigger).map((r) => r.getAttribute("data-id"));

  it("says what each waits for and starts, when it last looked and is next", async () => {
    await start(mixed());
    const table = await screen.findByRole("table", { name: "Triggers" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["What it waits for", "Starts", "Last looked", "Next", "On"]);
    const cells = within(screen.getAllByTestId(IDS.trigger)[2] as HTMLElement).getAllByRole("cell").map((c) => c.textContent);
    expect(cells[1]).toBe("Friday wrap-up");
    expect(cells[2]).toBe("Not yet");
    expect(cells[3]).not.toBe("");
  });

  it("is searched and filtered: times, events and off", async () => {
    const setup = mixed();
    setup.triggers = setup.triggers?.map((t) => (t.id === 4 ? { ...t, enabled: false, next_fire_at: null } : t));
    await start(setup);
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    expect(ids()).toEqual(["1"]);
    fireEvent.click(screen.getByRole("button", { name: "Times" }));
    expect(ids()).toEqual(["2", "3", "4"]);
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(ids()).toEqual(["4"]);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    const find = screen.getByRole("searchbox", { name: "Find a schedule or trigger" });
    fireEvent.change(find, { target: { value: "weekly CHANGE" } });
    expect(ids()).toEqual(["2"]);
    fireEvent.change(find, { target: { value: "nothing like it" } });
    expect(screen.getByText("No schedule or trigger matches.")).toBeTruthy();
    fireEvent.keyDown(find, { key: "Escape" });
    expect(ids()).toHaveLength(4);
  });

  it("draws fifty at a time", async () => {
    await start({ triggers: Array.from({ length: 60 }, (_, i) => trigger(i + 1)), entries: [] });
    await screen.findByTestId(IDS.triggers);
    expect(ids()).toHaveLength(50);
    fireEvent.click(screen.getByRole("button", { name: "Show 10 more" }));
    expect(ids()).toHaveLength(60);
    expect(screen.queryByRole("button", { name: /more$/ })).toBeNull();
  });

  it("a row opens all its details, with a link to what it starts, and going up gives the row the focus", async () => {
    await start(mixed());
    fireEvent.click((await screen.findAllByTestId(IDS.select))[1] as HTMLElement);
    const detail = await screen.findByTestId(IDS.detail);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Schedules & triggers" }));
    for (const label of ["Waits for", "Starts", "Fires on", "Next", "Last time", "Last result", "Owner", "Set up by"]) expect(detail.textContent).toContain(label);
    expect(within(detail).getByRole("link", { name: "Weekly changelog" }).getAttribute("href")).toBe("#/automations/playbook/1");
    expect((await screen.findByTestId(IDS.historyEmpty)).textContent).toBe("Nothing has fired yet.");
    fireEvent.click(screen.getByRole("button", { name: "Schedules & triggers" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByTestId(IDS.select)[1]));
  });

  it("an entry coming up opens the trigger behind it", async () => {
    await start(mixed());
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(within(screen.getByTestId(IDS.timeline)).getByRole("button", { name: "Friday wrap-up" }));
    expect((await screen.findByTestId(IDS.detailName)).textContent).toBe("Friday wrap-up");
  });
});

// ---- Upcoming · Today and titles ------------------------------------------------------------------------------------------

describe("the upcoming list", () => {
  it("is headed 'Upcoming · Today' with the entries due today, and later ones under 'Later'", async () => {
    const todayAt = new Date();
    todayAt.setHours(23, 59, 0, 0);
    const tomorrow = new Date(todayAt.getTime() + 24 * 3_600_000);
    await start({
      triggers: [trigger(1), trigger(2)],
      entries: [entry(1, { at: todayAt.toISOString() }), entry(2, { at: tomorrow.toISOString() })],
    });
    expect((await screen.findByTestId(IDS.todayHeading)).textContent).toBe("Upcoming · Today");
    const region = screen.getByTestId(IDS.timeline);
    const [today, later] = within(region).getAllByRole("list");
    expect(within(today as HTMLElement).getAllByTestId(IDS.entry).map((e) => e.getAttribute("data-id"))).toEqual(["1"]);
    expect(screen.getByTestId(IDS.laterHeading).textContent).toBe("Later");
    expect(within(later as HTMLElement).getAllByTestId(IDS.entry).map((e) => e.getAttribute("data-id"))).toEqual(["2"]);
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(2);
    expect(screen.getAllByTestId(IDS.timeline)).toHaveLength(1);
  });

  it("with nothing due today still shows the heading and says so in one line", async () => {
    const tomorrow = new Date(Date.now() + 36 * 3_600_000);
    await start({ triggers: [trigger(1)], entries: [entry(1, { at: tomorrow.toISOString() })] });
    expect((await screen.findByTestId(IDS.todayHeading)).textContent).toBe("Upcoming · Today");
    expect(screen.getByTestId(IDS.todayEmpty).textContent).toBe("Nothing else is due today.");
    expect(screen.getByTestId(IDS.laterHeading)).toBeTruthy();
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(1);
  });

  it("AC4: a clamped title carries its full text as `title`, on the upcoming entry and the trigger row", async () => {
    const long = `${"A very long trigger title that will not fit on two lines ".repeat(4)}end`;
    await start({ triggers: [trigger(1, { text: long })], entries: [entry(1, { text: long })] });
    const entryName = await screen.findByTestId(IDS.entryName);
    expect(entryName.textContent).toBe(long);
    expect(entryName.getAttribute("title")).toBe(long);
    expect(entryName.classList.contains("schedules-clamp")).toBe(true);
    const starts = within(screen.getByTestId(IDS.trigger)).getByTitle(long);
    expect(starts.textContent).toBe(long);
    expect(starts.classList.contains("schedules-clamp")).toBe(true);
  });
});

// ---- The title bar's count line --------------------------------------------------------------------------------------------

describe("the title bar's count line", () => {
  it("shows 'N upcoming · M triggers on' from what the screen read, and nothing before any answer", async () => {
    const kernel = createKernel(mixed());
    let release: () => void = () => undefined;
    const held = new Promise<ApiResult<unknown>>((resolve) => {
      release = () => resolve(ok({ entries: kernel.entries }));
    });
    kernel.fake.route("GET /schedule", () => held);
    mount(kernel);
    await screen.findByTestId(IDS.loading);
    expect(screen.queryByTestId(IDS.summary)).toBeNull();
    release();
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 4 triggers on"));
  });

  it("ends in '· last known' while the kernel cannot be asked, and loses the mark when it answers again", async () => {
    const kernel = await start(mixed());
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 4 triggers on"));
    kernel.down = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 4 triggers on · last known"));
    kernel.down = false;
    kernel.fake.emit({ type: "event", id: 900, at: new Date().toISOString(), kind: "trigger_fired", session_id: null, task_id: null, payload: {} });
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 4 triggers on"));
  });

  it("draws no count line of its own inside the screen body", async () => {
    const kernel = createKernel(mixed());
    const { container } = render(<SchedulesScreen api={kernel.fake.bridge} />);
    await screen.findByTestId(IDS.timeline);
    expect(container.querySelector(`[data-testid="${IDS.summary}"]`)).toBeNull();
  });
});

// ---- The kernel stops ------------------------------------------------------------------------------------------------------

describe("when the kernel stops", () => {
  it("a remount while offline still shows the last data", async () => {
    const kernel = await start(mixed());
    const names = screen.getAllByTestId(IDS.entryName).map((e) => e.textContent);
    const rows = screen.getAllByTestId(IDS.trigger).length;
    expect(names).toHaveLength(4);
    cleanup();
    kernel.down = true;
    mount(kernel);
    // The data is on screen at once, from the holder, not a loading state and not "Status unknown".
    expect(screen.queryByTestId(IDS.unknown)).toBeNull();
    expect(screen.queryByTestId(IDS.loading)).toBeNull();
    expect(screen.getAllByTestId(IDS.entryName).map((e) => e.textContent)).toEqual(names);
    expect(screen.getAllByTestId(IDS.trigger)).toHaveLength(rows);
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 4 triggers on · last known"));
    // It stays after the reads were refused: the rows, the band, every control that needs the kernel off.
    expect(screen.getAllByTestId(IDS.entryName).map((e) => e.textContent)).toEqual(names);
    expect(screen.getAllByTestId(IDS.trigger)).toHaveLength(rows);
    expect(screen.getByTestId(IDS.band)).toBeTruthy();
    for (const sw of screen.getAllByRole("switch")) {
      expect((sw as HTMLButtonElement).disabled).toBe(true);
      expect(sw.getAttribute("title")).toBe("Needs the kernel");
    }
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId(IDS.screen).textContent).not.toMatch(/HTTP|GET \/|reconnecting|unreachable/);
  });

  it("AC1: 'Status unknown' only for a window that never had an answer", async () => {
    const kernel = createKernel(mixed());
    kernel.down = true;
    mount(kernel);
    expect((await screen.findByTestId(IDS.unknown)).textContent).toContain("Status unknown");
    expect(screen.queryByTestId(IDS.timeline)).toBeNull();
    cleanup();
    // The same bridge, once it has answered, never says it again.
    kernel.down = false;
    mount(kernel);
    await screen.findByTestId(IDS.timeline);
    cleanup();
    kernel.down = true;
    mount(kernel);
    await waitFor(() => expect(screen.getByTestId(IDS.band)).toBeTruthy());
    expect(screen.queryByTestId(IDS.unknown)).toBeNull();
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(4);
  });

  it("re-reads by itself once the feed is live again after a read the kernel could not answer", async () => {
    const kernel = await start(mixed());
    await screen.findByTestId(IDS.timeline);
    kernel.down = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByTestId(IDS.band)).toBeTruthy());
    kernel.down = false;
    // The next event brings an answer; the band goes and the controls come back.
    kernel.fake.emit({ type: "event", id: 901, at: new Date().toISOString(), kind: "trigger_toggled", session_id: null, task_id: null, payload: {} });
    await waitFor(() => expect(screen.queryByTestId(IDS.band)).toBeNull());
    for (const sw of screen.getAllByRole("switch")) expect((sw as HTMLButtonElement).disabled).toBe(false);
  });
});
