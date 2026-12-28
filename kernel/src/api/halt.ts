// Who must act the moment the owner halts everything: Pause all and the kill switch (`./kill-switch.ts`,
// `../console/pause.ts`) call it as they are recorded, before anything else is stopped. D230: Studio's browser ends first
// and its session second. One listener per store, in memory. It never makes a halt fail.
import type { Store } from "../store/store.js";

export type Halt = "paused" | "kill_switch";

const listeners = new WeakMap<Store, (halt: Halt) => void>();

export function onHalt(store: Store, listener: (halt: Halt) => void): void {
  listeners.set(store, listener);
}

export function tellHalt(store: Store, halt: Halt): void {
  try {
    listeners.get(store)?.(halt);
  } catch {
    // The halt itself is recorded and goes on.
  }
}
