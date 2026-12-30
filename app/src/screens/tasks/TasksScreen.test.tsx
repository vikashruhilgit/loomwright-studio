/// <reference types="node" />
// @vitest-environment jsdom
// The Tasks screen over a scriptable bridge (`../../store/fake-bridge`): the
// bridge guard, the four columns and honest badges, the empty state, the open
// card (facts, history, the session's log read after the last seq), Stop and
// Kill, the ⌘K commands, the live refetch, the kernel going away, the keys, and
// the token-only stylesheet.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ComponentType } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { metaText } from "./model";

// `metaText` runs once per card render: a pass-through spy counts card renders (the redraw test at the end).
vi.mock("./model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./model")>();
  return { ...actual, metaText: vi.fn(actual.metaText) };
});
import { App } from "../../App";
import type {
  ApiRequest,
  ApiResult,
  EventFrame,
  PausedRunView,
  PlaybookRun,
  RosterEntry,
  SessionOutputRow,
  SessionSummary,
  StudioBridge,
  TaskBoardGroup,
  TaskBoardItem,
  TaskHistoryResponse,
  TasksResponse,
} from "../../api/contract";
import { dateText } from "../../components/format";
import { installKeyboardMap } from "../../commands/keyboard";
import { createCommandRegistry } from "../../commands/registry";
import type { CommandRegistry } from "../../commands/registry";
import { Icon } from "../../components/icons";
import type { IconName } from "../../components/icons";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { screen as tasksScreen } from "./index";
import { resetLastBoards } from "./lastKnown";
import { EMPTY_TITLE } from "./TasksViews";
import { dismissFailure } from "./DismissSession";
import { PAUSED_RUNS_POLL_MS, QUIET_RUNS_POLL_MS } from "./runs-read";
import { TASKS_COMMANDS, TASKS_OWNER, TasksScreen } from "./TasksScreen";

const ESC = "\u001b";
const RLO = "‮";
const OUTPUT = "GET /sessions/:id/output";
const TASKS = "GET /tasks";
const HISTORY = "GET /tasks/:kind/:id";

/** `minutes` ago, but never before today's midnight: every fixture card is "today", whenever the suite runs. */
function stamp(minutes: number): string {
  const midnight = new Date();
  midnight.setHours(0, 0, 1, 0);
  return new Date(Math.max(Date.now() - minutes * 60_000, midnight.getTime())).toISOString();
}

function card(kind: TaskBoardItem["kind"], id: number, state: string, overrides: Partial<TaskBoardItem> = {}): TaskBoardItem {
  return { kind, id, title: kind === "session" ? null : `Title ${id}`, state, agent: "mason", playbook: null, item_ref: null, session: null, tokens: null, started: stamp(30), ended: null, updated: stamp(5), creator_agent: null, creator_session: null, ticket_pr: null, auth_recovered_by: null, settled: null, ...overrides };
}

function summary(id: number, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return { id, agent: "mason", status: "running", model: "sonnet", started: stamp(20), ended: null, tokens: 1234, cwd: "/work", playbook: null, ...overrides };
}

function outRow(sessionId: number, seq: number, text = `line ${seq}`): SessionOutputRow {
  return { id: sessionId * 10_000 + seq, session_id: sessionId, seq, kind: "assistant_text", payload: { text }, created_at: stamp(1) };
}

function roster(id: string): RosterEntry {
  return {
    id,
    display_name: id,
    avatar: { shape: "octopus", hue: "crew-teal" },
    status: "active",
    created_by: null,
    approval_id: null,
    model: null,
    settings_error: null,
    tokens_today: 0,
    tokens_per_day: null,
    sessions_running: 0,
    sessions_at_once: null,
  };
}

/** The kernel's grouping: the page ordered newest first, then grouped by state in order of first appearance. */
function groupsOf(items: readonly TaskBoardItem[]): TaskBoardGroup[] {
  const sorted = [...items].sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : b.id - a.id));
  const groups: { state: string; items: TaskBoardItem[] }[] = [];
  for (const item of sorted) {
    const group = groups.find((g) => g.state === item.state);
    if (group === undefined) groups.push({ state: item.state, items: [item] });
    else group.items.push(item);
  }
  return groups;
}

interface Kernel {
  items: TaskBoardItem[];
  /** The cursor `GET /tasks` answers with; `null` (the default) when the page holds every row. */
  next_before: string | null;
  sessions: SessionSummary[];
  /** The crew roster `GET /agents` answers with. */
  agents: RosterEntry[];
  output: Map<number, SessionOutputRow[]>;
  events: Map<string, EventFrame[]>;
  /** What `GET /tasks` answers as `skipped`; `null` (the default) for none counted. */
  skipped?: TasksResponse["skipped"];
  /** The runs a card's history answers, by `kind:id`; none by default. */
  runs?: Map<string, PlaybookRun[]>;
}

function board(): TaskBoardItem[] {
  return [
    card("task", 12, "waiting", { agent: "wright", title: "Pick the repos Mason reviews first", updated: stamp(40) }),
    card("session", 39, "failed:auth", { agent: "ada", ended: stamp(30), updated: stamp(30) }),
    card("task", 9, "working", { title: "Review PR #3", session: 41, updated: stamp(2) }),
    card("playbook_run", 18, "running", { agent: "ada", title: "Weekly changelog draft", playbook: 2, session: 42, tokens: 4210, updated: stamp(3) }),
    card("session", 44, "running", { agent: "wright", updated: stamp(4) }),
    card("task", 7, "parked", { title: "Check for new PRs", updated: stamp(50) }),
    card("session", 38, "interrupted", { agent: "ada", ended: stamp(60), updated: stamp(60) }),
    card("task", 5, "done", { title: "Review PR #2", updated: stamp(70) }),
    card("playbook_run", 16, "failed", { title: "Review PRs", playbook: 1, ended: stamp(80), updated: stamp(80) }),
    card("session", 40, "stopped", { ended: stamp(90), updated: stamp(90) }),
  ];
}

function history(kernel: Kernel, req: ApiRequest): ApiResult<unknown> {
  const kind = String(req.params?.kind);
  const id = Number(req.params?.id);
  const item = kernel.items.find((i) => i.kind === kind && i.id === id);
  if (item === undefined) return { ok: false, status: 404, body: { error: "not_found" } };
  const sessionIds = item.kind === "session" ? [item.id] : item.session === null ? [] : [item.session];
  const body: TaskHistoryResponse = {
    item,
    events: kernel.events.get(`${kind}:${id}`) ?? [],
    runs: kernel.runs?.get(`${kind}:${id}`) ?? [],
    sessions: kernel.sessions.filter((s) => sessionIds.includes(s.id)),
    approvals: [],
  };
  return ok(body);
}

function setApi(api: StudioBridge | undefined): void {
  if (api === undefined) delete (window as unknown as { api?: StudioBridge }).api;
  else (window as unknown as { api?: StudioBridge }).api = api;
}

interface Mounted {
  readonly fake: FakeBridge;
  readonly kernel: Kernel;
  readonly registry: CommandRegistry;
  unmount(): void;
}

async function mount(initial: Partial<Kernel> = {}, registry: CommandRegistry = createCommandRegistry(), connection?: FakeBridge["connectionAnswer"]): Promise<Mounted> {
  const kernel: Kernel = { items: board(), next_before: null, agents: [roster("mason"), roster("ada"), roster("wright")], sessions: [summary(41), summary(42), summary(44, { agent: "wright" })], output: new Map(), events: new Map(), ...initial };
  const fake = fakeBridge(connection);
  fake.route(TASKS, () => ok({ groups: groupsOf(kernel.items), next_before: kernel.next_before, skipped: kernel.skipped ?? null }));
  fake.route(HISTORY, (req) => history(kernel, req));
  fake.route("GET /agents", () => ok({ agents: kernel.agents }));
  fake.route("GET /status", () => ok({}));
  fake.route("GET /sessions", () => ok({ sessions: [...kernel.sessions] }));
  fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
  fake.route(OUTPUT, (req) => {
    const id = Number(req.params?.id);
    const after = Number(req.query?.after ?? "0");
    return ok({ rows: (kernel.output.get(id) ?? []).filter((r) => r.seq > after) });
  });
  setApi(fake.bridge);
  // The count line is the title bar's (`ScreenDefinition.Subtitle`): the shell draws it beside the title, here beside the screen.
  const Subtitle = tasksScreen.Subtitle as ComponentType;
  const view = render(
    <>
      <Subtitle />
      <TasksScreen api={fake.bridge} registry={registry} />
    </>,
  );
  await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).not.toBe("loading"));
  return { fake, kernel, registry, unmount: view.unmount };
}

let eventId = 0;
function event(kind: string, sessionId: number | null = null, taskId: number | null = null): EventFrame {
  eventId += 1;
  return { type: "event", id: eventId, at: new Date().toISOString(), kind, session_id: sessionId, task_id: taskId, payload: {} };
}

function reads(fake: FakeBridge, key: string): ApiRequest[] {
  return fake.requestsTo(key).map((r) => r.req);
}

function cardEl(key: string): HTMLElement {
  return screen.getByTestId(`task-card-${key}`);
}

function column(id: string): HTMLElement {
  return screen.getByTestId(`tasks-col-${id}`);
}

function keysIn(id: string): string[] {
  return within(column(id))
    .queryAllByRole("button")
    .filter((b) => b.closest(".tasks-card-dismiss, .tasks-col-head") === null) // D128: an interrupted card's Dismiss row is not a card, and nor is the heading
    .map((b) => b.getAttribute("data-card-key") ?? "");
}

async function openCard(key: string): Promise<void> {
  await act(async () => {
    fireEvent.click(cardEl(key));
  });
  await waitFor(() => expect(screen.getByTestId("task-detail")).toBeTruthy());
}

afterEach(() => {
  cleanup();
  resetLastBoards();
  setApi(undefined);
  window.location.hash = "";
});

describe("the bridge guard", () => {
  it("with no window.api, renders a plain state and throws nothing", () => {
    setApi(undefined);
    const Component = tasksScreen.Component;
    expect(() => render(<Component />)).not.toThrow();
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("no-bridge");
    expect(screen.getByText("This window has no connection to the kernel, so there is nothing to show.")).toBeTruthy();
  });

  it("keeps the shell's screen definition", () => {
    expect(tasksScreen.id).toBe("tasks");
    expect(tasksScreen.title).toBe("Tasks");
    expect(tasksScreen.nav).toEqual({ label: "Tasks", order: 6, shortcut: "⌘6" });
  });
});

