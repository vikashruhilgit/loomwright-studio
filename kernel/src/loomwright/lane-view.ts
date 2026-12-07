// lq8 (D60): the owner's view of a parallel run's lanes and the owner's answer to a lane's question, for the Loomwright
// page's Queue tab. Read: each linked run in the workspace's checkout (`lane_runs`), its lanes as Loomwright's
// `lane-status --json` reports them, its pending questions (`lane-status --inbox --json`), the kernel's own count of
// each lane's usage (`lane_usage`), the coordinator's own tokens, the last `lane_stop` and any lane that ran on a key
// instead of the CLI login (D60). Write: `lane-answer` with one of the question's own labels, run with the lane command
// env (the coordinator's own provider's env, no credential for a run on `cli-login`, and its host switch), and one
// `lane_answered` event. Both are owner routes; the API server refuses the
// write to a kernel-started session (`isLaneAnswerWrite`). Everything read from Loomwright is data (invariant 3).

import { resolvedPath } from "../protected-paths.js";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { readSessionLoomwright } from "../sessions/loomwright-path.js";
import { isLaneName, isToolUseId, laneAnswer, laneInbox, laneStatus, lanesRootOf, runScript } from "./lanes.js";
import type { LaneQuestion, LaneRow, ScriptRun } from "./lanes.js";
import { laneUsageOf } from "../automate/lane-usage.js";
import { LANE_STOP_EVENT, nonCliLoginSessions } from "./lane-watch.js";
import type { LaneRunRow } from "./lane-watch.js";
import { isRunId } from "../automate/run-state.js";

/** Whether `method path` is the owner's lane answer: refused to a marked session by the API server. */
export function isLaneAnswerWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && /^\/loomwright\/workspaces\/[^/]+\/lanes\/answer$/.test(path);
}

/** The most linked runs the view lists per workspace (newest first). */
export const LANE_VIEW_RUNS = 5;

/** One lane in the view. */
export interface LaneView {
  readonly lane: string;
  readonly item: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pr: string | null;
  readonly questions: number;
  readonly counted_tokens: number;
  readonly partial: boolean;
}

/** One linked parallel run in the view. */
export interface LaneRunView {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly settled: boolean;
  readonly coordinator_tokens: number;
  readonly lane_tokens: number;
  readonly lanes: readonly LaneView[];
  readonly questions: readonly LaneQuestion[];
  /** Why the lanes or questions could not be read now (`lanes` then holds only the counted ones). */
  readonly read_error: string | null;
  readonly not_cli_login: readonly { readonly lane: string; readonly api_key_source: string | null }[];
  readonly last_stop: { readonly at: string; readonly why: string; readonly lanes: readonly { readonly lane: string; readonly outcome: string; readonly detail: string }[] } | null;
}

/** What the view needs beyond the store. */
export interface LaneViewDeps {
  readonly run?: ScriptRun;
  /** The coordinator session's recorded Loomwright install path (`sessions.loomwright_path`). */
  readonly installOf: (sessionId: number) => string | undefined;
}

/** The linked runs in `checkout`, newest first. */
export function laneRunsIn(store: Store, checkout: string): LaneRunRow[] {
  return store
    .prepare<[string, number], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? ORDER BY id DESC LIMIT ?")
    .all(resolvedPath(checkout), LANE_VIEW_RUNS);
}

/** The coordinator's own counted tokens (its budget rows that are not lane rows). */
function coordinatorTokens(store: Store, session: number): number {
  return (
    store
      .prepare<[number], number>("SELECT COALESCE(SUM(counted_tokens), 0) FROM budget WHERE session_id = ? AND id NOT IN (SELECT budget_id FROM lane_usage WHERE budget_id IS NOT NULL)")
      .pluck()
      .get(session) ?? 0
  );
}

function lastStop(store: Store, laneRun: number): LaneRunView["last_stop"] {
  const row = store
    .prepare<[string, number], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? AND json_extract(payload_json, '$.lane_run') = ? ORDER BY id DESC LIMIT 1")
    .get(LANE_STOP_EVENT, laneRun);
  if (row === undefined) return null;
  try {
    const p = JSON.parse(row.payload_json) as { why?: unknown; lanes?: unknown };
    const lanes = Array.isArray(p.lanes)
      ? p.lanes.map((l) => {
          const o = (l ?? {}) as Record<string, unknown>;
          return { lane: String(o.lane ?? ""), outcome: String(o.outcome ?? ""), detail: String(o.detail ?? "").slice(0, 300) };
        })
      : [];
    return { at: row.at, why: typeof p.why === "string" ? p.why : "", lanes };
  } catch {
    return null;
  }
}

