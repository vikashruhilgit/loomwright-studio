// A Bash command's words spelt once more, for the safety gate's second reading (`policy.ts`, D238).
//
// The gate's first reading compares names letter by letter and does not know which characters were quoted. This spells
// the words the way the shell and a disk that ignores case take them, so the same checks can be asked again:
// - a glob class (`[ab]`, `[!x]`, `[[:alpha:]]`) becomes `?`, but only an unquoted one: `'[a-z]'` is text;
// - a letter such a disk takes for another (a ligature, a long s, an accent written as two characters) becomes that one.
// The first reading stays, so whatever this misses is judged as before.
//
// Pure. The text is untrusted data.
import { scanShellWords } from "./shell-words.js";

/** Characters a letter may never turn into: the gate reads them as more than a letter. */
const MARKS = /[/\\.*?[\]{}~!'"]/;

/** `text` with each letter as a disk that ignores case compares it. ASCII is left as it is, capitals too. */
export function foldLetters(text: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(text)) return text;
  // eslint-disable-next-line no-control-regex
  return text.normalize("NFC").replace(/[^\x00-\x7f]/gu, (c) => {
    const folded = c.normalize("NFKC").toLowerCase().toUpperCase().toLowerCase().normalize("NFKC");
    // The longest a disk takes for the same are three letters (`ffi`).
    return folded.length > 3 || MARKS.test(folded) ? c : folded;
  });
}

/** The longest named class (`[:alpha:]`) looked for, in characters. */
const NAMED_CLASS = 32;

/**
 * One word with its unquoted glob classes as `?`. `named`: as bash reads them, where `[=x=]` and `[.x.]` are named
 * classes too and no class goes past a `/`; else as zsh does. What each `[` needs is worked out in one pass first, so
 * a long word is read in a moment.
 */
function withoutClasses(word: string, plain: readonly boolean[], named: boolean): string {
  const last = word.lastIndexOf("]");
  if (last === -1 || !word.includes("[")) return word;
  // Whether an unquoted `]` that could end a class follows each place, and where a named class starting there ends.
  const closes: boolean[] = new Array<boolean>(word.length + 1).fill(false);
  const skip = new Map<number, number>();
  for (let i = last; i >= 0; i--) {
    closes[i] = (plain[i] === true && word[i] === "]") || (closes[i + 1] === true && !(named && word[i] === "/"));
    const kind = word[i + 1] ?? "";
    if (plain[i] === true && word[i] === "[" && (kind === ":" || (named && (kind === "." || kind === "=")))) {
      const end = word.slice(i + 2, i + NAMED_CLASS + 1).indexOf(`${kind}]`);
      if (end !== -1) skip.set(i, i + 2 + end + 1);
    }
  }
  let out = "";
  for (let i = 0; i < word.length; i++) {
    const end = plain[i] === true && word[i] === "[" && closes[i + 1] === true ? classEnd(word, plain, i, named, skip) : -1;
    if (end === -1) out += word[i] as string;
    else {
      out += "?";
      i = end;
    }
  }
  return out;
}

/** Where the class opened at `from` ends: a first `]` is a member, so is a named class (`skip`). -1: no class. */
function classEnd(word: string, plain: readonly boolean[], from: number, named: boolean, skip: ReadonlyMap<number, number>): number {
  let i = from + 1;
  if (plain[i] === true && (word[i] === "!" || word[i] === "^")) i++;
  if (word[i] === "]") i++;
  for (; i < word.length; i++) {
    if (named && word[i] === "/") return -1;
    if (plain[i] === true && word[i] === "]") return i;
    i = skip.get(i) ?? i;
  }
  return -1;
}

/** `command`'s words respelt, as bash and as zsh read a class (one entry when they agree). The words themselves are `scanShellWords`'s. */
export function respeltWords(command: string): string[][] {
  const plain: boolean[] = [];
  const { words } = scanShellWords(command, (_, quoting) => plain.push(quoting === "unquoted"));
  let at = 0;
  const marked = words.map((word) => {
    const flags = plain.slice(at, at + word.length);
    at += word.length;
    return { word, flags };
  });
  const spelt = [true, false].map((named) => marked.map(({ word, flags }) => foldLetters(withoutClasses(word, flags, named))));
  const [bash, zsh] = spelt as [string[], string[]];
  return bash.every((w, i) => w === zsh[i]) ? [bash] : [bash, zsh];
}
