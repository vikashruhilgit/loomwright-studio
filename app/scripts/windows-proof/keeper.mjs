// Runs on Windows, on a CI machine only: the packaged app, its keeper, and the kernel in Studio's own Linux.
//
//   node app/scripts/windows-proof/keeper.mjs <the packaged app's .exe> <studio-linux-….tar.gz>
//
// Nothing is stood in for but the owner's sign-in: the program that Windows' own list names is started instead.
// No real key and no model.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, bringIn, endAll, expect, finish, step } from "../../../windows/linux/proof.mjs";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This brings a Linux into the computer and starts programs at sign-in, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const [exe, linuxFile] = process.argv.slice(2).map((path) => resolve(path));
const LINUX = "LoomwrightStudio";
const PROFILE = join(process.env.APPDATA, "Loomwright Studio");
const DATA = join(homedir(), ".loomwright-studio");
const LOG = join(DATA, "logs", "kernel.err.log");
const RUN_LIST = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

// Without the newer PowerShell's own module list, which the one that is part of Windows can't use.
const { PSModulePath: _newer, ...env } = process.env;
const powershell = (script) => execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 60_000, env }).trim();
/** Studio's main processes (not Electron's helpers): the app, and the keeper. */
function studios() {
  const found = JSON.parse(powershell(`ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "Name='Loomwright Studio.exe'" | Select-Object ProcessId, CommandLine)`) || "[]");
  const mains = found.filter((p) => !p.CommandLine?.includes("--type="));
  const isKeeper = (p) => /\skeeper\s*$/.test(p.CommandLine);
  return { app: mains.filter((p) => !isKeeper(p)).map((p) => p.ProcessId), keeper: mains.filter(isKeeper).map((p) => p.ProcessId), lines: found.map((p) => p.CommandLine) };
}
const endHard = (pid) => execFileSync("taskkill.exe", ["/F", "/PID", String(pid)], { stdio: "ignore" });

