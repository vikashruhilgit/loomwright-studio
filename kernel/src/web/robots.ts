// What a site's `robots.txt` says about one address, by RFC 9309. Pure: text in, yes or no out. The text is the site's
// (invariant 3), so nothing of it leaves here, and matching takes no regular expression made from it.

/** The name Studio goes by in `robots.txt`. It is part of the user agent Studio's browser sends as well. */
export const ROBOTS_NAME = "LoomwrightStudio";
/**
 * The name Anthropic gives Claude when it opens a site because a person asked. That is what reads pages in Studio, so a
 * site that turns it away is taken at its word. It can only add a refusal, and only when the site hasn't named Studio.
 */
const CLAUDE_FOR_A_PERSON = "claude-user";

/**
 * How many characters may be compared for one address. A file can be written to need billions, and Studio's main process
 * does the work. The heaviest real file tried needed well under a tenth of this.
 */
export const MAX_STEPS = 5_000_000;
export interface Steps {
  left: number;
}

interface Rule {
  readonly allow: boolean;
  /** The pattern between its `*`s, in the same spelling as an address. */
  readonly parts: readonly string[];
  /** It ended in `$`: nothing may follow. */
  readonly whole: boolean;
  readonly length: number;
  /** The shortest path it can match. */
  readonly least: number;
}
/** The groups that all have to let an address through. */
export type RobotsRules = readonly (readonly Rule[])[];

/** One spelling for an address and a pattern, so `%7E` and `~`, or `ツ` and its bytes, are the same. `/`, `?`, `&` and `=` keep their own meaning. */
function spell(text: string): string {
  return text.replace(/%[0-9A-Fa-f]{2}|[^\0-\x7F]+|[^A-Za-z0-9\-._~/?&=]/gu, (piece) => {
    const code = piece.charCodeAt(0);
    if (code > 127) return encodeURIComponent(piece);
    if (piece.length === 1) return `%${code.toString(16).toUpperCase().padStart(2, "0")}`;
    const char = String.fromCharCode(Number.parseInt(piece.slice(1), 16));
    return /[A-Za-z0-9\-._~]/.test(char) ? char : piece.toUpperCase();
  });
}

function toRule(allow: boolean, value: string): Rule | undefined {
  if (value === "") return undefined;
  // The standard wants a leading `/`. A site that forgot it in a refusal still meant one.
  const pattern = allow || /^[/*]/.test(value) ? value : `/${value}`;
  const whole = pattern.endsWith("$");
  const parts = (whole ? pattern.slice(0, -1) : pattern).split(/\*+/).map(spell);
  const least = parts.reduce((sum, part) => sum + part.length, 0);
  return { allow, parts, whole, least, length: least + parts.length - (whole ? 0 : 1) };
}

export function parseRobots(text: string): RobotsRules {
  // Only the names that can matter are kept, each once, so a file of nothing but names and rules stays as small as it is.
  const wanted = [ROBOTS_NAME.toLowerCase(), "*", CLAUDE_FOR_A_PERSON];
  const groups = new Map<string, Rule[]>();
  const current = new Set<Rule[]>();
  let naming = false;
  for (const line of text.replace(/^\uFEFF/, "").split(/[\r\n]+/)) {
    const found = /^[ \t]*(user-agent|allow|disallow)[ \t]*:([^#]*)/i.exec(line);
    if (found === null) continue;
    const field = (found[1] ?? "").toLowerCase();
    const value = (found[2] ?? "").trim();
    if (field === "user-agent") {
      if (!naming) current.clear();
      naming = true;
      const name = value.startsWith("*") ? "*" : (/^[a-z_-]+/i.exec(value)?.[0] ?? "").toLowerCase();
      if (!wanted.includes(name)) continue;
      const group = groups.get(name) ?? [];
      groups.set(name, group);
      current.add(group);
      continue;
    }
    naming = false;
    if (current.size === 0) continue;
    const rule = toRule(field === "allow", value);
    if (rule !== undefined) for (const group of current) group.push(rule);
  }
  const own = groups.get(ROBOTS_NAME.toLowerCase());
  if (own !== undefined) return [own];
  return [groups.get("*"), groups.get(CLAUDE_FOR_A_PERSON)].filter((group) => group !== undefined);
}

/** Whether `part` stands in `path` at `at`. Every character compared is a step. */
function standsAt(path: string, part: string, at: number, steps: Steps): boolean {
  let same = 0;
  while (same < part.length && path.charCodeAt(at + same) === part.charCodeAt(same)) same += 1;
  steps.left -= same + 1;
  return same === part.length;
}

function matches({ parts, whole, least }: Rule, path: string, steps: Steps): boolean {
  const [first = "", ...rest] = parts;
  if (least > path.length || !standsAt(path, first, 0, steps)) return false;
  const end = whole ? rest.pop() : undefined;
  if (whole && end === undefined) return path.length === first.length;
  // What follows a `*` is looked for from where the last part ended; the first place it stands is always good enough.
  const stop = path.length - (end?.length ?? 0);
  let at = first.length;
  for (const part of rest) {
    while (at + part.length <= stop && !standsAt(path, part, at, steps)) {
      if (steps.left < 0) return false;
      at += 1;
    }
    if (at + part.length > stop) return false;
    at += part.length;
  }
  return end === undefined || (at <= stop && standsAt(path, end, stop, steps));
}

/** The longest matching rule decides, and between equals the one that allows. No match allows. */
function allows(rules: readonly Rule[], path: string, steps: Steps): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    steps.left -= 1;
    if (steps.left < 0) break;
    const better = best === undefined || rule.length > best.length || (rule.length === best.length && rule.allow && !best.allow);
    if (better && matches(rule, path, steps)) best = rule;
  }
  return best?.allow ?? true;
}

/** `undefined`: it takes more steps than Studio spends on one address, so there is no answer. */
export function robotsAllow(rules: RobotsRules, address: URL, steps: Steps = { left: MAX_STEPS }): boolean | undefined {
  if (address.pathname === "/robots.txt") return true;
  const query = spell(address.search);
  const path = spell(address.pathname);
  // The `/`s of an address inside a query may be spelled either way, here and in a pattern, so both are tried.
  const spellings = new Set([path + query, path + query.replaceAll("/", "%2F"), path + query.replaceAll("%2F", "/")]);
  const allowed = rules.every((group) => [...spellings].every((text) => allows(group, text, steps)));
  return steps.left < 0 ? undefined : allowed;
}
