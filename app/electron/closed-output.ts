// Studio goes on when nobody can read its output any more. `main.ts` imports this file first, before anything that logs. It reads no start option.
//
// Started from a terminal or by another program, Studio writes its few lines there. Once that is gone every line fails, and
// Electron would show a box about each one and stop until it is answered. Such a line is dropped. Any other error still shows.
//
// Both outputs are also opened here, at the start: opening a terminal that has been closed meanwhile never returns.

/** What a write fails with once the other end is gone: a pipe, or a terminal. */
const GONE = new Set(["EPIPE", "EIO"]);

export function dropLinesNobodyReads(streams: readonly Pick<NodeJS.WriteStream, "on">[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    stream.on("error", (err: NodeJS.ErrnoException) => {
      if (!GONE.has(err.code ?? "")) throw err;
    });
  }
}

dropLinesNobodyReads();
