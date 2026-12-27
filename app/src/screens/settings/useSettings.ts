// The reads behind Settings: `GET /settings` (the kernel's view, read on mount and on
// demand), the app's own preferences (`window.api.prefs`, the main process's, which
// need no kernel), and the away setting's `GET /away` (D51, `useAwayRead`), a separate
// read so the settings view's shape does not change.
//
// The kernel's answer is a `Reply` (`../schedules/model.ts`): the bridge's "kernel
// unreachable" (status 0) stays apart from a refusal, because an unreachable kernel is
// never "nothing to show". A thrown IPC call is a `failed` reply, never an exception. The
// last `ok` view is kept until a newer one lands, so a refetch never empties the screen, and it is remembered
// per bridge (`./lastKnown.ts`) so a screen that mounts again while the kernel is down starts from it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { AppPreferences, AppPreferencesPatch, AwayResponse, SettingsResponse, StudioBridge } from "../../api/contract";
import { NO_ANSWER_TEXT, NOT_READ, type Read, type Reply, nextRead, replyOf } from "../schedules/model";
import { getLastView, setLastView } from "./lastKnown";
import { type SettingsView, viewReply } from "./model";

/** `GET /settings`, as a reply holding the view of its known fields. */
export async function readSettings(api: StudioBridge): Promise<Reply<SettingsView>> {
  try {
    return viewReply(replyOf(await api.request<SettingsResponse>({ method: "GET", path: "/settings" })));
  } catch {
    // The IPC call itself failed (no answer from the main process): said as such, never swallowed.
    return { kind: "failed", message: NO_ANSWER_TEXT };
  }
}

/**
 * `GET /settings`: on mount and on demand. The last `ok` view is kept until a newer one lands; an answer older than the
 * latest request is dropped. A mount starts from the last `ok` view this window read (`lastOk` only, `latest` stays
 * undefined, so the mount still reads), and every `ok` answer that lands is remembered for the next mount.
 */
export function useSettingsRead(api: StudioBridge): { readonly read: Read<SettingsView>; readonly refetch: () => void } {
  const [read, setRead] = useState<Read<SettingsView>>(() => {
    const remembered = getLastView(api);
    return remembered === undefined ? NOT_READ : { latest: undefined, lastOk: remembered };
  });
  const generation = useRef(0);

  const refetch = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void readSettings(api).then((reply) => {
      if (generation.current !== mine) return;
      if (reply.kind === "ok") setLastView(api, reply.body);
      setRead((prev) => nextRead(prev, reply));
    });
  }, [api]);

  useEffect(() => {
    refetch();
    return () => {
      // The answer in flight is dropped once the screen unmounts.
      generation.current += 1;
    };
  }, [refetch]);

  return { read, refetch };
}

/** `GET /away` (D51) as a reply; a thrown IPC call is a `failed` reply, never an exception. */
export async function readAway(api: StudioBridge): Promise<Reply<AwayResponse>> {
  try {
    return replyOf(await api.request<AwayResponse>({ method: "GET", path: "/away" }));
  } catch {
    return { kind: "failed", message: NO_ANSWER_TEXT };
  }
}

/**
 * `GET /away`: on mount (unless `offline`), again when `offline` clears, and on demand. `latest` is the newest answer;
 * an answer older than the latest request is dropped, and so is one landing after unmount. The section parses the
 * body itself (`parseAway` in `./AwaySection.tsx`).
 */
export function useAwayRead(api: StudioBridge, offline: boolean): { readonly latest: Reply<AwayResponse> | undefined; readonly refetch: () => void } {
  const [latest, setLatest] = useState<Reply<AwayResponse> | undefined>(undefined);
  const generation = useRef(0);

  const refetch = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void readAway(api).then((reply) => {
      if (generation.current === mine) setLatest(reply);
    });
  }, [api]);

  useEffect(() => {
    if (!offline) refetch();
  }, [offline, refetch]);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  return { latest, refetch };
}

/** The app's preferences one control changes. */
export type PrefKey = "login" | "notifications" | "theme";

export interface Preferences {
  /** The bridge has a `prefs` member at all (a bridge without one cannot read or change them). */
  readonly available: boolean;
  /** What the main process last reported; `undefined` until it answered. */
  readonly prefs: AppPreferences | undefined;
  /** A call to the main process failed (no answer). */
  readonly failed: boolean;
  /** The last launch-at-login change was asked and the OS read-back says it did not take. */
  readonly loginRefused: boolean;
  /** The controls whose change is in flight. */
  readonly busy: ReadonlySet<PrefKey>;
  /** Apply `patch` for `key`; one change per control at a time. The answer is the state read back from the main process. */
  readonly change: (key: PrefKey, patch: AppPreferencesPatch) => Promise<void>;
  /** Reveal the main process's own data folder in Finder; `false` when it could not be opened. Sends no path. */
  readonly reveal: () => Promise<boolean>;
}

export function usePreferences(api: StudioBridge): Preferences {
  const bridge = api.prefs;
  const [prefs, setPrefs] = useState<AppPreferences | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [loginRefused, setLoginRefused] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<PrefKey>>(new Set());
  const inFlight = useRef(new Set<PrefKey>());
  const waitingTheme = useRef<AppPreferencesPatch | undefined>(undefined);

  useEffect(() => {
    if (bridge === undefined) return;
    let current = true;
    bridge.get().then(
      (answer) => {
        if (current) setPrefs(answer);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [bridge]);

  const change = useCallback(
    async (key: PrefKey, patch: AppPreferencesPatch): Promise<void> => {
      if (bridge === undefined) return;
      if (inFlight.current.has(key)) {
        // A switch pressed twice would send the same value again. A theme is a new choice: the last one goes next.
        if (key === "theme") waitingTheme.current = patch;
        return;
      }
      inFlight.current.add(key);
      setBusy(new Set(inFlight.current));
      try {
        let next = await bridge.set(patch);
        while (key === "theme" && waitingTheme.current !== undefined) {
          const waiting = waitingTheme.current;
          waitingTheme.current = undefined;
          // Shown even if the next one fails: this one is saved.
          setPrefs(next);
          next = await bridge.set(waiting);
        }
        setPrefs(next);
        setFailed(false);
        if (patch.launchAtLogin !== undefined) setLoginRefused(next.launchAtLogin.enabled !== patch.launchAtLogin);
      } catch {
        setFailed(true);
      } finally {
        if (key === "theme") waitingTheme.current = undefined;
        inFlight.current.delete(key);
        setBusy(new Set(inFlight.current));
      }
    },
    [bridge],
  );

  const reveal = useCallback(async (): Promise<boolean> => {
    try {
      return (await bridge?.revealDataDir()) === true;
    } catch {
      return false;
    }
  }, [bridge]);

  return { available: bridge !== undefined, prefs, failed, loginRefused, busy, change, reveal };
}
