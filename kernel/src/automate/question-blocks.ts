// D100: a run question the project's Manager could not answer because of a block that can clear is offered to it again
// once the block clears.
//
// Live, run automate-2026-12-09-005520 (2026-12-15): after the owner cleared the per-run cap at 16:48:33Z, card #199
// was still pending, but nothing woke the Manager for it: its one wake (`lw-manager-question:199`, 16:08:54Z) was
// spent while the cap refused every answer, and a card asked before the settings' `set_at` wakes nobody (D57's "only
// events after the settings were saved"). The owner answered it at 16:49:18Z. The cap is gone (D100), but the same
// gap holds for every other block a question can meet while it waits: the owner's settings not allowing its kind (auto
// mode off, the kind unticked, a human-only code), the catalog unreadable, or the run unreadable.
//
// Mechanism (invariant 2: the kernel decides, from its own records):
// - A block is recorded as a `run_question_blocked` event `{target, code, message}`:
//   when the kernel refuses the Manager's answer with a block code (`question-routing.ts`), and when the wake sweep
//   finds a question the Manager may not answer under the settings (`run-events.ts`: a card or stop is woken with
//   "leave it to the owner", a lane question is not woken at all).
// - The sweep re-offers a blocked question that is still pending, once the block no longer applies (the settings now
//   let the Manager answer its kind, and its run reads), whenever it was asked: one more wake, with the original wake's
//   `source_ref` plus `#reoffer:<block event id>`, saying what blocked it before.
// - Bounded: a new record only when the question's latest block has another code, or has already been re-offered
//   (#482 review: blocked by A, re-offered, then blocked again by B, or by A again, before an answer: that block is
//   recorded too, so its clearing offers the question once more). While a block stands, however many sweeps or
//   refused answers meet it, nothing more is recorded and nothing woken. So every re-offer follows a block the kernel
//   saw apply and then clear: at most one per change of the question's standing, never one per sweep.
// - The timed hold while the owner is being helped with a card (`owner_help`, `../approvals/help-hold.ts`) is a block:
//   it ends by itself, and the sweep reads no held question before then.
// - Not a block: the owner's own hold on a card (D90, the owner's choice), a shape the kernel never answers
//   (multi-select), a refused citation, or a contradiction with an earlier answer (the Manager's to fix).
// SQL only (no process, no Loomwright), so the brain handler and the sweep may both import it.

import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/index.js";

/** The event a block is recorded as. */
export const BLOCKED_EVENT = "run_question_blocked";

/** The refusal codes that are blocks: each can clear without the question changing (the owner's settings, the catalog, the run file). */
export const BLOCK_CODES: readonly string[] = Object.freeze([
  "answers_nothing",
  "kind_not_allowed",
  "human_only_code",
  "policy_exempt_code",
  "unknown",
  "catalog_unreadable",
  "not_a_gate_code",
  "run_unknown",
  "owner_help",
]);

export const isBlockCode = (code: string): boolean => BLOCK_CODES.includes(code);

/** A question a block is recorded against: a run's question card, a stopped run session, or a lane question (its notified key). */
export type BlockTarget = { readonly card: number } | { readonly stop: number } | { readonly lane_run: number; readonly lane: string; readonly key: string };

/** The target's one-string form, stored on the event (`card:<id>`, `stop:<session>`, `lane:<lane_run>:<lane>:<key>`). Pure. */
export function targetKey(t: BlockTarget): string {
  if ("card" in t) return `card:${t.card}`;
  if ("stop" in t) return `stop:${t.stop}`;
  return `lane:${t.lane_run}:${t.lane}:${t.key}`;
}

export interface Block {
  readonly id: number;
  readonly at: string;
  readonly code: string;
}

/** Whether block `id` has been re-offered: a wake with its `#reoffer:<id>` suffix is queued (pending or delivered). */
function reoffered(store: Store, id: number): boolean {
  return store.prepare<[string], number>("SELECT 1 FROM event_queue WHERE source_ref LIKE ? LIMIT 1").pluck().get(`%#reoffer:${id}`) !== undefined;
}

/** The code of `target`'s latest block, unless it was re-offered since: that block still stands. */
export function standingBlock(store: Store, target: BlockTarget): string | undefined {
  const latest = store
    .prepare<[string, string], { id: number; code: string | null }>(
      "SELECT id, json_extract(payload_json, '$.code') AS code FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.target') = ? ORDER BY id DESC LIMIT 1",
    )
    .get(BLOCKED_EVENT, targetKey(target));
  return latest === undefined || latest.code === null || reoffered(store, latest.id) ? undefined : latest.code;
}

/**
 * Record that `target` is blocked by `code`, unless its latest block has the same code and is not re-offered yet (that
 * block still stands); a code that is not a block records nothing. Returns whether it recorded one.
 */
export function recordBlock(store: Store, target: BlockTarget, code: string, message: string, at: Date): boolean {
  if (!isBlockCode(code) || standingBlock(store, target) === code) return false;
  appendEvent(store, BLOCKED_EVENT, { sessionId: "stop" in target ? target.stop : null, taskId: null }, { target: targetKey(target), code, message: message.slice(0, 500) }, at.toISOString());
  return true;
}

/** Every target's latest block, by target key (one read per sweep). */
export function latestBlocks(store: Store): Map<string, Block> {
  const rows = store
    .prepare<[string], { id: number; at: string; target: string | null; code: string | null }>(
      "SELECT id, at, json_extract(payload_json, '$.target') AS target, json_extract(payload_json, '$.code') AS code FROM events WHERE kind = ? AND json_valid(payload_json) ORDER BY id",
    )
    .all(BLOCKED_EVENT);
  const out = new Map<string, Block>();
  for (const r of rows) if (typeof r.target === "string" && typeof r.code === "string") out.set(r.target, { id: r.id, at: r.at, code: r.code });
  return out;
}

/** The stopped sessions with a block recorded, newest first. */
export function blockedStops(blocks: ReadonlyMap<string, Block>): number[] {
  return [...blocks.keys()].flatMap((k) => (/^stop:([1-9]\d*)$/.exec(k) === null ? [] : [Number(k.slice(5))])).sort((a, b) => b - a);
}

const REOFFER = /#reoffer:[1-9]\d*$/;

/** A re-offer's `source_ref`: the original wake's, plus the block it follows. Pure. */
export const reofferRef = (base: string, block: Block): string => `${base}#reoffer:${block.id}`;

/** A wake `source_ref` with any re-offer suffix taken off, so readers of the original ref read a re-offer the same. Pure. */
export const baseWakeRef = (sourceRef: string): string => sourceRef.replace(REOFFER, "");

/** The re-offer's first line: what blocked the question before, in the kernel's words. Pure. */
export function reofferLine(block: Block): string {
  const why: Record<string, string> = {
    answers_nothing: "the owner allowed no kind for this project",
    kind_not_allowed: "the owner had not allowed its kind",
    human_only_code: "its kind was human-only under the owner's settings",
    policy_exempt_code: "Loomwright lets no policy answer its kind, under the owner's settings",
    unknown: "its kind was not in Loomwright's catalog, under the owner's settings",
    catalog_unreadable: "Loomwright's gate catalog could not be read",
    not_a_gate_code: "its header is not a catalog code, under the owner's settings",
    run_unknown: "which run it belongs to could not be read",
    owner_help: "the owner had asked for help deciding it and was reading that",
  };
  return `Offered again: at ${block.at} the kernel could not let you answer this (${block.code}: ${why[block.code] ?? block.code}). That no longer applies, so it is yours to answer now.`;
}
