// @vitest-environment jsdom
// Talk in Wright's message box (D279): the talk that starts today, and no button where it can't do anything.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioBridge } from "../api/contract";
import { Composer } from "../components/Input/Input";
import { fakeBridge } from "../store/fake-bridge";
import { TalkInBox } from "./TalkInBox";
import { talkOf } from "./TalkView";

afterEach(cleanup);

describe("Talk in the message box", () => {
  it("starts the window's one talk, and leaves while it is on, with the focus in the text", async () => {
    const start = vi.fn(async () => "started" as const);
    const api: StudioBridge = { ...fakeBridge().bridge, talk: { start, stop: async () => undefined, hold: async () => undefined, speak: async () => undefined, cards: async () => true, stopCard: async () => undefined, limits: async () => ({}), setLimits: async () => ({}), onEvent: () => () => undefined } as never };
    render(<Composer aria-label="Message Wright" onSend={() => undefined} tool={<TalkInBox api={api} />} />);
    const talk = screen.getByRole("button", { name: "Talk" });
    act(() => talk.focus());
    await act(async () => void fireEvent.click(talk));
    expect(start).toHaveBeenCalledTimes(1);
    expect(talkOf(api).snapshot().phase).not.toBe("off");
    expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    await act(async () => talkOf(api).stop());
    expect(screen.getByRole("button", { name: "Talk" })).toBeTruthy();
  });

  it("is not there where Studio can't talk", () => {
    const { container } = render(<TalkInBox api={fakeBridge().bridge} />);
    expect(container.innerHTML).toBe("");
  });
});
