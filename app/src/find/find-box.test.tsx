// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen as page } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindBox } from "./FindBox";
import type { FindAction, FindState } from "./bridge";

afterEach(cleanup);
describe("the box of Find (D315)", () => {
  const did = vi.fn<(action: FindAction) => void>();
  let hear: (state: FindState) => void = () => undefined;
  const say = (state: FindState): void => act(() => hear(state));
  const draw = (): HTMLInputElement => {
    did.mockClear();
    render(<FindBox find={{ act: did, onState: (listener) => ((hear = listener), () => undefined) }} />);
    return page.getByRole<HTMLInputElement>("textbox", { name: "Find in this page" });
  };

  it("sends the words, says which one of how many, and goes on with Enter and its arrows", () => {
    const field = draw();
    say({ asked: 1, search: 1 });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "table" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(did.mock.calls).toEqual([[{ do: "words", words: "table" }]]);
    say({ asked: 1, search: 1, found: { at: 2, of: 1_300 } });
    expect(page.getByRole("status").textContent).toBe("2 of 1,300");
    did.mockClear();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    fireEvent.click(page.getByRole("button", { name: "The next one" }));
    fireEvent.click(page.getByRole("button", { name: "The one before" }));
    expect(did.mock.calls.map(([action]) => action.do)).toEqual(["next", "back", "next", "back"]);
    say({ asked: 1, search: 1, found: { at: 0, of: 0 } });
    expect(page.getByRole("status").textContent).toBe("Not found");
    expect(page.getByRole<HTMLButtonElement>("button", { name: "The next one" }).disabled).toBe(true);
  });

  it("asked for again, its words are there to be typed over; opened anew, it is empty; Esc and the cross end it", () => {
    const field = draw();
    say({ asked: 1, search: 1 });
    fireEvent.change(field, { target: { value: "table" } });
    field.setSelectionRange(2, 2);
    say({ asked: 2, search: 1 });
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 5]);
    say({ asked: 3, search: 2 });
    expect(field.value).toBe("");
    did.mockClear();
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.click(page.getByRole("button", { name: "Close Find" }));
    expect(did.mock.calls).toEqual([[{ do: "end" }], [{ do: "end" }]]);
  });
});
