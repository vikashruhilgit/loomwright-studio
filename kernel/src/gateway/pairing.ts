// D77 build 3: pairing a channel to the owner (§6). The owner presses Pair on Integrations (an owner act: the route is
// refused to a kernel-started session); the kernel makes a one-time code, 16 random bytes (base64url, 22 characters, a
// valid Telegram deep-link start parameter [T5]), good for `PAIRING_TTL_MS`. The owner sends it to the bot (the
// `https://t.me/<bot>?start=<code>` link does this in one tap), and the first `/start <code>` from a **private chat**
// pins that user and that chat on the channel (`pinChannel`), replacing any earlier pin. The code is then spent.
//
// Everything else stays refused by the core's router: a wrong or spent code, an expired one, the code from a group,
// any message from an account that isn't pinned (dropped and counted, `gateway_inbound_refused`, no text kept).
//
// The pending code lives only in the kernel's memory, never in the store or a file: a restart forgets it, and the owner
// presses Pair again. One pending code per channel; a second Pair replaces the first.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store/store.js";

/** How long a pairing code is good for: 10 minutes (§6). */
export const PAIRING_TTL_MS = 600_000;

/** The shape of a pairing code: what `/start <code>` must carry. */
export const PAIRING_CODE = /^[A-Za-z0-9_-]{22}$/;

/** `/start <code>` as Telegram sends it from a deep link (and as the owner could type it). */
export const START_COMMAND = /^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{22})\s*$/;

interface Pending {
  readonly code: string;
  readonly expiresAt: number;
}

const pendingByStore = new WeakMap<Store, Map<string, Pending>>();

function pendingOf(store: Store): Map<string, Pending> {
  let map = pendingByStore.get(store);
  if (map === undefined) {
    map = new Map();
    pendingByStore.set(store, map);
  }
  return map;
}

/** Start pairing `channel`: a fresh one-time code, replacing any pending one. */
export function startPairing(store: Store, channel: string, now: Date): { readonly code: string; readonly expires_at: string } {
  const code = randomBytes(16).toString("base64url");
  const expiresAt = now.getTime() + PAIRING_TTL_MS;
  pendingOf(store).set(channel, { code, expiresAt });
  return { code, expires_at: new Date(expiresAt).toISOString() };
}

/** Drop any pending code for `channel`. */
export function cancelPairing(store: Store, channel: string): void {
  pendingOf(store).delete(channel);
}

/** When `channel`'s pending code expires (ISO), or `undefined` when none is pending now. */
export function pairingPendingUntil(store: Store, channel: string, now: Date): string | undefined {
  const p = pendingOf(store).get(channel);
  return p === undefined || now.getTime() >= p.expiresAt ? undefined : new Date(p.expiresAt).toISOString();
}

/**
 * Whether `code` is `channel`'s pending code, still good at `now`. A match spends it (single use); a miss leaves it
 * pending (the owner may still send the right one). Compared in constant time.
 */
export function redeemPairing(store: Store, channel: string, code: string, now: Date): boolean {
  const map = pendingOf(store);
  const p = map.get(channel);
  if (p === undefined) return false;
  if (now.getTime() >= p.expiresAt) {
    map.delete(channel);
    return false;
  }
  const a = Buffer.from(code, "utf8");
  const b = Buffer.from(p.code, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  map.delete(channel);
  return true;
}
