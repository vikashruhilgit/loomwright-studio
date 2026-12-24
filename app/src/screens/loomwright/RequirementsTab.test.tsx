// @vitest-environment jsdom
// D135: the Requirements tab. It lists the project's requirement files with the /backlog board's word on each, the
// drafts not yet published and the proposed items; New requirement and Discuss start a /product-owner conversation
// through the one route; a conversation shows the owner's messages, the product-owner's replies as rendered markdown,
// the questions and held steps its own sessions wait on (the chat's cards, a publish card included), the files it
// wrote with Draft or Published, and a reply box. Untrusted text is text: no link, no HTML, from any of it.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Approval, RequirementFile, RequirementThreadResponse, RequirementThreadSummary, RequirementTurn, RequirementsResponse } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { RequirementsTab, localWords, planWords, threadState, waitingSessions } from "./RequirementsTab";
import { threadApprovals, turnEndWords } from "./RequirementThread";
import { AT, refused, workspace } from "./test-fixtures";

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
  board: { state: "open", evidence: "", pr: null, pr_state: null },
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
    requirements: [file(".supervisor/requirements/01-login.md", { title: "Login by email", board: { state: "done", evidence: "PR merged", pr: 12, pr_state: "MERGED" } }), file(".supervisor/requirements/02-export.md", { title: "CSV export", board: null })],
    plans: [file(".supervisor/requirements/PLAN.md", { title: "Plan", board: null })],
    proposed: [file(".supervisor/requirements/proposed/03-tags.md", { title: "Tags", board: null })],
    drafts: [file(".supervisor/requirements/04-search.md", { title: "Search", place: "checkout", local: "only_here", board: null })],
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

