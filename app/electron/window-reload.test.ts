import { describe, expect, it, vi } from "vitest";
import { createWindowReload } from "./window-reload";

describe("a window whose page ended", () => {
  it("is loaded again, from the start the second time, and never without end", () => {
    let at = 0;
    const load = vi.fn();
    const window = createWindowReload(load, () => at);
    window.gone("clean-exit");
    expect(load).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i += 1) window.gone("crashed");
    expect(load.mock.calls).toEqual([[false], [true], [true]]);
    // The owner comes back to the empty window: once more, each time.
    window.focused();
    window.focused();
    expect(load).toHaveBeenCalledTimes(4);
    window.gone("crashed");
    expect(load).toHaveBeenCalledTimes(4);
    at = 120_000;
    window.gone("oom");
    expect(load).toHaveBeenLastCalledWith(false);
  });

  it("does nothing when the owner comes to a window that works", () => {
    const load = vi.fn();
    createWindowReload(load).focused();
    expect(load).not.toHaveBeenCalled();
  });
});
