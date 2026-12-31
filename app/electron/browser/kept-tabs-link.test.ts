// What the window may ask of the kept sign-ins, and what it hears (D283).
import { describe, expect, it, vi } from "vitest";
import { keptTabsAct, keptTabsAction, keptTabsState } from "./kept-tabs-link";
import type { SignedInSites } from "./signed-in";

const sitesOf = (some: Partial<SignedInSites>): SignedInSites => some as SignedInSites;

describe("the window's words", () => {
  it("pass as they are meant, without anything added", () => {
    expect(keptTabsAction({ do: "keep", tab: 1, host: "shop.test", more: 1 })).toEqual({ do: "keep", tab: 1, host: "shop.test" });
    for (const what of ["save", "open", "sign-out"]) expect(keptTabsAction({ do: what, name: "shop.test", tab: 1 })).toEqual({ do: what, name: "shop.test" });
    for (const what of ["unlock", "lock", "sign-out-of-everything"]) expect(keptTabsAction({ do: what, name: "x" })).toEqual({ do: what });
  });
  it.each([undefined, null, "lock", 1, [], {}, { do: "constructor" }, { do: ["lock"] }, { do: "keep", tab: 1 }, { do: "keep", tab: "1", host: "a.test" }, { do: "keep", tab: 1.5, host: "a.test" }, { do: "open" }, { do: "open", name: "" }, { do: "sign-out", name: "a".repeat(301) }, { do: "save", name: {} }])(
    "aren't an action: %j",
    (given) => expect(keptTabsAction(given)).toBeUndefined(),
  );
});

describe("the answers", () => {
  it("say why keeping didn't work, and what is missing when it did", async () => {
    const keep = vi.fn(async (): ReturnType<SignedInSites["keep"]> => ({ kept: false, why: "not-lasting" }));
    const act = () => keptTabsAct(sitesOf({ keep }), { do: "keep", tab: 7, host: "shop.test" });
    expect([await act(), keep.mock.calls]).toEqual([{ ok: false, why: "not-lasting" }, [[7, "shop.test"]]]);
    keep.mockResolvedValue({ kept: true, saved: true, left: false, also: [] });
    expect(await act()).toEqual({ ok: true });
    keep.mockResolvedValue({ kept: true, saved: false, left: true, also: ["mail.test"] });
    expect(await act()).toEqual({ ok: true, left: true, unsaved: true, also: ["mail.test"] });
  });
  it("say when a sign-in may be left after signing out of one site", async () => {
    const act = (left: boolean) => keptTabsAct(sitesOf({ signOutOf: async () => (left ? { ok: true, left } : { ok: true }) }), { do: "sign-out", name: "shop.test" });
    expect([await act(false), await act(true)]).toEqual([{ ok: true }, { ok: true, left: true }]);
  });
  it("tell a no of the owner's from a failure, and nothing finer", async () => {
    for (const [why, said] of [["cancelled", "cancelled"], ["refused", "refused"], ["locked_out", "failed"], ["unavailable", "failed"]] as const) {
      const sites = sitesOf({ unlock: async () => ({ ok: false, why }), signOutOfEverything: async () => ({ ok: false, why }) });
      expect(await keptTabsAct(sites, { do: "unlock" })).toEqual({ ok: false, why: said });
      expect(await keptTabsAct(sites, { do: "sign-out-of-everything" })).toEqual({ ok: false, why: said });
    }
    const listed = [{ name: "shop.test", since: "", saved: true, tabs: [] }];
    for (const [locked, sites, why] of [[false, listed, "no-room"], [false, [], "failed"], [true, [], "locked"]] as const) {
      expect(await keptTabsAct(sitesOf({ open: () => false, locked: () => locked, sites: () => sites }), { do: "open", name: "shop.test" })).toEqual({ ok: false, why });
    }
    expect(await keptTabsAct(sitesOf({ saveAgain: async () => "not-saved" }), { do: "save", name: "shop.test" })).toEqual({ ok: false, why: "failed" });
  });
  it("while locked there is a number and no name", async () => {
    const state = await keptTabsState(sitesOf({ look: async () => ({ ready: true, saved: true }), neverHere: () => ["shop.test"], locked: () => true, waiting: () => 2, sites: () => [] }));
    expect(state).toEqual({ ready: true, saved: true, locked: true, waiting: 2, sites: [] });
    // Nothing saved: nothing to unlock, so the line stays, or "never" could not be undone.
    const open = await keptTabsState(sitesOf({ look: async () => ({ ready: true, saved: false }), neverHere: () => ["shop.test"], locked: () => true, waiting: () => 0, sites: () => [] }));
    expect(open.never).toEqual(["shop.test"]);
  });
});
