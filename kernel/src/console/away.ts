// The console's away part (D51): an owner-set, off-by-default setting that
// stops scheduled work spending while the owner is away. When the owner has
// not been seen for `after_days` days, one due-work tick posts one ask
// through the existing notifier; if no owner act arrives within `wait_hours`
// hours of it, a later tick engages the existing pause (`./pause.ts`,
// `pause_engaged` with `by: "away"`). Only the owner's existing `POST
// /unpause` / `POST /resume` releases it: nothing here ever releases a pause,
// stops a session or stops the loop.
//
//   <dataDir>/config/away.json       {"after_days": N, "wait_hours": H}: the
//                                    setting, absent = off (the default)
//   <dataDir>/config/away-seen.json  {"seen_at": "<iso>"}: when the owner was
//                                    last seen, written only while it is on
//
// Both are inspectable files (invariant 8) under `config/`, which the rail
// protects from every session (`PROTECTED_DATA_DIRS`).
//
// "Seen" is strict (the owner's amendment to D51): the API server marks it
// (`markOwnerSeen`) only for an owner act it can attribute, a 2xx request that
// is not a `GET`/`HEAD` and is either the app's (any route) or the `studio`
// CLI's on one of `CLI_SEEN_ROUTES` (an approval decision, a chat message, a
// pause, unpause or resume), and never for a request carrying the session
// marker (`SESSION_MARKER_HEADER`, which the CLI forwards from
// `STUDIO_SESSION_ENV` when a kernel-started session runs it). The away
// write routes themselves mark it (a set and Keep running are owner answers);
// the API server refuses them to a marked request (`isAwayWrite`).
//
// Mechanism only (invariant 1): the kernel ships no threshold; the owner sets
// both numbers. The kernel owns the timer and the state (invariant 2): the
// period is read from the seen file and the `events` log on every tick, so a
// restart neither re-sends the ask nor loses the pause.
//
// The `studio` CLI loads this part through the feature registry, so its value
// imports are CLI-safe leaves: `./pause.js`, `./types.js`, the store helper
// `../loop/internal.js`, the notification record `../notifications/record.js`,
// the atomic write `../tools/handoff.js` and the session env name
// `../sessions/kernel-env.js` (`kernel/test/feature-seams.test.ts` pins the
// registry's module graph).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  CliApiClient,
  CliSubcommandOutput,
  ContributedRoute,
  ContributedRouteRequest,
  ContributedRouteResponse,
  ContributedSubcommand,
  DueWorkFn,
  RouteMethod,
} from "../features/contribution.js";
import { NO_REF, appendEvent, normalizeInstant } from "../loop/internal.js";
import type { DueWorkContext } from "../loop/types.js";
import { recordNotification } from "../notifications/record.js";
import { STUDIO_SESSION_ENV } from "../sessions/kernel-env.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { APP_FAILURES_PATH } from "./app-failures.js";
import { APP_HEARTBEAT_PATH } from "./app-watch.js";
import { engagePause, errorOf, isPaused, pauseOrigin } from "./pause.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** The setting, under the data dir. Absent: off. */
export const AWAY_SETTING_FILE = join("config", "away.json");
/** When the owner was last seen, under the data dir. Written only while the setting is on. */
export const AWAY_SEEN_FILE = join("config", "away-seen.json");

/** Appended once per away period when the ask is posted (payload `{seen_at, pause_at}`). */
export const AWAY_ASK_POSTED = "away_ask_posted";
/** Appended by `PUT /away` (payload `{after_days, wait_hours}`) and by an `POST /away/off` that turned it off (both `null`). */
export const AWAY_SETTING_CHANGED = "away_setting_changed";

/** The ask's notification source (`kernel:<reason>`; agents can post only `agent:<name>`). */
export const AWAY_NOTIFICATION_SOURCE = "kernel:away";

/** The header the `studio` CLI sends when it runs inside a kernel-started session (`STUDIO_SESSION_ENV` set). */
export const SESSION_MARKER_HEADER = "x-studio-session";

/** The header that labels a `studio` CLI request (`cli`); the API server's `CLIENT_HEADER`. */
const CLIENT_HEADER = "x-studio-client";

