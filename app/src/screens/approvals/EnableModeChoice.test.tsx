// @vitest-environment jsdom
// The Draft / Live choice on a held playbook enable (phase 8 item 23c, D50):
// Draft preselected, Live's meaning shown before it is chosen, Live only by the
// owner's own pick, both options keyboard-reachable native radios in one
// labelled group. The screen's wiring (what Allow once sends, the keys while a
// radio has focus, the already-Live card) is in ApprovalsScreen.test.tsx.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval, PlaybookListing } from "../../api/contract";
import { ALREADY_LIVE, DRAFT_MEANS, ENABLE_MODE_LEGEND, EnableAlreadyLive, EnableModeChoice, EnableModeUnknown, LIVE_MEANS, MODE_UNREAD, READING_MODE, heldEnableMode, isEnableApproval } from "./EnableModeChoice";
import type { PlaybooksRead } from "./EnableModeChoice";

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

describe("EnableModeUnknown", () => {
  it("while reading, and when unread, says the mode is unknown, offers no choice and claims nothing is sent", () => {
    const { unmount } = render(<EnableModeUnknown reading />);
    expect(screen.getByTestId("enable-mode-reading").textContent).toBe(READING_MODE);
    expect(screen.queryAllByRole("radio")).toEqual([]);
    unmount();
    render(<EnableModeUnknown reading={false} />);
    expect(screen.getByTestId("enable-mode-unread").textContent).toBe(MODE_UNREAD);
    expect(screen.queryAllByRole("radio")).toEqual([]);
    for (const text of [READING_MODE, MODE_UNREAD]) expect(text).not.toContain("Nothing is sent");
  });
});

describe("isEnableApproval / heldEnableMode", () => {
  const enable = held({ tool: ENABLE, input: { id: 3, idempotency_key: "k" }, cwd: "/" });
  const read = (playbooks: readonly PlaybookListing[] | undefined, over: Partial<PlaybooksRead> = {}): PlaybooksRead => ({ playbooks, loading: false, failed: false, ...over });

  it("only a payload whose tool is the enable is an enable", () => {
    expect(isEnableApproval(enable)).toBe(true);
    for (const payload of [{ tool: "mcp__kernel__kernel_agent_create", input: {} }, { tool: "Bash", command: "git push" }, ENABLE, null, { input: { id: 3 } }]) {
      expect(isEnableApproval(held(payload))).toBe(false);
    }
  });

  it("is draft or live only when the listing has the held playbook in that mode", () => {
    expect(heldEnableMode(enable, read([listing(3, "live")]))).toBe("live");
    expect(heldEnableMode(enable, read([listing(3, "draft")]))).toBe("draft");
    expect(heldEnableMode(held({ tool: "Bash", input: { id: 3 } }), read([listing(3, "live")]))).toBeUndefined();
  });

  it("a listing not yet answered, failed, lacking the playbook, or naming another mode is never draft", () => {
    expect(heldEnableMode(enable, read(undefined, { loading: true }))).toBe("reading");
    expect(heldEnableMode(enable, read(undefined))).toBe("reading");
    expect(heldEnableMode(enable, read(undefined, { failed: true }))).toBe("unread");
    expect(heldEnableMode(enable, read(undefined, { failed: true, loading: true }))).toBe("reading");
    expect(heldEnableMode(enable, read([listing(4, "draft")]))).toBe("unread");
    expect(heldEnableMode(enable, read([listing(4, "draft")], { loading: true }))).toBe("reading");
    expect(heldEnableMode(enable, read([listing(3, "something")]))).toBe("unread");
    expect(heldEnableMode(held({ tool: ENABLE, input: { idempotency_key: "k" } }), read([listing(3, "draft")]))).toBe("unread");
  });

  it("a failed read never trusts the last good list the store keeps beside it: unread, or reading while a retry is in flight", () => {
    expect(heldEnableMode(enable, read([listing(3, "draft")], { failed: true, loading: false }))).toBe("unread");
    expect(heldEnableMode(enable, read([listing(3, "live")], { failed: true, loading: false }))).toBe("unread");
    expect(heldEnableMode(enable, read([listing(3, "draft")], { failed: true, loading: true }))).toBe("reading");
    // An ordinary refetch of a good list (no failure) keeps what the list says: no flicker.
    expect(heldEnableMode(enable, read([listing(3, "draft")], { loading: true }))).toBe("draft");
    expect(heldEnableMode(enable, read([listing(3, "live")], { loading: true }))).toBe("live");
  });

  it("never reads live from the payload or anything it says: an input claiming mode live is not a live playbook", () => {
    const claims = held({ tool: ENABLE, input: { id: 3, idempotency_key: "k", mode: "live" }, cwd: "/", mode: "live" });
    expect(heldEnableMode(claims, read([listing(3, "draft")]))).toBe("draft");
    expect(heldEnableMode(claims, read(undefined, { failed: true }))).toBe("unread");
  });
});
