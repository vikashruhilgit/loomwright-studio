// Quitting ends the task that works in Studio's browser (D263), so while one is on, Studio asks first. The window draws the
// question; this file only decides whether the quit goes on.
//
// It can always be got out of: with no task there is no question, and asking to quit a second time quits, so a window that
// doesn't answer never holds Studio open. The computer shutting down isn't asked about either: a question would stop it.
export type QuitAnswer = "close" | "quit" | "cancel";

export interface QuitQuestion {
  /** Called when something asks Studio to quit. True: not now, the owner is being asked. */
  readonly hold: () => boolean;
  /** Whether the owner is being asked: a window that has just opened wasn't there to be told. */
  readonly waits: () => boolean;
  /** `answer` is the window's own word, so anything unknown counts as Cancel. */
  readonly answer: (answer: unknown) => void;
  /** From now on Studio quits without asking: the computer shuts down, or no window is left to ask in. */
  readonly pass: () => void;
  /** The window went away, and the question with it. */
  readonly forget: () => void;
}

export function createQuitQuestion({ busy, ask, close, quit }: { readonly busy: () => boolean; readonly ask: () => void; readonly close: () => void; readonly quit: () => void }): QuitQuestion {
  let asking = false;
  let decided = false;
  return {
    hold: () => {
      if (decided || asking || !busy()) return false;
      asking = true;
      ask();
      return true;
    },
    waits: () => asking,
    answer: (answer) => {
      if (!asking) return;
      asking = false;
      if (answer === "close") close();
      if (answer === "quit") {
        decided = true;
        quit();
      }
    },
    pass: () => void (decided = true),
    forget: () => void (asking = false),
  };
}
