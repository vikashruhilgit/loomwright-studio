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
    return MARKS.test(folded) ? c : folded;
  });
}

/** One word with its unquoted glob classes as `?`. `named`: whether `[=x=]` and `[.x.]` are read as bash reads them (zsh doesn't). */
function withoutClasses(word: string, plain: readonly boolean[], named: boolean): string {
  let out = "";
  // Past the last `]` no class can close.
  const last = word.lastIndexOf("]");
  for (let i = 0; i < word.length; i++) {
    const end = plain[i] === true && word[i] === "[" && i < last ? classEnd(word, plain, i, named) : -1;
    if (end === -1) out += word[i] as string;
    else {
      out += "?";
      i = end;
    }
  }
  return out;
}

/** Where the class opened at `from` ends: a first `]` is a member, so is a named class; a `/` ends the try, as in the shell. -1: no class. */
function classEnd(word: string, plain: readonly boolean[], from: number, named: boolean): number {
  let i = from + 1;
  if (plain[i] === true && (word[i] === "!" || word[i] === "^")) i++;
  if (word[i] === "]") i++;
  for (; i < word.length; i++) {
    const c = word[i];
    if (c === "/") return -1;
    if (plain[i] !== true) continue;
    if (c === "]") return i;
    const kind = word[i + 1] ?? "";
    if (c === "[" && (kind === ":" || (named && (kind === "." || kind === "=")))) {
      const end = word.indexOf(`${kind}]`, i + 2);
      if (end !== -1 && end - i < 32) i = end + 1;
    }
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
