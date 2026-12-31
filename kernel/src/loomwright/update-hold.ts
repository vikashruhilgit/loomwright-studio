// D93: the owner's "Update when ready". The Update Loomwright button refuses while anything runs in a saved workspace
// (D62's `updateCheck`), and a long parallel run never reaches that quiet point by itself: the coordinator wake (D63),
// the stuck-lane watchdog (D87), Loomwright's auto-resume scan (D67), the Manager's wakes (D57, D64, D65, D78) and the
// Manager's own answers each start a session again within minutes (live, 2026-12-13: the owner stopped coordinator 549
// at 16:01:48Z, Manager session 550 answered its withdrawn question, and coordinator 551 started at 16:03:14Z). So the
// owner asks Studio, once, to bring the run to a quiet point for the update. Lifecycle, so the deterministic kernel's
// (invariant 2), never a model's:
//
//   1. Hold. While `config/loomwright-update-hold.json` exists, admission refuses (`update_hold`, retried each minute)
//      every session start or resume inside a saved workspace and every Manager wake (`besideRuns`), so the work waits
//      in the queue, durably, instead of starting; and the Loomwright due work runs no coordinator wake, watchdog,
//      auto-resume scan, wave-merge fire, lane-answer delivery, cockpit signal start or Ask-card settle.
//   2. Quiet. Sessions in flight finish their turn. A kernel run session that is only waiting on the owner (a pending
//      question or approval card) or only on its own background work (D68's held input: a coordinator's background
//      `lane-wait`) can be stopped for the hold, one by one, on the owner's click (`stopForHold`). That stop ends the
//      session `stopped` with reason `update_hold`, not `owner_stop`: its lanes are not stopped (lane-watch reads only
//      the owner's Stop and Kill) and no Manager stop wake is queued for it (`automate/run-events.ts`).
//   3. Install. At the first tick where `updateCheck` names no blocker, the hold runs the same update as the button
//      (`startPluginUpdate`, `by: hold`): the same two commands, checks and records.
//   4. Lift. When that update ends (or the owner cancels the hold), the file is removed and every run the hold stopped
//      gets one bare `--resume` queued (the launch's own attribution, `resumeRunOf`; the launch checks single drain
//      again). Everything else the hold kept waiting starts on its own from the queue, and the next Loomwright pass
//      wakes coordinators for any lane event that came meanwhile.
//
// What keeps running, and the hold can't stop: Loomwright's lane processes already running (detached `_lane-run`,
// outside the kernel; the update waits for them, D66's rule), a session mid-turn (until its turn ends), Loomwright's own
// wave watcher (a `nohup` shell `wave-build` armed, which can start a headless coordinator when a wave PR merges), and
// any run started outside Studio. The panel says so.
//
// Owner only: the routes are refused to a kernel-started session (`isPluginUpdateStart`), and `config/` is protected
// from every session, so no session can lift or set the hold.
import { readRunText } from "../fence/read-plain.js";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readActiveRunState } from "../automate/retired-runs.js";
import { AUTOMATE_RUN_KEY, runLaunchOf } from "../automate/run-sessions.js";
import type { RunStateRead } from "../automate/run-state.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import { recordNotification } from "../notifications/record.js";
import { isInsidePath, resolvedPath } from "../protected-paths.js";
import type { AdmissionDecision, AdmissionRequest } from "../sessions/types.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { resumeRunOf } from "./coordinator-wake.js";
import {
  currentUpdateRun,
  defaultInstalledPluginsJsonPath,
  defaultMarketplaceJsonPath,
  readInstalledVersion,
  readMarketplaceVersion,
  resolveClaudeBinary,
  startPluginUpdate,
  updateCheck,
  UPDATE_HOLD_FILE,
} from "./plugin-update.js";
import type { PluginUpdateDeps, UpdateRun } from "./plugin-update.js";

