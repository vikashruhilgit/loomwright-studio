// A cleanup from the disk page (D133, invariant 3), on the kill card's pattern (D70, `../kill.ts`). The owner asks
// (`POST /health/disk/clean` refuses a kernel session, so every card is the owner's own ask); the kernel re-resolves
// the action fresh, refuses one that is no longer offered or whose target is unsafe, and holds ONE approval card
// naming the exact command, what it removes, its size, what it costs and whether it can be undone. Only on the owner's
// one-time yes does the due work act: it re-resolves once more, refuses a set that grew since the card, then runs the
// one fixed command (or the one rename into the Trash). Nothing is ever selected for the owner; every clean is its own card.
//
// State lives in the append-only `events` log:
//   disk_clean_requested  {approval_id, action_id}
//   disk_clean_started    {approval_id, action_id}
//   disk_clean_settled    {approval_id, action_id, outcome, text}
// A started clean whose kernel restarted before it settled is settled `interrupted`, never run again.
import { basename, dirname, join } from "node:path";
import { DISK_CLEAN_CARD_SOURCE, requestApproval } from "../../approvals/store.js";
import { NO_REF, appendEvent } from "../../loop/internal.js";
import { sinceWrite } from "../../store/since-write.js";
import type { Store } from "../../store/store.js";
import type { ExecFn } from "../sample.js";
import { cacheAction, cacheDefs, cacheFolder, downloadsAction, guardTrashTarget, trashName } from "./caches.js";
import { DOCKER_COMMANDS, scanDocker } from "./docker.js";
import { computer } from "../../host/current.js";
import type { DiskFs } from "./fs.js";
import { duMb, findTool } from "./fs.js";
import type { DiskAction } from "./types.js";

export const DISK_CLEAN_REQUESTED = "disk_clean_requested";
export const DISK_CLEAN_STARTED = "disk_clean_started";
export const DISK_CLEAN_SETTLED = "disk_clean_settled";

/** A clean's time limit: a builder prune over a big cache takes minutes. */
export const DISK_CLEAN_TIMEOUT_MS = 15 * 60_000;

export type CleanOutcome = "done" | "failed" | "denied" | "refused" | "changed" | "interrupted";

export type CleanPlan = { readonly kind: "exec"; readonly file: string; readonly args: readonly string[] } | { readonly kind: "trash"; readonly from: string; readonly allowed: string };

export interface CleanContext {
  readonly exec: ExecFn;
  readonly fs: DiskFs;
  readonly home: string;
  readonly tmpdir: string;
  readonly toolDirs: readonly string[];
  /** The `docker` CLI's path, or null. */
  readonly docker: string | null;
  /** Never touched, whatever an action names: Studio's data folder, the work folder, every saved checkout, the plugin cache. */
  readonly protectedRoots: readonly string[];
  /** The Trash folder (`~/.Trash`). */
  readonly trash: string;
  /** The Downloads folder (`~/Downloads`). */
  readonly downloads: string;
  readonly now: () => Date;
}

export type Resolved = { readonly ok: true; readonly action: DiskAction; readonly plan: CleanPlan } | { readonly ok: false; readonly error: "not_offered" | "refused"; readonly message: string };

const ID = /^[a-z0-9.:-]{1,40}(?::[^/\0]{1,255})?$/;

export function isCleanRequest(v: unknown): v is { readonly action: string } {
  return typeof v === "object" && v !== null && typeof (v as { action?: unknown }).action === "string" && ID.test((v as { action: string }).action);
}

/** The pids running each named program (matched as a word in the command line, `/npm` or `npm-cli.js` too), or null when the table can't be read. */
export async function runningUsers(exec: ExecFn, names: readonly string[]): Promise<string[] | null> {
  if (names.length === 0) return [];
  const ps = await exec("/bin/ps", ["-axo", "pid=,args="]);
  const lines = ps.stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return null;
  const found = new Set<string>();
  for (const line of lines) {
    const args = line.trim().replace(/^\d+\s+/, "");
    if (/^\/bin\/ps(\s|$)/.test(args)) continue;
    for (const n of names) if (new RegExp(`(^|[\\s/])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-cli\\.js|\\.js)?(\\s|$)`).test(args)) found.add(n);
  }
  return [...found];
}

