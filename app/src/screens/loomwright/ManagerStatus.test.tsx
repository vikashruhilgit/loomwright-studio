// @vitest-environment jsdom
// lq2: the project's Manager status line above the tabs: its words for each kernel state, its two links (the chat, the
// approval card) and its two owner actions (Ask Wright again, Make <name> the Manager), each the owner's route only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectManagerResponse, ProjectManagerStatus } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { ManagerStatus, managerLine } from "./ManagerStatus";

afterEach(cleanup);

const answer = (status: ProjectManagerStatus, manager: string | null = null): ProjectManagerResponse => ({ workspace_id: 1, manager, set_at: null, status });

describe("managerLine", () => {
  it("says each state in words, with the chat link while Wright drafts and the card link while a draft waits", () => {
    expect(managerLine({ state: "none", last_offer: null }, null).text).toMatch(/Switching automation on .* asks Wright to draft one/);
    expect(managerLine({ state: "none", last_offer: null }, null).action).toBeUndefined();
    expect(managerLine({ state: "drafting", offer_queue_id: 9410, offered_at: "t", thread_id: 12 }, null)).toEqual({
      text: "Manager: Wright is drafting one for you.",
      link: { href: "#/chat", label: "Open the chat (thread 12)" },
    });
    expect(managerLine({ state: "draft_waiting", approval_id: 90, name: "LW Manager", agent: "lw-manager" }, null).link).toEqual({ href: "#/approvals/90", label: "Approve LW Manager in Approvals (#90)" });
    expect(managerLine({ state: "assigned", manager: "lw-manager", set_at: "t" }, "lw-manager").text).toMatch(/^Manager: lw-manager\./);
    expect(managerLine({ state: "draft_approved", approval_id: 90, agent: "lw-manager", name: "LW Manager" }, null).action).toBe("assign");
    // After a denied draft (or a turn with none) the owner can ask again; nothing does it by itself.
    expect(managerLine({ state: "none", last_offer: { queue_id: 9410, offered_at: "t", ended: "denied" } }, null)).toMatchObject({ text: expect.stringMatching(/declined/), action: "offer" });
    expect(managerLine({ state: "none", last_offer: { queue_id: 9410, offered_at: "t", ended: "no_draft" } }, null).action).toBe("offer");
    // A kernel that sends no status: the slot alone.
    expect(managerLine(undefined, "x").text).toBe("Manager: x.");
  });
});

describe("ManagerStatus", () => {
  it("shows the waiting draft's approval link", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/manager", () => ok(answer({ state: "draft_waiting", approval_id: 90, name: "LW Manager", agent: "lw-manager" })));
    render(<ManagerStatus api={fake.bridge} workspace={1} pollMs={10_000} />);
    const link = await screen.findByTestId("loomwright-manager-link");
    expect(link.getAttribute("href")).toBe("#/approvals/90");
    expect(link.textContent).toBe("Approve LW Manager in Approvals (#90)");
    expect(screen.queryByTestId("loomwright-manager-action")).toBeNull();
  });

  it("Ask Wright again posts the owner's offer route once, then reads again", async () => {
    const fake = fakeBridge();
    let state: ProjectManagerStatus = { state: "none", last_offer: { queue_id: 9410, offered_at: "t", ended: "denied" } };
    fake.route("GET /loomwright/workspaces/:id/manager", () => ok(answer(state)));
    fake.route("POST /loomwright/workspaces/:id/manager/offer", () => {
      state = { state: "drafting", offer_queue_id: 9411, offered_at: "t", thread_id: null };
      return ok(answer(state));
    });
    render(<ManagerStatus api={fake.bridge} workspace={1} pollMs={10_000} />);
    fireEvent.click(await screen.findByTestId("loomwright-manager-action"));
    await waitFor(() => expect(screen.getByTestId("loomwright-manager").getAttribute("data-state")).toBe("drafting"));
    expect(fake.requests.filter((r) => r.req.method === "POST").map((r) => r.req.path)).toEqual(["/loomwright/workspaces/:id/manager/offer"]);
  });

  it("Make <name> the Manager puts the drafted crew member in the slot", async () => {
    const fake = fakeBridge();
    let state: ProjectManagerStatus = { state: "draft_approved", approval_id: 90, agent: "lw-manager", name: "LW Manager" };
    fake.route("GET /loomwright/workspaces/:id/manager", () => ok(answer(state)));
    fake.route("PUT /loomwright/workspaces/:id/manager", (req) => {
      expect(req.body).toEqual({ agent: "lw-manager" });
      state = { state: "assigned", manager: "lw-manager", set_at: "t" };
      return ok(answer(state, "lw-manager"));
    });
    render(<ManagerStatus api={fake.bridge} workspace={1} pollMs={10_000} />);
    const button = await screen.findByTestId("loomwright-manager-action");
    expect(button.textContent).toContain("Make LW Manager the Manager");
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId("loomwright-manager").getAttribute("data-state")).toBe("assigned"));
  });
});

