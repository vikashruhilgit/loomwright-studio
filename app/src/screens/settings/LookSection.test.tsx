// Settings, Talk (D216): Wright's look. A pick is kept and shown at once; a creature a crew member wears isn't offered.
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setWrightLook, wrightLook } from "../../components/Avatar/look";
import { fakeBridge } from "../../store/fake-bridge";
import { LookSection } from "./LookSection";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setWrightLook("whale");
});

const member = (id: string, name: string, shape: string) => ({ id, display_name: name, avatar: { shape, hue: "crew-teal" }, status: "active" });
const WRIGHT = member("wright", "Wright", "whale");
const show = (answer: () => unknown) => {
  const fake = fakeBridge();
  fake.route("GET /agents", answer as never);
  render(<LookSection api={fake.bridge} />);
};
const roster = (...agents: unknown[]) => () => ({ ok: true, status: 200, body: { agents: [WRIGHT, ...agents] } });
const pick = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const worn = (name: RegExp) => pick(name).getAttribute("aria-pressed") === "true";

describe("Settings, Wright's look", () => {
  it("offers the three looks, and a pick is kept", async () => {
    show(roster(member("pim", "Pim", "octopus")));
    expect(screen.getAllByRole("button").map((b) => b.lastElementChild?.textContent).slice(0, 2)).toEqual(["Whale", "Spool"]);
    expect(worn(/Whale/)).toBe(true);
    await waitFor(() => expect(pick(/Jellyfish/).disabled).toBe(false));
    fireEvent.click(pick(/Jellyfish/));
    expect(worn(/Jellyfish/)).toBe(true);
    expect(wrightLook()).toBe("jellyfish");
  });

  it("can't take a creature a crew member wears, and names who wears it", async () => {
    show(roster(member("pim", "Pim", "jellyfish")));
    expect(await screen.findByText("Pim wears it")).toBeTruthy();
    expect(pick(/Jellyfish/).disabled).toBe(true);
    expect(pick(/Spool/).disabled).toBe(false);
    // Taken after Wright had it: Wright keeps the look, and the page says so.
    act(() => void setWrightLook("jellyfish"));
    expect(screen.getByText("Pim wears it too")).toBeTruthy();
    expect(pick(/Jellyfish/).disabled).toBe(false);
  });

  it("offers only Wright's own looks while the crew can't be read", async () => {
    show(() => ({ ok: false, status: 500, body: { error: "x", message: "x" } }));
    expect(screen.getByText("Checking the crew…")).toBeTruthy();
    expect(await screen.findByText("The crew can't be read right now")).toBeTruthy();
    expect(pick(/Jellyfish/).disabled).toBe(true);
    expect(pick(/Spool/).disabled).toBe(false);
  });

  it("says when a pick wasn't saved", async () => {
    show(roster());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    fireEvent.click(pick(/Spool/));
    expect(screen.getByRole("alert").textContent).toMatch(/wasn't saved/);
    expect(worn(/Spool/)).toBe(true);
  });
});
