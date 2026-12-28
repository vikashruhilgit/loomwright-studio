import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISK_CLEAN_CARD_SOURCE, anyDeferredNotice, requestApproval } from "../src/approvals/store.js";
import { dueCards } from "../src/health/disk/clean.js";
import { readBounded } from "../src/loomwright/bounded-read.js";
import { pendingNotificationIds, recordNotification } from "../src/notifications/record.js";
import { sinceWrite } from "../src/store/since-write.js";
import { DB_FILENAME, Store } from "../src/store/store.js";

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-since-"));
  store = new Store({ dataDir: dir });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const note = "INSERT INTO events (kind, actor, payload_json) VALUES ('note', 'kernel', '{}')";
const count = (): number => store.prepare<[], number>("SELECT count(*) FROM events").pluck().get() as number;

describe("sinceWrite (D241): an idle kernel's read is not repeated", () => {
  it("reads once while nothing is written, and again at once after a write by this or another connection", () => {
    const read = vi.fn(count);
    const ask = (): number => sinceWrite(store, "events", read);
    const before = ask();
    expect([ask(), ask()]).toEqual([before, before]);
    expect(read).toHaveBeenCalledTimes(1);
    store.prepare(note).run();
    expect(ask()).toBe(before + 1);
    const other = new Database(join(dir, DB_FILENAME));
    other.prepare(note).run();
    other.close();
    expect(ask()).toBe(before + 2);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("keeps each question apart, and an answer that is undefined", () => {
    const none = vi.fn(() => undefined);
    sinceWrite(store, "a", none);
    sinceWrite(store, "a", none);
    expect(none).toHaveBeenCalledTimes(1);
    expect(sinceWrite(store, "b", () => 1)).toBe(1);
  });

  it("keeps nothing read inside a transaction, so a rolled-back row is never answered", () => {
    const before = sinceWrite(store, "events", count);
    expect(() =>
      store.transaction(() => {
        store.prepare(note).run();
        expect(sinceWrite(store, "events", count)).toBe(before + 1);
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(sinceWrite(store, "events", count)).toBe(before);
  });

  it("runs a step that wrote, or threw, again", () => {
    const writes = vi.fn(() => store.prepare(note).run());
    sinceWrite(store, "step", writes);
    sinceWrite(store, "step", writes);
    expect(writes).toHaveBeenCalledTimes(2);
    const throws = vi.fn(() => {
      throw new Error("no");
    });
    for (let i = 0; i < 2; i++) expect(() => sinceWrite(store, "bad", throws)).toThrow("no");
    expect(throws).toHaveBeenCalledTimes(2);
  });

  it("a notification, a decided clean card and a deferred notice are each seen on the very next look", () => {
    const now = new Date("2026-12-28T00:00:00.000Z");
    expect([pendingNotificationIds(store, 5), dueCards(store), sinceWrite(store, "d", () => anyDeferredNotice(store))]).toEqual([[], [], false]);
    const n = recordNotification(store, { source: "kernel:test", title: "t", body: "b" }, now);
    expect(pendingNotificationIds(store, 5)).toEqual([n.id]);
    const card = requestApproval(store, { agent: null, sessionId: null, action: "clean", payload: { source: DISK_CLEAN_CARD_SOURCE, action_id: "x" }, source: "tool" }, now).id;
    expect(dueCards(store)).toEqual([]);
    store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny' WHERE id = ?").run(card);
    expect(dueCards(store).map((c) => c.id)).toEqual([card]);
    store.prepare("INSERT INTO approvals (requesting_agent, action, payload_json, requested_at, status) VALUES ('wright', 'ask', '{}', ?, 'pending')").run(now.toISOString());
    const id = store.prepare<[], number>("SELECT max(id) FROM approvals").pluck().get();
    store.prepare("INSERT INTO events (kind, actor, payload_json) VALUES ('approval_requested', 'kernel', ?)").run(JSON.stringify({ id, notice_after: "2026-12-28T00:02:00.000Z" }));
    expect(sinceWrite(store, "d", () => anyDeferredNotice(store))).toBe(true);
  });
});

describe("readBounded takes only what the file needs", () => {
  it("never reserves the limit for a small file, and still refuses one over it", () => {
    const file = join(dir, "small.json");
    writeFileSync(file, "{\"é\":1}");
    const alloc = vi.spyOn(Buffer, "alloc");
    try {
      expect(readBounded(file, 2 * 1024 * 1024)).toEqual({ kind: "ok", text: "{\"é\":1}" });
      expect(Math.max(...alloc.mock.calls.map((c) => c[0]))).toBeLessThan(1024);
    } finally {
      alloc.mockRestore();
    }
    writeFileSync(file, "x".repeat(100));
    expect(readBounded(file, 100)).toEqual({ kind: "ok", text: "x".repeat(100) });
    expect(readBounded(file, 99)).toEqual({ kind: "too_large" });
    writeFileSync(file, "");
    expect(readBounded(file, 99)).toEqual({ kind: "ok", text: "" });
  });

  it("reads a file that grew since its size was read to its end, still up to the limit", () => {
    const file = join(dir, "grown.json");
    const text = "y".repeat(20_000);
    writeFileSync(file, text);
    expect(readBounded(file, 20_000, () => 3)).toEqual({ kind: "ok", text });
    expect(readBounded(file, 19_999, () => 3)).toEqual({ kind: "too_large" });
  });
});
