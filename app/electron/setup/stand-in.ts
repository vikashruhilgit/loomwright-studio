// A Windows PC played from a file, for the screen tests, in an unpackaged run only. The file is read at every question, so
// a test changes the PC while the app looks at it. What Studio asked of it is written beside the file, one word a line.
import { appendFile, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { SetupStop } from "../../src/api/contract";
import { SetupError } from "./setup";
import type { FoundLinux, PcReading, SavedSetup, SetupPc, TurnedOn } from "./setup";

export const PLAYED_PC_ENV = "STUDIO_APP_PLAYED_PC";

export interface PlayedPc {
  readonly linux?: FoundLinux;
  /** `null`: Windows doesn't answer. */
  readonly reading: PcReading | null;
  readonly saved?: SavedSetup;
  readonly restarted?: boolean;
  /** `answered`: said yes to, and not done yet. Left out: the question is still open. */
  readonly turned?: TurnedOn | "answered";
  /** How far the copy is, or why it stopped. */
  readonly copy?: number | { readonly why: SetupStop; readonly code: string; readonly said?: string };
  readonly kernel?: boolean;
  /** How far the clock is ahead, for what comes only after minutes. */
  readonly minutes_later?: number;
}

export const playedPcFile = (env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): string | undefined => (isPackaged ? undefined : env[PLAYED_PC_ENV] || undefined);

export function playedPc(file: string): SetupPc & { readonly now: () => number } {
  let last: PlayedPc = { reading: null };
  const now = async (): Promise<PlayedPc> => {
    try {
      last = JSON.parse(await readFile(file, "utf8")) as PlayedPc;
    } catch {
      // Being written.
    }
    return last;
  };
  const asked = (what: string): Promise<void> => appendFile(`${file}.asked`, `${what}\n`);
  let saved: SavedSetup | undefined | null = null;
  return {
    now: () => Date.now() + (last.minutes_later ?? 0) * 60_000,
    linux: async () => (await now()).linux ?? "none",
    read: async () => (await now()).reading ?? undefined,
    freeGb: async () => (await now()).reading?.pc.free_gb ?? null,
    restartedSince: () => last.restarted ?? false,
    saved: async () => (saved === null ? (await now()).saved : saved),
    save: async (next) => {
      saved = next;
      await asked(next === undefined ? "forget" : "save");
    },
    async turnOn(how, answered) {
      await asked(how);
      for (let told = false; ; await sleep(50)) {
        const { turned } = await now();
        if (turned === undefined) continue;
        if (!told && (turned === "answered" || turned.end === "ended")) answered();
        told = true;
        if (turned !== "answered") return turned;
      }
    },
    async bringIn(progress) {
      await asked("bring in");
      for (;; await sleep(50)) {
        const { copy = 0 } = await now();
        if (typeof copy !== "number") throw new SetupError(copy.why, copy.code, copy.said);
        if (copy >= 100) return;
        progress(copy);
      }
    },
    removeHalf: () => asked("remove"),
    openAtNextSignIn: (on) => asked(on ? "open again" : "don't open again"),
    async restart() {
      await asked("restart");
      return true;
    },
    openSettings: (page) => asked(`settings ${page}`),
    startKernel: () => void asked("kernel"),
    kernelRuns: async () => (await now()).kernel ?? false,
  };
}
