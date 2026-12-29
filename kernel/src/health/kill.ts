// Killing a leftover process from System health (D70, invariant 3). The owner asks (`POST /health/kill` refuses a
// kernel session, so a card it raises is always the owner's own ask); the kernel holds one approval card
// naming the pid, the command (cut at 200 characters), the owner, the age, %CPU and RSS, and what is lost; only on the
// owner's `once` does the kernel act, and before it signals it re-checks the pid's start time and command hash and that
// the process is still a leftover (a saved checkout's, worktree's or lane's, with no live session on its parent chain).
// Then TERM, then KILL after `KILL_GRACE_MS` if the same process is still there. Nothing else is ever offered: a Studio
// session is stopped from its session, a lane through Loomwright, the owner's own apps are report-only.
//
// State lives in the append-only `events` log, never in memory, so a kernel restart mid-kill loses at most one step:
//   health_kill_requested  {approval_id, pid, started_at, cmd_hash}
//   health_kill_signalled  {approval_id, pid, signal: "SIGTERM"}
//   health_kill_settled    {approval_id, pid, outcome, text}
// `settleKills` runs each loop tick (the console's health part's due work) and moves each decided card one step on.
import { HEALTH_KILL_CARD_SOURCE, requestApproval } from "../approvals/store.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { sinceWrite } from "../store/since-write.js";
import type { Store } from "../store/store.js";
import { attributeProcesses, commandHash } from "./attribute.js";
import type { PsRow } from "./parse.js";
import { parseLsofCwd } from "./parse.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import { lsofPath, readProcessTable } from "./sample.js";
import type { ProcessReading } from "./types.js";
import { signalWork } from "../sessions/work-user.js";

/** How long after TERM the kernel sends KILL to the same process. */
export const KILL_GRACE_MS = 5_000;

export const HEALTH_KILL_REQUESTED = "health_kill_requested";
export const HEALTH_KILL_SIGNALLED = "health_kill_signalled";
export const HEALTH_KILL_SETTLED = "health_kill_settled";

/** What the card says is lost. */
export const KILL_LOSES = "Whatever the process is doing stops, and anything it holds unsaved is lost. Nothing else is touched.";

export type KillOutcome = "terminated" | "killed" | "gone" | "changed" | "not_offered" | "denied" | "signal_failed";

export interface KillSignaller {
  /** `process.kill(pid, signal)`: true when sent, false when no such process (ESRCH) or not permitted. */
  signal(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean;
}

export const REAL_SIGNALLER: KillSignaller = {
  signal(pid, signal) {
    try {
      signalWork(pid, signal);
      return true;
    } catch {
      return false;
    }
  },
};

/** The identity a kill is bound to: the pid, its start time and its command's hash. */
export interface KillTarget {
  readonly pid: number;
  readonly started_at: string;
  readonly cmd_hash: string;
}

export function isKillTarget(v: unknown): v is KillTarget {
  if (typeof v !== "object" || v === null) return false;
  const t = v as Record<string, unknown>;
  return typeof t.pid === "number" && Number.isInteger(t.pid) && t.pid > 1 && typeof t.started_at === "string" && t.started_at.length <= 40 && typeof t.cmd_hash === "string" && /^[0-9a-f]{16}$/.test(t.cmd_hash);
}

/** The process `target` names, read fresh now, with its owner and offer; or why it can't be. */
export async function recheck(target: KillTarget, ctx: HealthContext, deps: HealthDeps): Promise<{ readonly ok: true; readonly process: ProcessReading } | { readonly ok: false; readonly outcome: "gone" | "changed" | "not_offered"; readonly text: string }> {
  const { table } = await readProcessTable(deps);
  if (table.length === 0) return { ok: false, outcome: "changed", text: "The kernel could not read the process table, so it did not signal anything." };
  const row: PsRow | undefined = table.find((r) => r.pid === target.pid);
  if (row === undefined) return { ok: false, outcome: "gone", text: `Process ${target.pid} is no longer running.` };
  if (new Date(row.startedAtMs).toISOString() !== target.started_at || commandHash(row.args) !== target.cmd_hash) {
    return { ok: false, outcome: "changed", text: `Process ${target.pid} is not the one on the card: its start time or command changed, so the pid was reused. Nothing was signalled.` };
  }
  const lsof = await deps.exec(lsofPath(deps.fileExists), ["-a", "-d", "cwd", "-Fn", "-p", String(target.pid)]);
  const [process] = attributeProcesses({ table, pids: [target.pid], cwds: parseLsofCwd(lsof.stdout), checkouts: ctx.checkouts, sessions: ctx.sessions, nowMs: deps.now().getTime(), ...(ctx.studio === undefined ? {} : { studio: ctx.studio }) });
  if (process === undefined) return { ok: false, outcome: "gone", text: `Process ${target.pid} is no longer running.` };
  if (!process.kill.offered) return { ok: false, outcome: "not_offered", text: `Process ${target.pid} is no longer a leftover: ${process.kill.why}` };
  return { ok: true, process };
}

function ownerWords(p: ProcessReading): string {
  const o = p.owner;
  if (o.kind === "lane") return `lane ${o.lane} of run ${o.run_id}, in ${o.checkout}`;
  if (o.kind === "checkout") return o.worktree === null ? `checkout ${o.checkout}` : `worktree ${o.worktree} of ${o.checkout}`;
  return o.kind;
}

function ageWords(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86_400) return `${Math.round(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} d ${Math.round((s % 86_400) / 3600)} h`;
}

