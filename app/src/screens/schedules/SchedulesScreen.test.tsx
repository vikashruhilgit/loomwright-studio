// @vitest-environment jsdom
// The Schedules & triggers screen (phase 7 item 05, AC1-AC8) against a scripted
// bridge (`fake-bridge.ts`): the states (loading, empty, populated, a route failure,
// unreachable with and without data), the timeline in the order the route sends,
// the trigger list with its switches, the 409 confirm, the firing history (missed
// reasons verbatim, repeats grouped, "Load older", the filter), the live refetch,
// untrusted text shown literally and the ⌘K commands. The real kernel's routes are
// covered by `kernel/test/gui-schedules.test.ts`; the built app by `e2e/schedules.spec.ts`.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, ApiResult, PlaybookListing, ScheduleEntry, StatusBody, Trigger } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { SCHEDULES_OWNER } from "./commands";
import { SCHEDULES_TEST_IDS as IDS } from "./model";
import { SchedulesScreen } from "./SchedulesScreen";
import { SubtitleFor } from "./Subtitle";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

// ---- A scripted kernel --------------------------------------------------------------------------------------

const STATUS: StatusBody = {
  kernel: { version: "1.0.0", uptime_s: 1, pid: 7 },
  kill_switch: { engaged: false, since: null },
  auth: [],
  sessions: [],
  kill_unconfirmed: [],
  orphaned: [],
  queue: { pending: 0, events: [] },
  wakeups: { pending: 0, items: [] },
  tokens_today: { day: "2026-10-30", agents: [] },
  cap_state: [],
};

const UNREACHABLE: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } };
const refused = (status: number, body: { readonly error: string } & Record<string, unknown>): ApiResult<unknown> => ({ ok: false, status, body });
const minutes = (n: number): string => new Date(Date.now() + n * 60_000).toISOString();
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function trigger(id: number, o: Partial<Trigger> = {}): Trigger {
  return {
    id,
    owning_agent: "mason",
    playbook: null,
    kind: "poll",
    spec: { source: "github", repos: ["studio-sandbox"], filters: {}, interval_seconds: 600 },
    action: "run_playbook",
    text: `Trigger ${id}`,
    enabled: true,
    enabled_changed_by: null,
    enabled_changed_at: null,
    next_fire_at: minutes(10),
    last_fired_at: null,
    last_result: null,
    created_by: "wright",
    created_at: "2026-10-21T09:00:00.000Z",
    ...o,
  };
}

function entry(kind: ScheduleEntry["kind"], id: number, at: string, o: Partial<ScheduleEntry> = {}): ScheduleEntry {
  return { kind, id, at, agent: kind === "trigger" ? "mason" : null, playbook: null, action: kind === "trigger" ? "run_playbook" : null, text: `Trigger ${id}`, task_id: null, ...o };
}

function playbook(slug: string, name: string): PlaybookListing {
  return {
    id: 1,
    slug,
    name,
    owning_agent: "mason",
    intent: "",
    status: "enabled",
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
  };
}

type Answer = ApiResult<unknown> | Promise<ApiResult<unknown>>;

interface Kernel {
  readonly fake: FakeBridge;
  readonly registry: CommandRegistry;
  triggers: Trigger[];
  playbooks: PlaybookListing[];
  entries: ScheduleEntry[];
  schedule: (req: ApiRequest) => Answer;
  toggle: (req: ApiRequest) => Answer;
}

interface Setup {
  readonly triggers?: Trigger[];
  readonly playbooks?: PlaybookListing[];
  readonly entries?: ScheduleEntry[];
  readonly schedule?: Kernel["schedule"];
  readonly toggle?: Kernel["toggle"];
}

function createKernel(setup: Setup = {}): Kernel {
  const fake = fakeBridge();
  const kernel: Kernel = {
    fake,
    registry: createCommandRegistry(),
    triggers: setup.triggers ?? [],
    playbooks: setup.playbooks ?? [],
    entries: setup.entries ?? [],
    schedule: setup.schedule ?? (() => ok({ entries: kernel.entries })),
    toggle:
      setup.toggle ??
      ((req) => {
        const id = Number(req.params?.id);
        const row = kernel.triggers.find((t) => t.id === id);
        if (row === undefined) return refused(404, { error: "not_found" });
        const next = { ...row, enabled: req.path.endsWith("/on") };
        kernel.triggers = kernel.triggers.map((t) => (t.id === id ? next : t));
        return ok({ trigger: next, changed: true });
      }),
  };
  fake.route("GET /status", () => ok(STATUS));
  fake.route("GET /triggers", () => ok({ triggers: kernel.triggers }));
  fake.route("GET /playbooks", () => ok({ playbooks: kernel.playbooks }));
  fake.route("GET /schedule", (req) => kernel.schedule(req));
  fake.route("GET /automations/history", () => ok({ rows: [], newest: null, next_before: null }));
  fake.route("POST /triggers/:id/on", (req) => kernel.toggle(req));
  fake.route("POST /triggers/:id/off", (req) => kernel.toggle(req));
  return kernel;
}

