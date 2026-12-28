// What Gmail said when it did not send (D240 as amended): its own words, for the
// owner's eyes only. They are text from outside, and may quote the email, name an
// address or carry an id or a key, so all of that comes out before a word is kept.
//
// They are kept on the approval card alone, never in an event, a log line, an
// `EmailSendReason` or a message to an agent: a session reads the card without its
// payload (`withoutEmail` in `../../approvals/store.ts`), and events it may read.
import type { EmailDraft } from "./gmail.js";

/** The most of Gmail's words a card keeps. */
export const FAILURE_WORDS_MAX = 300;
const MAX_READ = 4_000;

/** Characters that control, hide or reorder text, and the private ones used as marks below. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ue000-\uf8ff]|[\u{e0000}-\u{e007f}]/gu;
/** Stand-ins while the text is worked on, so no word of Studio's own is taken for the email's. */
const MARKS = { "\ue000": "[address]", "\ue001": "[hidden]", "\ue002": "[email text]" } as const;
const ADDRESS = /(?:"[^"@]{1,64}"|[^\s@<>"'(),;:](?:[^\s@<>"(),;:]{0,198}[^\s@<>"'(),;:])?)@[^\s@<>"'(),;:]+/g;
/** A link keeps its host and path: what follows can name a project or carry a key. */
const LINK_REST = /(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;

/** An id, a key or a number that means someone: letters mixed with digits, many digits or letters without a break, or letters whose case jumps about. */
function hideRun(run: string): string {
  const digits = run.replace(/\D/g, "").length;
  const key = /\d{6,}/.test(run) || (run.length >= 9 && digits >= 3 && /[A-Za-z]/.test(run)) || /[A-Za-z0-9]{24,}|[a-z]{21,}|[A-Z]{17,}/.test(run) || (run.length >= 20 && (run.match(/[a-z][A-Z]/g) ?? []).length >= 3);
  return key ? "\ue001" : run;
}

/** `%20` and the like as what they stand for, twice over. */
function decoded(text: string): string {
  const once = (t: string): string =>
    t.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  return once(once(text));
}

const ENTITIES: Readonly<Record<string, string>> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** HTML as its text: tags are spaces, and the common entities what they stand for. */
const textOf = (html: string): string =>
  html.replace(/<[a-z/!][^<>]*>/gi, " ").replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,5})|([a-z]{2,4}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = decimal === undefined ? Number.parseInt(hex ?? "", 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

interface Word {
  readonly key: string;
  readonly from: number;
  readonly to: number;
}
const wordsOf = (text: string): Word[] => [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map((m) => ({ key: m[0].toLowerCase(), from: m.index, to: m.index + m[0].length }));
const keysOf = (text: string): string[] => wordsOf(text.normalize("NFKC").replace(UNSEEN, "")).map((w) => w.key);

/** This many of the email's words in a row are the email's text. */
const RUN = 3;
/** And this many letters in a row, whatever stands between them; fewer in a script that puts no spaces between words. */
const LETTERS = 16;
const UNSPACED_LETTERS = 4;
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{M}ー]+$/u;
const QUOTES = /"([^"]+)"|“([^”]+)”|‘([^’]+)’|«([^»]+)»|`([^`]+)`|(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])/gu;

/** The names in an address line: each word before the `@`, and the domain as a whole. */
function namesIn(person: string): string[][] {
  const at = person.lastIndexOf("@");
  if (at === -1) return keysOf(person).map((w) => [w]);
  return [...keysOf(person.slice(0, at)).filter((w) => w.length > 1).map((w) => [w]), keysOf(person.slice(at + 1))];
}