describe("the board", () => {
  it("shows the cards in the mockup's four columns, each a labelled region, in its order", async () => {
    await mount();
    const regions = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    expect(regions).toHaveLength(4);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Waiting on you", "Working", "Parked", "Done today"]);
    expect(screen.getByRole("region", { name: "Waiting on you" })).toBe(column("wait"));
    expect(keysIn("wait").sort()).toEqual(["session:39", "task:12"]);
    expect(keysIn("work").sort()).toEqual(["playbook_run:18", "session:44", "task:9"]);
    expect(keysIn("park").sort()).toEqual(["session:38", "task:7"]);
    expect(keysIn("done").sort()).toEqual(["playbook_run:16", "session:40", "task:5"]);
  });

  it("names every card button: kind, id, title and state, as the mockup's aria-label", async () => {
    await mount();
    expect(screen.getByRole("button", { name: "Task 12: Pick the repos Mason reviews first, waiting" })).toBe(cardEl("task:12"));
    expect(screen.getByRole("button", { name: "Playbook run 18: Weekly changelog draft, running" })).toBe(cardEl("playbook_run:18"));
    // Session 39 is not in `GET /sessions`: the kernel's own fallback, `Session #<id>`.
    expect(screen.getByRole("button", { name: "Session 39: Session #39, failed:auth" })).toBe(cardEl("session:39"));
  });

  it("AC8: a session card names the kernel's title matched from `GET /sessions` by id, else `Session #<id>`; no text reads `ad hoc session` or `playbook #N`", async () => {
    const items = [
      card("session", 60, "running", { agent: "mason", playbook: 2, updated: stamp(1) }),
      card("session", 61, "completed", { agent: "wright", playbook: null, ended: stamp(2), updated: stamp(2) }),
      card("session", 62, "stopped", { agent: "ada", playbook: 5, ended: stamp(3), updated: stamp(3) }),
    ];
    const sessions = [
      summary(60, { playbook: 2, title: "Weekly changelog draft" }),
      summary(61, { agent: "wright", status: "completed", title: `Why is the build red?${RLO}` }),
      summary(62, { agent: "ada", status: "stopped", playbook: 5 }),
    ];
    await mount({ items, sessions });
    await waitFor(() => expect(within(cardEl("session:60")).getByText("Weekly changelog draft")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Session 60: Weekly changelog draft, running" })).toBe(cardEl("session:60"));
    // An untrusted title is escaped, never raw.
    expect(screen.getByRole("button", { name: "Session 61: Why is the build red?\\u202e, completed" })).toBe(cardEl("session:61"));
    expect(screen.getByRole("button", { name: "Session 62: Session #62, stopped" })).toBe(cardEl("session:62"));
    const boardText = document.body.textContent ?? "";
    expect(boardText).not.toMatch(/ad hoc session/);
    expect(boardText).not.toMatch(/playbook #\d+/);

    // The open card's heading and its log's task carry the same title.
    await openCard("session:60");
    expect(screen.getByRole("heading", { level: 2, name: "Weekly changelog draft" })).toBeTruthy();
    const detailText = document.body.textContent ?? "";
    expect(detailText).not.toMatch(/ad hoc session/);
    expect(detailText).not.toMatch(/playbook #\d+/);
  });

  it("is green only for task done, run done and session completed, and shows every state as the kernel's word", async () => {
    const items = [...board(), card("session", 31, "completed", { ended: stamp(95), updated: stamp(95) }), card("playbook_run", 17, "done", { ended: stamp(96), updated: stamp(96) }), card("task", 50, "Waiting On Review")];
    await mount({ items });
    const tone = (key: string): string | null => within(cardEl(key)).getByTestId("task-card-state").querySelector(".badge")?.getAttribute("data-tone") ?? null;
    const word = (key: string): string => within(cardEl(key)).getByTestId("task-card-state").textContent ?? "";
    const green = [...document.querySelectorAll<HTMLElement>("[data-card-key]")].filter((b) => tone(b.dataset.cardKey ?? "") === "ok").map((b) => b.dataset.cardKey);
    expect(green.sort()).toEqual(["playbook_run:17", "session:31", "task:5"]);
    expect(tone("playbook_run:16")).toBe("danger");
    expect(tone("session:39")).toBe("danger");
    expect(tone("session:40")).toBe("neutral");
    // An unknown task state: Other, neutral, and the kernel's own words (not lower-cased).
    expect(word("task:50")).toBe("Waiting On Review");
    expect(tone("task:50")).toBe("neutral");
    expect(keysIn("other")).toContain("task:50");
    expect(keysIn("work")).not.toContain("task:50");
  });

  it("leaves a terminal card that ended before today off the board, and keeps an old parked one", async () => {
    const yesterday = new Date(Date.now() - 36 * 3_600_000).toISOString();
    await mount({ items: [...board(), card("session", 30, "completed", { ended: yesterday, updated: yesterday }), card("task", 3, "parked", { updated: yesterday })] });
    expect(screen.queryByTestId("task-card-session:30")).toBeNull();
    expect(keysIn("park")).toContain("task:3");
  });

  it("shows the attention band with the count while Waiting on you is not empty, and the subtitle counts", async () => {
    await mount();
    expect(screen.getByTestId("tasks-attention-band").textContent).toBe("2 things wait on you.");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working");
    expect(column("wait").className).toContain("tasks-col-wait");
    expect(cardEl("task:12").className).toContain("tasks-card-wait");
  });

  it("has no attention band and says so in the heading when nothing waits", async () => {
    await mount({ items: board().filter((i) => i.state !== "waiting" && i.state !== "failed:auth") });
    expect(screen.queryByTestId("tasks-attention-band")).toBeNull();
    expect(screen.getByTestId("tasks-head-wait").textContent).toContain("Nothing waits on you.");
    expect(screen.getByTestId("tasks-head-wait").dataset.wait).toBeUndefined();
  });

  it("explains only failed:auth, as paused on the token", async () => {
    await mount();
    expect(within(cardEl("session:39")).getByText("Paused: the subscription token was refused.")).toBeTruthy();
    expect(within(cardEl("task:12")).queryByText(/Paused/)).toBeNull();
  });

  it("shows every untrusted string escaped", async () => {
    await mount({ items: [card("task", 1, "working", { title: `Pick${ESC}[31m${RLO}`, agent: `ma${RLO}son` })] });
    const el = cardEl("task:1");
    expect(el.textContent).toContain("Pick\\x1b[31m\\u202e");
    expect(el.getAttribute("aria-label")).toBe("Task 1: Pick\\x1b[31m\\u202e, working");
    // eslint-disable-next-line no-control-regex
    expect(document.body.textContent).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮]/);
  });

  it("reads GET /tasks once with the largest page", async () => {
    const { fake } = await mount();
    expect(reads(fake, TASKS)).toHaveLength(1);
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    expect(reads(fake, TASKS)[0]?.query).toEqual({ limit: "200", skipped_since: midnight.toISOString() });
  });
});

describe("the Other group", () => {
  const owner = (): TaskBoardItem => card("task", 13, "waiting on owner", { agent: null, title: "Decide how often Mason checks", updated: stamp(8) });

  it("shows a task in state `waiting on owner` under Other with that exact word, a neutral badge, and not in Working", async () => {
    await mount({ items: [...board(), owner()] });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Waiting on you", "Working", "Parked", "Done today", "Other"]);
    expect(screen.getByRole("region", { name: "Other" })).toBe(column("other"));
    expect(keysIn("other")).toEqual(["task:13"]);
    expect(keysIn("work")).not.toContain("task:13");
    expect(keysIn("wait")).not.toContain("task:13");
    const badge = within(cardEl("task:13")).getByTestId("task-card-state");
    expect(badge.textContent).toBe("waiting on owner");
    expect(badge.querySelector(".badge")?.getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("11 cards · 3 working");
    // It does not wait on the owner as far as the board knows: the band counts the two that do.
    expect(screen.getByTestId("tasks-attention-band").textContent).toBe("2 things wait on you.");
  });

  it("is absent when no card is in it", async () => {
    await mount();
    expect(screen.queryByTestId("tasks-col-other")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Other" })).toBeNull();
  });

  it("holds a playbook run or session status this app does not know, never Working", async () => {
    await mount({ items: [...board(), card("playbook_run", 30, "queued", { title: "Queued run" }), card("session", 60, "resuming", { agent: "ada" })] });
    expect(keysIn("other").sort()).toEqual(["playbook_run:30", "session:60"]);
    expect(keysIn("work")).not.toContain("playbook_run:30");
    expect(keysIn("work")).not.toContain("session:60");
  });

  it("escapes the raw word", async () => {
    await mount({ items: [card("task", 14, `owner${ESC}[31m${RLO}`)] });
    expect(within(cardEl("task:14")).getByTestId("task-card-state").textContent).toBe("owner\\x1b[31m\\u202e");
  });

  it("counts a task in state `waiting` under Waiting on you and in the attention band", async () => {
    await mount({ items: [card("task", 12, "waiting")] });
    expect(keysIn("wait")).toEqual(["task:12"]);
    expect(screen.getByTestId("tasks-attention-band").textContent).toBe("1 thing waits on you.");
  });
});

describe("the agent on a card", () => {
  it("names the assignee, else the agent whose session created the task (the roster's display name), else says No agent recorded", async () => {
    const items = [
      card("task", 20, "working", { agent: "mason", creator_agent: "wright", creator_session: 81 }),
      card("task", 21, "working", { agent: null, creator_agent: "wright", creator_session: 81 }),
      card("task", 22, "working", { agent: null }),
    ];
    await mount({ items, agents: [{ ...roster("wright"), display_name: "Wright" }, roster("mason")] });
    const meta = (key: string): string => cardEl(key).querySelector(".tasks-card-meta")?.textContent ?? "";
    expect(meta("task:20")).toMatch(/^mason · /);
    expect(meta("task:22")).toMatch(/^No agent recorded · /);
    await waitFor(() => expect(meta("task:21")).toMatch(/^Wright · /));
    expect(document.body.textContent).not.toContain("unknown agent");
  });
});

describe("card times", () => {
  it("a card from an earlier day shows its date with the time; today's shows the time alone", async () => {
    const old = new Date();
    old.setDate(old.getDate() - 20);
    old.setHours(8, 35, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 30, 0);
    await mount({
      items: [
        card("task", 30, "parked", { title: "Old parked task", started: old.toISOString(), updated: old.toISOString() }),
        card("task", 31, "parked", { title: "Parked today", started: today.toISOString(), updated: today.toISOString() }),
      ],
    });
    const meta = (key: string): string => cardEl(key).querySelector(".tasks-card-meta")?.textContent ?? "";
    const sameYear = old.getFullYear() === today.getFullYear();
    const date = dateText(old, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
    expect(meta("task:30")).toMatch(new RegExp(` · ${date} 08:35$`));
    expect(meta("task:31")).toMatch(/ · 00:00$/);
  });
});

describe("today's skipped runs", () => {
  it("asks for skips from local midnight, counted instead of carded", async () => {
    const { fake } = await mount();
    const query = fake.requestsTo(TASKS)[0]?.req.query as Record<string, string> | undefined;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    expect(query).toMatchObject({ limit: "200", skipped_since: midnight.toISOString() });
  });

  it("shows one line for them, in words, and no card for any", async () => {
    await mount({ skipped: { since: "2026-10-30T00:00:00.000Z", count: 324, by_status: { skipped_duplicate: 320, skipped_not_enabled: 4 } } });
    expect(screen.getByTestId("tasks-skipped").textContent).toBe(
      "324 runs skipped today without starting anything (320 already done, 4 playbook off). They are in each playbook's history.",
    );
  });

  it("shows no line when none were skipped, or when the kernel counted none", async () => {
    await mount({ skipped: { since: "2026-10-30T00:00:00.000Z", count: 0, by_status: {} } });
    expect(screen.queryByTestId("tasks-skipped")).toBeNull();
  });
});

describe("the cap line", () => {
  const many = (n: number): TaskBoardItem[] => Array.from({ length: n }, (_, i) => card("task", i + 1, "working", { updated: stamp(i % 50) }));

  it("is absent with fewer cards than the cap, even when next_before is set", async () => {
    await mount({ items: many(5), next_before: "2026-10-30T10:00:00.000Z|task|1" });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(screen.queryByTestId("tasks-more")).toBeNull();
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
  });

  it("shows when the board holds the cap and next_before is set", async () => {
    await mount({ items: many(200), next_before: "2026-10-30T10:00:00.000Z|task|1" });
    expect(screen.getByTestId("tasks-more").textContent).toBe("Showing the newest 200 cards; older ones are not shown.");
  });

  it("is absent at the cap when nothing is older (next_before null)", async () => {
    await mount({ items: many(200) });
    expect(screen.queryByTestId("tasks-more")).toBeNull();
  });
});

describe("the title bar's count line", () => {
  it("is drawn by the shell's Subtitle, not by a band inside the screen, and goes with the screen", async () => {
    const { unmount } = await mount();
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working");
    expect(document.querySelector(".tasks-bar")).toBeNull();
    expect(within(screen.getByTestId("screen-tasks")).queryByTestId("tasks-subtitle")).toBeNull();
    unmount();
    cleanup();
    const Subtitle = tasksScreen.Subtitle as ComponentType;
    render(<Subtitle />);
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("");
  });

  it("says Task #9 while a card is open", async () => {
    await mount();
    await openCard("task:9");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("Task #9");
  });

  it("is empty while the first read is pending, and 'tasks' while the failure card shows (as before the title bar drew it), then the count once a retry answers", async () => {
    const fake = fakeBridge();
    let release: ((r: ApiResult<unknown>) => void) | undefined;
    fake.route(TASKS, () => new Promise((done) => (release = done)));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    const Subtitle = tasksScreen.Subtitle as ComponentType;
    render(
      <>
        <Subtitle />
        <TasksScreen api={fake.bridge} registry={createCommandRegistry()} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("loading"));
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("");
    await act(async () => release?.({ ok: false, status: 500, body: { error: "store_unreadable" } }));
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("tasks");
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated"));
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working");
  });

  it("is declared by the Tasks screen definition", () => {
    expect(tasksScreen.Subtitle).toBeDefined();
  });
});

describe("the empty and loading states", () => {
  it("shows the designed empty state when there are no rows, never an empty board", async () => {
    await mount({ items: [] });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("empty");
    expect(screen.getByRole("heading", { name: EMPTY_TITLE })).toBeTruthy();
    expect(EMPTY_TITLE).toBe("No tasks yet.");
    expect(screen.getByText(/A task appears here when Wright or a crew member takes on work/)).toBeTruthy();
    expect(screen.queryByTestId("tasks-board")).toBeNull();
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("0 tasks");
  });

  it("shows the empty state too when every row finished before today", async () => {
    const old = new Date(Date.now() - 48 * 3_600_000).toISOString();
    await mount({ items: [card("task", 1, "done", { updated: old })] });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("empty");
  });

  it("is loading (skeleton columns, a status line) until the first read answers", async () => {
    const fake = fakeBridge();
    let release: ((r: ApiResult<unknown>) => void) | undefined;
    fake.route(TASKS, () => new Promise((done) => (release = done)));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("loading");
    expect(screen.getByRole("status").textContent).toBe("Loading tasks");
    await act(async () => release?.(ok({ groups: [], next_before: null })));
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("empty"));
  });

  it("shows the designed error when the kernel refuses the first read, and Try again reads it again", async () => {
    const fake = fakeBridge();
    let answer: ApiResult<unknown> = { ok: false, status: 500, body: { error: "store_unreadable", message: `boom${ESC}` } };
    fake.route(TASKS, () => answer);
    fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load tasks");
    expect(screen.getByTestId("tasks-error-detail").textContent).toBe("Something failed inside the kernel. Nothing on this screen was changed.");
    answer = ok({ groups: groupsOf(board()), next_before: null });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated"));
  });

  it("treats a body that is not a board as a failed read, never as data", async () => {
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ nope: true }));
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
  });
});

describe("the open card", () => {
  it("opens on click: its facts, its history (events) and its session's log through StreamingLog", async () => {
    const kernel: Partial<Kernel> = {
      output: new Map([[41, [outRow(41, 1), outRow(41, 2, `done${ESC}[31m`)]]]),
      events: new Map([
        [
          "task:9",
          [
            { type: "event", id: 1, at: "2026-10-30T12:00:00.000Z", kind: "task_created", session_id: null, task_id: 9, payload: { title: "Review PR #3" } },
            { type: "event", id: 2, at: "2026-10-30T12:05:00.000Z", kind: "draft_output_recorded", session_id: 41, task_id: 9, payload: {} },
          ],
        ],
      ]),
    };
    const { fake } = await mount(kernel);
    await openCard("task:9");
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("detail");
    expect(reads(fake, HISTORY)[0]?.params).toEqual({ kind: "task", id: 9 });
    await waitFor(() => expect(screen.getByTestId("task-history").textContent).toContain("History · 2"));
    expect(within(screen.getByTestId("task-history")).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("task_created"),
      expect.stringContaining("draft_output_recorded"),
    ]);
    expect(screen.getByTestId("task-facts").textContent).toContain("Assignee");
    expect(screen.getByRole("heading", { level: 2, name: "Review PR #3" })).toBeTruthy();
    const log = await screen.findByRole("log", { name: "Session output" });
    await waitFor(() => expect(log.textContent).toContain("line 1"));
    expect(log.textContent).toContain("done\\x1b[31m");
    expect(reads(fake, OUTPUT).map((r) => [r.params?.id, r.query?.after])).toEqual([[41, "0"]]);
    expect(screen.getByTestId("task-log").getAttribute("data-session-id")).toBe("41");
  });

  it("shows the mockup's 'no log yet' note for a card with no session", async () => {
    await mount();
    await openCard("task:12");
    expect(screen.getByTestId("task-nolog").textContent).toContain("No session is attached to this task. Nothing has run for it, so there is no log yet.");
    expect(screen.queryByRole("log")).toBeNull();
  });

  it("reads the history as sentences with actors, never as JSON", async () => {
    const created = card("task", 13, "waiting on owner", { agent: null, creator_agent: "wright", creator_session: 81 });
    const at = "2026-10-30T12:00:00.000Z";
    const events = new Map([
      [
        "task:13",
        [
          { type: "event" as const, id: 1, at, kind: "task_created", session_id: 81, task_id: 13, payload: { title: "Decide how often Mason checks", state: "waiting on owner" } },
          { type: "event" as const, id: 2, at, kind: "task_updated", session_id: null, task_id: 13, payload: { fields: ["state", "title"], state: "parked" } },
          { type: "event" as const, id: 3, at, kind: "draft_output_recorded", session_id: 99, task_id: 13, payload: { note: "Draft", deep: { a: 1 } } },
        ],
      ],
    ]);
    await mount({ items: [...board(), created], events });
    await openCard("task:13");
    await waitFor(() => expect(screen.getByTestId("task-history").textContent).toContain("History · 3"));
    const lines = within(screen.getByTestId("task-history"))
      .getAllByRole("listitem")
      .map((li) => [li.querySelector("b")?.textContent, within(li).getByTestId("task-event-actor").textContent, within(li).getByTestId("task-event-sentence").textContent]);
    expect(lines).toEqual([
      ["task_created", "wright", "Created “Decide how often Mason checks” · state waiting on owner"],
      ["task_updated", "kernel", "Changed state, title · state parked"],
      ["draft_output_recorded", "session #99", "draft_output_recorded recorded"],
    ]);
    const shown = screen.getByTestId("task-history").textContent ?? "";
    expect(shown).not.toContain("{");
    expect(shown).not.toContain('"title":');
  });

  it("shows 'Created in' with the creator session as a link to its own card when it is on the board", async () => {
    const created = card("task", 13, "waiting on owner", { agent: null, creator_agent: "wright", creator_session: 44 });
    await mount({ items: [...board(), created], output: new Map([[44, [outRow(44, 1, "wright's own line")]]]) });
    await openCard("task:13");
    const facts = screen.getByTestId("task-facts");
    expect(within(facts).getByText("Created in")).toBeTruthy();
    // The task keeps its own "no session is attached" note: the creator's log is not the task's.
    expect(screen.getByTestId("task-nolog").textContent).toContain("No session is attached to this task.");
    expect(screen.queryByRole("log")).toBeNull();
    expect(within(facts).queryByText("Assignee")).toBeNull();
    const link = within(facts).getByTestId("task-created-in");
    expect(link.textContent).toBe("session #44");
    await act(async () => {
      fireEvent.click(link);
    });
    await waitFor(() => expect(screen.getByTestId("task-detail").getAttribute("data-card-key")).toBe("session:44"));
    await screen.findByRole("log", { name: "Session output" });
    expect(screen.getByTestId("task-log").getAttribute("data-session-id")).toBe("44");
  });

  it("shows 'Created in' as plain text when the creator session has no card on the board, and never wires its log to the task", async () => {
    const created = card("task", 13, "working", { agent: "mason", creator_agent: "wright", creator_session: 99 });
    const { fake } = await mount({ items: [...board(), created] });
    await openCard("task:13");
    const facts = screen.getByTestId("task-facts");
    expect(within(facts).getByText("session #99")).toBeTruthy();
    expect(within(facts).queryByTestId("task-created-in")).toBeNull();
    expect(screen.getByTestId("task-nolog")).toBeTruthy();
    expect(screen.queryByRole("log")).toBeNull();
    expect(reads(fake, OUTPUT)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });

  it("leaves 'Created in' out for a task with no creator session", async () => {
    await mount();
    await openCard("task:12");
    expect(screen.getByTestId("task-facts").textContent).not.toContain("Created in");
  });

  it("opens with Enter on the focused card", async () => {
    await mount();
    cardEl("task:12").focus();
    // A button opens on Enter's click; fireEvent models the browser's own activation.
    await act(async () => {
      fireEvent.click(document.activeElement as HTMLElement);
    });
    expect(screen.getByTestId("task-detail").getAttribute("data-card-key")).toBe("task:12");
  });

  it("Back (and Esc) return to the board with focus on the card that opened it", async () => {
    await mount();
    await openCard("task:9");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(document.activeElement).toBe(cardEl("task:9"));

    await openCard("playbook_run:18");
    expect(document.activeElement).toBe(screen.getByTestId("task-detail"));
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(document.activeElement).toBe(cardEl("playbook_run:18"));
  });

  it("28d: a deferred run's card sits in Done with its state word, and its detail's run row reads deferred with the reason", async () => {
    const deferredCard = card("playbook_run", 21, "deferred", { title: "GitHub tickets", playbook: 3, item_ref: "github:o/r#49", ended: stamp(6), updated: stamp(6) });
    const run: PlaybookRun = {
      id: 21, playbook: 3, version: 1, kind: "fire", status: "deferred", item_ref: "github:o/r#49", item_revision: null, tokens: 120, session: null,
      started: stamp(8), ended: stamp(6), deferred_reason: "a /automate run is live",
    };
    await mount({ items: [...board(), deferredCard], runs: new Map([["playbook_run:21", [run]]]) });
    expect(within(column("done")).getByTestId("task-card-playbook_run:21").textContent).toContain("deferred");
    await openCard("playbook_run:21");
    await waitFor(() => expect(screen.getByTestId("task-detail").textContent).toContain("a /automate run is live · the next poll wakes it again"));
  });

  it("D313: a failed run's card and row say why and when it is tried again", async () => {
    const failed: PlaybookRun = {
      id: 22, playbook: 3, version: 1, kind: "fire", status: "failed", item_ref: "github:o/r#49", item_revision: null, tokens: 120, session: null,
      started: stamp(8), ended: stamp(6), why: "Studio stopped while it ran.", again: { at: null, how: null },
    };
    await mount({ runs: new Map([["task:9", [failed]]]) });
    await openCard("task:9");
    await waitFor(() => expect(screen.getByTestId("task-run-why").textContent).toBe("Studio stopped while it ran. It isn't tried again by itself."));
  });

  it("28d: a task card whose session's run was deferred lists that run as deferred, with the reason", async () => {
    const run: PlaybookRun = {
      id: 22, playbook: 3, version: 1, kind: "fire", status: "deferred", item_ref: "github:o/r#49", item_revision: null, tokens: 120, session: null,
      started: stamp(8), ended: stamp(6), deferred_reason: "a /automate run is live",
    };
    await mount({ runs: new Map([["task:9", [run]]]) });
    await openCard("task:9");
    await waitFor(() => expect(screen.getByTestId("task-run-deferred").textContent).toBe("Deferred, the next poll wakes it again: a /automate run is live"));
  });

  it("says a card is gone when the kernel answers 404, and Back still works", async () => {
    const { fake } = await mount();
    await openCard("task:7");
    fake.route(HISTORY, () => ({ ok: false, status: 404, body: { error: "not_found" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 7));
    });
    await waitFor(() => expect(screen.getByTestId("task-gone").textContent).toContain("Task #7 is no longer in the kernel's history"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
  });

  it("keeps the history it had when a later read fails", async () => {
    const { fake } = await mount({ events: new Map([["task:7", [{ type: "event", id: 1, at: "2026-10-30T12:00:00.000Z", kind: "task_created", session_id: null, task_id: 7, payload: {} }]]]) });
    await openCard("task:7");
    await waitFor(() => expect(screen.getByTestId("task-history").textContent).toContain("History · 1"));
    fake.route(HISTORY, () => ({ ok: false, status: 500, body: { error: "boom" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 7));
    });
    await waitFor(() => expect(screen.getByTestId("task-history-error").textContent).toContain("last read that answered"));
    expect(screen.getByTestId("task-history").textContent).toContain("History · 1");
  });
});

describe("a running session's log", () => {
  it("appends new rows when the feed announces session_output_appended for it, reading after the last seq", async () => {
    const { fake, kernel } = await mount({ output: new Map([[41, [outRow(41, 1), outRow(41, 2)]]]) });
    await openCard("task:9");
    const log = await screen.findByRole("log", { name: "Session output" });
    await waitFor(() => expect(log.textContent).toContain("line 2"));
    kernel.output.set(41, [outRow(41, 1), outRow(41, 2), outRow(41, 3, "fresh line")]);
    await act(async () => {
      fake.emit(event("session_output_appended", 41));
    });
    await waitFor(() => expect(log.textContent).toContain("fresh line"));
    expect(reads(fake, OUTPUT).map((r) => r.query?.after)).toEqual(["0", "2"]);
  });

  it("ignores output announced for another session", async () => {
    const { fake } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) });
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    await act(async () => {
      fake.emit(event("session_output_appended", 99));
    });
    expect(reads(fake, OUTPUT)).toHaveLength(1);
  });
});

