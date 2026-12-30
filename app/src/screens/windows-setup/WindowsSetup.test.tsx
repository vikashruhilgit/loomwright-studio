// @vitest-environment jsdom
// The first start's window: it stands in for Studio until there is nothing to set up, each page says its own thing, and a
// press sends one word. The pages themselves, in the built app: `e2e/windows-setup.spec.ts`.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SetupBlock, SetupState, SetupStop, StudioBridge, WindowsPc } from "../../api/contract";
import { WindowsSetup } from "./WindowsSetup";
import { blockWords, stopWords } from "./words";

afterEach(cleanup);

const PC: WindowsPc = { build: 26_100, chip_fits: true, memory_gb: 16, drive: "C:", free_gb: 212, virtualization: "on", linux: "off" };

async function open(first: Promise<SetupState>): Promise<{ tell: (state: SetupState) => void; press: ReturnType<typeof vi.fn> }> {
  let listener: (state: SetupState) => void = () => undefined;
  const press = vi.fn(async () => undefined);
  const setup = { get: () => first, press, onState: (l: (state: SetupState) => void) => ((listener = l), () => undefined) };
  await act(async () => void render(<WindowsSetup api={{ setup } as unknown as StudioBridge}><p>Studio</p></WindowsSetup>));
  return { tell: (state) => act(() => listener(state)), press };
}

describe("the first start's window", () => {
  it("is not there on the Mac", () => {
    render(<WindowsSetup api={{} as StudioBridge}><p>Studio</p></WindowsSetup>);
    expect(screen.getByText("Studio")).toBeTruthy();
    expect(screen.queryByTestId("windows-setup")).toBeNull();
  });

  it("gives way to Studio when there is nothing to set up, or nobody can say", async () => {
    await open(Promise.resolve({ step: "none" }));
    expect(screen.getByText("Studio")).toBeTruthy();
    cleanup();
    await open(Promise.reject(new Error("ipc")));
    expect(screen.getByText("Studio")).toBeTruthy();
  });

  it("keeps Studio away until then, and moves to each new page's title", async () => {
    const { tell, press } = await open(Promise.resolve({ step: "ready", pc: PC, refused: false }));
    expect(screen.queryByText("Studio")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set up this PC" }));
    expect(press).toHaveBeenCalledExactlyOnceWith("go");
    tell({ step: "linux", percent: 0 });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Putting in Studio's Linux" }));
    tell({ step: "linux", percent: 62 });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("62");
    tell({ step: "none" });
    expect(screen.getByText("Studio")).toBeTruthy();
  });

  it("Windows taking long has a page of its own, with what to do, and Check again only looks", async () => {
    const { tell, press } = await open(Promise.resolve({ step: "turning_on", asking: false, update: false }));
    expect(screen.queryByRole("button")).toBeNull();
    tell({ step: "turning_on", asking: false, update: false, long: { looked: null } });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "This takes longer than usual" }));
    expect(screen.getByText("Windows hasn't said that it is done.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(press).toHaveBeenCalledExactlyOnceWith("check");
    tell({ step: "turning_on", asking: false, update: false, long: { looked: "2026-12-30T10:00:00.000Z" } });
    expect(screen.getByText(/^Studio looked at \d{1,2}:\d{2}.*: not on yet\.$/)).toBeTruthy();
    tell({ step: "turning_on", asking: true, update: false, long: { looked: null } });
    expect(screen.getByRole("heading", { level: 1, name: "Windows still waits for a yes" })).toBeTruthy();
  });

  it("a newer state isn't undone by the first answer", async () => {
    let answer: (state: SetupState) => void = () => undefined;
    const { tell } = await open(new Promise((done) => (answer = done)));
    tell({ step: "restart", refused: false });
    await act(async () => answer({ step: "checking" }));
    expect(screen.getByRole("button", { name: "Restart now" })).toBeTruthy();
  });

  it("every reason and every stop has its own words, and says what to do", () => {
    const blocks: SetupBlock[] = ["windows_old", "chip", "memory", "space", "virtualization", "not_allowed", "unknown"];
    expect(new Set(blocks.map((why) => blockWords(why, { ...PC, memory_gb: 4, free_gb: 4 }).title)).size).toBe(blocks.length);
    expect(blockWords("space", { ...PC, free_gb: 4 }).lead).toBe("Studio needs 10 GB free on C:. There are 4 GB.");
    expect(blockWords("memory", { ...PC, memory_gb: 4 }).lead).toBe("Studio needs 8 GB. This PC has 4 GB.");
    const stops: SetupStop[] = ["space", "virtualization", "no_file", "name_taken", "unknown_disk", "busy", "no_answer", "windows", "kernel"];
    for (const why of stops) {
      const { todo } = stopWords({ at: "linux", why, when: "2026-12-28T10:00:00.000Z", code: "x" });
      expect(todo).toMatch(/try again|open it/i);
      // Said only when Studio looked and saw it.
      expect(todo.includes("Nothing half-copied is left")).toBe(["space", "virtualization", "windows"].includes(why));
    }
  });
});
