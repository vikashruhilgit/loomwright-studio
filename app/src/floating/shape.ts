// The floating window's sizes, for its page and for the main process, which places it (`electron/floating-place.ts`).
import type { FloatingPress, FloatingShown } from "../api/contract";

/** Wright with the words and buttons, and made small: only Wright. */
export const CARD = Object.freeze({ big: { width: 356, height: 52 }, small: { width: 52, height: 52 } });
/** The room around it: the three buttons stand over its top edge, and the badge over its corner. */
export const ROOM = Object.freeze({ top: 18, right: 8, bottom: 6, left: 2 });

/** What the page draws. */
export interface FloatingView extends FloatingShown {
  readonly small: boolean;
  /** The owner uses it with the keyboard. */
  readonly keys: boolean;
}

/** The page's buttons. `keys-off`: Esc gives the keyboard back to the app it came from. */
export const FLOATING_BUTTONS = ["open", "small", "big", "hide", "keys-off", "mute", "unmute", "carry-on", "end"] as const;
export type FloatingButton = (typeof FLOATING_BUTTONS)[number];
type Covers<T extends FloatingButton> = T;
export type TalkButton = Covers<FloatingPress>;

export const DRAG_STEPS = ["start", "move", "end"] as const;
export type DragStep = (typeof DRAG_STEPS)[number];

/** `window.floating`, all that the page has. */
export interface FloatingPage {
  onView(listener: (view: FloatingView) => void): () => void;
  press(button: FloatingButton): void;
  drag(step: DragStep): void;
}
