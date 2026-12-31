// The ports the kernel listens on beside its API: the window of a connector's sign-in (`../integrations/mcp/oauth.ts`) has one for a
// few minutes. `api.json` names them, so that the app's browser refuses them to the pages it opens from this computer.
//
// The `studio` CLI loads this through the integrations feature: CLI-safe, no imports.

/** How many hold each: a new window can take a fixed port before the old one has said that it let go. */
const held = new Map<number, number>();
let changed: (() => void) | undefined;

export const ownPorts = (): readonly number[] => [...held.keys()];

/** Names a port until the answer is called. */
export function holdPort(port: number): () => void {
  held.set(port, (held.get(port) ?? 0) + 1);
  let over = false;
  const release = (): void => {
    if (over) return;
    over = true;
    const left = (held.get(port) ?? 1) - 1;
    if (left > 0) return void held.set(port, left);
    held.delete(port);
    try {
      changed?.();
    } catch {
      // A port named too long is refused too long, which harms nothing.
    }
  };
  try {
    changed?.();
  } catch (err) {
    release();
    throw err;
  }
  return release;
}

/** One listener, the running kernel's. Calling the answer ends it. */
export function onOwnPorts(listener: () => void): () => void {
  changed = listener;
  return () => {
    if (changed === listener) changed = undefined;
  };
}