describe("live", () => {
  it("refetches GET /tasks on an event of any kind but session_output_appended, and moves the card", async () => {
    const { fake, kernel } = await mount();
    expect(keysIn("work")).toContain("task:9");
    expect(reads(fake, TASKS)).toHaveLength(1);

    kernel.items = kernel.items.map((i) => (i.id === 9 && i.kind === "task" ? { ...i, state: "done", updated: stamp(0) } : i));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(keysIn("done")).toContain("task:9"));
    expect(keysIn("work")).not.toContain("task:9");
    expect(reads(fake, TASKS)).toHaveLength(2);

    await act(async () => {
      fake.emit(event("session_output_appended", 44));
    });
    expect(reads(fake, TASKS)).toHaveLength(2);
    await act(async () => {
      fake.emit(event("session_status", 44));
    });
    await waitFor(() => expect(reads(fake, TASKS)).toHaveLength(3));
  });

  it("keeps an unchanged card in the same element and place when another card moves (keyed by kind:id)", async () => {
    const { fake, kernel } = await mount();
    const parked = cardEl("task:7");
    kernel.items = kernel.items.map((i) => (i.id === 9 && i.kind === "task" ? { ...i, state: "done", updated: stamp(0) } : i));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(keysIn("done")).toContain("task:9"));
    expect(cardEl("task:7")).toBe(parked);
  });
});

