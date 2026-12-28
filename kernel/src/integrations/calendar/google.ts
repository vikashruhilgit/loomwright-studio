// Google Calendar behind the kernel's calendar actions (D265): the one file that knows Google's tool names, arguments and
// answer shapes, as `../email/gmail.ts` is for email. It can only read: no tool that changes a calendar is named here.
//
// Google's answers are untrusted (invariant 3), and an event's text is whoever wrote the invitation's. Each field is read
// by name and checked; anything else is dropped. A failure is a fixed code, never the server's words.
//
// An empty calendar has to be shown, not assumed: an answer that isn't a list of events is a failure, an event that can't
// be read is counted, and a list that did not end says so. The caller turns each into words.
//
// Read from Google's tool pages on 2026-12-28 (updated 2026-11-24); the shapes are NEEDS VERIFICATION live
// (`docs/OPEN_QUESTIONS.md` D265). The pages don't say whether a repeating event is listed once for each time it happens,
// so one that comes back as its rule alone is kept apart (`rule_only`) and never shown at its first date.
import { McpClientError, callMcpToolData } from "../mcp/client.js";
import type { McpHttpOptions } from "../mcp/client.js";
import { addDays, eventTimeOf } from "./time.js";
import type { EventTime, RawTime, Span } from "./time.js";

/** An event in Google's id shape: one time of a repeating event ends with `_` and when it is. */
export const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;

/** The owner's own answer to an invitation. `not_needed`: nobody was invited. */
export type OwnAnswer = "yes" | "no" | "maybe" | "not_answered" | "not_needed" | "unknown";

/** One event as the kernel reads it. Every text is its writer's: untrusted data. */
export interface CalendarEvent {
  readonly event_id: string;
  readonly title: string;
  readonly time: EventTime;
  readonly place: string;
  readonly answer: OwnAnswer;
  readonly repeats: boolean;
  /** It repeats, and `time` is only the first one: when it falls in a span can't be told from it. */
  readonly rule_only: boolean;
  readonly status: "confirmed" | "tentative" | "cancelled";
  /** The owner marked the time as free. */
  readonly free: boolean;
}

/** One event read whole. */
export interface CalendarEventDetails extends CalendarEvent {
  readonly description: string;
  readonly organizer: string;
  readonly guests: readonly { readonly who: string; readonly answer: OwnAnswer }[];
  readonly video_link: string;
  /** The rule it repeats by, in the calendar standard's own notation. */
  readonly rule: readonly string[];
  /** The attached files' names: Studio opens none. */
  readonly attachments: readonly string[];
}

export interface CalendarListing {
  readonly events: readonly CalendarEvent[];
  /** Events Google sent that can't be read: never silently left out. */
  readonly unreadable: number;
  /** Google had more than was read. */
  readonly more: boolean;
}

/**
 * Why a read failed. `not_allowed`: Google knows the sign-in and refuses it this (a permission, or an API that is off).
 * `not_found`: no such event. `refused`: it said no for another reason. `unreadable`: its answer is not one the kernel
 * knows. The rest are the MCP client's.
 */
export type CalendarFailureCode = "refused" | "not_allowed" | "not_found" | "unreadable" | "unauthorized" | "unreachable" | "timeout" | "protocol" | "refused_url";

export class CalendarServiceError extends Error {
  readonly code: CalendarFailureCode;
  constructor(code: CalendarFailureCode) {
    super(`calendar: ${code}`);
    this.name = "CalendarServiceError";
    this.code = code;
  }
}

/** A calendar, in the kernel's words. Every call throws only `CalendarServiceError`. */
export interface CalendarService {
  /** The main calendar's events around `span`: a day more on each side, so the caller must keep only those in it. */
  list(span: Span, zone: string): Promise<CalendarListing>;
  read(eventId: string): Promise<CalendarEventDetails>;
}

type Obj = Record<string, unknown>;
const asObj = (value: unknown): Obj | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : undefined);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const objs = (value: unknown): Obj[] => list(value).map(asObj).filter((v): v is Obj => v !== undefined);

const PAGE_SIZE = 250;
const MAX_PAGES = 8;

const ANSWERS: Readonly<Record<string, OwnAnswer>> = Object.freeze({ accepted: "yes", declined: "no", tentative: "maybe", needsAction: "not_answered" });
const answerOf = (guest: Obj): OwnAnswer => (Object.hasOwn(ANSWERS, text(guest["responseStatus"])) ? (ANSWERS[text(guest["responseStatus"])] as OwnAnswer) : "unknown");

