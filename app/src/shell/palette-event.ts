/** The dock's command-palette button asks the keyboard host to open, the same way ⌘K does. */
export const OPEN_PALETTE_EVENT = "studio-open-palette";

export function requestPalette(): void {
  window.dispatchEvent(new Event(OPEN_PALETTE_EVENT));
}
