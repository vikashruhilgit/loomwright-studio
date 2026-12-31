// Runs on Windows, on a CI machine only: installs Studio from its one file, updates it and uninstalls it, as the owner
// would, with the real kernel in the real Linux and made-up projects.
//
//   node app/scripts/windows-proof/installer.mjs <Loomwright-Studio-Setup.exe> <the folder with Studio's Linux files> <a folder for pictures>
//
// It presses the real buttons and keeps a picture of each window. No real key and no model.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bringIn, endAll, expect, finish, step } from "../../../windows/linux/proof.mjs";
import { DATA, LINUX, LOG, PROFILE, RUN_LIST, endHard, hasKey, inLinux, keeper, powershell, running, saveKey, studios, until, whatRuns } from "./studio.mjs";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This installs and uninstalls Studio, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const [setup, linuxFiles, pictures] = process.argv.slice(2).map((path) => resolve(path));
const HOME = join(process.env.LOCALAPPDATA, "Programs", "loomwright-studio-app");
const EXE = join(HOME, "Loomwright Studio.exe");
const PLACE = join(process.env.LOCALAPPDATA, "LoomwrightStudio");
const DISK = join(PLACE, "linux");
const RUN_ONCE = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
const SETUP = join(PLACE, "setup.json");
const LINKS = "HKCU\\Software\\Classes\\loomwright-studio";
const SHORTCUTS = [join(process.env.APPDATA, "Microsoft\\Windows\\Start Menu\\Programs\\Loomwright Studio.lnk"), join(process.env.USERPROFILE, "Desktop\\Loomwright Studio.lnk")];
const SETTINGS = join(PROFILE, "made-up-settings.txt");
mkdirSync(pictures, { recursive: true });

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const query = (...args) => spawnSync("reg.exe", ["query", ...args], { encoding: "utf8" }).stdout;
const startsAtSignIn = () => query(RUN_LIST).includes("dev.loomwright.studio");
const linuxes = async () => (await finish("wsl.exe", ["--list", "--quiet"], { fine: [0, 1, -1, 4294967295] })).replaceAll("\0", "").split(/\r?\n/).map((l) => l.trim());

/** Every Linux as Windows has it written down. `wsl --list` leaves unfinished ones out. */
const listed = () => query("HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss", "/s");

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
  const places = { app: HOME, settings: PROFILE, logs: join(DATA, "logs"), linux: DISK, "unfinished first start": SETUP };
  const there = Object.entries(places).filter(([, path]) => existsSync(path)).map(([name]) => name);
  if (entry() !== undefined) there.push("entry in the list of apps");
  if (startsAtSignIn()) there.push("start at sign-in");
  if (query(RUN_ONCE).includes("dev.loomwright.studio")) there.push("first start after a restart");
  if (query(LINKS) !== "") there.push("links");
  if (SHORTCUTS.some((path) => existsSync(path))) there.push("shortcuts");
  if ((await linuxes()).includes(LINUX) || listed().includes(LINUX)) there.push("Studio's Linux");
  if (studios().lines.length > 0) there.push("a running program");
  return there;
}

const start = (command) => spawn(command, { shell: true, stdio: "ignore", detached: true }).unref();
const silent = (args = []) => step("the silent installer", 180, () => finish(setup, ["/S", ...args]));
const appIsGone = () => until(async () => !existsSync(EXE) && entry() === undefined && studios().lines.length === 0);

