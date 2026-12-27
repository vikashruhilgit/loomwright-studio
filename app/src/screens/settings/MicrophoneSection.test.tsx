// Settings, Talk, the microphone: a line for every state, a button only where one helps, and no question to macOS
// before the owner has read the panel and pressed Continue.
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MicrophoneState, StudioBridge } from "../../api/contract";
import { MICROPHONE_LINES, MicrophoneSection } from "./MicrophoneSection";

afterEach(cleanup);

function bridge(start: MicrophoneState, answer: MicrophoneState = "allowed") {
  const mac = { state: start };
  const microphone = {
    get: vi.fn(async () => mac.state),
    ask: vi.fn(async () => (mac.state = answer)),
    openSettings: vi.fn(async () => true),
  };
  return { mac, microphone, api: { microphone } as unknown as StudioBridge };
}
const allow = () => screen.findByRole("button", { name: "Allow microphone" });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("Settings, Talk, the microphone", () => {
  it.each<[MicrophoneState, string[]]>([
    ["ask", ["Allow microphone"]],
    ["allowed", []],
    ["refused", ["Open System Settings"]],
    ["blocked", []],
    ["none", []],
    ["restart", []],
    ["unknown", []],
  ])("%s has its own line and only the button that helps", async (state, buttons) => {
    const { api, microphone } = bridge(state);
    render(<MicrophoneSection api={api} active />);
    const { off, then } = MICROPHONE_LINES[state];
    expect(await screen.findByText(then)).toBeTruthy();
    if (off !== undefined) expect(screen.getByText(off).dataset.tone).toBe("attention");
    expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(buttons);
    expect(microphone.ask).not.toHaveBeenCalled();
  });

  it("asks macOS only after Continue, and Not now and Esc ask nothing", async () => {
    const { api, microphone } = bridge("ask");
    render(<MicrophoneSection api={api} active />);
    fireEvent.click(await allow());
    expect(screen.getByRole("dialog", { name: "Talk to Wright" }).textContent).toMatch(/The microphone is on only during a talk.*No sound is saved or sent.*Next, macOS asks/);
    press(/Not now/);
    fireEvent.click(await allow());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(microphone.ask).not.toHaveBeenCalled();
    fireEvent.click(await allow());
    press("Continue");
    expect(await screen.findByText(MICROPHONE_LINES.allowed.then)).toBeTruthy();
    expect(microphone.ask).toHaveBeenCalledTimes(1);
  });

  it("waits without a button while macOS asks, and says when no answer came", async () => {
    const { api, microphone } = bridge("ask");
    let answer = (_: MicrophoneState): void => undefined;
    microphone.ask.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    render(<MicrophoneSection api={api} active />);
    fireEvent.click(await allow());
    press("Continue");
    expect(await screen.findByText("Waiting for your answer to macOS.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    answer("ask");
    expect((await screen.findByRole("alert")).textContent).toBe("macOS didn't give an answer. Try again.");
    expect(await allow()).toBeTruthy();
  });

  it("opens System Settings for a refusal, says when it can't, and checks again on coming back", async () => {
    const { api, mac, microphone } = bridge("refused");
    render(<MicrophoneSection api={api} active />);
    microphone.openSettings.mockResolvedValueOnce(false);
    fireEvent.click(await screen.findByRole("button", { name: "Open System Settings" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't open System Settings.*Privacy & Security, Microphone/);
    press("Open System Settings");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    mac.state = "restart";
    fireEvent.focus(window);
    expect(await screen.findByText(MICROPHONE_LINES.restart.then)).toBeTruthy();
  });

  it("reads nothing until the page is open, and leaving closes the panel", async () => {
    const { api, microphone } = bridge("ask");
    const view = render(<MicrophoneSection api={api} active={false} />);
    fireEvent.focus(window);
    expect(microphone.get).not.toHaveBeenCalled();
    view.rerender(<MicrophoneSection api={api} active />);
    fireEvent.click(await allow());
    view.rerender(<MicrophoneSection api={api} active={false} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says it couldn't check when there is no way to, or the read fails", async () => {
    render(<MicrophoneSection api={{} as StudioBridge} active />);
    expect(screen.getByText(MICROPHONE_LINES.unknown.off ?? "")).toBeTruthy();
    cleanup();
    const { api, microphone } = bridge("allowed");
    microphone.get.mockRejectedValue(new Error("ipc"));
    render(<MicrophoneSection api={api} active />);
    expect(await screen.findByText(MICROPHONE_LINES.unknown.off ?? "")).toBeTruthy();
  });
});
