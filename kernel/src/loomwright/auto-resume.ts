// D67 (amends D66). The host's half of Loomwright's auto-resume (`scripts/automate-auto-resume.sh`, protocol `skills/automate-loop/lanes.md`
// §"Auto-resume", checked in 18.13.1): Studio runs the resumer's `scan`, because under host mode nothing else does.
//
// Why: Loomwright calls `automate-auto-resume.sh scan --detach` only from its SessionStart hook, and the script's header
// says that under `LOOMWRIGHT_HOST_MODE=1` that call "does nothing — the host scans". Studio launches every Loomwright
// session in host mode (`../sessions/manager.ts`), and before this module the kernel never scanned, so the `install`
// and `answer` triggers never fired under Studio. Seen in run automate-2026-12-09-005520 on 2026-12-10: Loomwright
// 18.13.1 installed at about 07:05Z, `decide --trigger install --installed 18.13.1` read `resume L1 resume-run — L1
// parked escalated (check_pending) under 18.13.0; 18.13.1 handles it`, and nothing ran it. lanes.md names the fix: "a
// host that installs an update runs `automate-auto-resume.sh scan`".
// Probed on the real 18.13.1 script: `docs/evidence/auto-resume-host-mode-probe-2026-12-10.md` (the hook's `scan --detach`
// returns without spawning under host mode; a plain `scan` reads the run and fires both triggers under it).
//
// What the kernel does, and nothing more (invariant 1: Loomwright's script decides every resume):
// - **When.** A pass reads the active install's version for each target checkout. A version that differs from the one
//   the last pass scanned with (an install or upgrade, whoever ran it: Studio's update, D66, or `claude plugin update`
//   in a terminal) scans at once with trigger `install`; otherwise a checkout is scanned every `AUTO_RESUME_SCAN_MS`
//   (trigger `timer`), so the `answer` trigger's wait (`LOOMWRIGHT_AUTO_RESUME_ANSWER_WAIT`, default 300 s) is
//   honoured. The `install` trigger is idempotent in Loomwright (a lane resumed under the fixed version parks under it,
//   and the `notify` latch is per cause@version), so a timer pass that repeats it resumes nothing twice.
// - **Where.** Each checkout with a linked, unsettled parallel run (`lane_runs`, `./lane-watch.ts`) whose run file reads
//   `running`, never a lane clone (`.supervisor/lane.json`, the script's own skip, checked first here too). A run the
//   kernel did not start has no coordinator env to resume its lanes with; the owner's own terminal session scans it
//   (its SessionStart hook is not in host mode).
// - **What it runs.** `bash <active install>/scripts/automate-auto-resume.sh scan --root <checkout> --installed <X.Y.Z>`,
//   never `--detach`: `scan` without it runs in the foreground and never reads `LOOMWRIGHT_HOST_MODE`. The env is the
//   run's coordinator's lane command env (`SessionManager.laneCommandEnv`, as Tell this lane and the lane answer use):
//   the run provider's env (D60: on `cli-login`, no credential, never Studio's key) with host mode ON and the
//   coordinator's state dir. Host mode stays on on purpose: a lane Studio launched records its own host state dir and
//   `lane-launch` reuses it only under host mode (`automate-lanes.d/common.sh` `_lanes_host_state`), so a relaunch
//   without it would read no `state.md` and FINALIZE's push would be denied.
// - **Holds.** Every hold is the script's (not `--parallel`, not `running`, `auto_resume: off`, a token ceiling, an
//   open owner question, the run's O_EXCL claim). The kernel adds only its own off switches, as D63's wake does: the
//   kill switch, and the project's Automate mode set to Manual (the owner drives it).
// - **Record.** Each `auto-resume:` line the scan prints is kept in one `loomwright_auto_resume` event on the run's
//   coordinator session (the owner's activity log); a pass whose lines repeat the last recorded ones for that checkout
//   records nothing, so a steady hold is logged once, not every five minutes. The script itself writes each action to
//   the run's `## Progress` and notifies the owner. A failed scan (non-zero exit, timeout, no env) is one
//   `loomwright_auto_resume_failed` event, likewise deduped, and never throws into the kernel.
//
// Runs off the due-work tick (never awaited), one pass at a time per store.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { appendEvent } from "../loop/internal.js";
import { readLoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import type { Store } from "../store/store.js";
import { LANE_WATCH_MS, openLaneRuns, parallelParents } from "./lane-watch.js";
import { firstLine, runScript } from "./lanes.js";
import type { ScriptRun } from "./lanes.js";

/** One scan's `auto-resume:` lines, on the run's coordinator session. */
export const AUTO_RESUME_EVENT = "loomwright_auto_resume";
/** A scan that could not run or did not end cleanly. */
export const AUTO_RESUME_FAILED_EVENT = "loomwright_auto_resume_failed";
/** How often a checkout is scanned without an install (the `answer` trigger's bound is 300 s by default). */
export const AUTO_RESUME_SCAN_MS = 5 * 60_000;
/** One scan's ceiling: it may run `lane-launch` once per lane, each bounded by Loomwright. */
export const AUTO_RESUME_TIMEOUT_MS = 10 * 60_000;
/** The cockpit command whose Automate mode the scan respects (as D63's wake). */
const AUTOMATE_ACTION = "automate";
/** The most lines and characters per line kept from one scan. */
const MAX_LINES = 50;
const MAX_LINE = 300;

/** Loomwright's resumer under an install. */
export function autoResumeScriptOf(installPath: string): string {
  return join(installPath, "scripts", "automate-auto-resume.sh");
}

/** The install's own `X.Y.Z` (`.claude-plugin/plugin.json`, the version the script itself reads), or `undefined`. */
export function installedVersionAt(installPath: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(join(installPath, ".claude-plugin", "plugin.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The `auto-resume:` lines of a scan's output, control characters stripped, bounded. Pure. */
export function autoResumeLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((l) => l.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
    .filter((l) => l.startsWith("auto-resume:"))
    .slice(0, MAX_LINES)
    .map((l) => l.slice(0, MAX_LINE));
}

/** One checkout to scan: its newest running linked run's coordinator (whose lane command env the scan uses). */
export interface AutoResumeTarget {
  readonly checkout: string;
  readonly coordinator_session: number;
  readonly parent_run_ids: readonly string[];
}

/**
 * The checkouts with a linked, unsettled parallel run whose run file reads `running`, one per checkout (resolved),
 * never a lane clone. Reads only.
 */
export function autoResumeTargets(store: Store): AutoResumeTarget[] {
  const by = new Map<string, { checkout: string; coordinator_session: number; parent_run_ids: string[] }>();
  for (const r of openLaneRuns(store)) {
    const key = resolve(r.checkout);
    if (existsSync(join(key, ".supervisor", "lane.json"))) continue;
    const running = parallelParents(key).some((p) => p.runId === r.parent_run_id && p.status === "running");
    if (!running) continue;
    const t = by.get(key);
    if (t === undefined) by.set(key, { checkout: r.checkout, coordinator_session: r.coordinator_session, parent_run_ids: [r.parent_run_id] });
    else {
      t.parent_run_ids.push(r.parent_run_id);
      if (r.coordinator_session > t.coordinator_session) t.coordinator_session = r.coordinator_session;
    }
  }
  return [...by.values()];
}

/** What the scan needs from the kernel. */
export interface AutoResumeDeps {
  readonly run?: ScriptRun;
  readonly now: () => Date;
  /** The active Loomwright install for a checkout (`engine.resolveInstall`); `undefined` when none resolves. */
  readonly activeInstall: (checkout: string) => string | undefined;
  /** The lane command env of a coordinator session (`SessionManager.laneCommandEnv`); throws when it can't be built. */
  readonly envOf: (coordinatorSession: number) => NodeJS.ProcessEnv;
  readonly killSwitchEngaged?: () => boolean;
}

export type AutoResumeTrigger = "install" | "timer";

/** What one scan of one checkout did. */
export type AutoResumeOutcome =
  | { readonly checkout: string; readonly ran: true; readonly trigger: AutoResumeTrigger; readonly installed: string | null; readonly exit: number | null; readonly lines: readonly string[] }
  | { readonly checkout: string; readonly ran: false; readonly why: string };

/** The kernel's own off switches for `checkout` (the kill switch, Manual mode), or `undefined`. Reads only. */
function blockOf(store: Store, checkout: string, deps: Pick<AutoResumeDeps, "killSwitchEngaged">): string | undefined {
  if ((deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)))()) return "kill_switch";
  const want = resolve(checkout);
  const ws = store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all().find((w) => resolve(w.path) === want);
  if (ws !== undefined && readLoomwrightActionMode(store, ws.id, AUTOMATE_ACTION) === "manual") return "automate_mode_manual";
  return undefined;
}

/** The payload of the last `kind` event recorded for `checkout`, as text, for the repeat check. */
function lastRecorded(store: Store, kind: string, checkout: string): string | undefined {
  const row = store
    .prepare<[string, string, string], { kind: string; payload_json: string }>(
      `SELECT kind, payload_json FROM events WHERE kind IN (?, ?) AND json_valid(payload_json) AND json_extract(payload_json, '$.checkout') = ? ORDER BY id DESC LIMIT 1`,
    )
    .get(AUTO_RESUME_EVENT, AUTO_RESUME_FAILED_EVENT, checkout);
  if (row === undefined || row.kind !== kind) return undefined;
  try {
    const p = JSON.parse(row.payload_json) as { lines?: unknown; why?: unknown };
    return kind === AUTO_RESUME_EVENT ? JSON.stringify(p.lines ?? []) : String(p.why);
  } catch {
    return undefined;
  }
}

/** Record a failure once per distinct reason in a row (a scan that keeps failing the same way is logged once). */
function recordFailure(store: Store, target: AutoResumeTarget, trigger: AutoResumeTrigger, installed: string | null, why: string, at: string): void {
  if (lastRecorded(store, AUTO_RESUME_FAILED_EVENT, target.checkout) === why) return;
  appendEvent(store, AUTO_RESUME_FAILED_EVENT, { sessionId: target.coordinator_session, taskId: null }, { checkout: target.checkout, parent_run_ids: target.parent_run_ids, trigger, installed, why }, at);
}

/**
 * Scan one checkout: run Loomwright's `scan` with the active install and the coordinator's lane command env, and record
 * its `auto-resume:` lines. Never throws: every failure is one `loomwright_auto_resume_failed` event.
 */
export async function scanCheckout(store: Store, target: AutoResumeTarget, trigger: AutoResumeTrigger, deps: AutoResumeDeps): Promise<AutoResumeOutcome> {
  const at = (): string => deps.now().toISOString();
  let installed: string | null = null;
  try {
    const block = blockOf(store, target.checkout, deps);
    if (block !== undefined) return { checkout: target.checkout, ran: false, why: block };
    const install = deps.activeInstall(target.checkout);
    if (install === undefined) {
      recordFailure(store, target, trigger, null, "no active Loomwright install resolves for this checkout", at());
      return { checkout: target.checkout, ran: false, why: "no_install" };
    }
    const script = autoResumeScriptOf(install);
    // An install older than the resumer has nothing to run: not a failure, and nothing to record.
    if (!existsSync(script)) return { checkout: target.checkout, ran: false, why: "no_auto_resume_script" };
    installed = installedVersionAt(install) ?? null;
    const env = deps.envOf(target.coordinator_session);
    const args = ["scan", "--root", target.checkout, ...(installed === null ? [] : ["--installed", installed])];
    const res = await (deps.run ?? runScript)(script, args, { cwd: target.checkout, env, timeoutMs: AUTO_RESUME_TIMEOUT_MS });
    const lines = autoResumeLines(res.stdout);
    if (res.code !== 0) {
      const what = res.code === null ? `ended without an exit code (timed out after ${AUTO_RESUME_TIMEOUT_MS / 1000}s, or killed)` : `exited ${res.code}`;
      recordFailure(store, target, trigger, installed, `automate-auto-resume.sh scan ${what}: ${firstLine(res.stderr) || firstLine(res.stdout) || "no output"}`, at());
      return { checkout: target.checkout, ran: true, trigger, installed, exit: res.code, lines };
    }
    if (lines.length > 0 && lastRecorded(store, AUTO_RESUME_EVENT, target.checkout) !== JSON.stringify(lines)) {
      appendEvent(store, AUTO_RESUME_EVENT, { sessionId: target.coordinator_session, taskId: null }, { checkout: target.checkout, parent_run_ids: target.parent_run_ids, trigger, installed, lines }, at());
    }
    return { checkout: target.checkout, ran: true, trigger, installed, exit: res.code, lines };
  } catch (err) {
    try {
      recordFailure(store, target, trigger, installed, `the scan could not run: ${firstLine(err instanceof Error ? err.message : String(err))}`, at());
    } catch {
      // A closed store (the kernel stopping) loses only the record.
    }
    return { checkout: target.checkout, ran: false, why: "error" };
  }
}

/** Per store: each checkout's last scan (time and the install version it ran with). */
interface PassState {
  running: boolean;
  last: number;
  readonly scanned: Map<string, { readonly at: number; readonly version: string | undefined }>;
}
const PASSES = new WeakMap<Store, PassState>();

function stateOf(store: Store): PassState {
  let s = PASSES.get(store);
  if (s === undefined) {
    s = { running: false, last: Number.NEGATIVE_INFINITY, scanned: new Map() };
    PASSES.set(store, s);
  }
  return s;
}

/**
 * One pass: scan each target checkout whose active install version changed since its last scan (`install`) or whose
 * last scan is `AUTO_RESUME_SCAN_MS` old (`timer`). A checkout never scanned since the kernel started is scanned now
 * (`timer`): an install while the kernel was down is caught by Loomwright's own idempotent `install` check. Never throws.
 */
export async function autoResumePass(store: Store, deps: AutoResumeDeps): Promise<AutoResumeOutcome[]> {
  const state = stateOf(store);
  const out: AutoResumeOutcome[] = [];
  let targets: AutoResumeTarget[];
  try {
    targets = autoResumeTargets(store);
  } catch {
    return out;
  }
  for (const t of targets) {
    const key = resolve(t.checkout);
    let install: string | undefined;
    try {
      install = deps.activeInstall(t.checkout);
    } catch {
      install = undefined;
    }
    const version = install === undefined ? undefined : installedVersionAt(install);
    const prev = state.scanned.get(key);
    const nowMs = deps.now().getTime();
    let trigger: AutoResumeTrigger | undefined;
    if (prev !== undefined && version !== undefined && prev.version !== version) trigger = "install";
    else if (prev === undefined || nowMs - prev.at >= AUTO_RESUME_SCAN_MS) trigger = "timer";
    if (trigger === undefined) continue;
    state.scanned.set(key, { at: nowMs, version });
    out.push(await scanCheckout(store, t, trigger, { ...deps, activeInstall: () => install }));
  }
  return out;
}

/** The due-work entry: start `autoResumePass` off the tick (never awaited), at most every `LANE_WATCH_MS`, one at a time. */
export function autoResumeDue(store: Store, deps: AutoResumeDeps): void {
  const state = stateOf(store);
  const nowMs = deps.now().getTime();
  if (state.running || nowMs - state.last < LANE_WATCH_MS) return;
  state.last = nowMs;
  state.running = true;
  void autoResumePass(store, deps)
    .catch(() => [])
    .finally(() => {
      state.running = false;
    });
}

/** Tests only: forget `store`'s pass state. */
export function resetAutoResumeForTests(store: Store): void {
  PASSES.delete(store);
}
