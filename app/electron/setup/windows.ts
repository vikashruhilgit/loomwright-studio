// What the first start asks of Windows and WSL (`setup.ts` has the order). Studio never becomes an administrator: it asks
// Windows to start Windows' own `wsl.exe` as one, and Windows asks the owner.
import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, statfs } from "node:fs/promises";
import { homedir, release, totalmem, uptime } from "node:os";
import { join, parse } from "node:path";
import { pipeline } from "node:stream/promises";
import type { WindowsPc } from "../../src/api/contract";
import { STUDIO_LINUX, WSL_ENV, inStudiosFolder, studiosLinux, system, wslExe } from "../keeper/windows";
import { writeAtomically } from "../write-atomically";
import { SetupError } from "./setup";
import type { FoundLinux, PcReading, SavedSetup, SetupPc, TurnedOn } from "./setup";

/** Studio's Linux for this PC's processor, inside the installed app. The installer puts it there and never brings it in. */
export const LINUX_FILE = "studio-linux.tar.gz";
/** What opens Studio once at the next sign-in, in Windows' own list for that. */
export const NEXT_SIGN_IN = "dev.loomwright.studio.setup";
const RUN_ONCE = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
/** The first WSL that is a program of its own with a version, and no longer a part of Windows. */
const OLDEST_WSL = 2;
/** From this build on WSL needs one part more. */
const NICKEL = 22_621;
const GB = 1024 ** 3;
/** Bringing in the Linux has stopped when nothing moves for this long. */
const STALLED_MS = 180_000;

/** Never the app's own folder, which every update deletes, nor its settings folder. */
const home = (): string => join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "LoomwrightStudio");
export const linuxFolder = (): string => join(home(), "linux");
const savedFile = (): string => join(home(), "setup.json");

const powershell = (): string => join(system("WindowsPowerShell"), "v1.0", "powershell.exe");

interface Ran {
  /** `null`: it didn't start, or was ended. */
  readonly code: number | null;
  readonly out: string;
}

function run(command: string, args: readonly string[], within = 60_000): Promise<Ran> {
  return new Promise((done) => {
    // Without the newer PowerShell's own list of modules, which the one that is part of Windows can't use.
    const { PSModulePath: _newer, ...env } = process.env;
    execFile(command, [...args], { encoding: "utf8", timeout: within, windowsHide: true, env: { ...env, ...WSL_ENV } }, (err, stdout, stderr) => {
      done({ code: err === null ? 0 : typeof err.code === "number" ? err.code : null, out: `${stdout}${stderr}`.trim() });
    });
  });
}

const script = (text: string): string[] => ["-NoProfile", "-NonInteractive", "-Command", text];

/**
 * Reads the PC as an ordinary user and changes nothing. The services are the ones WSL itself looks for to know whether
 * Windows can run a Linux (`IsVirtualMachinePlatformInstalled` in its source); `sc.exe` ends with 1060 for one that
 * isn't there, and Windows adds them at the restart. Windows reports the firmware's setting as off once it uses it
 * itself, so a running hypervisor counts as on.
 */
const READ_PC = `
$ErrorActionPreference = 'SilentlyContinue'
$there = { param($name) & $env:SystemRoot\\System32\\sc.exe query $name | Out-Null; $LASTEXITCODE -ne 1060 }
$pc = Get-CimInstance Win32_ComputerSystem
$lxss = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI'
@{
  hypervisor = $pc.HypervisorPresent
  firmware = @(Get-CimInstance Win32_Processor)[0].VirtualizationFirmwareEnabled
  memory = (Get-CimInstance Win32_PhysicalMemory | Measure-Object Capacity -Sum).Sum
  wsl = (Get-ItemProperty $lxss).Version
  allowed = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\WSL').AllowWSL
  hns = & $there 'HNS'
  vmcompute = & $there 'vmcompute'
  vfpext = & $there 'vfpext'
  inbox = & $there 'LxssManager'
} | ConvertTo-Json -Compress`;

