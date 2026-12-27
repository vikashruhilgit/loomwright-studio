// D235's second half, first step: a Loomwright run is only watched. The kernel starts it inside the fence's rules turned
// into notes, so nothing is refused, and writes down what the fence would have refused, by program and folder. The owner
// decides later, from these, whether runs can be fenced (docs/architecture/key-fence.md).
//
// Lanes and background steps outlive the session that began them, so one listener hears every run while the kernel is up.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { readFenceSetting } from "./setting.js";
import type { Fence, FencedCommand, FenceRefusal } from "./types.js";

/** What the fence would have refused a run since the last such event: `{noted: [{program, what, serious, count}], more}`. */
export const FENCE_NOTED_EVENT = "session_fence_noted";
const WRITE_EVERY_MS = 10 * 60_000;
const MAX_NOTED = 40;
/** Different things held for one session between two events; past it only `more` grows. */
const MAX_HELD = 500;

export interface RunNotesDeps {
  readonly store: Store;
  readonly fence: Fence;
  readonly homeDir: string;
  readonly apiPort: () => number | undefined;
  readonly now: () => Date;
}

interface Held {
  readonly found: Map<string, FenceRefusal>;
  more: number;
}

export class RunNotes {
  readonly #deps: RunNotesDeps;
  readonly #prefix: string;
  readonly #held = new Map<number, Held>();
  #unfollow: (() => void) | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(deps: RunNotesDeps) {
    this.#deps = deps;
    // The same after a kernel restart, so a lane that outlived it is still heard; another data folder has its own.
    this.#prefix = `studio-note-${createHash("sha256").update(deps.store.dataDir).digest("hex").slice(0, 10)}-`;
  }

  /** `command` as a run is started: inside the notes, or as it is when the owner's switch is off or this computer can't note. */
  wrap(command: { readonly command: string; readonly args: readonly string[] }, at: { readonly sessionId: number; readonly cwd: string; readonly conversation?: string; readonly own?: readonly string[] }): FencedCommand | undefined {
    const { store, fence } = this.#deps;
    if (fence.note === undefined || fence.follow === undefined || readFenceSetting(store.dataDir) === "off") return undefined;
    try {
      const noted = fence.note(command, {
        tag: `${this.#prefix}${at.sessionId}`,
        ...(at.conversation === undefined ? {} : { conversation: at.conversation }),
        cwd: at.cwd,
        homeDir: this.#deps.homeDir,
        dataDir: store.dataDir,
        tmpDir: realpathSync(tmpdir()),
        apiPort: this.#deps.apiPort(),
        readOnly: [],
        readWrite: at.own ?? [],
      });
      if (noted !== undefined && this.#unfollow === undefined) {
        this.#unfollow = fence.follow(this.#prefix, (tag, note) => this.#hear(Number(tag.slice(this.#prefix.length)), note));
        this.#timer = setInterval(() => this.write(), WRITE_EVERY_MS);
        this.#timer.unref();
      }
      return noted;
    } catch {
      return undefined;
    }
  }

  #hear(sessionId: number, note: Omit<FenceRefusal, "count">): void {
    if (!Number.isSafeInteger(sessionId)) return;
    let held = this.#held.get(sessionId);
    if (held === undefined) this.#held.set(sessionId, (held = { found: new Map(), more: 0 }));
    const key = `${note.program}\n${note.what}`;
    const before = held.found.get(key);
    if (before === undefined && held.found.size >= MAX_HELD) held.more += 1;
    else held.found.set(key, { ...note, count: (before?.count ?? 0) + 1 });
  }

  /** Write what was heard since the last time, one event per session. Never throws. */
  write(): void {
    for (const [sessionId, held] of this.#held) {
      this.#held.delete(sessionId);
      const all = [...held.found.values()].sort((a, b) => Number(b.serious) - Number(a.serious) || b.count - a.count);
      try {
        appendEvent(this.#deps.store, FENCE_NOTED_EVENT, { sessionId, taskId: null }, { noted: all.slice(0, MAX_NOTED), more: Math.max(0, all.length - MAX_NOTED) + held.more }, this.#deps.now().toISOString());
      } catch {
        // Notes are only notes: a store that can't take them never stops a run.
      }
    }
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#unfollow?.();
    this.#unfollow = undefined;
    this.write();
  }
}
