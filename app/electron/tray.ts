// The menu-bar tray (item 17): a glyph for the kernel's state (the app icon's
// Möbius ribbon, drawn by `tray-glyph.ts`), the pending approval count beside
// it, and a menu with the status line, Open, Pause all (or Unpause), Kill
// switch… (confirmed), Resume and Quit.
//
// The lifecycle the owner chose: closing the window leaves the tray running,
// Quit is in the tray, and there is no autostart. Quit only quits the app: the
// kernel is a separate daemon and keeps running (D11), so nothing here sends a
// kernel call on Quit or `before-quit`.
//
// What it shows is only what the kernel said. State is re-read (`GET /status`,
// `GET /approvals`) on start, after each action's answer, on each frame of the
// tray's own feed, and on a slow poll while that feed is down. An action's
// answer never sets the state (no optimistic flip): the glyph reads `paused`
// only after a `GET /status` says `paused: true`.
//
// Every answer is an untrusted shape: a body that fails its check is a failed
// read (the state stays as last read, the reason is logged, nothing throws).
// While the latest read has failed, the status line and the tooltip say so
// ("kernel not reached (last: …)") until a read answers again: a last-read
// state is never shown as if it were live.
//
// Feed frames are throttled: at most one re-read per `TRAY_FEED_THROTTLE_MS`
// (the first frame reads at once, later ones fold into one trailing read), and
// a heartbeat that does not advance the cursor reads nothing.
import { Menu, Tray, app, clipboard, dialog, nativeImage } from "electron";
import type { MenuItemConstructorOptions, NativeImage } from "electron";
import type { ApiResult, FeedRelayFrame, StatusBody } from "../src/api/contract";
import { MENUBAR_DOTS, MENUBAR_WORDS, TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL, menubarState } from "../src/screens/menubar/state";
import type { MenubarDotState, TrayItemId, TrayModel, TrayModelItem, TrayModelState, TraySeam } from "../src/screens/menubar/state";
import type { FeedHandle, KernelConnection } from "./kernel-connection";
import { NOT_ALL_STOPPED, notStoppedFailure } from "../src/screens/menubar/not-stopped";
import { createFailureLog } from "../src/components/Failure/failure-log";
import { type Failure, failureOf, reportText } from "../src/components/Failure/failure-model";
import { GLYPH_SCALE, glyphBitmap } from "./tray-glyph";
import type { GlyphState } from "./tray-glyph";
import { createBrowserSign } from "./browser-sign";
import type { Floating } from "./floating";
import { onThemeChange, taskbarIsDark } from "./window-frame";

export interface TrayDeps {
  /** The main process's kernel connection (the tray's calls go through it, like every call). */
  readonly kernel: KernelConnection;
  /** Show (or create) the main window. */
  readonly showWindow: () => void;
  /** Show the main window at the Browser screen. */
  readonly showBrowser: () => void;
  /** Windows: its taskbar recolours no picture, shows no text beside one, and opens the app on a plain click. */
  readonly windows?: boolean;
  /** Wright above other apps (D323): its lines are in the menu during a talk. */
  readonly floating?: Floating;
}

/** How often the tray re-reads, and retries its feed, while the feed is down. */
export const TRAY_POLL_MS = 10_000;

/** At most one re-read per this many ms from feed frames (the window store's `REFETCH_THROTTLE_MS`). */
export const TRAY_FEED_THROTTLE_MS = 250;

/** The tray's writes, as the owner knows them. */
const ACTIONS = Object.freeze({ "/pause": "Pause all", "/unpause": "Unpause", "/stop-all": "The kill switch", "/resume": "Resume", "/browser/tasks/:id/stop": "Stop the browser task" } as const);

/** The kill confirm's buttons: Cancel is the default and the cancel answer. */
export const KILL_CONFIRM_BUTTONS = Object.freeze(["Cancel", "Engage kill switch"] as const);
const KILL_CONFIRM_CANCEL = 0;
const KILL_CONFIRM_ENGAGE = 1;

/** The failure box's buttons: OK closes it, the other shows the actual error (D240). */
export const FAILURE_BUTTONS = Object.freeze(["OK", "Show the actual error"] as const);
const FAILURE_SHOW = 1;

