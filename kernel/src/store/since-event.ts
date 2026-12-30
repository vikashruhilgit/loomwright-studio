// What the append-only `events` log says about a few kinds, folded once: each later look reads only the rows added since.
// A fold from the start costs more with every event there ever was, and the one-second loop asks several times a pass.
import type { Store } from "./store.js";

export interface LoggedEvent {
  readonly id: number;
  readonly kind: string;
  readonly at: string;
  readonly payload_json: string;
}

const folds = new WeakMap<Store, Map<string, { last: number; readonly state: unknown }>>();

/**
 * The events of `kinds` with a readable payload, oldest first, each given to `step`, which changes the state `init` made.
 * The state is shared under `name`, so no caller may change it. Inside a transaction nothing is kept: its rows may yet be
 * rolled back, so the log is folded afresh.
 */
export function foldEvents<S>(store: Store, name: string, kinds: readonly string[], init: () => S, step: (state: S, event: LoggedEvent) => void): S {
  const read = (state: S, after: number): number => {
    let last = after;
    const rows = store
      .prepare<unknown[], LoggedEvent>(`SELECT id, kind, at, payload_json FROM events WHERE kind IN (${kinds.map(() => "?").join(", ")}) AND id > ? AND json_valid(payload_json) ORDER BY id`)
      .all(...kinds, after);
    for (const row of rows) {
      step(state, row);
      last = row.id;
    }
    return last;
  };
  if (store.inTransaction) {
    const state = init();
    read(state, 0);
    return state;
  }
  let of = folds.get(store);
  if (of === undefined) folds.set(store, (of = new Map()));
  let fold = of.get(name);
  if (fold === undefined) of.set(name, (fold = { last: 0, state: init() }));
  fold.last = read(fold.state as S, fold.last);
  return fold.state as S;
}
