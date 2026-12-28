// The app's heartbeat to the kernel (D112): `POST /app/heartbeat {pid}` every `APP_HEARTBEAT_MS`, from a timer on
// the main process's own thread. On 2026-12-16 that thread blocked inside a macOS status-item update and the app froze
// with no sign of it anywhere; a hung thread cannot report itself, so the kernel (a separate process, D11) watches for
// the beats to stop and raises a notification (`kernel/src/console/app-watch.ts`).
//
// The beat comes from the main process, not from the window's renderer: a hidden or minimised window's timers are
// throttled (down to once a minute), so a renderer beat could not tell "hidden" from "hung", and the main thread is
// the one that blocked. One beat in flight at a time; a failed beat is logged once, by reason, until one lands.
// `closing()` on Quit disarms the watch; if it never lands, the kernel sees the pid gone and records an exit quietly.
import type { ApiResult } from "../src/api/contract";
import type { KernelConnection } from "./kernel-connection";

/** How often the main process beats. Mirrors `APP_HEARTBEAT_MS` in `kernel/src/console/app-watch.ts`. */
export const APP_HEARTBEAT_MS = 3_000;
export const APP_HEARTBEAT_PATH = "/app/heartbeat";

export interface AppHeartbeatDeps {
  readonly kernel: Pick<KernelConnection, "request">;
  readonly pid: number;
  /** Reasons only: never a token or a body. */
  readonly log: (line: string) => void;
  /** The kernel says a browser task is on (D230): `browser/kernel-link.ts` goes and asks it what to do. */
  readonly browserAsked?: () => void;
}

export interface AppHeartbeat {
  /** Ends the timer. */
  stop(): void;
  /** Stops beating and tells the kernel the app is closing (best effort: never throws). */
  closing(): Promise<void>;
}

function failure(result: ApiResult<unknown>): string {
  if ("connection" in result) return result.connection.state === "unreachable" ? `unreachable (${result.connection.reason})` : result.connection.state;
  return `HTTP ${result.status}`;
}

export function startAppHeartbeat(deps: AppHeartbeatDeps): AppHeartbeat {
  const { kernel, pid, log } = deps;
  let inFlight = false;
  let lastLogged: string | undefined;
  const send = async (body: { readonly pid: number; readonly closing?: true }): Promise<void> => {
    let line: string | undefined;
    try {
      const result = await kernel.request({ method: "POST", path: APP_HEARTBEAT_PATH, body });
      if (result.ok && (result.body as { readonly browser?: unknown } | null)?.browser === true) deps.browserAsked?.();
      if (!result.ok) line = `heartbeat failed: ${failure(result)}`;
    } catch (err) {
      line = `heartbeat failed (${err instanceof Error ? err.name : "error"})`;
    }
    if (line !== undefined && line !== lastLogged) log(line);
    lastLogged = line;
  };
  const tick = (): void => {
    if (inFlight) return;
    inFlight = true;
    void send({ pid }).finally(() => {
      inFlight = false;
    });
  };
  const timer = setInterval(tick, APP_HEARTBEAT_MS);
  timer.unref();
  tick();
  return {
    stop: () => clearInterval(timer),
    closing: async () => {
      clearInterval(timer);
      await send({ pid, closing: true });
    },
  };
}
