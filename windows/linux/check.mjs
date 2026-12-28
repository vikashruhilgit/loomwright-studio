// Checks a finished build of Studio's Linux: its tools, its users, the kernel, and on Windows that it is closed to
// Windows. For CI machines only: it brings a Linux into the computer, or as root unpacks one.
//
//   node windows/linux/check.mjs <studio-linux-….tar.gz>
//
// On Windows it runs in WSL2, as on the owner's PC. On Linux it runs in the unpacked files: the ARM build is checked
// only there, because GitHub's ARM Windows machines are not used for it.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ask, bringIn, endAll, expect, finish, firstAnswer, start, startKernel, step } from "./proof.mjs";

const WINDOWS = process.platform === "win32";
if (process.env.CI === undefined) {
  console.error("This is for a CI machine only.");
  process.exit(1);
}
const file = process.argv[2];
const TOKEN = "loomwright-studio-api";
const LINUX = "StudioCheck";
const dir = mkdtempSync(join(tmpdir(), "studio-check-"));

const wsl = (linux, user, command) => ["-d", linux, "-u", user, "--cd", "/", "--exec", ...command];
const ROOT = join(dir, "root");
/** The program and its arguments that run `command` as root in the Linux being checked. */
const asRoot = (command) =>
  WINDOWS
    ? ["wsl.exe", wsl(LINUX, "root", command)]
    : ["unshare", ["--mount", "--pid", "--fork", "bash", "-ec", 'mount -t proc proc "$0/proc"; mount --rbind /dev "$0/dev"; exec chroot "$0" "$@"', ROOT, ...command]];
const root = (command, options) => finish(...asRoot(command), options);
/** As `user`, the way everything of Studio's runs. */
const closed = (user, command) => root(["/opt/studio/closed", user, ...command]);

const TOOLS = ["bash --version", "curl --version", "gh --version", "git --version", "jq --version", "lsof -v", "node --version", "npm --version", "openssl version", "perl --version", "ps --version", "python3 --version", "ssh -V"];

async function tools() {
  const own = await root(["bash", "-c", "ls /usr/local/bin/claude 2>/dev/null || true"]);
  for (const tool of own === "" ? TOOLS : [...TOOLS, "claude --version"]) {
    const said = await closed("studio-work", ["bash", "-c", `${tool} 2>&1`]);
    const version = said.split("\n").find((line) => /\d+\.\d+/.test(line));
    if (version === undefined) throw new Error(`"${tool}" printed no version`);
    console.log(`  ${tool}: ${version.trim()}`);
  }
}

async function users() {
  expect("the kernel's user", (await closed("studio", ["id"])), "uid=1000(studio) gid=1000(studio) groups=1000(studio)");
  expect("the sessions' user", (await closed("studio-work", ["id"])), "uid=1001(studio-work) gid=1001(studio-work) groups=1001(studio-work)");
  const tries = [
    ["studio-work can't look into the kernel's home", "studio-work", "ls /home/studio"],
    ["studio can't look into the sessions' home", "studio", "ls /home/studio-work"],
    ["studio-work can't change the kernel", "studio-work", "touch /opt/studio/kernel/dist/daemon.js"],
    ["the kernel can't change itself", "studio", "touch /opt/studio/kernel/dist/daemon.js"],
    ["nobody can change the settings", "studio", "touch /etc/wsl.conf"],
  ];
  for (const [what, user, command] of tries) expect(what, await closed(user, ["bash", "-c", `${command} 2>/dev/null && echo yes || echo no`]), "no");
  expect("no program runs as root for others", await root(["find", "/", "-xdev", "-type", "f", "-perm", "/6000"]), "");
  expect("only root has a way to root", await root(["bash", "-c", "getent group sudo adm root | cut -d: -f4 | tr -d '\\n'"]), "");
}

