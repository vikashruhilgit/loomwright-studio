// The database's part of `studio service install`'s way back (upgrade rollback).
//
// A new kernel migrates `studio.db` at its first start, before it answers. If it then fails its start check, the previous
// kernel comes back to a database it refuses to open (`StoreSchemaTooNewError`), so putting back only the program left no
// kernel running at all. Install therefore copies the database while no kernel runs (the old one has ended, the new one
// hasn't started), and a rollback puts that copy back with the old kernel.
//
// The copy goes back only when the failed kernel changed the database's schema. With the schema as it was, the old kernel
// opens the database as it is, and what was written meanwhile stays. A database that is replaced is kept in the data dir
// (`REPLACED_STORE_DIRNAME`), never thrown away: after an install that was interrupted, days of work may be in it.
//
// The copy is a clone on APFS (`COPYFILE_FICLONE`): immediate, and it takes no room until one of the two changes.
import Database from "better-sqlite3";
import { constants, copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DB_FILENAME } from "../store/store.js";

/** `<dataDir>/app/.previous.store/`: the database from before the install, until the start check passes or a rollback uses it. */
export const PREVIOUS_STORE_DIRNAME = ".previous.store";

/** Beside it, only during a rollback: the same database as one file, on its way back. */
const RETURNING_STORE_DIRNAME = ".returning.store";

/** `<dataDir>/after-failed-update/`: the database a rollback replaced. The latest one only. */
export const REPLACED_STORE_DIRNAME = "after-failed-update";

/** The database and the files SQLite keeps beside it. The write-ahead log holds what the main file doesn't have yet. */
const SIDE_FILES: readonly string[] = [`${DB_FILENAME}-wal`, `${DB_FILENAME}-shm`, `${DB_FILENAME}-journal`];

/** The schema versions a database records, as one comparable text; `undefined` when it can't be read. */
function schemaOf(dir: string): string | undefined {
  let db: Database.Database | undefined;
  try {
    db = new Database(join(dir, DB_FILENAME), { readonly: true, fileMustExist: true });
    const rows = db.prepare("SELECT version FROM schema_migrations ORDER BY version").pluck().all();
    return rows.join(",");
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** Move what only the log holds into the main file, which then is the whole database. A cut in the middle loses nothing: SQLite goes on from the log. */
function settle(file: string): void {
  const db = new Database(file, { fileMustExist: true });
  try {
    db.pragma("journal_mode = DELETE");
  } finally {
    db.close();
  }
}

/** Copy the database files in `from` to the new dir `to`: aside first, then renamed, so a cut-off copy is never taken for one. */
function copyStore(from: string, to: string): void {
  const tmp = `${to}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  try {
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    for (const name of [DB_FILENAME, ...SIDE_FILES]) {
      if (existsSync(join(from, name))) copyFileSync(join(from, name), join(tmp, name), constants.COPYFILE_FICLONE);
    }
    rmSync(to, { recursive: true, force: true });
    renameSync(tmp, to);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Keep a copy of the database for a rollback. Only while no kernel runs. A copy an interrupted install left is the one the
 * kernel to go back to can open, so it is replaced only when the database's schema is still the same. Nothing to copy is
 * nothing to do. Throws when the copy can't be made: an install that couldn't go back must not go on.
 */
export function keepStore(dataDir: string, appRoot: string): void {
  if (!existsSync(join(dataDir, DB_FILENAME))) return;
  const kept = join(appRoot, PREVIOUS_STORE_DIRNAME);
  if (existsSync(kept)) {
    const before = schemaOf(kept);
    if (before !== undefined && before !== schemaOf(dataDir)) return;
  }
  copyStore(dataDir, kept);
}

/**
 * Put the kept database back when the kernel that failed changed the schema. Only while no kernel runs. Returns what was
 * done as one line, or `undefined` when the database stays as it is. Throws when a step fails, and the kept copy stays.
 *
 * It can be cut off anywhere and done again. Both databases are made one file each first, so the old one takes the new
 * one's place in a single rename: the data dir holds the whole new database until then and the whole old one after it.
 */
export function restoreStore(dataDir: string, appRoot: string): string | undefined {
  const kept = join(appRoot, PREVIOUS_STORE_DIRNAME);
  if (!existsSync(kept)) return undefined;
  const before = schemaOf(kept);
  if (before === undefined) return `the database's copy in ${kept} can't be read, so the database stays as the new kernel left it`;
  const now = schemaOf(dataDir);
  if (before === now) {
    rmSync(kept, { recursive: true, force: true });
    return undefined;
  }
  const back = join(appRoot, RETURNING_STORE_DIRNAME);
  copyStore(kept, back);
  settle(join(back, DB_FILENAME));
  const replaced = join(dataDir, REPLACED_STORE_DIRNAME);
  copyStore(dataDir, replaced);
  // The new kernel's log must be gone before the old main file is in place: SQLite would read the two as one database.
  if (now !== undefined) settle(join(dataDir, DB_FILENAME));
  // One that can't be read has no whole state to keep here. What there was of it is in `replaced`.
  for (const name of SIDE_FILES) rmSync(join(dataDir, name), { force: true });
  renameSync(join(back, DB_FILENAME), join(dataDir, DB_FILENAME));
  rmSync(back, { recursive: true, force: true });
  rmSync(kept, { recursive: true, force: true });
  return `restored the database from before this install; the one the new kernel had changed is in ${replaced}`;
}
