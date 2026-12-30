// The first start on a Windows PC, against a PC played here: what is asked of it, in which order, and that nothing is
// asked before the owner's yes. What Windows really answers is tried on a Windows machine
// (`e2e/windows-first-start.spec.ts`).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SetupState, WindowsPc } from "../../src/api/contract";
import { SetupError, blockOf, createSetup } from "./setup";
import type { FoundLinux, PcReading, SavedSetup, Setup, SetupPc, TurnedOn } from "./setup";
import { NEXT_SIGN_IN, copyIn, readingOf, stopOf, windowsPc } from "./windows";

const PC: WindowsPc = { build: 26_100, chip_fits: true, memory_gb: 16, drive: "C:", free_gb: 212, virtualization: "on", linux: "off" };
const reading = (pc: Partial<WindowsPc> = {}, started = pc.linux === "on" || pc.linux === "old"): PcReading => ({ pc: { ...PC, ...pc }, started });

/** What is on the played PC. A test changes it between presses, as Windows would. */
interface World {
  linux: FoundLinux;
  reading: PcReading | undefined;
  saved: SavedSetup | undefined;
  restarted: boolean;
  free: number | null;
  turnOn: (answered: () => void) => TurnedOn | Promise<TurnedOn>;
  bringIn: () => void;
  removeHalf: () => void;
  kernel: boolean;
}

const tick = (): Promise<void> => new Promise((done) => setImmediate(done));

function play(start: Partial<World> = {}): { world: World; asked: string[]; steps: string[]; setup: Setup; state: () => Promise<SetupState>; quits: () => number } {
  const world: World = {
    linux: "none",
    reading: reading(),
    saved: undefined,
    restarted: false,
    free: 212,
    turnOn: () => ({ end: "ended", code: 0 }),
    bringIn: () => void (world.linux = "whole"),
    removeHalf: () => void (world.linux = "none"),
    kernel: true,
    ...start,
  };
  const asked: string[] = [];
  const steps: string[] = [];
  let clock = Date.parse("2026-12-28T10:00:00Z");
  let quits = 0;
  const pc: SetupPc = {
    linux: async () => world.linux,
    read: async () => world.reading,
    freeGb: async () => world.free,
    restartedSince: () => world.restarted,
    saved: async () => world.saved,
    save: async (saved) => {
      asked.push(saved === undefined ? "forget" : "save");
      world.saved = saved;
    },
    turnOn: async (how, answered) => {
      asked.push(how);
      const end = await world.turnOn(answered);
      if (end.end === "ended") answered();
      return end;
    },
    bringIn: async (progress) => {
      asked.push("bring in");
      progress(40);
      world.bringIn();
      progress(100);
    },
    removeHalf: async () => {
      asked.push("remove");
      world.removeHalf();
    },
    openAtNextSignIn: async (on) => void asked.push(on ? "open again" : "don't open again"),
    restart: async () => {
      asked.push("restart");
      return true;
    },
    openSettings: async (page) => void asked.push(`settings ${page}`),
    startKernel: () => void asked.push("kernel"),
    kernelRuns: async () => world.kernel,
  };
  const setup = createSetup({ pc, tell: (state) => steps.push(state.step), quit: () => void (quits += 1), log: () => undefined, sleep: async (ms) => { clock += ms; await tick(); }, now: () => clock });
  return { world, asked, steps, setup, state: () => setup.get(), quits: () => quits };
}