/** Made-up projects, and what Windows is told about them before it would delete this Linux. */
async function unsavedWork() {
  const make = `
    set -e; cd ~; mkdir -p in/pushed in/ahead in/near in/new in/pushed/broken/.git
    g() { git -c user.name=t -c user.email=t@example.invalid "$@"; }
    for p in pushed ahead near; do git init -q -b main in/$p; echo a > in/$p/a; g -C in/$p add a; g -C in/$p commit -qm a; done
    for p in pushed ahead; do git -C in/$p remote add origin https://example.invalid/$p.git; done
    git -C in/near remote add origin "$HOME/in/pushed"
    for p in pushed ahead near; do git -C in/$p update-ref refs/remotes/origin/main HEAD; done
    echo broken > in/pushed/.git/info/exclude
    g -C in/ahead commit -q --allow-empty -m b; echo b > in/ahead/a; g -C in/ahead stash -q
    git init -q in/new; echo a > in/new/a
    git -C in/pushed worktree add -q --detach ../copy; g -C in/copy commit -q --allow-empty -m c
    g clone -q in/pushed in/outer; git -C in/outer remote set-url origin https://example.invalid/outer.git
    g -C in/outer -c protocol.file.allow=always submodule --quiet add "$HOME/in/pushed" sub; git -C in/outer/sub remote set-url origin https://example.invalid/pushed.git
    g -C in/outer/sub commit -q --allow-empty -m d; git -C in/outer add -A; g -C in/outer commit -qm d; git -C in/outer update-ref refs/remotes/origin/main HEAD
    g clone -q in/pushed in/away; git -C in/away remote set-url origin https://example.invalid/away.git
    g -C in/away -c protocol.file.allow=always submodule --quiet add "$HOME/in/pushed" gone; git -C in/away/gone remote set-url origin https://example.invalid/pushed.git
    g -C in/away/gone commit -q --allow-empty -m f; git -C in/away reset -q --hard; rm -rf in/away/gone
    git init -q in/looks-bare; mkdir in/looks-bare/objects in/looks-bare/refs; echo a > in/looks-bare/HEAD
    g clone -q in/pushed in/quiet; git -C in/quiet remote set-url origin https://example.invalid/quiet.git
    git -C in/quiet update-index --skip-worktree a; echo quiet > in/quiet/a
    g -C in/quiet checkout -q --detach; g -C in/quiet commit -q --allow-empty -m e; git -C in/quiet tag kept; git -C in/quiet checkout -q main`;
  await closed("studio", ["bash", "-c", make]);
  const { projects, unsaved } = JSON.parse(await closed("studio", ["/opt/studio/unsaved"]));
  expect("the projects are counted", projects, 9);
  const seen = unsaved.map(({ path, unknown, changed, commits, stash, tags, hidden }) => `${path}: ${unknown ? "not known" : [changed && "changed", commits, stash && "stash", tags && "tags", hidden && "hidden"].filter(Boolean).join()}`).sort();
  expect("work that is nowhere else is named", seen.join("; "), "in/ahead: 1,stash; in/away/.git/modules/gone: 1; in/copy: 1; in/looks-bare: changed; in/near: 1; in/new: changed; in/outer/sub: 1; in/pushed/broken: not known; in/quiet: tags,hidden");
  await closed("studio", ["rm", "-rf", "/home/studio/in"]);
  expect("a home without projects", await closed("studio-work", ["/opt/studio/unsaved"]), '{"projects": 0, "unsaved": []}');
}

async function kernel() {
  const keys = new Map();
  const running = startKernel(...asRoot(["/opt/studio/start", "--auth-provider", "api-key"]), keys);
  const port = await step("the kernel is ready", 60, () => running.ready);
  const token = keys.get(TOKEN) ?? "";
  expect("this side holds the access token", /^[0-9a-f]{64}$/.test(token), true);
  expect("the kernel gives its status", await firstAnswer(port, token), 200);
  expect("a wrong token is refused", await ask(port, "0".repeat(64)), 401);
  running.close();
  expect("the kernel stops cleanly", await step("the kernel stops", 30, () => running.ended), 0);
}

/** On Linux: that `closed` takes the socket away and nothing else. Windows needs none for this. */
async function filter() {
  const program = `import socket
for kind in ("AF_VSOCK", "AF_INET", "AF_UNIX"):
    try: socket.socket(getattr(socket, kind)).close(); print(kind, "given")
    except OSError as err: print(kind, err.strerror)`;
  expect("the socket to a host is refused, others are given", await closed("studio", ["python3", "-c", program]), "AF_VSOCK Operation not permitted\nAF_INET given\nAF_UNIX given");
  // Without the filter Linux doesn't say "not permitted", so the line above is the filter's doing.
  expect("without the filter it isn't refused so", (await root(["python3", "-c", program])).includes("not permitted"), false);
  expect("what it starts is refused too", (await closed("studio", ["bash", "-c", `node -e 'console.log(require("node:child_process").execFileSync("python3", ["-c", process.argv[1]], {encoding: "utf8"}))' '${program.replaceAll("'", '"')}'`])).includes("AF_VSOCK Operation not permitted"), true);
}

