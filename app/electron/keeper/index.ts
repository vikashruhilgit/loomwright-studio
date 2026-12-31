// The keeper (D238): on Windows, a second start of Studio with no window. It holds the kernel in Studio's Linux open and
// is its host, as launchd and the Mac are on the Mac (docs/architecture/keeper.md). It begins when the owner signs in to
// Windows or opens Studio, and goes on when Studio is quit.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { BrowserWindow, Notification, app, powerMonitor, powerSaveBlocker, safeStorage } from "electron";
import type { KernelUpdate } from "../../src/api/contract";
import { parseDeepLink } from "../../src/screens/menubar/state";
import { API_TOKEN_KEYCHAIN_SERVICE, resolveDataDir } from "../kernel-place";
import { APP_USER_MODEL_ID, postNotice } from "../notices";
import { noKeeper, openDoor } from "./door";
import type { KeeperAnswer } from "./door";
import { mayBeAtWork, setUpUpdate } from "../update";
import { lockSaved, openSavedKeys } from "./keys";
import type { SavedKeys } from "./keys";
import { openLog } from "./log";
import { createComputerReader, createPowerReader, saysNothing } from "./readings";
import type { PageBattery } from "./readings";
import { createKernelRun } from "./run";
import { ALREADY_KEPT, orSay, sayHowItGoes } from "./start";
import { LOOK_EVERY_MS, createKeeperWatch } from "./watch";
import { KERNEL_ARGS, STUDIO_LINUX, WSL_ENV, hasLinux, installerRuns, kernelAnswers, studiosLinux, wslExe } from "./windows";

/** What Studio is started with to be the keeper. A plain word and no option: the packaged app refuses those (D244). */
export const KEEPER_WORD = "keeper";
/** The keeper's name in Windows' list of what starts at sign-in. The app's own entry has another. */
const SIGN_IN_NAME = "dev.loomwright.studio.keeper";

export const isKeeperStart = (argv: readonly string[]): boolean => argv.slice(1).includes(KEEPER_WORD);
export const keeperDir = (): string => join(app.getPath("userData"), "keeper");
const keeperArgs = (): string[] => (app.isPackaged ? [KEEPER_WORD] : [app.getAppPath(), KEEPER_WORD]);

const logPath = (): string => join(resolveDataDir(process.env), "logs", "kernel.err.log");

/** A line of the app's. In the log that "Kernel log" opens, and by the keeper's own rules only the keeper begins a new one. */
function appSays(line: string): void {
  openLog(logPath(), Number.POSITIVE_INFINITY)(`${new Date().toISOString()} app: ${line}\n`);
}

/** A keeper that already runs takes it as "start the kernel if it ended", and the new one ends. */
function startKeeper(): ChildProcess {
  // An unpackaged run may use a profile of its own, and its keeper then has to as well.
  const args = app.isPackaged ? keeperArgs() : [`--user-data-dir=${app.getPath("userData")}`, ...keeperArgs()];
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", windowsHide: true, cwd: dirname(process.execPath) });
  sayHowItGoes(child, appSays);
  child.unref();
  return child;
}

/** Why the app may not start a keeper by itself now. What isn't known is a reason too: it is looked at again in a moment. */
async function whyNotNow(goneMs: number): Promise<string | undefined> {
  if ((await studiosLinux()).state !== "whole") return "Windows doesn't list Studio's Linux as ready";
  if (await mayBeAtWork(keeperDir(), goneMs)) return "an update of the kernel was cut off, and may still be at work";
  return (await installerRuns()) === false ? undefined : "Studio may be being installed or uninstalled";
}

export interface OwnKeeper {
  /** Called once Studio's Linux is there. From then on the app looks after the keeper. */
  start(): void;
  /** The owner opened Studio again. */
  opened(): void;
  /** Studio quits, and the keeper goes on. */
  leave(): void;
}

/** The app's side of its keeper, on Windows. */
export function createOwnKeeper(): OwnKeeper {
  let mine: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  const start = (): void => void (mine = startKeeper());
  const runs = (): boolean => mine?.pid !== undefined && mine.exitCode === null && mine.signalCode === null;
  const watch = createKeeperWatch({ gone: async () => !runs() && (await noKeeper(keeperDir())), held: whyNotNow, start, log: appSays });
  return {
    start: () => {
      start();
      timer ??= setInterval(() => void watch.look(), LOOK_EVERY_MS);
    },
    opened: watch.opened,
    leave: () => {
      watch.stop();
      clearInterval(timer);
    },
  };
}

/** The keeper starts with the owner's sign-in, for this user only. A choice the owner made in Windows' own list stays. */
function startAtSignIn(): void {
  if (!app.isPackaged) return;
  const { launchItems } = app.getLoginItemSettings();
  const now = launchItems.find((item) => item.name === SIGN_IN_NAME);
  if (now !== undefined && now.path.toLowerCase() === process.execPath.toLowerCase()) return;
  app.setLoginItemSettings({ openAtLogin: true, name: SIGN_IN_NAME, path: process.execPath, args: keeperArgs(), enabled: now?.enabled ?? true });
}