/** The largest accepted `after_days` (ten years): a validity bound for the date math, not a default. */
export const MAX_AFTER_DAYS = 3_650;
/** The largest accepted `wait_hours` (one year): a validity bound for the date math, not a default. */
export const MAX_WAIT_HOURS = 8_760;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** The owner's setting: ask after `after_days` days unseen, pause `wait_hours` hours after the ask. Both whole numbers, at least 1. */
export interface AwaySetting {
  readonly after_days: number;
  readonly wait_hours: number;
}

/** The current away period's ask: when it was posted and when the pause lands without an owner act. */
export interface AwayAsk {
  readonly asked_at: string;
  readonly pause_at: string;
}

/** The setting with its live state: what `GET /away` answers while on, and `/status`'s `away`. */
export interface AwayState extends AwaySetting {
  /** When the owner was last seen (`away-seen.json`), or `null` before the first tick wrote it. */
  readonly seen_at: string | null;
  /** The current period's ask while its pause has not landed (not paused by the away setting), else `null`. */
  readonly pending_ask: AwayAsk | null;
}

/** Every away route's success body: the state, or `null` when the setting is off. */
export interface AwayResponse {
  readonly away: AwayState | null;
}

/** Whether `value` is a whole number from 1 to `max`. */
function isCount(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

/** A parsed setting body, or why it is refused. Exactly the two keys, each a whole number of at least 1. */
export function parseAwaySetting(body: unknown): { readonly ok: true; readonly setting: AwaySetting } | { readonly ok: false; readonly message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, message: "the body must be a JSON object {after_days, wait_hours}" };
  const extra = Object.keys(body).filter((k) => k !== "after_days" && k !== "wait_hours");
  if (extra.length > 0) return { ok: false, message: `unknown field ${JSON.stringify(extra[0])}: the body is exactly {after_days, wait_hours}` };
  const { after_days, wait_hours } = body as { after_days?: unknown; wait_hours?: unknown };
  if (!isCount(after_days, MAX_AFTER_DAYS)) return { ok: false, message: `after_days must be a whole number of days from 1 to ${MAX_AFTER_DAYS}` };
  if (!isCount(wait_hours, MAX_WAIT_HOURS)) return { ok: false, message: `wait_hours must be a whole number of hours from 1 to ${MAX_WAIT_HOURS}` };
  return { ok: true, setting: { after_days, wait_hours } };
}

