// D147 step 3: the owner's writes to a project's AI routing. Studio adds no seat, provider, default or rule of its own
// (invariant 1): every write is one of Loomwright's own guarded cockpit actions (`setup-routing.sh`, loomwright#1241
// and #1243), started by the owner, so Loomwright's writer does the backup-first, parse-gated write and its refusals.
// Studio never writes `.supervisor/config.json` or the user-scope egress file itself.
//
// - Save (`saveWriteOf`): the steps the owner changed and the "can't run" setting, as at most a few starts:
//   `routing.unset-seats` (back to Claude; calls no provider), `routing.set-on-unavailable`, then `routing.set-seats`.
//   Loomwright checks the providers once per `set-seats` start, and each check sends one short fixed prompt (no repo
//   content) to every installed provider, so the routes go in as few starts as fit one cockpit input word
//   (`SEATS_WORD_MAX`, the start's own word limit): one start for a typical Save, never one per seat.
// - Allow (`grantWriteOf`, op `allow`): `routing.grant` or `routing.grant-write`. These send this repo's prompts, or
//   the files a write step reads, to another vendor, so the kernel holds every start of them on an approval card that
//   says what is sent where (`grantCardLines`, read by `startCockpitAction` for every caller, not only this route):
//   nothing is granted until the owner decides the card.
// - Remove (op `remove`): `routing.revoke-grant` or `routing.revoke-write-grant`. It narrows what is sent and calls no
//   provider, so the owner's one click runs it.
//
// A REFUSED setup-routing run exits 0, so a run's `done` says only that the script ran: the route confirms each write
// by a fresh `routing-status` read (`saveConfirmed`, `grantConfirmed`). Pure; the routes (`../console/loomwright.ts`)
// start the actions and read the report. Everything in a body is data (invariant 3): ids must be seats the report
// lists, names match Loomwright's own name rules, and nothing from a body reaches a card but checked names.
import { DETECT_CLIS } from "../detect/catalog.js";
import type { CockpitActionDef } from "./actions.js";
import type { RoutingStatus } from "./ai-routing.js";
import { words } from "../host/words.js";

/** The guarded actions, as Loomwright names them. */
export const SET_SEATS_ACTION = "routing.set-seats";
export const UNSET_SEATS_ACTION = "routing.unset-seats";
export const SET_ON_UNAVAILABLE_ACTION = "routing.set-on-unavailable";
export const GRANT_ACTION = "routing.grant";
export const GRANT_WRITE_ACTION = "routing.grant-write";
export const REVOKE_GRANT_ACTION = "routing.revoke-grant";
export const REVOKE_WRITE_GRANT_ACTION = "routing.revoke-write-grant";

/** Each action and the one input it takes, as this module starts it. */
const SAVE_ACTIONS: ReadonlyArray<readonly [string, string]> = [
  [SET_SEATS_ACTION, "routes"],
  [UNSET_SEATS_ACTION, "seats"],
  [SET_ON_UNAVAILABLE_ACTION, "mode"],
];
const GRANT_ACTIONS: ReadonlyArray<readonly [string, string]> = [
  [GRANT_ACTION, "provider"],
  [GRANT_WRITE_ACTION, "write_grant"],
  [REVOKE_GRANT_ACTION, "provider"],
  [REVOKE_WRITE_GRANT_ACTION, "write_grant"],
];

/** The longest input word a cockpit start takes (`SAFE_WORD` in `./actions.ts`). */
export const SEATS_WORD_MAX = 200;

/** Loomwright's two "can't run" modes. */
export const ON_UNAVAILABLE_MODES = Object.freeze(["fallback_to_default", "strict"] as const);
export type OnUnavailable = (typeof ON_UNAVAILABLE_MODES)[number];

const PROVIDER_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL_RE = /^[A-Za-z0-9._/@+:-]{1,128}$/;
const LATER = "Loomwright's AI routing writes come in a release after 18.28.0; update Loomwright to change it here.";