const STATE_WORD_UNKNOWN = "kernel not reached";

// ---- shape checks (every kernel answer is untrusted) ---------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The parts of a `GET /status` body the tray reads, checked before use. */
function isStatusBody(body: unknown): body is StatusBody {
  if (!isRecord(body)) return false;
  const kill = body.kill_switch;
  if (!isRecord(kill) || typeof kill.engaged !== "boolean") return false;
  if (body.paused !== undefined && typeof body.paused !== "boolean") return false;
  if (!Array.isArray(body.sessions) || !Array.isArray(body.cap_state)) return false;
  return body.cap_state.every((account: unknown) => isRecord(account) && Array.isArray(account.limits) && account.limits.every((limit: unknown) => isRecord(limit)));
}

/** The pending count in a `GET /approvals` body, or `undefined` when the body is not that shape. */
function pendingCount(body: unknown): number | undefined {
  if (!isRecord(body) || !Array.isArray(body.approvals)) return undefined;
  return body.approvals.filter((a: unknown) => isRecord(a) && a.status === "pending").length;
}

/** The running browser task in a `GET /browser/tasks` body: null for none, `undefined` when the body is not that shape. */
function runningTask(body: unknown): { readonly id: number; readonly agent: string } | null | undefined {
  if (!isRecord(body) || !Array.isArray(body.tasks)) return undefined;
  if (body.running === null) return null;
  const task: unknown = body.tasks.find((one: unknown) => isRecord(one) && one.id === body.running);
  return isRecord(task) && typeof task.id === "number" && typeof task.agent === "string" ? { id: task.id, agent: task.agent } : undefined;
}

/** Why a call failed, in words safe to log: a status or a connection reason, never a body. */
function failure(result: ApiResult<unknown>): string {
  if ("connection" in result) return result.connection.state === "unreachable" ? `unreachable (${result.connection.reason})` : result.connection.state;
  return `HTTP ${result.status}`;
}

// ---- the icon --------------------------------------------------------------------------

/** The glyph each dot state draws as. The kill switch is a stop, so `failed` is the cut ribbon. */
const GLYPHS: Readonly<Record<MenubarDotState, GlyphState>> = {
  idle: "idle",
  working: "working",
  waiting: "waiting",
  paused: "paused",
  failed: "killed",
};

type Bitmap = ReturnType<typeof glyphBitmap>;

/** The glyph's still frame as a template image: black with alpha, which macOS recolours for the bar and the highlight. */
function glyphImage({ buffer, size }: Bitmap): NativeImage {
  const image = nativeImage.createFromBitmap(buffer, { width: size, height: size, scaleFactor: GLYPH_SCALE });
  image.setTemplateImage(true);
  return image;
}

/** The sizes Windows asks for: 16 points at 100, 125, 150, 200 and 300 percent. */
const WINDOWS_SCALES = [1, 1.25, 1.5, 2, 3] as const;
const WINDOWS_POINTS = 16;

/** The glyph's thin lines fade when drawn this small. */
const WINDOWS_STRENGTH = 1.5;

/**
 * The same still frame in white for a dark taskbar and black for a light one. Windows multiplies a tray picture's colour
 * by its alpha itself, so the white is whole here: already multiplied, as Electron's bitmaps are, it comes out grey.
 */
function windowsGlyphImage({ buffer, size }: Bitmap, dark: boolean): NativeImage {
  const drawn = nativeImage.createFromBitmap(buffer, { width: size, height: size });
  const image = nativeImage.createEmpty();
  for (const scaleFactor of WINDOWS_SCALES) {
    const side = Math.round(WINDOWS_POINTS * scaleFactor);
    const pixels = drawn.resize({ width: side, height: side, quality: "best" }).toBitmap();
    for (let i = 0; i < pixels.length; i += 4) {
      pixels.fill(dark ? 255 : 0, i, i + 3);
      pixels[i + 3] = Math.min(255, Math.round((pixels[i + 3] ?? 0) * WINDOWS_STRENGTH));
    }
    image.addRepresentation({ scaleFactor, width: side, height: side, buffer: pixels });
  }
  return image;
}

