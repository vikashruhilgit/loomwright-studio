// The `web.page` source (D324): one public page. The kernel reads it itself (`../../web/page-read.ts`), without AI and
// without a session, and compares the part that counts (`../../web/page-text.ts`). A change counts only when a second look,
// a quarter of an hour later, reads the same: a page that answers one thing now and another thing next starts nothing.
//
// Everything of the page is untrusted data. It is in the item's `text` and `old_text` alone, each at most
// `MAX_PAGE_TEXT` characters, and never in a sentence, an event or a notice.
import { createHash } from "node:crypto";
import type { SourceItem, WebPagePollSpec } from "../../integrations/types.js";
import { bareHost, refuseAddress } from "../../web/addresses.js";
import { PAGE_PROBLEMS, pageReader } from "../../web/page-read.js";
import type { PageMarks, PageRead } from "../../web/page-read.js";
import { IGNORES, changedPart, comparedText, narrowed } from "../../web/page-text.js";
import { forbiddenSite } from "../../web/site-list.js";
import { TriggerError } from "../fire-shared.js";
import { everyWords } from "../watch-source.js";
import type { Looked, WatchProblem, WatchSource } from "../watch-source.js";

/** The least time between two looks at a page: a bound of the kernel's, so no playbook is a burden to a site. Also the time to the second look. */
export const LEAST_PAGE_SECONDS = 15 * 60;
/** The most the agent gets of the old text, and of the new. */
export const MAX_PAGE_TEXT = 8_000;
/** The most of a page that is compared and remembered. */
const MAX_WATCHED = 100_000;
/** So many looks in a row that all read differently: nothing will ever last. */
const MAX_UNSETTLED = 5;
/** Short enough to stand whole on the card the owner says yes to: every part of it goes to the site. */
const MAX_ADDRESS = 300;
/** Well under the 48 that two looks each would allow. */
const MOST_STARTS = 12;
/** How long something that looks like another page in this one's place must stay before it counts as a change. */
const STAND_IN_MS = 24 * 60 * 60_000;
/** The same for a page that lost most of its text and nothing else is odd about. */
const SHRUNK_MS = 3 * 60 * 60_000;
/** Less than a tenth of a page that had more than this is a page being worked on. */
const THIN = 0.1;
const THIN_FROM = 200;
const MAX_WORDS = 20;
const MAX_TEXT = 200;

interface Seen {
  readonly lines: readonly string[];
  readonly hash: string;
  /** How much text the whole page has, where it was in the end, and what stood on it (`PageMarks`). */
  readonly size: number;
  readonly marks: PageMarks;
}
interface State extends Seen {
  /** A change seen once. */
  readonly next?: Seen;
  readonly unsettled: number;
  /** Since when something odd is in the page's place. */
  readonly oddSince?: string;
  /** The longest wait that any of it asked for. */
  readonly oddMs?: number;
}

const bad = (why: string): TriggerError => new TriggerError("invalid_spec", why);
const quoted = (words: string): string => `“${words}”`;
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

