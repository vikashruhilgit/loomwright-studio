// The console's System health part (D70): the machine and what is using it, for the System health page and the Dock.
//
//   routes  GET /health           {health: HealthReading}: load, CPUs, memory and swap, disks, the top processes
//                                  each with its owner and whether a kill card is offered, and Loomwright's own
//                                  admission state, labelled as Loomwright's
//           GET /health/summary   {summary: HealthSummary}: the Dock's numbers only, from the same sample
//           Both also answer `freshness` {age_s, refreshing, note}: the reading is the last good one, served at once
//           while a newer one is read (`HealthSampler`), so neither waits on a slow machine once one reading exists.
//           GET /health/groups    {groups: GroupsReading, freshness}: the processes in groups, with what started each
//                                  (D227); its own read, so it neither waits for machine-health.sh nor runs unasked
//                                  and which processes look stuck (D303)
//           GET /health/stuck     {stuck: StuckSetting}: the owner's minutes before a process looks stuck
//           PUT /health/stuck     body {after_min: 5..240}, or {after_min: null} for the default: the owner's setting
//                                  (403 session_refused from a kernel session)
//           POST /health/kill     body {pid, started_at, cmd_hash}: the owner asks to kill a leftover
//                                  (or, with `stuck: true`, to stop a process that looks stuck); the kernel
//                                  re-checks it and holds one approval card (`../health/kill.ts`), and answers
//                                  {approval_id, deduped}, or 409 {error: gone|changed|not_offered, message}; the
//                                  owner's command only (403 session_refused from a kernel session)
//           GET /health/storage   {storage: StorageReading}: the Optimise list's storage rows, measured on demand
//           POST /health/hold     body {lane_run, verb: hold|release, reason?}: only when the active Loomwright has
//                                  automate-hold.sh; calls it as the owner's command (403 session_refused from a kernel
//                                  session)
// The API server refuses these writes to a kernel-started session before the route runs (`isHealthActionWrite`, beside
// every other owner-only write); each handler checks again, so neither depends on the other.
//   due     settleKills: each decided kill card one step on (re-check, TERM, KILL after the grace)
//
// The routes signal nothing: only the due work does, and only for a card the owner approved once. Mechanism only
// (invariant 1): no threshold ships, so the readings are numbers and facts. One sample at a time is shared by every
// reader (`HealthSampler`), the Dock and the machine watch included (`HEALTH_SAMPLER`); the next is due
// `HEALTH_MIN_INTERVAL_MS` after the last finished, longer when it was slow or failed. A kill always re-reads the
// process fresh.
//
// The `studio` CLI loads this part through the feature registry, so it imports only CLI-safe leaves (`node:*`, the
// health module, `./types.js`): never the Agent SDK.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { GroupReader, HEALTH_MAX_BACKOFF_MS, HealthSampler, HOST_DEPS, SingleFlight, healthContextOf, summaryOf } from "../health/index.js";
import type { GroupsReading, HealthDeps } from "../health/index.js";
import { REAL_SIGNALLER, isKillTarget, recentKills, requestKill, settleKills } from "../health/kill.js";
import type { KillSignaller, StuckRule } from "../health/kill.js";
import type { LoomwrightAdapterStatus } from "../loomwright/active-install.js";
import { loomwrightAdapterStatus } from "../loomwright/active-install.js";
import type { DueWorkContext } from "../loop/types.js";
import { readHolds, runHold } from "../health/hold.js";
import type { HoldRun } from "../health/hold.js";
import { REAL_STORAGE_DEPS, claudeScratchRoots, janitorHasStorage, liveLoomwrightVersions, readStorage } from "../health/storage.js";
import type { StorageReading } from "../health/storage.js";
import type { Store } from "../store/store.js";
import { STUCK_AFTER_MAX, STUCK_AFTER_MIN, STUCK_PATH, isStuckMinutes, readStuckSetting, writeStuckSetting } from "../health/stuck.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** The shortest gap between one machine sample finishing and the next starting. */
export const HEALTH_MIN_INTERVAL_MS = 4_000;

export interface HealthPartOptions {
  readonly deps?: HealthDeps;
  readonly minIntervalMs?: number;
  readonly signaller?: KillSignaller;
  /** The active Loomwright for the due work, which has no request to ask. Default: `loomwrightAdapterStatus` over the loop's settings. */
  readonly loomwright?: (settings: DueWorkContext["loomwright"]) => LoomwrightAdapterStatus | undefined;
  /** Storage folder reads (tests inject them). */
  readonly storage?: { readonly isDir: (p: string) => boolean; readonly listDir: (p: string) => readonly string[]; readonly uid: number };
  /** The sampler to share; default a new one. The shipped part shares `HEALTH_SAMPLER` with the machine watch. */
  readonly sampler?: HealthSampler;
}