describe("the first start", () => {
  it("with Studio's Linux there: the kernel is started, nothing is read or changed, and no page shows", async () => {
    for (const linux of ["whole", "unknown"] as const) {
      const { setup, asked, steps } = play({ linux });
      await setup.begin();
      expect(asked).toEqual(["kernel"]);
      expect(steps).toEqual(["none"]);
    }
  });

  it("without a yes nothing on the PC changes, however often it looks", async () => {
    const { setup, asked, state } = play();
    await setup.begin();
    await setup.press("check");
    for (const press of ["restart", "later", "help"] as const) await setup.press(press);
    expect(await state()).toEqual({ step: "ready", pc: PC, refused: false });
    expect(asked).toEqual([]);
  });

  it("a PC without Linux on Windows: one yes, a restart, and it goes on by itself to the running kernel", async () => {
    const first = play();
    await first.setup.begin();
    await first.setup.press("go");
    expect(await first.state()).toEqual({ step: "restart", refused: false });
    expect(first.asked).toEqual(["install", "save", "open again"]);
    // Opened again before the restart: it still waits for that, and doesn't ask twice.
    const early = play({ saved: first.world.saved });
    await early.setup.begin();
    expect((await early.state()).step).toBe("restart");
    await early.setup.press("later");
    expect(early.quits()).toBe(1);

    const after = play({ saved: first.world.saved, restarted: true, reading: reading({ linux: "on" }) });
    await after.setup.begin();
    expect(after.steps).toEqual(["checking", "linux", "linux", "linux", "kernel", "accounts"]);
    expect(after.asked).toEqual(["save", "bring in", "kernel", "don't open again"]);
  });

  it("a no in Windows: nothing has changed, and it can be asked again", async () => {
    const { setup, world, asked, state } = play({ turnOn: () => ({ end: "refused" }) });
    await setup.begin();
    await setup.press("go");
    expect(await state()).toEqual({ step: "ready", pc: PC, refused: true });
    expect(asked).toEqual(["install"]);
    world.turnOn = () => ({ end: "ended", code: 0 });
    await setup.press("go");
    expect((await state()).step).toBe("restart");
  });

  it("Linux on Windows that needs no restart is used at once", async () => {
    const { setup, world, asked, state } = play();
    world.turnOn = () => {
      world.reading = reading({ linux: "on" });
      return { end: "ended", code: 0 };
    };
    await setup.begin();
    await setup.press("go");
    expect((await state()).step).toBe("accounts");
    expect(asked).toEqual(["install", "save", "bring in", "kernel", "don't open again"]);
  });

  it("the accounts come once, also after a quit in the middle of them, and Studio opens when the owner says so", async () => {
    const first = play({ reading: reading({ linux: "on" }) });
    await first.setup.begin();
    await first.setup.press("open");
    expect((await first.state()).step).toBe("ready");
    await first.setup.press("go");
    expect((await first.state()).step).toBe("accounts");
    const again = play({ saved: first.world.saved, linux: "whole" });
    await again.setup.begin();
    expect(again.steps).toEqual(["kernel", "accounts"]);
    await again.setup.press("open");
    expect((await again.state()).step).toBe("none");
    expect(again.asked).toEqual(["kernel", "don't open again", "forget"]);
    expect(again.world.saved).toBeUndefined();
  });

  it("one that is too old is updated, also when turning it on left an old one", async () => {
    const { setup, world, asked, state } = play({ reading: reading({ linux: "off" }, true) });
    await setup.begin();
    await setup.press("go");
    expect(await state()).toMatchObject({ step: "ready", pc: { linux: "old" } });
    world.turnOn = () => {
      world.reading = reading({ linux: "on" });
      return { end: "ended", code: 0 };
    };
    await setup.press("go");
    expect(asked.slice(0, 2)).toEqual(["install", "update"]);
    expect((await state()).step).toBe("accounts");
  });

  it("Windows failed at it: it says so with Windows' code, and Try again asks Windows at once", async () => {
    const { setup, world, asked, state } = play({ turnOn: () => ({ end: "ended", code: -1 }) });
    await setup.begin();
    await setup.press("go");
    expect(await state()).toMatchObject({ step: "failed", failure: { at: "turn_on", why: "windows", code: "windows_-1" } });
    world.turnOn = () => ({ end: "ended", code: 0 });
    await setup.press("go");
    expect(asked.filter((a) => a === "install")).toHaveLength(2);
    expect((await state()).step).toBe("restart");
  });

  describe("Windows takes long to turn it on", () => {
    const ended: TurnedOn = { end: "ended", code: 0 };
    /** Presses the yes and leaves Windows at it, until the test says how it ends. */
    async function begun(yes = true): Promise<ReturnType<typeof play> & { done: (how: TurnedOn) => void; pressed: Promise<void>; until: (is: (state: SetupState) => boolean) => Promise<SetupState> }> {
      let done: (how: TurnedOn) => void = () => undefined;
      const played = play({
        turnOn: (answered) => {
          if (yes) answered();
          return new Promise((end) => (done = end));
        },
      });
      await played.setup.begin();
      const pressed = played.setup.press("go");
      const until = async (is: (state: SetupState) => boolean): Promise<SetupState> => {
        for (let i = 0; i < 5000; i += 1, await tick()) if (is(await played.state())) return played.state();
        throw new Error(`still at ${JSON.stringify(await played.state())}`);
      };
      await until((s) => s.step === "turning_on" && s.asking !== yes);
      return { ...played, done: (how) => done(how), pressed, until };
    }
    const long = (s: SetupState): boolean => s.step === "turning_on" && s.long !== undefined;

    it("past the limit the page says so, and Windows is still waited for: a slow one that works goes on by itself", async () => {
      const { done, pressed, until, asked, state } = await begun();
      expect(await until(long)).toEqual({ step: "turning_on", asking: false, update: false, long: { looked: null } });
      done(ended);
      await pressed;
      expect((await state()).step).toBe("restart");
      expect(asked).toEqual(["install", "save", "open again"]);
    });

    it("Windows' question left open says so as well, and a late yes begins the time anew", async () => {
      let say: () => void = () => undefined;
      const played = play({ turnOn: (answered) => ((say = answered), new Promise(() => undefined)) });
      await played.setup.begin();
      void played.setup.press("go");
      const seen = async (is: (s: SetupState) => boolean): Promise<void> => {
        for (let i = 0; i < 5000; i += 1, await tick()) if (is(await played.state())) return;
        throw new Error("never");
      };
      await seen((s) => long(s) && s.step === "turning_on" && s.asking);
      say();
      expect(await played.state()).toEqual({ step: "turning_on", asking: false, update: false });
      await seen(long);
    });

    it("Check again only looks: Windows isn't asked a second time while it is still at it", async () => {
      const { setup, until, asked, state } = await begun();
      await until(long);
      for (const press of ["go", "check", "check"] as const) await setup.press(press);
      expect(await until((s) => s.step === "turning_on" && typeof s.long?.looked === "string")).toMatchObject({ step: "turning_on", asking: false });
      expect(asked).toEqual(["install"]);
      expect((await state()).step).toBe("turning_on");
    });

    it("Check again goes on when it is on, also when Windows' own program never ends", async () => {
      const { setup, world, pressed, until, asked, state } = await begun();
      await until(long);
      world.reading = reading({ linux: "on" });
      await setup.press("check");
      await pressed;
      expect((await state()).step).toBe("accounts");
      expect(asked).toEqual(["install", "save", "bring in", "kernel", "don't open again"]);
    });

    it("a later try waits for the one that still runs, and begins no second", async () => {
      const { setup, world, done, pressed, until, asked, state } = await begun();
      await until(long);
      world.reading = reading({ linux: "on" });
      world.bringIn = () => {
        world.reading = reading();
        throw new SetupError("windows", "wsl_1");
      };
      await setup.press("check");
      await pressed;
      expect(await state()).toMatchObject({ step: "failed", failure: { at: "linux" } });
      await setup.press("go");
      expect((await state()).step).toBe("ready");
      const again = setup.press("go");
      await until((s) => s.step === "turning_on" && !s.asking);
      done(ended);
      await again;
      expect((await state()).step).toBe("restart");
      expect(asked.filter((a) => a === "install")).toHaveLength(1);
    });

    it("before the limit Check again does nothing", async () => {
      const { setup, state } = await begun();
      await setup.press("check");
      await tick();
      expect(await state()).toEqual({ step: "turning_on", asking: false, update: false });
    });
  });

  it("a copy that stops: what it left is removed before the words come, and Try again begins a new one", async () => {
    const { setup, world, asked, state } = play({ reading: reading({ linux: "on" }) });
    world.bringIn = () => {
      world.linux = "half";
      throw new SetupError("windows", "Wsl/Service/RegisterDistro/E_FAIL", "it broke");
    };
    await setup.begin();
    await setup.press("go");
    expect(world.linux).toBe("none");
    expect(asked).toEqual(["save", "bring in", "remove"]);
    expect(await state()).toMatchObject({ step: "failed", failure: { at: "linux", why: "windows", code: "Wsl/Service/RegisterDistro/E_FAIL", said: "it broke" } });
    world.bringIn = () => void (world.linux = "whole");
    await setup.press("go");
    expect((await state()).step).toBe("accounts");
  });

  it("a copy that stops because the disk is full says that, whatever Windows called it", async () => {
    const { setup, world, state } = play({ reading: reading({ linux: "on" }) });
    world.bringIn = () => {
      world.free = 1;
      throw new SetupError("windows", "wsl_1");
    };
    await setup.begin();
    await setup.press("go");
    expect(await state()).toMatchObject({ failure: { why: "space", code: "wsl_1" } });
  });

  it("a half-made one from a start that ended is removed first, and one that Windows keeps is not called removed", async () => {
    const saved: SavedSetup = { yes: true };
    const ok = play({ saved, linux: "half", reading: reading({ linux: "on" }) });
    await ok.setup.begin();
    expect(ok.asked.slice(0, 3)).toEqual(["remove", "save", "bring in"]);
    expect((await ok.state()).step).toBe("accounts");
    const stuck = play({
      saved,
      linux: "half",
      reading: reading({ linux: "on" }),
      removeHalf: () => {
        throw new SetupError("windows", "E_ILLEGAL_STATE_CHANGE");
      },
    });
    await stuck.setup.begin();
    expect(await stuck.state()).toMatchObject({ failure: { at: "linux", why: "busy" } });
  });

  it("removes nothing while Windows doesn't say what is there", async () => {
    const { setup, world, asked, state } = play({ reading: reading({ linux: "on" }) });
    world.bringIn = () => {
      world.linux = "unknown";
      throw new SetupError("windows", "wsl_1");
    };
    await setup.begin();
    await setup.press("go");
    expect(asked).toEqual(["save", "bring in"]);
    expect(await state()).toMatchObject({ failure: { at: "linux", why: "no_answer" } });
  });

  it("never brings one in over another, nor removes one that may be the owner's", async () => {
    for (const linux of ["name_taken", "unknown_disk"] as const) {
      const { setup, asked, state } = play({ linux, reading: reading({ linux: "on" }) });
      await setup.begin();
      await setup.press("go");
      expect(await state()).toMatchObject({ failure: { at: "linux", why: linux } });
      expect(asked).toEqual([]);
    }
    // It became whole while the page waited: it is used as it is.
    const { setup, world, asked } = play({ reading: reading({ linux: "on" }) });
    await setup.begin();
    world.linux = "whole";
    await setup.press("go");
    expect(asked).toEqual(["kernel", "don't open again"]);
  });

  it("a kernel that doesn't come: the Linux stays, and Try again starts only the kernel", async () => {
    const { setup, world, asked, state } = play({ reading: reading({ linux: "on" }), kernel: false });
    await setup.begin();
    await setup.press("go");
    expect(await state()).toMatchObject({ failure: { at: "kernel", why: "kernel" } });
    expect(world.linux).toBe("whole");
    world.kernel = true;
    asked.length = 0;
    await setup.press("go");
    expect(asked).toEqual(["kernel", "don't open again"]);
  });

  it("a second press while a step runs does nothing", async () => {
    const { setup, asked } = play();
    await setup.begin();
    await Promise.all([setup.press("go"), setup.press("go")]);
    expect(asked.filter((a) => a === "install")).toHaveLength(1);
  });
});

