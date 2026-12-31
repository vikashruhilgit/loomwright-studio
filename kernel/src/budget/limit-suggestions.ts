// A better number, from what the work really used (D327, point 6). The kernel counts; no model is involved, and no number
// changes without the owner's press.
//
// - One use is a playbook's run, or its whole day when it runs more than once a day (its number is per day); a member's
//   day; or one browser task. Days still going on are left out where a day is the measure.
// - Nothing is suggested before `ENOUGH` of them, and a playbook that runs several times a day needs `FULL_DAYS` whole days.
// - Room above the most used, rounded. The most used is left out when it is far above the usual, so one runaway doesn't set
//   it: one use, or one in ten.
// - A first or a higher number needs work that mostly goes well. A web task cut off at its number speaks for a higher one.
// - At most one suggestion shows at a time, a day passes after an answer before the next, `QUIET_DAYS` for the same limit,
//   and one the owner answered with Keep never comes back for that number.
import type { Store } from "../store/store.js";
import { localDay } from "./internal.js";
import { numberOf, nameOf } from "./token-limits.js";
import type { LimitOf } from "./token-limits.js";

export const ENOUGH = 5;
const FULL_DAYS = 3;
const LOOK_BACK_DAYS = 30;
const LAST = 20;
const QUIET_DAYS = 14;
const ROOM = 1.15;
/** More than this many times the usual is not usual. */
const FAR = 3;
/** A number this many times what would do is far too high. */
const TOO_HIGH = 4;

export type SuggestionKind = "first" | "raise" | "lower";
export interface Uses {
  /** `each`: one run or task. `day`: a whole day's. */
  readonly per: "each" | "day";
  /** Runs (or a member's days) counted, and how many went well; null where Studio can't tell. */
  readonly count: number;
  readonly well: number | null;
  /** Web tasks that ended because of their number. */
  readonly cut?: number;
  readonly used: readonly number[];
  readonly enough: boolean;
}
export interface Suggestion extends LimitOf {
  readonly kind: SuggestionKind;
  readonly name: string;
  readonly number: number | null;
  readonly suggested: number;
  readonly per: Uses["per"];
  readonly count: number;
  readonly well: number | null;
  readonly usual: number;
  readonly most: number;
}

/** Up to a number that is easy to read: 78,200 is 80,000. */
export function roundUp(n: number): number {
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  const step = n / ten < 2 ? ten / 10 : ten / 2;
  return Math.max(1_000, Math.ceil(n / Math.max(1, step)) * Math.max(1, step));
}

/** The usual one: the middle use, to two digits. */
function middle(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = sorted[Math.floor((sorted.length - 1) / 2)] as number;
  const ten = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, at))) - 1);
  return Math.round(at / ten) * ten;
}

const since = (now: Date): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() - LOOK_BACK_DAYS);

export function usesOf(store: Store, of: LimitOf, now: Date): Uses {
  const today = localDay(now);
  const from = since(now);
  if (of.scope === "agent") {
    const days = store.prepare<[string, string, string], number>("SELECT SUM(counted_tokens) AS n FROM budget WHERE agent = ? AND day >= ? AND day < ? GROUP BY day HAVING n > 0 ORDER BY day DESC LIMIT 20").pluck().all(of.key, localDay(from), today);
    return { per: "day", count: days.length, well: null, used: days, enough: days.length >= ENOUGH };
  }
  if (of.scope === "browser") {
    const tasks = store.prepare<[string, string], { status: string; tokens: number; ended: string | null }>(`SELECT status, tokens, outcome AS ended FROM browser_tasks WHERE agent = ? AND started_at >= ? AND status IN ('done', 'failed') AND tokens > 0 ORDER BY id DESC LIMIT ${LAST}`).all(of.key, from.toISOString());
    return { per: "each", count: tasks.length, well: tasks.filter((t) => t.status === "done").length, cut: tasks.filter((t) => t.ended === "token_limit").length, used: tasks.map((t) => t.tokens), enough: tasks.length >= ENOUGH };
  }
  const runs = store.prepare<[number, string], { status: string; tokens: number; started_at: string }>("SELECT status, tokens, started_at FROM playbook_runs WHERE playbook = ? AND kind <> 'dry_run' AND started_at >= ? AND status IN ('done', 'failed') AND tokens > 0 ORDER BY id DESC").all(Number(of.key), from.toISOString());
  const byDay = new Map<string, number[]>();
  for (const r of runs) {
    const day = localDay(new Date(r.started_at));
    byDay.set(day, [...(byDay.get(day) ?? []), r.tokens]);
  }
  const well = runs.filter((r) => r.status === "done").length;
  if ([...byDay.values()].every((d) => d.length === 1)) {
    const last = runs.slice(0, LAST);
    return { per: "each", count: last.length, well: last.filter((r) => r.status === "done").length, used: last.map((r) => r.tokens), enough: last.length >= ENOUGH };
  }
  const full = [...byDay].filter(([day]) => day !== today).slice(0, LAST).map(([, d]) => d.reduce((a, b) => a + b, 0));
  return { per: "day", count: runs.length, well, used: full, enough: runs.length >= ENOUGH && full.length >= FULL_DAYS };
}