/** The JSON in `dataDir`/`file`, or `undefined` when it is absent or unreadable. */
function readJson(dataDir: string, file: string): unknown {
  try {
    return JSON.parse(readFileSync(join(dataDir, file), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The owner's setting, or `undefined` when it is off: no `config/away.json`
 * (the default), or one that is unreadable or not a valid setting (a hand
 * edit gone wrong reads as off, never as a guessed threshold).
 */
export function readAwaySetting(dataDir: string): AwaySetting | undefined {
  const parsed = parseAwaySetting(readJson(dataDir, AWAY_SETTING_FILE));
  return parsed.ok ? parsed.setting : undefined;
}

/** When the owner was last seen, as a UTC ISO instant, or `undefined` (absent or unreadable). */
export function readOwnerSeen(dataDir: string): string | undefined {
  const parsed = readJson(dataDir, AWAY_SEEN_FILE);
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return normalizeInstant((parsed as { seen_at?: unknown }).seen_at);
}

function writeSeen(dataDir: string, at: Date): void {
  writeFileAtomic(join(dataDir, AWAY_SEEN_FILE), `${JSON.stringify({ seen_at: at.toISOString() }, null, 2)}\n`);
}

/**
 * Record that the owner was seen at `at` (atomic write of `away-seen.json`),
 * only while the away setting is on; whether it wrote. A write error is
 * thrown: the API server's caller swallows it (the seen hook never changes an
 * answer).
 */
export function markOwnerSeen(dataDir: string, at: Date): boolean {
  if (readAwaySetting(dataDir) === undefined) return false;
  writeSeen(dataDir, at);
  return true;
}

/** Who sent an authenticated request, by its headers: a marked session, the `studio` CLI, or the app (anything else). */
export type SeenClient = "session" | "cli" | "app";

type Headers = Readonly<Record<string, string | string[] | undefined>>;

/** The request's client: `session` whenever the session marker is present (whatever else it says), `cli` for the CLI's label, else `app`. */
export function seenClientOf(headers: Headers): SeenClient {
  if (headers[SESSION_MARKER_HEADER] !== undefined) return "session";
  return headers[CLIENT_HEADER] === "cli" ? "cli" : "app";
}

/**
 * The owner acts a `studio` CLI request counts as seen on: an approval
 * decision, a chat message, and pause / unpause / resume (the owner's
 * amendment to D51). Every other CLI request is not counted.
 */
const CLI_SEEN_ROUTES: readonly RegExp[] = Object.freeze([
  /^POST \/pause$/,
  /^POST \/unpause$/,
  /^POST \/resume$/,
  /^POST \/ask$/,
  /^POST \/approvals\/[^/]+\/(?:approve|deny)$/,
]);

/**
 * Whether a 2xx, non-`GET`/`HEAD` request (the API server checks those two)
 * marks the owner seen: never for a marked session's, never for the app's
 * heartbeat (D112), the failures it keeps (D240), its browser's answers (D230) or a card it reads aloud (D243), always for the app's other requests,
 * and for the CLI's only on `CLI_SEEN_ROUTES`.
 */
export function countsAsOwnerSeen(method: string, path: string, client: SeenClient): boolean {
  if (client === "session") return false;
  // D112: the app's heartbeat comes from a timer, never from the owner, so it would hold "seen" forever.
  if (method === "POST" && (path === APP_HEARTBEAT_PATH || path === APP_FAILURES_PATH || path.startsWith("/browser/asks/"))) return false;
  // D243: Studio reads a card to an empty room too. The owner's yes, `finish`, and their switch count.
  if (method === "POST" && /^\/voice-approval\/[^/]+\/(?:read|listen|heard|toned|stop)$/.test(path)) return false;
  if (client === "app") return true;
  return CLI_SEEN_ROUTES.some((route) => route.test(`${method} ${path}`));
}

/** Whether `method path` changes the away setting or answers its ask: refused to a marked session by the API server. */
export function isAwayWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && (path === "/away" || path.startsWith("/away/"));
}

/**
 * The headers the `studio` CLI forwards from `env`: the session marker when
 * `STUDIO_SESSION_ENV` is set and non-empty (its value when it is a plain
 * token, else `unreadable`: presence is what the kernel reads), else none.
 */
export function sessionMarkerHeaders(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const value = env[STUDIO_SESSION_ENV];
  if (value === undefined || value === "") return {};
  return { [SESSION_MARKER_HEADER]: /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "unreadable" };
}

interface AskRow {
  readonly id: number;
  readonly at: string;
  readonly pause_at: unknown;
}

/** The period's ask: the latest `away_ask_posted` whose `seen_at` is `seenAt`, or `undefined`. */
function askOf(store: Store, seenAt: string): { readonly id: number; readonly asked_at: string; readonly pause_at: string } | undefined {
  const row = store
    .prepare<[string, string], AskRow>(
      `SELECT id, at, json_extract(payload_json, '$.pause_at') AS pause_at FROM events
        WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.seen_at') = ?
        ORDER BY id DESC LIMIT 1`,
    )
    .get(AWAY_ASK_POSTED, seenAt);
  if (row === undefined) return undefined;
  const pauseAt = normalizeInstant(row.pause_at);
  // An ask whose pause time is unreadable never pauses: the period's one ask is spent.
  return { id: row.id, asked_at: row.at, pause_at: pauseAt ?? "" };
}

/** The setting with its live state, or `undefined` when off. */
export function awayState(store: Store): AwayState | undefined {
  const setting = readAwaySetting(store.dataDir);
  if (setting === undefined) return undefined;
  const seenAt = readOwnerSeen(store.dataDir) ?? null;
  const ask = seenAt === null ? undefined : askOf(store, seenAt);
  const pending = ask !== undefined && ask.pause_at !== "" && pauseOrigin(store) !== "away";
  return { ...setting, seen_at: seenAt, pending_ask: pending ? { asked_at: ask.asked_at, pause_at: ask.pause_at } : null };
}

/** The ask's text: when the owner was last seen, the stated pause time, and how to keep scheduled work running. */
export function awayAskText(seenAt: string, pauseAt: string, setting: AwaySetting): { readonly title: string; readonly body: string } {
  return {
    title: "Scheduled work will pause while you are away",
    body:
      `You have not been seen in Studio since ${seenAt} (your away setting: ${setting.after_days} days). ` +
      `Scheduled work pauses at ${pauseAt} unless you act first. Any action in Studio, or Keep running ` +
      "in Settings (studio away keep), keeps scheduled work running. Once paused, only Unpause or Resume releases it.",
  };
}

/**
 * The away setting's one due work, run every loop tick:
 *
 * 1. Off (no valid `config/away.json`): nothing, ever.
 * 2. No seen marker yet (a setting written by hand): the tick writes `seen_at`
 *    = now, which starts the period; nothing else.
 * 3. Paused already (by the owner or an earlier away pause): nothing.
 * 4. Before `seen_at + after_days`: nothing.
 * 5. No ask yet this period (no `away_ask_posted` with this `seen_at`): one
 *    `kernel:away` notification (`recordNotification`, so the notifier's
 *    at-most-once delivery and deep link apply) and one `away_ask_posted`
 *    `{seen_at, pause_at}` with `pause_at` = now + `wait_hours`, in one
 *    transaction.
 * 6. At or after the ask's `pause_at`: `pause_engaged` `{by: "away", via:
 *    "away", seen_at, ask_id}` (`engagePause`), nothing else. A release that
 *    did not move `seen_at` (only a marked session's) is engaged again on the
 *    next tick: only the owner's act ends the period.
 *
 * Any owner act moves `seen_at`, so a new period starts and nothing of the old
 * one fires. It never releases a pause, stops a session or stops the loop.
 */
export function awayDueWork(ctx: DueWorkContext): void {
  const { store } = ctx;
  const setting = readAwaySetting(store.dataDir);
  if (setting === undefined) return;
  const now = ctx.now();
  const seenAt = readOwnerSeen(store.dataDir);
  if (seenAt === undefined) {
    writeSeen(store.dataDir, now);
    return;
  }
  if (isPaused(store)) return;
  if (now.getTime() < Date.parse(seenAt) + setting.after_days * DAY_MS) return;
  const ask = askOf(store, seenAt);
  if (ask === undefined) {
    const pauseAt = new Date(now.getTime() + setting.wait_hours * HOUR_MS).toISOString();
    const text = awayAskText(seenAt, pauseAt, setting);
    store.transaction((): void => {
      recordNotification(store, { source: AWAY_NOTIFICATION_SOURCE, title: text.title, body: text.body }, now);
      appendEvent(store, AWAY_ASK_POSTED, NO_REF, { seen_at: seenAt, pause_at: pauseAt }, now.toISOString());
    });
    return;
  }
  if (ask.pause_at !== "" && now.getTime() >= Date.parse(ask.pause_at)) {
    engagePause(store, now.toISOString(), "away", { seen_at: seenAt, ask_id: ask.id });
  }
}

const answer = (store: Store): ContributedRouteResponse => ({ status: 200, body: { away: awayState(store) ?? null } satisfies AwayResponse });

/** `GET /away`: the state, or `{away: null}` when off. */
async function getRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  return answer(req.store);
}

/** `PUT /away {after_days, wait_hours}`: store the setting, mark the owner seen (a new period starts), record the change; `400 invalid_input` stores nothing. */
async function putRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const parsed = parseAwaySetting(req.body);
  if (!parsed.ok) return { status: 400, body: { error: "invalid_input", message: parsed.message } };
  const now = req.now();
  writeFileAtomic(join(req.store.dataDir, AWAY_SETTING_FILE), `${JSON.stringify(parsed.setting, null, 2)}\n`);
  writeSeen(req.store.dataDir, now);
  appendEvent(req.store, AWAY_SETTING_CHANGED, NO_REF, { ...parsed.setting }, now.toISOString());
  return answer(req.store);
}

/** `POST /away/off`: remove the setting and the seen marker; record the change only when it was on. An away pause stays: only unpause or resume releases it. */
async function offRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const wasOn = readAwaySetting(req.store.dataDir) !== undefined;
  rmSync(join(req.store.dataDir, AWAY_SETTING_FILE), { force: true });
  rmSync(join(req.store.dataDir, AWAY_SEEN_FILE), { force: true });
  if (wasOn) appendEvent(req.store, AWAY_SETTING_CHANGED, NO_REF, { after_days: null, wait_hours: null }, req.now().toISOString());
  return answer(req.store);
}