describe("a PC that can't run it", () => {
  it.each([
    [{ build: 19_045 }, "windows_old", "update"],
    [{ chip_fits: false }, "chip", undefined],
    [{ memory_gb: 4 }, "memory", undefined],
    [{ free_gb: 4 }, "space", "storage"],
    [{ virtualization: "off" }, "virtualization", "recovery"],
    [{ linux: "not_allowed" }, "not_allowed", undefined],
  ] as const)("%j says %s, changes nothing, and goes on once it is put right", async (pc, why, page) => {
    const { setup, world, asked, state } = play({ reading: reading(pc) });
    await setup.begin();
    expect(await state()).toMatchObject({ step: "blocked", why });
    await setup.press("go");
    await setup.press("help");
    expect(asked).toEqual(page === undefined ? [] : [`settings ${page}`]);
    world.reading = reading();
    await setup.press("check");
    expect((await state()).step).toBe("ready");
  });

  it("a figure that Windows didn't give is never a no, and no answer at all is said as that", async () => {
    expect(blockOf({ ...PC, memory_gb: null, free_gb: null, virtualization: "unknown" })).toBeUndefined();
    const { setup, state } = play({ reading: undefined });
    await setup.begin();
    expect(await state()).toEqual({ step: "blocked", pc: null, why: "unknown" });
  });
});

