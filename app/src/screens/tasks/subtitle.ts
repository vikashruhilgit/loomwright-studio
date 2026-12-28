// The Tasks screen's count line, for the shell's title bar (`ScreenDefinition.Subtitle`). The title bar renders
// `<Subtitle />` with no props, so the screen, which knows the line, writes it here and `Subtitle` reads it.
//
// A tiny external store: the line, what its Clear does while something narrows the board, and a set of listeners. The
// screen sets it while it is mounted and clears it when it leaves, so the title bar never shows a count from a screen
// that is gone.
import { useSyncExternalStore } from "react";

export interface Subtitle {
  readonly line: string;
  /** Takes out everything that narrows the board. Absent: nothing does. */
  readonly clear?: (() => void) | undefined;
}

const NOTHING: Subtitle = { line: "" };
let shown: Subtitle = NOTHING;
const listeners = new Set<() => void>();

/** Sets the line (an empty string shows nothing beside the title). Listeners run only when something changed. */
export function setSubtitleLine(line: string, clear?: () => void): void {
  if (line === shown.line && clear === shown.clear) return;
  shown = { line, clear };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = (): Subtitle => shown;

/** The line and its Clear, live. */
export function useSubtitle(): Subtitle {
  return useSyncExternalStore(subscribe, read, read);
}
