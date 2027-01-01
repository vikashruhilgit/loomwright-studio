// Once Studio has quit, no error may keep it from ending. `main.ts` imports this file before anything that can fail.
//
// Electron shows a box about an error nobody caught, and stops until it is answered. After its `quit` event every window is
// gone and nothing is left to save, so nobody answers, and Studio never ends. It happens without any fault of Studio's:
// Node, while it is taken down, now and then still reports a read on a connection that was ended before, and fails on it.
// From `quit` on, such an error is one line in the output. Up to then every error still shows.
import { app } from "electron";

type Ends = { prependOnceListener(event: "quit", then: () => void): unknown };

export function endDespiteLateFailures(ends: Ends = app, node: Pick<NodeJS.Process, "on"> = process, log: (line: string) => void = console.warn): void {
  // First of all: Electron's own listener runs whatever waits for `exit`, and that may fail too.
  ends.prependOnceListener("quit", () => {
    // Electron leaves its box out as soon as someone else listens. Only the kind is told: a message may hold an address (D230).
    node.on("uncaughtException", (err: unknown) => {
      const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
      log(`loomwright-studio: an error after quitting (${String(code ?? name ?? typeof err)})`);
    });
  });
}

endDespiteLateFailures();