/** `POST /away/keep` ("Keep running"): mark the owner seen, so a new period starts and no pause lands for the old one; `409 away_off` when off. It never releases a pause. */
async function keepRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (!markOwnerSeen(req.store.dataDir, req.now())) return { status: 409, body: { error: "away_off", message: "the away setting is off: there is nothing to keep running" } };
  return answer(req.store);
}

/** The `studio away` lines for an answer's `away` (the kernel's own state, validated before printing). */
function stateLines(away: unknown): string | undefined {
  if (away === null) return "away: off (scheduled work never pauses because you are away)\n";
  if (typeof away !== "object" || away === undefined) return undefined;
  const a = away as { after_days?: unknown; wait_hours?: unknown; seen_at?: unknown; pending_ask?: unknown };
  if (!isCount(a.after_days, MAX_AFTER_DAYS) || !isCount(a.wait_hours, MAX_WAIT_HOURS)) return undefined;
  const seen = normalizeInstant(a.seen_at);
  const lines = [`away: on, asks after ${a.after_days} days unseen and pauses ${a.wait_hours} hours after the ask; last seen ${seen ?? "not yet recorded"}`];
  const pauseAt = typeof a.pending_ask === "object" && a.pending_ask !== null ? normalizeInstant((a.pending_ask as { pause_at?: unknown }).pause_at) : undefined;
  if (pauseAt !== undefined) lines.push(`away: asked; scheduled work pauses at ${pauseAt} unless you act (studio away keep keeps it running)`);
  return `${lines.join("\n")}\n`;
}

