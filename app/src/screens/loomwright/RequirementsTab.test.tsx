// @vitest-environment jsdom
// D135, D187: the Requirements tab. It lists every requirement item once, its file joined by path to the /backlog board's
// row (state, run, PR, lane), under a state filter that starts on the unfinished ones; the
// drafts not yet published and the proposed items; New requirement and Discuss start a /product-owner conversation
// through the one route; a conversation shows the owner's messages, the product-owner's replies as rendered markdown,
// the questions and held steps its own sessions wait on (the chat's cards, a publish card included), the files it
// wrote with Draft or Published, and a reply box. Untrusted text is text: no link, no HTML, from any of it.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, LoomwrightWorkspaceResponse, RequirementFile, RequirementThreadResponse, RequirementThreadSummary, RequirementTurn, RequirementsResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { ITEMS_PAGE } from "./RequirementItems";
import { RequirementsTab, planWords, threadState, waitingSessions } from "./RequirementsTab";
import { threadApprovals, turnEndWords } from "./RequirementThread";
import { filterOptions, itemLists, localWords } from "./requirement-items";
import { readBacklog } from "./model";
import { AT, refused, report, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const file = (path: string, over: Partial<RequirementFile> = {}): RequirementFile => ({
  path,
  title: path.split("/").at(-1)?.replace(/\.md$/, "") ?? path,
  place: "meta",
  local: "same",
  size: 100,
  board: null,
  ...over,
});

const summary = (id: number, over: Partial<RequirementThreadSummary> = {}): RequirementThreadSummary => ({
  id,
  title: `Thread ${id}`,
  refines: null,
  brainstorm: true,
  status: "open",
  created_at: AT,
  updated_at: AT,
  turns: 1,
  last_turn: "done",
  session_ids: [40 + id],
  ...over,
});

function view(over: Partial<RequirementsResponse> = {}): RequirementsResponse {
  return {
    workspace_id: 5,
    meta: { branch: "loomwright-meta", commit: "abc", freshness: { source: "mirror", fetched_at: AT, last_failure: null }, error: null },
    requirements: [file(".supervisor/requirements/01-login.md", { title: "Login by email" }), file(".supervisor/requirements/02-export.md", { title: "CSV export" })],
    plans: [file(".supervisor/requirements/PLAN.md", { title: "Plan" })],
    proposed: [file(".supervisor/requirements/proposed/03-tags.md", { title: "Tags" })],
    drafts: [file(".supervisor/requirements/04-search.md", { title: "Search", place: "checkout", local: "only_here" })],
    checkout_error: null,
    truncated: false,
    board_read: true,
    threads: [summary(1), summary(2, { status: "closed", title: "Old idea" })],
    ...over,
  } as RequirementsResponse;
}

const turn = (id: number, over: Partial<RequirementTurn> = {}): RequirementTurn => ({ id, thread_id: 1, text: `Message ${id}`, session_id: 40 + id, status: "done", outcome: null, reply: `Reply ${id}`, started_at: AT, ended_at: AT, ...over });

function threadBody(over: Partial<RequirementThreadResponse["thread"]> = {}): RequirementThreadResponse {
  return {
    thread: {
      ...summary(1, { session_ids: [41, 42] }),
      workspace_id: 5,
      turns_list: [turn(1), turn(2, { status: "running", reply: null, ended_at: null })],
      files: [{ path: ".supervisor/requirements/04-search.md", change: "created", published: false }],
      live_session: { id: 42, status: "running" },
      ...over,
    },
  } as RequirementThreadResponse;
}

const question = (id: number, session: number | null): Approval => ({
  id,
  requesting_agent: "wright",
  requesting_session: session,
  action: "AskUserQuestion",
  payload: { kind: "owner_question", tool: "AskUserQuestion", tool_use_id: `toolu_${id}`, questions: [{ header: "Scope", multiSelect: false, question: "Who is it for?", options: [{ label: "Owners", description: "" }, { label: "Everyone", description: "" }] }] },
  requested_at: AT,
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
});

function kernel(body: RequirementsResponse = view(), approvals: Approval[] = []): FakeBridge & { sent: unknown[] } {
  const fake = fakeBridge() as FakeBridge & { sent: unknown[] };
  fake.sent = [];
  fake.route("GET /loomwright/workspaces/:id/requirements", () => ok(body));
  fake.route("GET /approvals", () => ok({ approvals }));
  fake.route("GET /loomwright/workspaces/:id/requirements/file", (req) => ok({ workspace_id: 5, path: (req.query as { path: string }).path, place: "meta", text: "# Search\n\nFind by [name](https://evil.example) <img src=x onerror=alert(1)>\n\n- [ ] works offline" }));
  return fake;
}

const R = ".supervisor/requirements";

/** One board row, as `/backlog --json` writes it. */
const boardRow = (item: string, state: string, over: Record<string, unknown> = {}) => ({ item, path: `${R}/${item}.md`, state, evidence: "", run: null, lane: null, pr: null, pr_state: null, ...over });

/** A workspace read whose backlog report holds `items`. */
function project(items: readonly Record<string, unknown>[], over: Partial<LoomwrightWorkspaceResponse> = {}, stale_runs: readonly unknown[] = []): LoomwrightWorkspaceResponse {
  const totals: Record<string, number> = { follow_up: 0, unknown: 0 };
  for (const i of items) totals[i.state as string] = (totals[i.state as string] ?? 0) + 1;
  return workspace(5, { repo: "owner/repo-5", bodies: { backlog: { schema_version: 1, item_count: items.length, totals, items, stale_runs } }, ...over });
}

const LOGIN_DONE = boardRow("01-login", "done", { evidence: "PR merged", pr: 12, pr_state: "MERGED", run: ".supervisor/automate/automate-1.md" });

const mount = (fake: FakeBridge, args: Record<string, string> = {}, data: LoomwrightWorkspaceResponse = project([LOGIN_DONE]), query = "") =>
  render(<RequirementsTab api={fake.bridge} workspace={5} data={data} reload={() => undefined} action={null} args={args} pollMs={10_000} query={query} />);

const showOnly = (value: string): void => {
  fireEvent.change(screen.getByTestId("lw-req-filter"), { target: { value } });
};
const paths = (within_?: string): (string | null)[] =>
  within(within_ === undefined ? document.body : screen.getByRole("region", { name: within_, hidden: true }))
    .queryAllByTestId("lw-req-file")
    .map((r) => r.getAttribute("data-path"));

describe("the Requirements list", () => {
  it("lists requirements with the board's word, drafts not published, proposed and plans apart, and conversations", async () => {
    mount(kernel());
    expect((await screen.findByTestId("lw-req-summary")).textContent).toBe("2 requirements · 1 not published · 1 proposed");
    showOnly("all");
    const rows = screen.getAllByTestId("lw-req-file").map((r) => [r.getAttribute("data-path"), within(r).getByTestId("lw-req-state-cell").textContent]);
    expect(rows).toEqual([
      [`${R}/04-search.md`, "Not on the boardNot published"],
      [`${R}/01-login.md`, "done"],
      [`${R}/02-export.md`, "Not on the board"],
      [`${R}/proposed/03-tags.md`, "Not on the board"],
      [`${R}/PLAN.md`, "Not on the board"],
    ]);
    const threads = screen.getAllByTestId("lw-req-thread");
    expect(threads.map((t) => t.getAttribute("data-state"))).toEqual(["Your turn", "Closed"]);
    expect(within(threads[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/requirements?thread=1");
    expect(screen.getByText(/Read from loomwright-meta/).textContent).toMatch(/States, runs, PRs and lanes are the \/backlog board's \(read at \d\d:\d\d, .+\)\.$/);
  });

  it("marks a conversation whose session waits on a card", async () => {
    mount(kernel(view(), [question(9, 41)]));
    await waitFor(() => expect(screen.getAllByTestId("lw-req-thread")[0]?.getAttribute("data-state")).toBe("Waiting on you"));
  });

  it("previews a file as rendered markdown, its link and its HTML as text", async () => {
    mount(kernel());
    const row = (await screen.findAllByTestId("lw-req-file"))[0] as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Preview" }));
    const preview = await within(row).findByTestId("lw-req-preview");
    expect(preview.querySelector("a")).toBeNull();
    expect(preview.querySelector("img")).toBeNull();
    expect(preview.textContent).toContain("https://evil.example");
    expect(preview.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(within(preview).getByRole("heading", { name: "Search" })).toBeTruthy();
  });

  it("starts a new requirement through the one route with the owner's words, and opens the conversation", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", (req) => {
      fake.sent.push(req.body);
      return ok({ thread: 7, turn: 1, session: 50 });
    });
    mount(fake);
    fireEvent.click(await screen.findByTestId("lw-req-new-open"));
    expect((screen.getByTestId("lw-req-start") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("lw-req-new-text"), { target: { value: "  Let people tag notes  " } });
    fireEvent.click(screen.getByTestId("lw-req-start"));
    await waitFor(() => expect(window.location.hash).toBe("#/loomwright/5/requirements?thread=7"));
    expect(fake.sent).toEqual([{ text: "Let people tag notes", brainstorm: true }]);
  });

  it("Discuss refines the file it was opened from, without brainstorm when unticked", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", (req) => {
      fake.sent.push(req.body);
      return ok({ thread: 8, turn: 1, session: 51 });
    });
    mount(fake);
    await screen.findByTestId("lw-req-filter");
    showOnly("all");
    const login = screen.getAllByTestId("lw-req-file")[1] as HTMLElement;
    fireEvent.click(within(login).getByRole("button", { name: "Discuss" }));
    const form = screen.getByTestId("lw-req-new");
    expect(form.textContent).toContain(".supervisor/requirements/01-login.md");
    fireEvent.click(screen.getByTestId("lw-req-brainstorm"));
    fireEvent.change(screen.getByTestId("lw-req-new-text"), { target: { value: "Add SSO" } });
    fireEvent.click(screen.getByTestId("lw-req-start"));
    await waitFor(() => expect(fake.sent).toEqual([{ text: "Add SSO", brainstorm: false, refines: ".supervisor/requirements/01-login.md" }]));
  });

  it("shows the kernel's refusal in words and starts nothing", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", () => refused(409, "killed", "The kill switch is on."));
    mount(fake);
    fireEvent.click(await screen.findByTestId("lw-req-new-open"));
    fireEvent.change(screen.getByTestId("lw-req-new-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("lw-req-start"));
    expect((await screen.findByTestId("lw-req-new-problem")).textContent).toMatch(/^Not started: .*kill switch/);
    expect(window.location.hash).toBe("");
  });

  it("outside branch mode lists the checkout's own files and no Not published section", async () => {
    mount(kernel(view({ meta: null, drafts: [], requirements: [file(".supervisor/requirements/01-login.md", { place: "checkout", local: null })] })));
    expect((await screen.findByText(/Read from this checkout/)).textContent).toMatch(/not in branch mode/);
    expect(screen.queryByRole("region", { name: "Not published" })).toBeNull();
  });

  it("filters by the search box", async () => {
    mount(kernel(), {}, project([LOGIN_DONE]), "login");
    await screen.findByTestId("lw-req-summary");
    showOnly("all");
    expect(screen.getAllByTestId("lw-req-file").map((r) => r.getAttribute("data-path"))).toEqual([".supervisor/requirements/01-login.md"]);
  });

  // The live case (workspace 3, 2026-12-19): searching the routing A/B plan doc's path matched only the plan, and the
  // Requirements list said "loomwright-meta has no requirement files yet" under "485 requirements". A search that leaves
  // a list empty says so; the true empty state stays for a list that really is empty.
  it("says nothing matches when a search leaves a list empty, and keeps the true empty state", async () => {
    const PLAN = `${R}/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md`;
    const body = view({ plans: [file(PLAN, { title: "Backlog: routed write seats", plan_items: [] })], proposed: [] });
    mount(kernel(body), {}, project([]), PLAN);
    await screen.findByTestId("lw-req-summary");
    expect(within(screen.getByRole("region", { name: "Requirements" })).getByText("No requirement matches this search.")).toBeTruthy();
    expect(screen.queryByText(/has no requirement files yet/)).toBeNull();
    // Proposed is truly empty here, so it keeps its own words.
    expect(within(screen.getByRole("region", { name: "Proposed", hidden: true })).getByText("No proposed items.")).toBeTruthy();
    cleanup();
    mount(kernel(view({ requirements: [] })), {}, project([]));
    expect(await screen.findByText("loomwright-meta has no requirement files yet.")).toBeTruthy();
  });

  // The same plan doc's row said "Not on the board": the board tracks items, never a plan doc. Its row counts its
  // checklist items by their board states instead, with the Automate runs tab's planView (2 checked and done, 5 open).
  it("counts a plan doc by its items' board states, not as off the board (routing A/B plan doc)", async () => {
    const ids = ["203000-a", "073000-b", "090001-c", "090002-d", "203001-e", "090003-f", "090004-g"].map((n) => `${R}/2026-12-06-${n}.md`);
    const items = ids.map((path, i) => ({ path, checked: i < 2 }));
    const requirements = ids.map((path) => file(path));
    const board = project(ids.map((path, i) => boardRow(path.slice(R.length + 1, -3), i < 2 ? "done" : "open")));
    const PLAN = `${R}/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md`;
    mount(kernel(view({ requirements, plans: [file(PLAN, { title: "Backlog: routed write seats", plan_items: items })] })), {}, board);
    await screen.findByTestId("lw-req-summary");
    const row = screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === PLAN) as HTMLElement;
    expect(within(row).getByTestId("lw-req-plan-count").textContent).toBe("Plan · 5 of 7 items still to do");
    expect(within(row).queryByText("Not on the board")).toBeNull();
  });

  it("counts a plan doc drafted in the checkout and not yet published by its items' board states", async () => {
    const DRAFT = `${R}/_BACKLOG-2026-12-18-draft-plan.md`;
    const requirements = [file(`${R}/a.md`, {}), file(`${R}/b.md`, {})];
    const drafts = [file(DRAFT, { title: "A draft plan", place: "checkout", local: "only_here", plan_items: [{ path: `${R}/a.md`, checked: true }, { path: `${R}/b.md`, checked: false }] })];
    mount(kernel(view({ requirements, drafts })), {}, project([boardRow("a", "open"), boardRow("b", "done")]));
    const section = await screen.findByRole("region", { name: "Not published" });
    // The board is the authority for b (done though unchecked). D170 (owner, 2026-12-22): a, ticked in the plan while the
    // board reads it open, is done in this plan, never still to do (before: "Plan · 1 of 2 items still to do").
    expect(within(section).getByTestId("lw-req-plan-count").textContent).toBe("Plan · nothing left to do (2 items)");
  });

  it("says a plan doc's items are all settled, or that it has none", () => {
    const states = new Map([["a/01", "done"]]);
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { plan_items: [{ path: ".supervisor/requirements/a/01.md", checked: true }] }), states)).toBe("Plan · nothing left to do (1 item)");
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { plan_items: [] }), states)).toBe("Plan · no checklist items");
    // D186: the board still says open for all three; a run finished one and holds the other two.
    const at = (n: string): string => `.supervisor/requirements/g/${n}.md`;
    const openBoard = new Map(["1", "2", "3"].map((n) => [`g/${n}`, "open"]));
    const inRun = (n: string) => ({ path: at(n), checked: false, run_check: "open" as const, status: "open" as const, queued_in: "automate-1" });
    const live = [{ path: at("1"), checked: false, run_check: "done" as const, status: "done" as const, queued_in: null }, inRun("2"), inRun("3")];
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { plan_items: live }), openBoard)).toBe("Plan · 2 of 3 items in a running run");
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { plan_items: [{ path: at("1"), checked: false }, inRun("2")] }), openBoard)).toBe("Plan · 1 of 2 items still to do · 1 in a running run");
    expect(planWords(file(".supervisor/requirements/01-a.md"), states)).toBeNull();
  });

  it("says why the files can't be read, and still lists the board's rows", async () => {
    const fake = kernel();
    fake.route("GET /loomwright/workspaces/:id/requirements", () => refused(503, "cockpit_unavailable", "no engine"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("lw-req-state").textContent).toMatch(/^The requirements can't be read: .* Only the board's rows are listed\.$/));
    showOnly("all");
    expect(paths()).toEqual(["01-login"]);
    // The files were never read, so the row does not claim its file is missing.
    expect(screen.queryByTestId("lw-req-no-file")).toBeNull();
  });
});