/** The hold, under the data dir. Absent: no hold. Owned by `plugin-update.ts`, whose update start reads it. */
export { UPDATE_HOLD_FILE };
/** The hold's owner-only routes (the API server refuses their writes to a session). */
export const HOLD_ROUTE = "/loomwright/plugin-update/hold";
export const HOLD_STOP_ROUTE = "/loomwright/plugin-update/hold/stop";
export const HOLD_CANCEL_ROUTE = "/loomwright/plugin-update/hold/cancel";
/** How long a held start waits before admission asks again. */
export const HOLD_RETRY_MS = 60_000;
/** The stop reason a hold stop records (`SessionManager.stopSession`'s `reason`). */
export const HOLD_STOP_REASON = "update_hold";
/** The queue ref a lift's resume carries: `<prefix>:<held_at>:<session>`, so a lift queues each resume once. */
export const HOLD_RESUME_REF = "lw-update-hold-resume";
export const HOLD_STARTED_EVENT = "update_hold_started";
export const HOLD_STOP_EVENT = "update_hold_stop";
export const HOLD_INSTALL_EVENT = "update_hold_install";
export const HOLD_ENDED_EVENT = "update_hold_ended";
export const HOLD_NOTIFICATION_SOURCE = "kernel:loomwright_update_hold";

/** A run the hold stopped, resumed when it lifts. */
export interface HoldStopped {
  readonly session: number;
  readonly agent: string;
  readonly checkout: string;
  readonly run_id: string;
  readonly at: string;
}

/** The hold as its file reads. `unreadable`: a file that exists but isn't the hold's shape, which still holds (fail toward the hold); Cancel removes it. */
export interface UpdateHold {
  readonly held_at: string;
  readonly phase: "waiting" | "installing";
  /** The `started_at` of the update the hold started (`installing`), else null. */
  readonly update_started_at: string | null;
  readonly stopped: readonly HoldStopped[];
  /** D317: pressed in the app, so the update it starts may count as the owner's yes for its own files. */
  readonly yes?: true;
  readonly unreadable: boolean;
}