/** The view of every linked parallel run in `checkout` (newest first). Never throws for a Loomwright read. */
export async function workspaceLanes(store: Store, checkout: string, deps: LaneViewDeps): Promise<LaneRunView[]> {
  const run = deps.run ?? runScript;
  const out: LaneRunView[] = [];
  for (const r of laneRunsIn(store, checkout)) {
    const usage = new Map(laneUsageOf(store, r.id).map((u) => [u.lane, u]));
    let rows: LaneRow[] = [];
    let questions: LaneQuestion[] = [];
    let readError: string | null = null;
    const install = deps.installOf(r.coordinator_session);
    if (r.settled_at !== null) {
      // A settled run: its lanes are closed out; the counts are the record.
    } else if (install === undefined) {
      readError = "the coordinator session's Loomwright install is not recorded";
    } else {
      const status = await laneStatus(run, install, r.checkout, r.parent_run_id);
      if (status.ok) rows = status.lanes;
      else readError = status.reason;
      const inbox = await laneInbox(run, install, r.checkout, r.parent_run_id);
      if (inbox.ok) questions = inbox.questions;
      else readError = readError ?? inbox.reason;
    }
    const names = [...new Set([...rows.map((l) => l.lane), ...usage.keys()])].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const lanes: LaneView[] = names.map((name) => {
      const row = rows.find((l) => l.lane === name);
      const u = usage.get(name);
      return {
        lane: name,
        item: row?.item ?? null,
        state: row?.state ?? (r.settled_at !== null ? "closed" : "unknown"),
        reason: row?.reason ?? null,
        pr: row?.pr ?? null,
        questions: questions.filter((q) => q.lane === name).length,
        counted_tokens: u?.counted_tokens ?? 0,
        partial: u?.partial ?? false,
      };
    });
    out.push({
      lane_run: r.id,
      parent_run_id: r.parent_run_id,
      coordinator_session: r.coordinator_session,
      agent: r.agent,
      settled: r.settled_at !== null,
      coordinator_tokens: coordinatorTokens(store, r.coordinator_session),
      lane_tokens: lanes.reduce((n, l) => n + l.counted_tokens, 0),
      lanes,
      questions,
      read_error: readError,
      not_cli_login: nonCliLoginSessions(store, r.id).map((s) => ({ lane: s.lane, api_key_source: s.api_key_source })),
      last_stop: lastStop(store, r.id),
    });
  }
  return out;
}

/** The owner's answer to a lane's question. */
export interface LaneAnswerInput {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  readonly label: string;
}

/** Checks the body's shape. Pure. */
export function laneAnswerInputOf(body: unknown): LaneAnswerInput | { readonly error: string } {
  const b = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  if (!isRunId(b.parent_run_id)) return { error: "parent_run_id, a Loomwright run id" };
  if (!isLaneName(b.lane)) return { error: "lane, L1 to L99" };
  if (!isToolUseId(b.tool_use_id)) return { error: "tool_use_id, the question's id" };
  if (typeof b.label !== "string" || b.label === "" || b.label.length > 200) return { error: "label, one of the question's options" };
  return { parent_run_id: b.parent_run_id, lane: b.lane, tool_use_id: b.tool_use_id, label: b.label };
}

export interface LaneAnswerDeps extends LaneViewDeps {
  /** The lane command env for the coordinator session (`SessionManager.laneCommandEnv`); throws when it cannot be built. */
  readonly envOf: (sessionId: number) => NodeJS.ProcessEnv;
  readonly now: () => Date;
}

/**
 * Answer a lane's pending question with one of its own labels: the run is linked in `checkout`, the lane and question
 * are pending in Loomwright's inbox now, and the label is one of the question's options (Loomwright checks it again).
 * Answers `{ok, line}` (Loomwright's last line) or an error code.
 */
export async function answerLane(
  store: Store,
  checkout: string,
  input: LaneAnswerInput,
  deps: LaneAnswerDeps,
): Promise<{ readonly ok: true; readonly line: string } | { readonly ok: false; readonly error: string; readonly message: string }> {
  const r = store
    .prepare<[string, string], LaneRunRow>("SELECT id, checkout, parent_run_id, coordinator_session, agent, owner_command, settled_at FROM lane_runs WHERE checkout = ? AND parent_run_id = ?")
    .get(resolvedPath(checkout), input.parent_run_id);
  if (r === undefined) return { ok: false, error: "lane_run_unknown", message: `no kernel-started parallel run ${input.parent_run_id} in this workspace` };
  const install = deps.installOf(r.coordinator_session);
  if (install === undefined) return { ok: false, error: "loomwright_unavailable", message: "the coordinator session's Loomwright install is not recorded" };
  const run = deps.run ?? runScript;
  const inbox = await laneInbox(run, install, r.checkout, r.parent_run_id);
  if (!inbox.ok) return { ok: false, error: "lane_inbox_unreadable", message: inbox.reason };
  const q = inbox.questions.find((x) => x.lane === input.lane && x.tool_use_id === input.tool_use_id);
  if (q === undefined) return { ok: false, error: "question_not_pending", message: `${input.lane} has no pending question ${input.tool_use_id}` };
  if (!q.options.includes(input.label)) return { ok: false, error: "invalid_label", message: "the answer must be one of the question's own options" };
  let env: NodeJS.ProcessEnv;
  try {
    env = deps.envOf(r.coordinator_session);
  } catch (err) {
    return { ok: false, error: "lane_env_unavailable", message: err instanceof Error ? err.message.split("\n")[0] ?? "unavailable" : "unavailable" };
  }
  const laneDir = `${lanesRootOf(r.checkout, r.parent_run_id)}/${input.lane}`;
  const answered = await laneAnswer(run, install, r.checkout, laneDir, input.tool_use_id, input.label, r.owner_command, env);
  appendEvent(
    store,
    "lane_answered",
    { sessionId: r.coordinator_session, taskId: null },
    { by: "owner", lane_run: r.id, parent_run_id: r.parent_run_id, lane: input.lane, tool_use_id: input.tool_use_id, label: input.label, ok: answered.ok, line: answered.line },
    deps.now().toISOString(),
  );
  return answered.ok ? { ok: true, line: answered.line } : { ok: false, error: "lane_answer_refused", message: answered.line || "Loomwright's lane-answer did not succeed" };
}

/** The recorded install path of session `id`, read from the store, as the view's `installOf`. */
export function installOfSession(store: Store, id: number): string | undefined {
  const path = store.prepare<[number], string | null>("SELECT loomwright_path FROM sessions WHERE id = ?").pluck().get(id);
  if (typeof path !== "string") return undefined;
  try {
    return readSessionLoomwright(path).installPath;
  } catch {
    return undefined;
  }
}