/**
 * Render the screen over `kernel`, with the title bar's count line beside it (the shell draws it, outside the screen,
 * from `./Subtitle.tsx`), and wait until the schedule's first answer (or its failure) is on it.
 */
async function mount(kernel: Kernel): Promise<void> {
  render(
    <>
      <SubtitleFor api={kernel.fake.bridge} />
      <SchedulesScreen api={kernel.fake.bridge} registry={kernel.registry} />
    </>,
  );
  await waitFor(() => expect(screen.queryByTestId(IDS.loading)).toBeNull());
}

/** Opens trigger `index`'s own page from the list. */
async function openTrigger(index = 0): Promise<void> {
  fireEvent.click((await screen.findAllByTestId(IDS.select))[index] as HTMLElement);
  await screen.findByTestId(IDS.detail);
}

async function start(setup: Setup = {}): Promise<Kernel> {
  const kernel = createKernel(setup);
  await mount(kernel);
  return kernel;
}

let nextEventId = 1;
/** A feed event of `kind` (the screen follows `kind` only). */
function emit(kernel: Kernel, kind: string): void {
  const id = nextEventId;
  nextEventId += 1;
  act(() => kernel.fake.emit({ type: "event", id, at: new Date(id * 1000).toISOString(), kind, session_id: null, task_id: null, payload: {} }));
}

const reads = (kernel: Kernel, key: string): ApiRequest[] => kernel.fake.requestsTo(key).map((r) => r.req);
const names = (testId: string): (string | null)[] => screen.getAllByTestId(testId).map((el) => el.textContent);

/** Triggers: a poll with a playbook, two cron, a once, and a disabled cron; the route's timeline in a deliberately unsorted order. */
function populated(): Setup {
  const triggers = [
    trigger(1, { playbook: "review-prs", text: "review", next_fire_at: minutes(10) }),
    trigger(2, { kind: "cron", spec: { cron: "0 9 * * 5", tz: "UTC" }, text: "Weekly changelog draft" }),
    trigger(3, { kind: "once", spec: { at: minutes(300) }, text: "Rotate the sandbox token" }),
    trigger(4, { kind: "cron", spec: { cron: "0 8 * * 1-5", tz: "UTC" }, text: "Morning digest", enabled: false, next_fire_at: null }),
  ];
  const entries = [
    entry("trigger", 3, minutes(300), { text: "Rotate the sandbox token" }),
    entry("trigger", 1, minutes(10), { playbook: "review-prs", text: "review" }),
    entry("wakeup", 5, minutes(60), { text: "PR #3 review may be ready", task_id: 7 }),
    entry("trigger", 2, minutes(900), { text: "Weekly changelog draft" }),
  ];
  return { triggers, entries, playbooks: [playbook("review-prs", "Review PRs on studio-sandbox")] };
}

// ---- The states ---------------------------------------------------------------------------------------------