/** Reads the battery through a hidden page, which is there only while the PC has a battery to speak of. */
function createBattery(): { read(): Promise<PageBattery | undefined>; askAgain(): void } {
  let page: BrowserWindow | undefined;
  let ask = true;
  const read = async (): Promise<PageBattery | undefined> => {
    if (!ask) return undefined;
    try {
      if (page === undefined) {
        page = new BrowserWindow({ show: false, width: 1, height: 1, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        await page.loadFile(join(app.getAppPath(), "dist", "battery.html"));
      }
      const battery = (await page.webContents.executeJavaScript("navigator.getBattery().then(({ level, charging, dischargingTime }) => ({ level, charging, dischargingTime }))")) as PageBattery;
      if (!saysNothing(battery)) return battery;
    } catch {
      // Not known this time.
    }
    ask = false;
    page?.destroy();
    page = undefined;
    return undefined;
  };
  return { read, askAgain: () => void (ask = true) };
}

/** The whole life of the keeper. Call before Electron is ready. */
export async function runKeeper(): Promise<void> {
  const dir = keeperDir();
  // Its own profile: the lock below is one for each profile, and so is the key that the saved keys are encrypted with.
  app.setPath("userData", dir);
  app.setPath("sessionData", dir);
  if (!app.requestSingleInstanceLock()) return app.exit(ALREADY_KEPT);
  app.setAppUserModelId(APP_USER_MODEL_ID);
  app.disableHardwareAcceleration();
  // The battery's page comes and goes.
  app.on("window-all-closed", () => undefined);

  const write = openLog(logPath());
  const log = (line: string): void => write(`${new Date().toISOString()} keeper: ${line}\n`);
  // Without this Electron shows a box of its own about it, and goes on half working.
  process.on("uncaughtException", (err) => {
    log(`the keeper failed (${err.name}) and ends. Opening Studio starts it again`);
    app.exit(1);
  });
  await orSay(() => keep(dir, write, log), log, () => app.exit(1));
}

async function keep(dir: string, write: (text: string | Buffer) => void, log: (line: string) => void): Promise<void> {
  await app.whenReady();

  if (!(await hasLinux())) {
    log("Studio's Linux isn't set up on this PC, so there is no kernel to start");
    return app.exit(0);
  }
  startAtSignIn();

  let keys: SavedKeys;
  try {
    keys = await openSavedKeys(dir, { encrypt: (v) => safeStorage.encryptString(v), decrypt: (v) => safeStorage.decryptString(v) }, log);
  } catch {
    log("the saved keys can't be read, so the kernel is not started. Opening Studio tries once more");
    return app.exit(1);
  }

  await lockSaved(dir, keys.lost, () => {
    log("Windows hasn't stored Studio's own key yet, so nothing could be saved. The kernel starts as soon as it is there");
    new Notification({ title: "Studio is waiting for Windows", body: "Windows hasn't stored Studio's own key yet, so nothing can be saved. Studio starts by itself once it is there. If this stays, check that the disk isn't full and restart the PC." }).show();
  });

  const powerReader = createPowerReader();
  const battery = createBattery();
  let blocker: number | undefined;
  const run = createKernelRun({
    start: () => spawn(wslExe(), ["-d", STUDIO_LINUX, ...KERNEL_ARGS], { stdio: "pipe", windowsHide: true, env: { ...process.env, ...WSL_ENV } }),
    keys,
    answers: (port) => kernelAnswers(port),
    notice: async ({ title, body, link }) => {
      const to = parseDeepLink(link);
      return to.kind === "notification" && postNotice({ id: to.id, title, body }, Notification);
    },
    awake: (on) => {
      if (on) blocker ??= powerSaveBlocker.start("prevent-app-suspension");
      else if (blocker !== undefined) {
        powerSaveBlocker.stop(blocker);
        blocker = undefined;
      }
      return true;
    },
    power: async () => powerReader.read(powerMonitor.onBatteryPower, await battery.read()),
    computer: createComputerReader(process.env.SystemDrive ?? "C:"),
    output: write,
    log,
  });
  const changed = (): void => {
    battery.askAgain();
    run.powerChanged();
  };
  powerMonitor.on("suspend", () => powerReader.slept());
  powerMonitor.on("resume", () => {
    powerReader.woke();
    changed();
  });
  powerMonitor.on("on-battery", changed);
  powerMonitor.on("on-ac", changed);

  const update = await setUpUpdate({ dir, resources: process.resourcesPath, run, token: () => keys.get(API_TOKEN_KEYCHAIN_SERVICE), log });
  await openDoor(dir, (word): KeeperAnswer | KernelUpdate => {
    if (word === "update start") void update.start();
    if (word === "update stop") update.stop();
    if (word !== "kernel") return update.state();
    const now = run.state();
    if (now.state !== "running") return now;
    const token = keys.get(API_TOKEN_KEYCHAIN_SERVICE);
    return token === undefined ? { state: "starting" } : { ...now, token };
  });
  app.on("second-instance", () => void update.begin());
  await update.begin();
}
