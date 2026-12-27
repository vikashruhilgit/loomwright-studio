// The host in use, for every part of the kernel that needs one. Imports no host, so any module may import this.
import type { Host } from "./types.js";

let current: Host | undefined;

/** The host picked at start. Asking before that is a mistake in the caller. */
export function host(): Host {
  if (current === undefined) throw new Error("no host was picked: call startHost() first");
  return current;
}

/** Use `next` from now on. Answers the one before it, for a test to put back. */
export function useHost(next: Host | undefined): Host | undefined {
  const before = current;
  current = next;
  return before;
}

export function hostInUse(): Host | undefined {
  return current;
}