/** What `READ_PC` printed, with what Node knows itself. `undefined` when it printed nothing that can be read. */
export function readingOf(printed: string, own: { readonly build: number; readonly arm: boolean; readonly chip_fits: boolean; readonly drive: string; readonly free_gb: number | null; readonly usable_gb: number }): PcReading | undefined {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(printed) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (typeof m !== "object" || m === null || typeof m.vmcompute !== "boolean") return undefined;
  const started = m.hns === true && m.vmcompute && (own.build < NICKEL || m.vfpext === true);
  const version = typeof m.wsl === "string" ? Number.parseInt(m.wsl, 10) : undefined;
  let linux: WindowsPc["linux"];
  if (m.allowed === 0) linux = "not_allowed";
  else if (!started) linux = "off";
  else if (version !== undefined && version >= OLDEST_WSL) linux = "on";
  else linux = version !== undefined || m.inbox === true ? "old" : "off";
  const virtualization = m.hypervisor === true || m.firmware === true ? "on" : m.firmware === false && !own.arm ? "off" : "unknown";
  // What is built in, not what is left after the graphics took its part.
  const memory = typeof m.memory === "number" && m.memory > 0 ? Math.round(m.memory / GB) : null;
  return {
    started,
    pc: { build: own.build, chip_fits: own.chip_fits, memory_gb: memory ?? (own.usable_gb >= 7 ? Math.ceil(own.usable_gb) : null), drive: own.drive, free_gb: own.free_gb, virtualization, linux },
  };
}

/**
 * Starts `wsl.exe` as an administrator, which makes Windows ask the owner. The one that asks can't read what the other
 * prints, only how it ended. 1223 is Windows' "the owner said no".
 */
const asAdministrator = (args: string): string => `
$how = New-Object Diagnostics.ProcessStartInfo (Join-Path $env:SystemRoot 'System32\\wsl.exe'), '${args}'
$how.Verb = 'runas'; $how.WindowStyle = 'Hidden'; $how.UseShellExecute = $true
try { $wsl = [Diagnostics.Process]::Start($how) } catch {
  $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }
  if ($e.NativeErrorCode -eq 1223) { 'refused' } else { 'failed ' + $e.Message }
  exit
}
'answered'
$wsl.WaitForExit()
'ended ' + $wsl.ExitCode`;
const TURN_ON = { install: asAdministrator("--install --no-distribution"), update: asAdministrator("--update") } as const;

function turnOn(how: "install" | "update", answered: () => void): Promise<TurnedOn> {
  return new Promise((done) => {
    const child = spawn(powershell(), script(TURN_ON[how]), { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    let told = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part: string) => {
      out += part;
      if (told || !/^answered/m.test(out)) return;
      told = true;
      answered();
    });
    child.once("error", (err) => done({ end: "failed", said: err.message }));
    child.once("close", () => {
      const ended = /^ended (-?\d+)/m.exec(out);
      if (ended !== null) return done({ end: "ended", code: Number(ended[1]) });
      done(/^refused/m.test(out) ? { end: "refused" } : { end: "failed", said: (/^failed (.*)/m.exec(out)?.[1] ?? "").trim() });
    });
  });
}

/** Windows' words without the owner's own folder. */
const withoutHome = (text: string): string => text.replaceAll(homedir(), "[path]").replace(/\s+/g, " ").trim();

/** Why WSL stopped, by the code it prints ("Wsl/Service/RegisterDistro/HCS_E_HYPERV_NOT_INSTALLED"). */
export function stopOf(ran: Ran): SetupError {
  const code = /Wsl\/[\w/]+/.exec(ran.out)?.[0] ?? `wsl_${ran.code ?? "stopped"}`;
  const why = /HYPERV_NOT_INSTALLED|0x80370102/i.test(ran.out) ? "virtualization" : /DISK_FULL|0x80070070/i.test(ran.out) ? "space" : "windows";
  // The end says what stopped it. From the first whole word.
  const words = withoutHome(ran.out);
  return new SetupError(why, code, words.length > 300 ? words.slice(-300).replace(/^\S*\s/, "") : words);
}

/**
 * Studio feeds the file to WSL itself. So it knows how far it is, and when Studio ends in the middle, WSL's own side ends
 * too, finds the file cut short and removes what it had.
 */
export async function copyIn(file: string, progress: (percent: number) => void, [command, ...args]: readonly [string, ...string[]] = [wslExe(), "--import", STUDIO_LINUX, linuxFolder(), "-", "--version", "2"], stalledMs = STALLED_MS): Promise<Ran> {
  const { size } = await stat(file);
  const child = spawn(command, args, { stdio: "pipe", windowsHide: true, env: { ...process.env, ...WSL_ENV } });
  let out = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (part: string) => (out += part));
  const ended = new Promise<number | null>((done, fail) => {
    child.once("error", fail);
    child.once("close", done);
  });
  let fed = 0;
  let stalled = false;
  const stop = (): void => {
    stalled = true;
    child.kill();
    // `wsl.exe` starts a second one with the same output, which this doesn't end and which may be the one that hangs.
    child.stdout.destroy();
    child.stderr.destroy();
  };
  let timer = setTimeout(stop, stalledMs);
  const source = createReadStream(file);
  source.on("data", (part) => {
    fed += part.length;
    clearTimeout(timer);
    timer = setTimeout(stop, stalledMs);
    progress((fed / size) * 100);
  });
  try {
    // WSL may end before it has read everything: how it ended says why.
    const [code] = await Promise.all([ended, pipeline(source, child.stdin).catch(() => undefined)]);
    return { code: stalled ? null : code, out };
  } finally {
    clearTimeout(timer);
    source.destroy();
  }
}

