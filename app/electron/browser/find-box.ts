// The box of Find (D315): a small view of Studio's own that lies over the page, and is only as large as the box. What Studio draws over a
// page elsewhere puts the page below, where it takes no click; here the page stays live. It is a process of its own that no page reaches, and
// what the owner types in it goes to the main process and to no page.
import { WebContentsView } from "electron";
import type { Input, Rectangle, WebContents } from "electron";
import { FIND_CHANNELS } from "../../src/find/bridge";
import type { FindState } from "../../src/find/bridge";
import type { StudioWindow } from "../studio-window";

/** In the points of Studio's window at 100%. */
const SIZE = { width: 260, height: 32 };
const [ROOM_ABOVE, ROOM_BESIDE, ROOM_AROUND] = [4, 8, 8];

/** Above everything; or, with something of Studio's over it, above the page that lies lowest (1), or below all (0). */
export type FindLayer = "top" | 0 | 1;
export interface FindBox {
  /** `again`: the page was just put on top. */
  readonly put: (at: Rectangle, zoom: number, layer: FindLayer, again: boolean) => void;
  readonly hide: () => void;
  /** Gives it the keyboard. */
  readonly focus: () => void;
  readonly tell: (state: FindState) => void;
  readonly end: () => void;
}
export interface FindBoxEvents {
  /** What its page sent. Not checked. */
  readonly act: (raw: unknown) => void;
  readonly key: (event: { preventDefault(): void }, input: Input) => void;
  readonly focused: () => void;
  /** A mouse button went down in it. */
  readonly pressed: () => void;
  /** Its process is gone. */
  readonly gone: () => void;
}
export type MakeFindBox = (window: StudioWindow, events: FindBoxEvents) => FindBox;

const meet = (a: Rectangle, b: Rectangle): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Where the box goes: under the address row at the window's right, or beside or under the place that was found, if it would lie over that.
 * All in the window's own points. `right`: the window's edge.
 */
export function findPlace(page: Rectangle, right: number, zoom: number, match?: Rectangle): Rectangle {
  const [beside, around] = [ROOM_BESIDE * zoom, ROOM_AROUND * zoom];
  const height = Math.round(SIZE.height * zoom);
  const width = Math.round(Math.min(SIZE.width * zoom, right - page.x - 2 * beside));
  const usual = { x: Math.round(right - beside - width), y: Math.round(page.y + ROOM_ABOVE * zoom), width, height };
  if (match === undefined) return usual;
  // Where it was before the page scrolls up to it. After that it is in the middle, or anywhere above it where the page begins.
  if (match.y < page.y) {
    if (match.x - around >= usual.x + width || match.x + match.width + around <= usual.x) return usual;
    const left = Math.floor(match.x - around - width);
    return left >= page.x + around ? { ...usual, x: left } : { ...usual, y: Math.max(usual.y, Math.floor(page.y + page.height - around - height)) };
  }
  const kept = { x: match.x - around, y: match.y - around, width: match.width + 2 * around, height: match.height + 2 * around };
  if (!meet(kept, usual)) return usual;
  const left = { ...usual, x: Math.floor(kept.x - width) };
  if (left.x >= page.x + around) return left;
  const under = { ...usual, y: Math.ceil(kept.y + kept.height) };
  return under.y + height <= page.y + page.height - around ? under : usual;
}

/** `load` opens its page. `menu` adds the right-click menu that Studio's other fields have. */
export function createFindBox(preload: string, load: (contents: WebContents) => void, menu: (contents: WebContents) => void): MakeFindBox {
  return (window, { act, key, focused, pressed, gone }) => {
    const view = new WebContentsView({ webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false } });
    const { webContents: contents } = view;
    let last: FindState | undefined;
    let lies: FindLayer | undefined;
    view.setBackgroundColor("#00000000");
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("before-input-event", key);
    contents.on("before-mouse-event", (_event, { type }) => void (type === "mouseDown" && pressed()));
    contents.on("focus", focused);
    contents.on("render-process-gone", gone);
    contents.ipc.on(FIND_CHANNELS.act, (_event, raw: unknown) => act(raw));
    contents.ipc.on(FIND_CHANNELS.ready, () => last !== undefined && contents.send(FIND_CHANNELS.state, last));
    menu(contents);
    load(contents);
    const there = (): boolean => !contents.isDestroyed() && !window.isDestroyed();
    return {
      put: (at, zoom, layer, again) => {
        if (!there()) return;
        if (lies !== layer || again) {
          if (layer === "top") window.contentView.addChildView(view);
          else window.contentView.addChildView(view, layer);
          lies = layer;
        }
        if (contents.getZoomFactor() !== zoom) contents.setZoomFactor(zoom);
        view.setBounds(at);
      },
      hide: () => {
        if (lies === undefined || window.isDestroyed()) return;
        lies = undefined;
        window.contentView.removeChildView(view);
      },
      focus: () => void (there() && contents.focus()),
      tell: (state) => {
        last = state;
        if (there()) contents.send(FIND_CHANNELS.state, state);
      },
      end: () => void (contents.isDestroyed() || contents.close()),
    };
  };
}