describe("what Windows says", () => {
  const own = { build: 26_100, arm: false, chip_fits: true, drive: "C:", free_gb: 212, usable_gb: 15.7 };
  const said = { hypervisor: false, firmware: true, memory: 17_179_869_184, wsl: "3.0.5.0", allowed: null, hns: true, vmcompute: true, vfpext: true, inbox: false };
  const read = (change: object, mine: object = {}): PcReading | undefined => readingOf(JSON.stringify({ ...said, ...change }), { ...own, ...mine });

  it("on, off, waiting for a restart, too old, and forbidden", () => {
    expect(read({})).toEqual({ started: true, pc: { ...PC, linux: "on" } });
    expect(read({ wsl: null })?.pc.linux).toBe("off");
    // The part is in, and Windows adds its services at the restart.
    expect(read({ vmcompute: false })).toMatchObject({ started: false, pc: { linux: "off" } });
    expect(read({ vfpext: false })?.started).toBe(false);
    expect(read({ vfpext: false }, { build: 22_000 })?.started).toBe(true);
    expect(read({ wsl: "1.2.5.0" })?.pc.linux).toBe("old");
    expect(read({ wsl: null, inbox: true })?.pc.linux).toBe("old");
    expect(read({ allowed: 0 })?.pc.linux).toBe("not_allowed");
  });

  it("virtualization: off only when Windows says off and nothing uses it", () => {
    expect(read({ firmware: false })?.pc.virtualization).toBe("off");
    expect(read({ firmware: false, hypervisor: true })?.pc.virtualization).toBe("on");
    expect(read({ firmware: null, hypervisor: null })?.pc.virtualization).toBe("unknown");
    expect(read({ firmware: false }, { arm: true })?.pc.virtualization).toBe("unknown");
  });

  it("memory as built in, or what Windows can use, and never a guess below it", () => {
    expect(read({ memory: null })?.pc.memory_gb).toBe(16);
    expect(read({ memory: null }, { usable_gb: 5.9 })?.pc.memory_gb).toBeNull();
  });

  it("an answer that can't be read is no answer", () => {
    for (const text of ["", "null", "{}", "At line:1 char:1"]) expect(readingOf(text, own)).toBeUndefined();
  });

  it("why WSL stopped, by its own code", () => {
    expect(stopOf({ code: 1, out: "x\r\nError code: Wsl/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED" })).toMatchObject({ why: "virtualization", code: "Wsl/Service/RegisterDistro/CreateVm/HCS/HCS_E_HYPERV_NOT_INSTALLED" });
    expect(stopOf({ code: 1, out: "Error code: Wsl/ERROR_DISK_FULL" }).why).toBe("space");
    expect(stopOf({ code: null, out: "" })).toMatchObject({ why: "windows", code: "wsl_stopped" });
  });
});

