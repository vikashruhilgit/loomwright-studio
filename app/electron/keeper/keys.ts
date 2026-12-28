// The saved keys on Windows: one file in the owner's own folder, each value encrypted for this Windows user (Electron's
// `safeStorage`). The kernel's Linux never has them on its disk (D238). No value is ever in an error or a log.
import { mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomically } from "../write-atomically";

export const KEYS_FILENAME = "keys.json";

export interface Cipher {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

export interface SavedKeys {
  /** Every key that can be read, by its service name. */
  all(): Readonly<Record<string, string>>;
  get(service: string): string | undefined;
  /** Whether the file now holds the change. Never rejects. */
  set(service: string, value: string | undefined): Promise<boolean>;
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

  let tail: Promise<unknown> = Promise.resolve();
  return {
    all: () => Object.fromEntries(plain),
    get: (service) => plain.get(service),
    set(service, value) {
      const change = tail.then(async () => {
        try {
          const next = new Map(stored);
          if (value === undefined) next.delete(service);
          else next.set(service, cipher.encrypt(value).toString("base64"));
          await writeAtomically(path, `${JSON.stringify({ keys: Object.fromEntries(next) })}\n`);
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
