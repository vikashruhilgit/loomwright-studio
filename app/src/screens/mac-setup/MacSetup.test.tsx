// @vitest-environment jsdom
// The first start's pages on a Mac: what each says and what its buttons ask for.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MacSetupState, MacTools } from "../../api/mac-setup";
import type { StudioBridge } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { MacSetup } from "./MacSetup";

const NOTHING: MacTools = { git: false, gh: "missing", loomwright: false };
let pressed: string[];
let tell: (state: MacSetupState) => void;
beforeEach(() => (pressed = []));
afterEach(cleanup);

async function show(state: MacSetupState, more: (fake: ReturnType<typeof fakeBridge>) => Partial<StudioBridge> = () => ({})): Promise<void> {
  const fake = fakeBridge();
  const macSetup = {
    get: async () => state,
    press: async (action: string) => void pressed.push(action),
    onState: (listener: typeof tell) => {
      tell = listener;
      return () => undefined;
    },
  };
  render(<MacSetup api={{ ...fake.bridge, ...more(fake), macSetup }}>Studio's window</MacSetup>);
  await act(async () => undefined);
}
const press = async (name: string): Promise<void> => {
  await act(async () => void fireEvent.click(screen.getByRole("button", { name })));
};
const title = (): string | null => screen.getByRole("heading", { level: 1 }).textContent;

describe("the first start on a Mac", () => {
  it("is not there in a Studio without it, nor once there is nothing to set up", async () => {
    render(<MacSetup api={fakeBridge().bridge}>Studio's window</MacSetup>);
    expect(screen.getByText("Studio's window")).toBeTruthy();
    cleanup();
    await show({ step: "none" });
    expect(screen.getByText("Studio's window")).toBeTruthy();
  });

  it("asks once, and says that nothing has changed yet", async () => {
    await show({ step: "ready", mac: { macos: "26.1", free_gb: 212 }, space: true });
    expect(title()).toBe("Set up Studio on this Mac");
    expect(screen.getByText(/Nothing on this Mac has changed yet/)).toBeTruthy();
    await press("Set up this Mac");
    expect(pressed).toEqual(["go"]);
    act(() => tell({ step: "copying", percent: 40 }));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    expect(document.activeElement?.textContent).toBe("Setting up Studio");
  });

  it("has no yes without the space for it, and none from the wrong place", async () => {
    await show({ step: "ready", mac: { macos: "26.1", free_gb: 1 }, space: false });
    expect(screen.queryByRole("button", { name: "Set up this Mac" })).toBeNull();
    await press("Check again");
    act(() => tell({ step: "move", from: "disk" }));
    expect(title()).toBe("Drag Studio to Applications first");
    await press("Quit Studio");
    expect(pressed).toEqual(["check", "quit"]);
  });

  it("says why it stopped, and a damaged copy can't be tried again", async () => {
    const failure = { when: "2027-01-01T10:00:00.000Z", code: "kernel_not_ready" };
    await show({ step: "failed", failure: { ...failure, why: "start", said: "it ended" } });
    await press("Try again");
    act(() => tell({ step: "failed", failure: { ...failure, why: "damaged" } }));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await press("Quit Studio");
    expect(pressed).toEqual(["go", "quit"]);
  });

  it("says what is missing and opens the way to each", async () => {
    await show({ step: "missing", tools: NOTHING });
    for (const name of ["Ask macOS for it", "Open its page", "How to get it", "Check again", "Open Studio"]) await press(name);
    expect(pressed).toEqual(["git", "gh", "loomwright", "check", "open"]);
    act(() => tell({ step: "missing", tools: { git: true, gh: "signed_out", loomwright: true } }));
    expect(screen.getByText(/not signed in yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask macOS for it" })).toBeNull();
  });

  it("adds the first project, or says that it couldn't", async () => {
    let refuse: string | undefined = "not_checkout";
    await show({ step: "missing", tools: NOTHING }, (fake) => {
      fake.route("POST /workspaces", () => (refuse !== undefined ? { ok: false, status: 400, body: { error: refuse, message: "no" } } : ok({ workspace: {}, note: null })) as never);
      return { chooseFolder: async () => "/somewhere/garden" };
    });
    await press("Choose folder");
    expect(screen.getByText(/doesn't use Git/)).toBeTruthy();
    refuse = "protected_folder";
    await press("Choose folder");
    expect(screen.getByText(/couldn't be added/)).toBeTruthy();
    refuse = undefined;
    await press("Choose folder");
    expect(screen.getByText("garden")).toBeTruthy();
  });
});