describe("the states", () => {
  it("loading: four skeleton rows while the schedule has not answered, then the screen", async () => {
    let release: (value: ApiResult<unknown>) => void = () => undefined;
    const held = new Promise<ApiResult<unknown>>((resolve) => {
      release = resolve;
    });
    const kernel = createKernel({ ...populated(), schedule: () => held });
    render(<SchedulesScreen api={kernel.fake.bridge} registry={kernel.registry} />);
    const loading = await screen.findByTestId(IDS.loading);
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(loading.querySelectorAll(".schedules-skel")).toHaveLength(4);
    // Beside the busy region, not in it: assistive tech may hold back what changes inside `aria-busy`.
    expect(loading.previousElementSibling?.getAttribute("role")).toBe("status");
    expect(loading.previousElementSibling?.textContent).toBe("Loading the schedule");
    expect(screen.queryByTestId(IDS.timeline)).toBeNull();
    release(ok({ entries: kernel.entries }));
    await screen.findByTestId(IDS.timeline);
    expect(screen.queryByTestId(IDS.loading)).toBeNull();
  });

  it("empty: 'Nothing is scheduled.' and one action, Ask Wright to schedule something", async () => {
    await start();
    const empty = await screen.findByTestId(IDS.empty);
    expect(within(empty).getByRole("heading", { level: 2 }).textContent).toBe("Nothing is scheduled.");
    expect(empty.textContent).toContain("Studio ships none.");
    expect(within(empty).getAllByRole("button").map((b) => b.textContent)).toEqual(["Ask Wright to schedule something"]);
    expect(screen.queryByTestId(IDS.timeline)).toBeNull();
    fireEvent.click(screen.getByTestId(IDS.emptyAsk));
    expect(window.location.hash).toBe("#/chat");
  });

  it("is not 'empty' while a trigger exists, even with nothing upcoming (every trigger off)", async () => {
    await start({ triggers: [trigger(4, { enabled: false, next_fire_at: null })], entries: [] });
    await screen.findByTestId(IDS.triggers);
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(screen.getByTestId(IDS.timelineEmpty)).toBeTruthy();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });

  it("populated: the timeline and 'Triggers · N' with no trigger open; no h1 and no count line of its own", async () => {
    const { container } = render(<SchedulesScreen api={createKernel(populated()).fake.bridge} />);
    await screen.findByTestId(IDS.timeline);
    await screen.findByTestId(IDS.triggers);
    expect(container.querySelector("h1")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Upcoming · Today" })).toBeTruthy();
    expect(screen.getByTestId(IDS.triggersHeading).textContent).toBe("Triggers · 4");
    // The count line is the title bar's (`Subtitle`), not the screen body's.
    expect(screen.queryByTestId(IDS.summary)).toBeNull();
    expect(screen.queryByTestId(IDS.detail)).toBeNull();
  });

  it("a route failure with no data: a card saying why, distinct from the band; Try again reads once more", async () => {
    const kernel = await start({ ...populated(), schedule: () => refused(500, { error: "store_unreadable" }) });
    const card = await screen.findByTestId(IDS.error);
    expect(card.getAttribute("role")).toBe("alert");
    expect(within(card).getByRole("heading", { level: 2 }).textContent).toBe("Couldn't load the schedule");
    expect(screen.getByTestId(IDS.errorDetail).textContent).toBe("Something failed inside the kernel. Nothing on this screen was changed.");
    expect(screen.queryByRole("alert", { name: /reach the kernel/i })).toBeNull();
    kernel.schedule = () => ok({ entries: kernel.entries });
    fireEvent.click(screen.getByTestId(IDS.retry));
    await screen.findByTestId(IDS.timeline);
    expect(screen.queryByTestId(IDS.error)).toBeNull();
  });

  it("Try again hands focus to Refresh when the card it sat on is replaced by the schedule", async () => {
    const kernel = await start({ ...populated(), schedule: () => refused(500, { error: "store_unreadable" }) });
    const retry = await screen.findByTestId(IDS.retry);
    retry.focus();
    kernel.schedule = () => ok({ entries: kernel.entries });
    fireEvent.click(retry);
    await screen.findByTestId(IDS.timeline);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Refresh" }));
  });

  it("a plain first load leaves focus where it was: nothing armed the Try again hand-off", async () => {
    await start(populated());
    await screen.findByTestId(IDS.timeline);
    expect(document.activeElement).toBe(document.body);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Refresh" }));
  });

  it("Try again does not steal focus from a control the user moved to before the answer landed", async () => {
    let release: (value: ApiResult<unknown>) => void = () => undefined;
    const held = new Promise<ApiResult<unknown>>((resolve) => {
      release = resolve;
    });
    const kernel = await start({ ...populated(), schedule: () => refused(500, { error: "store_unreadable" }) });
    const retry = await screen.findByTestId(IDS.retry);
    retry.focus();
    kernel.schedule = () => held;
    fireEvent.click(retry);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    try {
      elsewhere.focus();
      release(ok({ entries: kernel.entries }));
      await screen.findByTestId(IDS.timeline);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("a route failure with data: the rows stay and a notice says what was not refreshed", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.timeline);
    kernel.schedule = () => refused(500, { error: "store_unreadable" });
    emit(kernel, "trigger_fired");
    const notice = await screen.findByTestId(IDS.notice);
    expect(notice.textContent).toBe("Couldn't refresh the schedule: something failed inside the kernel. What is shown is the last read.");
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(4);
    expect(screen.queryByTestId(IDS.error)).toBeNull();
  });
});

// ---- AC1: the timeline ---------------------------------------------------------------------------------------

describe("the upcoming timeline", () => {
  // The screen splits entries by `now`'s LOCAL day ("Today", then "Later"), and `populated()` dates them relative to
  // `Date.now()`. With a real clock, from 19:00 local the +300 min entry falls on the next day and moves under "Later",
  // so these tests failed every evening (in CI's UTC, 19:00-24:00). Pin the clock to 09:30 LOCAL time, whatever the
  // machine's timezone: +10/+60/+300 min are then today and +900 min is tomorrow. Only `Date` is faked; the real timers
  // that `waitFor` and `sleep` use keep running.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 22, 9, 30, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the entries in the order the route sent them and sorts nothing", async () => {
    await start(populated());
    await screen.findByTestId(IDS.timeline);
    expect(names(IDS.entryName)).toEqual(["Rotate the sandbox token", "Review PRs on studio-sandbox", "Wake-up #5 · task #7", "Weekly changelog draft"]);
    expect(screen.getAllByTestId(IDS.entry).map((e) => e.getAttribute("data-kind"))).toEqual(["trigger", "trigger", "wakeup", "trigger"]);
  });

  it("is a labelled list; what a trigger waits for comes from its own row, a wake-up shows its reason", async () => {
    await start(populated());
    // "Upcoming · Today" and, when some entry is due on a later day, "Later": one region holds every entry.
    await screen.findByRole("heading", { level: 2, name: "Upcoming · Today" });
    expect(within(screen.getByTestId(IDS.timeline)).getAllByRole("listitem")).toHaveLength(4);
    await waitFor(() => expect(names(IDS.entrySpec)[1]).toBe("When something changes in studio-sandbox"));
    const specs = names(IDS.entrySpec);
    // The pinned clock puts 300 minutes ahead at 14:30 today.
    expect(specs[0]).toBe("Once, today 14:30");
    expect(specs[2]).toBe("Reason: PR #3 review may be ready");
    expect(specs[3]).toMatch(/^Every Friday at 09:00( \(UTC\))?$/);
  });

  it("has a generic icon and no spec for a trigger whose row has not loaded", async () => {
    const kernel = createKernel({ ...populated() });
    kernel.fake.route("GET /triggers", () => new Promise<never>(() => undefined));
    await mount(kernel);
    await screen.findByTestId(IDS.timeline);
    expect(names(IDS.entrySpec)[0]).toBe("");
    expect(names(IDS.entrySpec)[2]).toBe("Reason: PR #3 review may be ready");
  });
});

