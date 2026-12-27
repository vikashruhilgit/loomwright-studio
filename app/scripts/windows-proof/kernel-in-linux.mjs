// Runs on Windows, on a CI machine only: brings in a bare Linux, builds the kernel there, starts it through a pipe, and
// asks it for its status from the Windows side. This is the shape Studio on Windows is planned to have.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This brings a Linux into the computer it runs on, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const LINUX = "StudioCheck";
const PORT = 47311;
const STATUS = `http://127.0.0.1:${PORT}/status`;
const FILES = [
  {
    name: "base.tar.gz",
    url: "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/ubuntu-base-24.04.5-base-amd64.tar.gz",
    sha256: "e77b6f10c2590cef872b33ee9f635a0e3fd1f57fb074c0e52b5c7f56147a0c86",
  },
  {
    name: "node.tar.gz",
    url: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.gz",
    sha256: "041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463",
  },
];

function run(what, args) {
  const r = spawnSync("wsl.exe", args, { encoding: "utf8", timeout: 300_000, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${what} failed (${r.status ?? r.error ?? r.signal})\n${`${r.stdout}${r.stderr}`.slice(-3000)}`);
  console.log(`ok: ${what}`);
}
const inLinux = (what, user, script) => run(what, ["-d", LINUX, "-u", user, "--cd", "/", "--", "bash", "-c", `set -eo pipefail; ${script}`]);

async function download({ name, url, sha256 }, dir) {
  const answer = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!answer.ok) throw new Error(`${url}: HTTP ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${url}: not the file expected`);
  writeFileSync(join(dir, name), bytes);
}

/** The status code of `GET /status`, or null when nothing answers. */
async function ask(token) {
  try {
    return (await fetch(STATUS, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })).status;
  } catch {
    return null;
  }
}

function expect(what, got, wanted) {
  if (got !== wanted) throw new Error(`${what}: expected ${wanted}, got ${got}`);
  console.log(`ok: ${what}`);
}

const dir = mkdtempSync(join(tmpdir(), "studio-check-"));
const seen = `/mnt/${dir[0].toLowerCase()}${dir.slice(2).replaceAll("\\", "/")}`;
await Promise.all(FILES.map((file) => download(file, dir)));
execFileSync("git", ["archive", "-o", join(dir, "source.tar"), "HEAD", "kernel", "app/scripts/windows-proof"]);

run("bring in Linux", ["--import", LINUX, join(dir, "disk"), join(dir, "base.tar.gz"), "--version", "2"]);
inLinux("copy the source in", "root", `tar xzf '${seen}/node.tar.gz' -C /usr/local --strip-components=1; useradd -m studio; mkdir /opt/studio; tar xf '${seen}/source.tar' -C /opt/studio; chown -R studio /opt/studio`);
// `--ignore-scripts`: better-sqlite3 brings its Linux build with it, and compiling it would need a compiler.
inLinux("build the kernel in Linux", "studio", "cd /opt/studio/kernel; npm ci --ignore-scripts --no-audit --no-fund; npm run build");

const token = randomBytes(32).toString("hex");
const kernel = spawn("wsl.exe", ["-d", LINUX, "-u", "studio", "--cd", "/", "--", "node", "/opt/studio/app/scripts/windows-proof/start-kernel.mjs", "/home/studio/data", String(PORT)], {
  stdio: ["pipe", "inherit", "inherit"],
  windowsHide: true,
});
const ended = new Promise((resolve) => kernel.once("exit", resolve));
kernel.stdin.on("error", () => undefined);
kernel.stdin.write(`${token}\n`);

let first = null;
for (const until = Date.now() + 60_000; first === null && Date.now() < until; await sleep(500)) first = await ask(token);
expect("Windows gets the kernel's status", first, 200);
expect("a wrong token is refused", await ask("0".repeat(64)), 401);

kernel.stdin.end();
expect("the kernel stops when the pipe closes", await Promise.race([ended, sleep(20_000, "still running", { ref: false })]), 0);
expect("nothing answers after that", await ask(token), null);
process.exit(0);
