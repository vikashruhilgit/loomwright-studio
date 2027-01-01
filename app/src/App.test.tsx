// @vitest-environment jsdom
// The shell: the sidebar's thirteen entries (Chat, Team, Approvals, Sessions,
// Integrations, then phase 7's Tasks, lc-1's Loomwright, Frame (D338), Automations (D326),
// Memory, Budget & audit and Settings, plus the Crew group), routing to each screen, the
// "kernel unreachable" band and the "kernel not installed" state with the
// setup commands, each sidebar entry registered as a palette command, and the shell's own "Keyboard map" command.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { App, SCREENS } from "./App";
import { PAGE_BROKE } from "./shell/ScreenBoundary";
import type { KernelConnectionState, StudioBridge } from "./api/contract";
import { createCommandRegistry } from "./commands/registry";

function fakeBridge(state: KernelConnectionState): StudioBridge {
  return {
    connection: async () => state,
    request: async () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } }),
    feed: { subscribe: async () => state, unsubscribe: async () => undefined, onFrame: () => () => undefined },
    onNavigate: () => () => undefined,
  };
}

async function renderApp(state: KernelConnectionState, registry = createCommandRegistry()) {
  render(<App api={fakeBridge(state)} registry={registry} />);
  // Let the first connection check settle.
  await act(async () => undefined);
  return registry;
}

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the shell", () => {
  it("shows the sidebar's thirteen entries: twelve buttons in nav order, Loomwright, Frame, Automations and Budget & audit with no key, and the Crew group", async () => {
    await renderApp({ state: "connected", port: 1 });
    const sidebar = within(screen.getByTestId("sidebar"));
    const nav = within(sidebar.getByRole("navigation", { name: "Screens" }));
    expect(nav.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Chat⌘1",
      "Team⌘2",
      "Approvals⌘3",
      "Sessions⌘4",
      "Integrations⌘5",
      "Tasks⌘6",
      "Loomwright",
      "Frame",
      "Automations",
      "Memory⌘9",
      "Budget & audit",
      "Settings⌘,",
    ]);
    expect(sidebar.getByRole("heading", { name: "Crew" })).toBeTruthy();
  });

  it("routes each entry to its screen, Chat first", async () => {
    await renderApp({ state: "connected", port: 1 });
    expect(screen.getByTestId("screen-chat")).toBeTruthy();
    const nav = within(screen.getByRole("navigation", { name: "Screens" }));
    for (const id of ["team", "approvals", "sessions", "integrations", "tasks", "loomwright", "frame", "automations", "memory", "budget", "settings", "chat"]) {
      const entry = SCREENS.find((s) => s.id === id);
      await act(async () => {
        fireEvent.click(nav.getByRole("button", { name: new RegExp(`^${entry?.nav?.label}`) }));
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      expect(screen.getByTestId(`screen-${id}`)).toBeTruthy();
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(entry?.title);
    }
  });

  it("B2: a broken page says so inside the window, with Try again; the sidebar and the other pages go on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const team = SCREENS.find((s) => s.id === "team") as { Component: unknown };
    const { Component } = team;
    let broken = true;
    const Real = Component as () => ReactNode;
    team.Component = () => {
      if (broken) throw new TypeError("x is undefined");
      return <Real />;
    };
    try {
      window.location.hash = "#/team";
      await renderApp({ state: "connected", port: 1 });
      expect(screen.getByTestId("page-broke").textContent).toContain(PAGE_BROKE);
      expect(screen.getByTestId("sidebar")).toBeTruthy();
      expect(screen.getByTestId("dock")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(screen.getByTestId("page-broke")).toBeTruthy();
      await act(async () => {
        window.location.hash = "#/memory";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      expect(screen.queryByTestId("page-broke")).toBeNull();
      await act(async () => {
        window.location.hash = "#/team";
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      });
      broken = false;
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
      expect(screen.getByTestId("screen-team")).toBeTruthy();
    } finally {
      team.Component = Component;
      vi.restoreAllMocks();
    }
  });

  it("connected: no band, no setup state", async () => {
    await renderApp({ state: "connected", port: 1 });
    expect(screen.queryByTestId("kernel-unreachable-band")).toBeNull();
    expect(screen.queryByTestId("kernel-not-installed")).toBeNull();
  });

  it("unreachable: the band over the screen", async () => {
    await renderApp({ state: "unreachable", reason: "daemon_not_running" });
    expect(screen.getByRole("alert").textContent).toContain("Couldn't reach the kernel");
    expect(screen.getByTestId("screen-chat")).toBeTruthy();
  });

  it("not installed: the exact setup commands in place of the screen", async () => {
    await renderApp({ state: "not_installed", dataDir: "/Users/o/.loomwright-studio" });
    const setup = within(screen.getByTestId("kernel-not-installed"));
    expect(setup.getAllByText(/./, { selector: "code.setup-command" }).map((c) => c.textContent)).toEqual([
      "claude setup-token",
      "security add-generic-password -a loomwright-studio -s loomwright-studio-oauth -w",
      "studio service install",
    ]);
    expect(setup.getByText("/Users/o/.loomwright-studio/api.json")).toBeTruthy();
    expect(screen.queryByTestId("screen-chat")).toBeNull();
  });

  it("registers each sidebar entry as a palette command, and the shell's Keyboard map command (display-only ?)", async () => {
    const registry = await renderApp({ state: "connected", port: 1 });
    expect(registry.list().map((c) => [c.id, c.group, c.shortcut])).toEqual([
      // The host is a child of App, so its effect registers first.
      ["shell.keymap", "Help", "?"],
      ["screens.chat", "Screens", "⌘1"],
      ["screens.team", "Screens", "⌘2"],
      ["screens.approvals", "Screens", "⌘3"],
      ["screens.sessions", "Screens", "⌘4"],
      ["screens.integrations", "Screens", "⌘5"],
      ["screens.tasks", "Screens", "⌘6"],
      ["screens.loomwright", "Screens", undefined],
      ["screens.frame", "Screens", undefined],
      ["screens.automations", "Screens", undefined],
      ["screens.automations.playbooks", "Screens", "⌘7"],
      ["screens.automations.schedules", "Screens", "⌘8"],
      ["screens.automations.history", "Screens", undefined],
      ["screens.memory", "Screens", "⌘9"],
      ["screens.budget", "Screens", undefined],
      ["screens.settings", "Screens", "⌘,"],
      ["shell.back", "Go", "⌘["],
      ["shell.forward", "Go", "⌘]"],
    ]);
  });

  it("mounts the keys once: ⌘3 opens Approvals, ⌘K the palette, and ? the Keyboard map, which is no sidebar entry", async () => {
    await renderApp({ state: "connected", port: 1 });
    fireEvent.keyDown(document.body, { key: "3", metaKey: true });
    await waitFor(() => expect(screen.getByTestId("screen-approvals")).toBeTruthy());
    expect(window.location.hash).toBe("#/approvals");

    fireEvent.keyDown(document.body, { key: "k", metaKey: true });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Command" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("command-palette")).toBeNull());

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("screen-keymap")).toBeTruthy());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Keyboard map");
    expect(within(screen.getByTestId("sidebar")).queryByRole("button", { name: /Keyboard map/ })).toBeNull();
  });
});

