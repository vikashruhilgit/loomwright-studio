// Runs on Windows, on a CI machine only: installs Studio from its one file, updates it and uninstalls it, as the owner
// would, with the real kernel in the real Linux and made-up projects.
//
//   node app/scripts/windows-proof/installer.mjs <Loomwright-Studio-Setup.exe> <the folder with Studio's Linux files> <a folder for pictures>
//
// It presses the real buttons and keeps a picture of each window. No real key and no model.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bringIn, endAll, expect, finish, step } from "../../../windows/linux/proof.mjs";
import { DATA, LINUX, LOG, PROFILE, RUN_LIST, endHard, inLinux, keeper, powershell, running, studios, until } from "./studio.mjs";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This installs and uninstalls Studio, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const [setup, linuxFiles, pictures] = process.argv.slice(2).map((path) => resolve(path));
const HOME = join(process.env.LOCALAPPDATA, "Programs", "loomwright-studio-app");
const EXE = join(HOME, "Loomwright Studio.exe");
const DISK = join(process.env.LOCALAPPDATA, "LoomwrightStudio");
const LINKS = "HKCU\\Software\\Classes\\loomwright-studio";
const SHORTCUTS = [join(process.env.APPDATA, "Microsoft\\Windows\\Start Menu\\Programs\\Loomwright Studio.lnk"), join(process.env.USERPROFILE, "Desktop\\Loomwright Studio.lnk")];
const SETTINGS = join(PROFILE, "made-up-settings.txt");
mkdirSync(pictures, { recursive: true });

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const query = (...args) => spawnSync("reg.exe", ["query", ...args], { encoding: "utf8" }).stdout;
const startsAtSignIn = () => query(RUN_LIST).includes("dev.loomwright.studio");
const linuxes = async () => (await finish("wsl.exe", ["--list", "--quiet"], { fine: [0, 1, -1, 4294967295] })).replaceAll("\0", "").split(/\r?\n/).map((l) => l.trim());

/** Studio's entry in Windows' list of apps, if it is there. */
function entry(hive = "HKCU") {
  const text = query(`${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`, "/s", "/f", "Loomwright Studio", "/d");
  const key = text.split(/\r?\n/).find((line) => line.startsWith("HKEY_"));
  if (key === undefined) return undefined;
  const value = (name) => new RegExp(`^\\s*${name}\\s+REG_SZ\\s+(.*)$`, "m").exec(query(key))?.[1].trim();
  return { name: value("DisplayName"), silent: value("QuietUninstallString"), usual: value("UninstallString") };
}

/** What is left of Studio on this PC, in Studio's own places. */
async function left() {
  const places = { app: HOME, settings: PROFILE, logs: join(DATA, "logs"), linux: DISK };
  const there = Object.entries(places).filter(([, path]) => existsSync(path)).map(([name]) => name);
  if (entry() !== undefined) there.push("entry in the list of apps");
  if (startsAtSignIn()) there.push("start at sign-in");
  if (query(LINKS) !== "") there.push("links");
  if (SHORTCUTS.some((path) => existsSync(path))) there.push("shortcuts");
  if ((await linuxes()).includes(LINUX)) there.push("Studio's Linux");
  if (studios().lines.length > 0) there.push("a running program");
  return there;
}

const start = (command) => spawn(command, { shell: true, stdio: "ignore", detached: true }).unref();
const silent = (args = []) => step("the silent installer", 180, () => finish(setup, ["/S", ...args]));
const appIsGone = () => until(async () => !existsSync(EXE) && entry() === undefined && studios().lines.length === 0);