/** What the active install lets the tab change: each part needs all its actions declared, each taking its input. */
export interface RoutingWrites {
  /** Save: the steps and the "can't run" setting. */
  readonly save: boolean;
  /** Allow and Remove. */
  readonly grants: boolean;
  /** Why a part is off, in the owner's words; null when both are on. */
  readonly why: string | null;
}

const declares = (actions: readonly CockpitActionDef[], [name, input]: readonly [string, string]): boolean =>
  actions.some((a) => a.name === name && a.kind === "action" && a.needs_input.includes(input));

/** The parts the active install declares. Pure. */
export function routingWritesOf(actions: readonly CockpitActionDef[], version: string): RoutingWrites {
  const save = SAVE_ACTIONS.every((a) => declares(actions, a));
  const grants = GRANT_ACTIONS.every((a) => declares(actions, a));
  return { save, grants, why: save && grants ? null : `This Loomwright (${version.slice(0, 40)}) can't change its AI routing from Studio yet. ${LATER}` };
}

/** The provider's name as the owner sees it: the detected tool's name, else the provider id. Loomwright's `cursor` is the `cursor-agent` tool. */
export function providerWords(provider: string): string {
  const id = provider === "cursor" ? "cursor-agent" : provider;
  return DETECT_CLIS.find((c) => c.id === id)?.name ?? provider;
}

/** What each write step does, for its card (Loomwright's three write seats). Any other id is said as itself. */
const WRITE_STEP_WORDS: Readonly<Record<string, string>> = Object.freeze({
  worker: "Edits the code in each task",
  heal_fix: "Fixes self-heal findings",
  drain_fix: "Fixes review findings",
});

const CHECK_LINE = "Before it saves, Loomwright checks each installed AI tool with one short fixed prompt (no repo content).";
const REMOVE_LINE = "Remove, under AI for each step in this project's Settings, takes it back in one click.";

/**
 * The card lines that say what an Allow sends where, for a start of `routing.grant` or `routing.grant-write`; null for
 * any other action. The hold keys on the action alone: an input this file cannot read (no provider, a name outside
 * PROVIDER_RE, a write grant with no `seat=provider`) still gets lines, saying what is sent where is unknown, so no
 * grant start ever runs without the owner's click (review of #535). `startCockpitAction` holds every owner start for
 * which this answers lines. Only checked names reach the text.
 */
export function grantCardLines(action: string, input: Readonly<Record<string, string>>, project: string): string[] | null {
  if (action === GRANT_ACTION) {
    const provider = input.provider ?? "";
    if (!PROVIDER_RE.test(provider)) return unreadGrantLines(project);
    const name = providerWords(provider);
    return [
      `Allow ${name} to receive this project's prompts (${project}).`,
      `What is sent where: each step you route to ${name} sends its prompt, which holds the plan, diff or review thread that step reads, to ${name} through its command-line tool on this ${words().computer}. Steps you leave on Claude send ${name} nothing.`,
      CHECK_LINE,
      REMOVE_LINE,
    ];
  }
  if (action === GRANT_WRITE_ACTION) {
    // Exactly one `seat=provider`: a word with more parts is sent whole, so a card naming only its first two would
    // not say what is sent (review of #535). It gets the unknown card instead.
    const parts = (input.write_grant ?? "").split("=");
    const [seat, provider] = parts;
    if (parts.length !== 2 || seat === undefined || provider === undefined || !/^[a-z0-9_]{1,64}$/.test(seat) || !PROVIDER_RE.test(provider)) return unreadGrantLines(project);
    const name = providerWords(provider);
    const step = WRITE_STEP_WORDS[seat];
    return [
      `Allow ${name} to edit code in ${project} for one step: ${step === undefined ? seat : `${step} (${seat})`}.`,
      `What is sent where: when that step runs on ${name}, it sends the files it reads to ${name} through its command-line tool on this ${words().computer}, and ${name}'s edits are applied to this project's checkout.`,
      CHECK_LINE,
      REMOVE_LINE,
    ];
  }
  return null;
}

