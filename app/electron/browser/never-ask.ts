// The sites where Studio doesn't ask whether the owner wants to stay signed in (D325), because they said "Never for this site".
//
// - The list tells where the owner has accounts. So it is never on the disk as it is, but encrypted with a key in the computer's own
//   key store, and it goes to no log and not to the kernel. The key store isn't touched before there is a list.
// - It isn't behind the finger, as the sign-ins are: Studio has to know it while they are locked, or it would ask all the same.
// - A list that can't be read counts as one with every site on it. The owner is told, and can begin a new one.
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Vault } from "../approval-phrase";
import { writeAtomically } from "../write-atomically";

export const NEVER_FILE = "never-ask.locked";
const MOST = 2_000;
/** The file's size would tell how long the list is. */
const PAGE = 4_096;

export interface NeverAsk {
  /** What is known without waiting. The key store can ask the owner something, and that can stay open for hours. */
  known(): ReadonlySet<string> | "unreadable" | undefined;
  read(): Promise<unknown>;
  has(site: string): Promise<boolean>;
  /** False when it holds only until Studio quits. */
  add(site: string): Promise<boolean>;
  remove(site: string): Promise<boolean>;
  /** Deletes the list. It waits for no key store. */
  clear(): Promise<boolean>;
}

/** `dir` is the list's alone, and goes with it. */
export function createNeverAsk(dir: string, vault: Vault): NeverAsk {
  const file = join(dir, NEVER_FILE);
  let known: ReadonlySet<string> | "unreadable" | undefined;
  let last: Promise<unknown> = Promise.resolve();
  /** The list was deleted this often. What began before that no longer counts. */
  let clears = 0;
  let writing: Promise<unknown> = Promise.resolve();
  function inTurn<T>(late: T, work: (over: () => boolean) => Promise<T>): Promise<T> {
    const mine = clears;
    const over = (): boolean => mine !== clears;
    const done = last.then(() => (over() ? late : work(over)));
    last = done.catch(() => undefined);
    return done;
  }
  async function read(over: () => boolean): Promise<ReadonlySet<string> | "unreadable"> {
    if (known !== undefined) return known;
    let found: ReadonlySet<string> | "unreadable";
    try {
      const secret = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const list: unknown = secret === undefined ? [] : JSON.parse(await vault.decrypt(Buffer.from(secret, "base64")));
      if (!Array.isArray(list) || !list.every((site) => typeof site === "string")) throw new Error("not a list");
      found = new Set(list as string[]);
    } catch {
      // The reason may quote what was read.
      found = "unreadable";
    }
    return over() ? new Set() : (known = found);
  }
  async function write(sites: ReadonlySet<string>, over: () => boolean): Promise<boolean> {
    try {
      if (sites.size === 0) {
        await rm(dir, { recursive: true, force: true });
        return true;
      }
      if (!(await vault.available())) return false;
      const text = JSON.stringify([...sites]);
      const secret = (await vault.encrypt(text.padEnd(Math.ceil(text.length / PAGE) * PAGE))).toString("base64");
      if (over()) return false;
      const put = mkdir(dir, { recursive: true }).then(() => writeAtomically(file, secret));
      writing = put.catch(() => undefined);
      await put;
      return true;
    } catch {
      return false;
    }
  }
  return {
    known: () => known,
    read: () => inTurn<unknown>(undefined, read),
    has: (site) => inTurn(false, async (over) => {
      const list = await read(over);
      return list === "unreadable" || list.has(site);
    }),
    add: (site) => inTurn(false, async (over) => {
      const list = await read(over);
      // What can't be read isn't replaced: nothing is asked then anyway.
      if (list === "unreadable" || over()) return false;
      if (list.has(site)) return true;
      known = new Set([...list, site].slice(-MOST));
      return write(known, over);
    }),
    remove: (site) => inTurn(true, async (over) => {
      const list = await read(over);
      if (over()) return true;
      if (list === "unreadable") return false;
      if (!list.has(site)) return true;
      const rest = new Set([...list].filter((one) => one !== site));
      if (!(await write(rest, over))) return false;
      if (!over()) known = rest;
      return true;
    }),
    clear: async () => {
      clears += 1;
      known = new Set();
      last = Promise.resolve();
      await writing;
      // With what a write left behind that ended in the middle.
      return rm(dir, { recursive: true, force: true }).then(() => true, () => false);
    },
  };
}
