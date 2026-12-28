// What a site's `robots.txt` says about one address, by RFC 9309. Pure: text in, yes or no out. The text is the site's
// (invariant 3), so nothing of it leaves here, and matching takes no regular expression made from it.

/** The name Studio goes by in `robots.txt`. It is part of the user agent Studio's browser sends as well. */
export const ROBOTS_NAME = "LoomwrightStudio";
/**
 * The name Anthropic gives Claude when it opens a site because a person asked. That is what reads pages in Studio, so a
 * site that turns it away is taken at its word. It can only add a refusal, and only when the site hasn't named Studio.
 */
const CLAUDE_FOR_A_PERSON = "claude-user";

interface Rule {
  readonly allow: boolean;
  /** The pattern between its `*`s, in the same spelling as an address. */
  readonly parts: readonly string[];
  /** It ended in `$`: nothing may follow. */
  readonly whole: boolean;
  readonly length: number;
}
/** The groups that all have to let an address through. */
export type RobotsRules = readonly (readonly Rule[])[];

/** One spelling for an address and a pattern, so `%7E` and `~`, or `ツ` and its bytes, are the same. `/`, `?`, `&` and `=` keep their own meaning. */
function spell(text: string): string {
  return text.replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~/?&=]/gu, (piece) => {
    if (piece.length === 3 && piece.startsWith("%")) {
      const char = String.fromCharCode(Number.parseInt(piece.slice(1), 16));
      return /[A-Za-z0-9\-._~]/.test(char) ? char : piece.toUpperCase();
    }
    return [...Buffer.from(piece)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
  });
}

function toRule(allow: boolean, value: string): Rule | undefined {
  if (value === "") return undefined;
  // The standard wants a leading `/`. A site that forgot it in a refusal still meant one.
  const pattern = allow || /^[/*]/.test(value) ? value : `/${value}`;
  const whole = pattern.endsWith("$");
  const parts = (whole ? pattern.slice(0, -1) : pattern).split(/\*+/).map(spell);
  return { allow, parts, whole, length: parts.reduce((sum, part) => sum + part.length + 1, whole ? 0 : -1) };
}

export function parseRobots(text: string): RobotsRules {
  const groups = new Map<string, Rule[]>();
  let current: Rule[][] = [];
  let naming = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/[\r\n]+/)) {
    const found = /^[ \t]*(user-agent|allow|disallow)[ \t]*:([^#]*)/i.exec(line);
    if (found === null) continue;
    const field = (found[1] ?? "").toLowerCase();
    const value = (found[2] ?? "").trim();
    if (field === "user-agent") {
      if (!naming) current = [];
      naming = true;
      const name = value.startsWith("*") ? "*" : (/^[a-z_-]+/i.exec(value)?.[0] ?? "").toLowerCase();
      const group = groups.get(name) ?? [];
      groups.set(name, group);
      current.push(group);
      continue;
    }
    naming = false;
    const rule = toRule(field === "allow", value);
    if (rule !== undefined) for (const group of current) group.push(rule);
  }
  const own = groups.get(ROBOTS_NAME.toLowerCase());
  if (own !== undefined) return [own];
  return [groups.get("*"), groups.get(CLAUDE_FOR_A_PERSON)].filter((group) => group !== undefined);
}

function matches({ parts, whole }: Rule, path: string): boolean {
  const [first = "", ...rest] = parts;
  if (!path.startsWith(first)) return false;
  const last = rest.pop();
  if (last === undefined) return !whole || path.length === first.length;
  let at = first.length;
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return whole ? path.length - last.length >= at && path.endsWith(last) : path.includes(last, at);
}

/** The longest matching rule decides, and between equals the one that allows. No match allows. */
function allows(rules: readonly Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    const better = best === undefined || rule.length > best.length || (rule.length === best.length && rule.allow && !best.allow);
    if (better && matches(rule, path)) best = rule;
  }
  return best?.allow ?? true;
}

export function robotsAllow(rules: RobotsRules, address: URL): boolean {
  if (address.pathname === "/robots.txt") return true;
  const query = spell(address.search);
  const path = spell(address.pathname);
  // The `/`s of an address inside a query may be spelled either way, here and in a pattern, so both are tried.
  const spellings = new Set([path + query, path + query.replaceAll("/", "%2F"), path + query.replaceAll("%2F", "/")]);
  return rules.every((group) => [...spellings].every((text) => allows(group, text)));
}