describe("the kernel going away", () => {
  it("keeps the last data with the cards disabled and the subtitle 'last known' when a read gets no answer, and never shows the empty state", async () => {
    const { fake } = await mount();
    fake.route(TASKS, () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working · last known"));
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(screen.queryByTestId("tasks-empty")).toBeNull();
    // The read got no answer before the store noticed (it still reads live): the screen draws the shared band itself,
    // once, with fixed words and no request text.
    const band = screen.getByTestId("tasks-kernel-band");
    expect(screen.getAllByRole("alert")).toEqual([band]);
    expect(band.textContent).toContain("Couldn't reach the kernel");
    expect(document.body.textContent).not.toMatch(/GET \/tasks|unreachable|connection_failed|\b0\b.*status/);
    expect(screen.queryByTestId("tasks-stale")).toBeNull();
    expect(keysIn("work")).toContain("task:9");
    for (const el of document.querySelectorAll<HTMLElement>("[data-card-key]")) expect(el.getAttribute("aria-disabled")).toBe("true");
    // A disabled card does not open.
    await act(async () => {
      fireEvent.click(cardEl("task:9"));
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
  });

  it("does the same when the bridge says the kernel is unreachable, without throwing, and leaves the band to the shell", async () => {
    const { fake } = await mount({}, createCommandRegistry(), { state: "unreachable", reason: "daemon_not_running" });
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toContain("last known"));
    // The shell draws its band over the screen (`App.tsx`): the screen draws none, so exactly one is ever on screen.
    expect(screen.queryByTestId("tasks-kernel-band")).toBeNull();
    expect(fake.requestsTo(TASKS).length).toBeGreaterThan(0);
    expect(keysIn("work")).toContain("task:9");
  });

  it("keeps the board and says the latest read failed when the kernel refuses a later read", async () => {
    const { fake } = await mount();
    fake.route(TASKS, () => ({ ok: false, status: 500, body: { error: "store_unreadable" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("tasks-stale").textContent).toContain("the latest one failed: something failed inside the kernel."));
    expect(keysIn("work")).toContain("task:9");
  });

  it("disables Stop and Kill in an open card's log, and Back still works", async () => {
    const { fake } = await mount();
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    expect(screen.getByRole("button", { name: /^Stop/ }).getAttribute("aria-disabled")).toBeNull();
    fake.route(TASKS, () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByRole("button", { name: /^Stop/ }).getAttribute("aria-disabled")).toBe("true"));
    expect(screen.getByRole("button", { name: "Kill" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("Task #9 · last known");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
  });
});

describe("Stop and Kill", () => {
  it("Stop posts /sessions/:id/stop and the status shown is the kernel's answer", async () => {
    const { fake, kernel } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) });
    let answer: ((r: ApiResult<unknown>) => void) | undefined;
    fake.route("POST /sessions/:id/stop", () => new Promise((done) => (answer = done)));
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    await waitFor(() => expect(screen.getByTestId("task-log-status").textContent).toBe("running"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
    });
    // In flight: never `stopped`.
    expect(screen.getByTestId("task-log-status").textContent).toBe("stopping…");
    // A second click while it is pending sends nothing.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
    });
    expect(reads(fake, "POST /sessions/:id/stop").map((r) => r.params)).toEqual([{ id: 41 }]);
    kernel.sessions = kernel.sessions.map((s) => (s.id === 41 ? { ...s, status: "stopped", ended: stamp(0) } : s));
    await act(async () => answer?.(ok({ id: 41, status: "stopped", reason: "owner_stop" })));
    await waitFor(() => expect(screen.getByTestId("task-log-status").textContent).toBe("stopped · owner_stop"));
  });

  it("Kill asks first; Cancel sends nothing; Kill sends one POST /sessions/:id/kill and shows the kernel's answer, never an assumed one", async () => {
    const { fake } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) });
    fake.route("POST /sessions/:id/kill", () => ok({ id: 41, status: "failed", reason: "kill_incomplete" }));
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kill" }));
    });
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Kill session #41?");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });
    expect(reads(fake, "POST /sessions/:id/kill")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kill" }));
    });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Kill" }));
    });
    await waitFor(() => expect(reads(fake, "POST /sessions/:id/kill")).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("task-log-status").textContent).toBe("failed · kill_incomplete"));
  });

  it("shows the kernel's refusal and keeps the status the kernel named on a 409", async () => {
    const { fake } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) });
    fake.route("POST /sessions/:id/stop", () => ({ ok: false, status: 409, body: { error: "not_running", status: "completed" } }));
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
    });
    await waitFor(() => expect(screen.getByTestId("task-notice").textContent).toBe("The kernel isn't running this session now, so nothing was stopped."));
    expect(screen.getByTestId("task-log-status").textContent).toBe("completed");
  });

  it("offers neither for a card whose session has ended", async () => {
    await mount({ output: new Map([[40, [outRow(40, 1)]]]), sessions: [summary(40, { status: "stopped", ended: stamp(1) })] });
    await openCard("session:40");
    await screen.findByRole("log", { name: "Session output" });
    expect(screen.getByRole("button", { name: /^Stop/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("button", { name: "Kill" }).getAttribute("aria-disabled")).toBe("true");
  });
});

describe("the ⌘K commands", () => {
  it("registers tasks.stop and tasks.kill (group Tasks, owner tasks) only while a card with a live session is open, and unregisters on Back and on unmount", async () => {
    const registry = createCommandRegistry();
    const { unmount } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) }, registry);
    expect(registry.get(TASKS_COMMANDS.stop)).toBeUndefined();
    expect(registry.get(TASKS_COMMANDS.kill)).toBeUndefined();

    // A card with no live session: none.
    await openCard("task:12");
    expect(registry.list().filter((c) => c.owner === TASKS_OWNER)).toEqual([]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    });

    await openCard("task:9");
    await waitFor(() => expect(registry.get(TASKS_COMMANDS.stop)).toBeDefined());
    for (const id of [TASKS_COMMANDS.stop, TASKS_COMMANDS.kill]) {
      const command = registry.get(id);
      expect(command?.owner).toBe("tasks");
      expect(command?.group).toBe("Tasks");
      expect(command?.id.startsWith("screens.")).toBe(false);
    }
    expect(registry.list().filter((c) => c.owner === TASKS_OWNER).map((c) => c.id)).toEqual(["tasks.stop", "tasks.kill"]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    });
    expect(registry.list().filter((c) => c.owner === TASKS_OWNER)).toEqual([]);

    await openCard("task:9");
    await waitFor(() => expect(registry.get(TASKS_COMMANDS.stop)).toBeDefined());
    unmount();
    expect(registry.list().filter((c) => c.owner === TASKS_OWNER)).toEqual([]);
  });

  it("tasks.stop sends one stop, and tasks.kill opens the confirm instead of killing", async () => {
    const registry = createCommandRegistry();
    const { fake } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) }, registry);
    fake.route("POST /sessions/:id/stop", () => ok({ id: 41, status: "stopped", reason: "owner_stop" }));
    await openCard("task:9");
    await waitFor(() => expect(registry.get(TASKS_COMMANDS.kill)).toBeDefined());
    await screen.findByRole("log", { name: "Session output" });
    await act(async () => {
      registry.get(TASKS_COMMANDS.kill)?.run();
    });
    expect(screen.getByRole("alertdialog").textContent).toContain("Kill session #41?");
    expect(reads(fake, "POST /sessions/:id/kill")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    });
    await act(async () => {
      registry.get(TASKS_COMMANDS.stop)?.run();
    });
    await waitFor(() => expect(reads(fake, "POST /sessions/:id/stop")).toHaveLength(1));
  });

  it("is disabled while the kernel is away", async () => {
    const registry = createCommandRegistry();
    const { fake } = await mount({ output: new Map([[41, [outRow(41, 1)]]]) }, registry);
    await openCard("task:9");
    await waitFor(() => expect(registry.get(TASKS_COMMANDS.stop)?.enabled?.()).toBe(true));
    fake.route(TASKS, () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(registry.get(TASKS_COMMANDS.stop)?.enabled?.()).toBe(false));
  });
});

