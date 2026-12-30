// Settings, Talk (D221): the three choices for when a talk rests and ends, and what each Never leaves on.
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TALK_LIMITS } from "../../api/contract";
import type { StudioBridge, TalkLimits } from "../../api/contract";
import { TalkLimitsSection } from "./TalkLimitsSection";

afterEach(cleanup);

async function show() {
  let limits: TalkLimits = TALK_LIMITS;
  const talk = { limits: vi.fn(async () => limits), setLimits: vi.fn(async (patch: Partial<TalkLimits>) => (limits = { ...limits, ...patch })) };
  render(<TalkLimitsSection api={{ talk } as unknown as StudioBridge} active />);
  await screen.findByRole("combobox", { name: "Longest talk" });
  return talk;
}
const pick = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;

it("begins with 1 minute, 30 minutes and 30 minutes, and offers what was approved", async () => {
  await show();
  const read = (name: string) => [pick(name).selectedOptions[0]?.textContent, [...pick(name).options].map((o) => o.textContent)];
  expect(read("Go on hold after quiet")).toEqual(["1 minute", ["30 seconds", "1 minute", "2 minutes", "5 minutes", "Never"]]);
  expect(read("End a talk left on hold or muted")).toEqual(["30 minutes", ["10 minutes", "30 minutes", "2 hours", "Never"]]);
  expect(read("Longest talk")).toEqual(["30 minutes", ["15 minutes", "30 minutes", "1 hour", "2 hours", "Never"]]);
});

it("Never is kept, and says what stays on", async () => {
  const talk = await show();
  fireEvent.change(pick("Go on hold after quiet"), { target: { value: "never" } });
  expect(talk.setLimits).toHaveBeenCalledWith({ quiet: null });
  await screen.findByText(/words it hears nearby still go to Claude/);
  expect(pick("Go on hold after quiet").value).toBe("never");
});

it("a change that isn't saved goes back, with a word", async () => {
  const talk = await show();
  talk.setLimits.mockRejectedValueOnce(new Error("ipc"));
  fireEvent.change(pick("Longest talk"), { target: { value: "120" } });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("wasn't saved"));
  expect(pick("Longest talk").value).toBe("30");
});
