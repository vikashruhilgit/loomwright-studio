// D240: a failure the owner was shown is kept as one `app_failure` event, and nothing but closed shapes can reach it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_FAILURES_PATH, APP_FAILURE_EVENT, appFailuresPart } from "../src/console/app-failures.js";
import { countsAsOwnerSeen } from "../src/console/away.js";
import type { ContributedRouteResponse, RouteCaller } from "../src/features/contribution.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d240-"));
  store = new Store({ dataDir: join(tmp, "data") });
});
afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const GOOD = { action: "Approve a card", happened: "unknown", code: "timeout", at: "2026-12-28T10:00:00.000Z", request: "POST /approvals/:id/approve" };
const post = (body: unknown, caller: RouteCaller = { client: "app" }): Promise<ContributedRouteResponse> => {
  const [route] = appFailuresPart.routes;
  if (route === undefined) throw new Error("no route");
  return route.handler({ params: {}, query: {}, body, store, now: () => new Date("2026-12-28T10:05:00.000Z"), caller });
};
const kept = (): unknown[] => events(store, APP_FAILURE_EVENT);

describe("POST /app/failures", () => {
  it("keeps one event, with when it failed", async () => {
    expect(await post(GOOD)).toEqual({ status: 200, body: { ok: true } });
    expect(await post({ action: "Stop a session", happened: "no", code: "not_found", at: GOOD.at, status: 404 })).toMatchObject({ status: 200 });
    expect(kept()).toHaveLength(2);
    const [first] = store.prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? ORDER BY id").all(APP_FAILURE_EVENT);
    const { at, ...rest } = GOOD;
    expect(first?.at).toBe("2026-12-28T10:05:00.000Z");
    expect(JSON.parse(first?.payload_json ?? "")).toEqual({ ...rest, failed_at: at });
  });

  it.each([
    ["no body", undefined],
    ["a server's words", { ...GOOD, message: "x" }],
    ["an address in the step", { ...GOOD, action: "Send to ana@example.test" }],
    ["a path in the step", { ...GOOD, action: "Read /Users/x" }],
    ["a code that is a sentence", { ...GOOD, code: "It broke" }],
    ["a filled route", { ...GOOD, request: "POST /approvals/412/approve" }],
    ["a query", { ...GOOD, request: "GET /x?token=abc" }],
    ["a time that isn't one", { ...GOOD, at: "today" }],
    ["a status that isn't one", { ...GOOD, status: 7 }],
    ["a guess at what happened", { ...GOOD, happened: "probably" }],
  ])("refuses %s and keeps nothing", async (_what, body) => {
    expect(await post(body)).toEqual({ status: 400, body: { error: "bad_request" } });
    expect(kept()).toEqual([]);
  });

  it("refuses a session and the CLI, and is never an owner act", async () => {
    expect(await post(GOOD, { client: "session" } as RouteCaller)).toMatchObject({ status: 403 });
    expect(await post(GOOD, { client: "cli" })).toMatchObject({ status: 403 });
    expect(kept()).toEqual([]);
    expect(countsAsOwnerSeen("POST", APP_FAILURES_PATH, "app")).toBe(false);
  });
});