describe("the 'Created in' link while the kernel is away", () => {
  it("drops the link to plain text, with the creator's session number still shown, and never wires Stop", async () => {
    const created = card("task", 13, "waiting on owner", { agent: null, creator_agent: "wright", creator_session: 44 });
    const { fake } = await mount({ items: [...board(), created], output: new Map([[44, [outRow(44, 1)]]]) });
    await openCard("task:13");
    expect(within(screen.getByTestId("task-facts")).getByTestId("task-created-in")).toBeTruthy();
    fake.route(TASKS, () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 13));
    });
    await waitFor(() => expect(screen.getByTestId("tasks-kernel-band")).toBeTruthy());
    const facts = screen.getByTestId("task-facts");
    expect(within(facts).queryByTestId("task-created-in")).toBeNull();
    expect(within(facts).getByText("session #44")).toBeTruthy();
    expect(screen.getByTestId("task-detail").getAttribute("data-card-key")).toBe("task:13");
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });
});

describe("the keys", () => {
  function press(key: string, init: KeyboardEventInit = {}): void {
    fireEvent.keyDown(document.body, { key, ...init });
  }

  it("J / K and the arrows move focus between cards across the columns, in order; Enter-activation opens", async () => {
    await mount();
    const order = [...document.querySelectorAll<HTMLElement>("[data-card-key]")].map((el) => el.dataset.cardKey);
    expect(order).toHaveLength(10);
    press("j");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[0]);
    press("j");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[1]);
    press("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[2]);
    press("k");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[1]);
    press("ArrowUp");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[0]);
    // The ends hold.
    press("k");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[0]);
    for (let i = 0; i < 20; i += 1) press("j");
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBe(order[9]);
  });

  it("leaves modified keys and typing alone", async () => {
    await mount();
    press("j", { metaKey: true });
    press("j", { shiftKey: true });
    expect(document.activeElement).toBe(document.body);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: "j" });
    expect(document.activeElement).toBe(input);
    input.remove();
  });

  it("does nothing behind an open dialog, and Esc does not leave the card under a confirm", async () => {
    await mount({ output: new Map([[41, [outRow(41, 1)]]]) });
    await openCard("task:9");
    await screen.findByRole("log", { name: "Session output" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Kill" }));
    });
    press("Escape");
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("detail");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("⌘6 opens Tasks through the shell's own command", async () => {
    const registry = createCommandRegistry();
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    setApi(fake.bridge);
    const uninstall = installKeyboardMap({ registry, openPalette: vi.fn(), isPaletteOpen: () => false, killSwitch: { confirm: async () => false, engage: vi.fn() }, onCollision: vi.fn() });
    try {
      render(<App api={fake.bridge} registry={registry} />);
      expect(registry.get("screens.tasks")?.shortcut).toBe("⌘6");
      expect(registry.get("screens.tasks")?.title).toBe("Tasks");
      await act(async () => {
        fireEvent.keyDown(window, { key: "6", metaKey: true });
      });
      await waitFor(() => expect(screen.getByTestId("screen-tasks")).toBeTruthy());
      await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated"));
    } finally {
      uninstall();
    }
  });
});

describe("the stylesheet", () => {
  // The file name goes through a variable: Vite rewrites `new URL("<literal>", import.meta.url)` into an asset URL.
  const read = (file: string): string => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
  const css = read("./tasks.css");

  it("uses only design tokens: no hex, rgb( or hsl( colour", () => {
    expect(css.length).toBeGreaterThan(1000);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\(/i);
    expect(css).not.toMatch(/\bhsla?\(/i);
  });
});

// ---- the last board across a remount, the kind icons and the crumb (phase 7 item 23) -----------------------

const NO_ANSWER: ApiResult<unknown> = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } };

/** One scriptable bridge that outlives a mount: the screen is rendered on it, unmounted, and rendered again. */
function boardBridge(): FakeBridge {
  const kernel: Kernel = { items: board(), next_before: null, agents: [roster("mason"), roster("ada"), roster("wright")], sessions: [summary(41), summary(42), summary(44, { agent: "wright" })], output: new Map(), events: new Map() };
  const fake = fakeBridge();
  fake.route(TASKS, () => ok({ groups: groupsOf(kernel.items), next_before: null }));
  fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
  fake.route(HISTORY, (req) => history(kernel, req));
  fake.route("GET /agents", () => ok({ agents: kernel.agents }));
  fake.route("GET /status", () => ok({}));
  fake.route("GET /sessions", () => ok({ sessions: [...kernel.sessions] }));
  fake.route(OUTPUT, () => ok({ rows: [] }));
  return fake;
}

function renderOn(fake: FakeBridge): () => void {
  setApi(fake.bridge);
  const Subtitle = tasksScreen.Subtitle as ComponentType;
  const view = render(
    <>
      <Subtitle />
      <TasksScreen api={fake.bridge} registry={createCommandRegistry()} />
    </>,
  );
  return view.unmount;
}

describe("a remount keeps the last board", () => {
  it("shows the board it read before, marked last known with every card disabled, when the first read of the new mount gets no answer", async () => {
    const fake = boardBridge();
    const unmount = renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working"));
    unmount();
    expect(screen.queryByTestId("screen-tasks")).toBeNull();

    fake.route(TASKS, () => NO_ANSWER);
    renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working · last known"));
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(screen.queryByTestId("tasks-error")).toBeNull();
    expect(screen.queryByTestId("tasks-empty")).toBeNull();
    expect(keysIn("work")).toContain("task:9");
    for (const el of document.querySelectorAll<HTMLElement>("[data-card-key]")) expect(el.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(cardEl("task:9"));
    });
    expect(screen.queryByTestId("task-detail")).toBeNull();
  });

  it("replaces the remembered board with the next answered read, and drops the mark", async () => {
    const fake = boardBridge();
    const unmount = renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working"));
    unmount();

    const fewer = [card("task", 9, "working", { title: "Review PR #3", session: 41 })];
    fake.route(TASKS, () => ok({ groups: groupsOf(fewer), next_before: null }));
    renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("1 card · 1 working"));
    expect(document.querySelectorAll("[data-card-key]")).toHaveLength(1);
    expect(cardEl("task:9").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps the remembered board, with the stale note and no error card, when the kernel refuses the first read of the new mount", async () => {
    const fake = boardBridge();
    const unmount = renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working"));
    unmount();

    fake.route(TASKS, () => ({ ok: false, status: 500, body: { error: "store_unreadable" } }));
    renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("tasks-stale").textContent).toContain("the latest one failed: something failed inside the kernel."));
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(screen.queryByTestId("tasks-error")).toBeNull();
    expect(keysIn("work")).toContain("task:9");
  });

  it("shows the error card on a different bridge that never answered, never another bridge's board", async () => {
    const first = boardBridge();
    const unmount = renderOn(first);
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working"));
    unmount();

    const other = boardBridge();
    other.route(TASKS, () => NO_ANSWER);
    renderOn(other);
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
    expect(screen.getByTestId("tasks-error")).toBeTruthy();
    expect(document.querySelectorAll("[data-card-key]")).toHaveLength(0);
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("tasks");
  });

  it("shows the error card on the same bridge when no read ever answered", async () => {
    const fake = boardBridge();
    fake.route(TASKS, () => NO_ANSWER);
    const unmount = renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
    unmount();
    renderOn(fake);
    await waitFor(() => expect(screen.getByTestId("screen-tasks").dataset.state).toBe("error"));
    expect(screen.getByTestId("tasks-error")).toBeTruthy();
  });
});

describe("the kind icons on a card", () => {
  const KINDS: readonly (readonly [TaskBoardItem["kind"], string, IconName])[] = [
    ["task", "task:9", "task"],
    ["playbook_run", "playbook_run:18", "run"],
    ["session", "session:44", "session"],
  ];

  it.each(KINDS)("starts a %s card's kind line with the %s set's icon, before the label", async (_kind, key, name) => {
    await mount();
    const host = document.createElement("div");
    render(<Icon name={name} className="tasks-glyph" />, { container: host });
    const expected = host.innerHTML;
    expect(expected).toContain("<svg");

    const kindLine = cardEl(key).querySelector(".tasks-card-kind") as HTMLElement;
    const icons = kindLine.querySelectorAll('svg[aria-hidden="true"]');
    expect(icons).toHaveLength(1);
    expect((icons[0] as SVGElement).outerHTML).toBe(expected);
    // The icon comes first in the line, ahead of the "Task #9" text.
    expect(kindLine.querySelector(".tasks-card-label")?.firstElementChild).toBe(icons[0]);
  });

  it("draws one icon per card on the whole board, and leaves each card's accessible name as it was", async () => {
    await mount();
    const cards = [...document.querySelectorAll<HTMLElement>("[data-card-key]")];
    expect(cards).toHaveLength(10);
    for (const el of cards) {
      expect(el.querySelectorAll('.tasks-card-kind svg[aria-hidden="true"]')).toHaveLength(1);
      expect(el.getAttribute("aria-label")).toMatch(/^(Task|Playbook run|Session) \d+: .+, .+$/);
    }
    expect(cardEl("task:9").getAttribute("aria-label")).toBe("Task 9: Review PR #3, working");
  });
});

describe("the crumb", () => {
  /** The crumb row's text with its whitespace taken out: "Tasks/Task #9" for "‹ Tasks / Task #9". */
  const crumbText = (back: HTMLElement): string => (back.parentElement?.textContent ?? "").replace(/\s+/g, " ").replace(/ ?\/ ?/, "/").trim();

  it("reads 'Tasks / Task #9' in a card's detail, with one button named for the parent it goes up to", async () => {
    await mount();
    await openCard("task:9");
    const back = screen.getByRole("button", { name: "Tasks" });
    expect(back).toBe(screen.getByTestId("task-back"));
    expect(back.textContent).toBe("Tasks");
    expect(crumbText(back)).toBe("Tasks/Task #9");
    expect(within(screen.getByTestId("task-detail")).queryByRole("button", { name: /^Back$/ })).toBeNull();
    expect(back.querySelector("svg"), "the chevron is the title bar's Back alone (D191)").toBeNull();
  });

  it("is the way back from the 'no longer on the board' view too", async () => {
    const { fake, kernel } = await mount();
    // The history never answers, so the card is known only from the board.
    fake.route(HISTORY, () => new Promise(() => undefined));
    await openCard("task:7");
    kernel.items = kernel.items.filter((i) => !(i.kind === "task" && i.id === 7));
    await act(async () => {
      fake.emit(event("task_updated", null, 7));
    });
    await waitFor(() => expect(screen.getByTestId("task-gone").textContent).toContain("Task #7 is no longer on the board"));
    const back = screen.getByRole("button", { name: "Tasks" });
    expect(back).toBe(screen.getByTestId("task-back"));
    expect(crumbText(back)).toBe("Tasks/Task #7");
    await act(async () => {
      fireEvent.click(back);
    });
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
    expect(screen.queryByTestId("task-detail")).toBeNull();
  });
});

