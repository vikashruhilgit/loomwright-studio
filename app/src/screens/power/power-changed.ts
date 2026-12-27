// D222, part 6: "keep awake changed, read it again", to every place that shows it. The bottom bar is always there and
// follows the live feed, so it says so for the pages too: a pick in the cup shows in Settings, and the other way round.
const readers = new Set<() => void>();

/** Calls `read` at each change, until the returned function is called. */
export function onPowerChanged(read: () => void): () => void {
  readers.add(read);
  return () => void readers.delete(read);
}

export function powerChanged(): void {
  for (const read of [...readers]) read();
}
