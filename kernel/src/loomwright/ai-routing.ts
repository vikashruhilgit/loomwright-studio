// D147: a project's AI routing, as Loomwright answers it. Loomwright decides which AI runs each pipeline seat
// (`resolve-routing.sh`, Claude by default) and which providers this repo has granted (the user-scope egress file);
// Studio adds no seat, provider, default or rule of its own (invariant 1). It reads the picture only through the
// cockpit report `routing-status` (`setup-routing.sh status --json`, loomwright#1241), as the active install declares
// it, and never reads `.supervisor/config.json` or the egress file itself.
//
// Gated on what the active install answers, not on a version number: the tab shows the routing only when the resolved
// cockpit declares the report and its last good body was read from the active install's own version (a body cached
// from another install is not trusted to say what this one does). Otherwise the answer is `absent` with one reason in
// the owner's words, or `reading` while a fresh read runs.
//
// Pure: the route (`../console/loomwright.ts`) does the read. Everything in the body is data (invariant 3): every
// string is clipped and stripped of control characters, ids and provider names are checked against Loomwright's own
// name rules, and a malformed seat row is dropped rather than guessed at. No secret is in the body (names only).
import type { CockpitActionDef } from "./actions.js";
import { routingWritesOf } from "./ai-routing-write.js";
import type { RoutingWrites } from "./ai-routing-write.js";
import type { ResolvedCockpitContract } from "./cockpit-contract.js";

/** The cockpit report, as Loomwright names it. */
export const ROUTING_REPORT = "routing-status";

const LATER = "Loomwright's AI routing report comes in a release after 18.28.0; update Loomwright to see it here.";

/** One pipeline seat as Loomwright resolves it for this repo. */
export interface RoutingSeat {
  readonly id: string;
  /** `write`: the seat edits code (Loomwright's write seats); `read`: it reads and answers. */
  readonly kind: "read" | "write";
  /** The provider the next run uses, or null: Strict is on and the chosen provider can't run, so the seat stops. */
  readonly provider: string | null;
  readonly model: string | null;
  /** Loomwright's precedence step that won: default | config | route_flag | flag | voter_provider_alias. */
  readonly source: string | null;
  /** Why the seat is not on what was asked for (`provider_not_granted`, `write_not_granted`, …), or null. */
  readonly reason: string | null;
  readonly on_unavailable: string | null;
  /** The repo's own config cell for this seat: one `<provider>[:<model>]`, an ordered list, or null (not set). */
  readonly configured: string | readonly string[] | null;
}

export interface RoutingStatus {
  readonly repo: string | null;
  /** present | absent | no_config | unparseable. */
  readonly routing_state: string;
  /** `routing.on_unavailable` as the repo config sets it, or null (Loomwright's default: fall back to Claude). */
  readonly on_unavailable: string | null;
  /** Providers this repo may send to (user scope). */
  readonly grants: readonly string[];
  /** Per write seat, the providers it may edit with (user scope). */
  readonly write_grants: Readonly<Record<string, readonly string[]>>;
  /** Providers the repo's own config asks for: informational, nothing grants from it. */
  readonly requested: readonly string[];
  readonly seats: readonly RoutingSeat[];
}

export type AiRoutingView =
  | {
      readonly state: "available";
      readonly status: RoutingStatus;
      readonly plugin_version: string;
      /** What this install lets the tab change (D147 step 3): its guarded routing actions, as declared. */
      readonly writes: RoutingWrites;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** What the report row and body say, as the route reads them. */
export interface RoutingReportRead {
  readonly plugin_version: string | null;
  readonly body: unknown;
  readonly running: boolean;
}

const clip = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
  return s === "" ? null : s;
};
/** Loomwright's own name rules: a seat id `[a-z0-9_]+`, a provider `[A-Za-z0-9_-]+`, a model `[A-Za-z0-9._/@+:-]+`. */
/**
 * A seat id: lower-case words. "__proto__" matches the pattern but is never one: the ids key plain objects here and
 * downstream (the write grants, a Save's cells), where that key would set the object's prototype instead of a row.
 */