// Writes to Windows' own list, so not on anyone's PC.
describe.skipIf(process.platform !== "win32" || process.env.CI === undefined)("on Windows itself", () => {
  const pc = windowsPc({ resources: "", program: "C:\\Program Files\\A Studio\\Studio.exe", emulated: false, openExternal: async () => undefined, startKernel: () => undefined, kernelRuns: async () => false });
  const list = (): string => execFileSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce"], { encoding: "utf8" });

  it("reads the PC", { timeout: 60_000 }, async () => {
    const read = await pc.read();
    expect(read).toMatchObject({ pc: { chip_fits: true, virtualization: "on", drive: "C:" } });
    expect(read?.pc.memory_gb).toBeGreaterThan(4);
    expect(read?.pc.free_gb).toBeGreaterThan(1);
  });

  it("opens Studio once at the next sign-in, and takes that back", { timeout: 60_000 }, async () => {
    await pc.openAtNextSignIn(true);
    expect(list()).toMatch(new RegExp(`${NEXT_SIGN_IN}\\s+REG_SZ\\s+"C:\\\\Program Files\\\\A Studio\\\\Studio.exe"`));
    await pc.openAtNextSignIn(false);
    expect(list()).not.toContain(NEXT_SIGN_IN);
  });
});

describe("copying Linux in", () => {
  // `wsl.exe` starts a second one that has the same output. Ending the first leaves that one, and it may be what hangs.
  it("gives up on WSL that has stopped, also when another program of WSL's still holds its output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "copy-in-"));
    try {
      writeFileSync(join(dir, "linux"), "x");
      const second = `setTimeout(() => {}, 4000)`;
      const first = `console.log("begun"); require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(second)}], { stdio: "inherit" }); ${second}`;
      const began = Date.now();
      expect(await copyIn(join(dir, "linux"), () => undefined, [process.execPath, "-e", first], 1000)).toMatchObject({ code: null });
      expect(Date.now() - began).toBeLessThan(3000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
