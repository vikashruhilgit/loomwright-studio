// What a page says, as lines, and what of it counts as a change (D324). Pure: text in, text out, no AI. The page's text is
// untrusted data (invariant 3): nothing here follows it, and no regular expression is made from it.

export type PageKind = "html" | "feed" | "text";

/** Elements whose inside is never text a visitor reads. Adverts mostly come from the first and the last few, so they never get here. */
const RAW = new Set(["script", "style", "iframe", "noembed", "noframes", "title", "lastbuilddate"]);
const SKIPPED = new Set(["head", "svg", "template", "noscript", "object", "math"]);
const INLINE = new Set(["a", "abbr", "acronym", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var", "wbr"]);
const CELLS = new Set(["td", "th"]);

const NAMED: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•", times: "×", deg: "°", shy: "", zwnj: "", zwj: "" };

function unescape(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));/g, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (name !== undefined) return Object.hasOwn(NAMED, name) ? (NAMED[name] as string) : all;
    const code = dec === undefined ? Number.parseInt(hex as string, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : " ";
  });
}

/** Where the tag that starts at `at` ends (after its `>`), or -1. A `>` inside a quoted value is not the end, unless that quote never closes. */
function tagEnd(text: string, at: number): number {
  let i = at + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === ">") return i + 1;
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1);
      // At most one try per kind of quote: a second one would have closed it.
      if (close === -1) return text.indexOf(">", i) + 1 || -1;
      i = close;
    }
    i += 1;
  }
  return -1;
}

function markup(text: string, kind: "html" | "feed"): string {
  const out: string[] = [];
  let skip: { readonly name: string; depth: number } | undefined;
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf("<", at);
    if (skip === undefined) out.push(unescape(text.slice(at, open === -1 ? text.length : open)));
    if (open === -1) break;
    if (text.startsWith("<!--", open)) {
      const end = text.indexOf("-->", open + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", open)) {
      const end = text.indexOf("]]>", open + 9);
      if (end === -1) break;
      if (skip === undefined) out.push(kind === "feed" ? markup(text.slice(open + 9, end), "html") : text.slice(open + 9, end));
      at = end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9:_-]{0,60})/.exec(text.slice(open, open + 64));
    if (tag === null) {
      const next = text[open + 1];
      if (next === "!" || next === "?" || next === "/") {
        const end = text.indexOf(">", open);
        if (end === -1) break;
        at = end + 1;
      } else {
        if (skip === undefined) out.push("<");
        at = open + 1;
      }
      continue;
    }
    const closing = tag[1] === "/";
    const name = (tag[2] as string).toLowerCase();
    const end = tagEnd(text, open);
    if (end === -1) break;
    at = end;
    if (skip !== undefined) {
      if (name === skip.name) skip.depth += closing ? -1 : text[end - 2] === "/" ? 0 : 1;
      // A page may leave its head open: the body ends it.
      if (skip.depth <= 0 || (skip.name === "head" && name === "body")) skip = undefined;
      continue;
    }
    if (!closing && text[end - 2] !== "/" && RAW.has(name) && (kind === "html") !== (name === "lastbuilddate")) {
      // A feed's titles are its text. Only a page's own title is left out.
      const close = new RegExp(`</${name}`, "gi");
      close.lastIndex = end;
      const found = close.exec(text);
      if (found === null) break;
      const after = text.indexOf(">", found.index);
      if (after === -1) break;
      at = after + 1;
      continue;
    }
    if (kind === "html" && !closing && SKIPPED.has(name) && text[end - 2] !== "/") {
      skip = { name, depth: 1 };
      continue;
    }
    if (!INLINE.has(name) || kind === "feed") out.push(CELLS.has(name) ? " " : "\n");
  }
  return out.join("");
}

/** Characters nobody sees: they would make two texts that read the same differ. */
const UNSEEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const oneSpace = (text: string): string => text.replace(UNSEEN, "").replace(/\s+/g, " ").trim();

/** The page's text, one line per block, without what a visitor doesn't see. Spaces are evened out and empty lines are gone. */
export function linesOf(text: string, kind: PageKind): string[] {
  // In a page's source a line break is only a space.
  const plain = kind === "text" ? text : markup(text.replace(/[\r\n]+/g, " "), kind);
  return plain.split(/[\r\n]+/).map(oneSpace).filter((line) => line !== "");
}

