// Wright above other apps (D323): a small window that shows the talk while Studio is not in front. It is the same talk: Studio's
// own window has it (`src/shell/talk.ts`) and tells this file what to show, and a press here goes back there. Nothing here
// opens a microphone, and nothing here answers a card.
//
// - The window exists only while the setting is on, a talk runs and the owner hasn't hidden it. It shows only while Studio isn't in front.
// - Its page has a bridge of its own with three calls (`floating-preload.ts`), and the main process hears them from that page alone.
// - It never takes the keyboard: a click on Mute leaves the owner typing where they were. Only the menu's own line gives it the
//   keyboard, and Esc gives it back. On a Mac that needs a part of our own (`floating-native.ts`); without it nothing floats.
// - It is on every desktop, and not over an app that fills the screen.
import { BrowserWindow, app, ipcMain, screen } from "electron";
import type { BrowserWindowConstructorOptions, IpcMainInvokeEvent, Point } from "electron";
import { FLOATING_MICS, FLOATING_PRESSES, FLOATING_SETTINGS, FLOATING_STATES } from "../src/api/contract";
import type { FloatingPress, FloatingSettings, FloatingShown, FloatingWants } from "../src/api/contract";
import { DRAG_STEPS, FLOATING_BUTTONS } from "../src/floating/shape";
import type { DragStep, FloatingButton, FloatingView } from "../src/floating/shape";
import { CHANNELS, FLOATING_CHANNELS } from "./channels";
import { keepPlace, placeOf, readPlace, windowAt } from "./floating-place";
import type { Screen } from "./floating-place";
import type { FloatingNative } from "./floating-native";
import { createFloatingStore } from "./floating-settings";
import type { StudioWindow } from "./studio-window";

/** More than it has room for. The rest is in Studio. */
const WORDS_LIMIT = 200;
/** By then the page has drawn what it was told. */
const DRAWN_MS = 200;
const MAC = process.platform === "darwin";

/** The window's options. The protections are the main window's (`main.ts`). */
export function floatingOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    title: "Wright",
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    // The first click counts, although another app is in front.
    acceptFirstMouse: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // Its own size, whatever size the owner gave Studio's window.
      zoomFactor: 1,
      zoomMode: "isolated",
    },
  };
}

/** What Studio's window told of the talk, or `undefined` for anything else. */
export function parseShown(value: unknown): FloatingShown | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object") return undefined;
  const { state, mic, title, words, level, needs } = value as Record<string, unknown>;
  const [knownState, knownMic] = [FLOATING_STATES.find((s) => s === state), FLOATING_MICS.find((m) => m === mic)];
  if (knownState === undefined || knownMic === undefined || typeof title !== "string" || typeof words !== "string") return undefined;
  if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level > 5) return undefined;
  if (typeof needs !== "number" || !Number.isSafeInteger(needs) || needs < 0) return undefined;
  return { state: knownState, mic: knownMic, title: title.slice(0, WORDS_LIMIT), words: words.slice(0, WORDS_LIMIT), level, needs };
}

export interface FloatingMenuItem {
  readonly id: "floating" | "floating-keys";
  readonly label: string;
}

export interface Floating {
  /** Follows Studio's window: when it is in front, and when its talk is gone with its page. */
  attend(window: StudioWindow): void;
  /** Its lines in Studio's menu: none without a talk, or with the setting off. */
  menu(): readonly FloatingMenuItem[];
  press(id: FloatingMenuItem["id"]): void;
  /** Studio quits now: the window goes, and no other one opens while Studio's own windows close. */
  end(): void;
  /** Called when `menu` answers something new. */
  onMenu(changed: () => void): void;
}

export interface FloatingDeps {
  readonly dir: () => string;
  readonly page: string;
  readonly preload: string;
  /** Whether windows are shown at all: a test may hide them. */
  readonly shows: boolean;
  readonly studio: () => StudioWindow | undefined;
  readonly showStudio: () => void;
  /** Asked on a Mac only, and once. */
  readonly native: () => FloatingNative | undefined;
}

