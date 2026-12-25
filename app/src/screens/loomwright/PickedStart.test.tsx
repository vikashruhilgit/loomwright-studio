// @vitest-environment jsdom
// D194: ticking requirements and starting them from the Requirements tab. One button, named for what it does; a folder's
// tick leaves out what looks built; what can't start has no tick and says why; and no command is ever left for the owner.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LoomwrightActionStartBody, RequirementFacts, RequirementFile, RequirementsResponse, StartOutlook } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { forgetStarts } from "./PageStart";
import { pickedWords } from "./PickedStart";
import { RequirementsTab } from "./RequirementsTab";
import { AT, entry, refused, workspace } from "./test-fixtures";

afterEach(() => {
  cleanup();
  forgetStarts();
  window.location.hash = "";
});

const R = ".supervisor/requirements";
const file = (name: string, facts: Partial<RequirementFacts> = {}): RequirementFile => ({
  path: `${R}/${name}.md`, title: name, place: "meta", local: "same", size: 1, board: null,
  facts: { run_check: null, run_checked_in: null, status: "open", queued_in: null, note: false, lacks: [], built_by: null, draft: null, ...facts },
});
const JOIN: StartOutlook = { how: "join", run_id: "automate-1", limit: 43, room: 14, why: null };
const NEW: StartOutlook = { how: "new", run_id: null, limit: null, room: null, why: null };

function kernel(over: Partial<RequirementsResponse> = {}): FakeBridge & { body: RequirementsResponse; starts: LoomwrightActionStartBody[]; answer: { status: string; outcome: string | null } } {
  const fake = fakeBridge() as ReturnType<typeof kernel>;
  fake.starts = [];
  fake.answer = { status: "done", outcome: "queued: run queue 7, m's run" };
  fake.body = {
    workspace_id: 5, meta: null, plans: [], proposed: [], drafts: [], checkout_error: null, truncated: false, board_read: true, threads: [], start: NEW, waiting: [],
    requirements: [file("a/01-one"), file("a/02-two"), file("a/03-built", { built_by: { number: 1258, title: "x" } }), file("b/01-loose", { lacks: ["touches"] })],
    ...over,
  };
  fake.route("GET /loomwright/workspaces/:id/requirements", () => ok(fake.body));
  fake.route("GET /loomwright/workspaces/:id/manager", () => ok({ workspace_id: 5, manager: "m", set_at: AT, status: { state: "assigned", manager: "m", set_at: AT } }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("POST /loomwright/workspaces/:id/actions/:action/start", (req) => {
    fake.starts.push(req.body as LoomwrightActionStartBody);
    return ok({ mode: "auto", step: null, deduped: false, run: { id: 9, workspace_id: 5, action: "automate", approval_id: 3, session_id: null, ...fake.answer } });
  });
  return fake;
}

const mount = (fake: FakeBridge) => render(<RequirementsTab api={fake.bridge} workspace={5} data={workspace(5, { repo: "o/r", actions: [entry("automate", { mode: "auto" })] })} reload={() => undefined} action={null} args={{}} pollMs={10_000} query="" />);
const tick = (name: string): HTMLInputElement => screen.getByRole("checkbox", { name });
const words = (): string | null => screen.getByTestId("lw-req-dock-words").textContent;
const press = async (): Promise<void> => {
  await waitFor(() => expect((screen.getByTestId("lw-req-dock-start") as HTMLButtonElement).disabled).toBe(false));
  await act(async () => void fireEvent.click(screen.getByTestId("lw-req-dock-start")));
};

describe("ticking items", () => {
  it("a folder's tick leaves out what looks built, and starts exactly the ticked files", async () => {
    const fake = kernel();
    mount(fake);
    await screen.findByTestId("lw-req-ready");
    expect(screen.queryByTestId("lw-req-dock")).toBeNull();
    fireEvent.click(tick("Every item in a"));
    expect([tick("a/01-one"), tick("a/02-two"), tick("a/03-built")].map((t) => t.checked)).toEqual([true, true, false]);
    expect(screen.getByTestId("lw-req-dock-count").textContent).toBe("2 items ticked");
    expect(words()).toBe("A new run works through all 2.");
    expect(screen.getByTestId("lw-req-dock-start").textContent).toBe("Start a run");
    fake.body = { ...fake.body, waiting: [1, 2].map((n) => ({ path: `${R}/a/0${n}-${n === 1 ? "one" : "two"}.md`, queue_id: 7 })) };
    await press();
    expect(fake.starts).toEqual([{ args: [], items: [`${R}/a/01-one.md`, `${R}/a/02-two.md`] }]);
    // Taken: the ticks are gone, the items show where they wait, and neither can be started twice.
    await waitFor(() => expect(within(screen.getByTestId("lw-req-queued")).getAllByTestId("lw-req-file")).toHaveLength(2));
    expect(screen.queryByTestId("lw-req-dock-count")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "a/01-one" })).toBeNull();
    expect(screen.getByTestId("loomwright-plan-start-outcome").textContent).toContain("Queued");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("lw-req-dock")).toBeNull();
  });

  it("the owner can still tick one that looks built, and a folder shows it is partly ticked", async () => {
    mount(kernel());
    await screen.findByTestId("lw-req-ready");
    fireEvent.click(tick("a/03-built"));
    expect(tick("Every item in a").indeterminate).toBe(true);
    expect(screen.getByTestId("lw-req-dock-count").textContent).toBe("1 item ticked");
    fireEvent.click(tick("Every item in a"));
    expect(screen.getByTestId("lw-req-dock-count").textContent).toBe("3 items ticked");
    fireEvent.click(tick("Every item in a"));
    expect(screen.queryByTestId("lw-req-dock")).toBeNull();
  });

  it("the options go with a new run", async () => {
    const fake = kernel();
    mount(fake);
    await screen.findByTestId("lw-req-ready");
    fireEvent.click(tick("Every item in a"));
    fireEvent.click(screen.getByTestId("lw-req-dock-options"));
    fireEvent.change(screen.getByTestId("loomwright-start-limit"), { target: { value: "1" } });
    expect(words()).toBe("Your limit lets the new run work through 1 of these 2.");
    await press();
    expect(fake.starts[0]?.args).toEqual(["--limit", "1"]);
  });
});

