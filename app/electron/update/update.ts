// Brings the kernel that came with this Studio into Studio's Linux, once the owner asks (docs/architecture/windows-updates.md).
// The keeper holds this, so closing Studio's window changes nothing. It knows nothing of Windows: `index.ts` gives it that.
import type { KernelUpdate, KernelUpdateStop } from "../../src/api/contract";
import type { KernelRun } from "../keeper/run";

/** How often the kernel is asked whether anything still runs. Each asking also holds new sessions back for half a minute. */
export const ASK_EVERY_MS = 2_000;
/** A kernel that is still starting is waited for this long. One that never gets there has nothing running. */
export const STARTING_MS = 180_000;

/** The folder of Studio's own in Linux. Each answers `false` when it didn't work. None touches anything of the owner's. */
export interface KernelFolder {
  /** Which build is in Linux: "" for one from before builds had a name, undefined when Linux doesn't answer. */
  build(): Promise<string | undefined>;
  /** Checks the file that came with Studio and puts its kernel beside the one in use. */
  copy(progress: (percent: number) => void, stopped: () => boolean): Promise<"ok" | "damaged" | "no_claude" | "failed">;
  /** Copies the kernel's database, then changes the two folders over. The kernel must have ended. */
  swap(): Promise<boolean>;
  /** Puts the old folder and its database back, from wherever `swap` or the new kernel's start got to. */
  back(): Promise<boolean>;
  /** Removes what only going back needs. */
  clean(): Promise<boolean>;
}

/** What the keeper has to know after it was ended in the middle. */
export interface SavedUpdate {
  readonly build: string;
  readonly at: "changing" | "no_start" | "interrupted";
}

export interface UpdateDeps {
  /** The build that came with this Studio. Undefined: none did (a development run). */
  readonly offered: string | undefined;
  readonly folder: KernelFolder;
  readonly run: Pick<KernelRun, "state" | "fits" | "begin" | "stop" | "attempt" | "rest">;
  /** How many sessions run, asked of a kernel too old to know "rest". */
  readonly running: () => Promise<number | undefined>;
  readonly read: () => Promise<SavedUpdate | undefined>;
  readonly write: (saved: SavedUpdate | undefined) => Promise<void>;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly now: () => number;
  readonly log: (line: string) => void;
}

export interface Update {
  state(): KernelUpdate;
  /** Starts the kernel, after going back when an update was cut off. Also when Studio is opened again. */
  begin(): Promise<void>;
  /** The owner's yes. Resolves when it is over. */
  start(): Promise<void>;
  /** The owner's "don't wait". Too late once the kernel is being changed. */
  stop(): void;
}

export function createUpdate(deps: UpdateDeps): Update {
  const { offered, folder, run, log } = deps;
  let busy: KernelUpdate | undefined;
  let recovering = false;
  let looking = false;
  let offer = false;
  let failed: KernelUpdateStop | undefined;
  /** The old kernel could not be put back. Nothing is started then: that would write to a half-changed place. */
  let stuck = false;
  let stopAsked = false;

  const changing = (): boolean => busy?.state === "changing";

  /**
   * Sees which build is in Linux, once the kernel has come up or can't. Never while it starts: Linux may only be coming
   * up then, and two programs that start it at the same moment can both hang in WSL.
   */
  const look = async (): Promise<void> => {
    if (offered === undefined || looking) return;
    looking = true;
    try {
      for (const since = deps.now(); run.state().state === "starting" && run.fits() && deps.now() - since < STARTING_MS; ) await deps.sleep(ASK_EVERY_MS);
      if (busy !== undefined) return;
      const inside = await folder.build();
      if (inside !== undefined) offer = inside !== offered;
    } finally {
      looking = false;
    }
  };

  /** Goes back to the old kernel and starts it. */
  const goBack = async (build: string, why: "no_start" | "interrupted"): Promise<void> => {
    stuck = !(await folder.back());
    if (stuck) return log("the old kernel could not be put back, so no kernel is started. Opening Studio tries once more");
    await deps.write({ build, at: why });
    failed = why;
    log("the old kernel is back");
    await folder.clean();
    run.begin();
  };

  const begin = async (): Promise<void> => {
    if (busy !== undefined || recovering) return;
    recovering = true;
    try {
      const saved = await deps.read();
      if (saved?.at === "changing") {
        log("an update of the kernel was cut off");
        await run.stop();
        await goBack(saved.build, "interrupted");
      } else {
        if (saved !== undefined && saved.build === offered) failed ??= saved.at;
        run.begin();
      }
    } finally {
      recovering = false;
    }
    if (!stuck) await look();
  };

  /** How many sessions run, after new ones are held back. Undefined: not known, so it isn't nothing. */
  const running = async (since: number): Promise<number | undefined> => {
    const { state } = run.state();
    if (state === "starting" && run.fits() && deps.now() - since < STARTING_MS) return undefined;
    if (state !== "running") return 0;
    return (await run.rest(true)) ?? (await deps.running());
  };

  const update = async (build: string): Promise<void> => {
    failed = undefined;
    stopAsked = false;
    busy = { state: "copying", percent: 0 };
    const copied = await folder.copy((percent) => (busy = { state: "copying", percent: Math.floor(percent) }), () => stopAsked);
    if (stopAsked) return void (await folder.clean());
    if (copied !== "ok") {
      failed = copied === "failed" ? "copy" : copied;
      log(`the new kernel was not taken (${failed}), so nothing was changed`);
      return void (await folder.clean());
    }
    busy = { state: "waiting", running: null };
    for (const since = deps.now(); ; await deps.sleep(ASK_EVERY_MS)) {
      const n = await running(since);
      if (stopAsked) {
        void run.rest(false);
        return void (await folder.clean());
      }
      if (n === 0) break;
      busy = { state: "waiting", running: n ?? null };
    }
    busy = { state: "changing" };
    // From here on, a keeper that is ended goes back when it starts again.
    await deps.write({ build, at: "changing" });
    log("the kernel is changed for the one that came with this Studio");
    await run.stop();
    if ((await folder.swap()) && (await run.attempt())) {
      await deps.write(undefined);
      offer = false;
      log("the new kernel runs");
      return void (await folder.clean());
    }
    log("the new kernel didn't start");
    await run.stop();
    await goBack(build, "no_start");
  };

  return {
    state: () => {
      if (busy !== undefined) return busy;
      if (stuck) return { state: "stuck" };
      if (offer) return { state: "offered", fits: run.fits(), ...(failed === undefined ? {} : { failed }) };
      return run.fits() ? { state: "none" } : { state: "misfit" };
    },
    begin,
    async start() {
      if (stuck) return begin();
      if (busy !== undefined || recovering || !offer || offered === undefined) return;
      try {
        await update(offered);
      } catch {
        // Only this program's own small file can fail like this. Going back is right wherever it was.
        log("the update of the kernel failed");
        if (changing()) {
          await run.stop();
          await goBack(offered, "no_start").catch(() => (stuck = true));
        } else failed = "copy";
      } finally {
        busy = undefined;
      }
    },
    stop: () => {
      stopAsked = true;
    },
  };
}
