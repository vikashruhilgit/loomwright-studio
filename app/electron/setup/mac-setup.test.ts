// The order of the first start on a Mac and of a later DMG, against a Mac of this test's own.
import { describe, expect, it } from "vitest";
import type { MacSetupState } from "../../src/api/mac-setup";
import { ANSWERS_WITHIN_MS, createMacSetup } from "./mac-setup";
import type { Installed, InstalledKernel, MacSetup, MacSteps, SavedMacSetup, Unpacked } from "./mac-setup";

const NEW = "0.0.2+new";
const OURS: InstalledKernel = { ours: true, version: "0.0.1+old" };
const OWN: InstalledKernel = { ours: false, version: "0.0.0" };
const NO_START: Installed = { ok: false, said: "it ended" };

interface Play {
  place?: ReturnType<MacSteps["place"]>;
  free?: number | null;
  installed?: InstalledKernel;
  saved?: SavedMacSetup;
  unpacked?: Unpacked | Error;
  install?: Installed | Error;
  kernel?: boolean;
  sessions?: (number | undefined)[];
  onUnpack?: () => void;
  onInstalled?: () => void;
  onSleep?: () => void;
  /** How many times an install from before is still found. */
  installing?: number;
}

function play(mac: Play): { readonly setup: MacSetup; readonly did: string[]; readonly told: MacSetupState[]; readonly steps: () => string[]; readonly saved: () => SavedMacSetup; readonly asked: () => number } {
  const did: string[] = [];
  const told: MacSetupState[] = [];
  let clock = 0;
  let asked = 0;
  let saved = mac.saved ?? {};
  const or = <T,>(value: T | Error): T => {
    if (value instanceof Error) throw value;
    return value;
  };
  const setup = createMacSetup({
    tell: (state) => told.push(state),
    quit: () => did.push("quit"),
    log: () => undefined,
    now: () => clock,
    async sleep(ms) {
      clock += ms;
      mac.onSleep?.();
    },
    mac: {
      version: NEW,
      place: () => mac.place ?? "applications",
      read: async () => ({ macos: "26.1", free_gb: mac.free === undefined ? 100 : mac.free }),
      installed: async () => mac.installed ?? "none",
      saved: async () => saved,
      save: async (next) => void (saved = next),
      async unpack(progress) {
        did.push("unpack");
        progress(40);
        mac.onUnpack?.();
        return or(mac.unpacked ?? "ok");
      },
      async install() {
        did.push("install");
        return or(mac.install ?? { ok: true });
      },
      async installing() {
        if ((mac.installing ?? 0) === 0) return false;
        mac.installing = (mac.installing ?? 0) - 1;
        if (mac.installing === 0) mac.onInstalled?.();
        return true;
      },
      clean: async () => void did.push("clean"),
      async sessions() {
        asked += 1;
        return mac.kernel === true ? (mac.sessions ?? [0]).shift() : "no_kernel";
      },
      tools: async () => ({ git: false, gh: "missing", loomwright: false }),
      help: async (what) => void did.push(what),
    },
  });
  return { setup, did, told, steps: () => told.map(({ step }) => step), saved: () => saved, asked: () => asked };
}

describe("the first start", () => {
  it("only says where to drag Studio when it was opened from the disk file or another folder", async () => {
    for (const place of ["disk", "elsewhere"] as const) {
      const { setup, did, saved } = play({ place });
      await setup.begin();
      expect(await setup.get()).toEqual({ step: "move", from: place });
      await setup.press("go");
      expect(did).toEqual([]);
      await setup.press("quit");
      expect(did).toEqual(["quit"]);
      expect(saved()).toEqual({});
    }
  });

  it("changes nothing before the yes, then copies, installs, and says what is missing until it is left", async () => {
    const { setup, did, steps, saved } = play({});
    await setup.begin();
    expect(steps()).toEqual(["checking", "ready"]);
    expect(did).toEqual(["clean"]);
    expect(saved()).toEqual({});
    await setup.press("go");
    expect(steps()).toEqual(["checking", "ready", "copying", "copying", "starting", "missing"]);
    expect(did).toEqual(["clean", "unpack", "install", "clean"]);
    expect(saved()).toEqual({ yes: true });
    await setup.press("git");
    expect(did.at(-1)).toBe("git");
    await setup.press("open");
    expect(await setup.get()).toEqual({ step: "none" });
    expect(saved()).toEqual({});
  });

  it("doesn't take a yes when there is too little space, and looks again", async () => {
    const mac: Play = { free: 2 };
    const { setup, did } = play(mac);
    await setup.begin();
    expect(await setup.get()).toMatchObject({ step: "ready", space: false });
    await setup.press("go");
    expect(did).toEqual(["clean"]);
    mac.free = null;
    await setup.press("check");
    expect(await setup.get()).toMatchObject({ step: "ready", space: true });
  });

  it("says why it stopped, leaves nothing half-copied, and can be tried again", async () => {
    const mac: Play = { unpacked: "damaged" };
    const { setup, did } = play(mac);
    await setup.begin();
    await setup.press("go");
    expect(await setup.get()).toMatchObject({ step: "failed", failure: { why: "damaged" } });
    expect(did).toEqual(["clean", "unpack", "clean"]);
    mac.unpacked = "ok";
    mac.install = NO_START;
    await setup.press("go");
    expect(await setup.get()).toMatchObject({ step: "failed", failure: { why: "start", said: "it ended" } });
    mac.install = new Error("boom");
    await setup.press("go");
    expect(await setup.get()).toMatchObject({ step: "failed", failure: { why: "start" } });
    expect(did.at(-1)).toBe("clean");
    mac.install = { ok: true };
    await setup.press("go");
    expect(await setup.get()).toMatchObject({ step: "missing" });
  });

  it("goes on after Studio was quit in the middle", async () => {
    const { setup, did } = play({ saved: { yes: true }, installed: { ours: true, version: NEW }, kernel: true });
    await setup.begin();
    expect(await setup.get()).toMatchObject({ step: "missing" });
    expect(did).not.toContain("install");

    const silent = play({ saved: { yes: true }, installed: { ours: true, version: NEW } });
    await silent.setup.begin();
    expect(await silent.setup.get()).toMatchObject({ step: "failed", failure: { code: "kernel_no_answer", when: new Date(ANSWERS_WITHIN_MS).toISOString() } });
  });

  it("waits for the install that goes on from before, and doesn't ask for a second one", async () => {
    const mac: Play = { saved: { yes: true }, installing: 3, kernel: true, onInstalled: () => (mac.installed = { ours: true, version: NEW }) };
    const { setup, did, steps } = play(mac);
    await setup.begin();
    expect(steps()).toEqual(["starting", "starting", "missing"]);
    expect(did).toEqual(["clean"]);
  });

  it("asks again when that one ended without a kernel", async () => {
    const { setup, steps } = play({ saved: { yes: true }, installing: 2 });
    await setup.begin();
    expect(steps()).toEqual(["starting", "checking", "ready"]);
  });

  it("is never drawn where a kernel is there already, or where it can't be told", async () => {
    for (const mac of [{ installed: OURS }, { installed: OWN }, { installed: "unknown" }, { kernel: true }] as const) {
      const { setup, told } = play(mac);
      await setup.begin();
      expect(told).toEqual([{ step: "none" }]);
    }
  });
});

