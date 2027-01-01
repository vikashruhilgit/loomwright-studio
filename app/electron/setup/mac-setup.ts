// The first start on a Mac from a DMG, and a later DMG (D344). This file is the order of the steps; `mac.ts` does each one.
//
// - Nothing on the Mac changes before the owner's yes (`go`, or the update's `start`).
// - `studio service install` does the install, with its own start check and its own way back. Nothing of it is repeated here.
// - A kernel that was installed from a checkout is the owner's own doing. It is never changed by itself, and never offered
//   as an install to finish: only as a change, which they can turn down for good.
import { MAC_NEEDS_GB } from "../../src/api/mac-setup";
import type { MacFailure, MacReading, MacSetupAction, MacSetupState, MacTools } from "../../src/api/mac-setup";
import type { KernelUpdate, KernelUpdateStop } from "../../src/api/contract";

/** How often the kernel is asked whether anything still runs. */
export const ASK_EVERY_MS = 2_000;
/** A kernel whose install had already begun gets this long to answer. */
export const ANSWERS_WITHIN_MS = 60_000;

export interface SavedMacSetup {
  /** The owner said yes, and hasn't left the last page. */
  readonly yes?: true;
  /** They said that the kernel from the code stays. */
  readonly keep_own?: true;
}

/** The kernel that macOS starts at login. `ours`: a DMG put it there. */
export type InstalledKernel = { readonly ours: boolean; readonly version: string | undefined } | "none" | "unknown";
/** How many sessions the kernel has. `no_kernel`: none runs, surely. Undefined: there is one and it didn't say, which isn't the same as nothing. */
export type RunningSessions = number | "no_kernel" | undefined;
export type Unpacked = "ok" | "stopped" | "damaged" | "space" | "copy";
export type Installed = { readonly ok: true } | { readonly ok: false; readonly said: string };

export interface MacSteps {
  /** The version of the kernel that came with this Studio. */
  readonly version: string;
  place(): "applications" | "disk" | "elsewhere";
  read(): Promise<MacReading>;
  installed(): Promise<InstalledKernel>;
  saved(): Promise<SavedMacSetup>;
  save(saved: SavedMacSetup): Promise<void>;
  /** Checks the archive and unpacks it aside. */
  unpack(progress: (percent: number) => void, stopped: () => boolean): Promise<Unpacked>;
  /** Runs the unpacked kernel's own `service install`. It goes on when Studio is quit. */
  install(): Promise<Installed>;
  /** Whether an install that an earlier Studio began still goes on. */
  installing(): Promise<boolean>;
  /** Removes what `unpack` made. */
  clean(): Promise<void>;
  /** One answer for both questions, whether the kernel runs and what runs in it, so that neither is taken for the other. */
  sessions(): Promise<RunningSessions>;
  tools(): Promise<MacTools>;
  help(what: "git" | "gh" | "loomwright"): Promise<void>;
}

export interface MacSetupDeps {
  readonly mac: MacSteps;
  readonly tell: (state: MacSetupState) => void;
  readonly quit: () => void;
  readonly log: (line: string) => void;
  readonly sleep: (ms: number) => Promise<unknown>;
  readonly now: () => number;
}

export interface MacSetup {
  begin(): Promise<void>;
  /** Waits for `begin`'s first look, so an ordinary start never shows a setup page. */
  get(): Promise<MacSetupState>;
  press(action: MacSetupAction): Promise<void>;
  readonly update: {
    state(): KernelUpdate;
    /** The owner's yes. Resolves when it is over. */
    start(): Promise<void>;
    /** Don't wait any more. Too late once the kernel is being changed. */
    stop(): void;
    /** The kernel from the code stays, and Studio doesn't ask again. */
    keep(): Promise<void>;
  };
}

