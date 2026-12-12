// D77: the gateway's owner settings, one inspectable file (invariant 8) under `config/`, which the rail protects from
// every session:
//
//   <dataDir>/config/gateway.json  {"remote": bool, "remote_since_event": N | null, "send_after_minutes": N | null,
//                                   "outcomes": bool, "digest": bool}
//
// - `remote` is Remote mode (owner's ruling 1): while on, every decision goes to every connected channel the moment it
//   is held. Flipped by the owner only: the app or CLI (`POST /gateway/remote`), or `/away` and `/back` from a pinned
//   chat. `remote_since_event` is the newest event id when it was turned on: outcome lines are sent only for events after it.
// - `send_after_minutes` is the timer backstop: off Remote mode, a decision still unanswered this many minutes after it
//   was held goes out. `null` is off, and nothing presets it (invariant 1): Wright may only propose a value.
// - `outcomes` (C11): one line when a run ends, sent in Remote mode only. On by default, by the owner's ruling.
// - `digest` (C11): the Manager's answers as a digest. Off by default; this build has no digest sender, so turning it
//   on is refused rather than stored as a switch that does nothing.
//
// An absent or unreadable file reads as the defaults: Remote mode off, no timer, outcomes on, digest off. With Remote
// mode off and no timer, nothing is ever sent (§7.2). Inbound is never gated by any of this (§6).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../tools/handoff.js";

export const GATEWAY_SETTINGS_FILE = join("config", "gateway.json");

/** The largest accepted timer (one week): a validity bound for the date math, not a default. */
export const MAX_SEND_AFTER_MINUTES = 10_080;

export interface GatewaySettings {
  readonly remote: boolean;
  readonly remote_since_event: number | null;
  readonly send_after_minutes: number | null;
  readonly outcomes: boolean;
  readonly digest: boolean;
}

export const DEFAULT_GATEWAY_SETTINGS: GatewaySettings = Object.freeze({ remote: false, remote_since_event: null, send_after_minutes: null, outcomes: true, digest: false });

const isMinutes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_SEND_AFTER_MINUTES;

/** The settings in `dataDir`: each field read on its own, a missing or odd one as its default (a hand edit gone wrong never guesses a timer). */
export function readGatewaySettings(dataDir: string): GatewaySettings {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, GATEWAY_SETTINGS_FILE), "utf8"));
  } catch {
    return DEFAULT_GATEWAY_SETTINGS;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULT_GATEWAY_SETTINGS;
  const r = raw as Record<string, unknown>;
  return {
    remote: r.remote === true,
    remote_since_event: typeof r.remote_since_event === "number" && Number.isSafeInteger(r.remote_since_event) ? r.remote_since_event : null,
    send_after_minutes: isMinutes(r.send_after_minutes) ? r.send_after_minutes : null,
    outcomes: r.outcomes !== false,
    digest: false,
  };
}

export function writeGatewaySettings(dataDir: string, settings: GatewaySettings): void {
  writeFileAtomic(join(dataDir, GATEWAY_SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`);
}

/** The owner's settings write, exactly `{send_after_minutes?, outcomes?, digest?}` (at least one), or why it is refused. */
export function parseSettingsWrite(body: unknown): { readonly ok: true; readonly patch: Partial<Pick<GatewaySettings, "send_after_minutes" | "outcomes">> } | { readonly ok: false; readonly message: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, message: "the body is {send_after_minutes?, outcomes?, digest?}" };
  const keys = Object.keys(body);
  const extra = keys.filter((k) => k !== "send_after_minutes" && k !== "outcomes" && k !== "digest");
  if (extra.length > 0) return { ok: false, message: `unknown field ${JSON.stringify(extra[0])}: the body is {send_after_minutes?, outcomes?, digest?}` };
  if (keys.length === 0) return { ok: false, message: "name at least one of send_after_minutes, outcomes, digest" };
  const b = body as { send_after_minutes?: unknown; outcomes?: unknown; digest?: unknown };
  const patch: { send_after_minutes?: number | null; outcomes?: boolean } = {};
  if ("send_after_minutes" in b) {
    if (b.send_after_minutes !== null && !isMinutes(b.send_after_minutes)) return { ok: false, message: `send_after_minutes is null (off) or a whole number of minutes from 1 to ${MAX_SEND_AFTER_MINUTES}` };
    patch.send_after_minutes = b.send_after_minutes;
  }
  if ("outcomes" in b) {
    if (typeof b.outcomes !== "boolean") return { ok: false, message: "outcomes is true or false" };
    patch.outcomes = b.outcomes;
  }
  if ("digest" in b) {
    if (b.digest !== false) return { ok: false, message: "the digest of the Manager's answers is not built yet: it stays off" };
  }
  return { ok: true, patch };
}