describe("a later DMG", () => {
  const begun = async (mac: Play): Promise<ReturnType<typeof play>> => {
    const played = play(mac);
    await played.setup.begin();
    return played;
  };

  it("has nothing to offer when the kernel is this Studio's", async () => {
    const { setup, did } = await begun({ installed: { ours: true, version: NEW } });
    expect(setup.update.state()).toEqual({ state: "none" });
    await setup.update.start();
    expect(did).toEqual(["clean"]);
  });

  it("offers the change, waits for every session, and then changes", async () => {
    const { setup, did } = await begun({ installed: OURS, kernel: true, sessions: [2, undefined, 0] });
    expect(setup.update.state()).toEqual({ state: "offered", fits: true });
    expect(did).toEqual(["clean"]);
    await setup.update.start();
    expect(did).toEqual(["clean", "unpack", "install", "clean"]);
    expect(setup.update.state()).toEqual({ state: "none" });
  });

  it("never installs beside an install that goes on from before: it waits, and then there is nothing left to do", async () => {
    const mac: Play = { installed: OURS, kernel: true, installing: 3, onInstalled: () => (mac.installed = { ours: true, version: NEW }) };
    const { setup, did } = await begun(mac);
    await setup.update.start();
    expect(mac.installing).toBe(0);
    expect(did).toEqual(["clean", "clean"]);
    expect(setup.update.state()).toEqual({ state: "none" });
  });

  it("changes the kernel after an install from before that failed", async () => {
    const { setup, did } = await begun({ installed: OURS, kernel: true, installing: 2 });
    await setup.update.start();
    expect(did).toEqual(["clean", "unpack", "install", "clean"]);
  });

  it("doesn't take a kernel that gives no answer for one in which nothing runs", async () => {
    const mac: Play = { installed: OURS, kernel: true, sessions: [undefined, undefined, 1, undefined, 0] };
    const { setup, did, asked } = await begun(mac);
    await setup.update.start();
    expect(asked()).toBe(5);
    expect(did).toEqual(["clean", "unpack", "install", "clean"]);
  });

  it("can be stopped while the kernel gives no answer", async () => {
    const { setup, did } = await begun({ installed: OURS, kernel: true, sessions: [], onSleep: () => setup.update.stop() });
    await setup.update.start();
    expect(did).toEqual(["clean", "unpack", "clean"]);
  });

  it("says so when the new one didn't start and the old one is back, and when neither runs", async () => {
    const mac: Play = { installed: OURS, install: NO_START, kernel: true };
    const { setup } = await begun(mac);
    await setup.update.start();
    expect(setup.update.state()).toEqual({ state: "offered", fits: true, failed: "no_start" });
    mac.kernel = false;
    await setup.update.start();
    expect(setup.update.state()).toMatchObject({ failed: "no_kernel" });
    mac.unpacked = "damaged";
    await setup.update.start();
    expect(setup.update.state()).toMatchObject({ failed: "damaged" });
    mac.unpacked = new Error("no folder");
    await setup.update.start();
    expect(setup.update.state()).toMatchObject({ failed: "copy" });
  });

  it("stops when the owner says so, before the kernel is touched", async () => {
    const mac: Play = { installed: OURS };
    const { setup, did } = await begun(mac);
    mac.onUnpack = () => setup.update.stop();
    await setup.update.start();
    expect(did).toEqual(["clean", "unpack", "clean"]);
    expect(setup.update.state()).toEqual({ state: "offered", fits: true });
  });

  it("leaves a kernel from the code alone, remembers that, and changes it only on a yes", async () => {
    const { setup, did, saved } = await begun({ installed: OWN });
    expect(setup.update.state()).toEqual({ state: "own", kept: false });
    await setup.update.keep();
    expect(saved()).toEqual({ keep_own: true });
    expect(setup.update.state()).toEqual({ state: "own", kept: true });
    expect(did).toEqual(["clean"]);
    const again = await begun({ installed: OWN, saved: { keep_own: true } });
    expect(again.setup.update.state()).toEqual({ state: "own", kept: true });
    await again.setup.update.start();
    expect(again.did).toContain("install");
  });
});
