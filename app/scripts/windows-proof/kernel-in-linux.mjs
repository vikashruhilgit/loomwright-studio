// Runs on Windows, on a CI machine only: brings in a bare Linux, builds the kernel there, starts it with this
// program as its host, and asks it for its status from the Windows side. No real key and no model.
//
// WSL can hang, and a program that hangs can keep this one's output open after it was ended. So every step says when it
// starts, has its own limit, and is given up on without waiting for it; at the end everything left is ended.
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

const live = new Set();

function startWsl(args, stdio) {
  const child = spawn("wsl.exe", args, { stdio, windowsHide: true });
  live.add(child);
  child.once("exit", () => live.delete(child));
  child.stdin?.on("error", () => undefined);
  return child;
}

/** Ends `child` and what it started on Windows. */
function end(child) {
  spawnSync("taskkill.exe", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", timeout: 10_000 });
}

class TooLong extends Error {}

/** One step: `work`'s answer, or `TooLong` after `seconds`, whatever `work` still waits for. */
async function step(what, seconds, work) {
  const started = Date.now();
  console.log(`start: ${what} (at most ${seconds} s)`);
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TooLong(`"${what}" was still running after ${seconds} s`)), seconds * 1000);
  });
  try {
    const answer = await Promise.race([work(), late]);
    console.log(`ok: ${what} (${Math.round((Date.now() - started) / 1000)} s)`);
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs `wsl.exe` to its end. Throws when its status is not one of `fine`. */
function wsl(args, { input = "", fine = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = startWsl(args, ["pipe", "pipe", "pipe"]);
    let out = "";
    let all = "";
    child.stdout.on("data", (c) => {
      out += c;
      all += c;
    });
    child.stderr.on("data", (c) => (all += c));
    child.once("error", reject);
    child.once("close", (status) => (fine.includes(status) ? resolve(out.trim()) : reject(new Error(`wsl.exe ended with ${status}\n${all.slice(-3000)}`))));
    child.stdin.end(input);
  });
}
const inLinux = (user, command, options) => wsl(["-d", LINUX, "-u", user, "--cd", "/", "--", ...command], options);
const script = (user, text) => inLinux(user, ["bash", "-c", `set -eo pipefail; ${text}`]);

async function download({ name, url, sha256 }, dir) {
  const answer = await fetch(url);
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

/** A new Linux that has run one command. Windows' own part can hang, so it gets one more try; nothing of Studio's runs yet. */
async function bringInLinux(dir) {
  const once = async (disk) => {
    await wsl(["--import", LINUX, join(dir, disk), join(dir, "base.tar.gz"), "--version", "2"]);
    await inLinux("root", ["true"]);
  };
  try {
    await step("bring in Linux", 120, () => once("disk"));
  } catch (err) {
    if (!(err instanceof TooLong)) throw err;
    console.log(`${err.message}: trying once more`);
    live.forEach(end);
    await step("clear away the first try", 60, async () => {
      await wsl(["--shutdown"]);
      await wsl(["--unregister", LINUX]).catch(() => undefined);
    });
    await step("bring in Linux again", 120, () => once("disk2"));
  }
}

// The Windows side is the kernel's host (docs/architecture/host.md): it holds the keys and gets the kernel's requests.
const keys = new Map();

function startKernel() {
  const child = startWsl(["-d", LINUX, "-u", "studio", "--cd", "/", "--", "node", "/opt/studio/kernel/dist/daemon.js", "--host-pipe", "--auth-provider", "api-key"], ["pipe", "pipe", "inherit"]);
  const ended = new Promise((resolve) => child.once("exit", resolve));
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
  return { ready, ended, close: () => child.stdin.end() };
}

/** The first answer Windows gets: its way into Linux can open a moment after the kernel is ready. */
async function firstAnswer(port, token) {
  let answer = null;
  for (const until = Date.now() + 20_000; answer === null && Date.now() < until; await sleep(500)) answer = await ask(port, token);
  return answer;
}

/** The files in Linux that hold `text`, which goes in through stdin and not as an argument. 1 is grep's "not found". */
const onLinuxDisk = (text) => inLinux("root", ["grep", "-rlF", "-f", "-", "/home/studio", "/tmp", "/var"], { input: `${text}\n`, fine: [0, 1] });

async function check() {
  const dir = mkdtempSync(join(tmpdir(), "studio-check-"));
  const seen = `/mnt/${dir[0].toLowerCase()}${dir.slice(2).replaceAll("\\", "/")}`;
  await step("download Linux and Node", 120, () => Promise.all(FILES.map((file) => download(file, dir))));
  execFileSync("git", ["archive", "-o", join(dir, "source.tar"), "HEAD", "kernel", "scripts"]);

  await bringInLinux(dir);
  await step("copy the source in", 60, () =>
    script("root", `tar xzf '${seen}/node.tar.gz' -C /usr/local --strip-components=1; useradd -m studio; mkdir /opt/studio; tar xf '${seen}/source.tar' -C /opt/studio; chown -R studio /opt/studio`),
  );
  // `--ignore-scripts`: better-sqlite3 brings its Linux build with it, and compiling it would need a compiler.
  await step("build the kernel in Linux", 180, () => script("studio", "cd /opt/studio/kernel; npm ci --ignore-scripts --no-audit --no-fund; npm run build"));

  for (const start of ["first start", "second start"]) {
    const before = keys.get(TOKEN);
    const kernel = startKernel();
    const port = await step(`${start}: the kernel is ready`, 60, () => kernel.ready);
    const token = keys.get(TOKEN) ?? "";
    expect(`${start}: Windows holds an access token`, /^[0-9a-f]{64}$/.test(token), true);
    if (before !== undefined) expect(`${start}: the kernel took the token Windows kept`, token === before, true);
    expect(`${start}: Windows gets the kernel's status`, await firstAnswer(port, token), 200);
    expect(`${start}: a wrong token is refused`, await ask(port, "0".repeat(64)), 401);
    // The database is found by its own first words, so finding no token means it isn't there.
    const [database, secret] = await step(`${start}: search the Linux disk`, 60, async () => [await onLinuxDisk("SQLite format 3"), await onLinuxDisk(token)]);
    expect(`${start}: the search finds the database`, database.includes("studio.db"), true);
    expect(`${start}: the token is not on the Linux disk`, secret, "");
    kernel.close();
    expect(`${start}: the kernel stops cleanly when the pipe closes`, await step(`${start}: the kernel stops`, 20, () => kernel.ended), 0);
    expect(`${start}: nothing answers after that`, await ask(port, token), null);
  }

  // The pipe's own tests, in this Linux: also a session that is running when the pipe closes.
  await step("the pipe's tests in Linux", 180, () => script("studio", "cd /opt/studio/kernel; npx vitest run test/host-pipe.test.ts"));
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
// A program left running here would keep the CI step open.
live.forEach(end);
spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
process.exit(status);
