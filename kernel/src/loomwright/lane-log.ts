// The owner's read of a parallel run's lane stream logs, the same logs the lane watch counts usage from
// (`./lane-watch.ts` `laneLogsOf`): a lane's recent progress on the Lanes page, and one lane session's log on the Sessions
// page. Read-only: a bounded read of the log's end, never a write, never a script. Each `claude -p` stream-json line is
// data from Loomwright's session (invariant 3): it becomes one short display line (a session start, the assistant's
// text, a tool call's name and its first argument, a result), and never a tool result's content, so file text and
// command output a lane read stay out of the page.

import { openRunFile } from "../fence/read-plain.js";
import { closeSync, readSync, statSync } from "node:fs";
import type { Store } from "../store/store.js";
import { laneLogsOf } from "./lane-watch.js";
import type { LaneRunRow } from "./lane-watch.js";

/** One display line of a lane stream log. */
export interface LaneLogLine {
  /** `start` a session's `system/init`; `text` the assistant's words; `tool` a tool call; `ok` / `error` a result. */
  readonly kind: "start" | "text" | "tool" | "ok" | "error";
  /** The line's own `timestamp`, when the stream wrote one. */
  readonly at: string | null;
  /** The tool's name for a `tool` line. */
  readonly tool: string | null;
  readonly text: string;
  /** The `claude -p` session the line belongs to. */
  readonly session: string | null;
}

/** The most bytes read from the end of one log. */
export const LANE_LOG_TAIL_BYTES = 512 * 1024;

/** Control characters folded to a space, trimmed, at most `max` characters. */
function oneLine(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max);
}

/** A tool call's first telling argument, as Loomwright's `_lanes_last_actions` picks it. */
function toolArg(input: unknown): string {
  const r = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  for (const key of ["description", "command", "file_path", "pattern", "skill", "url", "prompt"]) {
    const v = oneLine(r[key], 160);
    if (v !== "") return v;
  }
  return "";
}

/**
 * The display lines of stream-json `text` (complete lines), oldest first. `session`: only that session's lines. Lines
 * that are not JSON objects (Loomwright's launch notes) and every other kind (hooks, tool results, rate limits) are
 * skipped. Pure.
 */
export function laneLogLines(text: string, session?: string): LaneLogLine[] {
  const out: LaneLogLine[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.startsWith("{")) continue;
    let m: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
      m = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const sid = typeof m.session_id === "string" && m.session_id !== "" ? m.session_id.slice(0, 80) : null;
    if (session !== undefined && sid !== session) continue;
    const at = typeof m.timestamp === "string" ? m.timestamp.slice(0, 40) : null;
    if (m.type === "system" && m.subtype === "init") {
      out.push({ kind: "start", at, tool: null, text: `session started${typeof m.model === "string" ? ` · ${oneLine(m.model, 60)}` : ""}`, session: sid });
    } else if (m.type === "assistant") {
      const msg = (typeof m.message === "object" && m.message !== null ? m.message : {}) as { content?: unknown };
      if (!Array.isArray(msg.content)) continue;
      for (const c of msg.content as unknown[]) {
        const part = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
        if (part.type === "text") {
          const t = oneLine(part.text, 600);
          if (t !== "") out.push({ kind: "text", at, tool: null, text: t, session: sid });
        } else if (part.type === "tool_use") {
          const name = oneLine(part.name, 60) || "tool";
          out.push({ kind: "tool", at, tool: name, text: toolArg(part.input), session: sid });
        }
      }
    } else if (m.type === "result") {
      const ok = m.subtype === "success" && m.is_error !== true;
      out.push({ kind: ok ? "ok" : "error", at, tool: null, text: `result: ${oneLine(m.subtype, 60) || "unknown"}`, session: sid });
    }
  }
  return out;
}