// ---- the tray --------------------------------------------------------------------------

/** Held so the native tray is never garbage-collected (which would remove it). */
let tray: Tray | undefined;

/** The state with how many wait, which the Mac shows beside its glyph. */
const withCount = (state: TrayModelState, word: string, pending: number): string => `${state === "waiting" ? "" : `${word} · `}${pending} waiting on you`;

/** Whether the owner has a tray to open and quit Studio from. */
export const trayShown = (): boolean => tray !== undefined;

/**
 * Creates the tray and starts reading the kernel. Never throws: a tray the platform cannot show still keeps its model.
 * Returns a stop that ends its timers and feed (the app keeps its tray for its lifetime; a test stops each one, so no
 * poll or feed outlives it).
 */
export function createTray(deps: TrayDeps): () => void {
  const { kernel, windows = false } = deps;
  const pictureOf = (bitmap: Bitmap): NativeImage => (windows ? windowsGlyphImage(bitmap, taskbarIsDark()) : glyphImage(bitmap));
  const imageOf = (state: GlyphState): NativeImage => pictureOf(glyphBitmap(state, 0, true));
  // Reasons only: never a token, never a response body. A repeated reason is logged once.
  const lastLogged = new Map<string, string>();
  const log = (key: string, line: string): void => {
    if (lastLogged.get(key) === line) return;
    lastLogged.set(key, line);
    console.warn(`loomwright-studio: tray: ${line}`);
  };
  const logged = (key: string): void => void lastLogged.delete(key);

  let status: StatusBody | undefined;
  let pending = 0;
  /** The latest `/status` or `/approvals` read failed: what is shown is the last state read, not a live one. */
  let staleRead = false;
  const busy = new Set<TrayItemId>();

  // ---- the model, and the native tray that renders it ----

  const model = (): TrayModel => {
    const state: TrayModelState = status === undefined ? "unknown" : menubarState(status, pending);
    const word = state === "unknown" ? STATE_WORD_UNKNOWN : staleRead ? `${STATE_WORD_UNKNOWN} (last: ${MENUBAR_WORDS[state]})` : MENUBAR_WORDS[state];
    const paused = status?.paused === true;
    const killed = status?.kill_switch.engaged === true;
    const items: TrayModelItem[] = [
      { id: "status", label: `${word} · ${pending} waiting on you`, enabled: false },
      { id: "open", label: "Open Loomwright Studio", enabled: true },
      ...(deps.floating?.menu() ?? []).map((item) => ({ ...item, enabled: true })),
      paused ? { id: "unpause", label: "Unpause", enabled: true } : { id: "pause-all", label: "Pause all", enabled: true },
      { id: "kill-switch", label: "Kill switch…", enabled: !killed },
      { id: "resume", label: "Resume", enabled: killed || paused },
      { id: "quit", label: "Quit Loomwright Studio", enabled: true },
    ];
    return { state, stale: state !== "unknown" && staleRead, count: pending, title: pending > 0 ? String(pending) : "", tooltip: `Loomwright Studio: ${windows && pending > 0 ? withCount(state, word, pending) : word}`, items };
  };

  // ---- the glyph: one still image per state, set only when the state changes ----
  //
  // D112: never a frame loop. `setImage` on a macOS status item is a synchronous scene update on the main thread
  // (`-[NSStatusItemScene updateSettings:transition:]`, which waits on the window server). Called ~15 times a second
  // for a moving glyph, one of those waits never returned on 2026-12-16 and froze the whole app; a still image per
  // state cuts that exposure to one call per state change. The states stay apart by shape and strength.

  let glyph: GlyphState | undefined;
  const showGlyph = (next: GlyphState): void => {
    if (tray === undefined || next === glyph) return;
    try {
      tray.setImage(imageOf(next));
      // Only once it is on screen: a failed set is tried again on the next render that changes the model.
      glyph = next;
    } catch (err) {
      log("render", `could not update the menu-bar icon (${err instanceof Error ? err.name : "error"})`);
    }
  };

  const sign = createBrowserSign({
    show: deps.showBrowser,
    stop: (task) => act("/browser/tasks/:id/stop", { id: task }),
    image: pictureOf,
    windows,
    log: (line) => log("browser-sign", line),
  });

  let stopped = false;
  let rendered = "";
  const render = (): void => {
    if (stopped) return;
    const current = model();
    const key = JSON.stringify(current);
    if (key === rendered || tray === undefined) return;
    rendered = key;
    try {
      showGlyph(GLYPHS[current.state === "unknown" ? "idle" : MENUBAR_DOTS[current.state]]);
      tray.setTitle(current.title);
      tray.setToolTip(current.tooltip);
      const template: MenuItemConstructorOptions[] = [];
      for (const [i, item] of current.items.entries()) {
        template.push({ id: item.id, label: item.label, enabled: item.enabled, click: () => void press(item.id) });
        const floats = item.id.startsWith("floating") && current.items[i + 1]?.id.startsWith("floating") !== true;
        if (item.id === "status" || item.id === "resume" || floats) template.push({ type: "separator" });
      }
      tray.setContextMenu(Menu.buildFromTemplate(template));
    } catch (err) {
      log("render", `could not update the menu-bar icon (${err instanceof Error ? err.name : "error"})`);
    }
  };

  // ---- reads (single flight, coalesced) ----

  const read = async <T>(path: "/status" | "/approvals" | "/browser/tasks" | "/agents", check: (body: unknown) => T | undefined): Promise<T | undefined> => {
    let result: ApiResult<unknown>;
    try {
      result = await kernel.request({ method: "GET", path });
    } catch (err) {
      log(path, `GET ${path} failed (${err instanceof Error ? err.name : "error"})`);
      return undefined;
    }
    if (!result.ok) {
      log(path, `GET ${path} failed: ${failure(result)}`);
      return undefined;
    }
    const value = check(result.body);
    if (value === undefined) {
      log(path, `GET ${path} answered a body of the wrong shape`);
      return undefined;
    }
    logged(path);
    return value;
  };

  let named: { readonly agent: string; readonly name: string } | undefined;
  /** A member's name for the globe, read once for each that works. */
  const nameOf = async (agent: string): Promise<string> => {
    if (named?.agent === agent) return named.name;
    const name = await read("/agents", (body) => {
      const found: unknown = isRecord(body) && Array.isArray(body.agents) ? body.agents.find((one: unknown) => isRecord(one) && one.id === agent) : undefined;
      return isRecord(found) && typeof found.display_name === "string" ? found.display_name : undefined;
    });
    if (name !== undefined) named = { agent, name };
    return name ?? (agent === "wright" ? "Wright" : agent);
  };

  const readOnce = async (): Promise<void> => {
    const [nextStatus, nextPending, task] = await Promise.all([
      read("/status", (body) => (isStatusBody(body) ? body : undefined)),
      read("/approvals", pendingCount),
      read("/browser/tasks", runningTask),
    ]);
    if (nextStatus !== undefined) status = nextStatus;
    if (nextPending !== undefined) pending = nextPending;
    staleRead = nextStatus === undefined || nextPending === undefined;
    render();
    // A read that failed says nothing about the task, so the globe stays as it was.
    if (task === undefined || stopped) return;
    const name = task === null ? undefined : await nameOf(task.agent);
    if (!stopped) sign.set(task === null || name === undefined ? undefined : { id: task.id, name });
  };

  let reading: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  /** Settles after a read that started after this call. At most one read runs, and one more waits. */
  const refresh = (): Promise<void> => {
    if (reading === undefined) {
      reading = readOnce()
        .catch(() => undefined)
        .finally(() => {
          reading = undefined;
        });
      return reading;
    }
    queued ??= reading.then(() => {
      queued = undefined;
      return refresh();
    });
    return queued;
  };

  // ---- the feed (single flight: never a second `openFeed` while one is pending) ----

  let feed: FeedHandle | undefined;
  let feedOpening = false;
  let feedGeneration = 0;
  let cursor = 0;

  // A throttle for feed-driven reads: never more than one per window, and never a lost last frame. The window is a
  // timer started with each read, never arithmetic on `Date.now()`: that is the wall clock, and a backward step (a
  // manual change, an NTP step after wake) would hold every read for the size of the jump (the store's `pump` does
  // the same, `src/store/store.ts`).
  let feedWindow: ReturnType<typeof setTimeout> | undefined;
  /** A frame arrived inside the open window: one read is owed when it closes. */
  let feedOwed = false;
  const readAndOpenWindow = (): void => {
    feedOwed = false;
    feedWindow = setTimeout(() => {
      feedWindow = undefined;
      if (feedOwed) readAndOpenWindow();
    }, TRAY_FEED_THROTTLE_MS);
    feedWindow.unref();
    void refresh();
  };
  const refreshFromFeed = (): void => {
    if (feedWindow !== undefined) {
      feedOwed = true;
      return;
    }
    readAndOpenWindow();
  };

  const openFeed = (): void => {
    if (feedOpening || feed !== undefined) return;
    feedOpening = true;
    feedGeneration += 1;
    const mine = feedGeneration;
    const onFrame = (frame: FeedRelayFrame): void => {
      if (mine !== feedGeneration) return;
      // A reply being written changes nothing the menu bar shows.
      if (frame.type === "reply_text") return;
      if (frame.type === "closed") {
        feed = undefined;
        feedGeneration += 1;
        log("feed", `feed closed (${frame.code})`);
      } else if (frame.type === "event" && Number.isSafeInteger(frame.id) && frame.id > cursor) {
        cursor = frame.id;
      } else if (frame.type === "heartbeat") {
        // A heartbeat that does not advance the cursor says nothing changed: no read.
        if (!Number.isSafeInteger(frame.latest_id) || frame.latest_id <= cursor) return;
        cursor = frame.latest_id;
      }
      refreshFromFeed();
    };
    let opening: ReturnType<KernelConnection["openFeed"]>;
    try {
      opening = kernel.openFeed(cursor, onFrame);
    } catch (err) {
      feedOpening = false;
      log("feed", `could not open the feed (${err instanceof Error ? err.name : "error"})`);
      return;
    }
    opening.then(
      (opened) => {
        feedOpening = false;
        if (mine !== feedGeneration) {
          // Closed while opening: the handle is not kept.
          opened.handle?.close();
          return;
        }
        if (opened.handle === undefined) {
          log("feed", `feed not open: ${opened.state.state === "unreachable" ? `unreachable (${opened.state.reason})` : opened.state.state}`);
          return;
        }
        logged("feed");
        feed = opened.handle;
        void failures.flush();
      },
      (err: unknown) => {
        feedOpening = false;
        log("feed", `could not open the feed (${err instanceof Error ? err.name : "error"})`);
      },
    );
  };

  const poll = setInterval(() => {
    if (feed !== undefined) return;
    void refresh();
    openFeed();
  }, TRAY_POLL_MS);
  poll.unref();

  // ---- actions ----

  const failures = createFailureLog(kernel);

  /** An action's call. Its answer only triggers a re-read: it never sets the state. */
  const act = async (path: keyof typeof ACTIONS, params?: { readonly id: number }): Promise<void> => {
    let result: ApiResult<unknown> | undefined;
    try {
      result = await kernel.request({ method: "POST", path, ...(params === undefined ? {} : { params }) });
    } catch (err) {
      log(`POST ${path}`, `POST ${path} failed (${err instanceof Error ? err.name : "error"})`);
    }
    if (result !== undefined && !result.ok) log(`POST ${path}`, `POST ${path} failed: ${failure(result)}`);
    else if (result !== undefined) logged(`POST ${path}`);
    if (result?.ok !== true) {
      const failure = failureOf(result, { action: ACTIONS[path], request: `POST ${path}`, undone: "nothing changed", check: "The menu shows where it stands once the kernel answers." });
      failures.keep(failure.report);
      // Not awaited: the menu goes on working while the box is open.
      void tell(failure);
    } else if (path === "/stop-all") {
      const left = notStoppedFailure(result.body);
      if (left !== undefined) {
        failures.keep(left.report);
        void tell(left, NOT_ALL_STOPPED);
      }
    }
    await refresh();
  };

  /** Says what failed, in a box of its own: the tray has no other place, and a kill switch that didn't work must be seen. */
  const tell = async ({ text, report }: Failure, title?: string): Promise<void> => {
    const message = title !== undefined ? title : report.happened === "no" ? `${report.action} didn't go through.` : `${report.action} may not have gone through.`;
    try {
      const { response } = await dialog.showMessageBox({ type: "warning", message, detail: text, buttons: [...FAILURE_BUTTONS], defaultId: 0, cancelId: 0, noLink: true });
      if (response !== FAILURE_SHOW) return;
      const shown = await dialog.showMessageBox({ type: "info", message: "The actual error", detail: reportText(report), buttons: ["OK", "Copy"], defaultId: 0, cancelId: 0, noLink: true });
      if (shown.response === 1) clipboard.writeText(reportText(report));
    } catch (err) {
      log("failure", `the failure box could not open (${err instanceof Error ? err.name : "error"})`);
    }
  };

  const killSwitch = async (): Promise<void> => {
    let response: number;
    try {
      ({ response } = await dialog.showMessageBox({
        type: "warning",
        message: "Engage the kill switch?",
        detail: "Every running session is stopped and no new work starts until you choose Resume. The kernel keeps running.",
        buttons: [...KILL_CONFIRM_BUTTONS],
        defaultId: KILL_CONFIRM_CANCEL,
        cancelId: KILL_CONFIRM_CANCEL,
        noLink: true,
      }));
    } catch (err) {
      log("kill-switch", `the kill confirm could not open (${err instanceof Error ? err.name : "error"})`);
      return;
    }
    if (response !== KILL_CONFIRM_ENGAGE) return;
    await act("/stop-all");
  };

  const run = (id: TrayItemId): Promise<void> => {
    switch (id) {
      case "open":
        deps.showWindow();
        return Promise.resolve();
      case "quit":
        // The app only: the kernel keeps running (D11).
        app.quit();
        return Promise.resolve();
      case "pause-all":
        return act("/pause");
      case "unpause":
        return act("/unpause");
      case "resume":
        return act("/resume");
      case "kill-switch":
        return killSwitch();
      case "floating":
      case "floating-keys":
        deps.floating?.press(id);
        return Promise.resolve();
      case "status":
        return Promise.resolve();
    }
  };

  /** Presses `id` if the current menu has it enabled. The same item pressed again while its call runs does nothing. */
  const press = async (id: string): Promise<void> => {
    const item = model().items.find((i) => i.id === id);
    if (item === undefined || !item.enabled || busy.has(item.id)) return;
    busy.add(item.id);
    try {
      await run(item.id);
    } catch (err) {
      log(item.id, `${item.id} failed (${err instanceof Error ? err.name : "error"})`);
    } finally {
      busy.delete(item.id);
    }
  };

  // ---- start ----

  try {
    tray = new Tray(imageOf("idle"));
    glyph = "idle";
    // A right click opens the menu by itself.
    if (windows) tray.on("click", () => deps.showWindow());
  } catch (err) {
    // A platform that cannot show a tray (a headless CI) keeps the model and the seam.
    tray = undefined;
    log("tray", `the menu-bar icon is not available (${err instanceof Error ? err.name : "error"})`);
  }
  render();

  if (!app.isPackaged && process.env[TRAY_SEAM_ENV] === "1") {
    const seam: TraySeam = { model, click: press, browser: sign.model, clickBrowser: sign.press };
    (globalThis as Record<string, unknown>)[TRAY_SEAM_GLOBAL] = seam;
  }

  deps.floating?.onMenu(render);
  openFeed();
  void refresh();

  // The owner changed the taskbar's colour: the same glyph again, in the other one.
  const repaint = (): void => {
    const shown = glyph;
    glyph = undefined;
    if (shown !== undefined) showGlyph(shown);
    sign.repaint();
  };
  const unfollow = windows ? onThemeChange(repaint) : undefined;

  return () => {
    unfollow?.();
    // A read still in flight renders nothing after this.
    stopped = true;
    sign.end();
    if (feedWindow !== undefined) clearTimeout(feedWindow);
    feedWindow = undefined;
    clearInterval(poll);
    // A feed still opening closes its handle when it lands; an open one is closed now.
    feedGeneration += 1;
    feed?.close();
    feed = undefined;
  };
}