// ---- What counts -----------------------------------------------------------------------------------------------------

/** What of a page counts. With none of them, all its text does. */
export interface Narrow {
  /** Watching begins at the first line that holds this text. */
  readonly from?: string;
  /** Watching ends before the next line that holds this text. */
  readonly to?: string;
  /** Only lines that hold one of these words count. */
  readonly words?: readonly string[];
  readonly ignore?: readonly Ignore[];
}
export const IGNORES = ["dates", "numbers"] as const;
export type Ignore = (typeof IGNORES)[number];

const folded = (text: string): string => oneSpace(text).toLowerCase();

/** The lines that count, or `undefined` when the place to watch isn't on the page. No line at all is an answer too: the words are gone. */
export function narrowed(lines: readonly string[], by: Narrow): string[] | undefined {
  let part = [...lines];
  if (by.from !== undefined) {
    const from = folded(by.from);
    const start = part.findIndex((line) => line.toLowerCase().includes(from));
    if (start === -1) return undefined;
    part = part.slice(start);
  }
  if (by.to !== undefined) {
    const to = folded(by.to);
    const end = part.findIndex((line, i) => (i > 0 || by.from === undefined) && line.toLowerCase().includes(to));
    if (end === -1) return undefined;
    part = part.slice(0, end);
  }
  if (by.words !== undefined) {
    const words = by.words.map(folded);
    part = part.filter((line) => words.some((word) => line.toLowerCase().includes(word)));
  }
  return part;
}

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DATES: readonly RegExp[] = [
  /\b\d{4}-\d{1,2}-\d{1,2}(?:[T ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)?/g,
  /\b\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\b/g,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\.? (?:of )?${MONTH}\\b\\.?(?:,? \\d{4}\\b)?`, "gi"),
  new RegExp(`\\b${MONTH}\\.? \\d{1,2}(?:st|nd|rd|th)?\\b(?:,? \\d{4}\\b)?`, "gi"),
  new RegExp(`\\b${MONTH} \\d{4}\\b`, "gi"),
  /\b\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]\.?m\b\.?)?/gi,
  /\b\d{1,2} ?[ap]\.?m\b\.?/gi,
  /\b(?:\d{1,6}|an?|one) (?:second|sec|minute|min|hour|hr|day|week|month|year)s? ago\b/gi,
  /\b(?:just now|today|yesterday|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/gi,
];
const NUMBERS = /\p{Nd}[\p{Nd}.,:]*(?:[kKmM]\b)?/gu;

/** A line as it is compared: what is left out is gone from it. A line of nothing else than that is empty. */
export function comparable(line: string, ignore: readonly Ignore[] = []): string {
  let text = line;
  if (ignore.includes("dates")) for (const date of DATES) text = text.replace(date, " ");
  if (ignore.includes("numbers")) text = text.replace(NUMBERS, " ");
  if (text === line) return line;
  const left = oneSpace(text);
  return /[\p{L}\p{N}]/u.test(left) ? left : "";
}

/** The text that is compared. Two looks with the same one have no change that counts. */
export function comparedText(lines: readonly string[], ignore: readonly Ignore[] = []): string {
  return lines.map((line) => comparable(line, ignore)).filter((line) => line !== "").join("\n");
}

const AROUND = 2;

/** `text` at most `max` characters long, with "…" for what is cut. Never half of a character that takes two. */
export const cutText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text);

/** The part of both texts that differs, with a line or two around it, each at most `max` characters. */
export function changedPart(before: readonly string[], after: readonly string[], max: number, ignore: readonly Ignore[] = []): { readonly before: string; readonly after: string } {
  const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && comparable(a, ignore) === comparable(b, ignore);
  let start = 0;
  while (same(before[start], after[start])) start += 1;
  let tail = 0;
  while (tail < Math.min(before.length, after.length) - start && same(before[before.length - 1 - tail], after[after.length - 1 - tail])) tail += 1;
  const cut = (lines: readonly string[]): string => {
    const text = lines.slice(Math.max(0, start - AROUND), Math.min(lines.length, lines.length - tail + AROUND)).join("\n");
    return cutText(text, max);
  };
  return { before: cut(before), after: cut(after) };
}
