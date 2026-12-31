// D304: what happened to a setup card, from its events (written by `../loomwright/setup-card.ts` alone): when the owner
// left it for later, how it ended, and what became of each run it was for. A leaf: run ids, lanes and words of Studio's.
import { createHash } from "node:crypto";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";

/** `approval_` so that the app reads its cards again when one is written. */
export const SETUP_UPDATED = "approval_setup_updated";
export const SETUP_LEFT = "approval_setup_left";
export const SETUP_STARTED = "approval_setup_started";
export const SETUP_TRIED = "approval_setup_tried";
export const SETUP_SETTLED = "approval_setup_settled";
export const SETUP_RESUMED = "approval_setup_resumed";
/** D317: one place that Loomwright recorded an approval for. */
export const SETUP_RECORDED = "approval_setup_recorded";
/** D317: a project that was read with nothing left to approve. */
export const SETUP_MATCHES = "approval_setup_matches";
/** D317: an approval for a repository goes out. Whatever comes back, what was known of its copies may no longer hold. */
export const SETUP_SENT = "approval_setup_sent";

/** D334: the owner turned the approved setup off, for every project. */
export const SETUP_OFF = "approval_setup_off";
/** D334: stops that were there when it went off. Each stays until the owner resumes it, also once the check is on again. */
export const SETUP_STAYS = "approval_setup_stays";

/** Which press an approval was: the first one, the same step for some projects, a card, or Update Loomwright. */
export type SetupHow = "first" | "projects" | "card" | "update";

/** What the list of approvals keeps of one: counts and a project's name, never a file's name or a line. */
export interface SetupRecord {
  /** The same for every place of one press. */
  readonly press: string;
  readonly how: SetupHow;
  readonly workspace_id: number | null;
  readonly project: string | null;
  /** A card's lane: that lane's own folder, and not the project. */
  readonly lane: string | null;
  readonly changes: number;
  /** The Loomwright an update brought, or null. */
  readonly version: string | null;
  /** Loomwright recorded it and left something out that it can't approve. */
  readonly partly?: true;
  /** The repository Loomwright recorded it for, with all its copies. Stored as a hash. */
  readonly repo?: string | null | undefined;
}

export const repoMark = (repo: string | null | undefined): string | null => (repo === null || repo === undefined ? null : createHash("sha256").update(repo).digest("hex").slice(0, 16));

export function noteApprovalSent(store: Store, repo: string | null | undefined, now: Date): void {
  if (repo !== null && repo !== undefined) appendEvent(store, SETUP_SENT, { sessionId: null, taskId: null }, { repo: repoMark(repo) }, now.toISOString());
}

export function recordSetupApproval(store: Store, { repo, ...record }: SetupRecord, now: Date): void {
  appendEvent(store, SETUP_RECORDED, { sessionId: null, taskId: null }, { ...record, repo: repoMark(repo) }, now.toISOString());
}

/** One run, or one lane of it, that waits for the approval. `at` tells one stop from the next. */
export interface SetupWait {
  readonly run_id: string;
  readonly lane: string | null;
  readonly at: string | null;
}

/**
 * How a card ended. `recorded`: the owner's press, and Loomwright recorded it. `covered`: nothing differs here since the
 * owner approved another card. `matches`: nothing differs, with no approval since. `over`: nothing waits for it. `off`: the
 * approved setup was turned off, so nothing is asked, and what had stopped stays stopped until the owner resumes it (D334).
 */
export type SetupOutcome = "recorded" | "covered" | "matches" | "over" | "off";

/** `held`: Loomwright held it back and started nothing, so it is tried again. `moved_on`: no longer in that stop. `not_started`: the owner resumes it on the run itself. */
export type ResumeOutcome = "starting" | "held" | "started" | "moved_on" | "not_started";

export interface SetupState {
  /** When the owner last pressed Not now, or null. */
  readonly left_at: string | null;
  readonly outcome: SetupOutcome | null;
  /** Each run and lane that goes on after the approval; `waiting` until Studio has tried it. */
  readonly runs: readonly { readonly run_id: string; readonly lane: string | null; readonly state: Exclude<ResumeOutcome, "held"> | "waiting" }[];
}

export const sameWait = (a: SetupWait, b: SetupWait): boolean => a.run_id === b.run_id && a.lane === b.lane && a.at === b.at;