/** The card for a grant start whose input names no provider this file can read: held all the same. */
function unreadGrantLines(project: string): string[] {
  return [
    `A provider grant for ${project}, but Studio cannot read which provider or step it names.`,
    "What is sent where: unknown. Deny this unless you started it; Loomwright refuses a provider name it does not know.",
    CHECK_LINE,
    REMOVE_LINE,
  ];
}

/** One start of a guarded action with its input. */
export interface RoutingStart {
  readonly action: string;
  readonly input: Readonly<Record<string, string>>;
}

/** What a Save asks for, checked against what the report lists. */
export interface SavePlan {
  /** Seat id → `<provider>[:<model>]` to set. */
  readonly set: Readonly<Record<string, string>>;
  /** Seats to take back to Claude. */
  readonly unset: readonly string[];
  readonly onUnavailable: OnUnavailable | null;
  /** The starts, in order: unsets, the "can't run" mode, then the routes in as few starts as fit. */
  readonly starts: readonly RoutingStart[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Comma-joined words of at most `max` characters; `items` each fit (checked by the caller). */
export function packWords(items: readonly string[], max = SEATS_WORD_MAX): string[] {
  const words: string[] = [];
  let cur = "";
  for (const item of items) {
    if (cur === "") cur = item;
    else if (cur.length + 1 + item.length <= max) cur = `${cur},${item}`;
    else {
      words.push(cur);
      cur = item;
    }
  }
  if (cur !== "") words.push(cur);
  return words;
}

/** The current one-cell value of a seat (`configured`), or null for not set or an ordered list. */
const cellOf = (status: RoutingStatus, seat: string): string | readonly string[] | null => status.seats.find((s) => s.id === seat)?.configured ?? null;

/**
 * The owner's Save, `{seats?: {<seat>: "<provider>[:<model>]" | null}, on_unavailable?: "fallback_to_default" | "strict"}`,
 * checked against the current report: each seat must be one the report lists, null takes a set seat back to Claude, and
 * a value equal to what is set already is left out. A Save that changes nothing is refused. Pure.
 */
export function saveWriteOf(body: unknown, status: RoutingStatus): SavePlan | { readonly error: string } {
  if (!isObject(body)) return { error: "the body must be a JSON object {seats?, on_unavailable?}" };
  const known = new Set(status.seats.map((s) => s.id));
  const set: Record<string, string> = {};
  const unset: string[] = [];
  if (body.seats !== undefined) {
    if (!isObject(body.seats)) return { error: "seats must be an object of seat id to provider[:model] or null" };
    const entries = Object.entries(body.seats);
    if (entries.length > 64) return { error: "too many seats in one save" };
    for (const [seat, value] of entries) {
      if (!known.has(seat)) return { error: `${seat.slice(0, 64)} is not a step this project's Loomwright lists` };
      const current = cellOf(status, seat);
      if (value === null) {
        if (current !== null) unset.push(seat);
        continue;
      }
      if (typeof value !== "string") return { error: `${seat}: a step is set to provider[:model] or null` };
      const cut = value.indexOf(":");
      const provider = cut === -1 ? value : value.slice(0, cut);
      const model = cut === -1 ? null : value.slice(cut + 1);
      if (!PROVIDER_RE.test(provider) || (model !== null && !MODEL_RE.test(model))) return { error: `${seat}: "${value.slice(0, 80)}" is not provider[:model]` };
      if (`${seat}=${value}`.length > SEATS_WORD_MAX) return { error: `${seat}: the model name is too long to save` };
      if (current === value) continue;
      set[seat] = value;
    }
  }
  let onUnavailable: OnUnavailable | null = null;
  if (body.on_unavailable !== undefined) {
    if (!(ON_UNAVAILABLE_MODES as readonly unknown[]).includes(body.on_unavailable)) return { error: "on_unavailable must be fallback_to_default or strict" };
    const wanted = body.on_unavailable as OnUnavailable;
    if (wanted !== (status.on_unavailable ?? "fallback_to_default")) onUnavailable = wanted;
  }
  const routes = Object.entries(set).map(([seat, value]) => `${seat}=${value}`);
  if (routes.length === 0 && unset.length === 0 && onUnavailable === null) return { error: "nothing to save: every step and the setting are as Loomwright has them" };
  const starts: RoutingStart[] = [
    ...packWords(unset).map((w) => ({ action: UNSET_SEATS_ACTION, input: { seats: w } })),
    ...(onUnavailable === null ? [] : [{ action: SET_ON_UNAVAILABLE_ACTION, input: { mode: onUnavailable } }]),
    ...packWords(routes).map((w) => ({ action: SET_SEATS_ACTION, input: { routes: w } })),
  ];
  return { set, unset, onUnavailable, starts };
}

/**
 * Which parts of a Save the fresh report shows done: each set seat's cell equals what was asked, each unset seat has no
 * cell, and the mode is the one asked. Answers the seat ids (and `on_unavailable`) that are not, in plan order. Pure.
 */
export function saveUnconfirmed(plan: SavePlan, after: RoutingStatus): string[] {
  const missing: string[] = [];
  for (const seat of plan.unset) if (cellOf(after, seat) !== null) missing.push(seat);
  if (plan.onUnavailable !== null && (after.on_unavailable ?? "fallback_to_default") !== plan.onUnavailable) missing.push("on_unavailable");
  for (const [seat, value] of Object.entries(plan.set)) if (cellOf(after, seat) !== value) missing.push(seat);
  return missing;
}

/** The owner's Allow or Remove: `{op: "allow" | "remove", provider, seat?}` (a seat: that write step's grant). */
export interface GrantWrite {
  readonly op: "allow" | "remove";
  readonly provider: string;
  readonly seat: string | null;
  readonly start: RoutingStart;
}

/** Checks an Allow or Remove against the current report. Pure. */
export function grantWriteOf(body: unknown, status: RoutingStatus): GrantWrite | { readonly error: string } {
  if (!isObject(body)) return { error: "the body must be a JSON object {op, provider, seat?}" };
  const { op, provider, seat } = body;
  if (op !== "allow" && op !== "remove") return { error: "op must be allow or remove" };
  if (typeof provider !== "string" || !PROVIDER_RE.test(provider)) return { error: "provider must be a provider name" };
  if (provider === "claude") return { error: "Claude is always allowed: it needs no grant" };
  if (seat !== undefined && seat !== null) {
    if (typeof seat !== "string" || !status.seats.some((s) => s.id === seat && s.kind === "write")) return { error: "seat must be a write step this project's Loomwright lists" };
    const write_grant = `${seat}=${provider}`;
    return { op, provider, seat, start: { action: op === "allow" ? GRANT_WRITE_ACTION : REVOKE_WRITE_GRANT_ACTION, input: { write_grant } } };
  }
  return { op, provider, seat: null, start: { action: op === "allow" ? GRANT_ACTION : REVOKE_GRANT_ACTION, input: { provider } } };
}

/** Whether the fresh report shows the Allow or Remove done. Pure. */
export function grantConfirmed(g: GrantWrite, after: RoutingStatus): boolean {
  const has = g.seat === null ? after.grants.includes(g.provider) : (after.write_grants[g.seat] ?? []).includes(g.provider);
  return g.op === "allow" ? has : !has;
}

/** Whether a request is the owner's write of the routing (the API server refuses it to a kernel-started session). */
export function isAiRoutingWrite(method: string | undefined, path: string): boolean {
  return (method === "PUT" && /^\/loomwright\/workspaces\/[^/]+\/ai-routing\/?$/.test(path)) || (method === "POST" && /^\/loomwright\/workspaces\/[^/]+\/ai-routing\/grants\/?$/.test(path));
}