/** `text` without what reads like the email's: a run of its words or letters, a whole short subject or body, a person's name, or a quote made of its words. */
function withoutEmailText(text: string, email: EmailDraft): string {
  const written = [email.subject, email.body, textOf(email.html)].map(keysOf);
  const parts = [...written, ...[email.from, ...email.to, ...email.cc, ...email.bcc].flatMap(namesIn)].filter((p) => p.length > 0);
  const all = new Set(parts.flat());
  const runs = new Set(parts.flatMap((p) => (p.length <= RUN ? [p.join(" ")] : p.slice(0, 1 - RUN).map((_, i) => p.slice(i, i + RUN).join(" ")))));
  const words = wordsOf(text);
  const hidden = words.map(() => false);
  for (let i = 0; i < words.length; i++) for (let n = 1; n <= RUN && i + n <= words.length; n++) if (runs.has(words.slice(i, i + n).map((w) => w.key).join(" "))) hidden.fill(true, i, i + n);
  for (const quote of text.matchAll(QUOTES)) {
    const inside = words.flatMap((w, i) => (w.from > quote.index && w.to < quote.index + quote[0].length ? [i] : []));
    if (inside.length > 0 && inside.every((i) => all.has((words[i] as Word).key))) for (const i of inside) hidden[i] = true;
  }
  // The words beside such a run are the email's too when it has them, or when they are one of its words cut short.
  const cut = (i: number): boolean => {
    const { key } = words[i] as Word;
    return all.has(key) || (key.length > 3 && [...all].some((w) => w.startsWith(key) || w.endsWith(key)));
  };
  for (let i = 1; i < words.length; i++) if (hidden[i - 1] === true && hidden[i] !== true && cut(i)) hidden[i] = true;
  for (let i = words.length - 2; i >= 0; i--) if (hidden[i + 1] === true && hidden[i] !== true && cut(i)) hidden[i] = true;

  // Letter by letter, for text with no spaces or with something else between its words.
  const away = new Uint8Array(text.length);
  words.forEach((w, i) => hidden[i] === true && away.fill(1, w.from, w.to));
  const letters: number[] = [];
  for (const w of words) for (let i = w.from; i < w.to; i++) letters.push(i);
  const line = letters.map((i) => text.charAt(i).toLowerCase()).join("");
  const windows = new Map<string, number[]>();
  for (const size of [LETTERS, UNSPACED_LETTERS]) {
    for (let i = 0; i + size <= line.length; i++) {
      const window = line.slice(i, i + size);
      if (size === UNSPACED_LETTERS && !UNSPACED.test(window)) continue;
      const found = windows.get(window);
      if (found === undefined) windows.set(window, [i]);
      else found.push(i);
    }
  }
  if (windows.size > 0) {
    for (const part of written.map((p) => p.join(""))) {
      for (const size of [LETTERS, UNSPACED_LETTERS]) {
        for (let i = 0; i + size <= part.length; i++) {
          const window = part.slice(i, i + size);
          for (const start of windows.get(window) ?? []) for (let k = start; k < start + size; k++) away[letters[k] as number] = 1;
          windows.delete(window);
        }
      }
    }
  }

  // A word is hidden whole or not at all, by most of its letters; where words run together there is no telling.
  for (const w of words) {
    if (UNSPACED.test(w.key)) continue;
    const gone = away.subarray(w.from, w.to).reduce((a, b) => a + b, 0);
    away.fill(gone * 2 >= w.to - w.from ? 1 : 0, w.from, w.to);
  }

  // What stands between two hidden words goes with them, and the quotes around one.
  let out = "";
  let last = false;
  let between = "";
  for (let i = 0; i < text.length; i++) {
    if (away[i] === 1) {
      if (!last) out += `${between}\ue002`;
      between = "";
      last = true;
    } else if (/[\p{L}\p{M}\p{N}\ue000\ue001]/u.test(text.charAt(i))) {
      out += between + text.charAt(i);
      between = "";
      last = false;
    } else between += text.charAt(i);
  }
  return (out + between).replace(/["“‘«`']\ue002["”’»`']/gu, "\ue002");
}

/** An error's own message when the words are JSON that has one, else the words as they are. */
function messageIn(text: string): string {
  try {
    const value = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown } | null;
    const message = value?.error?.message ?? value?.message;
    if (typeof message === "string") return message;
  } catch {
    // Not JSON: it is the message.
  }
  return text;
}

/** Gmail's words about a send of `email` that failed, safe to show its owner; `undefined` when nothing is left to say. */
export function failureWords(said: string | undefined, email: EmailDraft, draftId: string): string | undefined {
  if (said === undefined) return undefined;
  const plain = textOf(decoded(messageIn(said.slice(0, MAX_READ)))).normalize("NFKC").replace(/\s+/g, " ").replace(UNSEEN, "").replaceAll(draftId, "\ue001");
  const clean = withoutEmailText(plain.replace(LINK_REST, "$1").replace(ADDRESS, "\ue000"), email)
    .replace(/[A-Za-z0-9_-]{6,}/g, hideRun)
    .replace(/[A-Za-z0-9+/=]{40,}/g, "\ue001")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(clean)) return undefined;
  const words = clean.replace(/[\ue000-\ue002]/g, (mark) => MARKS[mark as keyof typeof MARKS]);
  const chars = [...words];
  return chars.length > FAILURE_WORDS_MAX ? `${chars.slice(0, FAILURE_WORDS_MAX).join("").trimEnd()}…` : words;
}