describe("Studio starting (D192)", () => {
  afterEach(() => vi.useRealTimers());

  /** A kernel whose first answer is held until `release`. */
  function slowBridge(): { readonly api: StudioBridge; readonly release: (state: KernelConnectionState) => void } {
    let release: (state: KernelConnectionState) => void = () => undefined;
    const first = new Promise<KernelConnectionState>((resolve) => (release = resolve));
    return { api: { ...fakeBridge({ state: "connected", port: 1 }), connection: () => first, request: () => new Promise<never>(() => undefined) }, release: (state) => release(state) };
  }

  it("shows nothing for a quick start, then the large loader until the kernel's first answer, and not again", async () => {
    vi.useFakeTimers();
    const kernel = slowBridge();
    render(<App api={kernel.api} registry={createCommandRegistry()} />);
    await act(async () => vi.advanceTimersByTime(150));
    expect(screen.queryByTestId("studio-starting")).toBeNull();
    await act(async () => vi.advanceTimersByTime(100));
    expect(screen.getByTestId("studio-starting").textContent).toContain("Connecting to the kernel…");
    // The screen is mounted under it, so its own reads are not held up.
    expect(screen.getByTestId("screen-chat")).toBeTruthy();
    await act(async () => kernel.release({ state: "unreachable", reason: "connection_failed" }));
    expect(screen.queryByTestId("studio-starting")).toBeNull();
    expect(screen.getByTestId("kernel-unreachable-band")).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(screen.queryByTestId("studio-starting")).toBeNull();
  });

  it("lets the owner stop waiting", async () => {
    vi.useFakeTimers();
    render(<App api={slowBridge().api} registry={createCommandRegistry()} />);
    await act(async () => vi.advanceTimersByTime(250));
    await act(async () => vi.advanceTimersByTime(15_000));
    fireEvent.click(within(screen.getByTestId("studio-starting")).getByRole("button", { name: "Stop waiting" }));
    expect(screen.queryByTestId("studio-starting")).toBeNull();
  });
});