function isObject(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const isStopped = (v: unknown): v is HoldStopped =>
  isObject(v) && Number.isSafeInteger(v.session) && typeof v.agent === "string" && typeof v.checkout === "string" && typeof v.run_id === "string" && typeof v.at === "string";

/** The hold, or null when there is none. */
export function readUpdateHold(dataDir: string): UpdateHold | null {
  let text: string;
  try {
    text = readRunText(join(dataDir, UPDATE_HOLD_FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    return {
      held_at: "",
      phase: "waiting",
      update_started_at: null,
      stopped: [],
      unreadable: true,
    };
  }
  try {
    const v: unknown = JSON.parse(text);
    if (
      isObject(v) &&
      typeof v.held_at === "string" &&
      (v.phase === "waiting" || v.phase === "installing") &&
      (v.update_started_at === null || typeof v.update_started_at === "string") &&
      Array.isArray(v.stopped) &&
      v.stopped.every(isStopped)
    ) {
      return {
        held_at: v.held_at,
        phase: v.phase,
        update_started_at: v.update_started_at,
        stopped: v.stopped as HoldStopped[],
        ...(v.yes === true ? { yes: true as const } : {}),
        unreadable: false,
      };
    }
  } catch {
    // Not JSON: still a hold.
  }
  return {
    held_at: "",
    phase: "waiting",
    update_started_at: null,
    stopped: [],
    unreadable: true,
  };
}

function writeHold(dataDir: string, hold: Omit<UpdateHold, "unreadable">): void {
  writeFileAtomic(join(dataDir, UPDATE_HOLD_FILE), `${JSON.stringify({ held_at: hold.held_at, phase: hold.phase, update_started_at: hold.update_started_at, stopped: hold.stopped, ...(hold.yes === true ? { yes: true } : {}) })}\n`);
}

/** Whether the owner's update hold is on. */
export function isUpdateHeld(dataDir: string): boolean {
  return readUpdateHold(dataDir) !== null;
}

// ---- 1. Admission --------------------------------------------------------------------------------------------------

/**
 * D93: admission's hold check, before the budget. While the hold is on, a Manager wake (`besideRuns`) and any start or
 * resume whose folder is inside a saved workspace are refused `update_hold`, retried after `HOLD_RETRY_MS`: the queue
 * parks the event (no row, no spawn) and it starts once the hold lifts. Everything else (the owner's chat with Wright, a
 * crew member's session elsewhere) is admitted as before. Reads only.
 */
export function updateHoldRefusal(store: Store, request: Pick<AdmissionRequest, "cwd" | "besideRuns">, now: Date): AdmissionDecision | undefined {
  if (!isUpdateHeld(store.dataDir)) return undefined;
  const refuse: AdmissionDecision = {
    admitted: false,
    reason: "update_hold",
    retryAt: new Date(now.getTime() + HOLD_RETRY_MS).toISOString(),
  };
  if (request.besideRuns === true) return refuse;
  const cwd = request.cwd;
  if (cwd === undefined || cwd === "") return undefined;
  const paths = store.prepare<[], string>("SELECT path FROM saved_workspaces").pluck().all();
  const want = resolvedPath(cwd);
  return paths.some((p) => isInsidePath(want, resolvedPath(p))) ? refuse : undefined;
}

// ---- 2. What the hold waits for -------------------------------------------------------------------------------------

/** A live kernel session in a saved workspace, as the panel shows it while it blocks an update. */
export interface HoldSession {
  readonly id: number;
  readonly agent: string;
  readonly workspace_id: number;
  readonly checkout: string;
  /** `question`: a pending card it asked; `background`: its turn ended and only its own background work keeps it open (D68); `working`: mid-turn. */
  readonly waiting: "question" | "background" | "working";
  /** Since when it waits (the card's or the held input's time); null while working. */
  readonly since: string | null;
  readonly card: { readonly id: number; readonly action: string } | null;
  /** The Loomwright run it drives, when the kernel can tell; a hold stop needs it to resume the run after. */
  readonly run_id: string | null;
  /** Whether the owner may stop it for the hold; `why_not` says why not. */
  readonly stoppable: boolean;
  readonly why_not: string | null;
}

/** The run a kernel run session drives: its launch's `run_id`, its linked parallel run, or its checkout's one running run. */
function runIdOf(store: Store, session: number, launchRun: Readonly<Record<string, unknown>>, read: () => RunStateRead): string | null {
  if (typeof launchRun.run_id === "string" && launchRun.run_id !== "") return launchRun.run_id;
  const linked = store.prepare<[number], string>("SELECT parent_run_id FROM lane_runs WHERE coordinator_session = ? ORDER BY id DESC LIMIT 1").pluck().get(session);
  if (linked !== undefined) return linked;
  const state = read();
  if (!state.ok) return null;
  const running = state.runs.filter((r) => r.status === "running");
  return running.length === 1 ? (running[0]?.run_id ?? null) : null;
}

/** Each live kernel session inside a saved workspace, with what it waits on. Reads only. */
export function holdSessions(store: Store, workspaces: readonly { readonly id: number; readonly path: string }[], readRunState?: (checkout: string) => RunStateRead): HoldSession[] {
  const live = store.prepare<[], { id: number; agent: string | null; cwd: string | null }>("SELECT id, agent, cwd FROM sessions WHERE status IN ('starting', 'running') ORDER BY id").all();
  const out: HoldSession[] = [];
  for (const s of live) {
    if (s.cwd === null || s.cwd === "") continue;
    const ws = workspaces.find((w) => isInsidePath(s.cwd as string, w.path));
    if (ws === undefined) continue;
    const card = store
      .prepare<[number], { id: number; action: string; requested_at: string }>("SELECT id, action, requested_at FROM approvals WHERE requesting_session = ? AND status = 'pending' ORDER BY id LIMIT 1")
      .get(s.id);
    const input = store
      .prepare<[number], { kind: string; at: string }>("SELECT kind, at FROM events WHERE session_id = ? AND kind IN ('session_input_held', 'session_input_released') ORDER BY id DESC LIMIT 1")
      .get(s.id);
    const waiting: HoldSession["waiting"] = card !== undefined ? "question" : input?.kind === "session_input_held" ? "background" : "working";
    const since = card !== undefined ? card.requested_at : waiting === "background" ? (input?.at ?? null) : null;
    const launch = runLaunchOf(store, s.id);
    const runId = launch === undefined ? null : runIdOf(store, s.id, launch.run, () => (readRunState ?? ((c: string) => readActiveRunState(store, c)))(ws.path));
    const whyNot =
      waiting === "working"
        ? "it is working: the update waits for its turn to end"
        : launch === undefined
          ? "it is not a kernel run session, so Studio could not resume it after the update: answer it in Approvals"
          : runId === null
            ? "Studio can't tell which run it drives, so it could not resume it after the update: answer it in Approvals"
            : null;
    out.push({
      id: s.id,
      agent: s.agent ?? "(none)",
      workspace_id: ws.id,
      checkout: ws.path,
      waiting,
      since,
      card: card === undefined ? null : { id: card.id, action: card.action },
      run_id: runId,
      stoppable: whyNot === null,
      why_not: whyNot,
    });
  }
  return out;
}

// ---- The view --------------------------------------------------------------------------------------------------------

/** How the last hold ended (its `update_hold_ended` event), for the panel. */
export interface HoldEnded {
  readonly at: string;
  /** `installed` (the update ran: see `state`), `cancelled` (the owner lifted it), `kill_switch`... */
  readonly reason: string;
  readonly state: string | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly message: string;
  readonly resumed: readonly {
    readonly session: number;
    readonly run_id: string;
    readonly queue_id: number | null;
  }[];
}

/** `GET /loomwright/plugin-update`'s `hold` part. */
export interface HoldView {
  readonly hold:
    | (Omit<UpdateHold, "stopped"> & {
        readonly stopped: readonly HoldStopped[];
      })
    | null;
  /** The live sessions in saved workspaces and what each waits on (shown whether or not a hold is on). */
  readonly sessions: readonly HoldSession[];
  readonly last: HoldEnded | null;
}

function lastEnded(store: Store): HoldEnded | null {
  const row = store.prepare<[string], { at: string; payload_json: string }>("SELECT at, payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").get(HOLD_ENDED_EVENT);
  if (row === undefined) return null;
  try {
    const p = JSON.parse(row.payload_json) as Record<string, unknown>;
    const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
    return {
      at: row.at,
      reason: String(p.reason),
      state: str(p.state),
      before: str(p.before),
      after: str(p.after),
      message: String(p.message ?? ""),
      resumed: Array.isArray(p.resumed) ? (p.resumed as HoldEnded["resumed"]) : [],
    };
  } catch {
    return null;
  }
}

export function holdView(store: Store, workspaces: readonly { readonly id: number; readonly path: string }[], readRunState?: (checkout: string) => RunStateRead): HoldView {
  return {
    hold: readUpdateHold(store.dataDir),
    sessions: holdSessions(store, workspaces, readRunState),
    last: lastEnded(store),
  };
}

// ---- The owner's three acts -----------------------------------------------------------------------------------------

export interface HoldDeps extends PluginUpdateDeps {
  /** The session manager's stop, with D93's `reason`. */
  readonly stopSession: (id: number, options: { readonly mode: "stop"; readonly reason: "update_hold" }) => Promise<unknown>;
}

export type HoldAnswer = { readonly ok: true } | { readonly ok: false; readonly error: string; readonly message: string };

/** The owner's Update when ready: writes the hold. Refused while one is on, an update runs, the kill switch is engaged, or without a `claude` binary. */
export function startUpdateHold(deps: PluginUpdateDeps, yes = false): HoldAnswer {
  if (readUpdateHold(deps.store.dataDir) !== null)
    return {
      ok: false,
      error: "hold_on",
      message: "Studio is already holding for the update",
    };
  if (deps.killSwitchEngaged())
    return {
      ok: false,
      error: "kill_switch_engaged",
      message: "the kill switch is engaged: nothing starts until it is released",
    };
  if (currentUpdateRun(deps.store)?.state === "running")
    return {
      ok: false,
      error: "update_running",
      message: "an update of Loomwright is already running",
    };
  const home = (deps.homeDir ?? homedir)();
  if (resolveClaudeBinary(deps.env ?? process.env, home, deps.isExecutable) === null)
    return {
      ok: false,
      error: "claude_not_found",
      message: "no claude binary was found, so Studio could not run the update",
    };
  const at = deps.now().toISOString();
  writeHold(deps.store.dataDir, {
    held_at: at,
    phase: "waiting",
    update_started_at: null,
    stopped: [],
    ...(yes ? { yes } : {}),
  });
  const check = updateCheck(deps.store, deps.workspaces(), deps.readRunState);
  appendEvent(deps.store, HOLD_STARTED_EVENT, NO_REF, { by: "owner", blockers: check.blockers.map((b) => b.text) }, at);
  return { ok: true };
}

/** The owner's stop of one session that only waits, for the hold. Checked again now; the run resumes when the hold lifts. */
export async function stopForHold(deps: HoldDeps, sessionId: number): Promise<HoldAnswer> {
  const hold = readUpdateHold(deps.store.dataDir);
  if (hold === null || hold.unreadable)
    return {
      ok: false,
      error: "no_hold",
      message: "Studio is not holding for an update: start Update when ready first",
    };
  if (hold.phase !== "waiting")
    return {
      ok: false,
      error: "installing",
      message: "the update is already installing",
    };
  const s = holdSessions(deps.store, deps.workspaces(), deps.readRunState).find((x) => x.id === sessionId);
  if (s === undefined)
    return {
      ok: false,
      error: "not_waiting",
      message: `session ${sessionId} is not running in a saved workspace now`,
    };
  if (!s.stoppable || s.run_id === null)
    return {
      ok: false,
      error: "not_stoppable",
      message: `session ${sessionId}: ${s.why_not ?? "it can't be stopped for the hold"}`,
    };
  const at = deps.now().toISOString();
  // Recorded before the stop: a kernel that dies mid-stop still resumes the run when the hold lifts.
  const entry: HoldStopped = {
    session: s.id,
    agent: s.agent,
    checkout: s.checkout,
    run_id: s.run_id,
    at,
  };
  writeHold(deps.store.dataDir, {
    ...hold,
    stopped: [...hold.stopped.filter((x) => x.session !== s.id), entry],
  });
  appendEvent(
    deps.store,
    HOLD_STOP_EVENT,
    { sessionId: s.id, taskId: null },
    {
      by: "owner",
      run_id: s.run_id,
      waiting: s.waiting,
      card: s.card?.id ?? null,
    },
    at,
  );
  try {
    await deps.stopSession(s.id, { mode: "stop", reason: HOLD_STOP_REASON });
  } catch (err) {
    const now = readUpdateHold(deps.store.dataDir);
    if (now !== null && !now.unreadable)
      writeHold(deps.store.dataDir, {
        ...now,
        stopped: now.stopped.filter((x) => x.session !== s.id),
      });
    return {
      ok: false,
      error: "stop_failed",
      message: `session ${sessionId} could not be stopped: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return { ok: true };
}

/** The owner's Cancel: lift the hold with no update; the stopped runs resume now. */
export function cancelUpdateHold(deps: PluginUpdateDeps): HoldAnswer {
  const hold = readUpdateHold(deps.store.dataDir);
  if (hold === null)
    return {
      ok: false,
      error: "no_hold",
      message: "Studio is not holding for an update",
    };
  // Any running update, whoever started it and whatever the hold's phase: lifting now would resume runs mid-install.
  if (currentUpdateRun(deps.store)?.state === "running")
    return {
      ok: false,
      error: "update_running",
      message: "an update of Loomwright is running: cancel once it ends (a hold that started it lifts on its own)",
    };
  liftHold(deps.store, hold, deps.now(), { reason: "cancelled", run: null });
  return { ok: true };
}

// ---- 3 and 4. Install, then lift -------------------------------------------------------------------------------------

/** What one tick of the hold did. */
export type HoldTick = { readonly kind: "none" } | { readonly kind: "waiting"; readonly reason: string; readonly blocked?: true } | { readonly kind: "installing" } | { readonly kind: "lifted"; readonly reason: string };

/**
 * One tick of the hold (the Loomwright due work's): with a hold on and the kill switch released, start the update at
 * the first quiet point, and lift the hold once that update ended. An update refused between its two steps (something
 * started) waits for the next quiet point; any other end lifts. A kernel that restarted mid-install lost the update's
 * in-memory record, so the hold goes back to waiting and installs again (the second run reads the new version and
 * ends `up_to_date`).
 */
export function updateHoldDue(deps: PluginUpdateDeps): HoldTick {
  const store = deps.store;
  const hold = readUpdateHold(store.dataDir);
  if (hold === null) return { kind: "none" };
  if (hold.unreadable)
    return {
      kind: "waiting",
      reason: `${UPDATE_HOLD_FILE} can't be read: cancel the hold on the Loomwright page`,
    };
  if (deps.killSwitchEngaged()) return { kind: "waiting", reason: "the kill switch is engaged" };
  const run = currentUpdateRun(store);
  if (hold.phase === "installing") {
    if (run?.state === "running") return { kind: "installing" };
    if (run !== null && run.started_at === hold.update_started_at) {
      if (run.state === "refused") {
        writeHold(store.dataDir, {
          ...hold,
          phase: "waiting",
          update_started_at: null,
        });
        return {
          kind: "waiting",
          reason: run.message ?? "the update was refused",
        };
      }
      liftHold(store, hold, deps.now(), { reason: "installed", run });
      return { kind: "lifted", reason: "installed" };
    }
    writeHold(store.dataDir, {
      ...hold,
      phase: "waiting",
      update_started_at: null,
    });
    return {
      kind: "waiting",
      reason: "the update's record is gone (the kernel restarted): installing again at the next quiet point",
    };
  }
  if (run?.state === "running") return { kind: "waiting", reason: "another update is running" };
  const check = updateCheck(store, deps.workspaces(), deps.readRunState);
  if (check.blockers.length > 0)
    return {
      kind: "waiting",
      reason: check.blockers.map((b) => b.text).join("; "),
      blocked: true,
    };
  const home = (deps.homeDir ?? homedir)();
  const installed = readInstalledVersion(deps.installedPluginsPath ?? defaultInstalledPluginsJsonPath(home)).version;
  const offered = readMarketplaceVersion(deps.marketplacePath ?? defaultMarketplaceJsonPath(home)).version;
  const { approveUpdate, ...rest } = deps;
  const started = startPluginUpdate(hold.yes === true && approveUpdate !== undefined ? deps : rest, {
    by: "hold",
    pending: offered !== null && offered !== installed ? offered : null,
  });
  if (!started.ok) return { kind: "waiting", reason: started.message };
  started.done.catch(() => undefined);
  writeHold(store.dataDir, {
    ...hold,
    phase: "installing",
    update_started_at: started.run.started_at,
  });
  appendEvent(store, HOLD_INSTALL_EVENT, NO_REF, { update_started_at: started.run.started_at, before: started.run.before }, started.run.started_at);
  return { kind: "installing" };
}

/** Remove the hold, queue one resume per run it stopped, record and notify. */
function liftHold(
  store: Store,
  hold: UpdateHold,
  now: Date,
  how: {
    readonly reason: "installed" | "cancelled";
    readonly run: UpdateRun | null;
  },
): void {
  const at = now.toISOString();
  const resumed = store.transaction(() => {
    rmSync(join(store.dataDir, UPDATE_HOLD_FILE), { force: true });
    return hold.stopped.map((s) => {
      const launch = runLaunchOf(store, s.session);
      if (launch === undefined) return { session: s.session, run_id: s.run_id, queue_id: null };
      const sourceRef = `${HOLD_RESUME_REF}:${hold.held_at}:${s.session}`;
      const existing = store.prepare<[string], number>("SELECT id FROM event_queue WHERE source_ref = ?").pluck().get(sourceRef);
      const q =
        existing ??
        enqueueEvent(
          store,
          {
            kind: "message",
            payload: {
              agent: launch.agent,
              [AUTOMATE_RUN_KEY]: resumeRunOf(launch, s.run_id),
            },
            sourceRef,
          },
          now,
        ).id;
      return { session: s.session, run_id: s.run_id, queue_id: q };
    });
  });
  const run = how.run;
  const message =
    how.reason === "cancelled"
      ? "You cancelled the hold: nothing was installed."
      : run === null
        ? "The hold ended."
        : run.state === "updated"
          ? `Loomwright ${run.before ?? "(unknown)"} → ${run.after ?? "(unknown)"}.`
          : run.state === "up_to_date"
            ? `Loomwright ${run.before ?? "(unknown)"} was already the marketplace's version: nothing to install.`
            : `The update did not install (${run.state}): ${run.message ?? "see Update Loomwright's output"}.`;
  appendEvent(
    store,
    HOLD_ENDED_EVENT,
    NO_REF,
    {
      reason: how.reason,
      state: run?.state ?? null,
      before: run?.before ?? null,
      after: run?.after ?? null,
      message,
      resumed,
    },
    at,
  );
  const lines = [
    message,
    resumed.length === 0
      ? "Everything Studio held starts again on its own now."
      : `Resuming the run${resumed.length === 1 ? "" : "s"} Studio stopped for it: ${resumed.map((r) => `${r.run_id} (session ${r.session})`).join(", ")}. Everything else Studio held starts again on its own now.`,
  ];
  try {
    recordNotification(
      store,
      {
        source: HOLD_NOTIFICATION_SOURCE,
        title: how.reason === "cancelled" ? "Update hold cancelled" : `Update when ready: ${run?.state === "updated" ? "installed" : "done"}`,
        body: lines.join("\n"),
      },
      now,
    );
  } catch {
    // The event above records the lift.
  }
}
