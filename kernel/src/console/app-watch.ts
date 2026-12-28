// The console's app watch part (D112): the kernel notices when the Studio app stops answering.
//
//   route   POST /app/heartbeat   body {pid, closing?: true}: the app's main process says it is alive, every
//                                  `APP_HEARTBEAT_MS` from its own timer; `closing: true` on Quit disarms the watch.
//                                  Answers {ok: true}; 400 bad_request on any other body; 403 session_refused to a
//                                  kernel-started session and 403 cli_refused to the `studio` CLI. `closing` counts
//                                  only from the pid the watch is armed on.
//   Honest limit: the API token is shared, and the client is a label the caller sends (`seenClientOf`). The kernel
//   refuses the two callers that label themselves (a session, the CLI) but cannot prove the rest is the app: any
//   holder of the token that sends neither label can still beat. That holder can already pause, kill or stop
//   everything, so the watch adds no new power.
//   due     appWatchPass: once the app has beaten, a silence longer than `APP_HANG_AFTER_MS` while its pid is still
//           alive records one `app_unresponsive` event and one notification ("The Studio window isn't responding").
//           The next beat records `app_responsive`. A silence whose pid is gone records `app_exited` and nothing else.
//
// Why the kernel watches: on 2026-12-16 the app's main thread blocked inside a macOS status-item update and never
// came back. A hung main process cannot say so itself, and the kernel is a separate process (D11) that keeps running.
// The beat comes from a timer on the app's main thread, the very thread that hangs, so its silence is the signal.
//
// Fail-safe on both sides: the kernel arms only after a first beat (an app that never runs, or an older one that does
// not beat, is never reported), and one episode raises one notification. A tick that comes late (the kernel itself
// was stalled) is not judged, but only one in a row: beats sent during the stall are read before the next tick, and a
// kernel that stays slow still notices a hang. The clock is monotonic, so a wall-clock step never fires it. It does run on
// while the machine sleeps, so a sleep looks like a silence, and an app that just woke needs time for its first beat.
// (Live, 2026-12-25: the kernel told the owner "has not answered for 941 s" at 22:43:20Z, 12 s after a wake; the app beat
// at 22:43:23Z. The same at 22:25Z.) So a tick later than the window starts the silence again from that tick, with
// `APP_WAKE_GRACE_MS` in place of the window. A short background wake is shorter than that, so it can't raise the alert;
// an app still silent a minute after a real wake does.
// A heartbeat is never an owner act: `countsAsOwnerSeen` leaves this route out (D51's seen hook).
//
// Mechanism only (invariant 1): it reports a fact and does nothing to the app (invariant 2: the owner quits it).
// The `studio` CLI loads this part through the feature registry, so it imports only CLI-safe leaves.
import { browserIsOn } from "../browser/link.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, DueWorkFn } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { DueWorkContext } from "../loop/types.js";
import { recordNotification } from "../notifications/record.js";
import type { ConsolePart } from "./types.js";

/** The app's beat. */
export const APP_HEARTBEAT_PATH = "/app/heartbeat";
/** How often the app beats (mirrored in `app/electron/app-heartbeat.ts`). */
export const APP_HEARTBEAT_MS = 3_000;
/** A silence longer than this, with the app's pid alive, is a hang. */
export const APP_HANG_AFTER_MS = 10_000;
/** The window after a stretch in which the kernel itself did not run (a sleep). Longer than a short background wake (45 s seen). */
export const APP_WAKE_GRACE_MS = 60_000;

export const APP_UNRESPONSIVE_EVENT = "app_unresponsive";
export const APP_RESPONSIVE_EVENT = "app_responsive";
export const APP_EXITED_EVENT = "app_exited";
export const APP_UNRESPONSIVE_SOURCE = "kernel:app_unresponsive";
export const APP_UNRESPONSIVE_TITLE = "The Studio window isn't responding";

export interface AppWatchDeps {
  /** A monotonic clock in ms. Defaults to `performance.now()`. */
  readonly monotonic?: () => number;
  /** Whether `pid` is a live process. Defaults to `process.kill(pid, 0)`. */
  readonly isAlive?: (pid: number) => boolean;
  readonly hangAfterMs?: number;
}

