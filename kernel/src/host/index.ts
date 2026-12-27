// The one place that knows what kind of computer this is, for saved keys, notifications, keep awake, power, machine
// figures and the computer's name. The kernel picks the host once, before it opens anything (`startHost`); every
// default reads it through `host()` (`./current.ts`). See docs/architecture/host.md.
import { hostInUse, useHost } from "./current.js";
import { macHost } from "./mac.js";
import { NoHostError } from "./types.js";
import type { Host } from "./types.js";

export { host, useHost } from "./current.js";
export { macHost } from "./mac.js";
export { NoHostError } from "./types.js";
export type { Host } from "./types.js";

/** The host in use, else the one for `platform`. No host for it throws `NoHostError`: there is no fallback. */
export function startHost(platform: string = process.platform): Host {
  const inUse = hostInUse();
  if (inUse !== undefined) return inUse;
  if (platform !== "darwin") throw new NoHostError(platform);
  const picked = macHost();
  useHost(picked);
  return picked;
}
