// @vitest-environment jsdom
// One key map for both computers: the Mac's keys and signs are exactly what they were, and on Windows Ctrl stands for ⌘,
// is shown as Ctrl, and never takes a text field's own keys. The last test keeps every screen on this map.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioPlatform } from "../api/contract";
import { matches } from "../commands/keyboard";
import { createCommandRegistry } from "../commands/registry";
import { Button } from "../components/Button/Button";
import { StreamingLog } from "../components/StreamingLog/StreamingLog";
import { KeymapScreen } from "../screens/keymap/KeymapScreen";
import { createMenubarActions } from "../screens/menubar/MenubarHost";
import { KeyboardHost } from "../shell/KeyboardHost";
import { fakeBridge } from "../store/fake-bridge";
import { ariaKeys, showKeys } from "./keys";
import { platform } from "./platform";

/** The rest of the tests run on a bridge with no name, which is the Mac. */
function on(name: StudioPlatform | undefined): void {
  vi.stubGlobal("api", name === undefined ? undefined : { ...fakeBridge().bridge, platform: name });
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const SHORTCUTS = ["⌘K", "⌘⇧K", "⌘,", "⌘[", "⌘]", "⌘.", "⌘1", "⌘⏎", "⌘", "⇧A", "A", "⏎", "Esc", "esc", "?", "Shift+Tab"];

describe("a shortcut as the computer shows it", () => {
  it("the Mac shows exactly what is written", () => {
    for (const name of ["mac", undefined] as const) {
      on(name);
      expect(platform()).toBe("mac");
      expect(SHORTCUTS.map(showKeys)).toEqual(SHORTCUTS);
      expect(ariaKeys("Meta+Shift+K")).toBe("Meta+Shift+K");
    }
  });

  it("Windows shows Ctrl and Shift by name", () => {
    on("windows");
    expect(SHORTCUTS.map(showKeys)).toEqual(["Ctrl+K", "Ctrl+Shift+K", "Ctrl+,", "Ctrl+[", "Ctrl+]", "Ctrl+.", "Ctrl+1", "Ctrl+Enter", "Ctrl", "Shift+A", "A", "⏎", "Esc", "esc", "?", "Shift+Tab"]);
    expect(ariaKeys("Meta+Shift+K")).toBe("Control+Shift+K");
    expect(ariaKeys("Shift+A")).toBe("Shift+A");
    render(<Button kbd="⌘⏎">Send</Button>);
    expect(screen.getByRole("button").textContent).toContain("Ctrl+Enter");
  });
});

describe("a shortcut as the computer types it", () => {
  const press = (key: string, mods: KeyboardEventInit = {}): KeyboardEvent => new KeyboardEvent("keydown", { key, ...mods });

  it("⌘ on the Mac and Ctrl on Windows, never the other one", () => {
    on("mac");
    expect([matches("⌘K", press("k", { metaKey: true })), matches("⌘K", press("k", { ctrlKey: true }))]).toEqual([true, false]);
    on("windows");
    expect([matches("⌘K", press("k", { metaKey: true })), matches("⌘K", press("k", { ctrlKey: true }))]).toEqual([false, true]);
    // AltGr arrives as Ctrl and Alt together: it types a sign, so it is no shortcut.
    expect(matches("⌘.", press(".", { ctrlKey: true, altKey: true }))).toBe(false);
  });
});

describe("Studio on Windows", () => {
  function mount(shortcuts: readonly string[] = []) {
    on("windows");
    const registry = createCommandRegistry();
    const actions = createMenubarActions();
    const run = vi.fn<(shortcut: string) => void>();
    registry.register("test", shortcuts.map((shortcut) => ({ id: shortcut, title: `do ${shortcut}`, group: "Test", shortcut, run: () => run(shortcut) })));
    render(<KeyboardHost registry={registry} actions={actions} onGo={() => undefined} />);
    return { run, actions };
  }
  /** False when Studio took the key from whatever has the focus. */
  const ctrl = (key: string, target: Element = document.body, more: KeyboardEventInit = {}): boolean => fireEvent.keyDown(target, { key, ctrlKey: true, ...more });
  const field = (tag: "input" | "textarea"): HTMLElement => {
    const el = document.createElement(tag);
    document.body.append(el);
    el.focus();
    return el;
  };

  it("Ctrl+K opens the palette, also from a text field, and the palette shows Ctrl", () => {
    const { run } = mount(["⌘3"]);
    expect(fireEvent.keyDown(document.body, { key: "k", metaKey: true })).toBe(true);
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(ctrl("k", field("input"))).toBe(false);
    const row = screen.getAllByRole("option").find((o) => o.textContent?.includes("do ⌘3"));
    expect(row?.querySelector("kbd")?.textContent).toBe("Ctrl+3");
    expect(row?.getAttribute("aria-keyshortcuts")).toBe("Control+3");
    expect(run).not.toHaveBeenCalled();
  });

  it("the keyboard map shows Ctrl+K and Ctrl+Shift+K, and no Mac sign", () => {
    on("windows");
    render(<KeymapScreen registry={createCommandRegistry()} />);
    const shown = screen.getByRole("region", { name: "Keyboard map" }).textContent ?? "";
    expect(shown).toContain("Ctrl+K or /");
    expect(shown).toContain("Ctrl+Shift+K");
    expect(shown).not.toMatch(/[⌘⇧⌥⌃]/);
  });

  it("Ctrl+C, V, A, X, Z and Y in a text field belong to the field, even with a command on them", () => {
    const keys = ["c", "v", "a", "x", "z", "y"];
    const { run } = mount(keys.map((k) => `⌘${k.toUpperCase()}`));
    for (const el of [field("input"), field("textarea")]) for (const key of keys) expect(ctrl(key, el)).toBe(true);
    expect(run).not.toHaveBeenCalled();
    // Outside a field the same command runs, so the test above is not passing for want of a command.
    expect(ctrl("c")).toBe(false);
    expect(run.mock.calls).toEqual([["⌘C"]]);
  });

  it("Ctrl+Shift+K asks before the kill switch, and Ctrl+K opens nothing over the question", async () => {
    const { actions } = mount();
    expect(ctrl("K", document.body, { shiftKey: true })).toBe(false);
    await act(async () => undefined);
    expect(actions.getSnapshot().confirmingKill).toBe(true);
    ctrl("k");
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });

  it("Ctrl+. stops the session whose log has the focus", () => {
    on("windows");
    const onStop = vi.fn();
    render(<StreamingLog agent="Mason" task="t" statusLabel="running" elapsed="1m" tokens={1} lines={[]} onStop={onStop} onKillRequest={() => undefined} />);
    const stop = screen.getByRole("button", { name: /^Stop/ });
    expect([stop.textContent, stop.getAttribute("aria-keyshortcuts")]).toEqual(["Stop Ctrl+.", "Control+Period"]);
    fireEvent.keyDown(stop, { key: ".", metaKey: true });
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.keyDown(stop, { key: ".", ctrlKey: true });
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe("every screen goes through the map", () => {
  const SRC = join(import.meta.dirname, "..");
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return sources(path);
      return /\.tsx?$/.test(e.name) && !/\.(test|states)\.tsx?$|gallery\.tsx$/.test(e.name) ? [path] : [];
    });
  /** Where a Mac sign may be written: a shortcut, a chip that shows it through `showKeys`, or a key check. */
  const THROUGH_THE_MAP = /\bshortcut: "[^"]+"|\bkbd="[^"]+"|<Kbd>[^<]+<\/Kbd>|\b(?:showKeys|matches)\("[^"]+"/g;
  /** The code's own words, without its comments. */
  const code = (text: string): string[] => text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|\s)\/\/.*$/gm, "$1").split("\n");
  const stray = (line: string): boolean => /[⌘⇧⌥⌃]|keyshortcuts="Meta|(?<!!)\b\w+\.metaKey &&/.test(line.replace(THROUGH_THE_MAP, ""));

  it("no screen writes ⌘ into its words or checks the ⌘ key by itself", () => {
    const found = sources(SRC)
      .filter((f) => !["commands", "platform"].includes(relative(SRC, f).split(/[\\/]/)[0] as string))
      .flatMap((f) => code(readFileSync(f, "utf8")).flatMap((line, i) => (stray(line) ? [`${relative(SRC, f)}:${i + 1}`] : [])));
    expect(found).toEqual([]);
  });

  it("the guard sees the forms it is for", () => {
    for (const line of ["title={`Back (⌘[)`}", "Press ⌘J and talk", 'aria-keyshortcuts="Meta+J"', 'if (event.metaKey && event.key === ".") {']) expect([line, stray(line)]).toEqual([line, true]);
    for (const line of ['shortcut: "⌘J",', 'kbd="⌘⏎"', 'or {showKeys("⌘J")}, and', "<Kbd>⌘K</Kbd>", 'if (matches("⌘F", event)) {', "if (event.metaKey || event.ctrlKey) return;"]) expect([line, stray(line)]).toEqual([line, false]);
  });
});