/** What the uses say about the number, whatever the owner answered before. */
export function suggestionFor(store: Store, of: LimitOf, now: Date): Suggestion | undefined {
  const number = numberOf(store, of);
  if (number === undefined) return undefined;
  const uses = usesOf(store, of, now);
  if (!uses.enough) return undefined;
  const usual = middle(uses.used);
  const falling = [...uses.used].sort((a, b) => b - a);
  const odd = falling.slice(0, Math.max(1, Math.floor(falling.length / 10))).filter((n) => n > usual * FAR).length;
  const suggested = roundUp((falling[odd] ?? usual) * ROOM);
  const fine = uses.well === null || (uses.well + (uses.cut ?? 0)) * 2 > uses.count;
  const hits = number === null ? 0 : uses.used.filter((n) => n >= number).length;
  const kind: SuggestionKind | undefined = number === null ? (fine ? "first" : undefined) : fine && hits >= 3 && hits * 2 >= uses.used.length && suggested > number ? "raise" : number >= suggested * TOO_HIGH ? "lower" : undefined;
  if (kind === undefined) return undefined;
  return { ...of, kind, name: nameOf(store, of), number, suggested, per: uses.per, count: uses.count, well: uses.well, usual, most: Math.max(...uses.used) };
}

/** Every limit the owner has, or could have. */
export function everyLimit(store: Store): LimitOf[] {
  const agents = ["wright", ...store.prepare<[], string>("SELECT id FROM agents WHERE status = 'active' ORDER BY id").pluck().all()];
  const playbooks = store.prepare<[], number>("SELECT id FROM playbooks WHERE archived_at IS NULL ORDER BY id").pluck().all();
  return [
    ...playbooks.map((id): LimitOf => ({ scope: "playbook", key: String(id) })),
    ...agents.map((key): LimitOf => ({ scope: "agent", key })),
    ...agents.filter((key) => (numberOf(store, { scope: "browser", key }) ?? null) !== null).map((key): LimitOf => ({ scope: "browser", key })),
  ];
}

const DAY = 24 * 60 * 60_000;
const ORDER: readonly SuggestionKind[] = ["raise", "first", "lower"];

/** The one suggestion to show now, if any. */
export function openSuggestion(store: Store, now: Date): Suggestion | undefined {
  const answers = store.prepare<[], { scope: string; key: string; kind: string; number: number | null; answer: string; at: string }>("SELECT scope, key, kind, number, answer, at FROM token_limit_answers ORDER BY id").all();
  const last = answers.at(-1);
  if (last !== undefined && now.getTime() - Date.parse(last.at) < DAY) return undefined;
  return everyLimit(store)
    .flatMap((of) => {
      const mine = answers.filter((a) => a.scope === of.scope && a.key === of.key);
      if (mine.some((a) => now.getTime() - Date.parse(a.at) < QUIET_DAYS * DAY)) return [];
      const s = suggestionFor(store, of, now);
      return s === undefined || mine.some((a) => a.answer === "keep" && a.kind === s.kind && a.number === s.number) ? [] : [s];
    })
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0];
}

export function recordAnswer(store: Store, s: Suggestion, answer: "set" | "keep", at: string): void {
  store.prepare("INSERT INTO token_limit_answers (scope, key, kind, number, suggested, answer, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(s.scope, s.key, s.kind, s.number, s.suggested, answer, at);
}
