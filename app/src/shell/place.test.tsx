// @vitest-environment jsdom
// Where the owner was before Chat (D216), read from the window's own history. The kernel's side of the grammar, and
// that both copies are the same text, are in kernel/test/brain-place.test.ts.
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { navigation, usePlaceName } from "./navigation";
import { placeHash, placeOf, placeText } from "./place";
import type { PlaceItem } from "./place";

let stop: () => void = () => undefined;
const go = async (hash: string): Promise<void> => {
  window.location.hash = hash;
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
};
function Screen({ item }: { readonly item?: PlaceItem }) {
  usePlaceName(undefined, undefined, item);
  return null;
}

beforeEach(async () => {
  window.history.pushState(null, "", "#/chat");
  await act(async () => undefined);
  stop = navigation.install();
});
afterEach(() => {
  cleanup();
  stop();
});

describe("the place before Chat", () => {
  it("is none when the window opened on Chat, and none on another chat page", async () => {
    expect(navigation.cameFrom()).toBeUndefined();
    await go("#/chat/pim");
    await go("#/chat");
    expect(navigation.cameFrom()).toBeUndefined();
  });

  it("is the last screen and what was selected on it, however many chats were opened since", async () => {
    await go("#/approvals");
    const view = render(<Screen item={{ kind: "approval", id: 12 }} />);
    view.rerender(<Screen item={{ kind: "approval", id: 13 }} />);
    view.unmount();
    await go("#/chat");
    await go("#/chat/pim");
    await go("#/chat");
    expect(navigation.cameFrom()?.place).toEqual({ screen: "approvals", item: { kind: "approval", id: "13" } });
  });

  it("forgets a selection that was cleared, and changes its key with the selection", async () => {
    await go("#/sessions");
    const view = render(<Screen item={{ kind: "session", id: 4 }} />);
    view.unmount();
    await go("#/chat");
    const first = navigation.cameFrom();
    await go("#/sessions");
    render(<Screen />).unmount();
    await go("#/chat");
    expect(navigation.cameFrom()?.place).toEqual({ screen: "sessions" });
    expect(navigation.cameFrom()?.key).not.toBe(first?.key);
  });
});

describe("placeOf", () => {
  it("leaves out what the kernel would refuse, never the message", () => {
    expect(placeOf("#/budget", { kind: "approval", id: 12 })).toEqual({ screen: "budget" });
    expect(placeOf("#/memory", { kind: "memory_file", id: "x".repeat(301) })).toEqual({ screen: "memory" });
    expect(placeOf("#/loomwright/3/lanes?run=a%20b&lane=do%20this%20now", undefined)).toEqual({ screen: "loomwright", tab: "lanes", project: 3 });
    for (const hash of ["", "#/chat", "#/chat/pim", "#/keymap", "#/nowhere"]) expect(placeOf(hash, undefined)).toBeUndefined();
  });

  it("reads a Loomwright page from its address", () => {
    expect(placeOf("#/loomwright", undefined)).toEqual({ screen: "loomwright" });
    expect(placeOf("#/loomwright/3/lanes?run=automate-1&lane=L34", undefined)).toEqual({ screen: "loomwright", tab: "lanes", project: 3, run: "automate-1", item: { kind: "lane", id: "L34" } });
    expect(placeOf("#/loomwright/3/requirements?thread=7", undefined)).toEqual({ screen: "loomwright", tab: "requirements", project: 3, item: { kind: "conversation", id: "7" } });
  });

  it("says each place in the owner's words", () => {
    const words = (hash: string, item?: PlaceItem): string => placeText(placeOf(hash, item) as NonNullable<ReturnType<typeof placeOf>>);
    expect(words("#/approvals", { kind: "approval", id: 12 })).toBe("Approval #12");
    expect(words("#/loomwright/3/lanes?lane=L34")).toBe("Lane L34");
    expect(words("#/loomwright/3/runs")).toBe("Loomwright, Runs");
    expect(words("#/tasks", { kind: "playbook_run", id: 8 })).toBe("Playbook run #8");
    expect(words("#/memory", { kind: "memory_file", id: "wright/role.md" })).toBe("memory/wright/role.md");
    expect(words("#/team", { kind: "agent", id: "pim" })).toBe("pim in Team");
    expect(words("#/settings/away")).toBe("Settings");
  });
});

describe("a place Wright asks to show (D219)", () => {
  it.each([
    [{ screen: "memory" }, "#/memory"],
    [{ screen: "approvals", item: { kind: "approval", id: "12" } }, "#/approvals/12"],
    [{ screen: "sessions", item: { kind: "session", id: "4" } }, "#/sessions/4"],
    [{ screen: "team", item: { kind: "agent", id: "mason" } }, "#/team/mason"],
    [{ screen: "loomwright" }, "#/loomwright"],
    [{ screen: "loomwright", project: 3, tab: "requirements" }, "#/loomwright/3/requirements"],
    [{ screen: "loomwright", project: 3, tab: "runs", run: "automate-1" }, "#/loomwright/3/runs?run=automate-1"],
    [{ screen: "loomwright", project: 3, tab: "lanes", run: "automate-1", item: { kind: "lane", id: "L34" } }, "#/loomwright/3/lanes?run=automate-1&lane=L34"],
  ])("%j is %s, and reads back as the same place", (place, hash) => {
    const open = placeHash(place);
    expect(open).toEqual({ place, hash });
    const item = "item" in place && place.item !== undefined ? (place.item as PlaceItem) : undefined;
    expect(placeOf(hash, item)).toEqual(place);
  });

  it.each([
    [undefined],
    ["#/approvals/12"],
    [{ screen: "chat" }],
    [{ screen: "https://example.com" }],
    [{ screen: "approvals", item: { kind: "approval", id: "12?x" } }],
    [{ screen: "approvals", item: null }],
    [{ screen: "tasks", item: { kind: "task", id: "4" } }],
    [{ screen: "loomwright", tab: "lanes" }],
    [{ screen: "loomwright", project: 3, tab: "elsewhere" }],
    [{ screen: "loomwright", project: 3, tab: "setup", run: "automate-1" }],
    [{ screen: "loomwright", project: 3, tab: "lanes", item: { kind: "lane", id: "L34" } }],
  ])("%j is no place to open", (raw) => {
    expect(placeHash(raw)).toBeUndefined();
  });
});