// D187: the Backlog tab's rows, on this tab, joined to the files by path.
describe("the item table", () => {
  const ITEMS = [
    boardRow("one", "open", { evidence: "## Status: open" }),
    boardRow("two", "open", { run: ".supervisor/automate/automate-1.md", lane: "automate-1-L2" }),
    boardRow("three", "done", { pr: 12, pr_state: "MERGED", run: ".supervisor/automate/automate-1.md" }),
    boardRow("four", "done", { pr: "see #13" }),
    boardRow("five", "abandoned"),
    boardRow("proposed/six", "follow_up"),
    boardRow("wave/_BACKLOG", "open"),
  ];
  const STALE = [{ run_file: ".supervisor/automate/automate-1-L2.md", item: "three", reason: "its item reads done" }];
  const files = (over: Partial<RequirementsResponse> = {}) =>
    view({ requirements: ["one", "two", "three", "four", "five", "overview"].map((n) => file(`${R}/${n}.md`, { title: `Title ${n}` })), proposed: [file(`${R}/proposed/six.md`)], plans: [], drafts: [], ...over });
  const rowOf = (name: string): HTMLElement => screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === `${R}/${name}.md`) as HTMLElement;

  it("one row per item with its state, run, PR and lane; done and abandoned hidden until the filter shows them; no _BACKLOG row", async () => {
    const opened: string[] = [];
    const fake = kernel(files());
    const api = { ...fake, bridge: { ...fake.bridge, openExternal: async (url: string) => (opened.push(url), true) } } as FakeBridge;
    mount(api, {}, project(ITEMS, {}, STALE));
    const filter = (await screen.findByTestId("lw-req-filter")) as HTMLSelectElement;
    expect(screen.getByTestId("lw-req-totals").textContent).toBe("On the board: 7 items · 1 follow up · 0 unknown · 1 stale run.");
    expect(paths("Requirements")).toEqual([`${R}/one.md`, `${R}/two.md`, `${R}/overview.md`]);
    expect(paths("Proposed")).toEqual([`${R}/proposed/six.md`]);
    expect(rowOf("overview").textContent).toContain("Not on the board");
    const two = rowOf("two");
    expect(two.getAttribute("data-state")).toBe("open");
    expect(within(two).getByText("Title two")).toBeTruthy();
    expect(within(two).getByTestId("lw-req-run").querySelector("a")?.getAttribute("href")).toBe("#/loomwright/5/automate-runs?run=automate-1");
    expect(within(two).getByTestId("lw-req-lane").textContent).toBe("automate-1-L2");
    expect(within(two).getByTestId("lw-req-pr").textContent).toBe("None");
    expect([...filter.options].map((o) => o.textContent)).toEqual(["Not done or abandoned (4)", "Every item (7)", "open (2)", "follow up (1)", "done (2)", "abandoned (1)", "Not on the board (1)"]);
    showOnly("state:done");
    expect(paths("Requirements")).toEqual([`${R}/four.md`, `${R}/three.md`]);
    expect(within(rowOf("three")).getByTestId("lw-req-pr").textContent).toBe("#12 merged");
    fireEvent.click(within(rowOf("three")).getByRole("button", { name: "#12" }));
    expect(opened).toEqual(["https://github.com/owner/repo-5/pull/12"]);
    // Board text that is not a number is text, never a link.
    expect(within(rowOf("four")).getByTestId("lw-req-pr").textContent).toBe("see #13");
    expect(within(rowOf("four")).queryByRole("button", { name: "see #13" })).toBeNull();
    expect(screen.getByTestId("loomwright-stale-run").textContent).toBe(".supervisor/automate/automate-1-L2.mdits item reads done");
    showOnly("all");
    expect(paths()).toHaveLength(7);
  });

  it("opens Proposed when the chosen state is only there, and the owner's click closes it", async () => {
    mount(kernel(files()), {}, project(ITEMS));
    await screen.findByTestId("lw-req-filter");
    const fold = screen.getByTestId("lw-req-proposed") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    showOnly("state:follow_up");
    expect(fold.open).toBe(true);
    expect(within(screen.getByRole("region", { name: "Requirements" })).getByText("No requirement is in this state.")).toBeTruthy();
    fireEvent.click(fold.querySelector("summary") as HTMLElement);
    expect(fold.open).toBe(false);
  });

  it("loses nothing: a board row with no file still shows and says so, in Proposed when it is under proposed/", async () => {
    mount(kernel(files({ requirements: [file(`${R}/one.md`)], proposed: [] })), {}, project(ITEMS));
    await screen.findByTestId("lw-req-filter");
    showOnly("all");
    expect(paths("Requirements")).toEqual([`${R}/one.md`, "two", "four", "three", "five"]);
    expect(paths("Proposed")).toEqual(["proposed/six"]);
    expect(screen.getAllByTestId("lw-req-no-file")).toHaveLength(5);
    const two = screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === "two") as HTMLElement;
    expect(two.textContent).toContain("On the board, but no file was found for it");
    expect(within(two).queryByRole("button", { name: "Preview" })).toBeNull();
  });

  it("lists an item once when its checkout copy differs from the published one, and previews both copies", async () => {
    const asked: unknown[] = [];
    const changed = { requirements: [file(`${R}/one.md`, { local: "changed_here" as const })], drafts: [file(`${R}/one.md`, { place: "checkout" as const, local: "changed_here" as const }), file(`${R}/new.md`, { place: "checkout" as const, local: "only_here" as const })] };
    const fake = kernel(files({ ...changed, proposed: [] }));
    fake.route("GET /loomwright/workspaces/:id/requirements/file", (req) => {
      asked.push(req.query);
      return ok({ workspace_id: 5, path: `${R}/one.md`, place: "meta", text: "# One" });
    });
    mount(fake, {}, project([ITEMS[0] as Record<string, unknown>]));
    expect((await screen.findByTestId("lw-req-summary")).textContent).toBe("1 requirement · 1 not published · 1 changed here · 0 proposed");
    expect(paths()).toEqual([`${R}/new.md`, `${R}/one.md`]);
    expect(rowOf("one").textContent).toContain("Changed here, not published");
    fireEvent.click(within(rowOf("one")).getByRole("button", { name: "Preview" }));
    expect(within(rowOf("one")).getByTestId("lw-req-evidence").textContent).toBe("The board's evidence: ## Status: open");
    fireEvent.click(within(rowOf("one")).getByRole("button", { name: "Published copy" }));
    await waitFor(() => expect(asked).toEqual([{ path: `${R}/one.md`, place: "checkout" }, { path: `${R}/one.md`, place: "meta" }]));
    showOnly("changed");
    expect(paths("Requirements")).toEqual([`${R}/one.md`]);
  });

  it("a long list shows 200 rows, then more on request", async () => {
    const many = Array.from({ length: 250 }, (_, i) => boardRow(`x/${i}`, "open"));
    mount(kernel(files({ requirements: many.map((m) => file(m.path)), proposed: [] })), {}, project(many));
    await screen.findByTestId("lw-req-filter");
    expect(paths("Requirements")).toHaveLength(ITEMS_PAGE);
    fireEvent.click(screen.getByTestId("lw-req-more"));
    expect(paths("Requirements")).toHaveLength(250);
    expect(screen.queryByTestId("lw-req-more")).toBeNull();
  });

  it("with no usable board, lists every file and says why the states are missing", async () => {
    const unread = { loomwright: { plugin_version: "18.16.0" }, catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" }, reports: [] } as never;
    const cases: readonly [LoomwrightWorkspaceResponse, string][] = [
      [workspace(5, unread), "Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report."],
      [workspace(5, { reports: [report("janitor")], bodies: {} }), "This Loomwright does not declare a backlog report."],
      [workspace(5, { reports: [report("backlog", { status: "failed", reason: "exit 1", has_result: false })], bodies: {} }), "No backlog result: backlog failed: exit 1."],
      [workspace(5, { bodies: { backlog: { totally: "else" } } }), "This backlog report's shape is not understood, so nothing is shown from it."],
    ];
    for (const [data, words] of cases) {
      mount(kernel(files()), {}, data);
      expect((await screen.findByTestId("lw-req-board-absent")).textContent, words).toBe(`${words} So this tab shows no states, runs, PRs or lanes.`);
      expect(paths("Requirements"), words).toHaveLength(6);
      expect(screen.queryByTestId("lw-req-filter"), words).toBeNull();
      expect(screen.queryByTestId("lw-req-run"), words).toBeNull();
      expect(within(rowOf("one")).getByTestId("lw-req-state-cell").textContent, words).toBe("No state read");
      cleanup();
    }
  });

  it("a stale board is labelled with the failed refresh's age, never as the board's age", async () => {
    mount(kernel(files()), {}, project(ITEMS, { reports: [report("backlog", { stale: true, status: "failed", age_seconds: 3600 })], stale_bodies: { backlog: true } }));
    expect((await screen.findByTestId("lw-req-board-stale")).textContent).toBe("Stale: the last refresh failed 1 h ago; this is an earlier good result.");
  });

  it("falls back to the default when the chosen state leaves the board", async () => {
    const fake = kernel(files());
    const props = { api: fake.bridge, workspace: 5, reload: () => undefined, action: null, args: {}, pollMs: 10_000, query: "" };
    const { rerender } = render(<RequirementsTab {...props} data={project(ITEMS)} />);
    await screen.findByTestId("lw-req-filter");
    showOnly("state:abandoned");
    expect(paths("Requirements")).toEqual([`${R}/five.md`]);
    rerender(<RequirementsTab {...props} data={project(ITEMS.filter((i) => i.state !== "abandoned"))} />);
    expect((screen.getByTestId("lw-req-filter") as HTMLSelectElement).value).toBe("unsettled");
    expect(paths("Requirements")).toEqual([`${R}/one.md`, `${R}/two.md`, `${R}/five.md`, `${R}/overview.md`]);
  });

  it("joins by path in one list each, and never reads a state as one of the filter's own values", () => {
    const board = readBacklog({ totals: {}, items: [{ item: "odd name", path: `${R}/a.md`, state: "all" }, { item: "a", path: `${R}/b.md`, state: "open" }, { item: "", state: "open" }] });
    if (board.kind !== "ok") throw new Error("not read");
    const lists = itemLists({ requirements: [file(`${R}/a.md`)], plans: [], proposed: [file(`${R}/a.md`)], drafts: [] }, board);
    expect(lists.requirements.map((r) => [r.key, r.board?.state])).toEqual([["(no name) 1", "open"], ["b", "open"], ["a", "all"]]);
    expect(lists.proposed).toEqual([]);
    expect(filterOptions(lists.requirements, lists.requirements).map((o) => o.value)).toEqual(["unsettled", "all", "state:open", "state:all"]);
  });
});