// ---- AC4: the trigger list and its switches --------------------------------------------------------------------

describe("the trigger list", () => {
  it("names each trigger by its playbook's name, else its text, with a switch named '<name> trigger is on|off'", async () => {
    await start(populated());
    await screen.findByTestId(IDS.triggers);
    const switches = screen.getAllByRole("switch");
    expect(switches.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Review PRs on studio-sandbox trigger is on",
      "Weekly changelog draft trigger is on",
      "Rotate the sandbox token trigger is on",
      "Morning digest trigger is off",
    ]);
    expect(switches.map((s) => s.getAttribute("aria-checked"))).toEqual(["true", "true", "true", "false"]);
  });

  it("a disabled trigger shows its switch off and is absent from the upcoming timeline", async () => {
    await start(populated());
    await screen.findByTestId(IDS.triggers);
    expect(screen.getByRole("switch", { name: "Morning digest trigger is off" }).getAttribute("aria-checked")).toBe("false");
    expect(names(IDS.entryName)).not.toContain("Morning digest");
  });

  it("turning a trigger off calls POST /triggers/:id/off with no body, then reads the new state", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Weekly changelog draft trigger is on" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Weekly changelog draft trigger is off" }).getAttribute("aria-checked")).toBe("false"));
    const posts = kernel.fake.requests.filter((r) => r.req.method === "POST");
    expect(posts.map((p) => [p.req.path, p.req.params, p.req.body])).toEqual([["/triggers/:id/off", { id: 2 }, undefined]]);
    expect(reads(kernel, "GET /schedule").length).toBeGreaterThanOrEqual(2);
  });

  it("turning a trigger on calls POST /triggers/:id/on", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Morning digest trigger is off" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Morning digest trigger is on" })).toBeTruthy());
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST").map((p) => [p.req.path, p.req.params, p.req.body])).toEqual([["/triggers/:id/on", { id: 4 }, undefined]]);
  });

  it("shows a refusal as the kernel's error code in the row, never a throw", async () => {
    await start({ ...populated(), toggle: () => refused(404, { error: "not_found" }) });
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Weekly changelog draft trigger is on" }));
    const error = await screen.findByTestId(IDS.rowError);
    expect(error.textContent).toBe("The kernel refused, so nothing was changed.");
    expect(error.getAttribute("role")).toBe("alert");
    // The switch still says what the kernel last reported.
    expect(screen.getByRole("switch", { name: "Weekly changelog draft trigger is on" }).getAttribute("aria-checked")).toBe("true");
  });

  it("a toggle the kernel could not be asked is a refusal in words", async () => {
    await start({ ...populated(), toggle: () => UNREACHABLE });
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Weekly changelog draft trigger is on" }));
    expect((await screen.findByTestId(IDS.rowError)).textContent).toBe("Couldn't reach the kernel, so nothing was changed.");
  });

  it("sends one request for a double click while the first is unanswered", async () => {
    let release: (value: ApiResult<unknown>) => void = () => undefined;
    const held = new Promise<ApiResult<unknown>>((resolve) => {
      release = resolve;
    });
    const kernel = await start({ ...populated(), toggle: () => held });
    await screen.findByTestId(IDS.triggers);
    const sw = screen.getByRole("switch", { name: "Weekly changelog draft trigger is on" });
    fireEvent.click(sw);
    fireEvent.click(sw);
    expect(sw.getAttribute("aria-busy")).toBe("true");
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(1);
    release(ok({ trigger: kernel.triggers[1], changed: true }));
    await waitFor(() => expect(sw.getAttribute("aria-busy")).toBeNull());
  });
});

