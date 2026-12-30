// The first start on a Windows PC (D238): Studio looks at the PC, asks once, turns on Linux on Windows, puts in its own
// Linux, starts the kernel, and shows the page for the accounts once. This file is the order of the steps; `windows.ts` does each one.
//
// - Nothing on the PC changes before the owner's yes (`go`).
// - Every step can be tried again. What is done stays done, because each step first looks at what is there.
// - A whole Linux of Studio's is always used as it is, and never brought in over or removed: the owner's projects may be
//   in it. Only a half-made one in Studio's own folder is removed, and WSL itself says which is which (`linuxIn`).
import { PC_NEEDS } from "../../src/api/contract";
import type { SetupAction, SetupBlock, SetupFailure, SetupState, SetupStop, WindowsPc } from "../../src/api/contract";

/** The space that bringing in the Linux needs by itself. */
export const COPY_NEEDS_GB = 3;
/** A first start of the kernel, with the keeper's own second try. */
export const KERNEL_WITHIN_MS = 210_000;
const CLEARED_WITHIN_MS = 20_000;
/**
 * From when on the page says that Windows takes long. Chosen, not measured. Nothing is stopped then: Studio can't see
 * whether Windows is still at it, and may not end what runs as an administrator.
 */
export const LONG_MS = { asking: 3 * 60_000, working: 10 * 60_000 } as const;

/** What was already said yes to, for the start after a restart or a quit. */
export interface SavedSetup {
  readonly yes: true;
  /** When Windows said that it needs a restart. */
  readonly turned_on_at?: number;
}

export interface PcReading {
  readonly pc: WindowsPc;
  /** Whether Windows can run a Linux since its last start. It can't right after the part was turned on. */
  readonly started: boolean;
}

export type TurnedOn = { readonly end: "refused" } | { readonly end: "ended"; readonly code: number } | { readonly end: "failed"; readonly said: string };

/** `none`, or a disk that Windows doesn't know (`unknown_disk`), or an unfinished one that isn't Studio's (`name_taken`). */
export type FoundLinux = "none" | "whole" | "half" | "name_taken" | "unknown_disk" | "unknown";

/** A step of Windows' that stopped. */
export class SetupError extends Error {
  constructor(
    readonly why: SetupStop,
    readonly code: string,
    readonly said?: string,
  ) {
    super(code);
  }
}

/** What the steps ask of the PC. */
export interface SetupPc {
  linux(): Promise<FoundLinux>;
  /** `undefined`: Windows didn't answer. Changes nothing. */
  read(): Promise<PcReading | undefined>;
  freeGb(): Promise<number | null>;
  restartedSince(at: number): boolean;
  saved(): Promise<SavedSetup | undefined>;
  save(saved: SavedSetup | undefined): Promise<void>;
  /** Asks Windows to turn on, or update, its part for Linux. Windows asks the owner for an administrator; `answered` when they said yes. */
  turnOn(how: "install" | "update", answered: () => void): Promise<TurnedOn>;
  /** Brings in Studio's Linux and runs one command in it. Rejects with a `SetupError`. */
  bringIn(progress: (percent: number) => void): Promise<void>;
  /** Removes a half-made Linux. Only called when `linux()` said `half`. */
  removeHalf(): Promise<void>;
  /** Whether Studio opens by itself, once, at the next sign-in. */
  openAtNextSignIn(on: boolean): Promise<void>;
  /** Whether Windows took it. */
  restart(): Promise<boolean>;
  openSettings(page: "recovery" | "update" | "storage"): Promise<void>;
  startKernel(): void;
  kernelRuns(): Promise<boolean>;
}

export interface SetupDeps {
  readonly pc: SetupPc;
  readonly tell: (state: SetupState) => void;
  readonly quit: () => void;
  readonly log: (line: string) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
}

export interface Setup {
  /** Looks once. With Studio's Linux there the kernel is started and there is nothing to set up. */
  begin(): Promise<void>;
  /** Waits for `begin`'s first look, so an ordinary start never shows a setup page. */
  get(): Promise<SetupState>;
  press(action: SetupAction): Promise<void>;
}

/** Why this PC can't run Studio yet. A figure that Windows didn't give never blocks. */
export function blockOf(pc: WindowsPc): SetupBlock | undefined {
  if (pc.build < PC_NEEDS.build) return "windows_old";
  if (!pc.chip_fits) return "chip";
  if (pc.memory_gb !== null && pc.memory_gb < PC_NEEDS.memory_gb) return "memory";
  if (pc.linux === "not_allowed") return "not_allowed";
  if (pc.virtualization === "off") return "virtualization";
  return pc.free_gb !== null && pc.free_gb < PC_NEEDS.free_gb ? "space" : undefined;
}