describe("a conversation", () => {
  function convo(body: RequirementThreadResponse, approvals: Approval[] = []) {
    const fake = kernel(view(), approvals);
    fake.route("GET /loomwright/requirement-threads/:id", () => ok(body));
    return fake;
  }

  it("shows the owner's messages, the reply as markdown, the running turn, the files, and Stop", async () => {
    mount(convo(threadBody({ turns_list: [turn(1, { reply: "## Draft\n\n**Goal:** tags" }), turn(2, { status: "running", reply: null, ended_at: null })] })), { thread: "1" });
    expect((await screen.findByTestId("lw-req-thread-title")).textContent).toBe("Thread 1");
    const turns = screen.getAllByTestId("lw-req-turn");
    expect(turns.map((t) => t.getAttribute("data-status"))).toEqual(["done", "running"]);
    const reply = within(turns[0] as HTMLElement).getByTestId("lw-req-reply");
    expect(within(reply).getByRole("heading", { name: "Draft" })).toBeTruthy();
    expect(reply.querySelector("strong")?.textContent).toBe("Goal:");
    expect(screen.getByTestId("lw-req-working").textContent).toBe("The product owner is working on it.");
    const f = screen.getByTestId("lw-req-thread-file");
    expect(f.getAttribute("data-published")).toBe("false");
    expect(f.textContent).toContain("Draft");
    expect(screen.getByTestId("lw-req-stop")).toBeTruthy();
    expect(screen.queryByTestId("lw-req-send")).toBeNull();
    expect((screen.getByTestId("lw-req-close") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows only its own sessions' cards, a question answerable in place", async () => {
    mount(convo(threadBody(), [question(9, 42), question(10, 99), question(11, null)]), { thread: "1" });
    const cards = await screen.findByTestId("lw-req-cards");
    expect(within(cards).getAllByText("Who is it for?")).toHaveLength(1);
    expect(within(cards).getByRole("radio", { name: /Owners/ })).toBeTruthy();
  });

  it("sends a reply through the one route once the turn is over", async () => {
    const fake = convo(threadBody({ turns_list: [turn(1)], live_session: null, last_turn: "done" }));
    fake.route("POST /loomwright/requirement-threads/:id/turns", (req) => {
      fake.sent.push(req.body);
      return ok({ thread: 1, turn: 2, session: 43 });
    });
    mount(fake, { thread: "1" });
    fireEvent.change(await screen.findByTestId("lw-req-reply-text"), { target: { value: "Owners only. Publish it." } });
    fireEvent.click(screen.getByTestId("lw-req-send"));
    await waitFor(() => expect(fake.sent).toEqual([{ text: "Owners only. Publish it." }]));
    await waitFor(() => expect((screen.getByTestId("lw-req-reply-text") as HTMLTextAreaElement).value).toBe(""));
  });

  it("a closed conversation has no reply box", async () => {
    mount(convo(threadBody({ status: "closed", turns_list: [turn(1)], live_session: null })), { thread: "1" });
    expect((await screen.findByTestId("lw-req-closed")).textContent).toMatch(/closed/);
    expect(screen.queryByTestId("lw-req-reply-text")).toBeNull();
  });

  it("an unreadable thread id falls back to the list", async () => {
    mount(kernel(), { thread: "1; drop" });
    expect(await screen.findByTestId("lw-req-summary")).toBeTruthy();
  });
});

describe("the words", () => {
  it("names a conversation's state, waiting first", () => {
    expect(threadState(summary(1), true).words).toBe("Waiting on you");
    expect(threadState(summary(1, { last_turn: "running" }), false).words).toBe("Working");
    expect(threadState(summary(1, { last_turn: "lost" }), false).words).toBe("Stopped with a problem");
    expect(threadState(summary(1, { status: "closed" }), true).words).toBe("Closed");
  });

  it("says what the checkout's copy is", () => {
    expect(localWords(file("a", { place: "checkout", local: "only_here" }))).toBe("Not published");
    expect(localWords(file("a", { local: "changed_here" }))).toBe("Changed here, not published");
    expect(localWords(file("a", { local: "same" }))).toBeNull();
  });

  it("says why a turn ended without a reply", () => {
    expect(turnEndWords(turn(1, { status: "failed", outcome: "budget" }))).toBe("It stopped with a problem: budget.");
    expect(turnEndWords(turn(1, { status: "stopped" }))).toBe("Stopped before it answered.");
    expect(turnEndWords(turn(1))).toBeNull();
  });

  it("picks the pending cards of the given sessions only", () => {
    const decided = { ...question(3, 41), status: "approved" } as Approval;
    expect(threadApprovals([question(1, 41), question(2, 7), decided], [41]).map((a) => a.id)).toEqual([1]);
    expect([...waitingSessions([question(1, 41), question(2, null)])]).toEqual([41]);
  });
});
