// A search in words an agent already uses for Gmail, as Yahoo's server takes it (D320). IMAP knows who, subject, text, dates
// and a few marks. A word that only Gmail knows is refused, never dropped: a search that quietly ignored `has:attachment`
// would answer something else than was asked.
export type SearchQuery = Record<string, string | boolean | Date | Record<string, unknown>>;

/** What Yahoo can be asked, for the refusal and the tool's text. */
export const YAHOO_SEARCH_WORDS = "plain words, \"exact phrases\", from:, to:, cc:, subject:, after:YYYY/MM/DD, before:YYYY/MM/DD, newer_than:7d, older_than:1y, is:unread, is:read, is:starred, and - in front of a word to leave it out";

/** Gmail's other operators: known, and not possible here. Anything else before a colon is a plain word, such as a time. */
const GMAIL_ONLY = new Set(["has", "label", "in", "category", "filename", "list", "deliveredto", "rfc822msgid", "larger", "smaller", "size", "around", "bcc"]);
const FIELDS: Readonly<Record<string, string>> = { from: "from", to: "to", cc: "cc", subject: "subject" };
const DAY_MS = 86_400_000;
const SPAN: Readonly<Record<string, number>> = { d: DAY_MS, m: 30 * DAY_MS, y: 365 * DAY_MS };

function dateOf(value: string): Date | undefined {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(value);
  if (m === null) return undefined;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return at.getUTCMonth() === Number(m[2]) - 1 && at.getUTCDate() === Number(m[3]) ? at : undefined;
}

/**
 * The same key in another letter case. A query is an object, so it holds a key once, and the library reads keys in any case:
 * two words are `{text, Text}`, which goes out as the plain `TEXT a TEXT b`, all of which must match.
 */
function put(query: SearchQuery, key: string, value: string | boolean | Date): boolean {
  for (let mask = 0; mask < 2 ** Math.min(key.length, 4); mask++) {
    const name = [...key].map((c, i) => ((mask >> i) & 1 ? c.toUpperCase() : c)).join("");
    if (Object.hasOwn(query, name)) continue;
    query[name] = value;
    return true;
  }
  return false;
}

/** `text` as a query, or `undefined` when part of it can't be asked of Yahoo. */
export function yahooQuery(text: string, now: Date): SearchQuery | undefined {
  const query: SearchQuery = {};
  const without: SearchQuery[] = [];
  let parts = 0;
  for (const [, minus, name, quoted, bare] of text.matchAll(/(-?)(?:([A-Za-z_]+):)?(?:"([^"]*)"|(\S+))/g)) {
    const operator = name?.toLowerCase();
    let value = (quoted ?? bare ?? "").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
    if (value === "") continue;
    if (quoted === undefined && (/^[({]|[)}]$/.test(value) || (operator === undefined && /^(OR|AND|\|)$/.test(value)))) return undefined;
    if (operator !== undefined && GMAIL_ONLY.has(operator)) return undefined;
    const into: SearchQuery = minus === "-" ? {} : query;
    let ok: boolean;
    if (operator !== undefined && operator in FIELDS) ok = put(into, FIELDS[operator] as string, value);
    else if (operator === "after" || operator === "newer" || operator === "before" || operator === "older") {
      const at = dateOf(value);
      if (at === undefined) return undefined;
      const key = operator === "after" || operator === "newer" ? "since" : "before";
      ok = put(into, key, at);
    } else if (operator === "newer_than" || operator === "older_than") {
      const m = /^(\d{1,4})([dmy])$/i.exec(value);
      if (m === null) return undefined;
      const at = new Date(now.getTime() - Number(m[1]) * (SPAN[(m[2] as string).toLowerCase()] as number));
      at.setUTCHours(0, 0, 0, 0);
      ok = put(into, operator === "newer_than" ? "since" : "before", at);
    } else if (operator === "is") {
      const mark = { unread: ["seen", false], read: ["seen", true], starred: ["flagged", true] }[value.toLowerCase()] as [string, boolean] | undefined;
      if (mark === undefined) return undefined;
      ok = put(into, mark[0], mark[1]);
    } else {
      if (operator !== undefined) value = `${name}:${value}`;
      ok = put(into, "text", value);
    }
    if (!ok) return undefined;
    if (into !== query) without.push(into);
    parts++;
  }
  if (parts === 0 || without.length > 8) return undefined;
  for (const out of without) {
    const [key] = ["not", "Not", "nOt", "noT", "NOt", "NoT", "nOT", "NOT"].filter((k) => !Object.hasOwn(query, k));
    query[key as string] = out;
  }
  return query;
}