/** The owner's answer: their own line among the guests, by Google's mark or by their address. */
function ownAnswer(raw: Obj, owner: string): OwnAnswer {
  const guests = objs(raw["attendees"]);
  if (guests.length === 0) return "not_needed";
  const own = guests.find((g) => g["self"] === true) ?? guests.find((g) => owner !== "" && text(g["email"]).toLowerCase() === owner);
  return own === undefined ? "unknown" : answerOf(own);
}

/** `raw` as an event, or `undefined` when it has no usable id or time. */
function eventOf(raw: Obj | undefined, owner: string): CalendarEvent | undefined {
  const id = text(raw?.["id"]);
  if (raw === undefined || !EVENT_ID.test(id)) return undefined;
  const time = eventTimeOf(asObj(raw["start"]) as RawTime | undefined, asObj(raw["end"]) as RawTime | undefined);
  if (time === undefined) return undefined;
  const status = text(raw["status"]);
  const ofSeries = text(raw["recurringEventId"]) !== "";
  const hasRule = list(raw["recurrence"]).length > 0;
  return {
    event_id: id,
    title: text(raw["summary"]),
    time,
    place: text(raw["location"]),
    answer: ownAnswer(raw, owner),
    repeats: ofSeries || hasRule,
    rule_only: hasRule && !ofSeries,
    status: status === "tentative" || status === "cancelled" ? status : "confirmed",
    free: raw["availability"] === "AVAILABILITY_FREE" || raw["transparency"] === "transparent",
  };
}

const person = (raw: Obj | undefined): string => {
  const [name, address] = [text(raw?.["displayName"]), text(raw?.["email"])];
  return name === "" || address === "" ? name || address : `${name} <${address}>`;
};

/** Fields only a list of events has. Google leaves an empty `events` out, so one of these is what proves an empty answer is a list. */
const isListing = (data: Obj): boolean => Array.isArray(data["events"]) || (data["events"] === undefined && (text(data["timeZone"]) !== "" || text(data["accessRole"]) !== ""));

/** Google Calendar at `serverUrl`, signed in as `owner` with `accessToken` (held only by the returned object, for one call of a tool). */
export function googleCalendarService(serverUrl: string, accessToken: string, owner: string, http?: McpHttpOptions): CalendarService {
  const address = owner.toLowerCase();
  const call = async (tool: "list_events" | "get_event", args: Obj): Promise<Obj> => {
    let answer;
    try {
      answer = await callMcpToolData(serverUrl, accessToken, tool, args, http);
    } catch (err) {
      throw new CalendarServiceError(err instanceof McpClientError ? err.code : "protocol");
    }
    if (answer.is_error) {
      const code = answer.facts.service_code;
      throw new CalendarServiceError(code === 401 ? "unauthorized" : code === 403 ? "not_allowed" : code === 404 || code === 410 ? "not_found" : "refused");
    }
    const data = asObj(answer.data);
    if (data === undefined) throw new CalendarServiceError("unreadable");
    return data;
  };
  return {
    async list(span, zone) {
      // Whole days in the owner's zone, one more on each side: however Google reads a time at a clock change, or an
      // all-day event in a calendar of another zone, nothing in the span is missed.
      const args = { startTime: `${addDays(span.firstDate, -1)}T00:00:00`, endTime: `${addDays(span.lastDate, 2)}T00:00:00`, timeZone: zone, orderBy: "startTime", pageSize: PAGE_SIZE };
      const events: CalendarEvent[] = [];
      let unreadable = 0;
      let pageToken = "";
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await call("list_events", { ...args, ...(pageToken === "" ? {} : { pageToken }) });
        // A later page may hold no event and say nothing else; the first one has shown what it is.
        if (!isListing(data) && (page === 0 || data["events"] !== undefined)) throw new CalendarServiceError("unreadable");
        for (const raw of list(data["events"])) {
          const event = eventOf(asObj(raw), address);
          if (event === undefined) unreadable++;
          else events.push(event);
        }
        pageToken = text(data["nextPageToken"]);
        if (pageToken === "") return { events, unreadable, more: false };
      }
      return { events, unreadable, more: true };
    },
    async read(eventId) {
      const raw = await call("get_event", { eventId });
      const event = eventOf(raw, address);
      if (event === undefined) throw new CalendarServiceError("unreadable");
      return {
        ...event,
        description: text(raw["description"]),
        organizer: person(asObj(raw["organizer"])),
        guests: objs(raw["attendees"]).map((g) => ({ who: person(g), answer: answerOf(g) })),
        video_link: text(asObj(asObj(raw["conferenceData"])?.["videoEntryPoint"])?.["uri"]) || text(raw["conferenceUrl"]),
        rule: list(raw["recurrence"]).filter((r): r is string => typeof r === "string"),
        attachments: objs(raw["attachments"]).map((a) => text(a["title"]) || "(no name)"),
      };
    },
  };
}