export interface WindowsPcDeps {
  /** The folder with the app's own files (`process.resourcesPath`). */
  readonly resources: string;
  /** What opens Studio again, or `undefined` for a copy that isn't installed. */
  readonly program: string | undefined;
  readonly emulated: boolean;
  readonly openExternal: (url: string) => Promise<void>;
  readonly startKernel: () => void;
  readonly kernelRuns: () => Promise<boolean>;
}

export function windowsPc(deps: WindowsPcDeps): SetupPc {
  const drive = parse(home()).root.replace(/\\$/, "");
  const freeGb = async (): Promise<number | null> => {
    try {
      const { bavail, bsize } = await statfs(parse(home()).root);
      return Math.floor((bavail * bsize) / GB);
    } catch {
      return null;
    }
  };

  return {
    freeGb,
    startKernel: deps.startKernel,
    kernelRuns: deps.kernelRuns,

    async linux(): Promise<FoundLinux> {
      const listed = await studiosLinux();
      if (listed.state === "half") return inStudiosFolder(listed.folder) ? "half" : "name_taken";
      if (listed.state !== "none") return listed.state;
      try {
        await stat(join(linuxFolder(), "ext4.vhdx"));
        return "unknown_disk";
      } catch (err) {
        return (err as { code?: unknown }).code === "ENOENT" ? "none" : "unknown";
      }
    },

    async read() {
      const { code, out } = await run(powershell(), script(READ_PC));
      if (code !== 0) return undefined;
      const arm = process.arch === "arm64" || deps.emulated;
      return readingOf(out, { build: Number(release().split(".")[2] ?? 0), arm, chip_fits: !deps.emulated, drive, free_gb: await freeGb(), usable_gb: totalmem() / GB });
    },

    restartedSince: (at) => Date.now() - uptime() * 1000 > at,

    async saved() {
      try {
        const m = JSON.parse(await readFile(savedFile(), "utf8")) as { yes?: unknown; turned_on_at?: unknown };
        return m.yes !== true ? undefined : typeof m.turned_on_at === "number" ? { yes: true, turned_on_at: m.turned_on_at } : { yes: true };
      } catch {
        // The owner is then asked once more.
        return undefined;
      }
    },
    async save(saved: SavedSetup | undefined) {
      if (saved === undefined) return rm(savedFile(), { force: true });
      await mkdir(home(), { recursive: true });
      await writeAtomically(savedFile(), `${JSON.stringify(saved)}\n`);
    },

    turnOn,

    async bringIn(progress) {
      const file = join(deps.resources, LINUX_FILE);
      try {
        await stat(file);
      } catch {
        throw new SetupError("no_file", "no_linux_file");
      }
      await mkdir(home(), { recursive: true });
      const ran = await copyIn(file, progress);
      if (ran.code !== 0) throw stopOf(ran);
      const tried = await run(wslExe(), ["-d", STUDIO_LINUX, "-u", "root", "--cd", "/", "--exec", "/bin/true"], 120_000);
      if (tried.code === 0) return;
      // This very step made it and nothing ever ran in it, so nothing of the owner's can be there.
      await run(wslExe(), ["--unregister", STUDIO_LINUX]);
      throw stopOf(tried);
    },

    async removeHalf() {
      const ran = await run(wslExe(), ["--unregister", STUDIO_LINUX]);
      if (ran.code !== 0) throw stopOf(ran);
    },

    async openAtNextSignIn(on) {
      if (deps.program === undefined) return;
      await run(system("reg.exe"), on ? ["add", RUN_ONCE, "/v", NEXT_SIGN_IN, "/t", "REG_SZ", "/d", `"${deps.program}"`, "/f"] : ["delete", RUN_ONCE, "/v", NEXT_SIGN_IN, "/f"]);
    },

    // Not by force: an app with unsaved work can still ask.
    restart: async () => (await run(system("shutdown.exe"), ["/r", "/t", "0"])).code === 0,

    openSettings: (page) => deps.openExternal({ recovery: "ms-settings:recovery", update: "ms-settings:windowsupdate", storage: "ms-settings:storagesense" }[page]),
  };
}