// ---- a paused Loomwright run: the Parked run card and its Resume (phase 8 item 23j) -----------------------

describe("a paused run", () => {
  const PAUSED = "GET /automate/paused-runs";
  const RESUME = "POST /automate/paused-runs/:run_id/resume";

  function pausedRun(overrides: Partial<PausedRunView> = {}): PausedRunView {
    return { agent: "mason", checkout: "/work/sandbox", repo: null, run_id: "run-1", title: "Tickets to PRs", pause_reason: "trail_pr_open", item: null, pr: null, stranded: false, blocked: null, resume_at: null, ...overrides };
  }

  it("is a Parked run card after the Parked column's cards, counted in its badge, and read with every board read", async () => {
    const runs = [pausedRun()];
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason"), roster("ada"), roster("wright")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    fake.route(PAUSED, () => ok({ runs, unreadable: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("parked-run-run-1")).toBeTruthy());
    const park = column("park");
    expect(within(park).getByTestId("parked-run-run-1")).toBeTruthy();
    expect(park.querySelector(".tasks-col-head")?.textContent).toContain("3");
    expect(within(park).getByTestId("parked-run-where").textContent).toBe("mason · /work/sandbox");
    const before = fake.requestsTo(PAUSED).length;
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(fake.requestsTo(PAUSED).length).toBeGreaterThan(before));
  });

  it("reads the runs again on a timer while a card is shown, so a run that leaves the list on disk alone leaves the board", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let runs = [pausedRun({ blocked: "run_live" })];
      const fake = fakeBridge();
      fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
      fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
      fake.route("GET /status", () => ok({}));
      fake.route("GET /sessions", () => ok({ sessions: [] }));
      fake.route(PAUSED, () => ok({ runs, unreadable: [] }));
      setApi(fake.bridge);
      render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
      await waitFor(() => expect(screen.getByTestId("parked-run-run-1")).toBeTruthy());
      // Let the mount's reads (first render, then the connection's state) all land before the list changes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PAUSED_RUNS_POLL_MS / 2);
      });
      // The run file now reads running under a held lock: the kernel lists nothing, and no feed event says so.
      runs = [];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PAUSED_RUNS_POLL_MS / 4);
      });
      expect(screen.getByTestId("parked-run-run-1")).toBeTruthy();
      const before = fake.requestsTo(PAUSED).length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PAUSED_RUNS_POLL_MS);
      });
      await waitFor(() => expect(screen.queryByTestId("parked-run-run-1")).toBeNull());
      expect(fake.requestsTo(PAUSED).length).toBeGreaterThan(before);
      // With no card shown the runs are still read, but only every 30 s (D196).
      const pausedReads = fake.requestsTo(PAUSED).length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(QUIET_RUNS_POLL_MS * 3);
      });
      expect(fake.requestsTo(PAUSED).length).toBe(pausedReads + 3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the board, not the empty state, when a paused run is the only thing to show", async () => {
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: [], next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
    fake.route("GET /status", () => ok({}));
    fake.route(PAUSED, () => ok({ runs: [pausedRun()], unreadable: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("parked-run-run-1")).toBeTruthy());
    expect(screen.queryByTestId("tasks-empty")).toBeNull();
    expect(screen.getByTestId("screen-tasks").dataset.state).toBe("populated");
  });

  it("Resume POSTs exactly {agent, checkout} to the run's path, then reads the runs again and shows the kernel's new word", async () => {
    let runs = [pausedRun({ repo: "o/r" })];
    const { fake } = await mount();
    fake.route(PAUSED, () => ok({ runs, unreadable: [] }));
    fake.route(RESUME, (req) => {
      runs = [pausedRun({ repo: "o/r", blocked: "resume_queued" })];
      return ok({ queue_id: 3, run_id: req.params?.run_id, agent: "mason", checkout: "/work/sandbox" });
    });
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-resume")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-resume"));
    });
    expect(reads(fake, RESUME)).toEqual([{ method: "POST", path: "/automate/paused-runs/:run_id/resume", params: { run_id: "run-1" }, body: { agent: "mason", checkout: "/work/sandbox" } }]);
    await waitFor(() => expect(screen.getByTestId("parked-run-blocked").textContent).toBe("Resume queued"));
    expect((screen.getByTestId("parked-run-resume") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a 409 in the card", async () => {
    const { fake } = await mount();
    fake.route(PAUSED, () => ok({ runs: [pausedRun()], unreadable: [] }));
    fake.route(RESUME, () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged" } }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-resume")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-resume"));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-error").textContent).toBe("Couldn't resume: Studio is stopped."));
  });

  it("28c: a Retire Loomwright did not close leaves the kernel's note atop the Parked column after the card goes, until dismissed", async () => {
    let runs = [pausedRun()];
    const { fake } = await mount();
    fake.route(PAUSED, () => ok({ runs, unreadable: [] }));
    const note = "Studio retired the run, but Loomwright did not close it: it paused the run (trail_pr_open). Loomwright's run file is still open.";
    fake.route("POST /automate/paused-runs/:run_id/retire", () => {
      runs = [];
      return ok({ run_id: "run-1", agent: "mason", checkout: "/work/sandbox", items: [], loomwright: { abandoned: [], close: { outcome: "parked", do: "park", pause_reason: "trail_pr_open" } }, loomwright_closed: false, note });
    });
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-retire")).toBeTruthy());
    fireEvent.click(screen.getByTestId("parked-run-retire"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    await waitFor(() => expect(screen.queryByTestId("parked-run-run-1")).toBeNull());
    expect(within(column("park")).getByTestId("parked-run-retire-note").textContent).toContain(note);
    fireEvent.click(screen.getByTestId("parked-run-retire-note-dismiss"));
    expect(screen.queryByTestId("parked-run-retire-note")).toBeNull();
  });

  it("28c: a Retire Loomwright closed shows no note", async () => {
    let runs = [pausedRun()];
    const { fake } = await mount();
    fake.route(PAUSED, () => ok({ runs, unreadable: [] }));
    fake.route("POST /automate/paused-runs/:run_id/retire", () => {
      runs = [];
      return ok({ run_id: "run-1", agent: "mason", checkout: "/work/sandbox", items: [], loomwright: { abandoned: [], close: { outcome: "done", do: "done", status: "done" } }, loomwright_closed: true, note: null });
    });
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-retire")).toBeTruthy());
    fireEvent.click(screen.getByTestId("parked-run-retire"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-retire-confirm-yes"));
    });
    await waitFor(() => expect(screen.queryByTestId("parked-run-run-1")).toBeNull());
    expect(screen.queryByTestId("parked-run-retire-note")).toBeNull();
  });

  it("keeps the card when a later read fails, with Resume off while the kernel is away", async () => {
    const { fake } = await mount();
    fake.route(PAUSED, () => ok({ runs: [pausedRun()], unreadable: [] }));
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("parked-run-run-1")).toBeTruthy());
    fake.route(TASKS, () => NO_ANSWER);
    fake.route(PAUSED, () => NO_ANSWER);
    await act(async () => {
      fake.emit(event("task_updated", null, 9));
    });
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toContain("last known"));
    expect(screen.getByTestId("parked-run-run-1")).toBeTruthy();
    expect(screen.getByTestId("parked-run-resume").getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getByTestId("parked-run-resume"));
    });
    expect(reads(fake, RESUME)).toEqual([]);
  });
});

// ---- the number of moving avatars follows what is happening, never the number of cards (2026-11-17) ----------

describe("finished cards draw still avatars", () => {
  async function movingWith(finished: number): Promise<number> {
    const items = [
      ...board(),
      ...Array.from({ length: finished }, (_, i) => card("playbook_run", 500 + i, "skipped_duplicate", { agent: "mason", playbook: 18, ended: stamp(100 + i), updated: stamp(100 + i) })),
    ];
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(items), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason"), roster("ada"), roster("wright")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    setApi(fake.bridge);
    const { unmount } = render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getAllByTestId(/^task-card-playbook_run:5/).length).toBe(finished));
    const moving = document.querySelectorAll(".bot:not(.still)").length;
    unmount();
    return moving;
  }

  it("3 or 60 duplicate-skip runs in Done: the same number of moving avatars", async () => {
    const few = await movingWith(3);
    const many = await movingWith(60);
    expect(many).toBe(few);
  });
});

// ---- a re-read redraws only what changed (2026-11-17: a busy run session held a 200-card board at 100% CPU) ---------

describe("a board re-read redraws only changed cards", () => {
  it("an identical answer renders no card again; one changed card renders only that card", async () => {
    let items = [...board(), ...Array.from({ length: 40 }, (_, i) => card("playbook_run", 700 + i, "skipped_duplicate", { agent: "mason", playbook: 18, ended: stamp(200 + i), updated: stamp(200 + i) }))];
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(items), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason"), roster("ada"), roster("wright")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getAllByTestId(/^task-card-playbook_run:7/).length).toBe(40));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const renders = vi.mocked(metaText);
    const settle = async (): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, 50)); }); };

    // A kernel event with nothing new: the board is read again and no card renders.
    renders.mockClear();
    const reads = fake.requestsTo(TASKS).length;
    await act(async () => { fake.emit(event("task_updated", null, 9)); });
    await waitFor(() => expect(fake.requestsTo(TASKS).length).toBeGreaterThan(reads));
    await settle();
    expect(renders.mock.calls.length).toBe(0);

    // One card changes: only that card renders.
    renders.mockClear();
    items = items.map((i) => (i.kind === "playbook_run" && i.id === 705 ? { ...i, state: "failed" } : i));
    await act(async () => { fake.emit(event("task_updated", null, 10)); });
    await waitFor(() => expect(within(screen.getByTestId("task-card-playbook_run:705")).getByTestId("task-card-state").textContent).not.toMatch(/skipped/i));
    await settle();
    expect(renders.mock.calls.map(([c]) => (c as { key: string }).key)).toEqual(["playbook_run:705"]);
  });
});

// ---- D126 as amended: one field, and empty columns as headings -------------------------------------------------------------------------------

