// What the keeper asks of Windows and WSL.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** The name Studio's Linux has in WSL. */
export const STUDIO_LINUX = "LoomwrightStudio";
/** As root and through this one program, which closes Linux to Windows first (D245). */
export const KERNEL_ARGS = ["-u", "root", "--cd", "/", "--exec", "/opt/studio/start"] as const;
/** WSL's own messages in UTF-8 instead of UTF-16, so the log can be read. */
export const WSL_ENV = { WSL_UTF8: "1" } as const;

/** By its full path: a program of the same name in another folder is never taken for Windows' own. */
export const system = (name: string): string => join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);
export const wslExe = (): string => system("wsl.exe");

const LINUXES = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";

/**
 * Studio's Linux as Windows lists it. `whole` is WSL's own word for it: WSL writes the state 1 as the last step of
 * bringing one in, and another number before that. So a half-made one is never taken for the owner's, nor the other way
 * round. `unknown`: Windows didn't answer.
 */
export type ListedLinux = { readonly state: "none" | "whole" | "unknown" } | { readonly state: "half"; readonly folder: string };

/** Whether this is the folder Studio puts its own Linux in. By its end: `reg.exe` may not print the owner's name as it is written. */
export const inStudiosFolder = (folder: string): boolean => /\\LoomwrightStudio\\linux\\?$/i.test(folder);

/** `text` is `reg.exe query`'s answer about every Linux of this user: a line for each one's key, then its values. */
export function linuxIn(text: string): ListedLinux {
  for (const one of text.split(/^(?=HKEY_)/m)) {
    const value = (name: string): string | undefined => new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.*?)\\s*$`, "im").exec(one)?.[1];
    if (value("DistributionName")?.toLowerCase() !== STUDIO_LINUX.toLowerCase()) continue;
    if (Number(value("State")) === 1) return { state: "whole" };
    return { state: "half", folder: (value("BasePath") ?? "").replace(/^\\\\\?\\/, "") };
  }
  return { state: "none" };
}

/** From Windows' registry, because `wsl.exe` on a PC without WSL offers to install it. */
export function studiosLinux(): Promise<ListedLinux> {
  return new Promise((done) => {
    execFile(system("reg.exe"), ["query", LINUXES, "/s"], { encoding: "utf8", timeout: 10_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      // 1 is reg.exe's "not there".
      done(err !== null && err.code !== 1 ? { state: "unknown" } : linuxIn(stdout));
    });
  });
}

/** Whether there is a Linux to start the kernel in. When Windows doesn't answer it says yes: the start then fails with its own reason, and is tried again. */
export async function hasLinux(): Promise<boolean> {
  const { state } = await studiosLinux();
  return state === "whole" || state === "unknown";
}

/**
 * Studio's installer and uninstaller, in what `tasklist.exe` prints. An uninstaller runs as a copy of itself, `Un_A.exe`
 * for every program's, and an update runs the old one as `old-uninstaller.exe`. Waiting for another program's does no harm.
 */
export const installerIn = (list: string): boolean => /^"(Loomwright-Studio-Setup[^"]*|Uninstall Loomwright Studio|old-uninstaller|Un_[A-Z]|Au_)\.exe"/im.test(list);

/** Whether Studio is being installed, updated or uninstalled now. Undefined: Windows didn't answer. */
export function installerRuns(): Promise<boolean | undefined> {
  return new Promise((done) => {
    execFile(system("tasklist.exe"), ["/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 20_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => done(err === null && stdout.includes('"') ? installerIn(stdout) : undefined));
  });
}

const REACHED_WITHIN_MS = 30_000;

/**
 * Whether Studio's kernel answers on `port` from Windows. The way into Linux opens a moment after the kernel is ready,
 * and another program may have the port already: the token must not go to that one, so this asks without it and knows the
 * kernel by its refusal.
 */
export async function kernelAnswers(port: number, within = REACHED_WITHIN_MS, every = 500): Promise<boolean> {
  for (const until = Date.now() + within; ; await sleep(every)) {
    try {
      const answer = await fetch(`http://127.0.0.1:${port}/status`, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (answer.status === 401 && answer.headers.get("www-authenticate") === "Bearer" && (await answer.text()) === '{"error":"unauthorized"}') return true;
    } catch {
      // Not yet.
    }
    if (Date.now() >= until) return false;
  }
}
