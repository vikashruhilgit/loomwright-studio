// The ports the kernel listens on beside its API: the window of a connector's sign-in (`../integrations/mcp/oauth.ts`) has one for a
// few minutes. `api.json` names them, so that the app's browser refuses them to the pages it opens from this computer.
//
// The `studio` CLI loads this through the integrations feature: CLI-safe, no imports.
const ports = new Set<number>();
let changed: (() => void) | undefined;

export const ownPorts = (): readonly number[] => [...ports];

/** Names a port until the answer is called. */
export function holdPort(port: number): () => void {
  ports.add(port);
  changed?.();
  return () => {
    if (!ports.delete(port)) return;
    try {
      changed?.();
    } catch {
      // A port named too long is refused too long, which harms nothing.
    }
  };
}

/** One listener, the running kernel's. Calling the answer ends it. */
export function onOwnPorts(listener: () => void): () => void {
  changed = listener;
  return () => {
    if (changed === listener) changed = undefined;
  };
}
