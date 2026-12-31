// The box of Find (D315): a small view of Studio's own that lies over the page, and is only as large as the box. What Studio draws over a
// page elsewhere puts the page below, where it takes no click; here the page stays live. It is a process of its own that no page reaches, and
// what the owner types in it goes to the main process and to no page.
import { WebContentsView } from "electron";
import type { Input, Rectangle, WebContents } from "electron";
import { FIND_CHANNELS } from "../../src/find/bridge";
import type { FindState } from "../../src/find/bridge";
import type { StudioWindow } from "../studio-window";

/** In the points of Studio's window at 100%. */
const SIZE = { width: 320, height: 44 };
const [ROOM_ABOVE, ROOM_BESIDE, ROOM_AROUND] = [8, 12, 8];

export interface FindBox {
  /** `below`: Studio draws something over it. `again`: the page was just put on top. */
  readonly put: (at: Rectangle, zoom: number, below: boolean, again: boolean) => void;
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
  const kept = { x: match.x - around, y: match.y - around, width: match.width + 2 * around, height: match.height + 2 * around };
  if (!meet(kept, usual)) return usual;
  const left = { ...usual, x: Math.floor(kept.x - width) };
  if (left.x >= page.x + around) return left;
  const under = { ...usual, y: Math.ceil(kept.y + kept.height) };
  return under.y + height <= page.y + page.height - around ? under : usual;
}

/** `load` opens its page. `menu` adds the right-click menu that Studio's other fields have. */
export function createFindBox(preload: string, load: (contents: WebContents) => void, menu: (contents: WebContents) => void): MakeFindBox {
  return (window, { act, key, focused, gone }) => {
    const view = new WebContentsView({ webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false } });
    const { webContents: contents } = view;
    let last: FindState | undefined;
    let below: boolean | undefined;
    view.setBackgroundColor("#00000000");
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("before-input-event", key);
    contents.on("focus", focused);
    contents.on("render-process-gone", gone);
    contents.ipc.on(FIND_CHANNELS.act, (_event, raw: unknown) => act(raw));
    contents.ipc.on(FIND_CHANNELS.ready, () => last !== undefined && contents.send(FIND_CHANNELS.state, last));
    menu(contents);
    load(contents);
    const there = (): boolean => !contents.isDestroyed() && !window.isDestroyed();
    return {
      put: (at, zoom, under, again) => {
        if (!there()) return;
        if (below !== under || again) {
          // Just above the page, which lies lowest then.
          if (under) window.contentView.addChildView(view, 1);
          else window.contentView.addChildView(view);
          below = under;
        }
        if (contents.getZoomFactor() !== zoom) contents.setZoomFactor(zoom);
        view.setBounds(at);
      },
      hide: () => {
        if (below === undefined || window.isDestroyed()) return;
        below = undefined;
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