describe("Use <name> (owner, 2026-12-06: assign an existing Manager to another project)", () => {
  it("in state none lists each candidate the kernel sends, existing Managers with their count, and assigns one through the slot write", async () => {
    const fake = fakeBridge();
    let state: ProjectManagerStatus = {
      state: "none",
      last_offer: null,
      candidates: [
        { agent: "lw-manager", name: "LW Manager", manages: 1 },
        { agent: "quiet", name: "Quiet", manages: 0 },
      ],
    };
    fake.route("GET /loomwright/workspaces/:id/manager", () => ok(answer(state)));
    fake.route("PUT /loomwright/workspaces/:id/manager", (req) => {
      expect(req.body).toEqual({ agent: "lw-manager" });
      state = { state: "assigned", manager: "lw-manager", set_at: "t" };
      return ok(answer(state, "lw-manager"));
    });
    render(<ManagerStatus api={fake.bridge} workspace={2} pollMs={10_000} />);
    const buttons = await screen.findAllByTestId("loomwright-manager-use");
    expect(buttons.map((b) => b.textContent)).toEqual(["Use LW Manager (manages 1)", "Use Quiet"]);
    fireEvent.click(buttons[0] as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("loomwright-manager").getAttribute("data-state")).toBe("assigned"));
    expect(fake.requests.filter((r) => r.req.method === "PUT").map((r) => r.req.path)).toEqual(["/loomwright/workspaces/:id/manager"]);
    expect(screen.queryByTestId("loomwright-manager-use")).toBeNull();
  });

  it("shows the kernel's refusal in words when the slot write is refused, and keeps Ask Wright again beside the choices after a denied draft", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/manager", () =>
      ok(answer({ state: "none", last_offer: { queue_id: 1, offered_at: "t", ended: "denied" }, candidates: [{ agent: "lw-manager", name: "LW Manager", manages: 1 }] })),
    );
    fake.route("PUT /loomwright/workspaces/:id/manager", () => ({ ok: false, status: 409, body: { error: "manager_scope_too_broad", message: "lw-manager's charter grants what a Manager may not: never: git_push" } }));
    render(<ManagerStatus api={fake.bridge} workspace={2} pollMs={10_000} />);
    expect((await screen.findByTestId("loomwright-manager-action")).textContent).toContain("Ask Wright again");
    fireEvent.click(await screen.findByTestId("loomwright-manager-use"));
    expect((await screen.findByTestId("loomwright-manager-problem")).textContent).toMatch(/never: git_push/);
  });
});

describe("the Run settings link (lq5)", () => {
  it("shows with none (Pick one) and assigned (Change it), linking the Run settings tab, and is absent while a draft is under way", async () => {
    const cases: [ProjectManagerStatus, string | null, string | null][] = [
      [{ state: "none", last_offer: null }, null, "Pick one in Run settings"],
      [{ state: "assigned", manager: "lw-manager", set_at: "t" }, "lw-manager", "Change it in Run settings"],
      [{ state: "drafting", offer_queue_id: 1, offered_at: "t", thread_id: null }, null, null],
      [{ state: "draft_waiting", approval_id: 90, name: "LW Manager", agent: "lw-manager" }, null, null],
      [{ state: "draft_approved", approval_id: 90, agent: "lw-manager", name: "LW Manager" }, null, null],
    ];
    for (const [status, manager, words] of cases) {
      const fake = fakeBridge();
      fake.route("GET /loomwright/workspaces/:id/manager", () => ok(answer(status, manager)));
      const { unmount } = render(<ManagerStatus api={fake.bridge} workspace={7} pollMs={10_000} />);
      await waitFor(() => expect(screen.getByTestId("loomwright-manager").getAttribute("data-state")).toBe(status.state));
      const link = screen.queryByTestId("loomwright-manager-settings");
      if (words === null) expect(link, status.state).toBeNull();
      else {
        expect(link?.textContent, status.state).toBe(words);
        expect(link?.getAttribute("href"), status.state).toBe("#/loomwright/7/run-settings");
      }
      unmount();
    }
  });
});