const SEAT_RE = /^(?!__proto__$)[a-z0-9_]{1,64}$/;
const PROVIDER_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CELL_RE = /^[A-Za-z0-9_-]{1,64}(:[A-Za-z0-9._/@+:-]{1,128})?$/;
const MODEL_RE = /^[A-Za-z0-9._/@+:-]{1,128}$/;
const WORD_RE = /^[a-z_]{1,64}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nameOr = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);
const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && PROVIDER_RE.test(x)))].slice(0, 32) : []);

function cellOf(v: unknown): string | readonly string[] | null {
  if (typeof v === "string") return CELL_RE.test(v) ? v : null;
  if (Array.isArray(v)) {
    const list = v.filter((x): x is string => typeof x === "string" && CELL_RE.test(x)).slice(0, 16);
    return list.length === 0 ? null : Object.freeze(list);
  }
  return null;
}

function seatOf(v: unknown): RoutingSeat | null {
  if (!isObject(v)) return null;
  const id = nameOr(v.id, SEAT_RE);
  if (id === null || (v.kind !== "read" && v.kind !== "write")) return null;
  return {
    id,
    kind: v.kind,
    provider: nameOr(v.provider, PROVIDER_RE),
    model: nameOr(v.model, MODEL_RE),
    source: nameOr(v.source, WORD_RE),
    reason: nameOr(v.reason, WORD_RE),
    on_unavailable: nameOr(v.on_unavailable, WORD_RE),
    configured: cellOf(v.configured),
  };
}

/** The report body as Studio trusts it, or why it can't. Pure. */
export function routingStatusOf(body: unknown): RoutingStatus | { readonly error: string } {
  if (!isObject(body)) return { error: "an answer Studio can't read" };
  if (typeof body.error === "string") return { error: `an error: ${clip(body.error, 200) ?? "unknown"}` };
  if (body.schema_version !== 1) return { error: `schema version ${clip(String(body.schema_version), 20) ?? "none"}, which Studio doesn't know` };
  if (!Array.isArray(body.seats)) return { error: "no seat list" };
  const seen = new Set<string>();
  const seats: RoutingSeat[] = [];
  for (const raw of body.seats.slice(0, 64)) {
    const seat = seatOf(raw);
    if (seat === null || seen.has(seat.id)) continue;
    seen.add(seat.id);
    seats.push(seat);
  }
  const wg: Record<string, readonly string[]> = {};
  if (isObject(body.write_grants)) {
    for (const [k, v] of Object.entries(body.write_grants).slice(0, 16)) {
      if (!SEAT_RE.test(k)) continue;
      const list = names(v);
      if (list.length > 0) wg[k] = Object.freeze(list);
    }
  }
  const routing = isObject(body.routing) ? body.routing : null;
  return {
    repo: clip(body.repo, 200),
    routing_state: nameOr(body.routing_state, WORD_RE) ?? "unknown",
    on_unavailable: routing === null ? null : nameOr(routing.on_unavailable, WORD_RE),
    grants: Object.freeze(names(body.grants)),
    write_grants: Object.freeze(wg),
    requested: Object.freeze(names(body.requested)),
    seats: Object.freeze(seats),
  };
}

/**
 * The tab's state from the resolved cockpit and the report's last read. `null` contract: no install resolves. Pure.
 */
export function aiRoutingView(contract: ResolvedCockpitContract | null, read: RoutingReportRead, actions: readonly CockpitActionDef[] = []): AiRoutingView {
  if (contract === null) return { state: "absent", why: "No active Loomwright install resolves for this project.", plugin_version: null };
  const version = contract.plugin_version;
  const named = `This Loomwright (${clip(version, 40) ?? "unknown version"})`;
  if (!contract.reports.some((r) => r.name === ROUTING_REPORT)) return { state: "absent", why: `${named} doesn't report its AI routing. ${LATER}`, plugin_version: version };
  const current = read.body !== undefined && read.plugin_version === version;
  if (!current) {
    if (read.running) return { state: "reading", plugin_version: version };
    return { state: "absent", why: `${named} hasn't answered its AI routing yet.`, plugin_version: version };
  }
  const status = routingStatusOf(read.body);
  if ("error" in status) return { state: "absent", why: `${named} answered its AI routing with ${status.error}.`, plugin_version: version };
  return { state: "available", status, plugin_version: version, writes: routingWritesOf(actions, version) };
}