const AWAY_USAGE = "studio away [set <days> <hours> | off | keep]";

/** `studio away …`'s request, or `undefined` for bad usage. */
function awayRequest(args: readonly string[]): { readonly method: RouteMethod; readonly path: string; readonly body?: unknown } | undefined {
  if (args.length === 0) return { method: "GET", path: "/away" };
  const [verb, ...rest] = args;
  if (verb === "off" && rest.length === 0) return { method: "POST", path: "/away/off" };
  if (verb === "keep" && rest.length === 0) return { method: "POST", path: "/away/keep" };
  if (verb === "set" && rest.length === 2 && rest.every((r) => /^[0-9]{1,9}$/.test(r))) {
    return { method: "PUT", path: "/away", body: { after_days: Number(rest[0]), wait_hours: Number(rest[1]) } };
  }
  return undefined;
}

/** `studio away` (show), `studio away set <days> <hours>`, `studio away off`, `studio away keep`: one request, the state on stdout and 0, else the error on stderr and 1; bad usage 2. */
const awayCommand: ContributedSubcommand = Object.freeze({
  name: "away",
  help: AWAY_USAGE,
  async run(args: readonly string[], client: CliApiClient, out: CliSubcommandOutput): Promise<number> {
    const request = awayRequest(args);
    if (request === undefined) {
      out.stderr.write(`usage: ${AWAY_USAGE}\n`);
      return 2;
    }
    const res = await client.request(request.method, request.path, request.body);
    const away = typeof res.body === "object" && res.body !== null ? (res.body as { away?: unknown }).away : undefined;
    const lines = res.status === 200 ? stateLines(away) : undefined;
    if (lines === undefined) {
      const hint = res.status === 400 ? " (days and hours are whole numbers, at least 1)" : "";
      out.stderr.write(`studio: kernel API answered ${res.status} to ${request.method} ${request.path}: ${errorOf(res.body)}${hint}\n`);
      return 1;
    }
    out.stdout.write(lines);
    return 0;
  },
});

/** The away due work, as the part lists it (one function). */
export const AWAY_DUE_WORK: DueWorkFn = awayDueWork;

/** `GET /away`, `PUT /away`, `POST /away/off`, `POST /away/keep`, the `studio away` verb and one due work; no tools or handlers. */
export const awayPart: ConsolePart = Object.freeze({
  ...emptyConsolePart("away"),
  routes: Object.freeze([
    { method: "GET", path: "/away", handler: getRoute },
    { method: "PUT", path: "/away", handler: putRoute },
    { method: "POST", path: "/away/off", handler: offRoute },
    { method: "POST", path: "/away/keep", handler: keepRoute },
  ] satisfies ContributedRoute[]),
  subcommands: Object.freeze([awayCommand]),
  dueWork: Object.freeze([AWAY_DUE_WORK]),
});
