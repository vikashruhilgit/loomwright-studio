// The one write path of an agent's settings file after it exists (`replaceTogether`: `set`, the D115
// workspace add and the owner's Edit), and what a Disconnect does with it (D205): `clearConnectorGrants` removes one
// service's ticks from every agent.
//
// Loaded by the `studio` CLI through the integrations routes: only `node:*`, the registry, the settings reader, the
// event helper and types; never the Agent SDK, the session manager or `kernel.ts`.
import { numberSaved } from "../budget/token-limits.js";
import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MAX_SETTINGS_BYTES } from "../brain/settings.js";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { ConnectorKind } from "../integrations/types.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import type { AgentAuditKind } from "./charter-files.js";
import { listAgents } from "./registry.js";
import { WRIGHT_ID, agentSettingsPath, dropMailboxGrant, mergeConnectorsGrant, parseConnectorsGrant } from "./settings.js";
import type { ConnectorsGrantChange } from "./settings.js";

type Body = Record<string, unknown>;

function refusal(status: number, error: string, message: string, extra: Body = {}): ContributedRouteResponse {
  return { status, body: { error, ...extra, message } };
}

/** A file changed between the read and the rename: nothing is written. */
export class ConcurrentEditError extends Error {}

export interface FileWrite {
  readonly file: string;
  /** Its bytes when read. */
  readonly was: Buffer | null;
  readonly text: string;
}

function bytesNow(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Replace `writes` in order, together with `record`'s rows: all of it or none. Every file in `unchanged` must still hold
 * the bytes it was read with, or `ConcurrentEditError` is thrown and nothing is written. The one write path of an
 * agent's settings file after it exists: `replaceSettingsFile` below, and the owner's Edit (`edit.ts`), which writes
 * `role.md` and the member's row with it.
 */
export function replaceTogether(store: Store, unchanged: readonly Omit<FileWrite, "text">[], writes: readonly FileWrite[], record: () => void): void {
  // A temporary sibling, then a rename over the file (atomic on one file system): a reader
  // sees the old file or the new one, never half of it. The rename runs inside the
  // transaction, just before its COMMIT, but a rename is not part of it: a kill -9 between
  // the two keeps the new file with no event (docs/architecture/crew-agents.md, Honest limits).
  const temps = writes.map((w) => join(dirname(w.file), `.${basename(w.file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`));
  const renamed: FileWrite[] = [];
  try {
    writes.forEach((w, i) => writeFileSync(temps[i] as string, w.text, { flag: "wx", mode: 0o600 }));
    store.transaction(() => {
      // Re-read just before the rename: an owner's hand edit since the first read wins.
      for (const u of unchanged) {
        const now = bytesNow(u.file);
        if (now === null || u.was === null ? now !== u.was : !now.equals(u.was)) throw new ConcurrentEditError();
      }
      record();
      writes.forEach((w, i) => {
        renameSync(temps[i] as string, w.file);
        renamed.push(w);
      });
    });
  } catch (err) {
    // A later rename or the commit failed: the files already replaced go back to what they were, as the rows do.
    for (const w of renamed) if (w.was !== null) writeFileSync(w.file, w.was, { mode: 0o600 });
    for (const t of temps) {
      try {
        unlinkSync(t);
      } catch {
        // Already renamed or gone.
      }
    }
    throw err;
  }
}

/**
 * Write `next` over settings file `file`, whose bytes were `base` when read, and record `agent_settings_set` with
 * `payload`; the refusal, or undefined once written. For `set`, the D115 workspace add and a disconnect's clear.
 */
export function replaceSettingsFile(req: Pick<ContributedRouteRequest, "store" | "now">, file: string, base: Buffer, next: Body, payload: Body): ContributedRouteResponse | undefined {
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_SETTINGS_BYTES) return refusal(409, "settings_invalid", `${file}: the change would make it over ${MAX_SETTINGS_BYTES} bytes`, { file, field: "the file" });
  try {
    replaceTogether(req.store, [{ file, was: base }], [{ file, was: base, text }], () => {
      if (payload.field === "limits.tokens_per_day") numberSaved(req.store, { scope: "agent", key: String(payload.id) }, payload.old as number | null, payload.new as number | null, req.now().toISOString());
      appendEvent(req.store, "agent_settings_set" satisfies AgentAuditKind, NO_REF, payload, req.now().toISOString());
    });
  } catch (err) {
    if (err instanceof ConcurrentEditError) return refusal(409, "settings_changed", `${file} changed while it was being set; nothing was written; try again`, { file });
    throw err;
  }
  return undefined;
}

/** What a Disconnect did to the grants of its kind: the agents whose tick was removed, and those whose file could not be changed. */
export interface ClearedGrants {
  readonly cleared: readonly string[];
  readonly not_cleared: readonly string[];
}

/** Which Gmail a Disconnect is for, when there may be others (`dropMailboxGrant`). */
export interface ClearedMailbox {
  readonly isFirst: boolean;
  /** The addresses of the other connected Gmail accounts, the first one's among them as `first`. */
  readonly others: readonly string[];
  readonly first?: string;
}

/** One agent's clear: `none` when its file is absent or holds no grant of `kind`. */
function clearOne(req: Pick<ContributedRouteRequest, "store" | "now">, id: string, kind: ConnectorKind, mailbox?: ClearedMailbox): "cleared" | "none" | "failed" {
  const file = agentSettingsPath(req.store.dataDir, id);
  try {
    if (statSync(file).size > MAX_SETTINGS_BYTES) return "failed";
    const base = readFileSync(file);
    const json = JSON.parse(base.toString("utf8")) as unknown;
    if (typeof json !== "object" || json === null || Array.isArray(json)) return "failed";
    const old = (json as Body).connectors ?? null;
    if (old === null || (Array.isArray(old) && old.length === 0)) return "none";
    const read = parseConnectorsGrant(old);
    if (!read.ok) return "failed";
    if (!read.grant.connectors.includes(kind)) return "none";
    const change: ConnectorsGrantChange = kind === "github" ? { kind, level: null } : { kind, tools: null };
    const left = mailbox === undefined ? mergeConnectorsGrant(old, change) : dropMailboxGrant(old, mailbox.isFirst, mailbox.others, mailbox.first);
    if (left === old) return "none";
    const next: Body = { ...(json as Body) };
    if (left === null) delete next.connectors;
    else next.connectors = left;
    return replaceSettingsFile(req, file, base, next, { id, field: "connectors", old, new: left, by: "owner", reason: "disconnected" }) === undefined ? "cleared" : "failed";
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? "none" : "failed";
  }
}

/**
 * D205: remove `kind`'s grant from Wright and every crew member (off and archived ones too), so connecting that service
 * again starts with nobody ticked. Other kinds' grants stay. One `agent_settings_set` event per changed agent. A file
 * that can't be read or changed is left as it is and named in `not_cleared`, never rewritten. Never throws for a file.
 * With `mailbox` (D226), only that Gmail's ticks go.
 */
export function clearConnectorGrants(req: Pick<ContributedRouteRequest, "store" | "now">, kind: ConnectorKind, mailbox?: ClearedMailbox): ClearedGrants {
  const cleared: string[] = [];
  const notCleared: string[] = [];
  for (const id of [WRIGHT_ID, ...listAgents(req.store, { archived: "include" }).map((row) => row.id)]) {
    const outcome = clearOne(req, id, kind, mailbox);
    if (outcome === "cleared") cleared.push(id);
    else if (outcome === "failed") notCleared.push(id);
  }
  return { cleared, not_cleared: notCleared };
}
