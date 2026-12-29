// The saved keys on Windows: one file in the owner's own folder, each value encrypted for this Windows user (Electron's
// `safeStorage`). The kernel's Linux never has them on its disk (D238). No value is ever in an error or a log.
import { mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeAtomically } from "../write-atomically";

export const KEYS_FILENAME = "keys.json";

export interface Cipher {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

export interface SavedKeys {
  /** There are saved keys, and not one of them can be opened. */
  readonly lost: boolean;
  /** Every key that can be read, by its service name. */
  all(): Readonly<Record<string, string>>;
  get(service: string): string | undefined;
  /** Whether the file now holds the change. Never rejects. */
  set(service: string, value: string | undefined): Promise<boolean>;
}

const LOCK_EVERY_MS = 200;
const LATE_AFTER_MS = 30_000;
/** Longer than Electron takes to write its own things down. */
const LOCK_SETTLES_MS = 15_000;

/**
 * Ends once the key that `safeStorage` locks the saved keys with is on the disk. Electron makes it at a profile's first
 * start and writes it, itself locked for this Windows user, up to ten seconds later. Until then nothing that is saved can
 * be read again after a hard end, and the kernel says "saved" without asking. So no kernel is started before, however
 * long it takes: nothing can be saved then, and nothing is written over. `late` is called once when it takes long.
 *
 * With `lost`, no saved key could be opened: Electron may just have made a new lock, and the one on the disk may still be
 * the old one.
 */
export async function lockSaved(dir: string, lost: boolean, late: () => void, wait: (ms: number) => Promise<unknown> = sleep): Promise<void> {
  if (lost) await wait(LOCK_SETTLES_MS);
  for (let waited = 0; ; waited += LOCK_EVERY_MS) {
    try {
      const state: unknown = JSON.parse(await readFile(join(dir, "Local State"), "utf8"));
      if (isRecord(state) && isRecord(state.os_crypt) && typeof state.os_crypt.encrypted_key === "string" && state.os_crypt.encrypted_key !== "") return;
    } catch {
      // Not there yet, or being written.
    }
    if (waited === LATE_AFTER_MS) late();
    await wait(LOCK_EVERY_MS);
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Reads the file. Rejects when Windows would not give it, so that keys that are there are never taken for none.
 * A file that is not one of Studio's is kept beside the new one. A key that can't be decrypted stays in the file.
 */
export async function openSavedKeys(dir: string, cipher: Cipher, log: (line: string) => void): Promise<SavedKeys> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, KEYS_FILENAME);
  let stored = new Map<string, string>();
  const plain = new Map<string, string>();
  let text: string | undefined;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code !== "ENOENT") throw new Error("the saved keys can't be read");
  }
  if (text !== undefined) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed) || !isRecord(parsed.keys) || !Object.values(parsed.keys).every((v) => typeof v === "string")) throw new Error("not a keys file");
      stored = new Map(Object.entries(parsed.keys) as [string, string][]);
    } catch {
      log("the file with the saved keys is damaged: it is kept as keys.damaged.json, and the keys have to be entered again");
      await rename(path, join(dir, "keys.damaged.json"));
    }
  }
  for (const [service, value] of stored) {
    try {
      plain.set(service, cipher.decrypt(Buffer.from(value, "base64")));
    } catch {
      log(`the saved key "${service}" can't be decrypted: it has to be entered again`);
    }
  }

  const lost = stored.size > 0 && plain.size === 0;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    lost,
    all: () => Object.fromEntries(plain),
    get: (service) => plain.get(service),
    set(service, value) {
      const change = tail.then(async () => {
        try {
          const next = new Map(stored);
          if (value === undefined) next.delete(service);
          else next.set(service, cipher.encrypt(value).toString("base64"));
          await writeAtomically(path, `${JSON.stringify({ keys: Object.fromEntries(next) })}\n`, { flush: true });
          stored = next;
          if (value === undefined) plain.delete(service);
          else plain.set(service, value);
          return true;
        } catch {
          log(`the key "${service}" could not be ${value === undefined ? "removed" : "saved"}`);
          return false;
        }
      });
      tail = change;
      return change;
    },
  };
}
