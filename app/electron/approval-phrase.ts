// The owner's approval phrase (D243): how it is compared with what the Mac heard, and where it is kept. Only the main process
// has it. The window never gets it back once it is saved; nothing here writes it to a log or sends it anywhere.
//
// - Comparing is strict where it approves: the same words, all of them and no others (`isPhrase`). It is loose where it
//   protects: a turn with something close to the phrase in it, or a good part of it, isn't sent on (`hasPhrase`).
// - It is kept in `approval-phrase.json` beside the app's other choices, encrypted with a key that is in the Mac's Keychain
//   (Electron's `safeStorage`). That folder is closed to the sessions the fence holds.
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { PhraseWeakness } from "../src/api/contract";
import { writeAtomically } from "./write-atomically";

export const PHRASE_FILENAME = "approval-phrase.json";
/** How many ways the Mac may write it down. */
export const MAX_SPELLINGS = 3;
const MIN_WORDS = 3;
const MAX_WORDS = 8;
const MAX_CHARS = 100;
const MIN_LETTERS = 12;

/** The words of `text` as they are compared: small letters, no accents, no signs. */
export function phraseWords(text: string): string[] {
  return text.normalize("NFKD").replace(/[\p{M}'’]/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** What Studio itself says or listens for around a card, and what answers a question. None of it can be in a phrase. */
const TAKEN: ReadonlySet<string> = new Set("yes yeah yep no nope ok okay stop hold wait dont cancel approve approved approval phrase wright studio send sent email card cards talk".split(" "));
/** Studio says this before the first card's question. */
export const TONE = "After the tone, any word within five seconds calls it off.";
/** And this once it has heard the phrase, before the tone. In the 5 seconds after the tone it is silent: speaking, it would hear less. */
export const HEARD = "I heard your approval. After the tone, say no to stop it.";
/** Said all the time. Two words of a phrase have to be something else. */
const COMMON: ReadonlySet<string> = new Set(
  "a an the and or but so if of to in on at for from with by up out it its is are was were be been do does did done go going goes gone get got ahead that this these those there here i im me my you your he she we us they them his her our their what when where which who how why not dont can could will would should may let lets please thanks thank hello hi hey now then just right sure good great fine well really very more some any all one two three time day today tomorrow morning night want need know think see say said tell look like make come back have has had yours mine sounds sound".split(" "),
);
const unusual = (words: readonly string[]): string[] => words.filter((w) => !COMMON.has(w));
export const isEveryday = (word: string): boolean => COMMON.has(word);

/** Why `text` can't be a phrase, or `null` when it can. */
export function phraseWeakness(text: string): PhraseWeakness | null {
  const words = phraseWords(text);
  if (words.length < MIN_WORDS) return "short";
  if (words.length > MAX_WORDS || text.length > MAX_CHARS) return "long";
  if (words.some((w) => TAKEN.has(w)) || hasPhrase(`${TONE} ${HEARD}`, [text])) return "taken";
  if (new Set(unusual(words)).size < 2 || words.join("").length < MIN_LETTERS) return "common";
  return null;
}

/** How many letters have to change to make one of the other, or `most + 1` when it is more than `most`. */
function apart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return Math.min(row[b.length] ?? 0, most + 1);
}
/** One word, or that word misheard. */
const near = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && apart(a, b, 2) <= (Math.max(a.length, b.length) >= 7 ? 2 : 1));

/** Exactly the phrase, in one of its spellings, and nothing else. */
export function isPhrase(text: string, spellings: readonly string[]): boolean {
  const words = phraseWords(text).join(" ");
  return words !== "" && spellings.some((s) => phraseWords(s).join(" ") === words);
}

/** Whether `a` was meant to be `b`: what the Mac made of the phrase, when it was asked for. */
export function isClose(a: string, b: string): boolean {
  const [x, y] = [phraseWords(a).join(""), phraseWords(b).join("")];
  const most = Math.floor(Math.max(x.length, y.length) / 4);
  return x !== "" && apart(x, y, most) <= most;
}

/** Whether `text` has the phrase in it, something close to it, or a good part of it. */
export function hasPhrase(text: string, spellings: readonly string[]): boolean {
  const words = phraseWords(text), letters = words.join("");
  return spellings.some((spelling) => {
    const phrase = phraseWords(spelling), whole = phrase.join("");
    if (whole === "") return false;
    if (letters.includes(whole)) return true;
    // Cut into words in another way, or misheard as a whole.
    for (let from = 0; from < words.length; from += 1) {
      let part = "";
      for (let to = from; to < words.length && part.length <= whole.length * 1.25; to += 1) {
        part += words[to] ?? "";
        if (part.length >= whole.length * 0.75 && isClose(part, whole)) return true;
      }
    }
    // Half of the words that make it unusual, near each other.
    const own = [...new Set(unusual(phrase))], enough = Math.max(2, Math.ceil(own.length / 2)), room = phrase.length + 2;
    return words.some((_, from) => own.filter((w) => words.slice(from, from + room).some((said) => near(said, w))).length >= enough);
  });
}

/** Whether `text` is nothing but words of the phrase: a piece of it, when a pause cut it in two. */
export function isPiece(text: string, spellings: readonly string[]): boolean {
  const words = phraseWords(text), letters = words.join("");
  if (unusual(words).length === 0) return false;
  return spellings.some((s) => {
    const phrase = phraseWords(s);
    // Two of its words can be written as one.
    return words.every((w) => phrase.some((o) => near(w, o))) || phrase.some((o, i) => letters.length > o.length && phrase.slice(i).join("").startsWith(letters));
  });
}

/** `text` as the window may show it while it is still being heard: from the first word that is the phrase's on, only dots. */
export function maskPhrase(text: string, spellings: readonly string[]): string {
  const own = spellings.flatMap((s) => unusual(phraseWords(s)));
  const parts = text.split(/(\s+)/);
  const at = parts.findIndex((part) => phraseWords(part).some((w) => own.some((o) => near(w, o) || (w.length >= 3 && !COMMON.has(w) && (o.startsWith(w) || w.startsWith(o))))));
  return at < 0 ? text : `${parts.slice(0, at).join("")}•••`;
}

/** The part of `safeStorage` that is used. */
export interface Vault {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(secret: Buffer): Promise<string>;
}

/** A test run's own: it hides nothing, and never touches the Keychain. */
export const fakeVault: Vault = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(`fake:${text}`).map((b) => b ^ 0x5a) as Buffer,
  decrypt: async (secret) => {
    const text = Buffer.from(secret.map((b) => b ^ 0x5a)).toString("utf8");
    if (!text.startsWith("fake:")) throw new Error("not a test's secret");
    return text.slice(5);
  },
};

