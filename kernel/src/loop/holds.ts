// What held the event loop, by name. The loop's own step times are wall times, so a step that only waits for the network
// looks like the longest one. `held` times what matters instead: a call that does not give the loop back until it
// returns. For an async function that is its first stretch, up to its first `await`.
//
// Calls nest ("due work loomwright > ps"): one that spent at least half of its time in one kind of inner call names that
// one too, with how often it ran. The lag watch (`./loop-lag.ts`) takes the longest of its window.

/** One uninterrupted call, or the calls inside it that took most of it. */
export interface Hold {
  readonly name: string;
  readonly ms: number;
}

interface Frame {
  readonly inner: Map<string, { ms: number; times: number; longest: Hold }>;
}

let top: Frame | undefined;
let worst: Hold | undefined;

/** Run `fn` and record how long the call itself held the loop. Its result and its throw are `fn`'s. */
export function held<T>(name: string, fn: () => T): T {
  const outer = top;
  const frame: Frame = { inner: new Map() };
  top = frame;
  const startedAt = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - startedAt;
    top = outer;
    let most: { ms: number; times: number; longest: Hold } | undefined;
    for (const kind of frame.inner.values()) if (most === undefined || kind.ms > most.ms) most = kind;
    const hold: Hold = { name: most !== undefined && most.ms >= ms / 2 ? `${name} > ${most.longest.name}${most.times > 1 ? `, ${most.times} times` : ""}` : name, ms };
    if (outer !== undefined) {
      const kind = outer.inner.get(name);
      if (kind === undefined) outer.inner.set(name, { ms, times: 1, longest: hold });
      else {
        kind.ms += ms;
        kind.times += 1;
        if (ms > kind.longest.ms) kind.longest = hold;
      }
    } else if (worst === undefined || ms > worst.ms) worst = hold;
  }
}

/** The longest hold since the last call, and a new window. */
export function takeWorstHold(): Hold | undefined {
  const taken = worst;
  worst = undefined;
  return taken;
}