/** Waits for the window of Studio's that has this button, takes a picture, presses it (or closes the window) and answers with the window's text. */
async function press(button, picture, close = false) {
  const file = join(pictures, `${picture}.png`);
  const script = join(tmpdir(), "press.ps1");
  writeFileSync(
    script,
    `\ufeff$ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
    Add-Type @'
    using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
    public static class Win {
      delegate bool Each(IntPtr w, IntPtr l);
      [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
      [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each e, IntPtr l);
      [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr w, StringBuilder s, int n);
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr w, StringBuilder s, int n);
      [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
      [StructLayout(LayoutKind.Sequential)] struct Dot { public int X, Y; }
      [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
      [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Dot p);
      [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint how);
      // Whether another window covers the middle or a corner of this one.
      public static bool Covered(IntPtr w) {
        Rect r; GetWindowRect(w, out r);
        foreach (var x in new[] { r.L + 30, (r.L + r.R) / 2, r.R - 30 }) foreach (var y in new[] { r.T + 30, (r.T + r.B) / 2, r.B - 30 })
          if (GetAncestor(WindowFromPoint(new Dot { X = x, Y = y }), 2) != w) return true;
        return false;
      }
      [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);
      public static string Text(IntPtr w) { var s = new StringBuilder(4000); GetWindowTextW(w, s, 4000); return s.ToString(); }
      public static string Kind(IntPtr w) { var s = new StringBuilder(300); GetClassNameW(w, s, 300); return s.ToString(); }
      public static List<IntPtr> Boxes() { var l = new List<IntPtr>(); EnumWindows((w, x) => { if (IsWindowVisible(w) && Kind(w) == "#32770") l.Add(w); return true; }, IntPtr.Zero); return l; }
      public static List<IntPtr> Inside(IntPtr p) { var l = new List<IntPtr>(); EnumChildWindows(p, (w, x) => { l.Add(w); return true; }, IntPtr.Zero); return l; }
    }
'@
    $seen = ''
    $until = (Get-Date).AddSeconds(90)
    while ((Get-Date) -lt $until) {
      foreach ($w in [Win]::Boxes()) {
        if ([Win]::Text($w) -notlike 'Loomwright Studio*') { continue }
        $parts = [Win]::Inside($w)
        $texts = @($parts | ForEach-Object { [Win]::Text($_) })
        # A box with buttons of its own draws its text itself: only the way for screen readers gives that.
        try { $texts += [Windows.Automation.AutomationElement]::FromHandle($w).FindAll('Descendants', [Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } } catch {}
        $texts = @($texts | Where-Object { $_ } | Select-Object -Unique)
        $seen = $texts -join "\`n"
        $b = $parts | Where-Object { [Win]::Kind($_) -eq 'Button' -and [Win]::Text($_).Replace('&', '') -eq '${button}' } | Select-Object -First 1
        if ($b -eq $null) { continue }
        Start-Sleep -Milliseconds 700
        $s = [Windows.Forms.Screen]::PrimaryScreen.Bounds
        $p = New-Object Drawing.Bitmap $s.Width, $s.Height
        [Drawing.Graphics]::FromImage($p).CopyFromScreen(0, 0, 0, 0, $p.Size)
        $p.Save('${file}')
        # The standard boxes are not Studio's, and Windows keeps what a script starts in the background.
        if ('${button}' -ne 'OK' -and [Win]::Covered($w)) { Write-Output "behind another window: $seen"; exit 1 }
        $null = [Win]::PostMessageW(${close ? "$w, 0x10" : "$b, 0xF5"}, [IntPtr]::Zero, [IntPtr]::Zero)
        # Gone before the next one is looked for: two boxes can have a button of the same name.
        while (([Win]::Boxes() -contains $w) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100 }
        Write-Output $seen
        exit 0
      }
      Start-Sleep -Milliseconds 300
    }
    Write-Output "seen: $seen"
    exit 1`,
  );
  const { PSModulePath: _newer, ...env } = process.env;
  const text = await step(`press "${button}"`, 110, () =>
    new Promise((done, fail) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], { env, stdio: ["ignore", "pipe", "inherit"] });
      let said = "";
      child.stdout.setEncoding("utf8").on("data", (part) => (said += part));
      child.once("close", (status) => (status === 0 ? done(said.trim()) : fail(new Error(`no window that can be seen has the button "${button}"; ${said}`))));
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

// Projects are the sessions' own (D259).
const inProjects = (script) => inLinux(["/opt/studio/closed", "studio-work", "bash", "-c", script]);
const PROJECTS = `
  set -e; mkdir -p ~/projects; cd ~/projects
  for p in shop-site notes; do
    git init -q -b main $p; echo a > $p/a; git -C $p add a
    git -C $p -c user.name=t -c user.email=t@example.invalid commit -qm a
    git -C $p remote add origin https://example.invalid/$p.git; git -C $p update-ref refs/remotes/origin/main HEAD
  done
  echo changed > shop-site/a`;
const projectIsThere = () => inProjects("cat ~/projects/shop-site/a");

async function check() {
  expect("an ordinary user can install it", await step("an ordinary user installs it", 210, async () => ordinaryUser()), "0 True");

  start(`"${setup}"`);
  await step("installed with one double-click, and Studio opens", 180, () => until(() => entry() !== undefined && studios().app.length === 1));
  expect("its name in the list of apps", entry().name?.startsWith("Loomwright Studio"), true);
  expect("nothing for all users", entry("HKLM"), undefined);
  expect("shortcuts", SHORTCUTS.filter((path) => existsSync(path)).length, 2);
  const linuxFile = join(HOME, "resources", "studio-linux.tar.gz");
  expect("Studio's Linux for this chip is inside", sha256(linuxFile), sha256(join(linuxFiles, "studio-linux-amd64.tar.gz")));
  expect("and its checksum, for an update of the kernel", JSON.parse(readFileSync(join(HOME, "resources", "studio-linux.json"), "utf8")).sha256, sha256(linuxFile));
  await step("Studio's links open it", 30, () => until(() => query(LINKS, "/s").includes(EXE)));

  // What the first start does after its question. That has a check of its own.
  studios().app.forEach(endHard);
  mkdirSync(DISK, { recursive: true });
  await bringIn(LINUX, linuxFile, DISK);
  start(`"${EXE}"`);
  const first = await step("the kernel runs", 120, () => running());
  await inProjects(PROJECTS);
  writeFileSync(SETTINGS, "made up");

  // The update starts straight after Studio says that a key is saved.
  expect("a key is saved", await saveKey(first), true);
  await silent(["--force-run"]);
  const updated = await step("an update brings the kernel back", 150, () => running(first.kernel));
  expect("the key saved just before is there", await hasKey(updated), true);
  expect("with the same saved keys", updated.token === first.token, true);
  expect("the settings are there", existsSync(SETTINGS), true);
  expect("the project is there", await projectIsThere(), "changed");
  expect("it still starts at sign-in", startsAtSignIn(), true);

  // As a first start leaves them that waits for a restart.
  writeFileSync(SETUP, "{}");
  execFileSync("reg.exe", ["add", RUN_ONCE, "/v", "dev.loomwright.studio.setup", "/d", "made up", "/f"], { stdio: "ignore" });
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
  await press("OK", "1-windows-asks-running");
  // By these names an open Studio knows that it must not start a keeper now (`installerIn` in electron/keeper/windows.ts).
  const uninstaller = execFileSync("tasklist.exe", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
  expect("the uninstaller has a name that Studio knows", /^"(Uninstall Loomwright Studio|Un_[A-Z]|Au_)\.exe"/im.test(uninstaller), true);
  const question = await press("Cancel", "2-keep");
  expect("the first question says what is removed", question.includes("Uninstalling removes the app, its shortcuts and its start with Windows."), true);
  await step("after Cancel the keeper is back", 150, () => until(async () => (await keeper())?.state === "running"));
  expect("and Studio is still installed", existsSync(EXE), true);

  start(entry().usual);
  await press("OK", "3-windows-asks-again");
  await press("OK", "3-windows-asks-again-running");
  await press("Delete them…", "4-delete");
  await press("Cancel", "5-for-good-closed", true);
  await step("after that window is closed the keeper is back too", 150, () => until(async () => (await keeper())?.state === "running"));
  expect("and Studio is still installed", existsSync(EXE), true);

  start(entry().usual);
  await press("OK", "5-windows-asks");
  await press("OK", "5-windows-asks-running");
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
  expect("nothing is left", (await left()).join(", "), "");
  expect("the folder where Linux was is gone too", existsSync(PLACE), false);
  expect("Studio's home folder is gone too", existsSync(DATA), false);

  // A first start that broke off because WSL itself was ended: WSL then leaves the unfinished one behind.
  await silent();
  mkdirSync(DISK, { recursive: true });
  const cut = finish("wsl.exe", ["--import", LINUX, DISK, linuxFile, "--version", "2"]).then(() => "whole", () => "cut off");
  await step("Linux is half in", 60, () => until(() => listed().includes("LoomwrightStudio") && existsSync(join(DISK, "ext4.vhdx"))));
  spawnSync("taskkill.exe", ["/F", "/IM", "wslservice.exe"], { stdio: "ignore" });
  expect("its copy", await cut, "cut off");
  expect("Windows still lists it as unfinished", /State\s+REG_DWORD\s+0x3/.test(listed()), true);
  start(entry().usual);
  await press("OK", "9-windows-asks");
  await press("Delete them…", "10-delete");
  const half = await press("Delete for good", "11-for-good-half");
  expect("it says that Linux isn't complete", half.includes("which isn't complete"), true);
  await step("the app is uninstalled", 150, appIsGone);
  await sleep(3000);
  expect("nothing is left", (await left()).join(", "), "");
  expect("Windows lists it no more", listed().includes("LoomwrightStudio"), false);
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
  console.error(whatRuns());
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
