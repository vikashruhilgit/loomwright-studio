// Wright's look (D216): kept in the window's storage, checked when read, and shared between windows.
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const fresh = async () => {
  vi.resetModules();
  return import("./look");
};
beforeEach(() => window.localStorage.clear());

describe("Wright's look", () => {
  it("is the whale until the owner picks, and the pick is there at the next start", async () => {
    const first = await fresh();
    expect(first.wrightLook()).toBe("whale");
    expect(first.setWrightLook("spool")).toBe(true);
    expect((await fresh()).wrightLook()).toBe("spool");
  });

  it("reads anything it doesn't know as the whale", async () => {
    for (const value of ["", "kraken", "octopus", "Spool"]) {
      window.localStorage.setItem("loomwright-studio.wright-look", value);
      expect((await fresh()).wrightLook()).toBe("whale");
    }
  });

  it("says when a pick couldn't be kept, and still holds it for this run", async () => {
    const look = await fresh();
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(look.setWrightLook("jellyfish")).toBe(false);
    refuse.mockRestore();
    expect(look.wrightLook()).toBe("jellyfish");
  });
});