/** What became of each stop card `id` was settled for, the last word on each. */
export function resumesOf(store: Store, id: number): (SetupWait & { readonly outcome: ResumeOutcome; readonly said_at: string })[] {
  return store
    .prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC")
    .all(SETUP_RESUMED, id)
    .map((e) => ({ ...(JSON.parse(e.payload_json) as SetupWait & { readonly outcome: ResumeOutcome }), said_at: e.at }))
    .filter((r, i, all) => all.findIndex((o) => sameWait(o, r)) === i);
}

export function recordResume(store: Store, approval: number, { run_id, lane, at }: SetupWait, outcome: ResumeOutcome, now: Date): void {
  appendEvent(store, SETUP_RESUMED, { sessionId: null, taskId: null }, { approval_id: approval, run_id, lane, at, outcome }, now.toISOString());
}

/** The lanes the owner is starting now, `[run id, lane]`, with how many such starts are under way. */
const ownerStarts = new WeakMap<Store, Map<string, number>>();

export const ownerStarting = (store: Store, wait: SetupWait): boolean => ownerStarts.get(store)?.has(JSON.stringify([wait.run_id, wait.lane])) === true;

/**
 * The owner's own `start` of a lane, by whichever button. A start of that lane that an earlier kernel began for an
 * approval may still be looked for, to end it when it was stopped meanwhile (`endSetupOrphans`). While the owner's start
 * is under way nothing is ended, and once it `took`, that look begins at their press: a Stop from before it no longer
 * counts, and one after it still does.
 */
export async function asOwnerStart<T>(store: Store, runId: string, lane: string, now: () => Date, start: () => Promise<T>, took: (result: T) => boolean): Promise<T> {
  const under = ownerStarts.get(store) ?? new Map<string, number>();
  ownerStarts.set(store, under);
  const key = JSON.stringify([runId, lane]);
  const pressed = now();
  under.set(key, (under.get(key) ?? 0) + 1);
  try {
    const result = await start();
    if (took(result) && store.isOpen) {
      const ids = store.prepare<[string, string, string], number>("SELECT DISTINCT json_extract(payload_json, '$.approval_id') FROM events WHERE kind = ? AND json_extract(payload_json, '$.run_id') = ? AND json_extract(payload_json, '$.lane') = ?").pluck().all(SETUP_RESUMED, runId, lane);
      for (const id of ids) for (const t of resumesOf(store, id)) if (t.run_id === runId && t.lane === lane && t.outcome === "starting") recordResume(store, id, t, "starting", pressed);
    }
    return result;
  } finally {
    const left = (under.get(key) ?? 1) - 1;
    if (left > 0) under.set(key, left);
    else under.delete(key);
  }
}

/** D313: project `workspace` is being removed, so what an approval was still to start there is over, also after an Undo. */
export function endSetupResumes(store: Store, workspace: number, now: Date): void {
  const settled = store
    .prepare<[string, number], { payload_json: string }>("SELECT payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.workspace_id') = ? AND json_array_length(payload_json, '$.goes') > 0 ORDER BY id DESC LIMIT 50")
    .all(SETUP_SETTLED, workspace);
  for (const { payload_json } of settled) {
    const { approval_id: id, goes } = JSON.parse(payload_json) as { approval_id: number; goes: readonly SetupWait[] };
    const tried = resumesOf(store, id);
    for (const g of goes) if (!tried.some((t) => sameWait(t, g) && t.outcome !== "held")) recordResume(store, id, g, "not_started", now);
  }
}

const stateOf = (o: ResumeOutcome | undefined): SetupState["runs"][number]["state"] => (o === undefined || o === "held" ? "waiting" : o);

/** An event as a session may read it: of a setup card, only which card it is about. The live feed sends this to everyone. */
export function eventForSession<E extends { readonly kind: string; readonly payload: unknown }>(event: E): E {
  if (!event.kind.startsWith("approval_setup_")) return event;
  return { ...event, payload: { approval_id: (event.payload as { approval_id?: unknown } | null)?.approval_id ?? null } };
}

export function setupStateOf(store: Store, id: number): SetupState {
  const last = (kind: string): { at: string; payload_json: string } | undefined =>
    store.prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1").get(kind, id);
  const settled = last(SETUP_SETTLED);
  const end = settled === undefined ? undefined : (JSON.parse(settled.payload_json) as { outcome: SetupOutcome; goes: readonly SetupWait[] });
  const tried = end === undefined ? [] : resumesOf(store, id);
  return {
    left_at: last(SETUP_LEFT)?.at ?? null,
    outcome: end?.outcome ?? null,
    runs: (end?.goes ?? []).map((g) => ({ run_id: g.run_id, lane: g.lane, state: stateOf(tried.find((t) => sameWait(t, g))?.outcome) })),
  };
}