function textFilter(given: Readonly<Record<string, unknown>>, key: "from" | "to"): string | undefined {
  const value = given[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_TEXT || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw bad(`poll filter ${key} must be one line of 1-${MAX_TEXT} characters that the page holds`);
  return value.trim();
}

function filters(given: Readonly<Record<string, unknown>>): WebPagePollSpec["filters"] {
  const { page, words, ignore } = given;
  if (typeof page !== "string" || page.length > MAX_ADDRESS || !URL.canParse(page)) throw bad(`a web.page poll needs filters.page, the page's full address (https://…, at most ${MAX_ADDRESS} characters)`);
  const refused = refuseAddress(page);
  if (refused !== undefined && refused !== "not-found") throw bad(`filters.page: ${PAGE_PROBLEMS[refused].says}`);
  const url = new URL(page);
  url.hash = "";
  if (url.href.length > MAX_ADDRESS) throw bad(`filters.page is longer than ${MAX_ADDRESS} characters`);
  const listed = forbiddenSite(url.hostname);
  if (listed !== undefined) throw bad(`filters.page: Studio doesn't open ${listed.name}. ${listed.rule} ${listed.ways.join(" ")}`);
  if (words !== undefined && (!Array.isArray(words) || words.length === 0 || words.length > MAX_WORDS || words.some((w) => typeof w !== "string" || w.trim() === "" || w.length > MAX_TEXT || /[\u0000-\u001f\u007f-\u009f]/.test(w)))) {
    throw bad(`poll filter words must be a list of 1-${MAX_WORDS} words or short texts`);
  }
  if (ignore !== undefined && (!Array.isArray(ignore) || ignore.some((i) => !(IGNORES as readonly unknown[]).includes(i)) || new Set(ignore).size !== ignore.length)) {
    throw bad(`poll filter ignore must be a list of ${IGNORES.join(" and ")}, each at most once`);
  }
  const from = textFilter(given, "from");
  const to = textFilter(given, "to");
  return {
    page: url.href,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(words === undefined ? {} : { words: (words as string[]).map((w) => w.trim()) }),
    ...(ignore === undefined || ignore.length === 0 ? {} : { ignore: [...(ignore as ("dates" | "numbers")[])] }),
  };
}

const besides = (code: "needs-sign-in" | "bot-check"): string => (code === "needs-sign-in" ? "a sign-in" : "a check for robots");
const standsAlone = (code: "needs-sign-in" | "bot-check"): WatchProblem => ({ code, says: PAGE_PROBLEMS[code].says, lasts: PAGE_PROBLEMS[code].lasts });

/** The part that counts, or why there is none. */
function watched(read: PageRead, by: WebPagePollSpec["filters"]): Seen | WatchProblem {
  if (!read.ok) {
    const known = PAGE_PROBLEMS[read.problem];
    return { code: read.problem, says: read.says ?? known.says, lasts: known.lasts };
  }
  const lines = narrowed(read.lines, by);
  // A sign-in in the page's place says more than that the part is gone.
  if (lines === undefined && read.marks.alone !== undefined) return standsAlone(read.marks.alone);
  if (lines === undefined) return { code: "part-gone", says: "The part to watch isn't on the page: the text it begins or ends with isn't there. Ask Wright to choose another place.", lasts: true };
  if (lines.reduce((sum, line) => sum + line.length + 1, 0) > MAX_WATCHED) return { code: "too-much-text", says: "The page has more text than Studio compares. Ask Wright to watch a part of it.", lasts: true };
  if (read.lines.length === 0) return { code: "no-text", says: "The page shows no text without running its own code, which Studio doesn't do here.", lasts: true };
  return { lines, hash: digest(comparedText(lines, by.ignore)), size: read.lines.reduce((sum, line) => sum + line.length, 0), marks: read.marks };
}

function itemOf(spec: WebPagePollSpec, seen: Seen, before: Seen | undefined, now: Date): SourceItem {
  const { page, ignore } = spec.filters;
  const part = changedPart(before?.lines ?? [], seen.lines, MAX_PAGE_TEXT, ignore);
  const url = new URL(page);
  return {
    ref: `page:${bareHost(url.hostname).replace(/[^a-z0-9.-]/g, "-")}/${digest(page).slice(0, 16)}`,
    revision: seen.hash.slice(0, 32),
    title: before !== undefined ? "The page changed" : seen.marks.alone === undefined ? "The page as it is now" : `The page as it is now, with little beside ${besides(seen.marks.alone)}`,
    url: page,
    updated_at: now.toISOString(),
    ...(before === undefined ? {} : { old_text: part.before }),
    text: part.after,
  };
}

interface Odd {
  readonly ms: number;
  readonly says: string;
  /** Absent: it isn't told as a failed look. */
  readonly code?: string;
  readonly lasts?: boolean;
}

/**
 * Why a new text may be something else in the page's place, though the site sent it as a page: a sign-in, a check, a page
 * being worked on, half of it. It must stay longer before it counts, but it always counts in the end, so nothing that
 * changed for good, such as a new sign-in box or a new address, can stop a playbook for ever.
 */
function oddness(seen: Seen, last: State): Odd | undefined {
  const old = [...new Set(last.lines)];
  const now = new Set(seen.lines);
  const kept = old.length === 0 ? 1 : old.filter((line) => now.has(line)).length / old.length;
  const smaller = seen.size < last.size / 2;
  const { marks } = seen;
  // A half of the page keeps its lines, so this comes first.
  if (last.marks.closed && !marks.closed) return { ms: STAND_IN_MS, code: "broke-off", says: "The page broke off half way." };
  // A box on the page takes no old line away. A sign-in in its place may keep the site's whole menu, whatever its size.
  if (kept < 1) {
    if ((marks.password && !last.marks.password) || (marks.alone === "needs-sign-in" && last.marks.alone === undefined)) return { ms: STAND_IN_MS, ...standsAlone("needs-sign-in") };
    if (marks.robots && !last.marks.robots && (smaller || marks.alone !== undefined)) return { ms: STAND_IN_MS, ...standsAlone("bot-check") };
  }
  // Most of what was watched is still there, so it is the page.
  if (kept >= 0.5) return undefined;
  if (hostOf(seen) !== hostOf(last)) return { ms: STAND_IN_MS, code: "moved", says: "The page now sends visitors to another site." };
  if (last.size >= THIN_FROM && seen.size < last.size * THIN) return { ms: STAND_IN_MS, code: "nearly-empty", says: "Almost all of the page's text is gone, as on a page that is being worked on." };
  if (smaller) return { ms: SHRUNK_MS, says: "Most of the page's text is gone." };
  return undefined;
}
const hostOf = (seen: Seen): string => seen.marks.place.split("/")[0] as string;

function compare(spec: WebPagePollSpec, seen: Seen, last: State | undefined, now: Date): Looked {
  if (last === undefined && seen.marks.alone !== undefined) {
    // It may be the whole page, or a small page with a sign-in box. Nobody can tell yet, so it is told, and watched as it is.
    const says = `The page shows little beside ${besides(seen.marks.alone)}. Studio watches what it sees there. If the part you mean is behind it, Studio can't watch it.`;
    return { state: { ...seen, unsettled: 0 } satisfies State, items: [], found: says, problem: { code: seen.marks.alone, says, lasts: true } };
  }
  // A sign-in that has none of the words to watch would read as "no change".
  if (last !== undefined && seen.marks.alone !== undefined && last.marks.alone === undefined && seen.lines.length === 0 && last.lines.length === 0) {
    const problem = standsAlone(seen.marks.alone);
    return { items: [], found: problem.says, problem };
  }
  if (last === undefined || seen.hash === last.hash) return difference(spec, seen, last, now);
  const odd = oddness(seen, last);
  const { next, oddSince, oddMs, ...rest } = last;
  // What was seen in an odd look is no first sight of another text after it.
  if (odd === undefined) return difference(spec, seen, oddSince === undefined ? last : next?.hash === seen.hash ? { ...rest, next } : rest, now);
  // One wait for the whole time that something odd is there, or upkeep with a clock on it would never count.
  const since = oddSince !== undefined && Date.parse(oddSince) <= now.getTime() ? oddSince : now.toISOString();
  const ms = Math.max(oddMs ?? 0, odd.ms);
  const left = Date.parse(since) + ms - now.getTime();
  if (left <= 0) return difference(spec, seen, last, now);
  const says = `${odd.says} If it stays so for ${ms > SHRUNK_MS ? "a day" : "three hours"}, it counts as a change.`;
  return {
    state: { ...rest, next: seen, oddSince: since, oddMs: ms } satisfies State,
    items: [],
    found: says,
    ...(odd.code === undefined ? { againInSeconds: Math.max(LEAST_PAGE_SECONDS, Math.ceil(left / 1000)) } : { problem: { code: odd.code, says, lasts: odd.lasts === true } }),
  };
}

function difference(spec: WebPagePollSpec, seen: Seen, state: State | undefined, now: Date): Looked {
  if (state === undefined) return { state: { ...seen, unsettled: 0 } satisfies State, items: [], found: "It looked for the first time and kept what the page says. A change from now on counts." };
  if (seen.hash === state.hash) {
    const found = state.next === undefined ? "Nothing that counts has changed." : "A change was gone again at the second look, so it didn't count.";
    return { state: { ...seen, unsettled: 0 } satisfies State, items: [], found };
  }
  if (seen.hash === state.next?.hash) return { state: { ...seen, unsettled: 0 } satisfies State, heldState: { ...state, unsettled: 0 } satisfies State, items: [itemOf(spec, seen, state, now)], found: "The page changed, so it started the playbook." };
  const unsettled = state.unsettled + 1;
  const waiting: State = { ...state, next: seen, unsettled };
  if (unsettled >= MAX_UNSETTLED) {
    const says = "What it watches reads differently at every look, so no change ever lasts. Ask Wright to watch a smaller part, or to leave out dates and numbers.";
    return { state: waiting, items: [], found: says, problem: { code: "never-settles", says, lasts: true } };
  }
  // Only the first sight of a change is looked at again early: a page that always differs isn't visited more often for it.
  return { state: waiting, items: [], found: "Something changed. It looks once more to see that the change lasts.", ...(state.next === undefined ? { againInSeconds: LEAST_PAGE_SECONDS } : {}) };
}

export const webPage: WatchSource<WebPagePollSpec> = {
  source: "web.page" as const,
  filterKeys: ["page", "from", "to", "words", "ignore"],
  leastSeconds: LEAST_PAGE_SECONDS,
  mostStarts: MOST_STARTS,
  knows: (state) => {
    const whole = (s: Partial<Seen> | undefined): boolean => Array.isArray(s?.lines) && s.lines.every((l) => typeof l === "string") && typeof s.hash === "string" && typeof s.size === "number" && typeof s.marks?.place === "string";
    const s = state as Partial<State> | null;
    return typeof s === "object" && s !== null && whole(s) && typeof s.unsettled === "number" && (s.next === undefined || whole(s.next));
  },
  filters,
  look: async (_store, spec, deps) => {
    const read = await (deps.readPage ?? pageReader())(spec.filters.page);
    const seen = watched(read, spec.filters);
    return ({ state, now }) => {
      if (!("code" in seen)) return compare(spec, seen, state as State | undefined, now);
      const wait = !read.ok && read.waitMs !== undefined ? { notBefore: new Date(now.getTime() + read.waitMs).toISOString() } : {};
      return { items: [], found: seen.says, problem: seen, ...wait };
    };
  },
  preview: async (_store, spec, deps, now) => {
    const seen = watched(await (deps.readPage ?? pageReader())(spec.filters.page), spec.filters);
    return "code" in seen ? { problem: seen } : { items: [itemOf(spec, seen, undefined, now)] };
  },
  words: (_store, { filters: by, interval_seconds }) => {
    const part = by.from === undefined ? (by.to === undefined ? "" : ` up to ${quoted(by.to)}`) : ` from ${quoted(by.from)}${by.to === undefined ? " on" : ` to ${quoted(by.to)}`}`;
    const what = by.words === undefined ? `All text${part === "" ? " of the page" : part}` : `Only lines${part} with ${by.words.map(quoted).join(" or ")}`;
    const not = by.ignore === undefined ? "Dates and numbers count too." : by.ignore.length === 2 ? "Dates and numbers don't count." : by.ignore[0] === "dates" ? "Dates and times don't count." : "Numbers don't count.";
    return {
      waits: `the page ${by.page} changes`,
      counts: `${what}. ${not} A change counts when it is still there at a second look. If most of the page is gone or a sign-in is in its place, that takes three hours or a day.`,
      looks: `It looks ${everyWords(interval_seconds)}${interval_seconds > LEAST_PAGE_SECONDS ? ", and once more 15 minutes after it sees a change" : ""}. Looking uses no AI. It starts at most ${MOST_STARTS} times a day.`,
    };
  },
};
