// What the window may ask of the kept sign-ins, and what it hears (D283).
import { describe, expect, it, vi } from "vitest";
import { keptTabsAct, keptTabsAction, keptTabsState } from "./kept-tabs-link";
import type { SignedInSites } from "./signed-in";

const sitesOf = (some: Partial<SignedInSites>): SignedInSites => ({ logins: () => ({ list: [], unlisted: 0 }), ...some }) as SignedInSites;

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
    // Also of one in the list: a full Studio is said only when it is full.
    for (const [locked, came, why] of [[false, "no-room", "no-room"], [false, false, "failed"], [true, false, "locked"]] as const) {
      const sites = sitesOf({ open: () => came, openLogin: () => came, locked: () => locked, sites: () => listed });
      expect(await keptTabsAct(sites, { do: "open", name: "shop.test" })).toEqual({ ok: false, why });
      expect(await keptTabsAct(sites, { do: "open-login", id: "a".repeat(32) })).toEqual({ ok: false, why });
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

describe("the saved logins", () => {
  const ID = "a".repeat(32);
  const LOGIN = { id: ID, site: "https://shop.test", username: "ada", saved: "2026-12-01T10:00:00.000Z", changed: "2026-12-01T10:00:00.000Z" };
  const stateOf = (some: ReturnType<SignedInSites["logins"]>, locked = false) => keptTabsState(sitesOf({ look: async () => ({ ready: true, saved: true }), neverHere: () => [], locked: () => locked, waiting: () => 0, sites: () => [], logins: () => some }));

  it("go to the window with their site and username alone, and not while locked", async () => {
    expect((await stateOf({ list: [LOGIN], unlisted: 0 })).logins).toEqual([{ id: ID, site: "https://shop.test", username: "ada" }]);
    const locked = await stateOf({ list: [LOGIN], unlisted: 1 }, true);
    expect([locked.logins, locked.loginsTrouble]).toEqual([undefined, undefined]);
  });
  it("say what is wrong with their list", async () => {
    const said = async (some: Partial<ReturnType<SignedInSites["logins"]>>) => (await stateOf({ list: [], unlisted: 0, ...some })).loginsTrouble;
    expect([await said({}), await said({ unlisted: 2 }), await said({ trouble: "refused" }), await said({ trouble: "damaged" }), await said({ trouble: "list-gone" }), await said({ trouble: "newer" }), await said({ trouble: "failed" })]).toEqual([undefined, "older", "lost", "lost", "lost", "later", "later"]);
  });
  it("take these words from the window, and no others", () => {
    const remember = { do: "remember", tab: 1, host: "shop.test", stay: true, login: false };
    for (const right of [remember, { do: "change-login", id: ID, username: "" }, { do: "change-login", id: ID, username: "ada", password: "made-up" }, { do: "delete-login", id: ID }, { do: "open-login", id: ID }, { do: "delete-all-logins" }]) expect(keptTabsAction({ ...right, more: 1 })).toEqual(right);
    for (const wrong of [{ ...remember, stay: false }, { ...remember, login: 1 }, { ...remember, host: "" }, { do: "change-login", id: ID }, { do: "change-login", id: "../signed-in", username: "ada" }, { do: "change-login", id: ID, username: "ada", password: "" }, { do: "change-login", id: ID, username: "ada", password: 1 }, { do: "change-login", id: ID, username: "a".repeat(321) }, { do: "delete-login" }, { do: "delete-login", id: "signed-in" }, { do: "show-login", id: ID }]) expect(keptTabsAction(wrong)).toBeUndefined();
  });
  it("answer for each of the two that were asked for", async () => {
    const act = (stay: boolean, login: boolean, answer: Awaited<ReturnType<SignedInSites["remember"]>>) => keptTabsAct(sitesOf({ remember: async () => answer }), { do: "remember", tab: 1, host: "shop.test", stay, login });
    const kept = { kept: true, saved: true, left: false, also: [] } as const;
    expect(await act(true, true, { stay: kept, login: { ok: true } })).toEqual({ ok: true, login: "saved" });
    expect(await act(true, true, { stay: kept, login: { ok: false, why: "already" } })).toEqual({ ok: true, login: "already" });
    expect(await act(true, true, { stay: { kept: false, why: "not-lasting" }, login: { ok: true } })).toEqual({ ok: false, why: "not-lasting", login: "saved" });
    expect(await act(false, true, { login: { ok: true } })).toEqual({ ok: true, login: "saved" });
    expect(await act(false, true, { login: { ok: false, why: "bad-site" } })).toEqual({ ok: false, why: "failed", login: "failed" });
  });
  it("get a new password as bytes, and only if there is one", async () => {
    const given: (string | undefined)[] = [];
    const changeLogin = vi.fn(async (_id: string, { password }: { password?: Buffer }) => {
      given.push(password?.toString());
      return { ok: true, left: true } as const;
    });
    const act = (more: object) => keptTabsAct(sitesOf({ changeLogin }), { do: "change-login", id: ID, username: "ada", ...more });
    expect([await act({ password: "pässword" }), await act({})]).toEqual([{ ok: true, left: true }, { ok: true, left: true }]);
    expect(given).toEqual(["pässword", undefined]);
  });
});

describe("filling in", () => {
  const ID = "b".repeat(32);
  const FILL = { do: "fill-login", tab: 3, id: ID, site: "https://shop.test" } as const;
  it("takes the tab, the login and the site the owner saw, and nothing else", async () => {
    expect(keptTabsAction({ ...FILL, password: "x" })).toEqual(FILL);
    for (const wrong of [{ tab: "3" }, { id: "b" }, { site: "" }, { site: undefined }]) expect(keptTabsAction({ ...FILL, ...wrong })).toBeUndefined();
    const fillLogin = vi.fn(async (): ReturnType<SignedInSites["fillLogin"]> => ({ ok: true }));
    const act = () => keptTabsAct(sitesOf({ fillLogin }), FILL);
    expect([await act(), fillLogin.mock.calls]).toEqual([{ ok: true }, [[3, ID, "https://shop.test"]]]);
    for (const [why, said] of [["moved", "moved"], ["unsure", "unsure"], ["cancelled", "cancelled"], ["locked", "locked"], ["refused", "refused"], ["damaged", "failed"]] as const) {
      fillLogin.mockResolvedValue({ ok: false, why });
      expect(await act()).toEqual({ ok: false, why: said });
    }
  });
});
