// The one way an e2e spec starts Electron, with every window hidden. A
// visible window takes focus on macOS each time a spec launches it, and the
// suites relaunch often (Linux CI hides this under xvfb, so only a local run
// shows it). Playwright drives, reads and screenshots a hidden window the same
// as a shown one, except that Linux renders a never-shown app window at about
// one frame a second, so on Linux CI the app's window shows (`hidesAppWindow`).
// `scripts/hidden-windows.test.ts` fails any spec that calls
// `electron.launch` or `new BrowserWindow` itself.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { HIDDEN_WINDOW_ENV, hidesAppWindow } from "../electron/hidden-window";
import { watchClosing } from "./closing-evidence";

// No slash at the end: on Windows Playwright starts Electron through a shell, where the last one of `"C:\app\"` escapes
// the closing quote. Electron is then given a folder that isn't there, and no window ever comes.
export const APP_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));

/**
 * On a Mac, `args` for every launch, after the app's folder. macOS keeps an app's open windows and, once a copy was ended
 * hard, asks the person at the Mac whether to reopen them. With this it neither keeps nor asks, for this launch only.
 */
const NO_REOPEN: readonly string[] = process.platform === "darwin" ? ["-ApplePersistenceIgnoreState", "YES"] : [];

let watcher: ChildProcess | undefined;

/**
 * Ends `app` when this process is gone, however that came: killed, crashed or timed out. Otherwise its window would stay on
 * the person's computer. A small process beside this one does it (`end-with-runner.mjs`), one for all of its launches,
 * because an app that is stuck can't end itself.
 */
function endWithRunner(app: ElectronApplication): ElectronApplication {
  if (watcher === undefined) {
    // A group of its own, so that whatever ends the runner's group leaves it alive to do its work.
    watcher = spawn(process.execPath, [join(APP_DIR, "e2e", "end-with-runner.mjs")], { detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    watcher.unref();
    (watcher.stdin as unknown as { unref(): void }).unref();
    watcher.on("error", () => undefined);
    watcher.stdin?.on("error", () => undefined);
  }
  const { stdin } = watcher;
  const started = app.process();
  stdin?.write(`+${started.pid}\n`);
  started.once("exit", () => stdin?.write(`-${started.pid}\n`));
  return app;
}

/** On GitHub's machines, an app that is still there long after `close()` leaves a stack and a picture in `test-results`. */
function seenClosing(app: ElectronApplication): ElectronApplication {
  const started = app.process();
  const close = app.close.bind(app);
  app.close = () => {
    watchClosing(started, join(APP_DIR, "test-results"));
    return close();
  };
  return app;
}

/**
 * `app.close()` asks the app to quit when it has nothing else in hand, as it is for a person who quits. Playwright's own way
 * runs `app.quit()` at once, also in the middle of other code of the app. On a Mac that closed a window while macOS was still
 * moving the keyboard to or from it, and Electron crashed: the box about the crash then lay over the next test's window.
 */
function quitsInTurn(app: ElectronApplication): ElectronApplication {
  const close = app.close.bind(app);
  app.close = async () => {
    // It fails when the app is already gone, and then there is nothing to wait for.
    await app
      .evaluate(({ app: electron }) => {
        const quit = electron.quit.bind(electron);
        electron.quit = () => void setImmediate(quit);
      })
      .catch(() => undefined);
    await close();
  };
  return app;
}

/** This process's environment without its unset keys, the shape `electron.launch({ env })` takes. */
export function processEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return env;
}

/**
 * Launches the built app (`npm run build` first), its window hidden unless `hidesAppWindow` says otherwise.
 *
 * `profile`: this launch's own Electron profile. Without one a launch uses the installed Studio's: while that is open its
 * window storage is locked and nothing a test stores is kept, and while it is closed a test writes into the owner's.
 * `switches`: Chromium switches, for a test that needs a throwaway page treated as an https one.
 * `args`: what the app itself is started with, such as a link on Windows.
 */
export async function launchApp(env: Readonly<Record<string, string>>, profile?: string, switches: readonly string[] = [], args: readonly string[] = []): Promise<ElectronApplication> {
  const hidden: Record<string, string> = hidesAppWindow(process.env, process.platform) ? { [HIDDEN_WINDOW_ENV]: "1" } : {};
  // On Windows a second Studio on one profile hands over to the first and ends, so each launch there has its own.
  if (process.platform === "win32") profile ??= mkdtempSync(join(tmpdir(), "studio-e2e-profile-"));
  return seenClosing(quitsInTurn(endWithRunner(await electron.launch({ args: [...(profile === undefined ? [] : [`--user-data-dir=${profile}`]), ...switches, APP_DIR, ...args, ...NO_REOPEN], cwd: APP_DIR, env: { ...env, ...hidden } }))));
}

/**
 * An ordinary `BrowserWindow` beside Studio's, with Studio's kind of title bar over a page that is one place to drag by. It shows, so
 * only for the tests with a real mouse, which run on GitHub's machines. Answers its id.
 */
export function openPlainWindow(app: ElectronApplication): Promise<number> {
  if (process.env.GITHUB_ACTIONS !== "true") throw new Error("only on GitHub's machines");
  return app.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({ titleBarStyle: process.platform === "win32" ? "hidden" : "hiddenInset", webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadURL("data:text/html,<body style='-webkit-app-region:drag;margin:0;height:100vh'>");
    return window.id;
  });
}

export type GalleryTarget = { readonly url: string } | { readonly file: string };

export interface Gallery {
  readonly app: ElectronApplication;
  readonly page: Page;
  /** Closes the app and removes the throwaway main. */
  close(): Promise<void>;
}

// A bare window over a gallery page: hidden, sandboxed, no preload, nothing
// exposed. Not throttled while hidden, so timers and animation frames run as
// they would on screen.
const GALLERY_MAIN = `const { app, BrowserWindow } = require("electron");
const gallery = JSON.parse(process.env.E2E_GALLERY);
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: gallery.width,
    height: gallery.height,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  void (gallery.url !== undefined ? win.loadURL(gallery.url) : win.loadFile(gallery.file));
});
app.on("window-all-closed", () => app.quit());
`;

/** Opens `target` (a URL or a built HTML file) in one hidden window of the given size. */
export async function launchGallery(
  target: GalleryTarget,
  size: { readonly width: number; readonly height: number },
): Promise<Gallery> {
  const dir = mkdtempSync(join(tmpdir(), "studio-e2e-gallery-"));
  const main = join(dir, "main.cjs");
  writeFileSync(main, GALLERY_MAIN);
  const env = { ...processEnv(), E2E_GALLERY: JSON.stringify({ ...target, ...size }) };
  let app: ElectronApplication | undefined;
  try {
    app = seenClosing(quitsInTurn(endWithRunner(await electron.launch({ args: [main, ...NO_REOPEN], cwd: APP_DIR, env }))));
    const page = await app.firstWindow();
    const launched = app;
    return {
      app: launched,
      page,
      close: async () => {
        await launched.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
