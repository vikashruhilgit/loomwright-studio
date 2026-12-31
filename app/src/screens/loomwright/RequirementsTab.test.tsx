// @vitest-environment jsdom
// D135, D187, D193: the Requirements tab. It lists every requirement item once, in one of five groups behind one quick
// filter that opens on To do: ready to start by folder, can't start yet with the reason, and in a run. Drafts, parked,
// finished, and plans and notes are one press away. New requirement and Discuss start a /product-owner conversation
// through the one route; a conversation shows the owner's messages, the product-owner's replies as rendered markdown,
// the questions and held steps its own sessions wait on (the chat's cards, a publish card included), the files it
// wrote with Draft or Published, and a reply box. Untrusted text is text: no link, no HTML, from any of it.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, LoomwrightWorkspaceResponse, RequirementFacts, RequirementFile, RequirementThreadDraft, RequirementThreadResponse, RequirementThreadSummary, RequirementTurn, RequirementsResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { liveStoreFor } from "../../store/react";
import { heldStep } from "../approvals/held-step.fixture";
import { ITEMS_PAGE } from "./RequirementItems";
import { EarlierReading, LastReadsProvider } from "./last-reads";
import { writeDraft } from "../../shell/navigation";
import { findingDraft } from "./DoingAsk";
import { MarkDone } from "./MarkDone";
import { RequirementsTab, planWords, threadState, waitingSessions } from "./RequirementsTab";
import { turnEndWords } from "./RequirementThread";
import { threadApprovals } from "./waiting-cards";
import { localWords } from "./requirement-items";
import type { ItemGroup } from "./requirement-groups";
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

