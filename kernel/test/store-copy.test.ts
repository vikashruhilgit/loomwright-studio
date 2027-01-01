// The database's way back, stopped at every step it takes on the disk, as a `kill -9` would, and then done again. What an
// install does with it is in `service-launchd.test.ts`.
import Database from "better-sqlite3";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREVIOUS_STORE_DIRNAME, REPLACED_STORE_DIRNAME, keepStore, restoreStore } from "../src/service/store-copy.js";

/** Steps left until the process is gone. From then on nothing it does reaches the disk, its cleaning up included. */
const kill = vi.hoisted(() => ({ after: Number.POSITIVE_INFINITY }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const step =
    <A extends unknown[], R>(does: (...args: A) => R) =>
    (...args: A): R => {
      if (kill.after <= 0) throw new Error("killed");
      kill.after -= 1;
      return does(...args);
    };
  return { ...fs, copyFileSync: step(fs.copyFileSync), renameSync: step(fs.renameSync), rmSync: step(fs.rmSync) };
});

const OLD = { versions: [1], notes: ["before", "only in the log"] };
const NEW = { versions: [1, 2], notes: ["before", "only in the log", "by the new kernel"] };
let root: string;
let dataDir: string;
let appRoot: string;

/** Writes as a killed kernel does: what was written last is still only in the log beside the main file. */
function write(...steps: readonly string[]): void {
  const live = mkdtempSync(join(root, "live-"));
  const files = (dir: string): string[] => readdirSync(dir).filter((name) => name.startsWith("studio.db"));
  for (const name of files(dataDir)) cpSync(join(dataDir, name), join(live, name));
  const db = new Database(join(live, "studio.db"));
  db.pragma("journal_mode = WAL");
  for (const [i, sql] of steps.entries()) {
    db.exec(sql);
    if (i < steps.length - 1) db.pragma("wal_checkpoint(TRUNCATE)");
  }
  for (const name of files(live)) cpSync(join(live, name), join(dataDir, name));
  db.close();
}

/** Reads a copy: opening a database can change the files beside it. */
function read(dir: string): { versions: unknown[]; notes: unknown[] } {
  const copy = mkdtempSync(join(root, "read-"));
  for (const name of readdirSync(dir).filter((n) => n.startsWith("studio.db"))) cpSync(join(dir, name), join(copy, name));
  const db = new Database(join(copy, "studio.db"), { fileMustExist: true });
  const out = { versions: db.prepare("SELECT version FROM schema_migrations").pluck().all(), notes: db.prepare("SELECT body FROM notes").pluck().all() };
  db.close();
  return out;
}

/** An install whose new kernel changed the schema and is gone. */
function migrated(): void {
  root = realpathSync(mkdtempSync(join(tmpdir(), "store-copy-")));
  dataDir = join(root, "data");
  appRoot = join(dataDir, "app");
  mkdirSync(appRoot, { recursive: true });
  write(
    "CREATE TABLE schema_migrations (version INTEGER); INSERT INTO schema_migrations VALUES (1); CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('before');",
    "INSERT INTO notes VALUES ('only in the log');",
  );
  keepStore(dataDir, appRoot);
  write("INSERT INTO schema_migrations VALUES (2); INSERT INTO notes VALUES ('by the new kernel');");
}

/** `restoreStore`, killed after `steps` steps. False once it ends before that. */
function killedAfter(steps: number): boolean {
  kill.after = steps;
  try {
    restoreStore(dataDir, appRoot);
    return false;
  } catch (err) {
    if (!(err as Error).message.includes("killed")) throw err;
    return true;
  } finally {
    kill.after = Number.POSITIVE_INFINITY;
  }
}

beforeEach(migrated);
afterEach(() => (kill.after = Number.POSITIVE_INFINITY));

describe("a way back that is cut off", () => {
  it("leaves a whole database at every step, and a second try finishes it with both databases kept", () => {
    let steps = 0;
    for (; killedAfter(steps); steps += 1) {
      const now = read(dataDir);
      expect([OLD, NEW], `killed after ${steps}`).toContainEqual(now);
      restoreStore(dataDir, appRoot);
      expect(read(dataDir), `killed after ${steps}, tried again`).toEqual(OLD);
      expect(read(join(dataDir, REPLACED_STORE_DIRNAME)), `killed after ${steps}, the changed one`).toEqual(NEW);
      expect(existsSync(join(appRoot, PREVIOUS_STORE_DIRNAME))).toBe(false);
      migrated();
    }
    // It did stop on the way, and the last run went through.
    expect(steps).toBeGreaterThan(5);
    expect(read(dataDir)).toEqual(OLD);
    expect(readdirSync(appRoot)).toEqual([]);
  });

  it("and then another install: its copy is a whole database the old kernel can open", () => {
    for (let steps = 0; killedAfter(steps); steps += 1) {
      keepStore(dataDir, appRoot);
      expect(read(join(appRoot, PREVIOUS_STORE_DIRNAME)), `killed after ${steps}`).toEqual(OLD);
      migrated();
    }
  });
});