/** The same, and macOS's question about the Keychain is open for as long as `asks` says so. */
export const fakeVaultThatAsks = (asks: () => boolean): Vault => ({
  ...fakeVault,
  decrypt: async (secret) => {
    while (asks()) await new Promise((done) => setTimeout(done, 100));
    return fakeVault.decrypt(secret);
  },
});

export interface PhraseStore {
  /** When it was set, or `null` for none. Never touches the Keychain. */
  since(): Promise<string | null>;
  /** Whether one is kept that is known not to be readable. Never touches the Keychain. */
  broken(): Promise<boolean>;
  /**
   * The spellings, or why there are none. The Mac may ask the owner for the Keychain, and this waits for their answer. A no
   * is remembered until Studio starts again, so it isn't asked at every talk.
   */
  read(): Promise<PhraseRead>;
  /** Rejects when it can't be saved, and then nothing changed. Answers how to put back what was there. */
  save(spellings: readonly string[], now: Date): Promise<() => Promise<void>>;
}
/** `unreadable`: one is kept, but the Keychain said no, its key is gone, or the file is damaged. */
export type PhraseRead = readonly string[] | "none" | "unreadable";

interface Kept {
  readonly since: string;
  readonly secret: string;
}

export function createPhraseStore(dir: () => string, vault: Vault): PhraseStore {
  /** What was read or saved last in this run, so the Keychain is asked once. */
  let known: readonly string[] | "unreadable" | undefined;
  let asking: Promise<PhraseRead> | undefined;
  const file = (): string => join(dir(), PHRASE_FILENAME);
  /** The file as it is: `null` for no file, `undefined` for one that can't be read. */
  const raw = async (): Promise<string | null | undefined> => readFile(file(), "utf8").catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? null : undefined));
  const kept = async (): Promise<Kept | "none" | "unreadable"> => {
    const text = await raw();
    if (text === null) return "none";
    try {
      const { since, secret } = JSON.parse(text ?? "") as Partial<Kept>;
      return typeof since === "string" && !Number.isNaN(Date.parse(since)) && typeof secret === "string" ? { since, secret } : "unreadable";
    } catch {
      return "unreadable";
    }
  };
  const open = async (): Promise<PhraseRead> => {
    const found = await kept();
    if (typeof found === "string") return found;
    try {
      const spellings: unknown = JSON.parse(await vault.decrypt(Buffer.from(found.secret, "base64")));
      const good = Array.isArray(spellings) && spellings.length > 0 && spellings.length <= MAX_SPELLINGS && spellings.every((s) => typeof s === "string" && phraseWeakness(s) === null);
      return good ? (spellings as string[]) : "unreadable";
    } catch {
      return "unreadable";
    }
  };
  return {
    async since() {
      const found = await kept();
      return typeof found === "string" ? null : found.since;
    },
    broken: async () => known === "unreadable" || (await kept()) === "unreadable",
    read: async () =>
      known ??
      (asking ??= open()
        .then((found) => {
          // One saved meanwhile is the newer one.
          if (found !== "none") known ??= found;
          return known ?? found;
        })
        .finally(() => (asking = undefined))),
    async save(spellings, now) {
      if (!(await vault.available())) throw new Error("no_keychain");
      const secret = (await vault.encrypt(JSON.stringify(spellings))).toString("base64");
      await mkdir(dir(), { recursive: true });
      const [before, knew] = [await raw(), known];
      await writeAtomically(file(), `${JSON.stringify({ since: now.toISOString(), secret } satisfies Kept)}\n`);
      known = [...spellings];
      return async () => {
        known = knew;
        await (typeof before === "string" ? writeAtomically(file(), before) : rm(file(), { force: true }));
      };
    },
  };
}