/** A held Loomwright step as the kernel records it: no display, no playbook. */
const step = (id: number, session: number, command = "meta-publish --paths-from /tmp/list"): Approval => ({
  ...question(id, session),
  ...heldStep(command),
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

const show = (group: ItemGroup): void => void fireEvent.click(screen.getByTestId(`lw-req-filter-${group}`));
const counts = (): (string | null)[] => ["todo", "drafts", "parked", "done", "notes"].map((g) => screen.getByTestId(`lw-req-filter-${g}`).textContent);
const facts = (over: Partial<RequirementFacts> = {}): RequirementFacts => ({ run_check: null, run_checked_in: null, status: "open", queued_in: null, note: false, lacks: [], built_by: null, draft: null, ...over });
const paths = (within_?: string): (string | null)[] =>
  within(within_ === undefined ? document.body : screen.getByTestId(within_))
    .queryAllByTestId("lw-req-file")
    .map((r) => r.getAttribute("data-path"));

describe("the Requirements list", () => {
  it("puts every file in one group, opens on To do, and lists the conversations", async () => {
    mount(kernel());
    await screen.findByTestId("lw-req-filter");
    expect(counts()).toEqual(["To do 2", "Drafts to decide 1", "Parked 0", "Done and abandoned 1", "Plans and notes 1"]);
    expect(screen.getByTestId("lw-req-filter-todo").getAttribute("aria-pressed")).toBe("true");
    expect(paths("lw-req-ready")).toEqual([`${R}/02-export.md`]);
    // In branch mode a run reads the published copy, so a draft requirement waits, and says so.
    expect(paths("lw-req-blocked")).toEqual([`${R}/04-search.md`]);
    expect(screen.getByTestId("lw-req-blocked").textContent).toContain("Not published yet, so a run can't take it. Discuss it to publish it.");
    show("done");
    expect(paths()).toEqual([`${R}/01-login.md`]);
    expect(screen.getByTestId("lw-req-status").textContent).toBe("1 listed under Done and abandoned");
    const threads = screen.getAllByTestId("lw-req-thread");
    expect(threads.map((t) => t.getAttribute("data-state"))).toEqual(["Your turn", "Closed"]);
    expect(within(threads[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/requirements?thread=1");
    expect(screen.getByTestId("lw-req-about").textContent).toContain("The files are read from loomwright-meta, fetched");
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

  it("opens filled in with a finding from How Loomwright is doing, and starts it only on the owner's press (D287)", async () => {
    writeDraft(findingDraft(5, "ask-3-1"), "Risk check is worth keeping.");
    const fake = kernel();
    mount(fake, { finding: "ask-3-1" });
    const box = within(await screen.findByTestId("lw-req-new")).getByRole("textbox") as HTMLTextAreaElement;
    expect(box.value).toBe("Risk check is worth keeping.");
    fireEvent.change(box, { target: { value: "Risk check is worth keeping. Say why." } });
    expect(fake.requests.filter((r) => r.req.method === "POST")).toEqual([]);
    fireEvent.click(screen.getByTestId("lw-req-start"));
    await waitFor(() => expect(fake.requests.filter((r) => r.req.method === "POST").map((r) => (r.req.body as { text: string }).text)).toEqual(["Risk check is worth keeping. Say why."]));
  });

  it("opens no form for a finding whose words are gone", async () => {
    mount(kernel(), { finding: "ask-9-9" });
    await screen.findByTestId("lw-req-new-open");
    expect(screen.queryByTestId("lw-req-new")).toBeNull();
  });

  it("Discuss refines the file it was opened from, without brainstorm when unticked", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", (req) => {
      fake.sent.push(req.body);
      return ok({ thread: 8, turn: 1, session: 51 });
    });
    mount(fake);
    await screen.findByTestId("lw-req-filter");
    const row = within(screen.getByTestId("lw-req-ready")).getByTestId("lw-req-file");
    fireEvent.click(within(row).getByRole("button", { name: "Discuss" }));
    const form = screen.getByTestId("lw-req-new");
    expect(form.textContent).toContain(".supervisor/requirements/02-export.md");
    fireEvent.click(screen.getByTestId("lw-req-brainstorm"));
    fireEvent.change(screen.getByTestId("lw-req-new-text"), { target: { value: "Add SSO" } });
    fireEvent.click(screen.getByTestId("lw-req-start"));
    await waitFor(() => expect(fake.sent).toEqual([{ text: "Add SSO", brainstorm: false, refines: ".supervisor/requirements/02-export.md" }]));
  });

  it("shows the kernel's refusal in words and starts nothing", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", () => refused(409, "killed", "The kill switch is on."));
    mount(fake);
    fireEvent.click(await screen.findByTestId("lw-req-new-open"));
    fireEvent.change(screen.getByTestId("lw-req-new-text"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("lw-req-start"));
    expect((await screen.findByTestId("lw-req-new-problem")).textContent).toMatch(/kill switch.* Nothing was started\.$/);
    expect(window.location.hash).toBe("");
  });

  it("outside branch mode a file in the checkout is ready to start", async () => {
    mount(kernel(view({ meta: null, drafts: [], requirements: [file(`${R}/01-login.md`, { place: "checkout", local: null })] })), {}, project([]));
    await screen.findByTestId("lw-req-filter");
    expect(paths("lw-req-ready")).toEqual([`${R}/01-login.md`]);
    expect(screen.queryByTestId("lw-req-blocked")).toBeNull();
    expect(screen.getByTestId("lw-req-about").textContent).toContain("The files are read from this checkout's .supervisor/requirements.");
  });

  it("a search counts its matches in every group and points to the groups that have them", async () => {
    mount(kernel(), {}, project([LOGIN_DONE]), "login");
    await screen.findByTestId("lw-req-filter");
    expect(counts()).toEqual(["To do 0", "Drafts to decide 0", "Parked 0", "Done and abandoned 1", "Plans and notes 0"]);
    expect(screen.getByTestId("lw-req-none").textContent).toBe('Nothing here matches "login". 1 under Done and abandoned');
    fireEvent.click(screen.getByRole("button", { name: "1 under Done and abandoned" }));
    expect(paths()).toEqual([`${R}/01-login.md`]);
  });

  it("says when there is nothing to do, and offers the drafts that wait", async () => {
    mount(kernel(view({ drafts: [], requirements: [file(`${R}/01-login.md`)] })));
    expect((await screen.findByTestId("lw-req-none")).textContent).toContain("Every requirement is done, abandoned or parked. 1 draft from earlier reviews still waits for a decision.");
    fireEvent.click(screen.getByRole("button", { name: "Look at the drafts" }));
    expect(paths()).toEqual([`${R}/proposed/03-tags.md`]);
    cleanup();
    mount(kernel(view({ requirements: [], drafts: [], proposed: [], plans: [], threads: [] })), {}, project([]));
    expect((await screen.findByTestId("lw-req-none")).textContent).toContain("This project has no requirement yet.");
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
    await screen.findByTestId("lw-req-filter");
    show("notes");
    fireEvent.click(screen.getByRole("button", { name: "Show Plan docs" }));
    const row = screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === PLAN) as HTMLElement;
    expect(within(row).getByTestId("lw-req-why").textContent).toBe("Plan · 5 of 7 items still to do");
    // A plan is read only here: never something to discuss into a change, and never counted as to do.
    expect(within(row).queryByRole("button", { name: "Discuss" })).toBeNull();
    expect(screen.getByTestId("lw-req-filter-todo").textContent).toBe("To do 6");
  });

  it("counts a plan doc drafted in the checkout and not yet published by its items' board states", async () => {
    const DRAFT = `${R}/_BACKLOG-2026-12-18-draft-plan.md`;
    const requirements = [file(`${R}/a.md`, {}), file(`${R}/b.md`, {})];
    const drafts = [file(DRAFT, { title: "A draft plan", place: "checkout", local: "only_here", plan_items: [{ path: `${R}/a.md`, checked: true }, { path: `${R}/b.md`, checked: false }] })];
    mount(kernel(view({ requirements, drafts })), {}, project([boardRow("a", "open"), boardRow("b", "done")]));
    await screen.findByTestId("lw-req-filter");
    show("notes");
    fireEvent.click(screen.getByRole("button", { name: "Show Plan docs" }));
    // The board is the authority for b (done though unchecked). D170 (owner, 2026-12-22): a, ticked in the plan while the
    // board reads it open, is done in this plan, never still to do (before: "Plan · 1 of 2 items still to do").
    expect(screen.getByTestId("lw-req-why").textContent).toBe("Plan · nothing left to do (2 items)");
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
    await waitFor(() => expect(screen.getByTestId("lw-req-state").textContent).toMatch(/^The requirement files can't be read: .* Only the items in Loomwright's list are shown\.$/));
    show("done");
    expect(paths()).toEqual(["01-login"]);
  });
});

// D192 on the shared list (D193): no group or count before both reads land; back on the tab, the earlier list with its counts.
describe("the list while it loads", () => {
  it("shows a skeleton and no count until the files and the run states are read, then the groups", async () => {
    for (const held of ["GET /loomwright/workspaces/:id/requirements", "GET /loomwright/workspaces/:id/lanes"] as const) {
      const fake = kernel();
      let answer: () => void = () => undefined;
      const wait = new Promise<void>((resolve) => (answer = resolve));
      const body = held.endsWith("requirements") ? view() : { workspace_id: 5, runs: [] };
      fake.route(held, async () => {
        await wait;
        return ok(body) as never;
      });
      mount(fake);
      const state = screen.getByTestId("lw-req-state");
      expect(state.querySelectorAll(".ld-bar[data-move]")).toHaveLength(4);
      await act(async () => new Promise((r) => setTimeout(r, 20)));
      expect(screen.queryByTestId("lw-req-filter")).toBeNull();
      await act(async () => answer());
      await screen.findByTestId("lw-req-filter");
      expect(screen.queryByTestId("lw-req-state")).toBeNull();
      cleanup();
    }
  });

  it("back on the tab: the earlier list and counts at once, said to be earlier; a failed new read keeps them", async () => {
    const fake = kernel();
    const tab = (on: boolean) => (
      <LastReadsProvider>
        <EarlierReading />
        {on ? <RequirementsTab api={fake.bridge} workspace={5} data={project([LOGIN_DONE])} reload={() => undefined} action={null} args={{}} pollMs={10_000} /> : null}
      </LastReadsProvider>
    );
    const { rerender } = render(tab(true));
    await screen.findByTestId("lw-req-filter");
    await waitFor(() => expect(screen.queryByTestId("loomwright-earlier-reading")).toBeNull());
    const before = counts();
    rerender(tab(false));
    fake.route("GET /loomwright/workspaces/:id/requirements", () => refused(503, "cockpit_unavailable", "no engine"));
    rerender(tab(true));
    expect(counts()).toEqual(before);
    expect(screen.queryByTestId("lw-req-state")).toBeNull();
    expect(screen.getByTestId("loomwright-earlier-reading").textContent).toContain("Reading again");
    await waitFor(() => expect(screen.getByTestId("loomwright-earlier-reading").textContent).toContain("The new read failed."));
    expect(counts()).toEqual(before);
  });
});

// D193: every item once, in its group, with its place and its reason.
describe("the groups", () => {
  const RUN = "automate-2026-12-20-120000";
  const LANES = { lane_run: 1, parent_run_id: RUN, coordinator_session: 3, agent: "lw-manager", settled: false, coordinator_tokens: 0, lane_tokens: 0, questions: [], read_error: null, not_cli_login: [], last_stop: null, fill: null, lanes: [{ lane: "L1", item: `${R}/a/one.md`, state: "running", pr: null, questions: 0, reason: null }] };
  const RUN_ROW = { kind: "run", origin: "checkout", run_id: RUN, title: "Billing", status: "running", pause_reason: null, source: null, parallel: 2, items: [{ item: `${R}/a/done.md`, checked: true }, { item: `${R}/a/one.md`, checked: false }, { item: `${R}/a/two.md`, checked: false }], checked: 1, first_at: null, last_at: null };
  const live = (body: RequirementsResponse): FakeBridge & { sent: unknown[] } => {
    const fake = kernel(body);
    fake.route("GET /loomwright/workspaces/:id/lanes", () => ok({ workspace_id: 5, runs: [LANES] }));
    fake.route("GET /automate/paused-runs", () => ok({ runs: [], unreadable: [] }));
    fake.route("GET /loomwright/workspaces/:id/automate-runs", () => ok({ workspace_id: 5, total: 1, offset: 0, limit: 10, runs: [RUN_ROW], meta: null, plans: [] }));
    return fake;
  };
  const only = (requirements: RequirementFile[], over: Partial<RequirementsResponse> = {}) => view({ requirements, plans: [], proposed: [], drafts: [], threads: [], ...over });

  it("shows an item in a run under that run, with its lane; the rest by folder, the fullest first", async () => {
    const body = only([
      file(`${R}/a/one.md`, { facts: facts({ queued_in: RUN, run_check: "open" }) }),
      file(`${R}/a/two.md`, { facts: facts({ queued_in: RUN, run_check: "open" }) }),
      file(`${R}/b/three.md`, { facts: facts() }),
      file(`${R}/c/four.md`, { facts: facts() }),
      file(`${R}/c/five.md`, { facts: facts() }),
      file(`${R}/c/six.md`, { facts: facts({ lacks: ["touches"] }) }),
    ]);
    mount(live(body), {}, project([]));
    const inRun = await screen.findByTestId("lw-req-in-run");
    expect(paths("lw-req-in-run")).toEqual([`${R}/a/one.md`, `${R}/a/two.md`]);
    expect(within(inRun).getAllByTestId("lw-req-why").map((w) => w.textContent)).toEqual(["Working in lane L1, no PR yet", "Next in the queue. It starts when a lane is free"]);
    expect(within(inRun).getByRole("link", { name: "See the run" }).getAttribute("href")).toBe(`#/loomwright/5/runs?run=${RUN}`);
    await waitFor(() => expect(inRun.textContent).toContain("Billing"));
    expect(screen.getAllByTestId("lw-req-folder").map((f) => f.getAttribute("data-folder"))).toEqual(["c", "b"]);
    expect(screen.getByTestId("lw-req-blocked").textContent).toContain("Doesn't say which files it changes, so the running run won't take it.");
    expect(counts()[0]).toBe("To do 6");
  });

  it("warns that an item looks already built, names the PR and how to confirm it, and never calls it done", async () => {
    mount(kernel(only([file(`${R}/a/41.md`, { facts: facts({ built_by: { number: 1258, title: "Fix it" } }) })])), {}, project([]));
    const row = await screen.findByTestId("lw-req-file");
    expect(row.getAttribute("data-built")).toBe("named");
    expect(within(row).getByTestId("lw-req-built").textContent).toBe("PR 1258 is merged and says it builds this, so a run may find nothing left to do. Check it Mark done");
    expect(within(row).getByText("Looks already built")).toBeTruthy();
    expect(paths("lw-req-ready")).toHaveLength(1);
    expect(counts()[3]).toBe("Done and abandoned 0");
  });

  it("Mark done asks first, names the PR, and says when it was marked but not published (D322)", async () => {
    const fake = kernel(only([file(`${R}/a/41.md`, { facts: facts({ built_by: { number: 1258, title: "Fix it" } }) })]));
    const sent: unknown[] = [];
    let answer: object = ok({ path: `${R}/a/41.md`, problem: "closed here, but not published: the push was rejected" });
    fake.route("POST /loomwright/workspaces/:id/requirements/mark-done", (req) => {
      sent.push(req.body);
      return answer as never;
    });
    mount(fake, {}, project([]));
    fireEvent.click(await screen.findByTestId("lw-req-mark-done"));
    const asked = screen.getByRole("dialog");
    expect(asked.textContent).toContain("PR 1258");
    expect(asked.textContent).toContain("pushes that note to GitHub");
    expect(asked.textContent).not.toMatch(/backlog|--/);
    expect(sent).toEqual([]);
    fireEvent.click(within(asked).getByRole("button", { name: "Mark done" }));
    expect((await screen.findByTestId("lw-req-mark-done-problem")).textContent).toBe(" Marked done here, but not published: the push was rejected");
    expect(sent).toEqual([{ path: `${R}/a/41.md`, pr: 1258 }]);
    answer = { ok: false, status: 409, body: { error: "run_live", message: "a run is working in this project; mark the item done when it has ended" } };
    fireEvent.click(screen.getByTestId("lw-req-mark-done"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Mark done" }));
    expect((await screen.findByTestId("lw-req-mark-done-failure")).textContent).toContain("a run is working in this project");
  });

  it("Mark done with several PRs has none chosen, and sends nothing until the owner picks one (D322)", async () => {
    const fake = fakeBridge();
    const sent: unknown[] = [];
    fake.route("POST /loomwright/workspaces/:id/requirements/mark-done", (req) => {
      sent.push(req.body);
      return ok({ path: "a/41.md", problem: null });
    });
    render(<MarkDone api={fake.bridge} workspace={3} file={file("a/41.md")} title="Fix it" prs={[1258, 1260]} pushes={false} onMarked={() => undefined} />);
    fireEvent.click(screen.getByTestId("lw-req-mark-done"));
    const asked = screen.getByRole("dialog");
    expect(asked.textContent).not.toContain("GitHub"); // nothing is pushed for a project with no requirements branch
    expect(within(asked).getAllByRole<HTMLInputElement>("radio").map((r) => r.checked)).toEqual([false, false]);
    fireEvent.click(within(asked).getByRole("button", { name: "Mark done" }));
    expect(within(asked).getByRole("alert").textContent).toBe("Pick the PR first.");
    expect(sent).toEqual([]);
    fireEvent.click(within(asked).getByRole("radio", { name: "PR 1260" }));
    fireEvent.click(within(asked).getByRole("button", { name: "Mark done" }));
    await waitFor(() => expect(sent).toEqual([{ path: "a/41.md", pr: 1260 }]));
  });

  it("lists a finished item as done though the board is older, and an abandoned one beside it", async () => {
    mount(kernel(only([file(`${R}/a/one.md`, { facts: facts({ run_check: "done", run_checked_in: RUN }) }), file(`${R}/a/two.md`)])), {}, project([boardRow("a/one", "open"), boardRow("a/two", "abandoned")]));
    await screen.findByTestId("lw-req-filter");
    expect(counts()[0]).toBe("To do 0");
    show("done");
    expect(screen.getAllByTestId("lw-req-file").map((r) => [r.getAttribute("data-path"), r.textContent])).toEqual([
      [`${R}/a/one.md`, expect.stringContaining("Done in a run since the item list was read")],
      [`${R}/a/two.md`, expect.stringContaining("Abandoned")],
    ]);
  });

  it("gives a parked item its reason, and drafts the requirement they came from", async () => {
    const from = { item: `${R}/a/one.md`, item_title: "Login by email", run: null, pr: 12, decision: "undecided" as const, findings: 1 };
    const body = only([file(`${R}/a/late.md`)], { proposed: [file(`${R}/proposed/x.md`, { title: "Dismissed finding: Retry the call", facts: facts({ draft: from }) }), file(`${R}/proposed/idea.md`)] });
    mount(kernel(body), {}, project([boardRow("a/late", "parked", { evidence: "## Status: parked (waits for the new API)" })]));
    await screen.findByTestId("lw-req-filter");
    show("parked");
    expect(screen.getByTestId("lw-req-why").textContent).toBe("waits for the new API");
    show("drafts");
    // The first group is open, the rest wait behind their own control.
    expect(paths()).toEqual([`${R}/proposed/x.md`]);
    expect(screen.getByTestId("lw-req-file").textContent).toContain("Retry the call");
    expect(screen.getByTestId("lw-req-why").textContent).toBe("The run that found this will ask you about it first");
    fireEvent.click(screen.getByRole("button", { name: "Show Ideas and proposals written by hand" }));
    expect(paths()).toHaveLength(2);
  });

  it("keeps an item the board lists with no file, and opens a PR only from its number and the saved repo", async () => {
    const opened: string[] = [];
    const fake = kernel(only([file(`${R}/three.md`), file(`${R}/four.md`)]));
    const api = { ...fake, bridge: { ...fake.bridge, openExternal: async (url: string) => (opened.push(url), true) } } as FakeBridge & { sent: unknown[] };
    const STALE = [{ run_file: ".supervisor/automate/automate-1-L2.md", item: "three", reason: "its item reads done" }];
    mount(api, {}, project([boardRow("gone", "open"), boardRow("three", "done", { pr: 12, pr_state: "MERGED", run: ".supervisor/automate/automate-1.md" }), boardRow("four", "done", { pr: "see #13" })], {}, STALE));
    expect((await screen.findByTestId("lw-req-blocked")).textContent).toContain("It is in Loomwright's item list, but its file wasn't found.");
    show("done");
    const [three, four] = screen.getAllByTestId("lw-req-file") as [HTMLElement, HTMLElement];
    fireEvent.click(within(three).getByRole("button", { name: "PR 12" }));
    expect(opened).toEqual(["https://github.com/owner/repo-5/pull/12"]);
    fireEvent.click(within(three).getByRole("button", { name: "Preview" }));
    expect(within(three).getByTestId("lw-req-evidence").textContent).toContain("Loomwright's item list says: done, #12 merged.");
    expect(within(three).getByRole("link", { name: "automate-1" }).getAttribute("href")).toBe("#/loomwright/5/runs?run=automate-1");
    expect(within(four).queryByRole("button", { name: /PR/ })).toBeNull();
    show("notes");
    expect(screen.queryAllByTestId("lw-req-file")).toEqual([]);
  });

  it("lists an item once when its checkout copy differs from the published one, and previews both copies", async () => {
    const asked: unknown[] = [];
    const fake = kernel(only([file(`${R}/one.md`, { local: "changed_here" })], { drafts: [file(`${R}/one.md`, { place: "checkout", local: "changed_here" })] }));
    fake.route("GET /loomwright/workspaces/:id/requirements/file", (req) => {
      asked.push(req.query);
      return ok({ workspace_id: 5, path: `${R}/one.md`, place: "meta", text: "# One" });
    });
    mount(fake, {}, project([boardRow("one", "open")]));
    const row = await screen.findByTestId("lw-req-file");
    expect(row.textContent).toContain("Changed here, not published");
    fireEvent.click(within(row).getByRole("button", { name: "Preview" }));
    fireEvent.click(within(row).getByRole("button", { name: "Published copy" }));
    await waitFor(() => expect(asked).toEqual([{ path: `${R}/one.md`, place: "checkout" }, { path: `${R}/one.md`, place: "meta" }]));
  });

  it("a long list shows one page, then more on request", async () => {
    const many = Array.from({ length: ITEMS_PAGE + 50 }, (_, i) => file(`${R}/x/${i}.md`));
    mount(kernel(only(many)), {}, project([]));
    await screen.findByTestId("lw-req-filter");
    expect(paths("lw-req-ready")).toHaveLength(ITEMS_PAGE);
    fireEvent.click(screen.getByTestId("lw-req-more"));
    expect(paths("lw-req-ready")).toHaveLength(ITEMS_PAGE + 50);
    expect(screen.queryByTestId("lw-req-more")).toBeNull();
  });

  it("with no usable board, still lists every item and says what that means", async () => {
    const unread = { loomwright: { plugin_version: "18.16.0" }, catch_up: { plugin_version: "18.16.0", from_version: null, pending: [], withheld: [], effects: "unread" }, reports: [] } as never;
    const cases: readonly [LoomwrightWorkspaceResponse, string][] = [
      [workspace(5, unread), "Studio hasn't checked Loomwright 18.16.0 yet, so it doesn't read its backlog report."],
      [workspace(5, { reports: [report("janitor")], bodies: {} }), "This Loomwright does not declare a backlog report."],
      [workspace(5, { reports: [report("backlog", { status: "failed", reason: "exit 1", has_result: false })], bodies: {} }), "No backlog result: backlog failed: exit 1."],
      [workspace(5, { bodies: { backlog: { totally: "else" } } }), "This backlog report's shape is not understood, so nothing is shown from it."],
    ];
    for (const [data, words] of cases) {
      mount(kernel(only([file(`${R}/one.md`)])), {}, data);
      expect((await screen.findByTestId("lw-req-band")).textContent, words).toContain(`${words} Each item stands on its own file and the run files`);
      expect(paths("lw-req-ready"), words).toEqual([`${R}/one.md`]);
      cleanup();
    }
  });

  it("reads the item list again from the band an old or failed board shows, and says why when it can't", async () => {
    const old = (over: Record<string, unknown>, stale = {}) => project([], { reports: [report("backlog", over)], stale_bodies: stale });
    const fake = kernel(only([file(`${R}/one.md`)]));
    fake.route("POST /loomwright/workspaces/:id/refresh", (req) => {
      fake.sent.push(req.body);
      return refused(409, "killed", "The kill switch is on.");
    });
    mount(fake, {}, old({ stale: true, status: "failed", age_seconds: 3600 }, { backlog: true }));
    expect((await screen.findByTestId("lw-req-band")).textContent).toContain("This is an earlier item list: the last refresh failed 1 h ago");
    fireEvent.click(screen.getByTestId("lw-req-read-again"));
    await waitFor(() => expect(screen.getByTestId("lw-req-band").textContent).toContain("Nothing was read."));
    expect(fake.sent).toEqual([{ reports: ["backlog"] }]);
    cleanup();
    mount(fake, {}, old({ age_seconds: 26 * 3600 }));
    expect((await screen.findByTestId("lw-req-band")).textContent).toContain("Item states were read");
    cleanup();
    mount(fake, {}, old({ age_seconds: 600 }));
    await screen.findByTestId("lw-req-filter");
    expect(screen.queryByTestId("lw-req-band")).toBeNull();
  });

  it("a link opens the group or the folder it names", async () => {
    mount(kernel(only([file(`${R}/a/one.md`)], { proposed: [file(`${R}/proposed/x.md`)] })), { show: "drafts" }, project([]));
    await screen.findByTestId("lw-req-filter");
    expect(paths()).toEqual([`${R}/proposed/x.md`]);
    cleanup();
    mount(kernel(only([file(`${R}/a/one.md`)])), { folder: "a" }, project([]));
    expect((await screen.findByTestId("lw-req-folder")).getAttribute("data-folder")).toBe("a");
  });
});

describe("drafts into requirements (D195)", () => {
  const P = `${R}/proposed`;
  const from = (decision: string) => facts({ status: "proposed", draft: { item: `${R}/a/one.md`, item_title: "Login by email", run: null, pr: 12, decision, findings: 1 } });
  const drafts = [
    file(`${P}/a--dismissed-1.md`, { title: "A lost session", facts: from("follow-up") }),
    file(`${P}/a--dismissed-2.md`, { title: "A slow query", facts: from("follow-up") }),
    file(`${P}/a--dismissed-3.md`, { title: "Asked by its run", facts: from("undecided (fix-now unconfirmed)") }),
    file(`${P}/a--dismissed-4.md`, { title: "Sent before", facts: from("follow-up") }),
    file(`${P}/idea.md`, { title: "An idea", facts: facts({ status: "proposed" }) }),
  ];
  const list = (over: Partial<RequirementsResponse> = {}) => view({ requirements: [], plans: [], proposed: drafts, drafts: [], threads: [summary(7, { title: "Earlier drafts", draft_paths: [`${P}/a--dismissed-4.md`] })], ...over });

  it("ticks drafts by group, leaves out what its run asks about or a conversation holds, and sends exactly the ticked ones", async () => {
    const fake = kernel(list());
    let refuse = true;
    fake.route("POST /loomwright/workspaces/:id/requirements/threads", (req) => {
      fake.sent.push(req.body);
      return refuse ? refused(400, "invalid_input", "the draft is no longer there") : ok({ thread: 9, turn: 1 });
    });
    mount(fake, { show: "drafts" }, project([]));
    await screen.findByTestId("lw-req-filter");
    const row = (n: string): HTMLElement => screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === `${P}/a--dismissed-${n}.md`) as HTMLElement;
    expect(within(row("3")).queryByTestId("lw-req-tick")).toBeNull();
    expect(row("3").textContent).toContain("The run that found this will ask you about it first");
    expect(within(row("4")).getByTestId("lw-req-sent").textContent).toBe("Already with the product owner: Earlier drafts");
    expect(within(row("4")).getByRole("link").getAttribute("href")).toContain("?thread=7");
    expect(screen.queryByTestId("lw-req-drafts-dock")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Every draft from Login by email" }));
    expect(screen.getByTestId("lw-req-drafts-count").textContent).toBe("2 drafts ticked");
    expect(screen.getByTestId("lw-req-drafts-send").textContent).toContain("Turn into requirements");
    // The ticks on To do are its own.
    show("todo");
    expect(screen.queryByTestId("lw-req-dock")).toBeNull();
    show("drafts");
    fireEvent.click(screen.getByTestId("lw-req-drafts-send"));
    expect((await screen.findByTestId("lw-req-drafts-problem")).textContent).toContain("the draft is no longer there");
    refuse = false;
    fireEvent.click(screen.getByTestId("lw-req-drafts-send"));
    await waitFor(() => expect(window.location.hash).toContain("?thread=9"));
    expect(fake.sent.at(-1)).toEqual({ text: "Turn these 2 drafts into requirements. Check first whether each problem still exists.", brainstorm: false, drafts: [`${P}/a--dismissed-1.md`, `${P}/a--dismissed-2.md`] });
    expect(screen.queryByTestId("lw-req-drafts-dock")).toBeNull();
  });

  it("one conversation takes a bounded number, said before the press", async () => {
    mount(kernel(list({ proposed: Array.from({ length: 41 }, (_, i) => file(`${P}/idea-${i}.md`, { facts: facts({ status: "proposed" }) })) })), { show: "drafts" }, project([]));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Every draft Ideas and proposals written by hand" }));
    expect(screen.getByTestId("lw-req-drafts-dock").textContent).toContain("One conversation takes at most 40. Untick 1 and send them after.");
    expect((screen.getByTestId("lw-req-drafts-send") as HTMLButtonElement).disabled).toBe(true);
  });

  const draft = (n: number, over: Partial<RequirementThreadDraft> = {}): RequirementThreadDraft => ({ path: `${P}/${n}.md`, title: `Draft ${n}`, state: "open", became: null, problem: null, ...over });
  function convo(list_: readonly RequirementThreadDraft[], over: Partial<RequirementThreadResponse["thread"]> = {}) {
    const fake = kernel();
    fake.route("GET /loomwright/requirement-threads/:id", () => ok(threadBody({ drafts: list_, closing_drafts: false, live_session: null, last_turn: "done", turns_list: [turn(1)], ...over })));
    fake.route("POST /loomwright/requirement-threads/:id/close-drafts", (req) => {
      fake.sent.push(req.body);
      return refused(409, "drafts_changed", "look at the list again");
    });
    return fake;
  }

  it("closes the drafts a published requirement names, and only those, saying what stays", async () => {
    const fake = convo([draft(1, { became: `${R}/new.md` }), draft(2, { state: "unpublished", became: `${R}/new.md`, problem: "closed here, but not published: the push was rejected" }), draft(3), draft(4, { state: "closed", became: `${R}/new.md` })]);
    mount(fake, { thread: "1" });
    const section = await screen.findByTestId("lw-req-thread-drafts");
    const rows = within(section).getAllByTestId("lw-req-thread-draft").map((r) => r.textContent);
    expect(rows).toEqual(["Draft 1Covered by new.mdTo close", "Draft 2Became new.mdClosed here, but not published: the push was rejectedNot published", "Draft 3Still a draft", "Draft 4Became new.mdClosed"]);
    expect(section.textContent).toContain("The other one stays a draft.");
    const press = screen.getByTestId("lw-req-close-drafts");
    expect(press.textContent).toContain("Close 2 drafts");
    fireEvent.click(press);
    expect((await screen.findByTestId("lw-req-close-drafts-problem")).textContent).toContain("look at the list again");
    expect(fake.sent).toEqual([{ drafts: [{ path: `${P}/1.md`, became: `${R}/new.md` }, { path: `${P}/2.md`, became: `${R}/new.md` }] }]);
  });

  it("offers no close while the product owner works, while closing, or before a requirement is published", async () => {
    mount(convo([draft(1, { became: `${R}/new.md` })], { live_session: { id: 42, status: "running" } }), { thread: "1" });
    expect(((await screen.findByTestId("lw-req-close-drafts")) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    mount(convo([draft(1, { became: `${R}/new.md` })], { closing_drafts: true }), { thread: "1" });
    expect((await screen.findByTestId("lw-req-thread-drafts")).textContent).toContain("Closing the drafts, one at a time…");
    cleanup();
    mount(convo([draft(1)]), { thread: "1" });
    expect((await screen.findByTestId("lw-req-thread-drafts")).textContent).toContain("once a published requirement names it");
    expect(screen.queryByTestId("lw-req-close-drafts")).toBeNull();
    cleanup();
    mount(convo([draft(1, { title: "Dismissed finding: a lost tag", state: "unpublished", became: `${R}/new.md`, problem: null })]), { thread: "1" });
    expect((await screen.findByTestId("lw-req-close-drafts")).textContent).toContain("Publish again");
    expect(screen.getByTestId("lw-req-thread-draft").textContent).toContain("a lost tag");
    expect(screen.getByTestId("lw-req-thread-draft").textContent).not.toContain("Dismissed finding");
  });

  it("a draft that became a requirement does not read as abandoned", async () => {
    mount(kernel(list({ proposed: [] })), { show: "done" }, project([boardRow("proposed/x", "abandoned", { evidence: "## Status: done_with_escalation \u2014 ABANDONED (Became .supervisor/requirements/new.md)" })]));
    const row = await screen.findByTestId("lw-req-file");
    expect(row.textContent).toContain("Became new.md");
    expect(row.textContent).toContain("Now a requirement");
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
    expect(screen.getByTestId("lw-req-bar-working").textContent).toBe("Working");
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

  it("Enter sends once and Shift+Enter doesn't; the box stays open for the next words meanwhile", async () => {
    const fake = convo(threadBody({ turns_list: [turn(1)], live_session: null, last_turn: "done" }));
    let answer: (r: ReturnType<typeof ok>) => void = () => undefined;
    fake.route("POST /loomwright/requirement-threads/:id/turns", () => new Promise((r) => (answer = r)));
    mount(fake, { thread: "1" });
    const box = (await screen.findByTestId("lw-req-reply-text")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Owners only." } });
    expect(fireEvent.keyDown(box, { key: "Enter", shiftKey: true })).toBe(true);
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(fake.requestsTo("POST /loomwright/requirement-threads/:id/turns")).toHaveLength(0);
    act(() => {
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.keyDown(box, { key: "Enter" });
    });
    fireEvent.change(box, { target: { value: "And one more thing." } });
    await act(async () => answer(ok({ thread: 1, turn: 2, session: 43 })));
    expect(fake.requestsTo("POST /loomwright/requirement-threads/:id/turns").map((r) => r.req.body)).toEqual([{ text: "Owners only." }]);
    expect(box.value).toBe("And one more thing.");
  });

  it("while a turn runs, Enter keeps the words and says when they can go; Stop ends the turn, once", async () => {
    const fake = convo(threadBody({ turns_list: [turn(1), turn(2, { status: "running", reply: null, ended_at: null })] }));
    fake.route("POST /sessions/:id/stop", () => ok({ id: 41, status: "stopped", reason: "owner_stop" }));
    mount(fake, { thread: "1" });
    const box = (await screen.findByTestId("lw-req-reply-text")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Next" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("Next");
    expect(screen.getByText("You can send this when the answer is there.")).toBeTruthy();
    expect(fake.requestsTo("POST /loomwright/requirement-threads/:id/turns")).toHaveLength(0);
    const stop = screen.getByTestId("lw-req-stop");
    await act(async () => {
      fireEvent.click(stop);
      fireEvent.click(stop);
    });
    expect(fake.requestsTo("POST /sessions/:id/stop")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
  });

  /** A held publish of session 41 on an ended turn; Allow starts the next turn only at the second read after it, as the kernel does. */
  function heldConvo(over: { readonly deny?: boolean } = {}) {
    let decided = false;
    let readsAfter = 0;
    const fake = kernel(view());
    fake.route("GET /approvals", () => ok({ approvals: decided ? [] : [step(395, 41)] }));
    fake.route("GET /loomwright/requirement-threads/:id", () => {
      if (decided) readsAfter += 1;
      const running = over.deny !== true && readsAfter >= 2;
      return ok(threadBody(running ? { turns_list: [turn(1), turn(2, { status: "running", reply: null, ended_at: null })] } : { turns_list: [turn(1)], live_session: null, last_turn: "done" }));
    });
    const decide = () => {
      decided = true;
      return ok({ approval: { ...step(395, 41), status: over.deny === true ? "denied" : "approved" } });
    };
    fake.route("POST /approvals/:id/approve", decide);
    fake.route("POST /approvals/:id/deny", decide);
    return { fake, decideElsewhere: decide };
  }
  const mountConvo = (fake: FakeBridge) => render(<RequirementsTab api={fake.bridge} workspace={5} data={project([])} reload={() => undefined} action={null} args={{ thread: "1" }} pollMs={20} />);

  it("an allowed card leaves at once, and the step it started shows without the 15 s wait", async () => {
    const { fake } = heldConvo();
    mountConvo(fake);
    fireEvent.click(await screen.findByRole("button", { name: "Allow once" }));
    await waitFor(() => expect(screen.queryByTestId("lw-req-cards")).toBeNull());
    expect((await screen.findByTestId("lw-req-working")).textContent).toBe("The product owner is working on it.");
    expect(fake.requestsTo("POST /approvals/:id/approve")).toHaveLength(1);
  });

  it("a denied card leaves at once, and the conversation is read again", async () => {
    const { fake } = heldConvo({ deny: true });
    mountConvo(fake);
    const deny = await screen.findByRole("button", { name: "Deny" });
    const before = fake.requestsTo("GET /loomwright/requirement-threads/:id").length;
    fireEvent.click(deny);
    await waitFor(() => expect(screen.queryByTestId("lw-req-cards")).toBeNull());
    await waitFor(() => expect(fake.requestsTo("GET /loomwright/requirement-threads/:id").length).toBeGreaterThan(before));
  });

  it("a card answered on another screen leaves here too", async () => {
    const { fake, decideElsewhere } = heldConvo();
    mountConvo(fake);
    await screen.findByRole("button", { name: "Allow once" });
    decideElsewhere();
    act(() => liveStoreFor(fake.bridge).refetch("approvals"));
    await waitFor(() => expect(screen.queryByTestId("lw-req-cards")).toBeNull());
    expect(await screen.findByTestId("lw-req-working")).toBeTruthy();
  });

  it("a second answer to a card says what became of it, in place of its buttons, and sends no more", async () => {
    const fake = convo(threadBody({ turns_list: [turn(1)], live_session: null, last_turn: "done" }), [step(395, 41)]);
    fake.route("POST /approvals/:id/approve", () => ({ ok: false, status: 409, body: { error: "approval_not_pending", status: "approved" } }));
    mount(fake, { thread: "1" });
    const allow = await screen.findByRole("button", { name: "Allow once" });
    allow.focus();
    fireEvent.click(allow);
    const line = await screen.findByTestId("card-settled");
    expect(line.textContent).toBe("Already approved.");
    expect(document.activeElement).toBe(line);
    const cards = screen.getByTestId("lw-req-cards");
    expect(cards.textContent).not.toMatch(/nothing was changed|Waiting on you/i);
    expect(within(cards).queryByRole("button", { name: /Allow|Deny|Always/ })).toBeNull();
    fireEvent.keyDown(line, { key: "a" });
    expect(fake.requestsTo("POST /approvals/:id/approve")).toHaveLength(1);
  });

  it("a held step says once, in plain words, what it does and that it leaves this Mac", async () => {
    mount(convo(threadBody({ turns_list: [turn(1)], live_session: null }), [step(395, 41, "backlog-stamp .supervisor/requirements/41-retry.md done --pr https://github.com/owner/notes/pull/1258 --confirm")]), { thread: "1" });
    const card = await screen.findByTestId("lw-req-cards");
    expect(within(card).getAllByText(/Mark requirement 41 as done with PR 1258, and publish that to the shared requirements branch/)).toHaveLength(1);
    expect(card.textContent).toContain("it sends data off this Mac");
    expect(card.textContent).not.toContain("loomwright_step");
    expect(within(card).queryByRole("button", { name: "Always" })).toBeNull();
  });

  describe("a suggested reply (D272)", () => {
    const ANSWER = "Done: it is built.\nNot done: one test\nYour decision: what to do with requirement 41.\n- **Mark it done** (my recommendation): it stops showing as open work.\n- **Write a small follow-up** for the missing test.\n- **Leave it as it is.**\n\n## Details\nx";
    const answered = (reply = ANSWER, over: Partial<RequirementThreadResponse["thread"]> = {}) => threadBody({ turns_list: [turn(1, { reply })], live_session: null, last_turn: "done", ...over });
    const open = async (body: RequirementThreadResponse): Promise<{ fake: ReturnType<typeof convo>; box: HTMLTextAreaElement }> => {
      const fake = convo(body);
      fake.route("POST /loomwright/requirement-threads/:id/turns", (req) => {
        fake.sent.push(req.body);
        return ok({ thread: 1, turn: 2, session: 43 });
      });
      mount(fake, { thread: "1" });
      return { fake, box: (await screen.findByTestId("lw-req-reply-text")) as HTMLTextAreaElement };
    };
    const others = (): (string | null)[] => screen.queryAllByTestId("suggested-others").flatMap((g) => within(g).getAllByRole("button").map((b) => b.textContent));
    /** Presses Tab; true when the browser would move the focus. */
    const tab = (box: HTMLElement, init: object = {}): boolean => fireEvent.keyDown(box, { key: "Tab", ...init });

    it("shows the recommended choice in grey, and Tab only fills it in; Send sends it", async () => {
      const { fake, box } = await open(answered());
      expect(box.value).toBe("");
      expect(box.placeholder).toBe("Mark it done.");
      expect(document.getElementById(box.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Suggested reply: Mark it done. Press Tab to put it in the box, or Escape to leave it and move on. Nothing is sent until you press Send.");
      expect(others()).toEqual(["Write a small follow-up", "Leave it as it is"]);
      expect(tab(box)).toBe(false);
      expect(box.value).toBe("Mark it done.");
      expect(others()).toEqual([]);
      expect(fake.sent).toEqual([]);
      expect(tab(box)).toBe(true);
      fireEvent.click(screen.getByTestId("lw-req-send"));
      await waitFor(() => expect(box.value).toBe(""));
      expect(fake.sent).toEqual([{ text: "Mark it done." }]);
      // The old answer is still the newest one read: its choices don't come back.
      expect(box.placeholder).toBe("Answer, push back, or ask for a change.");
      expect(others()).toEqual([]);
    });

    it("another choice's button fills the box and takes the caret there", async () => {
      const { fake, box } = await open(answered());
      fireEvent.click(screen.getByRole("button", { name: "Leave it as it is" }));
      expect(box.value).toBe("Leave it as it is.");
      expect(document.activeElement).toBe(box);
      expect(fake.sent).toEqual([]);
    });

    it("never traps the keyboard: Shift+Tab moves, and after Escape so does Tab, with the choice still a button", async () => {
      const { box } = await open(answered());
      expect(tab(box, { shiftKey: true })).toBe(true);
      expect(fireEvent.keyDown(box, { key: "Escape" })).toBe(false);
      expect(box.placeholder).toBe("Answer, push back, or ask for a change.");
      expect(box.getAttribute("aria-describedby")).toBeNull();
      expect(others()).toEqual(["Mark it done", "Write a small follow-up", "Leave it as it is"]);
      expect(tab(box)).toBe(true);
      expect(box.value).toBe("");
      expect(fireEvent.keyDown(box, { key: "Escape" })).toBe(true);
    });

    it("steps aside for the owner's own words, and Tab moves on from them", async () => {
      const { box } = await open(answered());
      fireEvent.change(box, { target: { value: "First check requirement 26 too" } });
      expect(others()).toEqual([]);
      expect(screen.queryByTestId("suggested-use")).toBeNull();
      expect(tab(box)).toBe(true);
      expect(box.value).toBe("First check requirement 26 too");
    });

    it("shows buttons only when nothing is recommended, and Tab moves on", async () => {
      const { box } = await open(answered(ANSWER.replace(" (my recommendation)", "")));
      expect(others()).toEqual(["Mark it done", "Write a small follow-up", "Leave it as it is"]);
      expect(tab(box)).toBe(true);
      expect(box.value).toBe("");
    });

    it.each([
      ["the answer offers no clear choice", answered("Done: x\nYour decision: none")],
      ["a turn runs", threadBody({ turns_list: [turn(1, { reply: ANSWER }), turn(2, { status: "running", reply: null, ended_at: null })] })],
      ["the newest turn has no answer", answered(ANSWER, { turns_list: [turn(1, { reply: ANSWER }), turn(2, { status: "failed", reply: null })], last_turn: "failed" })],
    ])("suggests nothing when %s", async (_, body) => {
      const { box } = await open(body);
      expect(others()).toEqual([]);
      expect(tab(box)).toBe(true);
      expect(box.value).toBe("");
    });
  });

  describe("closing and reopening", () => {
    /** A chat whose state is the kernel's: the two routes change it, unless `refused`. */
    function chat(status: "open" | "closed", refused = false) {
      let now = status;
      const pressed: string[] = [];
      const fake = convo(threadBody());
      fake.route("GET /loomwright/requirement-threads/:id", () => ok(threadBody({ status: now, turns_list: [turn(1)], live_session: null, last_turn: "done" })));
      for (const [word, to] of [["close", "closed"], ["reopen", "open"]] as const) {
        fake.route(`POST /loomwright/requirement-threads/:id/${word}`, () => {
          pressed.push(word);
          if (refused) return { ok: false, status: 409, body: { error: "turn_running", message: "Not now" } };
          now = to;
          return ok({ thread: 1, status: to });
        });
      }
      mount(fake, { thread: "1" });
      return pressed;
    }

    it("one press closes it, and Reopen lets it go on, with the keyboard still on the button", async () => {
      const pressed = chat("open");
      const close = await screen.findByRole("button", { name: "Close chat" });
      expect(within(screen.getByTestId("lw-req-bar")).getByRole("link", { name: "Requirements" })).toBeTruthy();
      expect(screen.getAllByRole("button", { name: /close/i })).toEqual([close]);
      expect(screen.queryByTestId("lw-req-bar-working")).toBeNull();
      close.focus();
      fireEvent.click(close);
      const reopen = await screen.findByRole("button", { name: "Reopen" });
      expect(document.activeElement).toBe(reopen);
      expect(screen.getByTestId("lw-req-bar").textContent).toContain("Closed");
      expect(screen.getByTestId("lw-req-closed").textContent).toBe("This chat is closed. Reopen it to go on.");
      expect(screen.queryByTestId("lw-req-reply-text")).toBeNull();
      expect(screen.queryByRole("button", { name: "Close chat" })).toBeNull();
      fireEvent.click(reopen);
      expect(await screen.findByTestId("lw-req-reply-text")).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close chat" }));
      expect(screen.queryByTestId("lw-req-closed")).toBeNull();
      expect(pressed).toEqual(["close", "reopen"]);
    });

    it.each([["open", "Close chat", "nothing was closed"], ["closed", "Reopen", "the chat is still closed"]] as const)("when a press on the %s chat fails, it says so and nothing changes", async (status, name, words) => {
      chat(status, true);
      fireEvent.click(await screen.findByRole("button", { name }));
      expect(await within(screen.getByTestId("lw-req-bar")).findByText(new RegExp(words, "i"))).toBeTruthy();
      expect(screen.getByRole("button", { name })).toBeTruthy();
    });
  });

  it("an unreadable thread id falls back to the list", async () => {
    mount(kernel(), { thread: "1; drop" });
    expect(await screen.findByTestId("lw-req-filter")).toBeTruthy();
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
    // D266: a turn that ended without words.
    expect(turnEndWords(turn(1, { status: "failed", outcome: "no reply came: the session ended without saying anything" }))).toBe("It stopped with a problem: no reply came: the session ended without saying anything.");
    // D312: never a code, and never a session's bare status.
    expect(turnEndWords(turn(1, { status: "failed", outcome: "session_not_started: kill_switch: the kill switch is engaged" }))).toBe("It stopped with a problem: the kill switch is engaged.");
    expect(turnEndWords(turn(1, { status: "failed", outcome: "the session ended failed" }))).toBe("It stopped with a problem.");
    expect(turnEndWords(turn(1, { status: "failed", outcome: "session_error" }))).toBe("It stopped with a problem.");
    expect(turnEndWords(turn(1, { status: "stopped" }))).toBe("Stopped before it answered.");
    expect(turnEndWords(turn(1))).toBeNull();
  });

  it("picks the pending cards of the given sessions only", () => {
    const decided = { ...question(3, 41), status: "approved" } as Approval;
    expect(threadApprovals([question(1, 41), question(2, 7), decided], [41]).map((a) => a.id)).toEqual([1]);
    expect([...waitingSessions([question(1, 41), question(2, null)])]).toEqual([41]);
  });
});
