// Runs on Windows, on a CI machine only: brings in a bare Linux, builds the kernel there, starts it with this
// program as its host, and asks it for its status from the Windows side. No real key and no model.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ask, bringIn, endAll, expect, finish, firstAnswer, startKernel, step } from "../../../windows/linux/proof.mjs";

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

const wsl = (args, options) => finish("wsl.exe", args, options);
const inLinux = (user, command, options) => wsl(["-d", LINUX, "-u", user, "--cd", "/", "--", ...command], options);
const script = (user, text) => inLinux(user, ["bash", "-c", `set -eo pipefail; ${text}`]);

async function download({ name, url, sha256 }, dir) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: HTTP ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${url}: not the file expected`);
  writeFileSync(join(dir, name), bytes);
}

const KERNEL = ["-d", LINUX, "-u", "studio", "--cd", "/", "--", "node", "/opt/studio/kernel/dist/daemon.js", "--host-pipe", "--auth-provider", "api-key"];

/** The files in Linux that hold `text`, which goes in through stdin and not as an argument. 1 is grep's "not found". */
const onLinuxDisk = (text) => inLinux("root", ["grep", "-rlF", "-f", "-", "/home/studio", "/tmp", "/var"], { input: `${text}\n`, fine: [0, 1] });

async function check() {
  const keys = new Map();
  const dir = mkdtempSync(join(tmpdir(), "studio-check-"));
  const seen = `/mnt/${dir[0].toLowerCase()}${dir.slice(2).replaceAll("\\", "/")}`;
  await step("download Linux and Node", 120, () => Promise.all(FILES.map((file) => download(file, dir))));
  execFileSync("git", ["archive", "-o", join(dir, "source.tar"), "HEAD", "kernel", "scripts"]);

  await bringIn(LINUX, join(dir, "base.tar.gz"), dir);
  await step("copy the source in", 60, () =>
    script("root", `tar xzf '${seen}/node.tar.gz' -C /usr/local --strip-components=1; useradd -m studio; mkdir /opt/studio; tar xf '${seen}/source.tar' -C /opt/studio; chown -R studio /opt/studio`),
  );
  // `--ignore-scripts`: better-sqlite3 brings its Linux build with it, and compiling it would need a compiler.
  await step("build the kernel in Linux", 180, () => script("studio", "cd /opt/studio/kernel; npm ci --ignore-scripts --no-audit --no-fund; npm run build"));

  for (const start of ["first start", "second start"]) {
    const before = keys.get(TOKEN);
    const kernel = startKernel("wsl.exe", KERNEL, keys);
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
endAll();
spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
process.exit(status);