/** Waits for the window of Studio's that has this button, takes a picture, presses it and answers with the window's text. */
async function press(button, picture) {
  const file = join(pictures, `${picture}.png`);
  const script = join(tmpdir(), "press.ps1");
  writeFileSync(
    script,
    `\ufeff$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
    $A = [Windows.Automation.AutomationElement]
    function Is($what, $value) { New-Object Windows.Automation.PropertyCondition($what, $value) }
    $wanted = New-Object Windows.Automation.AndCondition((Is $A::ControlTypeProperty ([Windows.Automation.ControlType]::Button)), (Is $A::NameProperty '${button}'))
    $until = (Get-Date).AddSeconds(100)
    while ((Get-Date) -lt $until) {
      foreach ($w in $A::RootElement.FindAll('Children', [Windows.Automation.Condition]::TrueCondition)) {
        try {
          if ($w.Current.Name -notlike '*Loomwright Studio*') { continue }
          $b = $w.FindFirst('Descendants', $wanted)
          if ($b -eq $null) { continue }
          Start-Sleep -Milliseconds 700
          $s = [Windows.Forms.Screen]::PrimaryScreen.Bounds
          $p = New-Object Drawing.Bitmap $s.Width, $s.Height
          [Drawing.Graphics]::FromImage($p).CopyFromScreen(0, 0, 0, 0, $p.Size)
          $p.Save('${file}')
          $t = ($w.FindAll('Descendants', (Is $A::ControlTypeProperty ([Windows.Automation.ControlType]::Text))) | ForEach-Object { $_.Current.Name }) -join "\`n"
          $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
          [Console]::OutputEncoding = [Text.Encoding]::UTF8
          Write-Output $t
          exit 0
        } catch [Windows.Automation.ElementNotAvailableException] {}
      }
      Start-Sleep -Milliseconds 300
    }
    exit 1`,
  );
  const { PSModulePath: _newer, ...env } = process.env;
  const text = await step(`press "${button}"`, 110, () =>
    new Promise((done, fail) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { env, stdio: ["ignore", "pipe", "inherit"] });
      let said = "";
      child.stdout.setEncoding("utf8").on("data", (part) => (said += part));
      child.once("close", (status) => (status === 0 ? done(said.trim()) : fail(new Error(`no window has the button "${button}"`))));
    }),
  );
  console.log(text.split(/\r?\n/).map((l) => `  | ${l}`).join("\n"));
  return text;
}

/** An ordinary user of this PC, with a password that only the one PowerShell knows, installs Studio for themself. */
function ordinaryUser() {
  const file = "C:\\Users\\Public\\setup.exe";
  copyFileSync(setup, file);
  return powershell(`
    $ErrorActionPreference = 'Stop'
    $word = ConvertTo-SecureString ([guid]::NewGuid().ToString() + 'aA1!') -AsPlainText -Force
    $null = New-LocalUser ordinary -Password $word
    Add-LocalGroupMember -SID S-1-5-32-545 -Member ordinary
    $who = New-Object Management.Automation.PSCredential("$env:COMPUTERNAME\\ordinary", $word)
    $p = Start-Process '${file}' -Credential $who -LoadUserProfile -WorkingDirectory C:\\ -PassThru -ArgumentList '/S'
    $null = $p.Handle
    if (-not $p.WaitForExit(170000)) { $p.Kill(); 'too long'; exit }
    "$($p.ExitCode) $(Test-Path 'C:\\Users\\ordinary\\AppData\\Local\\Programs\\loomwright-studio-app\\Loomwright Studio.exe')"`, 200_000);
}

const asStudio = (script) => inLinux(["/opt/studio/closed", "studio", "bash", "-c", script]);
const PROJECTS = `
  set -e; mkdir -p ~/projects; cd ~/projects
  for p in shop-site notes; do
    git init -q -b main $p; echo a > $p/a; git -C $p add a
    git -C $p -c user.name=t -c user.email=t@example.invalid commit -qm a
    git -C $p remote add origin https://example.invalid/$p.git; git -C $p update-ref refs/remotes/origin/main HEAD
  done
  echo changed > shop-site/a`;
const projectIsThere = () => asStudio("cat ~/projects/shop-site/a");

