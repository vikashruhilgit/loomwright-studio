// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { StudioBridge, TalkTone } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { TalkToneSection } from "./TalkToneSection";

afterEach(cleanup);

const show = async (set: (tone: TalkTone) => Promise<TalkTone> = async (tone) => tone) => {
  const api = { ...fakeBridge().bridge, talk: { tone: async () => "light", setTone: set } } as unknown as StudioBridge;
  render(<TalkToneSection api={api} active />);
  await screen.findByRole("group", { name: "Humour" });
};
const on = (): (string | null)[] => screen.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);

it("shows the choice with its own fixed example, and changes it", async () => {
  await show();
  expect(on()).toEqual(["Light"]);
  for (const [name, example] of [["Off", "Three cards are waiting for you."], ["Playful", "like it's a bank on Monday morning"], ["Light", "They've been very patient."]] as const) {
    fireEvent.click(screen.getByRole("button", { name }));
    await screen.findByText(example, { exact: false });
    expect(on()).toEqual([name]);
  }
});

it("a change that isn't saved is said, and the old choice stays", async () => {
  await show(async () => Promise.reject(new Error("full")));
  fireEvent.click(screen.getByRole("button", { name: "Off" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That change wasn't saved. Try again.");
  expect(on()).toEqual(["Light"]);
});

it("shows nothing where Studio can't talk", () => {
  const { container } = render(<TalkToneSection api={fakeBridge().bridge} active />);
  expect(container.innerHTML).toBe("");
});
