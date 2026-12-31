// The sites where Studio doesn't ask whether the owner wants to stay signed in (D325), because they said "Never for this site".
//
// - The list tells where the owner has accounts. So it is never on the disk as it is, but encrypted with a key in the computer's own
//   key store, and it goes to no log and not to the kernel. The key store isn't touched before there is a list.
// - It isn't behind the finger, as the sign-ins are: Studio has to know it while they are locked, or it would ask all the same.
// - A list that can't be read counts as one with every site on it.
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Vault } from "../approval-phrase";
import { writeAtomically } from "../write-atomically";

export const NEVER_FILE = "never-ask.locked";
const MOST = 2_000;

export interface NeverAsk {
  has(site: string): Promise<boolean>;
  /** False when it holds only until Studio quits. */
  add(site: string): Promise<boolean>;
  remove(site: string): Promise<boolean>;
  /** Deletes the list. */
  clear(): Promise<boolean>;
}

export function createNeverAsk(dir: string, vault: Vault): NeverAsk {
  const file = join(dir, NEVER_FILE);
  let known: ReadonlySet<string> | "unread" | undefined;
  let last: Promise<unknown> = Promise.resolve();
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = last.then(work);
    last = done.catch(() => undefined);
    return done;
  }
  async function read(): Promise<ReadonlySet<string> | "unread"> {
    if (known !== undefined) return known;
    try {
      const secret = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      const list: unknown = secret === undefined ? [] : JSON.parse(await vault.decrypt(Buffer.from(secret, "base64")));
      if (!Array.isArray(list) || !list.every((site) => typeof site === "string")) throw new Error("not a list");
      known = new Set(list as string[]);
    } catch {
      // The reason may quote what was read.
      known = "unread";
    }
    return known;
  }
  async function write(sites: ReadonlySet<string>): Promise<boolean> {
    try {
      if (sites.size === 0) await rm(file, { force: true });
      else {
        if (!(await vault.available())) return false;
        await mkdir(dir, { recursive: true });
        await writeAtomically(file, (await vault.encrypt(JSON.stringify([...sites]))).toString("base64"));
      }
      return true;
    } catch {
      return false;
    }
  }
  return {
    has: (site) => inTurn(async () => {
      const list = await read();
      return list === "unread" || list.has(site);
    }),
    add: (site) => inTurn(async () => {
      const list = await read();
      // What can't be read isn't replaced: nothing is asked then anyway.
      if (list === "unread") return false;
      if (list.has(site)) return true;
      known = new Set([...list, site].slice(-MOST));
      return write(known);
    }),
    remove: (site) => inTurn(async () => {
      const list = await read();
      if (list === "unread") return false;
      if (!list.has(site)) return true;
      known = new Set([...list].filter((one) => one !== site));
      return write(known);
    }),
    clear: () => inTurn(async () => {
      known = new Set();
      return write(known);
    }),
  };
}