/** The card's text: every field D70 names. */
export function killCardDisplay(p: ProcessReading): string {
  return [
    `PID: ${p.pid}`,
    `Command: ${p.command}`,
    `Owner: ${ownerWords(p)} (no live session on its parent chain)`,
    `Working directory: ${p.cwd ?? "unknown"}`,
    `Age: ${ageWords(p.age_s)} (started ${p.started_at})`,
    `CPU: ${p.cpu_pct.toFixed(1)}%  Memory: ${p.rss_mb} MB`,
    `What is lost: ${KILL_LOSES}`,
    `How: the kernel re-checks this pid's start time and command before it signals, then sends TERM, and KILL after ${KILL_GRACE_MS / 1000} s if it is still running.`,
  ].join("\n");
}

const cardSql = `SELECT id, status, decision, payload_json FROM approvals WHERE requesting_session IS NULL AND json_extract(payload_json, '$.source') = ?`;

interface CardRow {
  readonly id: number;
  readonly status: string;
  readonly decision: string | null;
  readonly payload_json: string;
}

export type KillRequestAnswer =
  | { readonly ok: true; readonly approval_id: number; readonly deduped: boolean }
  | { readonly ok: false; readonly error: "gone" | "changed" | "not_offered"; readonly message: string };

/**
 * The owner's ask: one card for a leftover that re-checks as one now. A card for the same process that is still open
 * (pending, or approved once and not yet settled by `settleKills`) is answered, not doubled: the page can be reopened
 * between the owner's yes and the next tick, and a second card would only send a redundant TERM.
 */
export async function requestKill(store: Store, target: KillTarget, ctx: HealthContext, deps: HealthDeps): Promise<KillRequestAnswer> {
  const open = store
    .prepare<[string], CardRow>(`${cardSql} AND (status = 'pending' OR (status = 'approved' AND decision = 'once')) ORDER BY id DESC`)
    .all(HEALTH_KILL_CARD_SOURCE)
    .find((r) => {
      const p = JSON.parse(r.payload_json) as Partial<KillTarget>;
      return p.pid === target.pid && p.started_at === target.started_at && (r.status === "pending" || eventFor(store, HEALTH_KILL_SETTLED, r.id) === undefined);
    });
  if (open !== undefined) return { ok: true, approval_id: open.id, deduped: true };
  const checked = await recheck(target, ctx, deps);
  if (!checked.ok) return { ok: false, error: checked.outcome, message: checked.text };
  const p = checked.process;
  const program = p.command.split(/\s+/)[0]?.split("/").pop() ?? "process";
  const at = deps.now();
  const row = store.transaction(() => {
    const r = requestApproval(
      store,
      {
        agent: "wright",
        sessionId: null,
        action: `Kill leftover process ${p.pid} (${program})`.slice(0, 200),
        payload: { source: HEALTH_KILL_CARD_SOURCE, pid: p.pid, started_at: p.started_at, cmd_hash: p.cmd_hash, command: p.command, cwd: p.cwd, owner: p.owner, age_s: p.age_s, cpu_pct: p.cpu_pct, rss_mb: p.rss_mb, loses: KILL_LOSES },
        source: "tool",
        display: killCardDisplay(p),
      },
      at,
    );
    appendEvent(store, HEALTH_KILL_REQUESTED, NO_REF, { approval_id: r.id, pid: p.pid, started_at: p.started_at, cmd_hash: p.cmd_hash }, at.toISOString());
    return r;
  });
  return { ok: true, approval_id: row.id, deduped: false };
}

