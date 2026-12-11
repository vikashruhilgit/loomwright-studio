// @vitest-environment jsdom
// CopyValue: the Copy control copies the full value, never the visible part; it says Copied (and, on a refused
// clipboard, Couldn't copy, never a silent success); a shortened value carries its full value as the hover title.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPIED_MS, ClippedValue, CopyButton } from "./CopyValue";

// Read from disk through `process.getBuiltinModule` (as DiffView.test.tsx does): vitest stubs `.css` imports to "".
interface NodeFs {
  readFileSync(path: string, encoding: "utf8"): string;
}
const nodeFs = (globalThis as unknown as { process: { getBuiltinModule(id: "node:fs"): NodeFs } }).process.getBuiltinModule("node:fs");
const here = (import.meta as unknown as { dirname: string }).dirname;

const written: string[] = [];
const execCommand = document.execCommand;

beforeEach(() => {
  written.length = 0;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void written.push(text) } });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
  document.execCommand = execCommand;
  vi.useRealTimers();
});

const press = async (el: HTMLElement): Promise<void> => {
  await act(async () => {
    fireEvent.click(el);
  });
};

describe("ClippedValue", () => {
  const FULL = "/usr/local/bin/node /Users/owner/code/studio/node_modules/vitest/dist/workers/forks.js --pool forks";

  it("shows the value and carries the full value as its hover title", () => {
    render(<ClippedValue value={FULL} what="command" mono testId="cmd" />);
    const text = screen.getByTestId("cmd-text");
    expect(text.textContent).toBe(FULL);
    expect(text.getAttribute("title")).toBe(FULL);
    expect(text.className).toContain("copyvalue-mono");
  });

  it("copies the full value, not the shortened display", async () => {
    render(<ClippedValue value="/Users/owner/code/studio/.claude/worktrees/x" display="~/code/studio/.claude/worktrees/x" what="path" testId="p" />);
    expect(screen.getByTestId("p-text").textContent).toBe("~/code/studio/.claude/worktrees/x");
    expect(screen.getByTestId("p-text").getAttribute("title")).toBe("/Users/owner/code/studio/.claude/worktrees/x");
    await press(screen.getByRole("button", { name: "Copy path" }));
    expect(written).toEqual(["/Users/owner/code/studio/.claude/worktrees/x"]);
  });

  it("copies a whole sha from a short one", async () => {
    const sha = "fa571c4b0123456789abcdef0123456789abcdef";
    render(<ClippedValue value={sha} display={sha.slice(0, 8)} what="commit" mono />);
    await press(screen.getByRole("button", { name: "Copy commit" }));
    expect(written).toEqual([sha]);
  });
});

describe("CopyButton", () => {
  it("is quiet (hidden until hovered or focused) only when asked; a ClippedValue's is quiet", () => {
    render(
      <>
        <CopyButton value="a" what="one" testId="loud" />
        <CopyButton value="b" what="two" quiet testId="soft" />
        <ClippedValue value="c" what="three" testId="clip" />
      </>,
    );
    expect(screen.getByTestId("loud").parentElement?.className).toBe("copyvalue-button");
    expect(screen.getByTestId("soft").parentElement?.className).toBe("copyvalue-button copyvalue-quiet");
    expect(screen.getByTestId("clip-copy").parentElement?.className).toBe("copyvalue-button copyvalue-quiet");
  });

  it("stays out of the Tab order when asked (a one-Tab-stop table), still a click away", async () => {
    render(<ClippedValue value="audit detail" what="detail" tabbable={false} testId="row" />);
    const button = screen.getByRole("button", { name: "Copy detail" });
    expect(button.tabIndex).toBe(-1);
    await press(button);
    expect(written).toEqual(["audit detail"]);
  });

  it("names what it copies and copies it exactly", async () => {
    render(<CopyButton value="automate-2026-12-09-005520" what="run id" />);
    await press(screen.getByRole("button", { name: "Copy run id" }));
    expect(written).toEqual(["automate-2026-12-09-005520"]);
  });

  it("says Copied, shows the check, then goes back to Copy", async () => {
    vi.useFakeTimers();
    render(<CopyButton value="12345" what="PID" />);
    await press(screen.getByRole("button", { name: "Copy PID" }));
    expect(screen.getByRole("button", { name: "Copied" }).querySelector('[data-icon="copied"]')).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Copied PID");
    await act(async () => {
      vi.advanceTimersByTime(COPIED_MS);
    });
    expect(screen.getByRole("button", { name: "Copy PID" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says Couldn't copy when the clipboard refuses, never a silent success", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("denied")) } });
    document.execCommand = () => false;
    render(<CopyButton value="x" what="error" />);
    await press(screen.getByRole("button", { name: "Copy error" }));
    expect(screen.getByRole("button", { name: "Couldn't copy" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Couldn't copy error");
  });
});

describe("CopyValue.css", () => {
  const css = nodeFs.readFileSync(`${here}/CopyValue.css`, "utf8");
  it("keeps the text selectable and the button in its space (opacity, never display: none), so showing it moves nothing", () => {
    expect(css).toMatch(/\.copyvalue-text \{[^}]*user-select: text/);
    expect(css).toMatch(/\.copyvalue-quiet > \.iconbtn \{[^}]*opacity: 0/);
    expect(css).not.toMatch(/display:\s*none/);
  });
});
