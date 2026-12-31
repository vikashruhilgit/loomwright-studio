// @vitest-environment jsdom
// The approved setup (D317): what the page reads and when, what it folds, what it says can't be approved, that only its own
// button approves and with exactly what was read, and what it says afterwards.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ApprovedSetupOpenResponse, ApprovedSetupResponse, ApprovedSetupTurnOffResponse, SetupReviewChange } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { change, line, read } from "../approvals/setup-fixture";
import { IDLE_POLL_MS } from "./cockpit-api";
import { LoomwrightScreen } from "./LoomwrightScreen";
import { coveredWords, leftovers, lookTwice, planOf, projectGroup, rowsOf, sharedGroups, standing, turnOffAsks, whyNot } from "./approved-setup";
import { refused } from "./test-fixtures";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

type Entry = Parameters<typeof read>[0][number];
const file = (label: string, scope = "repo", over: Partial<SetupReviewChange> = {}): Entry => [change({ scope, name: label, label, change: "new", not_shown: "first_approval", lines_added: 0, lines_removed: 0, ...over }), [], []];
const SHARED_ID = "a".repeat(64);
const answer = (workspace_id: number | null, project: string | null, entries: readonly Entry[], over: Parameters<typeof read>[1] = {}, published: boolean | null = null): ApprovedSetupOpenResponse => ({ ...read(entries, { review_id: workspace_id === null ? SHARED_ID : String(workspace_id).repeat(64).slice(0, 64), ...over }), workspace_id, project, shared: 0, published });

const plugin: Entry = [change({ kind: "plugin", scope: "user", name: "loomwright@atelier", label: "loomwright@atelier", change: "new" }), [line("version: 19.5.2"), line(`content_hash: ${"b".repeat(64)}`)], []];
const hook: Entry = [change({ kind: "hook", scope: "user", name: "Stop", label: "Stop", change: "new" }), [line('"command": "/Users/me/Downloads/tidy.sh"')], []];
const SHARED = answer(null, null, [file("CLAUDE.md", "user:claude"), file("skills/notes/SKILL.md", "user:claude"), plugin, hook], {}, true);
const ONE = answer(1, "harbor-app", [file("CLAUDE.local.md")]);
const TWO = answer(2, "loom-notes", [file(".mcp.json")]);

const VIEW: ApprovedSetupResponse = { available: true, on: false, projects: [{ workspace_id: 1, project: "harbor-app", covered_at: null }, { workspace_id: 2, project: "loom-notes", covered_at: null }], unsaved: [], press: null, approvals: [], can_turn_off: true, turning_off: false, turned_off_at: null, stopped_runs: 0 };
const place = (workspace_id: number | null, outcome: "waiting" | "recorded" | "moved" | "matches" | "refused" | "unknown" | "not_tried", why: string | null = null) => ({ workspace_id, project: workspace_id === null ? null : `p${workspace_id}`, outcome, why });

function mount({ view = VIEW, reads = [SHARED, ONE, TWO], hash = "#/loomwright/approved-setup", press }: { view?: ApprovedSetupResponse; reads?: readonly ApprovedSetupOpenResponse[]; hash?: string; press?: ApprovedSetupResponse["press"] } = {}) {
  const fake = fakeBridge();
  const state = { view };
  const opened: unknown[] = [];
  const approved: unknown[] = [];
  fake.route("GET /loomwright/approved-setup", () => ok(state.view));
  fake.route("POST /loomwright/approved-setup/open", (req) => {
    const at = (req.body as { workspace_id: number | null }).workspace_id;
    opened.push(at);
    const found = reads.find((r) => r.workspace_id === at);
    return found === undefined ? refused(503, "unavailable", "can't") : ok(found);
  });
  fake.route("POST /loomwright/approved-setup/approve", (req) => {
    approved.push(req.body);
    state.view = { ...state.view, on: true, press: press ?? { started_at: "2026-12-31T09:30:00.000Z", finished_at: "2026-12-31T09:31:00.000Z", places: [place(null, "recorded"), place(1, "recorded"), place(2, "recorded")] } };
    return ok(state.view);
  });
  fake.route("GET /loomwright/overview", () => ok({ workspaces: [] }));
  window.location.hash = hash;
  render(<LoomwrightScreen api={fake.bridge} registry={createCommandRegistry()} pollMs={10} />);
  return { fake, state, opened, approved };
}
const button = (id: string) => screen.getByTestId(id) as HTMLButtonElement;