function eventFor(store: Store, kind: string, approvalId: number): { at: string; payload: Record<string, unknown> } | undefined {
  const row = store.prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ? ORDER BY id DESC LIMIT 1").get(kind, approvalId);
  return row === undefined ? undefined : { at: row.at, payload: JSON.parse(row.payload_json) as Record<string, unknown> };
}

export interface SettleDeps extends HealthDeps {
  readonly signaller: KillSignaller;
}

/** One step for each decided kill card not yet settled. Returns the settlements written (for tests). */
export async function settleKills(store: Store, ctx: () => HealthContext, deps: SettleDeps): Promise<{ approval_id: number; outcome: KillOutcome }[]> {
  const out: { approval_id: number; outcome: KillOutcome }[] = [];
  const due: readonly CardRow[] = sinceWrite(store, "health-kill-due", () =>
    store.prepare<[string], CardRow>(`${cardSql} AND status != 'pending' ORDER BY id`).all(HEALTH_KILL_CARD_SOURCE).filter((card) => eventFor(store, HEALTH_KILL_SETTLED, card.id) === undefined),
  );
  for (const card of due) {
    const payload = JSON.parse(card.payload_json) as unknown;
    const settle = (outcome: KillOutcome, text: string): void => {
      appendEvent(store, HEALTH_KILL_SETTLED, NO_REF, { approval_id: card.id, pid: isKillTarget(payload) ? payload.pid : null, outcome, text }, deps.now().toISOString());
      out.push({ approval_id: card.id, outcome });
    };
    if (!isKillTarget(payload)) {
      settle("changed", "The card's process identity is not readable, so nothing was signalled.");
      continue;
    }
    if (card.status !== "approved" || card.decision !== "once") {
      settle("denied", card.status === "approved" ? `Only a one-time yes kills a process: process ${payload.pid} was left alone.` : `You did not approve it: process ${payload.pid} was left alone.`);
      continue;
    }
    const signalled = eventFor(store, HEALTH_KILL_SIGNALLED, card.id);
    if (signalled === undefined) {
      const checked = await recheck(payload, ctx(), deps);
      if (!checked.ok) {
        settle(checked.outcome, checked.text);
        continue;
      }
      if (!deps.signaller.signal(payload.pid, "SIGTERM")) {
        settle("signal_failed", `The kernel could not signal process ${payload.pid} (it may have just exited, or belong to another user).`);
        continue;
      }
      appendEvent(store, HEALTH_KILL_SIGNALLED, NO_REF, { approval_id: card.id, pid: payload.pid, signal: "SIGTERM" }, deps.now().toISOString());
      continue;
    }
    // TERM was sent: is the same process still there?
    const { table } = await readProcessTable(deps);
    const row = table.find((r) => r.pid === payload.pid);
    const same = row !== undefined && new Date(row.startedAtMs).toISOString() === payload.started_at && commandHash(row.args) === payload.cmd_hash;
    if (!same) {
      settle("terminated", `Process ${payload.pid} ended after TERM.`);
      continue;
    }
    if (deps.now().getTime() - Date.parse(signalled.at) < KILL_GRACE_MS) continue;
    if (!deps.signaller.signal(payload.pid, "SIGKILL")) {
      settle("signal_failed", `Process ${payload.pid} outlived TERM, and the kernel could not send KILL.`);
      continue;
    }
    settle("killed", `Process ${payload.pid} outlived TERM for ${KILL_GRACE_MS / 1000} s, so the kernel sent KILL.`);
  }
  return out;
}

/** The latest kill cards and how each ended, newest first, for the page. */
export interface KillRecord {
  readonly approval_id: number;
  readonly pid: number;
  readonly status: string;
  readonly outcome: KillOutcome | null;
  readonly text: string | null;
}

export function recentKills(store: Store, limit = 20): KillRecord[] {
  return store
    .prepare<[string, number], CardRow>(`${cardSql} ORDER BY id DESC LIMIT ?`)
    .all(HEALTH_KILL_CARD_SOURCE, limit)
    .map((card) => {
      const p = JSON.parse(card.payload_json) as { pid?: unknown };
      const settled = eventFor(store, HEALTH_KILL_SETTLED, card.id);
      const signalled = settled === undefined ? eventFor(store, HEALTH_KILL_SIGNALLED, card.id) : undefined;
      return {
        approval_id: card.id,
        pid: typeof p.pid === "number" ? p.pid : 0,
        status: card.status,
        outcome: settled === undefined ? null : (settled.payload.outcome as KillOutcome),
        text: settled !== undefined ? (settled.payload.text as string) : signalled !== undefined ? "TERM sent; waiting for it to end." : null,
      };
    });
}