/** `process.kill(pid, 0)`: no signal is sent; ESRCH is gone, EPERM is alive (someone else's, still running). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: unknown }).code === "EPERM";
  }
}

const isPid = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 1;

/** A fresh watch: its route, its due work, and its state (in memory: a kernel restart re-arms on the next beat). */
export function createAppWatch(deps: AppWatchDeps = {}): { readonly routes: readonly ContributedRoute[]; readonly pass: DueWorkFn; readonly lastPid: () => number | undefined; readonly isOpen: () => boolean } {
  const monotonic = deps.monotonic ?? (() => performance.now());
  const isAlive = deps.isAlive ?? pidAlive;
  const hangAfterMs = deps.hangAfterMs ?? APP_HANG_AFTER_MS;
  /** The latest beat: armed. */
  let beat: { readonly pid: number; at: number; window: number } | undefined;
  /** Who beat last, kept after it closed: D222's keep awake ends with the app. */
  let lastPid: number | undefined;
  /** The current episode, when the app is silent past the window. */
  let hungSince: number | undefined;
  let lastTick: number | undefined;
  /** The previous tick was late and was not judged. */
  let forgaveLast = false;

  const silentSeconds = (until: number): number => (beat === undefined ? 0 : Math.round((until - beat.at) / 1000));

  const heartbeat = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused" } };
    if (req.caller?.client === "cli") return { status: 403, body: { error: "cli_refused", message: "The heartbeat is the app's, not the CLI's." } };
    const body = req.body as { readonly pid?: unknown; readonly closing?: unknown } | null;
    if (typeof body !== "object" || body === null || !isPid(body.pid) || (body.closing !== undefined && body.closing !== true)) {
      return { status: 400, body: { error: "bad_request", message: "the body must be {pid, closing?: true}" } };
    }
    // A closing from any other pid (an app already replaced, or a stray caller) is answered and changes nothing.
    if (body.closing === true && beat !== undefined && beat.pid !== body.pid) return { status: 200, body: { ok: true } };
    const t = monotonic();
    if (hungSince !== undefined && beat !== undefined) {
      appendEvent(req.store, APP_RESPONSIVE_EVENT, NO_REF, { pid: beat.pid, silent_s: silentSeconds(t) }, req.now().toISOString());
    }
    hungSince = undefined;
    lastPid = body.pid;
    beat = body.closing === true ? undefined : { pid: body.pid, at: t, window: hangAfterMs };
    // D230: while a browser task is on, the app is told to come and ask for its next step.
    return { status: 200, body: { ok: true, ...(body.closing !== true && browserIsOn(req.store) ? { browser: true } : {}) } };
  };

  const pass = (ctx: DueWorkContext): void => {
    const t = monotonic();
    const previous = lastTick;
    lastTick = t;
    if (beat === undefined) return;
    // A late tick: the kernel itself was not running, and the app's beats from that stretch may still be unread on the
    // socket (the timer can run before the poll phase reads them). Skip judging this one tick, without moving the
    // window: by the next tick the loop has read them. Only one tick in a row is skipped, so a kernel whose ticks
    // stay late (5-10 s blocks under load, OPEN_QUESTIONS) still judges every other tick and a hang still fires.
    const gap = previous === undefined ? 0 : t - previous;
    if (gap > hangAfterMs && hungSince === undefined) {
      // The kernel did not run for longer than the window: a sleep, or a very long block. A long one starts the wake grace;
      // a further one under the grace only takes itself out, less one window, so a kernel that keeps blocking still judges.
      if (gap >= APP_WAKE_GRACE_MS || beat.window === hangAfterMs) {
        beat.at = t;
        beat.window = Math.max(hangAfterMs, APP_WAKE_GRACE_MS);
      } else beat.at += gap - hangAfterMs;
    }
    const late = previous !== undefined && t - previous > hangAfterMs / 2;
    if (late && !forgaveLast) {
      forgaveLast = true;
      return;
    }
    forgaveLast = false;
    if (t - beat.at <= beat.window) return;
    const at = ctx.now().toISOString();
    if (!isAlive(beat.pid)) {
      appendEvent(ctx.store, APP_EXITED_EVENT, NO_REF, { pid: beat.pid, silent_s: silentSeconds(t), was_unresponsive: hungSince !== undefined }, at);
      beat = undefined;
      hungSince = undefined;
      return;
    }
    if (hungSince !== undefined) return;
    hungSince = t;
    const silent = silentSeconds(t);
    const { store } = ctx;
    store.transaction(() => {
      recordNotification(
        store,
        {
          source: APP_UNRESPONSIVE_SOURCE,
          title: APP_UNRESPONSIVE_TITLE,
          body: `Loomwright Studio has not answered for ${silent} s, but it is still running. Your runs and the kernel are not affected. If the window stays frozen, force quit the app and open it again.`,
        },
        ctx.now(),
      );
      appendEvent(store, APP_UNRESPONSIVE_EVENT, NO_REF, { pid: beat?.pid ?? null, silent_s: silent }, at);
    });
  };

  return { routes: Object.freeze([{ method: "POST", path: APP_HEARTBEAT_PATH, handler: heartbeat }]), pass, lastPid: () => lastPid, isOpen: () => beat !== undefined && monotonic() - beat.at <= hangAfterMs };
}

const SHIPPED = createAppWatch();

/** The pid of the Studio app that beat last in this kernel's life. */
export const lastAppPid = SHIPPED.lastPid;

/** D230: whether the app beat within the last `APP_HANG_AFTER_MS`, so its browser can be asked. */
export const appIsOpen = SHIPPED.isOpen;

/** The shipped part: one watch for the kernel's lifetime. */
export const appWatchPart: ConsolePart = Object.freeze({
  name: "app-watch",
  tools: Object.freeze([]),
  routes: SHIPPED.routes,
  handlers: Object.freeze({}),
  dueWork: Object.freeze([SHIPPED.pass]),
});
