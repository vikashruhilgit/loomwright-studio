// The owner's Notifications switch (D313): off means no pop-up at all, the record says why, and on again shows nothing old.
// The notifier is a stub; no session, no model.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startApiServer } from "../src/api/index.js";
import type { ApiServer } from "../src/api/index.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { runStepAsync } from "../src/loop/steps.js";
import { NOTIFICATIONS_FILE, OSASCRIPT_PATH, deliverPendingNotifications, deliveryStepKey, getNotification, notificationsOn, recordNotification, setNotifications, withQuiet } from "../src/notifications/index.js";
import type { NotifierDeps } from "../src/notifications/index.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";
import { stubProvider, unexpectedAbandon } from "./session-fakes.js";

const TOKEN = "0123456789abcdef".repeat(4);
let env: LoopEnv;
let posts: number;
let server: ApiServer | undefined;

beforeEach(() => {
  env = loopEnv("2026-12-30T10:00:00.000Z");
  posts = 0;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  env.cleanup();
});

const notifier: NotifierDeps = {
  platform: "darwin",
  isExecutable: (p) => p === OSASCRIPT_PATH,
  exec: async () => {
    posts += 1;
    return { status: 0, signal: null, timedOut: false, stdout: "", stderr: "" };
  },
};
const tick = (): Promise<void> => deliverPendingNotifications({ store: env.store, now: env.now }, notifier);
const record = (): number => recordNotification(env.store, { source: "kernel:test", title: "t", body: "b" }, env.now()).id;
const statusOf = (id: number) => getNotification(env.store, id);

describe("while the switch is off", () => {
  it("shows nothing and records it as not shown, never as failed", async () => {
    expect(setNotifications(env.store, false, env.now())).toBe(false);
    const id = record();
    await tick();
    expect(posts).toBe(0);
    expect(statusOf(id)).toMatchObject({ delivery_status: "not_shown", delivery_detail: "notifications are off", delivered_at: null });
    expect(events(env.store, "notification_delivery_failed")).toEqual([]);
  });

  it("keeps the outcome of one that was shown just before it went off", async () => {
    const id = record();
    await runStepAsync(env.store, deliveryStepKey(id), async () => ({ status: "delivered", detail: "shown", posted: true }), { now: env.now });
    setNotifications(env.store, false, env.now());
    await tick();
    expect(statusOf(id)).toMatchObject({ delivery_status: "delivered" });
  });

  it("turns off Loomwright's own banners in what Studio starts, and leaves the environment alone when on", () => {
    expect(withQuiet({ PATH: "/bin" }, env.store.dataDir)).toEqual({ PATH: "/bin" });
    setNotifications(env.store, false, env.now());
    expect(withQuiet({ PATH: "/bin", LOOMWRIGHT_DESKTOP_NOTIFICATIONS: "1" }, env.store.dataDir)).toEqual({ PATH: "/bin", LOOMWRIGHT_DESKTOP_NOTIFICATIONS: "0" });
  });
});

describe("switching on again", () => {
  it("shows nothing old, and the next one is shown", async () => {
    setNotifications(env.store, false, env.now());
    const old = Array.from({ length: 30 }, record);
    setNotifications(env.store, true, env.now());
    await tick();
    expect(posts).toBe(0);
    expect(new Set(old.map((id) => statusOf(id)?.delivery_status))).toEqual(new Set(["not_shown"]));
    record();
    await tick();
    expect(posts).toBe(1);
  });
});

describe("the setting", () => {
  it("is on unless the file plainly says off, and a change is recorded once", () => {
    mkdirSync(join(env.store.dataDir, "config"), { recursive: true });
    for (const text of ["{", "null", '{"on":"no"}', "false"]) {
      writeFileSync(join(env.store.dataDir, NOTIFICATIONS_FILE), text);
      expect(notificationsOn(env.store.dataDir)).toBe(true);
    }
    for (const on of [false, false, true]) setNotifications(env.store, on, env.now());
    expect(events(env.store, "notifications_set").map((e) => e.payload)).toEqual([{ on: false }, { on: true }]);
  });

  it("is the owner's: read and set over the API, refused to a session", async () => {
    server = await startApiServer(
      {
        store: env.store,
        sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon, loomwrightStatus: () => ({ status: "error", reason: "not_found", path: null }) as never },
        loop: { start: () => {}, stop: async () => {} },
        authProviders: [stubProvider()],
        token: TOKEN,
        routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
      },
      { now: () => env.now() },
    );
    const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(`http://127.0.0.1:${server!.port}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    expect(await api("PUT", "/settings/notifications", { on: false }, { [SESSION_MARKER_HEADER]: "1" })).toMatchObject({ status: 403, body: { error: "session_refused" } });
    expect((await api("GET", "/settings")).body.notifications_on).toBe(true);
    expect(await api("PUT", "/settings/notifications", { on: "no" })).toMatchObject({ status: 400 });
    expect(await api("PUT", "/settings/notifications", { on: false })).toEqual({ status: 200, body: { on: false } });
    expect((await api("GET", "/settings")).body.notifications_on).toBe(false);
  });
});