describe("the confirm for a once trigger whose time has passed", () => {
  const needsConfirm: Setup["toggle"] = (req) => {
    if ((req.body as { confirm?: unknown } | undefined)?.confirm === true) return ok({ trigger: trigger(4, { enabled: true }), changed: true });
    return refused(409, { error: "needs_confirmation", message: "this once trigger's time has passed", fires_at: new Date().toISOString() });
  };

  it("a 409 needs_confirmation opens a dialog that says it would fire at once; confirming resends with {confirm: true}", async () => {
    const kernel = await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    const sw = screen.getByRole("switch", { name: "Morning digest trigger is off" });
    sw.focus();
    fireEvent.click(sw);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("would fire it at once");
    expect(dialog.textContent).toContain("Morning digest");
    // Nothing was confirmed yet: the first request carried no body.
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST").map((p) => p.req.body)).toEqual([undefined]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on and fire now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(2));
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST").map((p) => [p.req.path, p.req.body])).toEqual([
      ["/triggers/:id/on", undefined],
      ["/triggers/:id/on", { confirm: true }],
    ]);
  });

  it("confirming after the kernel dropped sends nothing and says so in the row, never a silent close", async () => {
    const kernel = await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Morning digest trigger is off" }));
    const dialog = await screen.findByRole("dialog");
    kernel.schedule = () => UNREACHABLE;
    emit(kernel, "trigger_fired");
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toContain("last known"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn on and fire now" }));
    expect((await screen.findByTestId(IDS.rowError)).textContent).toBe("Couldn't reach the kernel, so nothing was changed.");
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(1);
  });

  it("Escape closes it with nothing sent, and focus returns to the switch that opened it", async () => {
    const kernel = await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    const sw = screen.getByRole("switch", { name: "Morning digest trigger is off" });
    sw.focus();
    fireEvent.click(sw);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(sw));
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(1);
  });

  it("when nothing held focus as the confirm opened, closing it lands focus on that trigger's switch", async () => {
    await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("switch", { name: "Morning digest trigger is off" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("switch", { name: "Morning digest trigger is off" })));
  });

  it("closing it does not pull focus to the switch when focus is already on the control that had it", async () => {
    await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    const other = screen.getAllByRole("switch", { name: /Weekly changelog draft/ })[0] as HTMLElement;
    other.focus();
    fireEvent.click(screen.getByRole("switch", { name: "Morning digest trigger is off" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await sleep(30);
    expect(document.activeElement).toBe(other);
  });

  it("Cancel closes it the same way", async () => {
    const kernel = await start({ ...populated(), toggle: needsConfirm });
    await screen.findByTestId(IDS.triggers);
    fireEvent.click(screen.getByRole("switch", { name: "Morning digest trigger is off" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Cancel/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toHaveLength(1);
  });
});

// ---- AC5: the kernel unreachable -------------------------------------------------------------------------------------

describe("the kernel unreachable", () => {
  it("keeps the last data, marks it last known and disables every control that needs the kernel", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    kernel.schedule = () => UNREACHABLE;
    emit(kernel, "trigger_fired");
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 3 triggers on · last known"));
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(4);
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(screen.queryByTestId(IDS.error)).toBeNull();
    for (const sw of screen.getAllByRole("switch")) expect((sw as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled).toBe(true);
    // The filter only changes what is shown of data held, so it stays usable.
    expect((screen.getByRole("button", { name: "Events" }) as HTMLButtonElement).disabled).toBe(false);
    // A click on a disabled switch sends nothing.
    fireEvent.click(screen.getAllByRole("switch")[0] as HTMLElement);
    expect(kernel.fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
  });

  it("recovers by itself when the next event brings an answer", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.timeline);
    kernel.schedule = () => UNREACHABLE;
    emit(kernel, "trigger_fired");
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toContain("last known"));
    kernel.schedule = () => ok({ entries: kernel.entries });
    emit(kernel, "trigger_fired");
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toBe("4 upcoming · 3 triggers on"));
    for (const sw of screen.getAllByRole("switch")) expect((sw as HTMLButtonElement).disabled).toBe(false);
  });

  it("with no data at all it says the status is unknown, never 'nothing is scheduled'", async () => {
    await start({ ...populated(), schedule: () => UNREACHABLE });
    expect(await screen.findByTestId(IDS.unknown)).toBeTruthy();
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

// ---- AC7: live updates ---------------------------------------------------------------------------------------------

describe("live updates", () => {
  it.each(["trigger_fired", "trigger_toggled", "wakeup_scheduled", "playbook_enabled"])("a %s event reads the schedule again", async (kind) => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.timeline);
    const before = reads(kernel, "GET /schedule").length;
    emit(kernel, kind);
    await waitFor(() => expect(reads(kernel, "GET /schedule").length).toBe(before + 1));
  });

  it("an event of another kind reads nothing", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.timeline);
    const before = reads(kernel, "GET /schedule").length;
    emit(kernel, "session_started");
    emit(kernel, "connector_status");
    await sleep(500);
    expect(reads(kernel, "GET /schedule")).toHaveLength(before);
  });

  it("a burst of events is throttled to a read or two", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.timeline);
    const before = reads(kernel, "GET /schedule").length;
    for (let i = 0; i < 6; i += 1) emit(kernel, "trigger_fired");
    await sleep(700);
    const extra = reads(kernel, "GET /schedule").length - before;
    expect(extra).toBeGreaterThanOrEqual(1);
    expect(extra).toBeLessThanOrEqual(2);
  });

  it("shows the new entry with no loading state in between", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    const before = screen.getAllByTestId(IDS.trigger);
    // The route answers slowly this time: the rows on screen must stay until it does.
    let release: (value: ApiResult<unknown>) => void = () => undefined;
    kernel.schedule = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    kernel.entries = [...kernel.entries, entry("wakeup", 9, minutes(1200), { text: "later" })];
    emit(kernel, "trigger_missed");
    await waitFor(() => expect(reads(kernel, "GET /schedule").length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByTestId(IDS.loading)).toBeNull();
    expect(screen.getAllByTestId(IDS.entry)).toHaveLength(4);
    release(ok({ entries: kernel.entries }));
    await waitFor(() => expect(screen.getAllByTestId(IDS.entry)).toHaveLength(5));
    expect(names(IDS.entryName).at(-1)).toBe("Wake-up #9");
    // Rows already shown were updated in place, not remounted.
    expect(screen.getAllByTestId(IDS.trigger)[0]).toBe(before[0]);
  });
});

