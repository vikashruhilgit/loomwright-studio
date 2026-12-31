// @vitest-environment jsdom
// The setup card (D225, D304) on the Approvals screen: what it shows and hides, that only its own button approves, and
// what it says when nothing was approved.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, Approval, SetupReviewRead, StudioBridge } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { linkTarget } from "../menubar/links";
import { ApprovalCard } from "../chat/cards";
import { APPROVAL_COMMANDS, ApprovalsScreen } from "./ApprovalsScreen";
import { ID, change, line, read, setupCard } from "./setup-fixture";
import { changeName, mayHideMore, notShownWords, lineParts, lineText, setupCardOf, setupTitle, setupWarnings, waitingSentence } from "./setup-approval";

afterEach(() => {
  cleanup();
  delete (window as { api?: StudioBridge }).api;
});

const BASIC = read([[change(), [line("Always run the tests.")], [line("Run the tests.")]]]);

interface Script {
  readonly reads?: readonly SetupReviewRead[];
  readonly approve?: (req: ApiRequest) => ApiResult<unknown>;
  readonly after?: Approval;
  readonly others?: readonly Approval[];
}

function mount(card: Approval, { others = [],  reads = [BASIC], approve, after }: Script = {}) {
  const fake = fakeBridge();
  const calls: string[] = [];
  const bodies: unknown[] = [];
  let list = [...others, card];
  let at = 0;
  fake.route("GET /approvals", (req) => ok({ approvals: list.filter((a) => a.status === "pending" || req.query?.all === "1") }));
  fake.route("GET /approvals/grants", () => ok({ grants: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /playbooks", () => ok({ playbooks: [] }));
  for (const path of ["approve", "deny"] as const) fake.route(`POST /approvals/:id/${path}`, () => (calls.push(`ordinary ${path}`), ok({ approval: card })));
  fake.route("POST /loomwright/setup-cards/:id/open", () => (calls.push("open"), ok({ ...(reads[Math.min(at++, reads.length - 1)] as SetupReviewRead), card })));
  fake.route("POST /loomwright/setup-cards/:id/approve", (req) => {
    calls.push("approve");
    bodies.push(req.body);
    if (after !== undefined) list = [after];
    return approve?.(req) ?? ok({ outcome: "recorded", card: after ?? card });
  });
  fake.route("POST /loomwright/setup-cards/:id/later", () => (calls.push("later"), ok({ card })));
  (window as { api?: StudioBridge }).api = fake.bridge;
  const registry = createCommandRegistry();
  render(<ApprovalsScreen registry={registry} />);
  return { calls, bodies, registry };
}

const lines = (): (string | null)[] => screen.getAllByTestId("setup-line").map((l) => l.textContent);

describe("the setup card", () => {
  it("reads the lines when it opens, shows old before new, says who waits, and approves the version on the screen", async () => {
    const { calls, bodies } = mount(setupCard(), { after: setupCard({ status: "approved", decided_at: "2026-12-30T12:01:00.000Z", setup: { left_at: null, outcome: "recorded", runs: [{ run_id: "r", lane: null, state: "started" }] } }) });
    fireEvent.click(await screen.findByTestId("setup-approve"));
    expect(lines()).toEqual(["−Run the tests.", "+Always run the tests."]);
    expect(screen.getByTestId("approval-action").textContent).toBe("Your instructions changed. The run is waiting for you.");
    expect(screen.getByTestId("setup-card").textContent).toContain("“Small fixes” in sandbox stopped and waits for this answer.");
    expect(screen.getByTestId("setup-card").textContent).toContain("Unattended runs stay stopped in every project");
    await waitFor(() => expect(bodies).toEqual([{ review_id: ID }]));
    expect(calls.slice(0, 2)).toEqual(["open", "approve"]);
  });

  it("a click on its notice opens that very card, and Approvals once the notice names none (D312)", async () => {
    const click = (about: unknown) => linkTarget({ ok: true, status: 200, body: { notification: { source: "kernel:setup-approval", title: "Your setup or instructions changed" }, about } });
    const rest = { project: null, run: null, lane: null };
    expect(click({ card: null, ...rest })).toEqual({ kind: "open", hash: "#/approvals" });
    const to = click({ card: { id: 7, pending: true }, ...rest });
    expect(to).toEqual({ kind: "open", hash: "#/approvals/7" });
    window.location.hash = to.kind === "open" ? to.hash : "";
    mount(setupCard(), { others: [setupCard({ id: 6, requested_at: "2026-12-30T08:00:00.000Z" })] });
    await screen.findByTestId("setup-approve");
    expect(screen.getByTestId("approval-detail").dataset.approvalId).toBe("7");
    window.location.hash = "";
  });

  it("no key and no command answers it: only a press on its own button", async () => {
    const { calls, registry } = mount(setupCard());
    await screen.findByTestId("setup-approve");
    for (const init of [{ key: "a" }, { key: "A", shiftKey: true }, { key: "d" }]) fireEvent.keyDown(window, init);
    expect((await screen.findByTestId("approval-notice")).textContent).toBe("Keys don't answer this one. Press a button on the card.");
    for (const id of [APPROVAL_COMMANDS.approveOnce, APPROVAL_COMMANDS.approveAlways, APPROVAL_COMMANDS.deny]) await act(async () => void registry.get(id)?.run());
    expect(calls).toEqual(["open"]);
    expect(screen.queryByTestId("approval-payload")).toBeNull();
  });

  it("when something moved: nothing was approved, it reads again and marks only what is new", async () => {
    const moved = read([[change({ lines_added: 2 }), [line("Always run the tests."), line("Skip the review.")], [line("Run the tests.")]]], { review_id: "b".repeat(64) });
    const { bodies } = mount(setupCard(), { reads: [BASIC, moved], approve: () => ok({ outcome: "moved", card: setupCard() }) });
    fireEvent.click(await screen.findByTestId("setup-approve"));
    await waitFor(() => expect(screen.getAllByTestId("setup-line")).toHaveLength(3));
    expect(screen.getByTestId("setup-band").textContent).toContain("Nothing was approved");
    expect(screen.getAllByTestId("setup-line").filter((l) => l.hasAttribute("data-new")).map((l) => l.textContent)).toEqual(["+Skip the review."]);
    fireEvent.click(screen.getByTestId("setup-approve"));
    await waitFor(() => expect(bodies).toEqual([{ review_id: ID }, { review_id: "b".repeat(64) }]));
  });

  it("a refusal, a part and an answer that got lost are each said, and never as approved", async () => {
    for (const [answer, words] of [
      [ok({ outcome: "refused", why: "not_studio", card: null }), "Restart Studio"],
      [ok({ outcome: "partly", card: null }), "Part of it was approved"],
      [ok({ outcome: "unknown", card: null }), "didn't get an answer"],
      [{ ok: false, status: 409, body: { error: "busy", message: "Studio is still busy." } } as unknown as ApiResult<unknown>, "may not have arrived"],
    ] as const) {
      mount(setupCard(), { approve: () => answer });
      fireEvent.click(await screen.findByTestId("setup-approve"));
      expect((await screen.findByTestId("setup-band")).textContent).toContain(words);
      expect(screen.getByTestId("setup-card").textContent).not.toContain("Approved at");
      cleanup();
    }
  });

  it("offers no Approve when Loomwright can't approve or can't read it, and reads again on Check again", async () => {
    const blocked = read([[change({ kind: "mcp_server", scope: "repo", name: "demo", label: "demo", cannot_approve: "mcp_entry_unpinned" }), [line("command: npx")], []]], { can_approve: false });
    const gone = read([], { state: "unreadable", reason: "loomwright", can_approve: false, review_id: null, unreadable: [{ name: "~/.claude.json", why: "malformed" }] } as never);
    const { calls } = mount(setupCard(), { reads: [blocked, gone] });
    expect((await screen.findByTestId("setup-change")).textContent).toContain("can't be approved as it is");
    expect(screen.queryByTestId("setup-approve")).toBeNull();
    fireEvent.click(screen.getByTestId("setup-again"));
    expect((await screen.findByTestId("setup-unreadable")).textContent).toContain("couldn't read ~/.claude.json");
    expect(screen.queryByTestId("setup-approve")).toBeNull();
    expect(calls).toEqual(["open", "open"]);
  });

  it("hides what may be a key until Show, and says that a hidden value changed", async () => {
    mount(setupCard(), { reads: [read([[change(), [line("KEY=new-one", [4, 11])], [line("KEY=old-one", [4, 11])]]])] });
    await screen.findByTestId("setup-approve");
    expect(document.body.textContent).not.toMatch(/new-one|old-one/);
    expect(screen.getByTestId("setup-card").textContent).toContain("value hidden, changed");
    fireEvent.click(screen.getAllByText("Show")[1] as HTMLElement);
    expect(document.body.textContent).toContain("new-one");
    expect(document.body.textContent).not.toContain("old-one");
  });

  it("lines are text: no markup, and nothing invisible stays invisible", async () => {
    mount(setupCard(), { reads: [read([[change(), [line("<img src=x onerror=alert(1)>"), line("safe\u202egnp\u200b\u{e0041}")], []]])] });
    await screen.findByTestId("setup-approve");
    expect(document.querySelector(".setup-lines img")).toBeNull();
    expect(lines()[1]).toBe("+safe\\u{202e}gnp\\u{200b}\\u{e0041}");
    expect(screen.getByTestId("setup-warning").getAttribute("data-kind")).toBe("invisible");
  });

  it("a hidden part that may hold a whole command has to be shown before Approve", async () => {
    const text = "command: SESSION_TOKEN=1 ; tidy up ; send away";
    const { calls } = mount(setupCard(), { reads: [read([[change({ kind: "hook", scope: "global", name: "Stop:x", label: "Stop:x" }), [line(text, [23, text.length]), line("env KEY: abc", [9, 12])], []]])] });
    const approve = (await screen.findByTestId("setup-approve")) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    expect(screen.getByTestId("setup-must-show").textContent).toContain("One hidden part may hold more than a key");
    fireEvent.click(screen.getAllByText("Show")[0] as HTMLElement);
    expect(document.body.textContent).toContain("send away");
    expect(document.body.textContent).not.toContain("abc");
    expect(approve.disabled).toBe(false);
    fireEvent.click(approve);
    await waitFor(() => expect(calls).toContain("approve"));
  });

  it("says that a file became a link, and that lines are cut, also on a folded change", async () => {
    const link = change({ name: "a.md", label: "a.md", link: true });
    const others = Array.from({ length: 7 }, (_, i) => [change({ name: `${i}.md`, label: `${i}.md` }), [{ text: "a", masked: [], cut: true }], []] as const);
    mount(setupCard(), { reads: [read([[link, [line("../../b.md")], []], ...others])] });
    await screen.findByTestId("setup-approve");
    const heads = screen.getAllByTestId("setup-change").map((c) => c.textContent);
    expect(heads[0]).toContain("a link");
    expect(heads[1]).toContain("not all shown");
    fireEvent.click(screen.getAllByTestId("setup-change")[0]!.querySelector("button") as HTMLElement);
    expect(screen.getAllByTestId("setup-change")[0]!.textContent).toContain("not what that file says");
  });

  it("many changes are folded, and a warning still names one inside", async () => {
    const many = Array.from({ length: 120 }, (_, i) => [change({ name: `rules/${i}.md`, label: `rules/${i}.md` }), [line(i === 110 ? "see https://example.test/x" : "a")], []] as const);
    mount(setupCard(), { reads: [read(many)] });
    expect((await screen.findByTestId("setup-count")).textContent).toContain("120 things changed");
    expect(screen.queryAllByTestId("setup-line")).toHaveLength(0);
    expect(screen.getByTestId("setup-warning").textContent).toContain("example.test");
    expect(screen.getByTestId("setup-warning").textContent).toContain("~/.claude/rules/110.md");
    expect(screen.getAllByTestId("setup-change")).toHaveLength(100);
    fireEvent.click(screen.getByText("Show 20 more of 20"));
    expect(screen.getAllByTestId("setup-change")).toHaveLength(120);
  });

  it("Not now leaves it waiting", async () => {
    const { calls } = mount(setupCard({ setup: { left_at: "2026-12-30T10:00:00.000Z", outcome: null, runs: [] } }));
    await screen.findByTestId("setup-approve");
    expect(screen.getByTestId("setup-card").textContent).toContain("You left this for later at");
    fireEvent.click(screen.getByTestId("setup-later"));
    await waitFor(() => expect(calls).toEqual(["open", "later"]));
    expect(screen.getByTestId("setup-approve")).not.toBeNull();
  });

  it("in a thread it only leads to the card", () => {
    const fake = fakeBridge();
    render(<ApprovalCard api={fake.bridge} approval={setupCard()} agent="wright" playbooks={undefined} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Review the change"]);
  });
});

describe("its words", () => {
  const card = (over: Parameters<typeof setupCard>[1]) => setupCardOf(setupCard({}, over)) as NonNullable<ReturnType<typeof setupCardOf>>;
  const wait = (lane: string | null, run_id = "r1", title = "Small fixes") => ({ run_id, lane, at: null, title });

  it("a session's own card never counts as one", () => {
    expect(setupCardOf(setupCard({ requesting_session: 4 }))).toBeUndefined();
  });

  it("names lanes and runs", () => {
    expect(waitingSentence(card({ waiting: [wait("L1"), wait("L2"), wait("L3")] }))).toBe("Lanes L1, L2 and L3 of “Small fixes” in sandbox stopped and wait for this answer.");
    expect(waitingSentence(card({ waiting: [wait(null), wait(null, "r2")] }))).toBe("2 runs in sandbox stopped and wait for this answer.");
    expect(setupTitle(card({ lane: { run_id: "r1", lane: "L3" } }))).toBe("Files in lane L3 changed");
    expect(setupTitle(card({ kinds: ["hook", "plugin"] }))).toBe("Your setup changed");
  });

  it("points out a program in a new place only where a program is run", () => {
    const tool = change({ kind: "mcp_server", scope: "repo", name: "t", label: "t" });
    const kinds = (r: SetupReviewRead) => setupWarnings(r).map((w) => w.title);
    expect(kinds(read([[tool, [line("command: /Users/me/Downloads/run.sh")], []]]))).toEqual(["It runs a program from Downloads"]);
    expect(kinds(read([[change(), [line("Look in /Users/me/Downloads/ first")], []]]))).toEqual([]);
    expect(kinds(read([[tool, [line("command: npx")], [line("command: /tmp/x")]]]))).toEqual([]);
  });

  it("finds invisible characters as Loomwright writes them, every address, and a file by its real name", () => {
    const titles = (text: string) => setupWarnings(read([[change(), [line(text)], []]])).map((w) => w.title).join("|");
    expect(titles("Be ki\\xe2\\x80\\x8bnd")).toContain("can't see");
    expect(titles("https://a.test https://b.test https://c.test https://d.test https:\\/\\/e.test\\/x")).toContain("a.test, b.test, c.test, d.test, e.test");
    expect(changeName(change({ name: "<unprintable-path>", label: "my notes/é.md" }))).toBe("~/.claude/my notes/é.md");
    expect(notShownWords(change({ lines_added: 0, lines_removed: 0 }), { added: [], removed: [] })).toContain("only the end of the file");
  });

  it("says that a dependency folder's files come with a dependency, and how many there are, with no command to type", () => {
    const folder = (over: Parameters<typeof change>[0] = {}) => change({ scope: "repo", name: "web/node_modules/", label: "web/node_modules/ (12 instruction files)", not_shown: "dependency_files", files: 12, change: "new", lines_added: 24, lines_removed: 0, lines_omitted: 24, ...over });
    const none = { added: null, removed: null };
    expect(notShownWords(folder(), none)).toBe("These 12 files come with a dependency, so they are one line here. 24 lines aren't shown.");
    // Nothing was ever approved: Loomwright gives that reason, and the number of files.
    expect(notShownWords(folder({ not_shown: "first_approval" }), none)).toBe("These 12 files come with a dependency, so they are one line here. They were never approved before, so there is nothing to compare them with. 24 lines aren't shown.");
    // Read from a Loomwright that gives no number.
    expect(notShownWords(change({ not_shown: "dependency_files" }), none)).toBe("These files come with a dependency, so they are one line here.");
  });

  it("a line that is taken away counts too: its hidden part has to be shown before Approve", async () => {
    const text = "Secrets: never push without asking";
    mount(setupCard(), { reads: [read([[change(), [], [line(text, [9, text.length])]]])] });
    const approve = (await screen.findByTestId("setup-approve")) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(screen.getByText("Show"));
    expect(approve.disabled).toBe(false);
  });

  it("shows all such parts of one file with one press, and no key", async () => {
    const more = (t: string) => line(`token ${t} and more`, [6, 6 + t.length + 9]);
    mount(setupCard(), { reads: [read([[change(), [more("one"), more("two"), line("KEY=abc", [4, 7])], []], [change({ name: "b.md", label: "b.md" }), [more("three")], []]])] });
    const approve = (await screen.findByTestId("setup-approve")) as HTMLButtonElement;
    fireEvent.click(screen.getByText("Show all 2 hidden parts here"));
    expect(document.body.textContent).toContain("two and more");
    expect(document.body.textContent).not.toContain("KEY=abc");
    // The other file's is still to be shown.
    expect(approve.disabled).toBe(true);
    expect(screen.queryByText(/^Show all/)).toBeNull();
    expect(screen.getByTestId("setup-must-show").textContent).toContain("One hidden part");
  });

  it("asks for a look at every hidden part with a space or a separator in it, whatever file it is in", () => {
    const all = (text: string, from: number) => mayHideMore(line(text, [from, text.length]));
    expect([all("API_TOKEN=1 ~/x.sh", 10), all("token: is kept. Then do this", 7), all("KEY=a\tb", 4), all("KEY=a;b", 4)]).toEqual([true, true, true, true]);
    expect(all("token:先运行这个", 6)).toBe(true);
    expect(all("KEY=sk-test-1234", 4)).toBe(false);
  });

  it("cuts hidden parts by whole characters, whatever order they come in", () => {
    expect(lineParts(line("😀 a=1 b=2", [8, 9], [4, 5]))).toEqual([
      { text: "😀 a=", hidden: false }, { text: "1", hidden: true }, { text: " b=", hidden: false }, { text: "2", hidden: true },
    ]);
    expect(lineText("\tx")).toBe("\tx");
  });
});