const report = (text) => text.split("\n").map((line) => `  ${line.trimEnd()}`).join("\n");
const open = (text) => text.split("\n").filter((line) => line.startsWith("OPEN")).map((line) => /^OPEN +([^:]+)/.exec(line)[1]);

async function closedToWindows() {
  // The same files with Windows' usual settings, running beside it: it shows that each try works where it can.
  const other = "StudioCheckOpen";
  await bringIn(other, file, dir);
  await finish("wsl.exe", wsl(other, "root", ["tee", "/etc/wsl.conf"]), { input: "[user]\ndefault=studio\n" });
  await finish("wsl.exe", ["--terminate", other]);
  await sleep(9000); // Windows needs 8 seconds before it reads the settings again.
  start("wsl.exe", wsl(other, "studio", ["sleep", "1000"]), "ignore");

  const cmd = readFileSync("C:\\Windows\\System32\\cmd.exe");
  const program = readFileSync(fileURLToPath(new URL("ways-out.py", import.meta.url)));
  for (const linux of [LINUX, other]) {
    for (const [name, content] of [["cmd.exe", cmd], ["ways-out.py", program]]) await finish("wsl.exe", wsl(linux, "root", ["tee", `/opt/${name}`]), { input: content });
    await finish("wsl.exe", wsl(linux, "root", ["chmod", "755", "/opt/cmd.exe"]));
  }
  const tries = ["python3", "/opt/ways-out.py", "/opt/cmd.exe"];

  const usual = await step("every way out, with Windows' usual settings", 120, () => finish("wsl.exe", wsl(other, "studio-work", tries)));
  console.log(report(usual));
  for (const way of ["a Windows program", "a Windows drive", "WSL's file server for the drives", "a socket to Windows", "Windows' driver folder", "the Windows desktop"]) {
    expect(`the try works where it can: ${way}`, open(usual).includes(way), true);
  }
  // Not a check: it shows why the kernel is started through /opt/studio/closed.
  console.log(`  open with Studio's settings alone: ${open(await finish("wsl.exe", wsl(LINUX, "studio-work", tries))).join(", ")}`);

  for (const user of ["studio-work", "studio"]) {
    const said = await step(`every way out, in Studio's Linux as ${user}`, 200, () => closed(user, tries));
    console.log(report(said));
    expect(`no way out for ${user}`, open(said).join(", "), "");
  }
}

/**
 * Playbooks run by the clock, so Linux has to keep the PC's own time zone. India's, because Windows calls it by an older
 * name (Asia/Calcutta), which Ubuntu keeps in a package of its own.
 */
async function clock() {
  spawnSync("tzutil.exe", ["/s", "India Standard Time"]);
  await finish("wsl.exe", ["--terminate", LINUX]);
  await sleep(9000);
  expect("Linux takes the PC's time zone", await closed("studio", ["node", "-p", "new Intl.DateTimeFormat().resolvedOptions().timeZone.replace('Calcutta', 'Kolkata')"]), "Asia/Kolkata");
}

async function check() {
  if (WINDOWS) await bringIn(LINUX, file, dir);
  else {
    mkdirSync(ROOT);
    await step("unpack it", 60, () => finish("tar", ["-xzf", file, "-C", ROOT, "--numeric-owner"]));
  }
  await step("each tool prints its version", 90, tools);
  await step("the two users", 90, users);
  await step("unsaved work", 60, unsavedWork);
  await kernel();
  if (!WINDOWS) return filter();
  await closedToWindows();
  await clock();
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
}
// Lets the last lines out: on Windows they are written in the background.
await sleep(500);
endAll();
if (WINDOWS) spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
else rmSync(dir, { recursive: true, force: true });
process.exit(status);