/** The action `id` names, read fresh now, with how to run it; or why it can't be. D71's checks run here, so they run at the ask and again before the clean. Never throws. */
export async function resolveAction(id: string, ctx: CleanContext): Promise<Resolved> {
  const resolved = await resolveFresh(id, ctx);
  if (!resolved.ok) return resolved;
  if (!resolved.action.offered) return { ok: false, error: "not_offered", message: resolved.action.check };
  const def = cacheDefs().find((d) => `cache.${d.id}` === id);
  if (def?.users !== undefined) {
    const running = await runningUsers(ctx.exec, def.users);
    if (running === null) return { ok: false, error: "refused", message: "The kernel could not read the process table to check nothing is using it, so it did nothing." };
    if (running.length > 0) return { ok: false, error: "refused", message: `${def.what} is in use: ${running.join(", ")} is running. Close it, then ask again.` };
  }
  return resolved;
}

async function resolveFresh(id: string, ctx: CleanContext): Promise<Resolved> {
  if (Object.hasOwn(DOCKER_COMMANDS, id)) {
    const section = await scanDocker({ exec: ctx.exec, docker: ctx.docker, now: ctx.now });
    if (section.state !== "ok" || ctx.docker === null) return { ok: false, error: "not_offered", message: section.note ?? "Docker isn't answering, so nothing was asked." };
    const action = section.actions.find((a) => a.id === id);
    if (action === undefined) return { ok: false, error: "not_offered", message: "Docker has nothing for this cleanup now: measure again." };
    return { ok: true, action, plan: { kind: "exec", file: ctx.docker, args: DOCKER_COMMANDS[id] ?? [] } };
  }
  if (id.startsWith("cache.")) {
    const def = cacheDefs().find((d) => `cache.${d.id}` === id);
    if (def === undefined || def.clean === null) return { ok: false, error: "not_offered", message: "Studio offers no clean for this folder." };
    const folder = cacheFolder(def, ctx.home, ctx.tmpdir);
    if (def.clean.kind === "trash") {
      const guard = guardTrashTarget(folder, dirname(folder), ctx.protectedRoots, ctx.fs);
      if (!guard.ok) return { ok: false, error: "refused", message: guard.why };
    }
    const action = cacheAction(def, ctx.fs.isDir(folder) ? await duMb(ctx.exec, folder) : null, ctx);
    if (action === null) return { ok: false, error: "not_offered", message: `${def.what}: its folder is gone, is a link, or its tool isn't installed.` };
    if (def.clean.kind === "trash") return { ok: true, action, plan: { kind: "trash", from: folder, allowed: dirname(folder) } };
    const tool = findTool(def.clean.tool, ctx.toolDirs, ctx.fs);
    if (tool === null) return { ok: false, error: "not_offered", message: `${def.what}: its tool isn't installed.` };
    return { ok: true, action, plan: { kind: "exec", file: tool, args: def.clean.args } };
  }
  if (id.startsWith("downloads.trash:")) {
    if (computer() !== "mac") return { ok: false, error: "not_offered", message: "Studio can't move files in Windows' Downloads folder." };
    const name = id.slice("downloads.trash:".length);
    if (name === "" || name.includes("/") || name === "." || name === "..") return { ok: false, error: "refused", message: "That is not an item in Downloads." };
    const path = join(ctx.downloads, name);
    const guard = guardTrashTarget(path, ctx.downloads, ctx.protectedRoots, ctx.fs);
    if (!guard.ok) return { ok: false, error: "refused", message: guard.why };
    const entry = ctx.fs.lstat(path);
    const size = entry === null ? null : entry.isDir ? await duMb(ctx.exec, path) : Math.round(entry.size / 1024 ** 2);
    return { ok: true, action: downloadsAction(path, size), plan: { kind: "trash", from: path, allowed: ctx.downloads } };
  }
  return { ok: false, error: "not_offered", message: `Studio has no cleanup named ${id}.` };
}