// ---- Untrusted text ---------------------------------------------------------------------------------------------

describe("untrusted text", () => {
  it("shows a trigger's text, a wake-up's reason and a playbook's name literally, never as markup", async () => {
    const markup = "<img src=x onerror=alert(1)>";
    const bold = "<b>loud</b>";
    const { container } = render(
      <SchedulesScreen
        api={
          createKernel({
            triggers: [trigger(1, { text: markup }), trigger(2, { playbook: "p", text: "x" })],
            playbooks: [playbook("p", bold)],
            entries: [entry("trigger", 1, minutes(5), { text: markup }), entry("wakeup", 3, minutes(9), { text: markup })],
          }).fake.bridge
        }
      />,
    );
    await screen.findByTestId(IDS.timeline);
    await screen.findByTestId(IDS.triggers);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b:not(.schedules-clip)")).toBeNull();
    expect(names(IDS.entryName)[0]).toBe(markup);
    expect(names(IDS.entrySpec)[1]).toBe(`Reason: ${markup}`);
    expect(screen.getAllByTestId(IDS.trigger).map((t) => within(t).getAllByRole("cell")[1]?.textContent)).toEqual([markup, bold]);
    expect(screen.getByRole("switch", { name: `${markup} trigger is on` })).toBeTruthy();
  });

});

// ---- AC6: the keyboard and the palette ---------------------------------------------------------------------------------

