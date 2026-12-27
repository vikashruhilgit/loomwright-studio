export { macosFence } from "./macos.js";
export type { Fence, FenceCheck, FenceListener, FenceRefusal, FenceScope, FencedCommand } from "./types.js";
import { macosFence } from "./macos.js";
import type { Fence } from "./types.js";

const NONE: Fence = {
  check: () => ({ ok: false, reason: `Studio has no fence for this kind of computer yet (${process.platform})` }),
  wrap: () => {
    throw new Error("no fence on this platform");
  },
  listen: () => ({ stop: async () => [] }),
};

/** This computer's fence. One that has none says so in `check`, and a session that needs it does not start. */
export function platformFence(): Fence {
  return process.platform === "darwin" ? macosFence() : NONE;
}