const mbWords = (mb: number | null): string => (mb === null ? "unknown" : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

/** The card's text: the exact command, what it removes, its size, its cost and whether it can be undone. */
export function cleanCardDisplay(a: DiskAction): string {
  const removes = a.removes.length === 0 ? [] : ["Removes:", ...a.removes.slice(0, 40).map((r) => `  - ${r}`), ...(a.removes.length > 40 ? [`  … and ${a.removes.length - 40} more`] : [])];
  return [
    `Cleanup: ${a.title}`,
    `Command: ${a.command}`,
    `Frees: about ${mbWords(a.frees_mb)}`,
    ...removes,
    `Costs: ${a.costs}`,
    `Safety: ${a.safety}`,
    `Undo: ${a.undo}`,
    `No-loss check (D71): ${a.check}`,
    "How: on your yes the kernel checks the cleanup again, refuses it if anything new would be removed, then runs this one command.",
  ].join("\n");
}

interface CardRow {
  readonly id: number;
  readonly status: string;
  readonly decision: string | null;
  readonly payload_json: string;
}

const cardSql = `SELECT id, status, decision, payload_json FROM approvals WHERE requesting_session IS NULL AND json_extract(payload_json, '$.source') = ?`;

function eventFor(store: Store, kind: string, approvalId: number): { at: string; payload: Record<string, unknown> } | undefined {
  const row = store.prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1").get(kind, approvalId);
  return row === undefined ? undefined : { at: row.at, payload: JSON.parse(row.payload_json) as Record<string, unknown> };
}

/** The decided clean cards not yet settled, oldest first: usually none, so a caller asks before it looks for the tools. */
export function dueCards(store: Store): readonly CardRow[] {
  return sinceWrite(store, "disk-clean-due", () =>
    store.prepare<[string], CardRow>(`${cardSql} AND status != 'pending' ORDER BY id`).all(DISK_CLEAN_CARD_SOURCE).filter((card) => eventFor(store, DISK_CLEAN_SETTLED, card.id) === undefined),
  );
}

export type CleanRequestAnswer = { readonly ok: true; readonly approval_id: number; readonly deduped: boolean } | { readonly ok: false; readonly error: "not_offered" | "refused"; readonly message: string };

/** The owner's ask: one card per action; an open card for the same action is answered, not doubled. */
export async function requestClean(store: Store, actionId: string, ctx: CleanContext): Promise<CleanRequestAnswer> {
  const open = store
    .prepare<[string], CardRow>(`${cardSql} AND (status = 'pending' OR (status = 'approved' AND decision = 'once')) ORDER BY id DESC`)
    .all(DISK_CLEAN_CARD_SOURCE)
    .find((r) => (JSON.parse(r.payload_json) as { action_id?: unknown }).action_id === actionId && (r.status === "pending" || eventFor(store, DISK_CLEAN_SETTLED, r.id) === undefined));
  if (open !== undefined) return { ok: true, approval_id: open.id, deduped: true };
  const resolved = await resolveAction(actionId, ctx);
  if (!resolved.ok) return resolved;
  const a = resolved.action;
  const at = ctx.now();
  const row = store.transaction(() => {
    const r = requestApproval(
      store,
      {
        agent: "wright",
        sessionId: null,
        action: a.title.slice(0, 200),
        payload: { source: DISK_CLEAN_CARD_SOURCE, action_id: a.id, title: a.title, command: a.command, frees_mb: a.frees_mb, removes: a.removes, costs: a.costs, safety: a.safety, undo: a.undo, check: a.check },
        source: "tool",
        display: cleanCardDisplay(a),
      },
      at,
    );
    appendEvent(store, DISK_CLEAN_REQUESTED, NO_REF, { approval_id: r.id, action_id: a.id }, at.toISOString());
    return r;
  });
  return { ok: true, approval_id: row.id, deduped: false };
}

/** The last lines of a command's output, for the settle record and the page. */
function tail(text: string): string {
  const t = text.trim();
  return t.length <= 1_500 ? t : `…${t.slice(-1_500)}`;
}

/**
 * Moves each decided clean card one step on. A running clean is not awaited: the kernel's loop goes on and the
 * command's end settles it. `running` is the process's own memory of what it started.
 */
export class DiskCleaner {
  readonly #running = new Map<number, Promise<void>>();

  /** Resolves once every clean this cleaner started has settled (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.#running.values()]);
  }

  async settle(store: Store, ctx: CleanContext): Promise<{ approval_id: number; action_id: string; outcome: CleanOutcome | "started" }[]> {
    const out: { approval_id: number; action_id: string; outcome: CleanOutcome | "started" }[] = [];
    for (const card of dueCards(store)) {
      if (this.#running.has(card.id)) continue;
      const payload = JSON.parse(card.payload_json) as { action_id?: unknown; removes?: unknown };
      const actionId = typeof payload.action_id === "string" ? payload.action_id : "";
      const settle = (outcome: CleanOutcome, text: string): void => {
        appendEvent(store, DISK_CLEAN_SETTLED, NO_REF, { approval_id: card.id, action_id: actionId, outcome, text }, ctx.now().toISOString());
        out.push({ approval_id: card.id, action_id: actionId, outcome });
      };
      if (card.status !== "approved" || card.decision !== "once") {
        settle("denied", card.status === "approved" ? "Only a one-time yes runs a cleanup: nothing was removed." : "You did not approve it: nothing was removed.");
        continue;
      }
      if (eventFor(store, DISK_CLEAN_STARTED, card.id) !== undefined) {
        settle("interrupted", "The kernel restarted while this cleanup ran; it may have finished. It is never run again: measure again to see what is left.");
        continue;
      }
      const resolved = await resolveAction(actionId, ctx);
      if (!resolved.ok) {
        settle("refused", `Checked again before running: ${resolved.message} Nothing was removed.`);
        continue;
      }
      const onCard = new Set(Array.isArray(payload.removes) ? payload.removes.filter((r): r is string => typeof r === "string") : []);
      const added = resolved.action.removes.filter((r) => !onCard.has(r));
      if (added.length > 0) {
        settle("changed", `Since the card, this cleanup would also remove ${added.slice(0, 5).join(", ")}${added.length > 5 ? ` and ${added.length - 5} more` : ""}. Nothing was removed: ask again to see the new list.`);
        continue;
      }
      appendEvent(store, DISK_CLEAN_STARTED, NO_REF, { approval_id: card.id, action_id: actionId }, ctx.now().toISOString());
      out.push({ approval_id: card.id, action_id: actionId, outcome: "started" });
      const plan = resolved.plan;
      if (plan.kind === "trash") {
        const guard = guardTrashTarget(plan.from, plan.allowed, ctx.protectedRoots, ctx.fs);
        if (!guard.ok) {
          settle("refused", `${guard.why} Nothing was moved.`);
          continue;
        }
        try {
          const to = trashName(ctx.trash, basename(guard.path), ctx.now().toISOString().replace(/[:.]/g, "-"), ctx.fs);
          ctx.fs.rename(guard.path, to);
          settle("done", `Moved ${guard.path} to the Trash (${to}).`);
        } catch (e) {
          settle("failed", `The move to the Trash failed (${e instanceof Error ? e.message : String(e)}); nothing was moved.`);
        }
        continue;
      }
      const run = ctx
        .exec(plan.file, plan.args, { timeoutMs: DISK_CLEAN_TIMEOUT_MS, env: { PATH: [dirname(plan.file), ...ctx.toolDirs].join(":") } })
        .then((r) => {
          if (r.ok) settle("done", tail(r.stdout) || "It finished and printed nothing.");
          else settle("failed", `It failed: ${tail(r.message)}${r.stdout.trim() === "" ? "" : `\n${tail(r.stdout)}`}`);
        })
        .catch((e: unknown) => settle("failed", `It failed: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => this.#running.delete(card.id));
      this.#running.set(card.id, run);
    }
    return out;
  }
}

/** The latest clean cards and how each ended, newest first, for the page. */
export interface CleanRecord {
  readonly approval_id: number;
  readonly action_id: string;
  readonly title: string;
  readonly status: string;
  readonly outcome: CleanOutcome | null;
  readonly text: string | null;
}

export function recentCleans(store: Store, limit = 20): CleanRecord[] {
  return store
    .prepare<[string, number], CardRow>(`${cardSql} ORDER BY id DESC LIMIT ?`)
    .all(DISK_CLEAN_CARD_SOURCE, limit)
    .map((card) => {
      const p = JSON.parse(card.payload_json) as { action_id?: unknown; title?: unknown };
      const settled = eventFor(store, DISK_CLEAN_SETTLED, card.id);
      const started = settled === undefined ? eventFor(store, DISK_CLEAN_STARTED, card.id) : undefined;
      return {
        approval_id: card.id,
        action_id: typeof p.action_id === "string" ? p.action_id : "",
        title: typeof p.title === "string" ? p.title : "",
        status: card.status,
        outcome: settled === undefined ? null : (settled.payload.outcome as CleanOutcome),
        text: settled !== undefined ? (settled.payload.text as string) : started !== undefined ? "Running now." : null,
      };
    });
}