describe("the keyboard", () => {
  it("every control is a real button or link", async () => {
    await start(populated());
    await screen.findByTestId(IDS.triggers);
    for (const el of [...screen.getAllByRole("switch"), ...screen.getAllByTestId(IDS.select), screen.getByRole("button", { name: "Events" })]) {
      expect(el.tagName).toBe("BUTTON");
      expect(el.getAttribute("tabindex")).not.toBe("-1");
    }
  });

  it("J and K move focus between the triggers, and stop at the ends", async () => {
    await start(populated());
    await screen.findByTestId(IDS.triggers);
    const selects = screen.getAllByTestId(IDS.select);
    selects[0]?.focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "j" });
    expect(document.activeElement).toBe(selects[1]);
    fireEvent.keyDown(document.activeElement as Element, { key: "j" });
    fireEvent.keyDown(document.activeElement as Element, { key: "j" });
    fireEvent.keyDown(document.activeElement as Element, { key: "j" });
    expect(document.activeElement).toBe(selects[3]);
    fireEvent.keyDown(document.activeElement as Element, { key: "k" });
    expect(document.activeElement).toBe(selects[2]);
    selects[0]?.focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "k" });
    expect(document.activeElement).toBe(selects[0]);
  });

  it("J and K also move from a trigger's switch to the next trigger's row", async () => {
    await start(populated());
    await screen.findByTestId(IDS.triggers);
    const selects = screen.getAllByTestId(IDS.select);
    (screen.getAllByRole("switch")[0] as HTMLElement).focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "j" });
    expect(document.activeElement).toBe(selects[1]);
  });

});

describe("the ⌘K commands", () => {
  const owned = (kernel: Kernel): string[] => kernel.registry.list().filter((c) => c.owner === SCHEDULES_OWNER).map((c) => c.id);
  const command = (kernel: Kernel, id: string) => {
    const found = kernel.registry.get(id);
    if (found === undefined) throw new Error(`no command ${id}`);
    return found;
  };

  it("registers Show missed fires and Refresh schedule under owner schedules while mounted, and unregisters them on unmount", async () => {
    const kernel = await start(populated());
    expect(owned(kernel)).toEqual(["schedules.show-missed", "schedules.refresh"]);
    expect(kernel.registry.list().map((c) => c.title)).toEqual(["Show missed fires", "Refresh schedule"]);
    cleanup();
    expect(owned(kernel)).toEqual([]);
  });

  it("Show missed fires goes to the history on its 'Not fired' filter", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    act(() => {
      void command(kernel, "schedules.show-missed").run();
    });
    expect(window.location.hash).toBe("#/automations/history/missed");
  });

  it("Refresh schedule reads the schedule and the open trigger's history again, and is disabled while the kernel is unreachable", async () => {
    const kernel = await start(populated());
    await screen.findByTestId(IDS.triggers);
    const refresh = command(kernel, "schedules.refresh");
    expect(refresh.enabled?.()).toBe(true);
    const schedules = reads(kernel, "GET /schedule").length;
    await openTrigger();
    const firesOfOne = () => reads(kernel, "GET /automations/history").filter((r) => r.query?.trigger === "1").length;
    await waitFor(() => expect(firesOfOne()).toBe(1));
    const fires = firesOfOne();
    await act(async () => {
      await refresh.run();
    });
    await waitFor(() => expect(reads(kernel, "GET /schedule")).toHaveLength(schedules + 1));
    await waitFor(() => expect(firesOfOne()).toBe(fires + 1));
    kernel.schedule = () => UNREACHABLE;
    emit(kernel, "trigger_fired");
    await waitFor(() => expect(screen.getByTestId(IDS.summary).textContent).toContain("last known"));
    expect(command(kernel, "schedules.refresh").enabled?.()).toBe(false);
    expect(command(kernel, "schedules.show-missed").enabled?.() ?? true).toBe(true);
  });
});

