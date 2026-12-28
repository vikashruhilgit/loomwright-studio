// The question about the owner's projects and data when Studio is uninstalled on Windows (docs/architecture/windows-installer.md).
// The uninstaller starts the app with one word, waits for it, and reads its exit status. An update and a silent uninstall
// never ask, and keep everything.
import { execFile } from "node:child_process";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BrowserWindow, app, dialog } from "electron";
import { DEFAULT_DATA_DIR_NAME } from "../kernel-place";
import type { ListedLinux } from "../keeper/windows";
import { STUDIO_LINUX, WSL_ENV, inStudiosFolder, studiosLinux, wslExe } from "../keeper/windows";
import { LINUX_USERS, deleteDetail, readWork, together, unsavedArgs } from "./work";
import type { LinuxHere, Work } from "./work";

export const UNINSTALL_WORD = "uninstall";
export const isUninstallStart = (argv: readonly string[]): boolean => argv[1] === UNINSTALL_WORD;

/** What the uninstaller does next. `app/build/installer.nsh` reads these numbers. Not 0 or 1: a start that failed ends with those. */
export const GO_ON = 10;
export const STAY_INSTALLED = 11;

/** Linux may have to start first, and a project can be large. */
const CHECK_WITHIN_MS = 120_000;
const DELETE_WITHIN_MS = 120_000;
/** WSL may still be busy with a copy that broke off a moment ago. */
const DELETE_TRIES = 20;

/** What the uninstall needs from Windows. */
export interface UninstallDeps {
  readonly linux: () => Promise<LinuxHere>;
  readonly work: () => Promise<Work | undefined>;
  /** Rejects unless Studio's Linux is gone. */
  readonly deleteLinux: () => Promise<void>;
  /** Deletes the settings, the saved keys and the logs. Answers with the folders that couldn't be deleted whole. */
  readonly deleteFiles: () => Promise<readonly string[]>;
  /** Shows a box and answers with the pressed button's place. `enter` and `escape` are the places those keys press. */
  readonly ask: (box: { readonly message: string; readonly detail: string; readonly buttons: readonly string[]; readonly enter: number; readonly escape: number; readonly warning?: boolean }) => Promise<number>;
}

export async function uninstall(deps: UninstallDeps): Promise<typeof GO_ON | typeof STAY_INSTALLED> {
  const linux = await deps.linux();
  // Asked now, because it takes a while. Only the second box needs it. An unfinished Linux can't be asked.
  const work = linux === "whole" ? deps.work() : Promise.resolve(undefined);
  const first = await deps.ask({
    message: "Keep your projects and data?",
    detail:
      "Uninstalling removes the app, its shortcuts and its start with Windows.\n\n" +
      "Your projects, Wright's memory, your settings and your saved keys can stay on this PC. If you install Studio again, it goes on with them.",
    buttons: ["Keep them", "Delete them…", "Cancel"],
    enter: 0,
    escape: 2,
  });
  if (first === 0) return GO_ON;
  if (first !== 1) return STAY_INSTALLED;

  const second = await deps.ask({
    message: "Delete your projects and data for good?",
    detail: deleteDetail(linux, await work),
    buttons: ["Keep everything", "Delete for good", "Cancel"],
    enter: 0,
    escape: 2,
    warning: true,
  });
  if (second === 0) return GO_ON;
  // Closing a window never removes anything, the app included.
  if (second !== 1) return STAY_INSTALLED;

  if (linux !== "none") {
    try {
      await deps.deleteLinux();
    } catch {
      await deps.ask({
        message: "Studio's Linux couldn't be deleted",
        detail: "Studio stays installed, and your settings and saved keys were not touched. Restart the PC and uninstall Studio again.",
        buttons: ["OK"],
        enter: 0,
        escape: 0,
        warning: true,
      });
      return STAY_INSTALLED;
    }
  }
  const left = await deps.deleteFiles();
  if (left.length > 0) {
    await deps.ask({ message: "Some files couldn't be deleted", detail: `Your projects are deleted. You can delete the rest yourself:\n${left.join("\n")}`, buttons: ["OK"], enter: 0, escape: 0, warning: true });
  }
  return GO_ON;
}

function wsl(args: readonly string[], timeout: number): Promise<string> {
  return new Promise((done, fail) => {
    execFile(wslExe(), [...args], { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...WSL_ENV } }, (err, stdout) => (err === null ? done(stdout) : fail(err)));
  });
}

const askLinux = async (): Promise<Work | undefined> =>
  together(await Promise.all(LINUX_USERS.map((user) => wsl(["-d", STUDIO_LINUX, ...unsavedArgs(user)], CHECK_WITHIN_MS).then(readWork, () => undefined))));

/** What there is to delete. An unfinished one in another folder isn't Studio's. No answer from Windows is never "nothing". */
export function linuxHere(listed: ListedLinux): LinuxHere {
  if (listed.state === "half") return inStudiosFolder(listed.folder) ? "half" : "none";
  return listed.state === "none" ? "none" : "whole";
}

/** WSL's own word isn't enough: what counts is that Windows lists none, not even an unfinished one. */
export async function deleteLinux(look: () => Promise<ListedLinux>, unregister: () => Promise<unknown>, wait: () => Promise<unknown>): Promise<void> {
  const until = Date.now() + DELETE_WITHIN_MS;
  for (let tries = 1; ; tries++) {
    await unregister().catch(() => undefined);
    if ((await look()).state === "none") return;
    if (tries >= DELETE_TRIES || Date.now() >= until) throw new Error("Studio's Linux is still there");
    await wait();
  }
}

/** Only folders that nobody but Studio writes to. */
async function deleteFiles(profile: string): Promise<string[]> {
  const logs = join(homedir(), DEFAULT_DATA_DIR_NAME, "logs");
  const left: string[] = [];
  for (const folder of [profile, logs]) {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => left.push(folder));
  }
  await rmdir(dirname(logs)).catch(() => undefined); // only if nothing else is in it
  return left;
}

/** The whole of this start. Call before Electron is ready. */
export async function runUninstall(): Promise<void> {
  const profile = app.getPath("userData");
  // The profile may be deleted, so this start uses one in the uninstaller's own temporary folder, which goes with it.
  const given = process.argv[2];
  const own = given !== undefined && isAbsolute(given) ? given : await mkdtemp(join(tmpdir(), "loomwright-studio-"));
  app.setPath("userData", own);
  app.setPath("sessionData", own);
  app.disableHardwareAcceleration();
  app.on("window-all-closed", () => undefined);
  await app.whenReady();
  // The boxes belong to this window, which nobody sees. Without one, Windows puts the second box behind other programs.
  const front = new BrowserWindow({ width: 1, height: 1, center: true, frame: false, closable: false, opacity: 0, alwaysOnTop: true, skipTaskbar: true, title: "Loomwright Studio" });
  const status = await uninstall({
    linux: async () => linuxHere(await studiosLinux()),
    work: askLinux,
    deleteLinux: () => deleteLinux(studiosLinux, () => wsl(["--unregister", STUDIO_LINUX], DELETE_WITHIN_MS), () => sleep(1000)),
    deleteFiles: () => deleteFiles(profile),
    ask: async ({ message, detail, buttons, enter, escape, warning }) => {
      const { response } = await dialog.showMessageBox(front, { type: warning === true ? "warning" : "question", title: "Loomwright Studio", message, detail, buttons: [...buttons], defaultId: enter, cancelId: escape, noLink: true });
      return response;
    },
  });
  app.exit(status);
}