/** The last `max` bytes of `path`, from its first whole line; `""` when unreadable. */
export function readLogTail(path: string, max: number = LANE_LOG_TAIL_BYTES): string {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const len = Math.min(size, max);
    if (len === 0) return "";
    const buf = Buffer.alloc(len);
    fd = openRunFile(path);
    readSync(fd, buf, 0, len, size - len);
    let text = buf.toString("utf8");
    if (len < size) text = text.slice(text.indexOf("\n") + 1);
    return text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The newest-written stream log of `lane` (the lane's own log, a live phase log or a salvage copy), or `undefined`. */
export function newestLogOf(run: Pick<LaneRunRow, "checkout" | "parent_run_id">, lane: string): string | undefined {
  let best: { path: string; mtime: number } | undefined;
  for (const log of laneLogsOf(run)) {
    if (log.lane !== lane) continue;
    try {
      const mtime = statSync(log.path).mtimeMs;
      if (best === undefined || mtime > best.mtime) best = { path: log.path, mtime };
    } catch {
      // gone since it was listed
    }
  }
  return best?.path;
}

/** The most recent progress lines of `lane` (its newest log's end), oldest first, at most `count`. */
export function laneProgress(run: Pick<LaneRunRow, "checkout" | "parent_run_id">, lane: string, count = 8): LaneLogLine[] {
  const path = newestLogOf(run, lane);
  return path === undefined ? [] : laneLogLines(readLogTail(path)).slice(-count);
}

/** One lane session for the Sessions page, nested under its coordinator. */
export interface LaneSessionRow {
  readonly claude_session: string;
  readonly coordinator_session: number;
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly lane: string;
  /** `lane` (the lane's own `claude -p`) or `phase:<launch-pad|supervisor|drain>`. */
  readonly source: string;
  readonly api_key_source: string | null;
  readonly seen_at: string;
  /** The run's checkout (the route answers the saved workspace's id for it instead). */
  readonly checkout: string;
}

/** The most lane sessions listed. */
export const LANE_SESSIONS_MAX = 200;

/** The lane sessions the lane watch saw (`lane_sessions`), newest first, with their coordinator session. */
export function laneSessionRows(store: Store): LaneSessionRow[] {
  return store
    .prepare<[number], LaneSessionRow>(
      `SELECT s.claude_session, r.coordinator_session, s.lane_run, r.parent_run_id, s.lane, s.source, s.api_key_source, s.seen_at, r.checkout
         FROM lane_sessions s JOIN lane_runs r ON r.id = s.lane_run ORDER BY s.seen_at DESC, s.rowid DESC LIMIT ?`,
    )
    .all(LANE_SESSIONS_MAX);
}

/** A Claude session id as the stream writes it. */
export const isClaudeSessionId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(v);

/**
 * The display lines of lane session `claudeSession` (its log's end, that session's lines only), or why they can't be
 * read. The log is found among the run's stream logs for the session's lane and source: the one log when only one
 * matches, else the newest one holding the session's id near its end.
 */
export function laneSessionLog(
  store: Store,
  claudeSession: string,
): { readonly ok: true; readonly session: LaneSessionRow; readonly lines: LaneLogLine[]; readonly cut: boolean } | { readonly ok: false; readonly error: string; readonly message: string } {
  const session = store
    .prepare<[string], LaneSessionRow>(
      `SELECT s.claude_session, r.coordinator_session, s.lane_run, r.parent_run_id, s.lane, s.source, s.api_key_source, s.seen_at, r.checkout
         FROM lane_sessions s JOIN lane_runs r ON r.id = s.lane_run WHERE s.claude_session = ?`,
    )
    .get(claudeSession);
  if (session === undefined) return { ok: false, error: "not_found", message: `no lane session ${claudeSession}` };
  const run = { checkout: session.checkout, parent_run_id: session.parent_run_id };
  const logs = laneLogsOf(run)
    .filter((l) => l.lane === session.lane && l.source === session.source)
    .map((l) => {
      try {
        return { path: l.path, mtime: statSync(l.path).mtimeMs, size: statSync(l.path).size };
      } catch {
        return undefined;
      }
    })
    .filter((l): l is { path: string; mtime: number; size: number } => l !== undefined)
    .sort((a, b) => b.mtime - a.mtime);
  for (const log of logs) {
    const text = readLogTail(log.path);
    if (logs.length > 1 && !text.includes(`"session_id":"${claudeSession}"`)) continue;
    const lines = laneLogLines(text, claudeSession);
    return { ok: true, session, lines, cut: log.size > LANE_LOG_TAIL_BYTES };
  }
  return { ok: false, error: "log_unreadable", message: `the stream log of ${session.lane} (${session.source}) can't be read now, or no longer holds this session` };
}