describe("D312", () => {
  it("a trigger's last result is in words, never the kernel's code", async () => {
    const setup = populated();
    const kernel = createKernel({ ...setup });
    kernel.triggers = kernel.triggers.map((t, i) => (i === 0 ? { ...t, last_result: "missed_kill_switch" } : t));
    await mount(kernel);
    await openTrigger();
    expect(screen.getByTestId(IDS.detail).textContent).toContain("missed · kill switch");
    expect(screen.getByTestId(IDS.detail).textContent).not.toContain("missed_kill_switch");
  });

  it("Refresh asks for the triggers again after their own read failed", async () => {
    const kernel = createKernel({ ...populated() });
    kernel.fake.route("GET /triggers", () => refused(500, { error: "store_error" }));
    await mount(kernel);
    const before = reads(kernel, "GET /triggers").length;
    kernel.fake.route("GET /triggers", () => ok({ triggers: kernel.triggers }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(reads(kernel, "GET /triggers").length).toBeGreaterThan(before));
    expect((await screen.findAllByTestId(IDS.select)).length).toBe(kernel.triggers.length);
  });
});

describe("ending a trigger or a wake-up for good (D322)", () => {
  const withEnds = (setup: Setup = populated()) => {
    const kernel = createKernel(setup);
    kernel.fake.route("POST /triggers/:id/remove", (req) => {
      kernel.triggers = kernel.triggers.filter((t) => t.id !== req.params?.id);
      kernel.entries = kernel.entries.filter((e) => e.kind !== "trigger" || e.id !== req.params?.id);
      return ok({ id: req.params?.id, removed: true });
    });
    kernel.fake.route("POST /wakeups/:id/cancel", (req) => {
      kernel.entries = kernel.entries.filter((e) => e.kind !== "wakeup" || e.id !== req.params?.id);
      return ok({ id: req.params?.id, cancelled: true });
    });
    return kernel;
  };
  const press = (name: string) => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name }));

  it("Delete asks first and says what a playbook loses; only then is the trigger removed and its detail closed", async () => {
    const kernel = withEnds();
    await mount(kernel);
    await openTrigger(0);
    fireEvent.click(screen.getByTestId(IDS.remove));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete this trigger?");
    expect(dialog.textContent).toContain("This playbook no longer starts by itself.");
    press("Cancel");
    expect(reads(kernel, "POST /triggers/:id/remove")).toEqual([]);
    fireEvent.click(screen.getByTestId(IDS.remove));
    press("Delete");
    await waitFor(() => expect(screen.queryByTestId(IDS.detail)).toBeNull());
    expect(reads(kernel, "POST /triggers/:id/remove")).toMatchObject([{ params: { id: 1 } }]);
    await waitFor(() => expect(screen.getAllByTestId(IDS.trigger)).toHaveLength(3));
  });

  it("Cancel ends one wake-up; the kernel's own after a usage limit has no Cancel", async () => {
    const setup = populated();
    const kernel = withEnds({ ...setup, entries: [...(setup.entries ?? []), entry("wakeup", 6, minutes(70), { text: "cap_reset:subscription:five_hour" })] });
    await mount(kernel);
    const buttons = await screen.findAllByTestId(IDS.cancelWakeup);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Cancel Wake-up #5 · task #7"]);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(screen.getByRole("alertdialog").textContent).toContain("PR #3 review may be ready");
    press("Cancel the wake-up");
    await waitFor(() => expect(screen.queryByTestId(IDS.cancelWakeup)).toBeNull());
    expect(reads(kernel, "POST /wakeups/:id/cancel")).toMatchObject([{ params: { id: 5 } }]);
  });

  it("one that fired in the meantime is said", async () => {
    const kernel = withEnds();
    kernel.fake.route("POST /wakeups/:id/cancel", () => refused(409, { error: "not_pending" }));
    await mount(kernel);
    fireEvent.click(await screen.findByTestId(IDS.cancelWakeup));
    press("Cancel the wake-up");
    expect((await screen.findByTestId(IDS.endError)).textContent).toContain("This wake-up has fired already, or was cancelled.");
  });
});

describe("one that waits for a page or a run (D324)", () => {
  const watch = { waits: "the page https://harbour.test/tickets changes", counts: "All text of the page.", looks: "It looks every hour. Looking uses no AI.", looked_at: minutes(-60), found: "The page asks for a sign-in.", failed: true, started_at: null };
  it("says so in its row and in its details: what it waits for, what counts, when it looks and why the last look failed", async () => {
    const setup = populated();
    const first = setup.triggers?.[0] as Trigger;
    await mount(createKernel({ ...setup, triggers: [{ ...first, kind: "poll", spec: { source: "web.page" }, watch }, ...(setup.triggers ?? []).slice(1)] }));
    const row = screen.getAllByTestId(IDS.trigger)[0] as HTMLElement;
    expect(row.textContent).toContain("When the page https://harbour.test/tickets changes");
    expect(row.textContent).toContain("the look failed");
    await openTrigger(0);
    const text = screen.getByTestId(IDS.detail).textContent ?? "";
    for (const words of [watch.counts, watch.looks, "Next look", "Last start", "none yet"]) expect(text).toContain(words);
    expect(screen.getByTestId(IDS.lastLook).textContent).toMatch(/It failed\. The page asks for a sign-in\.$/);
  });
});
