// @vitest-environment jsdom
// The Draft / Live choice on a held playbook enable (phase 8 item 23c, D50):
// Draft preselected, Live's meaning shown before it is chosen, Live only by the
// owner's own pick, both options keyboard-reachable native radios in one
// labelled group. The screen's wiring (what Allow once sends, the keys while a
// radio has focus, the already-Live card) is in ApprovalsScreen.test.tsx.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval, PlaybookListing } from "../../api/contract";
import { ALREADY_LIVE, DRAFT_MEANS, ENABLE_MODE_LEGEND, EnableAlreadyLive, EnableModeChoice, LIVE_MEANS, heldPlaybookIsLive, isEnableApproval } from "./EnableModeChoice";

const ENABLE = "mcp__kernel__kernel_playbook_enable";

function radio(mode: "draft" | "live"): HTMLInputElement {
  return screen.getByTestId(`enable-mode-${mode}`) as HTMLInputElement;
}

function held(payload: unknown): Approval {
  return {
    id: 6,
    requesting_agent: "wright",
    requesting_session: 2,
    action: "kernel_playbook_enable",
    payload,
    requested_at: "2026-12-01T08:00:00.000Z",
    status: "pending",
    decision: null,
    decided_by: null,
    decided_at: null,
    playbook: null,
  };
}

function listing(id: number, mode: string): PlaybookListing {
  return { id, mode } as unknown as PlaybookListing;
}

afterEach(cleanup);

describe("EnableModeChoice", () => {
  it("Draft is preselected: with no choice made, Draft is checked and Live is not", () => {
    render(<EnableModeChoice onChange={() => {}} />);
    expect(radio("draft").checked).toBe(true);
    expect(radio("live").checked).toBe(false);
  });

  it("says what Live means before Live is chosen, and what Draft means", () => {
    render(<EnableModeChoice onChange={() => {}} />);
    const group = screen.getByTestId("enable-mode");
    expect(group.textContent).toContain(LIVE_MEANS);
    expect(group.textContent).toContain(DRAFT_MEANS);
    expect(LIVE_MEANS).toContain("acts for real");
    expect(LIVE_MEANS).toContain("go through the approval gate instead of being recorded as drafts");
  });

  it("is one labelled group of two native radios sharing a name, each focusable (Tab reaches the group; arrows move inside it natively)", () => {
    render(<EnableModeChoice onChange={() => {}} />);
    const group = screen.getByRole("group", { name: ENABLE_MODE_LEGEND });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    const [draft, live] = radios as [HTMLInputElement, HTMLInputElement];
    expect(draft.name).not.toBe("");
    expect(live.name).toBe(draft.name);
    expect(screen.getByRole("radio", { name: /^Draft/ })).toBe(draft);
    expect(screen.getByRole("radio", { name: /^Live/ })).toBe(live);
    for (const r of radios) {
      expect(r.getAttribute("tabindex")).toBeNull();
      expect((r as HTMLInputElement).disabled).toBe(false);
      r.focus();
      expect(document.activeElement).toBe(r);
    }
  });

  it("picking Live reports live and checks it; picking Draft back reports draft", () => {
    const onChange = vi.fn();
    const { rerender } = render(<EnableModeChoice onChange={onChange} />);
    fireEvent.click(radio("live"));
    expect(onChange).toHaveBeenLastCalledWith("live");
    rerender(<EnableModeChoice value="live" onChange={onChange} />);
    expect(radio("live").checked).toBe(true);
    expect(radio("draft").checked).toBe(false);
    fireEvent.click(radio("draft"));
    expect(onChange).toHaveBeenLastCalledWith("draft");
  });

  it("two groups on one page never share a name (each approval's choice is its own)", () => {
    render(
      <>
        <EnableModeChoice onChange={() => {}} />
        <EnableModeChoice onChange={() => {}} />
      </>,
    );
    const names = new Set(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).name));
    expect(names.size).toBe(2);
  });

  it("disabled while a decision is in flight: neither option can change", () => {
    render(<EnableModeChoice onChange={() => {}} disabled />);
    expect(radio("draft").disabled).toBe(true);
    expect(radio("live").disabled).toBe(true);
  });
});

describe("EnableAlreadyLive", () => {
  it("says the playbook is already Live and offers no choice", () => {
    render(<EnableAlreadyLive />);
    expect(screen.getByTestId("enable-mode-already-live").textContent).toBe(ALREADY_LIVE);
    expect(ALREADY_LIVE).toContain("already Live");
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });
});

describe("isEnableApproval / heldPlaybookIsLive", () => {
  const enable = held({ tool: ENABLE, input: { id: 3, idempotency_key: "k" }, cwd: "/" });

  it("only a payload whose tool is the enable is an enable", () => {
    expect(isEnableApproval(enable)).toBe(true);
    for (const payload of [{ tool: "mcp__kernel__kernel_agent_create", input: {} }, { tool: "Bash", command: "git push" }, ENABLE, null, { input: { id: 3 } }]) {
      expect(isEnableApproval(held(payload))).toBe(false);
    }
  });

  it("is true only when the listing has the held playbook and its mode is live", () => {
    expect(heldPlaybookIsLive(enable, [listing(3, "live")])).toBe(true);
    expect(heldPlaybookIsLive(enable, [listing(3, "draft")])).toBe(false);
    expect(heldPlaybookIsLive(enable, [listing(4, "live")])).toBe(false);
    expect(heldPlaybookIsLive(enable, undefined)).toBe(false);
    expect(heldPlaybookIsLive(held({ tool: "Bash", input: { id: 3 } }), [listing(3, "live")])).toBe(false);
  });

  it("never reads live from the payload or anything it says: an input claiming mode live is not a live playbook", () => {
    const claims = held({ tool: ENABLE, input: { id: 3, idempotency_key: "k", mode: "live" }, cwd: "/", mode: "live" });
    expect(heldPlaybookIsLive(claims, [listing(3, "draft")])).toBe(false);
    expect(heldPlaybookIsLive(claims, undefined)).toBe(false);
  });
});