describe("a run is going", () => {
  it("adds to it, says what room its limit leaves, and holds back what it won't take, with the reason", async () => {
    const fake = kernel({ start: JOIN });
    fake.answer = { status: "done", outcome: "added: Added 1 item to the running run automate-1; it starts as lanes free up." };
    mount(fake);
    await screen.findByTestId("lw-req-ready");
    expect(screen.queryByRole("checkbox", { name: "b/01-loose" })).toBeNull();
    expect(screen.getByTestId("lw-req-blocked").textContent).toContain("Doesn't say which files it changes, so the running run won't take it.");
    fireEvent.click(tick("a/01-one"));
    expect(words()).toBe("The run's limit is 43 items, which leaves room for 14 more.");
    expect(screen.getByTestId("lw-req-dock-start").textContent).toBe("Add to the current run");
    expect(screen.queryByTestId("lw-req-dock-options")).toBeNull();
    await press();
    expect(fake.starts).toEqual([{ args: [], items: [`${R}/a/01-one.md`] }]);
    await screen.findByText(/^Added 1 item to the running run/);
  });

  it("a refusal keeps the ticks and shows the kernel's own words", async () => {
    const fake = kernel();
    fake.route("POST /loomwright/workspaces/:id/actions/:action/start", () => refused(409, "items_not_ready", '"a/01-one" is already done. Nothing started.'));
    mount(fake);
    await screen.findByTestId("lw-req-ready");
    fireEvent.click(tick("a/01-one"));
    await press();
    expect((await screen.findByTestId("loomwright-plan-start-outcome")).textContent).toBe('"a/01-one" is already done. Nothing started.');
    expect(tick("a/01-one").checked).toBe(true);
  });

  it("counts the room in words", () => {
    expect(pickedWords(14, JOIN, null)).toBe("The run's limit is 43 items, which leaves room for 14 more. These just fit.");
    expect(pickedWords(16, JOIN, null)).toBe("The run's limit is 43 items, which leaves room for 14. It takes all 16, but won't start 2 of them unless the limit is raised.");
    expect(pickedWords(1, { ...JOIN, room: 0 }, null)).toBe("The run is at its limit of 43 items, so it takes this one but won't start it unless the limit is raised.");
    expect(pickedWords(2, { ...JOIN, limit: null, room: null }, null)).toBe("They start in the current run as lanes free up.");
    expect(pickedWords(1, { how: "wait", run_id: "x", limit: null, room: null, why: "The running run x builds waves." }, null)).toBe("The running run x builds waves. A new run works on it.");
  });
});

describe("looks already built", () => {
  it("links the PR and opens a worded check with the product owner; no command is on screen", async () => {
    const fake = kernel();
    const { container } = mount(fake);
    await screen.findByTestId("lw-req-ready");
    expect(container.textContent).not.toMatch(/\/backlog|--verify/);
    expect(within(screen.getByTestId("lw-req-built")).getByRole("button", { name: "PR 1258" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("lw-req-check-built"));
    expect((screen.getByTestId("lw-req-new-text") as HTMLTextAreaElement).value).toMatch(/^Is this already built\? PR 1258 may have built it\./);
    expect((screen.getByTestId("lw-req-brainstorm") as HTMLInputElement).checked).toBe(false);
  });
});