describe("the one field and the headings", () => {
  function search(): HTMLInputElement {
    return screen.getByTestId("tasks-search-input") as HTMLInputElement;
  }
  function type(text: string): void {
    fireEvent.change(search(), { target: { value: text } });
  }
  function shownKeys(): string[] {
    return [...document.querySelectorAll<HTMLElement>("[data-card-key]")].map((el) => el.dataset.cardKey ?? "").sort();
  }
  /** The short list's rows as read, after a click on the field. */
  function offers(): (string | null)[] {
    fireEvent.click(search());
    return screen.queryAllByRole("option").map((o) => o.textContent);
  }
  function pick(id: string): void {
    fireEvent.click(search());
    fireEvent.click(screen.getByTestId(`tasks-pick-${id}`));
  }
  function press(id: string): void {
    fireEvent.click(screen.getByTestId(`tasks-press-${id}`));
  }
  const pressed = (id: string): string | null => screen.getByTestId(`tasks-press-${id}`).getAttribute("aria-pressed");
  const status = (): string | null => screen.getByTestId("tasks-filter-status").textContent;
  const openColumns = (): (string | undefined)[] => screen.getAllByRole("region").map((el) => el.dataset.column);
  /** The headings beside the field, each with its count. */
  const closedHeads = (): (string | null)[] => [...document.querySelectorAll(".tasks-head-closed")].map((el) => `${el.querySelector(".tasks-col-label")?.textContent} ${el.querySelector(".tasks-head-count")?.textContent}`);

  it("is one labelled field that shows its edge at rest, with its words, the sign that a list opens, and nothing picked", async () => {
    await mount();
    expect(screen.getByRole("combobox", { name: "Search tasks or pick a kind" })).toBe(search());
    expect(search().closest(".field")).not.toBeNull();
    expect(search().placeholder).toBe("Search or pick a kind");
    expect(search().closest(".field")?.lastElementChild?.querySelector("svg")).not.toBeNull();
    expect(search().getAttribute("aria-expanded")).toBe("false");
    expect(status()).toBe("");
    expect(screen.queryByTestId("tasks-tag")).toBeNull();
    expect(screen.queryByRole("group", { name: /Filter by/ })).toBeNull();
  });

  it("a click, or focus, opens the short list with only what the board holds, each with its count and never a zero", async () => {
    await mount();
    expect(offers()).toEqual(["Tasks 4", "Playbook runs 2", "Sessions 4", "Failed 2"]);
    expect(search().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("listbox", { name: "Show only" }).id).toBe(search().getAttribute("aria-controls"));
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => search().blur());
    act(() => search().focus());
    expect(screen.getByRole("listbox")).toBeTruthy();
    // A typed word closes it, so it never covers what the search finds; the counts then follow the search.
    type("review");
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    for (const o of screen.getAllByRole("option")) expect(o.textContent).not.toMatch(/ 0$/);
  });

  it("the window coming back to the front does not open the list again", async () => {
    await mount();
    act(() => search().focus());
    fireEvent.keyDown(search(), { key: "Escape" });
    // The window loses the focus while the field stays the page's active element.
    fireEvent.focusOut(search());
    fireEvent.focusIn(search());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("the keys: Down and Up move in the list and wrap, Enter takes the row, Backspace takes the pick out", async () => {
    await mount();
    act(() => search().focus());
    const active = (): string | null => document.getElementById(search().getAttribute("aria-activedescendant") ?? "")?.textContent ?? null;
    expect(active()).toBe("Tasks 4");
    fireEvent.keyDown(search(), { key: "ArrowUp" });
    expect(active()).toBe("Failed 2");
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(active()).toBe("Sessions 4");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByTestId("tasks-tag").textContent).toContain("Sessions");
    expect(search().getAttribute("aria-description")).toBe("Showing only Sessions");
    expect(shownKeys()).toHaveLength(4);
    // The pick is the selected row when the list opens again.
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true }).textContent).toBe("Sessions 4");
    fireEvent.keyDown(search(), { key: "Escape" });
    fireEvent.keyDown(search(), { key: "Backspace" });
    expect(screen.queryByTestId("tasks-tag")).toBeNull();
    expect(shownKeys()).toHaveLength(10);
  });

  it("the search narrows the board as the owner types, by title, agent or number, and says how many show", async () => {
    await mount();
    type("review pr");
    expect(shownKeys()).toEqual(["playbook_run:16", "task:5", "task:9"]);
    expect(screen.getByTestId("tasks-filter-status").textContent).toBe("Showing 3 of 10 cards.");
    type("review pr #2");
    expect(shownKeys()).toEqual(["task:5"]);
    expect(screen.getByTestId("tasks-filter-status").textContent).toBe("Showing 1 of 10 cards.");
    // The columns stay, and one the search leaves nothing in says that, never that nothing waits.
    expect(openColumns()).toEqual(["wait", "work", "park", "done"]);
    expect(within(column("wait")).getByText("No card here matches.")).toBeTruthy();
    expect(column("wait").textContent).not.toContain("Nothing waits on you.");
    type("ada");
    expect(shownKeys()).toEqual(["playbook_run:18", "session:38", "session:39"]);
    type("session #44");
    expect(shownKeys()).toEqual(["session:44"]);
  });

  it("a pick narrows the board and stands in the field as a tag; its × and Clear beside the count take it out", async () => {
    await mount();
    pick("session");
    expect(shownKeys()).toEqual(["session:38", "session:39", "session:40", "session:44"]);
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("4 of 10 cards");
    expect(search().placeholder).toBe("");
    // The attention band still speaks for the whole board.
    expect(screen.getByTestId("tasks-attention-band").textContent).toBe("2 things wait on you.");
    // One pick at a time.
    pick("failed");
    expect(shownKeys()).toEqual(["playbook_run:16", "session:39"]);
    fireEvent.click(screen.getByRole("button", { name: "Stop showing only Failed" }));
    expect(shownKeys()).toHaveLength(10);
    expect(document.activeElement).toBe(search());
    expect(screen.queryByRole("listbox")).toBeNull();
    pick("task");
    press("work");
    type("review");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("1 of 10 cards");
    // One press clears the search, the pick and the pressed heading.
    act(() => fireEvent.click(screen.getByTestId("tasks-clear")));
    expect(shownKeys()).toHaveLength(10);
    expect(search().value).toBe("");
    expect(pressed("work")).toBe("false");
    expect(screen.getByTestId("tasks-subtitle").textContent).toBe("10 cards · 3 working");
    expect(screen.queryByTestId("tasks-clear")).toBeNull();
    expect(document.activeElement).toBe(search());
  });

  it("a press on a heading shows only that column; the others stay beside the field with their counts, and focus follows", async () => {
    await mount();
    expect(closedHeads()).toEqual([]);
    press("done");
    expect(openColumns()).toEqual(["done"]);
    expect(pressed("done")).toBe("true");
    expect(document.activeElement).toBe(screen.getByTestId("tasks-press-done"));
    expect(closedHeads()).toEqual(["Waiting on you 2", "Working 3", "Parked 2"]);
    expect(screen.getByTestId("tasks-head-wait").dataset.wait).toBe("");
    expect(status()).toBe("Showing 3 of 10 cards.");
    // Another heading is one press away, and its button in the board takes the focus.
    press("wait");
    expect(openColumns()).toEqual(["wait"]);
    expect(document.activeElement).toBe(screen.getByTestId("tasks-press-wait"));
    expect(column("wait").contains(document.activeElement)).toBe(true);
    // A second press brings every column back.
    press("wait");
    expect(openColumns()).toEqual(["wait", "work", "park", "done"]);
    expect(document.activeElement).toBe(screen.getByTestId("tasks-press-wait"));
    expect(status()).toBe("");
  });

  it("a heading's button is named by its column and described by its count", async () => {
    await mount();
    const button = screen.getByRole("button", { name: "Waiting on you" });
    expect(document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent).toBe("2");
    expect(screen.getByRole("region", { name: "Waiting on you" })).toBe(column("wait"));
  });

  it("an empty column is a heading beside the field, plain text with its own sentence, and has no place on the board", async () => {
    await mount({ items: board().filter((i) => i.state === "completed" || i.state === "done") });
    expect(openColumns()).toEqual(["done"]);
    expect(closedHeads()).toEqual(["Waiting on you 0", "Working 0", "Parked 0"]);
    expect(within(screen.getByTestId("tasks-head-wait")).queryByRole("button")).toBeNull();
    expect(screen.getByTestId("tasks-head-wait").textContent).toContain("Nothing waits on you.");
    // The only column with cards has nothing to press: it is alone already.
    expect(screen.queryByTestId("tasks-press-done")).toBeNull();
  });

  it("a new card opens its column at once; a column whose last card leaves stays open until the owner comes back", async () => {
    const all = board();
    const quiet = all.filter((i) => i.state !== "waiting" && i.state !== "failed:auth");
    const { fake, kernel } = await mount({ items: quiet });
    expect(screen.queryByTestId("tasks-col-wait")).toBeNull();
    kernel.items = all;
    await act(async () => fake.emit(event("task_updated", null, 10)));
    await waitFor(() => expect(column("wait")).toBeTruthy());
    kernel.items = quiet;
    await act(async () => fake.emit(event("task_updated", null, 11)));
    await waitFor(() => expect(within(column("wait")).getByText("Nothing waits on you.")).toBeTruthy());
    cleanup();
    await mount({ items: quiet });
    expect(screen.queryByTestId("tasks-col-wait")).toBeNull();
  });

  it("the failed count stands beside the headings only while there are any, and one press shows them", async () => {
    await mount();
    act(() => fireEvent.click(screen.getByRole("button", { name: "2 failed" })));
    expect(shownKeys()).toEqual(["playbook_run:16", "session:39"]);
    expect(screen.getByTestId("tasks-tag").textContent).toContain("Failed");
    expect(screen.queryByTestId("tasks-failed")).toBeNull();
    cleanup();
    await mount({ items: board().filter((i) => !i.state.startsWith("failed")) });
    expect(screen.queryByTestId("tasks-failed")).toBeNull();
  });

  it("nothing matching shows the no-match state with what narrowed it, and Clear filters brings the board back", async () => {
    await mount();
    pick("session");
    type("changelog");
    expect(screen.queryByTestId("tasks-board")).toBeNull();
    const none = screen.getByTestId("tasks-no-match");
    expect(within(none).getByRole("heading", { level: 2 }).textContent).toBe("No card matches.");
    expect(none.textContent).toContain('Nothing on the board matches "changelog" in Sessions.');
    expect(none.textContent).not.toContain("older ones");
    expect(screen.getByTestId("tasks-filter-status").textContent).toBe("Showing 0 of 10 cards.");
    act(() => fireEvent.click(screen.getByTestId("tasks-no-match-clear")));
    expect(search().value).toBe("");
    expect(screen.queryByTestId("tasks-tag")).toBeNull();
    expect(shownKeys()).toHaveLength(10);
  });

  it("the no-match state says older cards are not searched when the board holds only the newest page", async () => {
    const items = Array.from({ length: 200 }, (_, i) => card("session", 1000 + i, "stopped", { ended: stamp(1), updated: stamp(1) }));
    await mount({ items, next_before: "cursor" });
    type("nothing-like-this");
    expect(screen.getByTestId("tasks-no-match").textContent).toContain("Only the newest cards the board holds are searched; older ones are not shown.");
  });

  it("Esc closes the list, then clears everything, then hands focus to the board; ⌘F comes back to the field with its list", async () => {
    await mount();
    pick("task");
    type("review");
    fireEvent.click(search());
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(search().value).toBe("review");
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(screen.queryByTestId("tasks-tag")).toBeNull();
    expect(search().value).toBe("");
    expect(shownKeys()).toHaveLength(10);
    fireEvent.keyDown(search(), { key: "Escape" });
    expect((document.activeElement as HTMLElement).dataset.cardKey).toBeDefined();
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(document.activeElement).toBe(search());
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("typing j or k in the search box types, it never moves between cards", async () => {
    await mount();
    search().focus();
    fireEvent.keyDown(search(), { key: "j" });
    expect(document.activeElement).toBe(search());
  });

  it("the filter stays while a card is open and after Back", async () => {
    await mount();
    press("work");
    pick("task");
    type("review");
    await openCard("task:9");
    expect(screen.queryByTestId("tasks-filter")).toBeNull();
    act(() => fireEvent.click(screen.getByTestId("task-back")));
    await waitFor(() => expect(screen.getByTestId("tasks-filter")).toBeTruthy());
    expect(search().value).toBe("review");
    expect(pressed("work")).toBe("true");
    expect(screen.getByTestId("tasks-tag").textContent).toContain("Tasks");
    expect(shownKeys()).toEqual(["task:9"]);
  });

  // The owner's screenshot, 2026-12-21: the title bar read "36 cards · 0 working" while the filters read "All · 37" and
  // "Working · 1". The line counted only the kernel's rows; the filters (and the column badges) also count the run cards a
  // Loomwright run draws. Here a run whose lanes work on (a Working run card) and a task in Other: every count agrees.
  it("the title bar's line, the attention band, the short list and the column badges count the same cards, run cards included", async () => {
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    const base = { agent: "mason", checkout: "/work/sandbox", repo: null, title: "Tickets to PRs", pause_reason: null, item: null, pr: null, stranded: false, resume_at: null };
    const runs: PausedRunView[] = [
      { ...base, run_id: "going", blocked: "lanes_running", board_column: "working", lanes: [{ lane: "L1", state: "running" }] },
      { ...base, run_id: "asking", blocked: null, pause_reason: "lane_question", lanes: [{ lane: "L2", state: "awaiting_input" }] },
    ] as PausedRunView[];
    fake.route("GET /automate/paused-runs", () => ok({ runs, unreadable: [] }));
    setApi(fake.bridge);
    const Subtitle = tasksScreen.Subtitle as ComponentType;
    render(
      <>
        <Subtitle />
        <TasksScreen api={fake.bridge} registry={createCommandRegistry()} />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId("parked-run-going")).toBeTruthy());
    // The board's rows alone: 10 cards, 3 working, 2 waiting. With the two run cards: 12, 4 working, 3 need the owner.
    await waitFor(() => expect(screen.getByTestId("tasks-subtitle").textContent).toBe("12 cards · 4 working"));
    // A parked run asks the owner, which the Waiting on you heading doesn't count: Needs you is offered.
    expect(offers()).toEqual(["Tasks 4", "Playbook runs 2", "Sessions 4", "Loomwright runs 2", "Needs you 3", "Failed 2"]);
    expect(screen.getByTestId("tasks-attention-band").textContent).toBe("3 things wait on you.");
    expect(column("work").querySelector(".tasks-col-head")?.textContent).toContain("4");
  });

  it("Parked run cards are searched and filtered with the board: Loomwright runs, Parked, and their run id", async () => {
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    const runs: PausedRunView[] = [
      { agent: "mason", checkout: "/work/sandbox", repo: null, run_id: "automate-2026-12-09-005520", title: "Tickets to PRs", pause_reason: "trail_pr_open", item: null, pr: "https://github.com/o/r/pull/77", stranded: false, blocked: null, resume_at: null },
    ];
    fake.route("GET /automate/paused-runs", () => ok({ runs, unreadable: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    await waitFor(() => expect(screen.getByTestId("parked-run-automate-2026-12-09-005520")).toBeTruthy());
    expect(offers()).toContain("Loomwright runs 1");
    // It asks the owner nothing, so Needs you would only repeat the Waiting on you heading.
    expect(screen.queryByTestId("tasks-pick-wait")).toBeNull();
    pick("loomwright_run");
    expect(shownKeys()).toEqual([]);
    expect(screen.getByTestId("parked-run-automate-2026-12-09-005520")).toBeTruthy();
    expect(within(column("park")).getByText("1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("tasks-tag-remove"));
    type("#77");
    expect(shownKeys()).toEqual([]);
    expect(screen.getByTestId("parked-run-automate-2026-12-09-005520")).toBeTruthy();
    type("005520 sandbox");
    expect(screen.getByTestId("parked-run-automate-2026-12-09-005520")).toBeTruthy();
    type("review");
    expect(screen.queryByTestId("parked-run-automate-2026-12-09-005520")).toBeNull();
  });

  // D129, the live case: run `automate-2026-12-17-202218` at about 15:35Z on 2026-12-17 (scrubbed: the checkout and the
  // item paths). Its file read `## Status: running` with `pause_reason: null`; its coordinator had ended after
  // launching 4 lanes, which all ran. The card sat under Parked ("Parked run · lanes running (4)", "Its lanes are still
  // working; wait for them to finish") with Resume, Retire and Discard greyed out, and the owner read it as stuck.
  const LIVE_202218: PausedRunView = {
    agent: "mason",
    checkout: "/work/loomwright",
    repo: "o/loomwright",
    run_id: "automate-2026-12-17-202218",
    title: "all open items backlog (2026-12-05)",
    pause_reason: null,
    item: null,
    pr: null,
    stranded: false,
    lanes: ["L1", "L2", "L3", "L4"].map((lane) => ({ lane, state: "running" as const })),
    lane_counts: { total: 4, running: 4, waiting: 0, done: 0, abandoned: 0, stopped: 0 },
    lane_runs: ["L1", "L2", "L3", "L4"].map((lane) => ({ lane, run_id: `automate-2026-12-17-202218-${lane}`, item: `.supervisor/requirements/${lane}.md`, state: "running", pr: null })),
    parked_lanes: [],
    workspace_id: null,
    blocked: "lanes_running",
    resume_at: null,
    last_session: null,
    reply_blocked: null,
    board_column: "working",
  };

  it("the live case (D129): a run whose 4 lanes work on is a Working run card under Working, with no dead Resume, Retire or Discard", async () => {
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [LIVE_202218], unreadable: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    const id = "parked-run-automate-2026-12-17-202218";
    await waitFor(() => expect(screen.getByTestId(id)).toBeTruthy());
    const card = within(column("work")).getByTestId(id);
    expect(within(column("park")).queryByTestId(id)).toBeNull();
    expect(card.textContent).toContain("Working run");
    expect(card.textContent).not.toContain("Parked run");
    expect(card.textContent).toContain("lanes running (4)");
    expect(within(card).getByTestId("parked-run-lanes").textContent).toBe("4 lanes: 4 running, 0 waiting on you, 0 done");
    for (const dead of ["parked-run-resume", "parked-run-retire", "discard-attempt-open", "parked-run-blocked"]) expect(within(card).queryByTestId(dead)).toBeNull();
    expect(card.textContent).not.toContain("wait for them to finish");
    // Each column's badge counts its cards, the run under Working; a press shows it there and nowhere else.
    const columnCount = (id: string): number => Number(column(id).querySelector(".tasks-col-head")?.textContent?.replace(/\D/g, ""));
    const cardsIn = (id: string): number => column(id).querySelectorAll("[data-card-key]").length;
    expect(columnCount("work")).toBe(cardsIn("work") + 1);
    expect(columnCount("park")).toBe(cardsIn("park"));
    press("work");
    expect(screen.getByTestId(id)).toBeTruthy();
    press("park");
    expect(screen.queryByTestId(id)).toBeNull();
    press("park");
    type("Working run 202218");
    expect(screen.getByTestId(id)).toBeTruthy();
  });

  it("D129: the same run with a lane waiting on the owner stays a Parked run card under Parked, and Needs you", async () => {
    const waiting: PausedRunView = {
      ...LIVE_202218,
      lanes: [{ lane: "L1", state: "running" }, { lane: "L2", state: "awaiting_input" }],
      lane_counts: { total: 4, running: 1, waiting: 1, done: 0, abandoned: 0, stopped: 2 },
      board_column: "parked",
    };
    const fake = fakeBridge();
    fake.route(TASKS, () => ok({ groups: groupsOf(board()), next_before: null }));
    fake.route("GET /agents", () => ok({ agents: [roster("mason")] }));
    fake.route("GET /status", () => ok({}));
    fake.route("GET /sessions", () => ok({ sessions: [] }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [waiting], unreadable: [] }));
    setApi(fake.bridge);
    render(<TasksScreen api={fake.bridge} registry={createCommandRegistry()} />);
    const id = "parked-run-automate-2026-12-17-202218";
    await waitFor(() => expect(screen.getByTestId(id)).toBeTruthy());
    const card = within(column("park")).getByTestId(id);
    expect(card.textContent).toContain("Parked run");
    expect(within(card).getByTestId("parked-run-resume")).toBeTruthy();
    pick("wait");
    expect(screen.getByTestId(id)).toBeTruthy();
    expect(screen.getByTestId("tasks-tag").textContent).toContain("Needs you");
    press("wait");
    expect(screen.queryByTestId(id)).toBeNull();
  });
});

// D128: the owner's Dismiss on an interrupted session card. It asks first, then sends `POST /sessions/:id/abandon`
// (the kernel's Dismiss for an interrupted row) and reads the board again, so the card leaves Parked.
describe("Dismiss on an interrupted session card (D128)", () => {
  const ABANDON = "POST /sessions/:id/abandon";

  it("is drawn only under an interrupted session card", async () => {
    await mount();
    await waitFor(() => expect(cardEl("session:38")).toBeTruthy());
    expect(screen.getAllByTestId(/^session-dismiss-\d+$/).map((el) => el.dataset.testid)).toEqual(["session-dismiss-38"]);
    expect(within(column("park")).getByTestId("session-dismiss-38")).toBeTruthy();
  });

  it("asks first, sends nothing on Keep it, then dismisses on yes and the card leaves Parked with why", async () => {
    const { fake, kernel } = await mount();
    fake.route(ABANDON, (req) => {
      const id = Number(req.params?.id);
      kernel.items = kernel.items.map((i) => (i.kind === "session" && i.id === id ? { ...i, state: "abandoned", ended: stamp(0), updated: stamp(0), settled: { reason: "dismissed_by_owner", by: "owner", run_id: null, run: null } } : i));
      return ok({ id, status: "abandoned" });
    });
    await waitFor(() => expect(screen.getByTestId("session-dismiss-38")).toBeTruthy());
    const row = screen.getByTestId("session-dismiss-38");
    fireEvent.click(within(row).getByTestId("session-dismiss"));
    expect(within(row).getByTestId("session-dismiss-confirm").textContent).toContain("Dismiss session #38?");
    fireEvent.click(within(row).getByTestId("session-dismiss-cancel"));
    expect(within(row).queryByTestId("session-dismiss-confirm")).toBeNull();
    expect(reads(fake, ABANDON)).toEqual([]);

    fireEvent.click(within(row).getByTestId("session-dismiss"));
    await act(async () => {
      fireEvent.click(within(row).getByTestId("session-dismiss-confirm-yes"));
    });
    expect(reads(fake, ABANDON)).toEqual([{ method: "POST", path: "/sessions/:id/abandon", params: { id: 38 } }]);
    await waitFor(() => expect(within(column("done")).getByTestId("task-card-session:38")).toBeTruthy());
    expect(within(column("park")).queryByTestId("task-card-session:38")).toBeNull();
    expect(screen.queryByTestId("session-dismiss-38")).toBeNull();
    expect(cardEl("session:38").textContent).toContain("Dismissed by you.");
  });

  it("keeps an unknown refusal code for the actual error, escaped, and never claims a request without an answer changed nothing", async () => {
    const odd = dismissFailure({ ok: false, status: 409, body: { error: `odd${ESC}` } });
    expect(odd.text).toBe("Not dismissed: the kernel refused it.");
    expect(odd.report.code).toBe(String.raw`odd\x1b`);
    expect(dismissFailure({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }).text).toBe("The kernel didn't answer, so Studio can't tell if that worked. Look at the board before you try again.");
  });

  it("shows a refusal in words and keeps the card", async () => {
    const { fake } = await mount();
    fake.route(ABANDON, () => ({ ok: false, status: 409, body: { error: "not_abandonable" } }));
    await waitFor(() => expect(screen.getByTestId("session-dismiss-38")).toBeTruthy());
    fireEvent.click(screen.getByTestId("session-dismiss"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-dismiss-confirm-yes"));
    });
    const error = await waitFor(() => screen.getByTestId("session-dismiss-error"));
    expect(error.textContent).toBe("Not dismissed: it is no longer interrupted (it may have been resumed). The board shows where it stands now.");
    expect(within(column("park")).getByTestId("task-card-session:38")).toBeTruthy();
  });
});