export function createMacSetup({ mac, tell, quit, log, sleep, now }: MacSetupDeps): MacSetup {
  let state: MacSetupState = { step: "checking" };
  let looked: () => void = () => undefined;
  const firstLook = new Promise<void>((done) => (looked = done));
  let busy = false;
  /** Another kernel than the one this Studio brought is installed. */
  let other: "ours" | "own" | undefined;
  let keepsOwn = false;
  let changing: KernelUpdate | undefined;
  let inKernel = false;
  let failed: KernelUpdateStop | undefined;
  let stopAsked = false;

  const kernelAnswers = async (): Promise<boolean> => typeof (await mac.sessions()) === "number";
  const at = (next: MacSetupState): void => {
    state = next;
    looked();
    tell(next);
  };
  const fail = (why: MacFailure["why"], code: string, said?: string): void => {
    log(`setting up stopped (${code})`);
    at({ step: "failed", failure: { why, code, when: new Date(now()).toISOString(), ...(said === undefined || said === "" ? {} : { said }) } });
  };

  /** Two installs at once would undo each other's steps, and only this keeps them apart when Studio was quit in the middle of one. */
  async function afterEarlier(): Promise<void> {
    while (await mac.installing()) await sleep(ASK_EVERY_MS);
  }

  async function ready(): Promise<void> {
    at({ step: "checking" });
    const reading = await mac.read();
    at({ step: "ready", mac: reading, space: reading.free_gb === null || reading.free_gb >= MAC_NEEDS_GB });
  }

  const missing = async (): Promise<void> => at({ step: "missing", tools: await mac.tools() });

  async function setUp(): Promise<void> {
    await mac.save({ ...(await mac.saved()), yes: true });
    let shown = 0;
    at({ step: "copying", percent: 0 });
    const unpacked = await mac.unpack((percent) => {
      if (Math.floor(percent) > shown) at({ step: "copying", percent: (shown = Math.floor(percent)) });
    }, () => false);
    if (unpacked !== "ok") {
      await mac.clean();
      return fail(unpacked === "stopped" ? "copy" : unpacked, `archive_${unpacked}`);
    }
    at({ step: "starting" });
    const installed = await mac.install();
    await mac.clean();
    if (!installed.ok) return fail("start", "kernel_not_ready", installed.said);
    log("the kernel is set up");
    await missing();
  }

  /** One at a time: a second press while a step runs does nothing. */
  async function alone(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await work();
    } catch (err) {
      await mac.clean().catch(() => undefined);
      fail(state.step === "starting" ? "start" : "copy", err instanceof Error ? ((err as { code?: string }).code ?? err.name) : "error");
    } finally {
      busy = false;
    }
  }

  async function begin(): Promise<void> {
    const from = mac.place();
    if (from !== "applications") {
      log("nothing is set up, because Studio wasn't opened from Applications");
      return at({ step: "move", from });
    }
    await mac.clean();
    const saved = await mac.saved();
    if (saved.yes === true && (await mac.installing())) {
      log("the install from before still goes on");
      at({ step: "starting" });
      await afterEarlier();
    }
    const installed = await mac.installed();
    keepsOwn = saved.keep_own === true;
    if (installed === "none") {
      // One that somebody started by hand.
      if (await kernelAnswers()) return at({ step: "none" });
      log("nothing is set up yet: Studio asks first");
      return ready();
    }
    if (installed === "unknown") return at({ step: "none" });
    if (saved.yes === true && installed.ours) {
      at({ step: "starting" });
      for (const until = now() + ANSWERS_WITHIN_MS; !(await kernelAnswers()); await sleep(1_000)) {
        if (now() >= until) return fail("start", "kernel_no_answer");
      }
      if (installed.version !== mac.version) other = "ours";
      return missing();
    }
    if (!installed.ours) other = "own";
    else if (installed.version !== mac.version) other = "ours";
    at({ step: "none" });
  }

  const does: Readonly<Record<MacSetupAction, () => Promise<void>>> = {
    go: async () => {
      if ((state.step === "ready" && state.space) || state.step === "failed") await setUp();
    },
    check: async () => {
      if (state.step === "ready") await ready();
      else if (state.step === "missing") await missing();
    },
    quit: async () => {
      if (state.step === "move" || state.step === "failed") quit();
    },
    open: async () => {
      if (state.step !== "missing") return;
      const { yes: _done, ...rest } = await mac.saved();
      await mac.save(rest);
      at({ step: "none" });
    },
    git: async () => (state.step === "missing" ? mac.help("git") : undefined),
    gh: async () => (state.step === "missing" ? mac.help("gh") : undefined),
    loomwright: async () => (state.step === "missing" ? mac.help("loomwright") : undefined),
  };

  async function change(): Promise<void> {
    failed = undefined;
    stopAsked = false;
    inKernel = false;
    const stopped = (): boolean => stopAsked;
    changing = { state: "copying", percent: 0 };
    await afterEarlier();
    const now = await mac.installed();
    if (typeof now === "object" && now.ours && now.version === mac.version) {
      other = undefined;
      return log("the new kernel was put in by the install from before");
    }
    if (stopped()) return;
    const unpacked = await mac.unpack((percent) => (changing = { state: "copying", percent: Math.floor(percent) }), stopped);
    if (stopped()) return;
    if (unpacked !== "ok") {
      failed = unpacked === "damaged" ? "damaged" : "copy";
      return log(`the new kernel was not taken (${unpacked}), so nothing was changed`);
    }
    for (;;) {
      const running = await mac.sessions();
      if (stopped()) return;
      if (running === 0 || running === "no_kernel") break;
      changing = { state: "waiting", running: running ?? null, holds: false };
      await sleep(ASK_EVERY_MS);
      if (stopped()) return;
    }
    changing = { state: "changing" };
    inKernel = true;
    log("the kernel is changed for the one that came with this Studio");
    const installed = await mac.install();
    if (installed.ok) {
      other = undefined;
      return log("the new kernel runs");
    }
    // The installer puts the one from before back and waits for its answer. This asks it once more.
    failed = (await kernelAnswers()) ? "no_start" : "no_kernel";
    log(`the new kernel didn't start: ${installed.said}`);
  }

  return {
    begin: () => alone(begin),
    get: async () => {
      await firstLook;
      return state;
    },
    press: (action) => alone(does[action]),
    update: {
      state: () => {
        if (changing !== undefined) return changing;
        if (state.step !== "none" || other === undefined) return { state: "none" };
        if (other === "own") return { state: "own", kept: keepsOwn, ...(failed === undefined ? {} : { failed }) };
        return { state: "offered", fits: true, ...(failed === undefined ? {} : { failed }) };
      },
      async start() {
        if (changing !== undefined || busy || other === undefined || state.step !== "none") return;
        busy = true;
        try {
          await change();
        } catch (err) {
          failed = inKernel ? "no_kernel" : "copy";
          log(`the change of the kernel failed (${err instanceof Error ? err.name : "error"})`);
        } finally {
          await mac.clean().catch(() => undefined);
          changing = undefined;
          busy = false;
        }
      },
      stop: () => void (stopAsked = true),
      async keep() {
        if (other !== "own") return;
        keepsOwn = true;
        await mac.save({ ...(await mac.saved()), keep_own: true });
      },
    },
  };
}