async function check() {
  expect("an ordinary user can install it", await step("an ordinary user installs it", 210, async () => ordinaryUser()), "0 True");

  start(`"${setup}"`);
  await step("installed with one double-click, and Studio opens", 180, () => until(() => entry() !== undefined && studios().app.length === 1));
  expect("its name in the list of apps", entry().name?.startsWith("Loomwright Studio"), true);
  expect("nothing for all users", entry("HKLM"), undefined);
  expect("shortcuts", SHORTCUTS.filter((path) => existsSync(path)).length, 2);
  const linuxFile = join(HOME, "resources", "studio-linux.tar.gz");
  expect("Studio's Linux for this chip is inside", sha256(linuxFile), sha256(join(linuxFiles, "studio-linux-amd64.tar.gz")));
  await step("Studio's links open it", 30, () => until(() => query(LINKS, "/s").includes(EXE)));

  // What the first start does later (job 13).
  studios().app.forEach(endHard);
  mkdirSync(DISK, { recursive: true });
  await bringIn(LINUX, linuxFile, DISK);
  start(`"${EXE}"`);
  const first = await step("the kernel runs", 120, () => running());
  await asStudio(PROJECTS);
  writeFileSync(SETTINGS, "made up");

  await silent(["--force-run"]);
  const updated = await step("an update brings the kernel back", 150, () => running(first.pid));
  expect("with the same saved keys", updated.token === first.token, true);
  expect("the settings are there", existsSync(SETTINGS), true);
  expect("the project is there", await projectIsThere(), "changed");
  expect("it still starts at sign-in", startsAtSignIn(), true);

  start(entry().silent);
  await step("a silent uninstall", 120, appIsGone);
  await sleep(3000);
  expect("it leaves only the owner's things", (await left()).join(", "), "settings, logs, linux, Studio's Linux");
  expect("the project is still there", await projectIsThere(), "changed");

  await silent(["--force-run"]);
  const again = await step("installed again, it goes on", 150, () => running());
  expect("with the same saved keys", again.token === first.token, true);

  start(entry().usual);
  await press("OK", "1-windows-asks");
  const question = await press("Cancel", "2-keep");
  expect("the first question says what is removed", question.includes("Uninstalling removes the app, its shortcuts and its start with Windows."), true);
  await step("after Cancel the keeper is back", 150, () => until(async () => (await keeper())?.state === "running"));
  expect("and Studio is still installed", existsSync(EXE), true);

  start(entry().usual);
  await press("OK", "3-windows-asks-again");
  await press("Delete them…", "4-delete");
  await press("Cancel", "5-for-good-cancel");
  await step("after Cancel there the keeper is back too", 150, () => until(async () => (await keeper())?.state === "running"));
  expect("and Studio is still installed", existsSync(EXE), true);

  start(entry().usual);
  await press("OK", "5-windows-asks");
  await press("Delete them…", "5-delete");
  const last = await press("Keep everything", "5-for-good");
  expect("it counts the projects", last.includes("2 projects"), true);
  expect("it names the one with unsaved work", last.includes("shop-site: changed files"), true);
  expect("and not the other", last.includes("notes"), false);
  await step("the app is uninstalled", 120, appIsGone);
  await sleep(3000);
  expect("everything else stays", (await left()).join(", "), "settings, logs, linux, Studio's Linux");
  expect("the project too", await projectIsThere(), "changed");

  await silent();
  start(entry().usual);
  await press("OK", "6-windows-asks");
  await press("Delete them…", "7-delete");
  await press("Delete for good", "8-for-good");
  await step("the app is uninstalled", 150, appIsGone);
  await sleep(3000);
  console.log(`  in the folder where Linux was: ${JSON.stringify(existsSync(DISK) ? readdirSync(DISK, { recursive: true }) : "gone")}`);
  expect("nothing is left but that empty folder", (await left()).filter((what) => what !== "linux").join(", "), "");
  expect("Studio's home folder is gone too", existsSync(DATA), false);
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
  console.error(`left: ${await left().then((l) => l.join(", "), () => "not known")}`);
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Drawing, System.Windows.Forms; $s=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $p=New-Object Drawing.Bitmap $s.Width,$s.Height; [Drawing.Graphics]::FromImage($p).CopyFromScreen(0,0,0,0,$p.Size); $p.Save('${join(pictures, "failed.png")}')`], { timeout: 30_000 });
  } catch {
    // The picture is only a help.
  }
}
console.log(`the kernel's log:\n${existsSync(LOG) ? readFileSync(LOG, "utf8").slice(-4000) : "none"}`);
await sleep(500);
spawnSync("taskkill.exe", ["/F", "/T", "/IM", "Loomwright Studio.exe"], { stdio: "ignore", timeout: 20_000 });
endAll();
spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
process.exit(status);
