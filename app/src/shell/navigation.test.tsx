// @vitest-environment jsdom
// The window's one history (D191), on jsdom's real `window.history`: steps, view state, drafts, a place that has gone,
// and the ways to move (the title bar's control, ⌘[ and ⌘], a mouse's buttons, the swipe).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommandRegistry } from "../commands/registry";
import { fakeBridge } from "../store/fake-bridge";
import { BACK_COMMAND_ID, FORWARD_COMMAND_ID, NavBack, NavNotice, NavStatus, useNavigationInputs } from "./NavBack";
import { HISTORY_LIMIT, navigation, useDraft, useGoneAfterReturn, useKept, usePlaceName } from "./navigation";
import { placeName } from "./place-name";

let stop: () => void = () => undefined;

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
};
const go = async (hash: string): Promise<void> => {
  window.location.hash = hash;
  await settle();
};
const back = async (): Promise<void> => {
  act(() => void navigation.back());
  await settle();
};
const forward = async (): Promise<void> => {
  act(() => void navigation.forward());
  await settle();
};
const shown = () => navigation.snapshot();

beforeEach(async () => {
  window.history.pushState(null, "", "#/chat");
  await settle();
  stop = navigation.install();
});
afterEach(() => {
  cleanup();
  stop();
});

describe("steps", () => {
  it("starts with nowhere to go, and says so by offering nothing", () => {
    expect(shown()).toEqual({ back: null, forward: null, returnedTo: null, notice: null });
    expect(navigation.back()).toBe(false);
    expect(navigation.forward()).toBe(false);
  });

  it("goes several steps back and forward, naming each place", async () => {
    await go("#/loomwright/1/lanes");
    await go("#/loomwright/1/lanes?lane=L31&run=automate-1");
    await go("#/approvals/130");
    expect(shown().back).toBe("Lane L31");
    await back();
    expect(window.location.hash).toBe("#/loomwright/1/lanes?lane=L31&run=automate-1");
    expect(shown()).toMatchObject({ back: "Lanes", forward: "Approval #130", returnedTo: "Lane L31" });
    await back();
    await back();
    expect(window.location.hash).toBe("#/chat");
    expect(shown()).toMatchObject({ back: null, forward: "Lanes" });
    await forward();
    await forward();
    await forward();
    expect(window.location.hash).toBe("#/approvals/130");
    expect(shown().forward).toBeNull();
  });

  it("drops the steps ahead when the owner goes somewhere new", async () => {
    await go("#/tasks");
    await go("#/memory");
    await back();
    await go("#/team");
    expect(shown()).toMatchObject({ back: "Tasks", forward: null });
  });

  it("passes over the same place opened twice", async () => {
    await go("#/tasks");
    window.history.pushState(null, "", "#/tasks");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(shown().back).toBe("Chat");
  });

  it("moves one step when Back is pressed twice before the browser answers", async () => {
    await go("#/tasks");
    await go("#/memory");
    act(() => {
      navigation.back();
      navigation.back();
    });
    await settle();
    expect(window.location.hash).toBe("#/tasks");
  });

  it("keeps at most the browser's own number of steps", async () => {
    for (let i = 1; i <= HISTORY_LIMIT + 5; i += 1) {
      window.history.pushState(null, "", `#/approvals/${i}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
    let n = 0;
    while (shown().back !== null && n < 80) {
      await back();
      n += 1;
    }
    expect(n).toBe(HISTORY_LIMIT - 1);
  });

  it("makes a click-through view a step, and the breadcrumb goes up the same step", async () => {
    await go("#/tasks");
    act(() => navigation.open("task:9"));
    act(() => navigation.name("Task #9", undefined));
    expect(shown().back).toBe("Tasks");
    expect(navigation.up("")).toBe(true);
    await settle();
    expect(shown()).toMatchObject({ back: "Chat", forward: "Task #9" });
    expect(navigation.up(""), "nothing opened this view").toBe(false);
  });
});

describe("what a step keeps", () => {
  function Filter() {
    const [filter, setFilter] = useKept("list:filter", "all");
    return <button onClick={() => setFilter("failed")}>{filter}</button>;
  }
  it("puts the view state back on return, and starts a fresh visit from its default", async () => {
    await go("#/sessions");
    const first = render(<Filter />);
    fireEvent.click(screen.getByRole("button"));
    first.unmount();
    await go("#/approvals/1");
    await back();
    const again = render(<Filter />);
    expect(screen.getByRole("button").textContent).toBe("failed");
    again.unmount();
    await go("#/chat");
    await go("#/sessions");
    render(<Filter />);
    expect(screen.getByRole("button").textContent).toBe("all");
  });

  it("restarts when the same component shows something else", () => {
    function Of({ id }: { readonly id: string }) {
      const [open, setOpen] = useKept(`row:${id}`, false);
      return <button onClick={() => setOpen(true)}>{String(open)}</button>;
    }
    const { rerender } = render(<Of id="a" />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("button").textContent).toBe("true");
    rerender(<Of id="b" />);
    expect(screen.getByRole("button").textContent).toBe("false");
    rerender(<Of id="a" />);
    expect(screen.getByRole("button").textContent, "each subject's own").toBe("true");
  });

  function Note({ onSet }: { readonly onSet?: (set: (v: string) => void) => void }) {
    const [text, setText] = useDraft("note:L31", "");
    onSet?.(setText);
    return <textarea value={text} onChange={(e) => setText(e.target.value)} />;
  }
  it("keeps a half-written note by what it is about, however the owner comes back, until it is sent", async () => {
    const first = render(<Note />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "half a thought" } });
    first.unmount();
    await go("#/memory");
    let sent: (v: string) => void = () => undefined;
    const second = render(<Note onSet={(set) => (sent = set)} />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("half a thought");
    second.unmount();
    act(() => sent(""));
    render(<Note />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  it("keeps nothing once the window's history has ended", () => {
    const first = render(<Note />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
    first.unmount();
    stop();
    stop = navigation.install();
    render(<Note />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  it("puts the scroll and the folds back, and focuses the link left from but never a button", async () => {
    const page = document.createElement("div");
    page.className = "content";
    document.body.append(page);
    const draw = (): void => {
      page.innerHTML = '<div data-testid="screen-x"><details data-testid="d"><summary>s</summary></details><a data-testid="l" href="#/approvals/1">card</a><button data-testid="b">Approve</button></div>';
    };
    try {
      draw();
      page.scrollTop = 320;
      (page.querySelector("details") as HTMLDetailsElement).open = true;
      (page.querySelector("a") as HTMLElement).focus();
      await go("#/approvals/1");
      draw();
      await back();
      await waitFor(() => expect(document.activeElement).toBe(page.querySelector("a")));
      expect(page.scrollTop).toBe(320);
      expect((page.querySelector("details") as HTMLDetailsElement).open).toBe(true);
      (page.querySelector("button") as HTMLElement).focus();
      await go("#/approvals/1");
      draw();
      await back();
      await waitFor(() => expect(document.activeElement).toBe(page.querySelector('[data-testid="screen-x"]')), { timeout: 3000 });
    } finally {
      page.remove();
    }
  });
});

describe("names", () => {
  it("names the row the owner left from, and the project when it differs", async () => {
    await go("#/loomwright/1/lanes");
    act(() => navigation.name(undefined, "studio-sandbox"));
    const row = document.createElement("div");
    row.dataset.navPlace = "Lane L31";
    row.innerHTML = '<a href="#/approvals/130">card</a>';
    document.body.append(row);
    fireEvent.click(row.querySelector("a") as HTMLElement);
    window.location.hash = "#/approvals/130";
    await settle();
    row.remove();
    expect(shown().back).toBe("Lane L31");
    await go("#/loomwright/2/lanes");
    act(() => navigation.name(undefined, "other"));
    await back();
    expect(shown().forward).toBe("Lanes");
  });

  it.each([
    ["", "Chat"],
    ["#/health/disk", "Disk"],
    ["#/loomwright", "Loomwright"],
    ["#/loomwright/1/runs", "Runs"],
    ["#/sessions/7", "Session #7"],
    ["#/no-such-screen", "Chat"],
    ["#/constructor", "Chat"],
  ])("reads %s as %s", (hash, name) => expect(placeName(hash)).toBe(name));
});

describe("a place that has gone", () => {
  function Card({ gone }: { readonly gone: boolean }) {
    useGoneAfterReturn(gone ? "gone" : "here", () => navigation.fallBack("#/approvals", "Card #130 is no longer there."));
    return <NavNotice />;
  }
  it("lands on the nearest parent and says why, after a return only", async () => {
    await go("#/approvals/130");
    const first = render(<Card gone />);
    expect(window.location.hash, "a fresh visit is the page's own to explain").toBe("#/approvals/130");
    first.unmount();
    await go("#/memory");
    await back();
    render(<Card gone />);
    await settle();
    expect(window.location.hash).toBe("#/approvals");
    expect(screen.getByTestId("nav-notice").textContent).toContain("Card #130 is no longer there.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("nav-notice")).toBeNull();
  });
});

describe("the controls", () => {
  const registry = createCommandRegistry();
  let swipe: (d: "back" | "forward") => void = () => undefined;
  const base = fakeBridge().bridge;
  const api = { ...base, onHistorySwipe: (l: (d: "back" | "forward") => void) => ((swipe = l), () => undefined) };
  function Shell({ name }: { readonly name?: string }) {
    useNavigationInputs(api, registry);
    usePlaceName(name);
    const [n] = useState(0);
    return (
      <>
        <NavBack />
        <NavStatus />
        {n}
      </>
    );
  }

  it("draws no Back when there is nowhere to go, then one that says where, and says where it landed", async () => {
    render(<Shell />);
    expect(screen.queryByTestId("nav-back")).toBeNull();
    await go("#/memory");
    const button = screen.getByRole("button", { name: "Back to Chat" });
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Meta+[");
    fireEvent.click(button);
    await settle();
    expect(window.location.hash).toBe("#/chat");
    expect(screen.getByTestId("nav-returned").textContent).toBe("Back at Chat");
    expect(screen.queryByTestId("nav-back")).toBeNull();
  });

  it("offers Back and Forward as commands only when there is somewhere to go", async () => {
    render(<Shell />);
    const command = (id: string) => registry.list().find((c) => c.id === id);
    expect(command(BACK_COMMAND_ID)?.enabled?.()).toBe(false);
    await go("#/memory");
    expect(command(BACK_COMMAND_ID)?.enabled?.()).toBe(true);
    expect(command(BACK_COMMAND_ID)?.notWhileTyping).toBe(true);
    expect(command(FORWARD_COMMAND_ID)?.enabled?.()).toBe(false);
  });

  it("moves one step for a mouse's back button and for a swipe, and not under a dialog", async () => {
    render(<Shell />);
    await go("#/memory");
    await go("#/team");
    fireEvent.mouseDown(document.body, { button: 3 });
    fireEvent.mouseUp(document.body, { button: 3 });
    await settle();
    expect(window.location.hash).toBe("#/memory");
    act(() => swipe("forward"));
    await settle();
    expect(window.location.hash).toBe("#/team");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    act(() => swipe("back"));
    fireEvent.mouseUp(document.body, { button: 3 });
    await settle();
    dialog.remove();
    expect(window.location.hash).toBe("#/team");
  });
});
vi.setConfig({ testTimeout: 20_000 });
