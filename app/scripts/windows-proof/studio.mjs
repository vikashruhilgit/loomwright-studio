// What the checks of the packaged app on Windows share: where Studio keeps its things, which of its programs run, and
// asking the keeper and the kernel. For CI machines only.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, finish } from "../../../windows/linux/proof.mjs";

export const LINUX = "LoomwrightStudio";
export const PROFILE = join(process.env.APPDATA, "Loomwright Studio");
export const DATA = join(homedir(), ".loomwright-studio");
export const LOG = join(DATA, "logs", "kernel.err.log");
export const RUN_LIST = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

// Without the newer PowerShell's own module list, which the one that is part of Windows can't use.
const { PSModulePath: _newer, ...env } = process.env;
export const powershell = (script, timeout = 60_000) => execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout, env }).trim();
/** Studio's main processes (not Electron's helpers): the app, and the keeper. */
export function studios() {
  const found = JSON.parse(powershell(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='Loomwright Studio.exe'" | Select-Object ProcessId, CommandLine)`) || "[]");
  const mains = found.filter((p) => !p.CommandLine?.includes("--type="));
  const isKeeper = (p) => /\skeeper\s*$/.test(p.CommandLine);
  return { app: mains.filter((p) => !isKeeper(p)).map((p) => p.ProcessId), keeper: mains.filter(isKeeper).map((p) => p.ProcessId), lines: found.map((p) => p.CommandLine) };
}
/** What a check that failed says about Windows' side: which of Studio's and WSL's programs run and since when, and what WSL answers. */
export function whatRuns() {
  const ask = (what) => {
    try {
      return what();
    } catch (err) {
      return `no answer (${err.code ?? err.message})`;
    }
  };
  const programs = ask(() => powershell("Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'wsl*' -or ($_.Name -eq 'Loomwright Studio.exe' -and $_.CommandLine -notlike '*--type=*') } | ForEach-Object { \"$($_.CreationDate.ToString('HH:mm:ss')) $($_.ProcessId) $($_.CommandLine)\" }"));
  const linuxes = ask(() => execFileSync("wsl.exe", ["-l", "-v"], { encoding: "utf8", timeout: 15_000 }).trim());
  return `it is ${new Date().toISOString()}, and these run:\n${programs}\nWSL lists:\n${linuxes}`;
}
export const endHard = (pid) => execFileSync("taskkill.exe", ["/F", "/PID", String(pid)], { stdio: "ignore" });

/** Asks the keeper as the app does (`electron/keeper/door.ts`): where the kernel is, or a word about its update. */
export function keeper(word = "kernel") {
  return new Promise((done) => {
    let name;
    try {
      ({ name } = JSON.parse(readFileSync(join(PROFILE, "keeper", "door.json"), "utf8")));
    } catch {
      return done(undefined);
    }
    let got = "";
    const socket = connect(name, () => socket.write(`${word}\n`));
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("data", (part) => (got += part));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      try {
        done(JSON.parse(got));
      } catch {
        done(undefined);
      }
    });
  });
}

const settings = async ({ port, token }, path, init = {}) => {
  const answer = await fetch(`http://127.0.0.1:${port}/settings${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(10_000) });
  return { status: answer.status, body: await answer.json() };
};
/** Saves a made-up API key as the app's Settings page does. True once Studio says that it is saved. */
export const saveKey = async (kernel) => {
  const { status, body } = await settings(kernel, "/api-key", { method: "PUT", body: JSON.stringify({ key: `sk-ant-made-up-${"x".repeat(80)}` }) });
  return status === 200 && body.stored === true;
};
/** Whether the kernel has the API key. */
export const hasKey = async (kernel) => (await settings(kernel, "")).body.providers.find((p) => p.id === "api-key")?.health?.status === "ok";

/** Waits until `look` gives something. */
export async function until(look, every = 1000) {
  for (;;) {
    const seen = await look();
    if (seen !== undefined && seen !== false) return seen;
    await sleep(every);
  }
}

export const inLinux = (command, options) => finish("wsl.exe", ["-d", LINUX, "-u", "root", "--cd", "/", "--exec", ...command], options);
export const kernelPid = () => inLinux(["pgrep", "-u", "studio", "-f", "dist/daemon.js"], { fine: [0, 1] });
/**
 * Which kernel runs, or "". Its number alone doesn't say: Linux starts anew with its kernel and can give the next one the
 * same number, and the time it was started counts from Linux's own start. So that start's own id is in it too.
 */
export async function kernelNow() {
  const pid = await kernelPid();
  if (pid === "") return "";
  const [boot, stat = ""] = (await inLinux(["cat", "/proc/sys/kernel/random/boot_id", `/proc/${pid}/stat`], { fine: [0, 1] })).split("\n");
  // The 22nd word is when it was started. The name before it may have spaces.
  const started = stat.split(") ").pop().split(" ")[19];
  return started === undefined ? "" : `${pid} from ${started} in ${boot}`;
}
/** The kernel answers with the keeper's token, and is another one than `before`. */
export const running = (before) =>
  until(async () => {
    const now = await keeper();
    if (now?.state !== "running" || (await ask(now.port, now.token)) !== 200) return undefined;
    const kernel = await kernelNow();
    return kernel !== "" && kernel !== before && { ...now, kernel };
  });
