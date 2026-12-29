// Times for the calendar tools (D265), in the owner's zone: a time span as an agent names it, and an event's own times.
// The zone's rules are ICU's, through the one zone module the triggers use (`../../triggers/cron.ts`).
//
// An all-day event has dates and no instant: it is never turned into midnight somewhere, which is how a birthday lands on
// the wrong day in another zone.
import { formatZoned, zoneOffsetMs, zonedInstants } from "../../triggers/cron.js";

const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A calendar date as UTC midnight, for counting days; `undefined` for one that does not exist (30 February). */
function dateMs(text: string): number | undefined {
  const m = DATE.exec(text);
  if (m === null) return undefined;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) && isoDate(ms) === text ? ms : undefined;
}
const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `date` moved by `days`. */
export const addDays = (date: string, days: number): string => isoDate((dateMs(date) as number) + days * DAY_MS);

/** The local date at instant `ms`. */
export const localDateOf = (ms: number, zone: string): string => formatZoned(ms, zone).slice(0, 10);

/**
 * The instant the wall clock in `zone` reads `localMs` (read as UTC). A time the clocks repeat is its first or `last`
 * instant, and one they skip is the moment they jump past it, so a span never loses an hour.
 */
function instantOf(localMs: number, zone: string, last: boolean): number {
  const found = zonedInstants(zone, localMs);
  return (last ? found.at(-1) : found[0]) ?? localMs - zoneOffsetMs(zone, localMs - DAY_MS);
}

/** The first instant of local day `date`: not always 00:00, as some zones change their clocks at midnight. */
export const startOfDay = (date: string, zone: string): number => instantOf(dateMs(date) as number, zone, false);

/** A time span: `from` counts and `to` does not, with the local dates it touches. */
export interface Span {
  readonly from: number;
  readonly to: number;
  readonly firstDate: string;
  readonly lastDate: string;
}

/** The instant an agent names: a local date (its start, or its end when `last`) or a local date and time. */
function pointOf(text: string, zone: string, last: boolean): number | undefined {
  if (dateMs(text) !== undefined) return startOfDay(last ? addDays(text, 1) : text, zone);
  const m = LOCAL.exec(text);
  const day = m === null ? undefined : dateMs(m[1] as string);
  if (m === null || day === undefined || Number(m[2]) > 23 || Number(m[3]) > 59) return undefined;
  return instantOf(day + (Number(m[2]) * 60 + Number(m[3])) * 60_000, zone, last);
}

/** The span `from` to `to` in `zone`, or `undefined` when one is no local date or time, or it is empty. A date as `to` is the whole of that day. */
export function spanOf(from: string, to: string, zone: string): Span | undefined {
  const [a, b] = [pointOf(from, zone, false), pointOf(to, zone, true)];
  return a === undefined || b === undefined || a >= b ? undefined : { from: a, to: b, firstDate: localDateOf(a, zone), lastDate: localDateOf(b - 1, zone) };
}

/** When an event is: whole days, the last one included, or two instants. */
export type EventTime = { readonly allDay: true; readonly first: string; readonly last: string } | { readonly allDay: false; readonly start: number; readonly end: number };

/** One end of an event as Google sends it. */
export interface RawTime {
  readonly date?: unknown;
  readonly dateTime?: unknown;
}

/**
 * An event's time from its two ends, or `undefined` when it can't be told. A time without an offset can't: Google's page
 * doesn't say which zone it would be in, and a guess would be a meeting at the wrong hour.
 */
export function eventTimeOf(start: RawTime | undefined, end: RawTime | undefined): EventTime | undefined {
  if (typeof start?.date === "string" && start.date !== "") {
    if (dateMs(start.date) === undefined) return undefined;
    // Google's end date is the day after the last one.
    const after = typeof end?.date === "string" && dateMs(end.date) !== undefined ? end.date : undefined;
    return { allDay: true, first: start.date, last: after !== undefined && after > start.date ? addDays(after, -1) : start.date };
  }
  const at = (t: RawTime | undefined): number => (typeof t?.dateTime === "string" && INSTANT.test(t.dateTime) ? Date.parse(t.dateTime) : NaN);
  const [from, to] = [at(start), at(end)];
  if (!Number.isFinite(from)) return undefined;
  return { allDay: false, start: from, end: Number.isFinite(to) && to >= from ? to : from };
}

/** Whether `time` is at least partly in `span`. */
export function isIn(time: EventTime, span: Span): boolean {
  if (time.allDay) return time.first <= span.lastDate && time.last >= span.firstDate;
  return time.start < span.to && (time.end > span.from || time.start >= span.from);
}

/** What events are put in order by: an all-day event comes first on its day. */
export const orderOf = (time: EventTime, zone: string): number => (time.allDay ? startOfDay(time.first, zone) - 1 : time.start);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** `time` as an agent reads it, in the owner's zone. */
export function shownTime(time: EventTime, zone: string): Record<string, unknown> {
  const weekday = (date: string): string => WEEKDAYS[new Date(dateMs(date) as number).getUTCDay()] as string;
  if (time.allDay) return { all_day: true, weekday: weekday(time.first), first_day: time.first, last_day: time.last };
  return { all_day: false, weekday: weekday(localDateOf(time.start, zone)), start: formatZoned(time.start, zone), end: formatZoned(time.end, zone) };
}