const mount = (fake: FakeBridge, args: Record<string, string> = {}) =>
  render(<RequirementsTab api={fake.bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={args} pollMs={10_000} query="" />);

describe("the Requirements list", () => {
  it("lists requirements with the board's word, drafts not published, proposed and plans apart, and conversations", async () => {
    mount(kernel());
    expect((await screen.findByTestId("lw-req-summary")).textContent).toBe("2 requirements · 1 not published · 1 proposed");
    const rows = screen.getAllByTestId("lw-req-file").map((r) => [r.getAttribute("data-path"), r.querySelector(".lw-req-file-state")?.textContent]);
    expect(rows).toEqual([
      [".supervisor/requirements/04-search.md", "Not on the boardNot published"],
      [".supervisor/requirements/01-login.md", "done #12 merged"],
      [".supervisor/requirements/02-export.md", "Not on the board"],
      [".supervisor/requirements/proposed/03-tags.md", "Not on the board"],
      [".supervisor/requirements/PLAN.md", "Not on the board"],
    ]);
    const threads = screen.getAllByTestId("lw-req-thread");
    expect(threads.map((t) => t.getAttribute("data-state"))).toEqual(["Your turn", "Closed"]);
    expect(within(threads[0] as HTMLElement).getByRole("link").getAttribute("href")).toBe("#/loomwright/5/requirements?thread=1");
    expect(screen.getByText(/Read from loomwright-meta/).textContent).toMatch(/States are the \/backlog board's \(read at \d\d:\d\d, .+\)\.$/);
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
    const login = (await screen.findAllByTestId("lw-req-file"))[1] as HTMLElement;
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
    render(<RequirementsTab api={kernel().bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} query="login" />);
    await screen.findByTestId("lw-req-summary");
    expect(screen.getAllByTestId("lw-req-file").map((r) => r.getAttribute("data-path"))).toEqual([".supervisor/requirements/01-login.md"]);
  });

  // The live case (workspace 3, 2026-12-19): searching the routing A/B plan doc's path matched only the plan, and the
  // Requirements list said "loomwright-meta has no requirement files yet" under "485 requirements". A search that leaves
  // a list empty says so; the true empty state stays for a list that really is empty.
  it("says nothing matches when a search leaves a list empty, and keeps the true empty state", async () => {
    const R = ".supervisor/requirements";
    const PLAN = `${R}/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md`;
    const body = view({ plans: [file(PLAN, { title: "Backlog: routed write seats", board: null, plan_items: [] })], proposed: [] });
    render(<RequirementsTab api={kernel(body).bridge} workspace={5} data={workspace(5)} reload={() => undefined} action={null} args={{}} pollMs={10_000} query={PLAN} />);
    await screen.findByTestId("lw-req-summary");
    expect(within(screen.getByRole("region", { name: "Requirements" })).getByText("No requirement matches this search.")).toBeTruthy();
    expect(screen.queryByText(/has no requirement files yet/)).toBeNull();
    // Proposed is truly empty here, so it keeps its own words.
    expect(within(screen.getByRole("region", { name: "Proposed" })).getByText("No proposed items.")).toBeTruthy();
    cleanup();
    mount(kernel(view({ requirements: [] })));
    expect(await screen.findByText("loomwright-meta has no requirement files yet.")).toBeTruthy();
  });

  // The same plan doc's row said "Not on the board": the board tracks items, never a plan doc. Its row counts its
  // checklist items by their board states instead, with the Automate runs tab's planView (2 checked and done, 5 open).
  it("counts a plan doc by its items' board states, not as off the board (routing A/B plan doc)", async () => {
    const R = ".supervisor/requirements";
    const ids = ["203000-a", "073000-b", "090001-c", "090002-d", "203001-e", "090003-f", "090004-g"].map((n) => `${R}/2026-12-06-${n}.md`);
    const items = ids.map((path, i) => ({ path, checked: i < 2 }));
    const requirements = ids.map((path, i) => file(path, { board: { state: i < 2 ? "done" : "open", evidence: "", pr: null, pr_state: null } }));
    const PLAN = `${R}/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md`;
    mount(kernel(view({ requirements, plans: [file(PLAN, { title: "Backlog: routed write seats", board: null, plan_items: items })] })));
    await screen.findByTestId("lw-req-summary");
    const row = screen.getAllByTestId("lw-req-file").find((r) => r.getAttribute("data-path") === PLAN) as HTMLElement;
    expect(within(row).getByTestId("lw-req-plan-count").textContent).toBe("Plan · 5 of 7 items still to do");
    expect(within(row).queryByText("Not on the board")).toBeNull();
  });

  it("counts a plan doc drafted in the checkout and not yet published by its items' board states", async () => {
    const R = ".supervisor/requirements";
    const DRAFT = `${R}/_BACKLOG-2026-12-18-draft-plan.md`;
    const requirements = [file(`${R}/a.md`, { board: { state: "open", evidence: "", pr: null, pr_state: null } }), file(`${R}/b.md`, { board: { state: "done", evidence: "", pr: null, pr_state: null } })];
    const drafts = [file(DRAFT, { title: "A draft plan", place: "checkout", local: "only_here", board: null, plan_items: [{ path: `${R}/a.md`, checked: true }, { path: `${R}/b.md`, checked: false }] })];
    mount(kernel(view({ requirements, drafts })));
    const section = await screen.findByRole("region", { name: "Not published" });
    // The board is the authority for b (done though unchecked). D170 (owner, 2026-12-22): a, ticked in the plan while the
    // board reads it open, is done in this plan, never still to do (before: "Plan · 1 of 2 items still to do").
    expect(within(section).getByTestId("lw-req-plan-count").textContent).toBe("Plan · nothing left to do (2 items)");
  });

  it("says a plan doc's items are all settled, or that it has none", () => {
    const states = new Map([["a/01", "done"]]);
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { board: null, plan_items: [{ path: ".supervisor/requirements/a/01.md", checked: true }] }), states)).toBe("Plan · nothing left to do (1 item)");
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { board: null, plan_items: [] }), states)).toBe("Plan · no checklist items");
    // D186: the board still says open for all three; a run finished one and holds the other two.
    const at = (n: string): string => `.supervisor/requirements/g/${n}.md`;
    const openBoard = new Map(["1", "2", "3"].map((n) => [`g/${n}`, "open"]));
    const inRun = (n: string) => ({ path: at(n), checked: false, run_check: "open" as const, status: "open" as const, queued_in: "automate-1" });
    const live = [{ path: at("1"), checked: false, run_check: "done" as const, status: "done" as const, queued_in: null }, inRun("2"), inRun("3")];
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { board: null, plan_items: live }), openBoard)).toBe("Plan · 2 of 3 items in a running run");
    expect(planWords(file(".supervisor/requirements/_BACKLOG.md", { board: null, plan_items: [{ path: at("1"), checked: false }, inRun("2")] }), openBoard)).toBe("Plan · 1 of 2 items still to do · 1 in a running run");
    expect(planWords(file(".supervisor/requirements/01-a.md"), states)).toBeNull();
  });

  it("says why the list can't be read", async () => {
    const fake = kernel();
    fake.route("GET /loomwright/workspaces/:id/requirements", () => refused(503, "cockpit_unavailable", "no engine"));
    mount(fake);
    await waitFor(() => expect(screen.getByTestId("lw-req-state").textContent).toMatch(/^The requirements can't be read: /));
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