/** Asks the keeper as the app does (`electron/keeper/door.ts`). */
function keeper() {
  return new Promise((done) => {
    let name;
    try {
      ({ name } = JSON.parse(readFileSync(join(PROFILE, "keeper", "door.json"), "utf8")));
    } catch {
      return done(undefined);
    }
    let got = "";
    const socket = connect(name, () => socket.write("kernel\n"));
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

/**
 * What a second, ordinary user of this PC gets from the keeper. The user is made for this, with a password that only
 * the one PowerShell knows. They are told the pipe's name, because any user can list the names of pipes.
 */
function secondUser() {
  const door = join(PROFILE, "keeper", "door.json");
  const { name } = JSON.parse(readFileSync(door, "utf8"));
  const pipe = name.split("\\").pop();
  const out = "C:\\Users\\Public\\second-user.json";
  const theirs = `
    $r = [ordered]@{ user = [Environment]::UserName }
    function Try-It($what, [scriptblock]$do) { try { $r[$what] = [string](& $do) } catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; $r[$what] = $e.GetType().Name } }
    Try-It 'file' { $null = [IO.File]::ReadAllText('${door}'); 'read' }
    Try-It 'ask' { $p = New-Object IO.Pipes.NamedPipeClientStream('.', '${pipe}', 'InOut'); $p.Connect(5000); 'connected' }
    Try-It 'listen' {
      $p = New-Object IO.Pipes.NamedPipeClientStream('.', '${pipe}', 'In', 'Asynchronous'); $p.Connect(5000)
      $b = New-Object byte[] 4096; $t = $p.ReadAsync($b, 0, 4096)
      if ($t.Wait(8000)) { "heard $($t.Result)" } else { 'heard 0' }
    }
    Try-It 'pose' { $null = New-Object IO.Pipes.NamedPipeServerStream('${pipe}', 'InOut', 10); 'posed' }
    [IO.File]::WriteAllText('${out}', ($r | ConvertTo-Json -Compress))
    [Environment]::Exit(0)`;
  // From a file: Windows takes no more than 1,024 characters when it starts a program as another user.
  const script = "C:\\Users\\Public\\second-user.ps1";
  writeFileSync(script, theirs);
  powershell(`
    $ErrorActionPreference = 'Stop'
    $word = ConvertTo-SecureString ([guid]::NewGuid().ToString() + 'aA1!') -AsPlainText -Force
    $null = New-LocalUser second -Password $word
    Add-LocalGroupMember -SID S-1-5-32-545 -Member second
    $who = New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\\second", $word)
    $p = Start-Process powershell.exe -Credential $who -WorkingDirectory C:\\ -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '${script}'
    if (-not $p.WaitForExit(45000)) { $p.Kill() }`);
  return JSON.parse(readFileSync(out, "utf8"));
}

/** Waits until `look` gives something. */
async function until(look, every = 1000) {
  for (;;) {
    const seen = await look();
    if (seen !== undefined && seen !== false) return seen;
    await sleep(every);
  }
}

const inLinux = (command, options) => finish("wsl.exe", ["-d", LINUX, "-u", "root", "--cd", "/", "--exec", ...command], options);
const kernelPid = () => inLinux(["pgrep", "-u", "studio", "-f", "dist/daemon.js"], { fine: [0, 1] });
/** The kernel answers with the keeper's token, and is another one than `before`. */
const running = (before) =>
  until(async () => {
    const now = await keeper();
    if (now?.state !== "running" || (await ask(now.port, now.token)) !== 200) return undefined;
    const pid = await kernelPid();
    return pid !== "" && pid !== before && { ...now, pid };
  });

function filesWith(text, folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true })
    .map((name) => join(folder, name))
    .filter((path) => {
      try {
        const bytes = statSync(path).isFile() ? readFileSync(path) : Buffer.alloc(0);
        return bytes.includes(text) || bytes.includes(Buffer.from(text, "utf16le"));
      } catch {
        return false; // held open by Studio, such as its own storage's lock
      }
    });
}

async function check() {
  // With no Linux there is nothing to keep, and nothing is put in Windows' list.
  spawn(exe, ["keeper"], { stdio: "ignore", detached: true }).unref();
  await step("without Studio's Linux the keeper ends", 60, () => until(() => existsSync(LOG) && readFileSync(LOG, "utf8").includes("isn't set up") && studios().keeper.length === 0));
  expect("and doesn't start at sign-in", spawnSync("reg.exe", ["query", RUN_LIST], { encoding: "utf8" }).stdout.includes("keeper"), false);

  await bringIn(LINUX, linuxFile, mkdtempSync(join(tmpdir(), "studio-keeper-")));

  spawn(exe, [], { stdio: "ignore", detached: true }).unref();
  const first = await step("opening Studio starts the kernel", 120, () => running());
  expect("one app and one keeper", JSON.stringify([studios().app.length, studios().keeper.length]), "[1,1]");
  expect("a wrong token is refused", await ask(first.port, "0".repeat(64)), 401);

  const health = await step("the kernel has the whole PC's figures", 60, () =>
    until(async () => {
      const answer = await fetch(`http://127.0.0.1:${first.port}/health`, { headers: { authorization: `Bearer ${first.token}` }, signal: AbortSignal.timeout(40_000) });
      const { computer } = (await answer.json()).health;
      return computer?.disks.length > 0 && computer;
    }),
  );
  console.log(`  ${JSON.stringify(health)}`);

  const second = spawn(exe, ["keeper"], { stdio: "ignore" });
  expect("a second keeper ends", await step("a second keeper", 30, () => new Promise((done) => second.once("exit", done))), 0);
  expect("one is left", studios().keeper.length, 1);
  expect("with the same kernel", await kernelPid(), first.pid);

  const theirs = secondUser();
  console.log(`  a second user of the PC: ${JSON.stringify(theirs)}`);
  expect("it is another user", theirs.user, "second");
  expect("they can't read the keeper's file", theirs.file, "UnauthorizedAccessException");
  expect("they can't ask the keeper", theirs.ask, "UnauthorizedAccessException");
  expect("they hear nothing", theirs.listen === "heard 0" || theirs.listen === "UnauthorizedAccessException", true);
  expect("they can't open the keeper's pipe as their own", theirs.pose, "UnauthorizedAccessException");
  expect("the app is still answered", (await keeper())?.state, "running");

  await inLinux(["kill", "-9", first.pid]);
  const back = await step("a killed kernel is back", 90, () => running(first.pid));
  expect("with the same token", back.token === first.token, true);

  endHard(studios().app[0]);
  await sleep(60_000);
  expect("a minute after Studio is gone, the same kernel answers", (await running()).pid, back.pid);

  // The keeper is ended the hardest way: what it saved has to be there, and no kernel may be left without a host.
  const listed = /REG_SZ\s+(.*keeper.*)/.exec(execFileSync("reg.exe", ["query", RUN_LIST], { encoding: "utf8" }))?.[1].trim();
  console.log(`  Windows starts at sign-in: ${listed}`);
  endHard(studios().keeper[0]);
  await step("the kernel stops with its keeper", 60, () => until(async () => (await kernelPid()) === ""));
  spawn(listed, { shell: true, stdio: "ignore", detached: true, windowsHide: true }).unref();
  const signedIn = await step("what Windows starts at sign-in brings the kernel up, with no window", 60, () => running());
  expect("no app was opened", studios().app.length, 0);
  expect("the token was kept", signedIn.token === first.token, true);

  // As an update of WSL does. A kernel that ran for less than a minute is started again a minute after its start.
  await finish("wsl.exe", ["--shutdown"]);
  const again = await step("the kernel is back after Linux was shut down", 120, () => running(`${signedIn.pid} before`));
  expect("still one keeper", studios().keeper.length, 1);

  const { token } = again;
  expect("no file in Linux holds the token", await inLinux(["grep", "-rlF", "-f", "-", "/home", "/tmp", "/var", "/root", "/etc"], { input: `${token}\n`, fine: [0, 1] }), "");
  expect("no file in Windows holds it", [PROFILE, DATA].flatMap((folder) => filesWith(token, folder)).join(), "");
  expect("no command line holds it", powershell("(Get-CimInstance Win32_Process).CommandLine -join ' '").includes(token), false);
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
}
console.log(`the kernel's log:\n${existsSync(LOG) ? readFileSync(LOG, "utf8").slice(-6000) : "none"}`);
await sleep(500);
spawnSync("taskkill.exe", ["/F", "/T", "/IM", "Loomwright Studio.exe"], { stdio: "ignore", timeout: 20_000 });
endAll();
spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
process.exit(status);