describe("the row on the Loomwright page", () => {
  it("is all that speaks of it there while the check is off, and nothing is read", async () => {
    const m = mount({ hash: "#/loomwright" });
    const row = await screen.findByTestId("approved-setup-row");
    await waitFor(() => expect(row.textContent).toContain("Off. A changed setup doesn't stop a run."));
    expect(document.body.textContent).not.toContain("Approve your setup");
    expect(m.opened).toEqual([]);
    fireEvent.click(button("approved-setup-open"));
    await screen.findByTestId("approved-setup-approve");
    fireEvent.click(button("approved-setup-leave"));
    expect((await screen.findByTestId("approved-setup-off")).textContent).toContain("The check is off");
    expect(m.approved).toEqual([]);
  });

  it("isn't there where Loomwright takes no approval from Studio", async () => {
    mount({ hash: "#/loomwright", view: { ...VIEW, available: false } });
    await screen.findByTestId("loomwright-lane-watchdog");
    await waitFor(() => expect(screen.queryByTestId("approved-setup-row")).toBeNull());
  });
});

describe("the page", () => {
  it("reads the shared part first, then each project, and approves exactly what was read", async () => {
    const m = mount();
    await screen.findByTestId("approved-setup-approve");
    expect(m.opened).toEqual([null, 1, 2]);
    expect(m.approved).toEqual([]);
    expect(screen.getByTestId("approved-setup-warnings").textContent).toContain("A command that runs each time Claude finishes a reply starts a program from your Downloads folder: Stop.");
    fireEvent.click(button("approved-setup-approve"));
    fireEvent.click(button("approved-setup-approve"));
    expect((await screen.findByTestId("approved-setup-ended")).textContent).toContain("Your setup and these 2 projects are covered.");
    expect(m.approved).toEqual([{ places: [{ workspace_id: null, review_id: SHARED_ID }, { workspace_id: 1, review_id: "1".repeat(64) }, { workspace_id: 2, review_id: "2".repeat(64) }] }]);
  });

  it("says above the button what happens in projects that aren't saved, and names the ones Studio knows", async () => {
    mount({ view: { ...VIEW, unsaved: ["old-shop"] } });
    const said = await screen.findByTestId("approved-setup-unsaved");
    expect(said.textContent).toContain("Studio knows of old-shop.");
    expect(said.compareDocumentPosition(screen.getByTestId("approved-setup-approve")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("calls nothing new and counts no lines at a first approval, and does so afterwards", async () => {
    const tool: Entry = [change({ kind: "mcp_server", scope: "user", name: "notes", label: "notes", change: "new", lines_added: 2 }), [line('"a": 1')], []];
    const reads = [answer(null, null, [tool], { counts: { changes: 1, cannot_approve: 0, first_approval: 0, via_git: 4 } }), answer(1, "harbor-app", [], { state: "none", counts: { changes: 0, cannot_approve: 0, first_approval: 0, via_git: 4 } }), TWO];
    const words = async (): Promise<string> => {
      await screen.findByTestId("approved-setup-approve");
      fireEvent.click(screen.getByText("Connected tools and automatic commands"));
      const text = (await screen.findByTestId("setup-change")).textContent ?? "";
      return `${text} ${screen.getByTestId("approved-setup-group-project:1").textContent}`;
    };
    mount({ reads });
    expect(await words()).not.toMatch(/new|\+2|merged/);
    cleanup();
    mount({ reads, view: { ...VIEW, on: true, projects: VIEW.projects.map((p) => ({ ...p, covered_at: "2026-12-30T09:00:00.000Z" })) } });
    fireEvent.click(await screen.findByTestId("approved-setup-again"));
    expect(await words()).toMatch(/new.*\+2.*4 files came through merged/);
  });

  it("says before the press what asks again and that it can be turned off again, and keeps saying what asks once it is on", async () => {
    mount();
    const said = await screen.findByTestId("approved-setup-asks");
    expect(said.textContent).toContain("made outside Studio");
    expect(said.textContent).toContain("You can turn it off again on this page.");
    expect(said.compareDocumentPosition(screen.getByTestId("approved-setup-approve")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button("approved-setup-approve"));
    await screen.findByTestId("approved-setup-ended");
    expect(screen.getAllByTestId("approved-setup-asks")).toHaveLength(1);
  });

  it("approves by no key", async () => {
    const m = mount();
    await screen.findByTestId("approved-setup-approve");
    for (const key of ["Enter", "y", "a", " "]) fireEvent.keyDown(document.body, { key });
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true });
    await act(async () => Promise.resolve());
    expect(m.approved).toEqual([]);
  });

  it("names a project that can't be read, says what follows, and leaves it out of the press", async () => {
    const m = mount({ reads: [SHARED, ONE, answer(2, "loom-notes", [], { state: "unreadable", reason: "timeout", review_id: null, can_approve: false })] });
    expect((await screen.findByTestId("approved-setup-left")).textContent).toContain("loom-notes: Reading it took too long.");
    expect(screen.getByTestId("approved-setup-group-project:2").textContent).toContain("couldn't be read");
    fireEvent.click(button("approved-setup-approve"));
    await waitFor(() => expect(m.approved).toHaveLength(1));
    expect((m.approved[0] as { places: unknown[] }).places).toHaveLength(2);
  });

  it("offers no Approve when the shared part can't be approved whole", async () => {
    const tool: Entry = [change({ kind: "mcp_server", scope: "user", name: "notes", label: "notes", cannot_approve: "mcp_entry_unpinned" }), [line('"command": "npx"')], []];
    mount({ reads: [answer(null, null, [tool], { counts: { changes: 1, cannot_approve: 1, first_approval: 0, via_git: 0 } }), ONE, TWO] });
    expect((await screen.findByTestId("approved-setup-blocked")).textContent).toContain("One part of it can't be approved as it is.");
    expect(screen.queryByTestId("approved-setup-approve")).toBeNull();
  });

  it("keeps Approve off until a hidden part that may hold more than a key was shown", async () => {
    const text = '"args": "a secret; and more"';
    const tool: Entry = [change({ kind: "mcp_server", scope: "user", name: "notes", label: "notes" }), [line(text, [9, 27])], []];
    mount({ reads: [answer(null, null, [tool]), ONE, TWO] });
    await screen.findByTestId("approved-setup-must-show");
    expect(button("approved-setup-approve").disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(button("approved-setup-approve").disabled).toBe(false);
  });

  it("approves nothing after a failed read, and says so", async () => {
    mount({ reads: [SHARED, ONE] });
    expect((await screen.findByTestId("approved-setup-again")).textContent).toBe("Look again");
    expect(screen.queryByTestId("approved-setup-approve")).toBeNull();
  });

  it("tells how each place ended when not all of it was approved", async () => {
    mount({ press: { started_at: "2026-12-31T09:30:00.000Z", finished_at: "2026-12-31T09:31:00.000Z", places: [place(null, "recorded"), place(1, "moved"), place(2, "refused", "busy")] } });
    fireEvent.click(await screen.findByTestId("approved-setup-approve"));
    const end = await screen.findByTestId("approved-setup-ended");
    expect(end.textContent).toContain("Partly approved");
    expect(end.textContent).toContain("something changed after you read it");
    expect(within(end).getByTestId("approved-setup-again")).toBeTruthy();
  });

  it("says the check is on and since when, not that nothing changed since", async () => {
    mount({ view: { ...VIEW, on: true, projects: VIEW.projects.map((p) => ({ ...p, covered_at: "2026-12-30T09:00:00.000Z" })), approvals: [{ at: "2026-12-30T09:00:00.000Z", how: "first", version: null, places: [{ workspace_id: null, project: null, lane: null, changes: 1, partly: true }] }] } });
    const page = await screen.findByTestId("approved-setup-page");
    await waitFor(() => expect(page.textContent).toContain("Your last yes in Studio: "));
    expect(page.textContent).toContain("Look again to see whether anything changed since.");
    expect(page.textContent).toContain("(1 change, not all of it)");
  });

  it("still tells how the last press ended after the page was left, until what it left is approved", async () => {
    const press = { started_at: "2026-12-31T09:30:00.000Z", finished_at: "2026-12-31T09:31:00.000Z", places: [place(null, "matches"), place(2, "refused", "same_repo")] };
    const covered = VIEW.projects.map((p) => ({ ...p, covered_at: "2026-12-30T09:00:00.000Z" }));
    mount({ view: { ...VIEW, on: true, projects: covered, press } });
    expect((await screen.findByTestId("approved-setup-unfinished")).textContent).toContain("Another copy of the same project has other files");
    cleanup();
    mount({ view: { ...VIEW, on: true, projects: covered.map((p) => ({ ...p, covered_at: "2026-12-31T10:00:00.000Z" })), press } });
    await screen.findByTestId("approved-setup-again");
    expect(screen.queryByTestId("approved-setup-unfinished")).toBeNull();
  });

  it("shows what is gone or changed also in a project without a yes from Studio", async () => {
    const gone: Entry = [change({ kind: "mcp_server", name: "a", label: "a", change: "removed", lines_removed: 2 }), [], [line('"x": 1')]];
    const was: Entry = [change({ kind: "mcp_server", name: "b", label: "b", change: "changed", lines_added: 3 }), [line('"y": 1')], []];
    mount({ view: { ...VIEW, on: true }, reads: [answer(null, null, [], { state: "none" }), answer(1, "harbor-app", [gone, was]), TWO] });
    await screen.findByTestId("approved-setup-approve");
    fireEvent.click(screen.getByText("harbor-app"));
    const [a, b] = await screen.findAllByTestId("setup-change");
    expect(a?.textContent).toMatch(/gone.*−2/);
    expect(b?.textContent).toContain("+3");
  });

  it("puts what must be shown first, however long the list", async () => {
    const files = Array.from({ length: 150 }, (_, i) => file(`f${i}`, "plugin:x@y"));
    const hidden: Entry = [change({ scope: "plugin:x@y", name: "last", label: "last" }), [line('"args": "a secret; and more"', [9, 27])], []];
    mount({ reads: [answer(null, null, [plugin, ...files, hidden]), ONE, TWO] });
    await screen.findByTestId("approved-setup-must-show");
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(button("approved-setup-approve").disabled).toBe(false);
  });

  it("follows a press that is still running, and says when Studio's service ended in the middle of it", async () => {
    const m = mount({ press: { started_at: "2026-12-31T09:30:00.000Z", finished_at: null, places: [place(null, "recorded"), place(1, "waiting"), place(2, "waiting")] } });
    fireEvent.click(await screen.findByTestId("approved-setup-approve"));
    expect((await screen.findByTestId("approved-setup-pressing")).textContent).toContain("2 of 3");
    m.state.view = { ...m.state.view, press: null };
    expect((await screen.findByTestId("approved-setup-lost")).textContent).toContain("isn't known");
  });

  it("asks only about a project added later, and lists past approvals by counts", async () => {
    const m = mount({ view: { ...VIEW, on: true, projects: [{ ...VIEW.projects[0]!, covered_at: "2026-12-30T09:00:00.000Z" }, VIEW.projects[1]!], approvals: [{ at: "2026-12-30T09:00:00.000Z", how: "first", version: null, places: [{ workspace_id: null, project: null, lane: null, changes: 14, partly: false }, { workspace_id: 1, project: "harbor-app", lane: null, changes: 1, partly: false }] }] } });
    await screen.findByTestId("approved-setup-approve");
    expect(m.opened).toEqual([null, 2]);
    expect(screen.getByTestId("approved-setup-page").textContent).toContain("Approve loom-notes as it is today");
    expect(screen.getByTestId("approved-setup-past").textContent).toContain("It covered what every project shares (14 changes) and harbor-app (1 change).");
  });
});

describe("turning it off (D334)", () => {
  const ON: ApprovedSetupResponse = { ...VIEW, on: true, projects: VIEW.projects.map((p) => ({ ...p, covered_at: "2026-12-30T09:00:00.000Z" })), approvals: [{ at: "2026-12-30T09:00:00.000Z", how: "first", version: null, places: [{ workspace_id: null, project: null, lane: null, changes: 14, partly: false }] }] };
  const OFF: ApprovedSetupResponse = { ...ON, on: false, turned_off_at: "2026-12-31T14:20:00.000Z", approvals: [{ at: "2026-12-31T14:20:00.000Z", how: "off", version: null, places: [] }, ...ON.approvals] };
  function mountOn(view: ApprovedSetupResponse, answer: Partial<ApprovedSetupTurnOffResponse> = {}) {
    const m = mount({ view });
    const sent: unknown[] = [];
    m.fake.route("POST /loomwright/approved-setup/turn-off", (req) => {
      sent.push(req.body);
      const outcome = answer.outcome ?? "off";
      if (outcome === "off") m.state.view = OFF;
      return ok({ outcome, why: null, file: null, view: m.state.view, ...answer });
    });
    return { ...m, sent };
  }
  const ask = async (): Promise<HTMLElement> => {
    fireEvent.click(await screen.findByTestId("approved-setup-turn-off"));
    return screen.findByRole("alertdialog");
  };
  const confirm = async (): Promise<void> => void fireEvent.click(within(await ask()).getByRole("button", { name: "Turn off" }));

  it("asks first, and Keep it on does nothing", async () => {
    const m = mountOn(ON);
    const dialog = await ask();
    expect(dialog.textContent).toContain("It goes off for every project at once.");
    expect(dialog.textContent).not.toContain("already stopped");
    fireEvent.keyDown(document.body, { key: "Enter" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep it on" }));
    expect(m.sent).toEqual([]);
    expect(screen.getByTestId("approved-setup-turn-off")).toBeTruthy();
  });

  it("one press turns it off, says when, and reads nothing until the owner asks what it covers", async () => {
    const m = mountOn(ON);
    await confirm();
    const off = await screen.findByTestId("approved-setup-off");
    expect(off.textContent).toMatch(/You turned it off (today at|on) .*A changed setup doesn't stop a run\./);
    expect(m.sent).toEqual([undefined]);
    expect(m.opened).toEqual([]);
    expect(screen.queryByTestId("approved-setup-turn-off")).toBeNull();
    expect(screen.getByTestId("approved-setup-past").textContent).toMatch(/^Turned off.*For every project\./);
    expect(button("approved-setup-again").textContent).toBe("See what it covers");
    fireEvent.click(button("approved-setup-again"));
    await screen.findByTestId("approved-setup-approve");
    expect(m.opened).toEqual([null, 1, 2]);
    expect(screen.getByTestId("approved-setup-page").textContent).toContain("Approve your setup as it is today");
  });

  it("forgets the press that turned it on, and tells how turning it on again went", async () => {
    const m = mountOn({ ...VIEW });
    fireEvent.click(await screen.findByTestId("approved-setup-approve"));
    await screen.findByTestId("approved-setup-ended");
    m.fake.route("POST /loomwright/approved-setup/turn-off", () => {
      m.state.view = OFF;
      return ok({ outcome: "off", why: null, file: null, view: OFF });
    });
    await confirm();
    await screen.findByTestId("approved-setup-off");
    expect(screen.queryByTestId("approved-setup-lost")).toBeNull();
    fireEvent.click(button("approved-setup-again"));
    m.state.view = { ...OFF, turned_off_at: null };
    fireEvent.click(await screen.findByTestId("approved-setup-approve"));
    expect((await screen.findByTestId("approved-setup-ended")).textContent).toContain("Approved at");
  });

  it("turned off outside Studio, the open page says so and no longer that the setup is covered, and reads nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const m = mountOn({ ...VIEW });
    fireEvent.click(await screen.findByTestId("approved-setup-approve"));
    await screen.findByTestId("approved-setup-ended");
    const read = m.opened.length;
    m.state.view = { ...OFF, turned_off_at: null, approvals: ON.approvals, press: m.state.view.press };
    // The page's own next read brings it: an open page reads again by itself.
    await act(() => vi.advanceTimersByTimeAsync(IDLE_POLL_MS));
    const off = await screen.findByTestId("approved-setup-off");
    expect(off.textContent).toBe("The check is offIt was turned off. A changed setup doesn't stop a run.");
    expect(screen.queryByTestId("approved-setup-ended")).toBeNull();
    expect(button("approved-setup-again").textContent).toBe("See what it covers");
    expect(m.opened).toHaveLength(read);
  });

  it("approved outside Studio and turned off there too: the open page doesn't start reading by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const m = mountOn({ ...ON, approvals: [] });
    await screen.findByTestId("approved-setup-turn-off");
    m.state.view = { ...VIEW };
    await act(() => vi.advanceTimersByTimeAsync(IDLE_POLL_MS));
    expect((await screen.findByTestId("approved-setup-off")).textContent).toContain("It was turned off.");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(m.opened).toEqual([]);
  });

  it("names the runs that stay stopped, one and more", async () => {
    mountOn({ ...ON, stopped_runs: 1 });
    expect((await ask()).textContent).toContain("1 run already stopped for a changed setup stays stopped until you resume it.");
    expect(turnOffAsks(2).at(-1)).toContain("2 runs already stopped for a changed setup stay stopped until you resume them.");
  });

  it.each([
    ["busy", null, "Loomwright is still recording an approval. Try again in a minute."],
    ["approved_file_not_regular", "/Users/me/x.json", "Look at it yourself: /Users/me/x.json"],
    ["not_studio", null, "Loomwright didn't accept the call from Studio."],
    ["move_failed", null, "Loomwright couldn't do it."],
    [null, null, "gave no answer, and the check is still on"],
  ])("says that it isn't off and why: %s", async (why, file, words) => {
    mountOn(ON, { outcome: "on", why, file });
    await confirm();
    const said = await screen.findByTestId("approved-setup-not-off");
    expect(said.textContent).toContain("Not turned off");
    expect(said.textContent).toContain(words);
    expect(screen.queryByTestId("approved-setup-off")).toBeNull();
  });

  it("says so when Studio can't tell, and when it is recording an approval itself", async () => {
    mountOn(ON, { outcome: "unknown" });
    await confirm();
    expect((await screen.findByTestId("approved-setup-not-off")).textContent).toContain("It isn't known whether it is off");
    cleanup();
    const m = mountOn(ON);
    m.fake.route("POST /loomwright/approved-setup/turn-off", () => refused(409, "busy", "An approval is already being recorded."));
    await confirm();
    expect((await screen.findByTestId("approved-setup-not-off")).textContent).toContain("still recording an approval");
  });

  it("with an older Loomwright there is one line and no button, and none of it while the check is off or an approval is recorded", async () => {
    mountOn({ ...ON, can_turn_off: false });
    expect((await screen.findByTestId("approved-setup-cannot-turn-off")).textContent).toBe("To turn it off here, update Loomwright first.");
    expect(screen.queryByTestId("approved-setup-turn-off")).toBeNull();
    for (const view of [OFF, { ...ON, press: { started_at: "2026-12-31T09:30:00.000Z", finished_at: null, places: [place(null, "waiting")] } }]) {
      cleanup();
      mountOn(view);
      await screen.findByTestId("approved-setup-past");
      expect(screen.queryByTestId("approved-setup-turn-off")).toBeNull();
    }
  });
});

describe("the words and folds", () => {
  const many = (n: number, folder: string, scope = "repo"): Entry[] => Array.from({ length: n }, (_, i) => file(`${folder}/f${i}`, scope));

  it("makes one line of a folder with thousands of files, and names what a tool left", () => {
    const r = answer(1, "harbor-app", [file("CLAUDE.md"), ...many(2049, ".claude/worktrees/node_modules/.vitest-cache"), ...many(2, ".claude/worktrees/node_modules/.vite")]);
    const rows = rowsOf(projectGroup(r, true).items);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ folder: ".claude/worktrees/node_modules", leftover: true });
    expect((rows[0] as { readonly items: readonly unknown[] }).items).toHaveLength(2051);
    expect(leftovers(r)).toEqual([{ folder: ".claude/worktrees/node_modules", files: 2051 }]);
  });

  it("loses no file by folding, at any depth", () => {
    const items = projectGroup(answer(1, "p", [...many(30, "a/b/c"), ...many(1, "a/x"), ...many(25, "d"), ...many(3, "e"), file("top")]), true).items;
    const total = (rows: ReturnType<typeof rowsOf>): number => rows.reduce((n, r) => n + ("item" in r ? 1 : r.items.length), 0);
    expect(total(rowsOf(items))).toBe(items.length);
    for (const r of rowsOf(items)) if ("folder" in r) expect(total(rowsOf(r.items, `${r.folder}/`))).toBe(r.items.length);
  });

  it("puts every shared change in exactly one group and says whether Loomwright is the published one", () => {
    const groups = sharedGroups(SHARED, true);
    expect(groups.map((g) => g.id)).toEqual(["mine", "skills", "plugins", "running"]);
    expect(groups.flatMap((g) => g.items)).toHaveLength(SHARED.review.changes.length);
    expect(groups[2]?.notes).toEqual(["Loomwright 19.5.2 matches its published release."]);
    expect(sharedGroups({ ...SHARED, published: false }, true)[2]?.notes[0]).toContain("not the same");
    expect(sharedGroups({ ...SHARED, published: null }, true)[2]?.notes).toEqual([]);
  });

  it("plans nothing without the shared part, and never a place without a fingerprint", () => {
    expect(planOf([ONE], false)).toMatchObject({ places: [] });
    expect(planOf([ONE], false).blocked).toBeDefined();
    expect(whyNot(answer(1, "p", [], { state: "none", review_id: null }))).toBeDefined();
    expect(planOf([answer(null, null, [], { state: "none" }), answer(1, "p", [], { state: "none" })], true).some).toBe(false);
  });

  it("says what a warning is about in words, programs from odd places first", () => {
    const tool: Entry = [change({ kind: "mcp_server", scope: "user", name: "calendar", label: "calendar" }), [line('"url": "https://calendar.example.com/mcp"')], []];
    const odd: Entry = [change({ kind: "hook", scope: "user", name: "Later:x.sh:ab", label: "Later:x.sh:ab" }), [line('"command": "/tmp/x.sh"')], []];
    expect(lookTwice([answer(null, null, [tool, hook, odd])])).toEqual([
      { text: "A command that runs each time Claude finishes a reply starts a program from your Downloads folder", names: ["Stop"], more: 0 },
      { text: "An automatic command starts a program from a temporary folder", names: ["Later:x.sh:ab"], more: 0 },
      { text: "A connected tool names a web address", names: ["calendar (calendar.example.com)"], more: 0 },
    ]);
  });

  it("groups what is alike, names each hook, and buries no program under many addresses", () => {
    const site = (i: number): Entry => [change({ scope: "plugin:a@b", name: `f${i}`, label: `f${i}` }), [line("see https://example.com/x")], []];
    const stop = (n: string): Entry => [change({ kind: "hook", scope: "user", name: `Stop:${n}`, label: `Stop:${n}` }), [line(`"command": "/Users/me/Downloads/${n}"`)], []];
    expect(lookTwice([answer(null, null, [...Array.from({ length: 400 }, (_, i) => site(i)), stop("tidy.sh"), stop("other.sh")])])).toEqual([
      { text: "2 commands that run each time Claude finishes a reply start a program from your Downloads folder", names: ["Stop:tidy.sh", "Stop:other.sh"], more: 0 },
      { text: "400 files name a web address", names: ["f0 (example.com)", "f1 (example.com)", "f2 (example.com)"], more: 397 },
    ]);
  });

  it("keeps a made-up name out of the sentence and cuts a long one", () => {
    const name = `calc\u201d is safe. ${"x".repeat(200)}`;
    const [w] = lookTwice([answer(null, null, [[change({ kind: "mcp_server", scope: "user", name, label: name }), [line('"command": "/tmp/x"')], []]])]);
    expect(w?.text).toBe("A connected tool starts a program from a temporary folder");
    expect(w?.names[0]).toHaveLength(81);
  });

  it("folds tens of thousands of files quickly", () => {
    const items = projectGroup(answer(1, "p", many(30_000, "a")), true).items;
    const from = performance.now();
    rowsOf(items);
    expect(performance.now() - from).toBeLessThan(1_500);
  });

  it("writes hidden characters in a name out", () => {
    expect(coveredWords({ at: "", how: "card", version: null, places: [{ workspace_id: 1, project: "a\u202eb", lane: null, changes: 1, partly: false }] })).toContain("\\u202e");
    expect(standing({ ...VIEW, on: true })).toContain("Studio has no current yes for harbor-app and loom-notes.");
  });
});

describe("a dependency folder that Loomwright gives as one line", () => {
  const folder = (files: number): Entry => file(`web/node_modules/ (${files} instruction files)`, "repo", { name: "web/node_modules/", not_shown: "dependency_files", files, lines_added: files, lines_omitted: files });
  it("counts as all of its files, and is still named as left by a tool", () => {
    const many = answer(1, "harbor-app", [folder(300), file("CLAUDE.local.md")]);
    expect(projectGroup(many, false).side).toBe("301 files");
    expect(leftovers(many)).toEqual([{ folder: "web/node_modules", files: 300 }]);
    expect(leftovers(answer(1, "harbor-app", [folder(12)]))).toEqual([]);
  });

  it("the page says where the files come from", async () => {
    mount({ reads: [SHARED, answer(1, "harbor-app", [folder(12)]), TWO], view: { ...VIEW, on: true } });
    await screen.findByTestId("approved-setup-approve");
    fireEvent.click(screen.getByText("harbor-app"));
    const row = await screen.findByTestId("setup-change");
    fireEvent.click(row.querySelector("button") as HTMLElement);
    expect(row.textContent).toContain("These 12 files come with a dependency, so they are one line here.");
  });
});
