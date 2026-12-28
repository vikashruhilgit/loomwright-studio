// D241: what a pass read from the database, kept until a row is written (`Store.changeMark`).
//
// The kernel's one-second loop asks the same questions of tables that hold every card, event and queued row there ever
// was. With nothing going on, the answer cannot differ from a second ago. Only for a read whose answer rests on the
// database alone: never one that also reads a file, a process or the time.
import type { Store } from "./store.js";

interface Kept {
  mark: string;
  readonly answers: Map<string, unknown>;
}

const kept = new WeakMap<Store, Kept>();

/**
 * `read()`, or its last answer under `name` when no row was written since, by this connection or another. The answer is
 * shared, so no caller may change it. Nothing is kept inside a transaction (a rollback would not move the mark), nor
 * when `read` throws; an answer whose `read` itself wrote is not used again.
 */
export function sinceWrite<T>(store: Store, name: string, read: () => T): T {
  if (store.inTransaction) return read();
  const mark = store.changeMark();
  let of = kept.get(store);
  if (of === undefined || of.mark !== mark) kept.set(store, (of = { mark, answers: new Map() }));
  if (of.answers.has(name)) return of.answers.get(name) as T;
  const answer = read();
  of.answers.set(name, answer);
  return answer;
}
