// @vitest-environment jsdom
// The Loomwright screen's ⌘K commands (lc-3, AC10): the four titles register under owner `loomwright` while the
// caller is mounted and unregister on unmount; each calls the handler it was given (the one its on-screen control
// calls); Run and Set mode need a workspace on show, Refresh needs the kernel.
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createCommandRegistry } from "../../commands/registry";
import { LOOMWRIGHT_GROUP, LOOMWRIGHT_OWNER, loomwrightCommands, useLoomwrightCommands } from "./commands";
import type { LoomwrightCommandHandlers, LoomwrightCommandSources } from "./commands";

const TITLES = ["Open Loomwright", "Refresh Loomwright reports", "Run Loomwright action…", "Set Loomwright action mode…"];

function handlers(calls: string[]): LoomwrightCommandHandlers {
  return { open: () => calls.push("open"), refresh: () => calls.push("refresh"), runAction: () => calls.push("run"), setMode: () => calls.push("mode") };
}

describe("the Loomwright palette commands", () => {
  it("register the four titles under owner loomwright while mounted, and unregister on unmount", () => {
    const registry = createCommandRegistry();
    const { unmount } = renderHook(() => useLoomwrightCommands(registry, { workspace: 1, offline: false }, handlers([])));
    const listed = registry.list();
    expect(listed.map((c) => c.title)).toEqual(TITLES);
    expect(new Set(listed.map((c) => c.owner))).toEqual(new Set([LOOMWRIGHT_OWNER]));
    expect(new Set(listed.map((c) => c.group))).toEqual(new Set([LOOMWRIGHT_GROUP]));
    unmount();
    expect(registry.list()).toHaveLength(0);
  });

  it("each command calls its handler, read when it runs", async () => {
    const calls: string[] = [];
    let current = handlers([]);
    const commands = loomwrightCommands(
      () => ({ workspace: 1, offline: false }),
      () => current,
    );
    current = handlers(calls);
    for (const c of commands) await c.run();
    expect(calls).toEqual(["open", "refresh", "run", "mode"]);
  });

  it("Run and Set mode are disabled on the overview, Refresh while offline; Open always works", () => {
    let sources: LoomwrightCommandSources = { workspace: null, offline: true };
    const commands = loomwrightCommands(
      () => sources,
      () => handlers([]),
    );
    const enabled = (): boolean[] => commands.map((c) => (c.enabled === undefined ? true : c.enabled()));
    expect(enabled()).toEqual([true, false, false, false]);
    sources = { workspace: 4, offline: false };
    expect(enabled()).toEqual([true, true, true, true]);
  });
});