export function createFloating(deps: FloatingDeps): Floating {
  const store = createFloatingStore(deps.dir);
  let settings: FloatingSettings = FLOATING_SETTINGS;
  let shown: FloatingShown | null = null;
  /** The owner hid it, for this talk. */
  let hidden = false;
  let small = false;
  /** The owner uses it with the keyboard. */
  let keys = false;
  let float: BrowserWindow | undefined;
  /** Its page can draw. */
  let ready = false;
  let visible = false;
  let place = undefined as ReturnType<typeof readPlace>;
  let drag: { readonly from: Point; readonly at: Point } | undefined;
  let wants: FloatingWants = "off";
  let told = "";
  let menuChanged: () => void = () => undefined;
  const native = MAC ? (deps.native() ?? undefined) : undefined;
  let able = !MAC || native !== undefined;
  /** Studio quits. */
  let ended = false;

  const screens = (): Screen[] => {
    const main = screen.getPrimaryDisplay();
    return [main, ...screen.getAllDisplays().filter(({ id }) => id !== main.id)].map(({ id, workArea }) => ({ id, workArea }));
  };

  /** Whether the owner looks at Studio itself. On a Mac an open dialog of Studio's counts, which takes the focus from its window. */
  const inFront = (): boolean => {
    const window = deps.studio();
    if (window === undefined || window.isDestroyed()) return false;
    // With the keyboard at the floating window, macOS counts Studio as active too.
    return MAC ? !keys && app.isActive() && window.isVisible() && !window.isMinimized() : window.isFocused();
  };

  const toStudio = (channel: string, value: FloatingWants | FloatingPress): void => {
    const contents = deps.studio()?.webContents;
    if (contents !== undefined && !contents.isDestroyed()) contents.send(channel, value);
  };

  const layout = (): void => {
    if (float !== undefined && drag === undefined) float.setBounds(windowAt(place, screens(), small));
  };
  const draw = (): void => {
    if (float === undefined || shown === null || !ready) return;
    float.webContents.send(FLOATING_CHANNELS.view, { ...shown, small, keys } satisfies FloatingView);
  };

  const close = (): void => {
    const closing = float;
    float = drag = undefined;
    ready = visible = keys = false;
    for (const event of SCREEN_EVENTS) screen.off(event as "display-added", layout);
    if (closing !== undefined && !closing.isDestroyed()) closing.destroy();
  };

  const open = (): void => {
    const opened = new BrowserWindow(floatingOptions(deps.preload));
    // Electron listens to these itself, for pages with a `<webview>` in them. macOS may say that a window is hidden only after it is
    // gone, and Electron then throws in the main process: an error box, for a talk that ended. Before any listener of ours.
    for (const event of ["show", "hide", "minimize", "maximize", "restore"]) opened.removeAllListeners(event as "show");
    float = opened;
    place = readPlace(deps.dir());
    const { webContents } = opened;
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    webContents.on("will-navigate", (event) => event.preventDefault());
    webContents.ipc.handle(FLOATING_CHANNELS.press, (_event, button: unknown) => {
      const known = FLOATING_BUTTONS.find((b) => b === button);
      if (known !== undefined && float === opened) pressed(known);
    });
    webContents.ipc.handle(FLOATING_CHANNELS.drag, (_event, step: unknown) => {
      const known = DRAG_STEPS.find((s) => s === step);
      if (known !== undefined && float === opened) dragged(known);
    });
    // Without its page it would be a window nobody can use. The talk goes on, and the menu brings it back.
    webContents.on("render-process-gone", () => {
      if (float !== opened) return;
      hidden = true;
      sync();
    });
    opened.on("closed", () => {
      if (float === opened) close();
    });
    // The page says it, not the window: on a Mac a window of an app that isn't in front has no such event.
    webContents.on("blur", () => {
      if (float === opened && keys) keysOff(false);
    });
    // On every desktop of the owner's, but not on the one of an app that fills the screen.
    opened.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
    // Never one that takes the keyboard: then it doesn't float at all, and Settings says so.
    if (native !== undefined && !native.quiet(opened.getNativeWindowHandle())) {
      able = false;
      return close();
    }
    for (const event of SCREEN_EVENTS) screen.on(event as "display-added", layout);
    layout();
    webContents.once("did-finish-load", () => {
      if (float !== opened) return;
      ready = true;
      sync();
    });
    void opened.loadFile(deps.page).catch(() => undefined);
  };

  /** Makes everything as it should be now. */
  const sync = (): void => {
    if (!settings.on || !able || shown === null || hidden || ended) {
      if (float !== undefined) close();
    } else if (float === undefined) open();
    // Asked only while it matters.
    const on = settings.on && able;
    const front = on && inFront();
    const show = float !== undefined && ready && !front;
    if (float !== undefined && show !== visible) {
      visible = show;
      if (!show) {
        if (keys) keysOff(true);
        else float.hide();
      }
    }
    draw();
    if (float !== undefined && visible && deps.shows && !float.isVisible()) {
      float.showInactive();
      shadow();
    }
    const next: FloatingWants = !on ? "off" : front ? "front" : visible ? "seen" : "away";
    if (next !== wants) {
      wants = next;
      toStudio(CHANNELS.floatingWants, wants);
    }
    const menu = JSON.stringify(items());
    if (menu !== told) {
      told = menu;
      menuChanged();
    }
  };

  /** The shadow is macOS's own, and keeps the shape it was made for: made again once the page has drawn the new one. */
  const shadow = (): void => {
    const of = float;
    if (MAC) setTimeout(() => (of === undefined || of.isDestroyed() ? undefined : of.invalidateShadow()), DRAWN_MS);
  };

  const resize = (to: boolean): void => {
    if (small === to) return;
    small = to;
    layout();
    shadow();
  };

  const tell = (next: FloatingShown | null): void => {
    if (next !== null && shown === null) {
      hidden = false;
      small = settings.small;
    }
    // It opens by itself when something needs the owner. They can make it small again.
    if (next !== null && next.needs > (shown?.needs ?? 0)) resize(false);
    shown = next;
    sync();
  };

  /** The keyboard goes back to where it was. `back`: it hasn't gone anywhere by itself. */
  const keysOff = (back: boolean): void => {
    if (float === undefined) return;
    // A window that goes gives the keyboard back, and macOS gives it to the app in front only if the window still says then that it
    // doesn't activate its own app. Otherwise Studio's window gets it.
    if (back) float.hide();
    keys = false;
    native?.keys(float.getNativeWindowHandle(), false);
    float.setFocusable(false);
    if (back && visible && deps.shows) float.showInactive();
    draw();
  };
  const keysOn = (): void => {
    if (float === undefined || !visible) return;
    keys = true;
    float.setFocusable(true);
    // Electron's own way would bring Studio to the front.
    if (native !== undefined) native.keys(float.getNativeWindowHandle(), true);
    else {
      float.focus();
      float.webContents.focus();
    }
    draw();
  };

  const pressed = (button: FloatingButton): void => {
    switch (button) {
      case "open":
        deps.showStudio();
        // Another app is in front, and macOS brings Studio before it only when it is asked outright.
        if (MAC && deps.shows) app.focus({ steal: true });
        return;
      case "small":
      case "big":
        resize(button === "small");
        return draw();
      case "hide":
        hidden = true;
        return sync();
      case "keys-off":
        return keysOff(true);
      default:
        if (shown !== null && FLOATING_PRESSES.includes(button)) toStudio(CHANNELS.floatingPress, button);
    }
  };

  const dragged = (step: DragStep): void => {
    if (float === undefined) return;
    const { x, y } = screen.getCursorScreenPoint();
    if (step === "start") {
      const at = float.getBounds();
      drag = { from: { x, y }, at: { x: at.x, y: at.y } };
      return;
    }
    if (drag === undefined) return;
    const to = { x: drag.at.x + x - drag.from.x, y: drag.at.y + y - drag.from.y };
    if (step === "move") return float.setPosition(to.x, to.y);
    drag = undefined;
    place = placeOf(to, screens(), small) ?? place;
    if (place !== undefined) keepPlace(deps.dir(), place);
    layout();
  };

  const items = (): readonly FloatingMenuItem[] => {
    if (!settings.on || !able || shown === null) return [];
    if (hidden) return [{ id: "floating", label: "Show floating Wright" }];
    return [{ id: "floating", label: "Hide floating Wright" }, ...(visible ? [{ id: "floating-keys", label: "Use floating Wright with the keyboard" } as const] : [])];
  };

  const fromOwner = (event: IpcMainInvokeEvent): void => {
    if (event.sender !== deps.studio()?.webContents) throw new Error("refused");
  };
  const loaded = store.get().then((kept) => {
    settings = kept;
    sync();
  });
  ipcMain.handle(CHANNELS.floatingGet, async (event) => {
    fromOwner(event);
    await loaded;
    return able ? settings : null;
  });
  ipcMain.handle(CHANNELS.floatingSet, async (event, patch: unknown) => {
    fromOwner(event);
    await loaded;
    settings = await store.set(patch);
    sync();
    return settings;
  });
  ipcMain.handle(CHANNELS.floatingWantsGet, async (event) => {
    fromOwner(event);
    await loaded;
    return wants;
  });
  ipcMain.handle(CHANNELS.floatingTell, async (event, value: unknown) => {
    fromOwner(event);
    const next = parseShown(value);
    if (next !== undefined) tell(next);
  });
  if (MAC) for (const event of ["did-become-active", "did-resign-active"] as const) app.on(event as "did-become-active", sync);

  return {
    attend(window) {
      const events = ["focus", "blur", "show", "hide", "minimize", "restore"] as const;
      for (const event of events) window.on(event as "focus", sync);
      window.on("closed", () => tell(null));
      window.webContents.on("render-process-gone", () => tell(null));
      window.webContents.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) tell(null);
      });
    },
    menu: items,
    end() {
      ended = true;
      sync();
    },
    onMenu: (changed) => void (menuChanged = changed),
    press(id) {
      if (id === "floating-keys") return keysOn();
      hidden = !hidden;
      sync();
    },
  };
}

const SCREEN_EVENTS = ["display-added", "display-removed", "display-metrics-changed"] as const;
