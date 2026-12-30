// The fake bridge refuses what the real main process refuses, so a test can't pass on a request the app never sends.
import { describe, expect, it } from "vitest";
import type { ApiRequest } from "../api/contract";
import { fakeBridge, ok } from "./fake-bridge";

describe("fakeBridge", () => {
  it("refuses a path with an id written into it, even when a test routes it, and takes the template with params", async () => {
    const fake = fakeBridge();
    fake.route("POST /budget/alerts/2/dismiss", () => ok({}));
    fake.route("POST /budget/alerts/:id/dismiss", () => ok({}));
    const refused = { ok: false, status: 400, body: { error: "not_in_contract" } };
    // @ts-expect-error a literal path is not a contract route's path
    const literal: ApiRequest = { method: "POST", path: "/budget/alerts/2/dismiss" };
    expect(await fake.bridge.request(literal)).toEqual(refused);
    expect(await fake.bridge.request({ method: "POST", path: "/budget/alerts/:id/dismiss" })).toEqual(refused);
    expect(fake.requests).toEqual([]);
    expect(await fake.bridge.request({ method: "POST", path: "/budget/alerts/:id/dismiss", params: { id: 2 } })).toEqual(ok({}));
  });

  it("refuses a value the app's preferences don't know, and with it the whole patch", async () => {
    const { bridge } = fakeBridge();
    const before = await bridge.prefs?.get();
    // @ts-expect-error not one of the two places a browser task works in
    expect(await bridge.prefs?.set({ browserTasks: "corner", notifications: false })).toEqual(before);
    expect(await bridge.prefs?.set({ browserTasks: "window" })).toEqual({ ...before, browserTasks: "window" });
  });
});
