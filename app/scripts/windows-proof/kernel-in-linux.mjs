// Runs on Windows, on a CI machine only: brings in a bare Linux, builds the kernel there, starts it with this
// program as its host, and asks it for its status from the Windows side. No real key and no model.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This brings a Linux into the computer it runs on, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const LINUX = "StudioCheck";
const TOKEN = "loomwright-studio-api";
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
async function ask(port, token) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })).status;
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
execFileSync("git", ["archive", "-o", join(dir, "source.tar"), "HEAD", "kernel", "scripts"]);

run("bring in Linux", ["--import", LINUX, join(dir, "disk"), join(dir, "base.tar.gz"), "--version", "2"]);
inLinux("copy the source in", "root", `tar xzf '${seen}/node.tar.gz' -C /usr/local --strip-components=1; useradd -m studio; mkdir /opt/studio; tar xf '${seen}/source.tar' -C /opt/studio; chown -R studio /opt/studio`);
// `--ignore-scripts`: better-sqlite3 brings its Linux build with it, and compiling it would need a compiler.
inLinux("build the kernel in Linux", "studio", "cd /opt/studio/kernel; npm ci --ignore-scripts --no-audit --no-fund; npm run build");

// The Windows side is the kernel's host (docs/architecture/host.md): it holds the keys and gets the kernel's requests.
const keys = new Map();

function startKernel() {
  const child = spawn("wsl.exe", ["-d", LINUX, "-u", "studio", "--cd", "/", "--", "node", "/opt/studio/kernel/dist/daemon.js", "--host-pipe", "--auth-provider", "api-key"], {
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.on("error", () => undefined);
  const tell = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const ready = new Promise((resolve, reject) => {
    void ended.then((status) => reject(new Error(`the kernel ended (${status}) before it was ready`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return reject(new Error("the kernel's pipe carried a line that is not JSON"));
      }
      if (m.type === "hello") tell({ type: "keys", keys: Object.fromEntries(keys) });
      if (m.type === "key-add") keys.set(m.service, m.value);
      if (m.type === "key-delete") keys.delete(m.service);
      if (m.id !== undefined) tell({ type: "done", id: m.id, ok: true });
      if (m.type === "ready") resolve(m.port);
    });
  });
  const soon = sleep(60_000, undefined, { ref: false }).then(() => Promise.reject(new Error("the kernel was not ready in 60 s")));
  return { ready: Promise.race([ready, soon]), ended, close: () => child.stdin.end() };
}

/** The first answer Windows gets: its way into Linux can open a moment after the kernel is ready. */
async function firstAnswer(port, token) {
  let answer = null;
  for (const until = Date.now() + 20_000; answer === null && Date.now() < until; await sleep(500)) answer = await ask(port, token);
  return answer;
}

/** The files in Linux that hold `text`, which goes in through stdin and not as an argument. */
function onLinuxDisk(text) {
  const r = spawnSync("wsl.exe", ["-d", LINUX, "-u", "root", "--cd", "/", "--", "grep", "-rlF", "-f", "-", "/home/studio", "/tmp", "/var"], { input: `${text}\n`, encoding: "utf8", timeout: 60_000 });
  // 0 is found, 1 is not found, anything else is a search that failed.
  if (r.status !== 0 && r.status !== 1) throw new Error(`the search in Linux failed (${r.status ?? r.error ?? r.signal}): ${r.stderr}`);
  return r.stdout.trim();
}

for (const start of ["first start", "second start"]) {
  const before = keys.get(TOKEN);
  const kernel = startKernel();
  const port = await kernel.ready;
  const token = keys.get(TOKEN) ?? "";
  expect(`${start}: Windows holds an access token`, /^[0-9a-f]{64}$/.test(token), true);
  if (before !== undefined) expect(`${start}: the kernel took the token Windows kept`, token === before, true);
  expect(`${start}: Windows gets the kernel's status`, await firstAnswer(port, token), 200);
  expect(`${start}: a wrong token is refused`, await ask(port, "0".repeat(64)), 401);
  // The database is found by its own first words, so finding no token means it isn't there.
  expect(`${start}: a search finds what is on the Linux disk`, onLinuxDisk("SQLite format 3").includes("studio.db"), true);
  expect(`${start}: the token is not on it`, onLinuxDisk(token), "");
  kernel.close();
  expect(`${start}: the kernel stops cleanly when the pipe closes`, await Promise.race([kernel.ended, sleep(20_000, "still running", { ref: false })]), 0);
  expect(`${start}: nothing answers after that`, await ask(port, token), null);
}

// The pipe's own tests, in this Linux: also a session that is running when the pipe closes.
inLinux("the pipe's tests in Linux", "studio", "cd /opt/studio/kernel; npx vitest run test/host-pipe.test.ts");
process.exit(0);