/** A storage measurement serves every reader this long: `du` over gigabytes is slow. */
export const STORAGE_MIN_INTERVAL_MS = 5 * 60_000;

export function makeHealthPart(options: HealthPartOptions = {}): ConsolePart {
  const deps = options.deps ?? HOST_DEPS;
  const sampler = options.sampler ?? new HealthSampler(options.minIntervalMs ?? HEALTH_MIN_INTERVAL_MS, deps);
  const lwOf = (req: ContributedRouteRequest): LoomwrightAdapterStatus | undefined => {
    try {
      return req.status?.loomwright();
    } catch {
      return undefined;
    }
  };
  const snapshot = (req: ContributedRouteRequest) => sampler.snapshot(healthContextOf(req.store, lwOf(req)));
  // Each live run's hold costs one automate-hold.sh: read once for every reader, like the machine, never per request.
  const holdsFlight = new SingleFlight<HoldRun[]>({ minIntervalMs: options.minIntervalMs ?? HEALTH_MIN_INTERVAL_MS, maxBackoffMs: HEALTH_MAX_BACKOFF_MS });
  const groupReader = new GroupReader(deps, sampler.busy);
  const groupsFlight = new SingleFlight<GroupsReading>({ minIntervalMs: options.minIntervalMs ?? HEALTH_MIN_INTERVAL_MS, maxBackoffMs: HEALTH_MAX_BACKOFF_MS });
  const holdsOf = async (req: ContributedRouteRequest, install: string | null): Promise<HoldRun[]> =>
    install === null ? [] : (await holdsFlight.get(install, async () => ({ value: await readHolds(req.store, install, deps.exec), ok: true }))).value;
  let storageCache: { atMs: number; reading: Promise<StorageReading> } | undefined;
  const installOf = (req: ContributedRouteRequest): string | null => {
    const lw = lwOf(req);
    return lw?.status === "ok" ? lw.install_path : null;
  };
  const holdInstall = (req: ContributedRouteRequest): string | null => {
    const install = installOf(req);
    return install !== null && deps.fileExists(`${install}/scripts/automate-hold.sh`) ? install : null;
  };
  const dueLoomwright = options.loomwright ?? ((settings: DueWorkContext["loomwright"]) => loomwrightAdapterStatus({ configured: settings?.configured, installedPluginsPath: settings?.installedPluginsPath }));
  const stuckRule = (store: Store): StuckRule => ({ busy: sampler.busy, afterMin: () => readStuckSetting(store.dataDir).after_min });
  const routes: ContributedRoute[] = [
    {
      method: "GET",
      path: "/health",
      async handler(req): Promise<ContributedRouteResponse> {
        const [snap, holds] = await Promise.all([snapshot(req), holdsOf(req, holdInstall(req))]);
        return { status: 200, body: { health: snap.reading, freshness: snap.freshness, kills: recentKills(req.store), holds } };
      },
    },
    {
      method: "GET",
      path: "/health/summary",
      async handler(req): Promise<ContributedRouteResponse> {
        const snap = await snapshot(req);
        return { status: 200, body: { summary: summaryOf(snap.reading), freshness: snap.freshness } };
      },
    },
    {
      method: "GET",
      path: "/health/groups",
      async handler(req): Promise<ContributedRouteResponse> {
        const served = await groupsFlight.get("", async () => {
          const value = await groupReader.read(healthContextOf(req.store, lwOf(req)), readStuckSetting(req.store.dataDir).after_min);
          return { value, ok: value.note === null, note: value.note };
        });
        return { status: 200, body: { groups: served.value, freshness: { age_s: Math.round(served.ageMs / 1000), refreshing: served.refreshing, note: served.note } } };
      },
    },
    {
      method: "GET",
      path: STUCK_PATH,
      async handler(req): Promise<ContributedRouteResponse> {
        return { status: 200, body: { stuck: readStuckSetting(req.store.dataDir) } };
      },
    },
    {
      method: "PUT",
      path: STUCK_PATH,
      async handler(req): Promise<ContributedRouteResponse> {
        if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "When a process looks stuck is the owner's setting; a session can't change it." } };
        const body = req.body as Record<string, unknown> | null;
        const after = typeof body === "object" && body !== null && Object.keys(body).length === 1 ? body.after_min : undefined;
        if (after !== null && !isStuckMinutes(after)) return { status: 400, body: { error: "invalid_body", message: `the body is {after_min}: a whole number from ${STUCK_AFTER_MIN} to ${STUCK_AFTER_MAX}, or null for the default` } };
        const stuck = writeStuckSetting(req.store, after, req.now());
        // The page must see the list by the new minutes, not the one kept from before.
        groupsFlight.invalidate();
        return { status: 200, body: { stuck } };
      },
    },
    {
      method: "POST",
      path: "/health/kill",
      async handler(req): Promise<ContributedRouteResponse> {
        if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Kill is the owner's command from System health; a session can't ask for one." } };
        if (!isKillTarget(req.body)) return { status: 400, body: { error: "invalid_input", message: "body must be {pid, started_at, cmd_hash} as GET /health gave them" } };
        const { pid, started_at, cmd_hash, stuck } = req.body;
        const answer = await requestKill(req.store, { pid, started_at, cmd_hash, ...(stuck === true ? { stuck } : {}) }, healthContextOf(req.store, lwOf(req)), { ...deps, now: req.now }, stuckRule(req.store));
        if (!answer.ok) return { status: 409, body: { error: answer.error, message: answer.message } };
        return { status: 200, body: { approval_id: answer.approval_id, deduped: answer.deduped } };
      },
    },
    {
      method: "GET",
      path: "/health/storage",
      async handler(req): Promise<ContributedRouteResponse> {
        const nowMs = req.now().getTime();
        if (storageCache === undefined || nowMs - storageCache.atMs >= STORAGE_MIN_INTERVAL_MS || req.query.fresh === "1") {
          const io = options.storage ?? { ...REAL_STORAGE_DEPS, uid: process.getuid?.() ?? 0 };
          const ctx = healthContextOf(req.store, lwOf(req));
          storageCache = {
            atMs: nowMs,
            reading: readStorage(
              {
                checkouts: ctx.checkouts,
                dataDir: req.store.dataDir,
                activeInstall: installOf(req),
                liveVersions: liveLoomwrightVersions(req.store),
                janitorStorage: janitorHasStorage(req.store, req.store.dataDir, deps.readText),
                scratchRoots: claudeScratchRoots(deps.os.tmpdir, io.uid),
                workspaceIds: Object.fromEntries(req.store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces").all().map((w) => [w.path, w.id])),
              },
              { exec: deps.exec, isDir: io.isDir, listDir: io.listDir, now: req.now },
            ),
          };
        }
        return { status: 200, body: { storage: await storageCache.reading } };
      },
    },
    {
      method: "POST",
      path: "/health/hold",
      async handler(req): Promise<ContributedRouteResponse> {
        if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "Hold and Release are the owner's commands; a session can't send them." } };
        const install = holdInstall(req);
        if (install === null) return { status: 409, body: { error: "no_hold", message: "The active Loomwright has no automate-hold.sh, so Studio can't hold a run." } };
        const b = req.body as { lane_run?: unknown; verb?: unknown; reason?: unknown } | null;
        if (typeof b !== "object" || b === null || typeof b.lane_run !== "number" || (b.verb !== "hold" && b.verb !== "release")) return { status: 400, body: { error: "invalid_input", message: "body must be {lane_run, verb: hold|release, reason?}" } };
        const reason = typeof b.reason === "string" && b.reason.trim() !== "" ? b.reason.trim().slice(0, 200) : "held by the owner from Studio's System health page";
        const answer = await runHold(req.store, install, deps.exec, b.lane_run, b.verb, reason);
        // The page re-reads right after: it must see the hold it just asked for, not the cached one from before.
        holdsFlight.invalidate();
        if (!answer.ok) return { status: answer.error === "no_such_run" ? 404 : 409, body: { error: answer.error, message: answer.message } };
        return { status: 200, body: { output: answer.output } };
      },
    },
  ];
  const settle = async (ctx: DueWorkContext): Promise<void> => {
    await settleKills(ctx.store, () => healthContextOf(ctx.store, dueLoomwright(ctx.loomwright)), { ...deps, now: ctx.now, signaller: options.signaller ?? REAL_SIGNALLER, stuck: stuckRule(ctx.store) });
  };
  return Object.freeze({ ...emptyConsolePart("health"), routes: Object.freeze(routes), dueWork: Object.freeze([settle]) });
}

/**
 * The one sampler the shipped part and the machine watch read (D70): `startKernel` registers it as the watch's source
 * (`healthWatchSource`, `setMachineHealthSource`), so the page and the watch never sample twice or disagree.
 */
/** Whether `method path` is System health's kill, hold or stuck minutes: refused to a kernel-started session by the API server (D70). */
export function isHealthActionWrite(method: string | undefined, path: string): boolean {
  return (method === "POST" && (path === "/health/kill" || path === "/health/hold")) || (method === "PUT" && path === STUCK_PATH);
}

export const HEALTH_SAMPLER = new HealthSampler(HEALTH_MIN_INTERVAL_MS);

export const healthPart: ConsolePart = makeHealthPart({ sampler: HEALTH_SAMPLER });
