// Polls that wait for something new (D324): a web page that changes, a Loomwright run that ends. A listing source (GitHub,
// Jira, ClickUp) answers everything it finds each time and leaves "already done" to the playbook's key. A watching source
// remembers the last look instead, and gives only what is new since then.
//
// Each source is one file that answers `WatchSource`: `look` reads the outside world and writes nothing; what it returns
// is then called inside the instant's one transaction with what was remembered, and says what is new. So a `kill -9` during
// a look loses that look alone, and a change is remembered and queued together or not at all. An arriving email or Slack
// message fits the same shape: the memory is then the newest message seen (`docs/architecture/triggers.md`).
//
// The first look only remembers. So does the first one after the playbook or its trigger was turned on again, or after its
// spec changed. A run that failed, parked or was put off is offered again at a later look, with growing gaps; one that
// failed or put itself off too often is given up and told. A look that fails is a fixed code with a plain sentence, which the
// Automations page shows, and the owner gets one notice per outage and cause, at most one a day. Looking starts no session.
import type { PollSpec, SourceItem, WatchPollSpec } from "../integrations/types.js";
import { clip } from "../loop/internal.js";
import { MAX_NOTIFICATION_TITLE, recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { loomwrightRuns } from "./sources/loomwright-runs.js";
import { webPage } from "./sources/web-page.js";
import type { Settle, WatchProblem, WatchSource, WatchWords } from "./watch-source.js";

const SOURCES = { "web.page": webPage, "loomwright.runs": loomwrightRuns } as const;
export const WATCH_SOURCES = ["web.page", "loomwright.runs"] as const;

export function isWatchSpec(spec: PollSpec): spec is WatchPollSpec {
  return Object.hasOwn(SOURCES, spec.source);
}
export function watchSource(source: WatchPollSpec["source"]): WatchSource {
  return SOURCES[source] as unknown as WatchSource;
}

// ---- What is remembered ----------------------------------------------------------------------------------------------

/** A problem that may pass by itself is told after this many looks in a row. */
const LOOKS_BEFORE_TELLING = 3;
/** The most notices one trigger sends in a day, whatever goes wrong. */
const MAX_NOTICES_A_DAY = 3;
/** How many given items are followed until their run is done. */
const MAX_GIVEN = 100;
/** How often one change's run may fail before Studio stops trying, and how often it may put itself off. Both are sessions. */
export const MAX_FAILED = 5;
export const MAX_PUT_OFF = 10;
const MINUTE_MS = 60_000;
/** The wait before an item is given again, by how often its run ended so. The first time is the next look. */
const FAILED_GAPS_MS = [0, 30 * MINUTE_MS, 120 * MINUTE_MS, 360 * MINUTE_MS];
const PUT_OFF_GAPS_MS = [0, 30 * MINUTE_MS, 60 * MINUTE_MS, 180 * MINUTE_MS];
/** A run that parked started no session: it is offered each hour until the owner has done what it waits for. */
const PARKED_GAP_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** What is older than this is given no more: nobody wants last month's change. */
const MAX_AGE_MS = 3 * DAY_MS;
/** What is remembered reads differently from this number on: another one starts afresh, or every page would look changed. */
const FORMAT = 1;

export const WATCH_PROBLEM_SOURCE = "kernel:watch-problem";

interface WatchRow {
  readonly identity: string;
  readonly state_json: string | null;
  readonly given_json: string;
  readonly starts_json: string;
  readonly looked_at: string;
  readonly found: string;
  readonly problem: string | null;
  readonly problem_looks: number;
  readonly told: number;
  readonly told_json: string;
  readonly started_at: string | null;
}

function readWatch(store: Store, trigger: number): WatchRow | undefined {
  return store
    .prepare<[number], WatchRow>("SELECT identity, state_json, given_json, starts_json, looked_at, found, problem, problem_looks, told, told_json, started_at FROM poll_watches WHERE trigger_id = ?")
    .get(trigger);
}

/** Forget what trigger `id` saw: its playbook was off when it came due, so what happened meanwhile starts nothing. What it still owes and how often it started stay. */
export function forgetWatch(store: Store, id: number): void {
  store.prepare("UPDATE poll_watches SET state_json = NULL WHERE trigger_id = ?").run(id);
}

/** What the memory belongs to: the spec, and the last time the trigger or its playbook was turned on. */
function identityOf(store: Store, trigger: number, spec: WatchPollSpec): string {
  const turned = store.prepare<[number], string | null>("SELECT enabled_changed_at FROM triggers WHERE id = ?").pluck().get(trigger) ?? "";
  const enabled = store
    .prepare<[number], number | null>(
      `SELECT MAX(e.id) FROM events e WHERE e.kind = 'playbook_enabled' AND json_extract(e.payload_json, '$.playbook_id') =
        (SELECT p.id FROM playbooks p JOIN triggers t ON t.playbook = p.slug AND t.owning_agent = p.owning_agent WHERE t.id = ?)`,
    )
    .pluck()
    .get(trigger);
  return `${specOf(spec)}${turned} ${enabled ?? ""}`;
}
const specOf = (spec: WatchPollSpec): string => `${FORMAT} ${JSON.stringify({ source: spec.source, filters: spec.filters })} `;

/** An item given to the playbook: when first and last, and how often its run failed or put itself off before that. */
interface Given {
  readonly item: SourceItem;
  readonly failed: number;
  readonly putOff: number;
  readonly first: string;
  readonly at: string;
}

function parsed(json: string | null | undefined): unknown {
  try {
    return json == null ? undefined : (JSON.parse(json) as unknown);
  } catch {
    return undefined;
  }
}
const isGiven = (v: unknown): v is Given => {
  const g = v as Partial<Given> | null;
  return typeof g === "object" && g !== null && typeof g.item?.ref === "string" && typeof g.item.revision === "string" && typeof g.failed === "number" && typeof g.putOff === "number" && typeof g.first === "string" && typeof g.at === "string";
};

interface Followed {
  /** Due once more. `session`: the last time was a session, so this counts towards the day's bound. `before`: as it was, for one that must wait. */
  readonly again: readonly (Given & { readonly session: boolean; readonly before: Given })[];
  readonly kept: readonly Given[];
  readonly givenUp: readonly { readonly item: SourceItem; readonly says: string }[];
}
const gapOf = (gaps: readonly number[], times: number): number => gaps[Math.min(times, gaps.length) - 1] ?? 0;

/** What became of the items given before. */
function follow(store: Store, playbook: number, given: readonly Given[], now: number): Followed {
  const newest = store
    .prepare<[number, string, string], string>("SELECT status FROM playbook_runs WHERE playbook = ? AND item_ref = ? AND item_revision = ? AND kind = 'fire' ORDER BY id DESC LIMIT 1")
    .pluck();
  const waiting = store
    .prepare<[number, string, string], number>(
      `SELECT 1 FROM event_queue WHERE kind = 'message' AND status = 'pending' AND json_valid(payload_json) AND json_extract(payload_json, '$.playbook') = ?
        AND json_extract(payload_json, '$.item.ref') = ? AND json_extract(payload_json, '$.item.revision') = ? LIMIT 1`,
    )
    .pluck();
  const again: (Given & { session: boolean; before: Given })[] = [];
  const kept: Given[] = [];
  const givenUp: { item: SourceItem; says: string }[] = [];
  for (const g of given) {
    const status = newest.get(playbook, g.item.ref, g.item.revision);
    if (status === "running" || waiting.get(playbook, g.item.ref, g.item.revision) !== undefined) {
      kept.push(g);
      continue;
    }
    if (status !== "failed" && status !== "parked" && status !== "deferred") continue;
    const failed = g.failed + (status === "failed" ? 1 : 0);
    const putOff = g.putOff + (status === "deferred" ? 1 : 0);
    if (failed >= MAX_FAILED) givenUp.push({ item: g.item, says: `Its run failed ${MAX_FAILED} times for the same change, so Studio stopped trying. The next change starts it again.` });
    else if (Date.parse(g.first) < now - MAX_AGE_MS) givenUp.push({ item: g.item, says: "What started it last didn't get through for three days, so Studio stopped trying. The next change starts it again." });
    else if (putOff >= MAX_PUT_OFF) givenUp.push({ item: g.item, says: `Its run put itself off ${MAX_PUT_OFF} times for the same change, so Studio stopped trying. The next change starts it again.` });
    else {
      const last = Date.parse(g.at);
      const gap = status === "failed" ? gapOf(FAILED_GAPS_MS, failed) : status === "deferred" ? gapOf(PUT_OFF_GAPS_MS, putOff) : PARKED_GAP_MS;
      // A time ahead of the clock is no reason to wait for it.
      if (last > now || last + gap <= now) again.push({ item: g.item, failed, putOff, first: g.first, at: g.at, session: status !== "parked", before: g });
      else kept.push(g);
    }
  }
  return { again, kept, givenUp };
}

export interface Settled {
  readonly items: readonly SourceItem[];
  readonly problem?: WatchProblem;
  readonly notificationId?: number;
  readonly againInSeconds?: number;
  readonly notBefore?: string;
}

/**
 * Bring one look together with what trigger `id` remembers, inside the instant's transaction: writes the memory, tells
 * the owner of an outage once, and answers the items to queue.
 */
export function settleWatch(store: Store, id: number, spec: WatchPollSpec, settle: Settle, playbook: { readonly id: number }, now: Date): Settled {
  const at = now.toISOString();
  const source = watchSource(spec.source);
  const identity = identityOf(store, id, spec);
  const row = readWatch(store, id);
  const before = row?.identity === identity ? row : undefined;
  // What can't be read is dropped, or it would fail every look from now on.
  const remembered = parsed(before?.state_json);
  const known = remembered !== undefined && source.knows(remembered);
  const damaged = before?.state_json != null && !known;
  // Counted over the spec's changes too, so an edit is no way past the bound. A time ahead of the clock counts for nothing.
  const times = parsed(row?.starts_json);
  const recent = (t: unknown): t is string => typeof t === "string" && Date.parse(t) > now.getTime() - DAY_MS && Date.parse(t) <= now.getTime();
  const starts = Array.isArray(times) ? times.filter(recent) : [];
  let looked = settle({ store, now, playbook: playbook.id, state: known ? remembered : undefined, room: Math.max(0, source.mostStarts - starts.length) });
  if (damaged) looked = { ...looked, found: `What it had remembered couldn't be read, so it began afresh. ${looked.found}` };
  let fresh = looked.items;
  const noRoom = fresh.length > 0 && fresh.length > source.mostStarts - starts.length;
  const held = noRoom || (looked.waiting ?? 0) > 0;
  if (held) {
    // What waits is left out of what is remembered, so it is still new when there is room again.
    if (noRoom) fresh = [];
    const says = `It started its playbook ${starts.length + fresh.length} times within a day, and ${source.mostStarts} is the most Studio allows. What is new waits until there is room again.`;
    looked = { state: noRoom ? looked.heldState : looked.state, items: fresh, found: says, problem: { code: "too-many-starts", says, lasts: true } };
  }

  const { problem } = looked;
  // What is still owed belongs to the spec: turning the playbook off and on, as after a repair, doesn't drop it.
  const list = row?.identity.startsWith(specOf(spec)) === true ? parsed(row.given_json) : undefined;
  // A page has one state at a time, so it owes only its newest: an older one that got through later would be the last thing heard.
  const newest = new Set(fresh.map((i) => i.ref).filter((ref) => ref.startsWith("page:")));
  const owed = (Array.isArray(list) ? list.filter(isGiven) : []).filter((g) => !newest.has(g.item.ref));
  const { again: due, kept, givenUp } = follow(store, playbook.id, owed, now.getTime());
  // A new item goes first. One given again after a session is a session too, so it needs room as well, and waits for it.
  // While new ones are held back, what room there is stays theirs.
  let room = held ? 0 : source.mostStarts - starts.length - fresh.length;
  const again: Given[] = [];
  const waits: Given[] = [];
  let sessions = fresh.length;
  for (const { session, before: uncounted, ...g } of due) {
    if (session && room <= 0) {
      waits.push(uncounted);
      continue;
    }
    if (session) {
      room -= 1;
      sessions += 1;
    }
    again.push({ ...g, at });
  }
  if (problem === undefined && fresh.length === 0) {
    if (givenUp[0] !== undefined) looked = { ...looked, found: givenUp[0].says };
    else if (again.length > 0) looked = { ...looked, found: "Its last run didn't get through, so it was started again for the same change." };
  }

  const toldAt = parsed(row?.told_json);
  const toldToday = new Map(typeof toldAt === "object" && toldAt !== null ? Object.entries(toldAt).filter(([, t]) => recent(t)) : []);
  const name = (): string => store.prepare<[number], string>("SELECT name FROM playbooks WHERE id = ?").pluck().get(playbook.id) ?? "";
  const tell = (code: string, title: string, body: string): number | undefined => {
    if (toldToday.has(code) || toldToday.size >= MAX_NOTICES_A_DAY) return undefined;
    toldToday.set(code, at);
    return recordNotification(store, { source: WATCH_PROBLEM_SOURCE, title: clip(title, MAX_NOTIFICATION_TITLE - 1), body }, now).id;
  };
  const looks = problem === undefined ? 0 : (before?.problem_looks ?? 0) + 1;
  // Another cause is another thing to know, also in the same outage.
  let told = problem !== undefined && before?.told === 1 && before.problem === problem.code;
  let notificationId: number | undefined;
  if (problem !== undefined && !told && (problem.lasts || looks >= LOOKS_BEFORE_TELLING)) {
    notificationId = tell(problem.code, looked.state === undefined ? `Can't look for “${name()}”` : `Check what “${name()}” watches`, `This playbook starts when ${source.words(store, spec).waits}. ${problem.says} Its page in Automations shows the last look.`);
    told = notificationId !== undefined;
  }
  for (const { item, says } of givenUp) tell(`gave-up:${item.revision}`, `“${name()}” didn't get through`, `${says} Its page in Automations shows the runs.`);

  const state = looked.state === undefined ? (known ? (before?.state_json ?? null) : null) : JSON.stringify(looked.state);
  const items = [...again.map((g) => g.item), ...fresh];
  const follows = [...kept, ...waits, ...again, ...fresh.map((item): Given => ({ item, failed: 0, putOff: 0, first: at, at }))].slice(-MAX_GIVEN);
  store
    .prepare(
      `INSERT INTO poll_watches (trigger_id, identity, state_json, given_json, starts_json, looked_at, found, problem, problem_looks, told, told_json, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (trigger_id) DO UPDATE SET identity = excluded.identity, state_json = excluded.state_json, given_json = excluded.given_json, starts_json = excluded.starts_json,
         looked_at = excluded.looked_at, found = excluded.found, problem = excluded.problem, problem_looks = excluded.problem_looks, told = excluded.told, told_json = excluded.told_json, started_at = excluded.started_at`,
    )
    .run(id, identity, state, JSON.stringify(follows), JSON.stringify([...starts, ...Array.from({ length: sessions }, () => at)]), at, looked.found, problem?.code ?? null, looks, told ? 1 : 0, JSON.stringify(Object.fromEntries(toldToday)), items.length > 0 ? at : (before?.started_at ?? null));
  return {
    items,
    ...(problem === undefined ? {} : { problem }),
    ...(notificationId === undefined ? {} : { notificationId }),
    ...(looked.againInSeconds === undefined ? {} : { againInSeconds: looked.againInSeconds }),
    ...(looked.notBefore === undefined ? {} : { notBefore: looked.notBefore }),
  };
}

// ---- In plain words --------------------------------------------------------------------------------------------------

/** What the owner reads of a watching trigger: what it waits for, and its last look. */
export interface WatchView extends WatchWords {
  readonly looked_at: string | null;
  readonly found: string | null;
  /** The last look failed: `found` says why. */
  readonly failed: boolean;
  readonly started_at: string | null;
}

/** `spec` as the owner reads it with trigger `id`'s last look, or `undefined` for a trigger that watches nothing. */
export function watchView(store: Store, id: number, spec: PollSpec): WatchView | undefined {
  if (!isWatchSpec(spec)) return undefined;
  const row = readWatch(store, id);
  const last = row?.identity === identityOf(store, id, spec) ? row : undefined;
  return { ...watchSource(spec.source).words(store, spec), looked_at: last?.looked_at ?? null, found: last?.found ?? null, failed: last?.problem != null, started_at: last?.started_at ?? null };
}