/** Windows turning its part on, from its question to its end. */
interface AtIt {
  asking: boolean;
  readonly update: boolean;
  /** When the question came, or its yes. */
  since: number;
  long: { readonly looked: string | null } | undefined;
  end: Promise<TurnedOn> | undefined;
}

export function createSetup({ pc, tell, quit, log, sleep, now }: SetupDeps): Setup {
  let state: SetupState = { step: "checking" };
  let looked: () => void = () => undefined;
  const firstLook = new Promise<void>((done) => (looked = done));
  let busy = false;
  /** What Windows was asked to turn on, until it has ended. As long as it runs no second one is begun. */
  let atIt: AtIt | undefined;
  let checkNow = false;

  const at = (next: SetupState): void => {
    state = next;
    looked();
    tell(next);
  };
  const fail = (failure: Omit<SetupFailure, "when">): void => {
    log(`setting up stopped at ${failure.at} (${failure.code})`);
    at({ step: "failed", failure: { ...failure, when: new Date(now()).toISOString() } });
  };

  /** Looks at the PC and shows what it needs. With an earlier yes it goes on by itself. */
  async function look(yes: boolean): Promise<void> {
    at({ step: "checking" });
    const reading = await pc.read();
    if (reading === undefined) return at({ step: "blocked", pc: null, why: "unknown" });
    const why = blockOf(reading.pc);
    if (why !== undefined) return at({ step: "blocked", pc: reading.pc, why });
    const turnedOnAt = (await pc.saved())?.turned_on_at;
    if (!reading.started && turnedOnAt !== undefined && !pc.restartedSince(turnedOnAt)) return waitForRestart();
    if (yes && reading.pc.linux === "on") return bringIn();
    at({ step: "ready", pc: reading.pc, refused: false });
  }

  async function waitForRestart(): Promise<void> {
    await pc.openAtNextSignIn(true);
    at({ step: "restart", refused: false });
  }

  async function turnOn(before: WindowsPc): Promise<void> {
    const update = before.linux === "old";
    const turned = await turnedOn(update);
    if (turned === "on") return bringIn();
    if (turned.end === "refused") return at({ step: "ready", pc: before, refused: true });
    if (turned.end === "failed") return fail({ at: "turn_on", why: "windows", code: "not_started", said: turned.said });

    // Windows' own code says little, so what is there now decides.
    const reading = await pc.read();
    if (reading?.pc.linux === "on") return bringIn();
    const code = `windows_${turned.code}`;
    if (reading === undefined) return fail({ at: "turn_on", why: "no_answer", code });
    if (turned.code !== 0) return fail({ at: "turn_on", why: "windows", code });
    if (!reading.started) {
      await pc.save({ yes: true, turned_on_at: now() });
      return waitForRestart();
    }
    // It is on, and Windows' own older copy of it is all there is.
    if (update) return fail({ at: "turn_on", why: "windows", code: "still_old" });
    at({ step: "ready", pc: { ...reading.pc, linux: "old" }, refused: false });
  }

  function showAtIt({ asking, update, long }: AtIt): void {
    at({ step: "turning_on", asking, update, ...(long === undefined ? {} : { long }) });
  }

  function askWindows(update: boolean): AtIt {
    const asked: AtIt = { asking: true, update, since: now(), long: undefined, end: undefined };
    asked.end = pc.turnOn(update ? "update" : "install", () => {
      // From here on it is Windows' own work, which has its own time.
      Object.assign(asked, { asking: false, since: now(), long: undefined });
      if (state.step === "turning_on") showAtIt(asked);
    });
    const over = (): void => void (atIt = undefined);
    asked.end.then(over, over);
    return asked;
  }

  /** How Windows ended it, however long that takes. `on`: the owner had Studio look, and it is on already. */
  async function turnedOn(update: boolean): Promise<TurnedOn | "on"> {
    if (atIt !== undefined) Object.assign(atIt, { since: now(), long: undefined });
    else atIt = askWindows(update);
    const mine = atIt;
    checkNow = false;
    showAtIt(mine);
    for (;;) {
      const turned = await Promise.race([mine.end, sleep(1000)]);
      if (turned !== undefined) return turned;
      if (mine.long === undefined && now() - mine.since >= LONG_MS[mine.asking ? "asking" : "working"]) {
        log(`Windows takes long to turn Linux on (${mine.asking ? "its question is open" : "said yes to"})`);
        mine.long = { looked: null };
        showAtIt(mine);
      }
      if (!checkNow) continue;
      checkNow = false;
      if ((await pc.read())?.pc.linux === "on") return "on";
      if (mine.long === undefined) continue;
      mine.long = { looked: new Date(now()).toISOString() };
      showAtIt(mine);
    }
  }

  /** Removes what a stopped copy left. Windows does that itself when the copy ends, and may need a moment. */
  async function cleared(): Promise<"gone" | "busy" | "no_answer"> {
    for (const until = now() + CLEARED_WITHIN_MS; ; await sleep(1000)) {
      const found = await pc.linux();
      if (found === "none") return "gone";
      if (found !== "half" && found !== "unknown") return "busy";
      if (now() < until) continue;
      // Without Windows' own word that it is unfinished, nothing is removed.
      if (found === "unknown") return "no_answer";
      break;
    }
    try {
      await pc.removeHalf();
    } catch {
      return "busy";
    }
    return (await pc.linux()) === "none" ? "gone" : "busy";
  }

  async function bringIn(): Promise<void> {
    at({ step: "linux", percent: 0 });
    const found = await pc.linux();
    if (found === "whole") return startKernel();
    if (found === "unknown") return fail({ at: "linux", why: "no_answer", code: "registry_no_answer" });
    if (found === "name_taken" || found === "unknown_disk") return fail({ at: "linux", why: found, code: found });
    if (found === "half") {
      const left = await cleared();
      if (left !== "gone") return fail({ at: "linux", why: left, code: "half_made_linux_stays" });
    }
    const free = await pc.freeGb();
    if (free !== null && free < COPY_NEEDS_GB) return fail({ at: "linux", why: "space", code: "disk_full" });
    await pc.save({ yes: true });
    try {
      let shown = 0;
      await pc.bringIn((percent) => {
        // 100 only when Windows says that it is done.
        const next = Math.min(99, Math.floor(percent));
        if (next > shown) at({ step: "linux", percent: (shown = next) });
      });
    } catch (err) {
      const stopped = err instanceof SetupError ? err : new SetupError("windows", err instanceof Error ? err.name : "error");
      const rest = await cleared();
      const left = await pc.freeGb();
      const why = rest !== "gone" ? rest : left !== null && left < COPY_NEEDS_GB ? "space" : stopped.why;
      return fail({ at: "linux", why, code: stopped.code, ...(stopped.said === undefined ? {} : { said: stopped.said }) });
    }
    return startKernel();
  }

  async function startKernel(): Promise<void> {
    at({ step: "kernel" });
    pc.startKernel();
    for (const until = now() + KERNEL_WITHIN_MS; !(await pc.kernelRuns()); await sleep(1000)) {
      if (now() >= until) return fail({ at: "kernel", why: "kernel", code: "kernel_not_ready" });
    }
    await pc.openAtNextSignIn(false);
    at({ step: "accounts" });
  }

  /** Until this the yes stays saved, so a start after a quit comes back to the accounts. */
  async function open(): Promise<void> {
    if (state.step !== "accounts") return;
    await pc.save(undefined);
    at({ step: "none" });
  }

  async function go(): Promise<void> {
    if (state.step === "ready") return state.pc.linux === "on" ? bringIn() : turnOn(state.pc);
    if (state.step !== "failed") return;
    const { at: where } = state.failure;
    if (where === "kernel") return startKernel();
    await look(true);
    // The yes was given: Windows asks again, and Studio doesn't.
    const after = state as SetupState;
    if (where === "turn_on" && after.step === "ready") return turnOn(after.pc);
  }

  async function help(): Promise<void> {
    if (state.step !== "blocked") return;
    if (state.why === "virtualization") return pc.openSettings("recovery");
    if (state.why === "windows_old") return pc.openSettings("update");
    if (state.why === "space") return pc.openSettings("storage");
  }

  async function restart(): Promise<void> {
    if (state.step === "restart" && !(await pc.restart())) at({ step: "restart", refused: true });
  }

  const does: Readonly<Record<SetupAction, () => Promise<void>>> = {
    go,
    help,
    restart,
    open,
    check: async () => {
      if (state.step === "blocked" || state.step === "ready") await look((await pc.saved()) !== undefined);
    },
    later: async () => {
      if (state.step === "restart") quit();
    },
  };

  /** One at a time: a second press while a step runs does nothing. A step that throws is a stop like any other. */
  async function alone(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await work();
    } catch (err) {
      const where = state.step === "kernel" ? "kernel" : state.step === "linux" ? "linux" : "turn_on";
      fail({ at: where, why: "windows", code: err instanceof Error ? err.name : "error" });
    } finally {
      busy = false;
    }
  }

  return {
    begin: () =>
      alone(async () => {
        const found = await pc.linux();
        const begun = (await pc.saved()) !== undefined;
        if (found === "whole" && begun) return startKernel();
        if (found === "whole" || found === "unknown") {
          pc.startKernel();
          return at({ step: "none" });
        }
        await look(begun);
      }),
    get: async () => {
      await firstLook;
      return state;
    },
    press: async (action) => {
      // The step still runs, and looks by itself.
      if (action === "check" && state.step === "turning_on" && state.long !== undefined) checkNow = true;
      else await alone(does[action]);
    },
  };
}
