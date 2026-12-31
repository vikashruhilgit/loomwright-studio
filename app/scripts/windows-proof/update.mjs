// Runs on Windows, on a CI machine only: the packaged app changes the kernel in the real Linux for the one that came with
// it (docs/architecture/windows-updates.md), with a made-up project and made-up keys.
//
//   node app/scripts/windows-proof/update.mjs <the packaged app's .exe> <studio-linux-….tar.gz>
//
// The kernel in use is this same build under an older name, because no earlier build is kept anywhere. The one that
// doesn't start is made here. No real key and no model.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { bringIn, endAll, expect, step } from "../../../windows/linux/proof.mjs";
import { LINUX, LOG, endHard, hasKey, inLinux, keeper, kernelNow, running, saveKey, studios, until, whatRuns } from "./studio.mjs";

if (process.platform !== "win32" || process.env.CI === undefined) {
  console.error("This brings a Linux into the computer and changes it, so it runs only on a Windows CI machine.");
  process.exit(1);
}

const [exe, linuxFile] = process.argv.slice(2).map((path) => resolve(path));
const resources = join(dirname(exe), "resources");
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const OLDER = "a".repeat(64);
const BROKEN = "c".repeat(64);

/** Puts a kernel beside the app, as an installer does. */
function comesWith(file, build, sum = sha256(file)) {
  copyFileSync(file, join(resources, "studio-linux.tar.gz"));
  writeFileSync(join(resources, "studio-linux.json"), JSON.stringify({ sha256: sum, build }));
}

const asRoot = (script) => inLinux(["/bin/bash", "-s"], { input: `set -e\n${script}\n` });
const asStudio = (script) => inLinux(["/opt/studio/closed", "studio", "bash", "-c", script]);
// Projects are the sessions' own (D259).
const asWork = (script) => inLinux(["/opt/studio/closed", "studio-work", "bash", "-c", script]);
/** The kernel's only way to start a session: root's, for the kernel alone, and it still becomes the sessions' user. */
const starter = async () => [await inLinux(["stat", "-c", "%u:%g %a", "/opt/studio/as-work"]), await inLinux(["/opt/studio/views", "bash", "-c", "cd /home/studio-work && /opt/studio/as-work id -un"])].join();
const STARTER = "0:1000 4750,studio-work";
const buildIn = () => inLinux(["cat", "/opt/studio/build"]);
const rename = (build) => asRoot(`echo ${build} > /opt/studio/build`);
const sql = (text) => asStudio(`node -e 'const db = require("/opt/studio/kernel/node_modules/better-sqlite3")(process.env.HOME + "/.loomwright-studio/studio.db"); const q = db.prepare(process.argv[1]); console.log(q.reader ? JSON.stringify(q.get()) : q.run().changes)' "${text}"`);
const newest = async () => JSON.parse(await sql("SELECT max(version) AS v FROM schema_migrations")).v;
/** Every file of the owner's projects, changed ones and git's own too. */
const projects = () => asWork("cd ~/projects && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum");
const left = () => inLinux(["bash", "-c", "ls -d /opt/studio-update /opt/studio.old /home/studio/.loomwright-studio/before-update 2>/dev/null || true"]);

const updating = async (state) => {
  const now = await keeper("update");
  return now?.state === state && now;
};
/** Ends the keeper, as an installer does, and starts it again as Studio does. */
async function again() {
  studios().keeper.forEach(endHard);
  await step("the kernel stops with its keeper", 60, () => until(async () => (await kernelNow()) === ""));
  spawn(exe, ["keeper"], { stdio: "ignore", detached: true }).unref();
}

/** A kernel that changes the database in a way an older one can't read, and then ends. */
async function brokenKernel() {
  await asRoot(`
    rm -rf /tmp/b; mkdir -p /tmp/b/opt; cd /tmp/b/opt
    cp -a /opt/studio studio; rm -rf studio/kernel/node_modules; echo ${BROKEN} > studio/build
    cat > studio/kernel/dist/daemon.js <<'END'
import { createRequire } from "node:module";
const Database = createRequire("/opt/studio.old/kernel/package.json")("better-sqlite3");
const db = new Database(process.env.HOME + "/.loomwright-studio/studio.db");
db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (9999, 'made up', '')").run();
console.error("made up: the broken kernel changed the database");
process.exit(1);
END`);
  const file = join(tmpdir(), "broken.tar.gz");
  const out = openSync(file, "w");
  const { status } = spawnSync("wsl.exe", ["-d", LINUX, "-u", "root", "--cd", "/", "--exec", "tar", "-C", "/tmp/b", "-cz", "./opt/studio"], { stdio: ["ignore", out, "inherit"] });
  closeSync(out);
  expect("a kernel that doesn't start is made", status, 0);
  return file;
}

async function check() {
  const build = execFileSync("tar", ["-xzOf", basename(linuxFile), "./opt/studio/build"], { cwd: dirname(linuxFile), encoding: "utf8" }).trim();
  comesWith(linuxFile, build);
  await bringIn(LINUX, linuxFile, mkdtempSync(join(tmpdir(), "studio-update-")));
  expect("the build in Linux is the one that came with it", await buildIn(), build);
  await asWork(`set -e; mkdir -p ~/projects/shop; cd ~/projects/shop; git init -q -b main; echo a > a; git add a
    git -c user.name=t -c user.email=t@example.invalid commit -qm a; echo changed > a`);
  const before = await projects();

  spawn(exe, ["keeper"], { stdio: "ignore", detached: true }).unref();
  const first = await step("the kernel runs", 120, () => running());
  expect("a key is saved", await saveKey(first), true);
  expect("the same kernel is not offered", (await keeper("update")).state, "none");

  // A file that isn't the one that was made.
  await rename(OLDER);
  comesWith(linuxFile, build, "0".repeat(64));
  await again();
  const old = await step("the kernel runs", 120, () => running(first.kernel));
  await step("another kernel is offered", 30, () => until(() => updating("offered")));
  await keeper("update start");
  expect("a file with a wrong checksum is refused", (await step("it is refused", 60, () => until(async () => (await updating("offered")).failed))), "damaged");
  expect("nothing was installed", [await buildIn(), await left()].join(), `${OLDER},`);
  expect("the same kernel runs", await kernelNow(), old.kernel);

  // Something still runs. No model here, so the session is only a line in the kernel's own list.
  comesWith(linuxFile, build);
  await again();
  const busy = await step("the kernel runs", 120, () => running(old.kernel));
  await step("another kernel is offered", 30, () => until(() => updating("offered")));
  await sql("INSERT INTO sessions (agent, status, model, started_at, created_at, updated_at) VALUES ('made-up', 'running', 'm', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  await keeper("update start");
  expect("it waits for the session", (await step("copied", 150, () => until(() => updating("waiting")))).running !== 0, true);
  await sleep(10_000);
  expect("it still waits for one", (await keeper("update")).running, 1);
  expect("and stopped nothing", await kernelNow(), busy.kernel);
  await sql("UPDATE sessions SET status = 'completed' WHERE agent = 'made-up'");
  const fresh = await step("then the new kernel runs", 150, () => until(async () => (await updating("none")) && running(busy.kernel)));
  expect("it is the one that came with Studio", await buildIn(), build);
  expect("and it can start sessions", await starter(), STARTER);
  expect("with the same saved keys", [fresh.token === first.token, await hasKey(fresh)].join(), "true,true");
  expect("the projects are as they were", await projects(), before);
  await step("nothing is left of the old one", 30, () => until(async () => (await left()) === ""));

  // A kernel that doesn't start, after it changed the database.
  const version = await newest();
  comesWith(await brokenKernel(), BROKEN);
  await again();
  const good = await step("the kernel runs", 120, () => running(fresh.kernel));
  await step("another kernel is offered", 30, () => until(() => updating("offered")));
  await keeper("update start");
  expect("the new kernel doesn't start, and the owner is told", (await step("it goes back", 150, () => until(async () => (await updating("offered")).failed))), "no_start");
  const back = await step("the old kernel answers again", 120, () => running(good.kernel));
  expect("the broken one did run", readFileSync(LOG, "utf8").includes("the broken kernel changed the database"), true);
  expect("the old kernel is back, with its database", [await buildIn(), await newest()].join(), [build, version].join());
  expect("and it can start sessions", await starter(), STARTER);
  expect("with the same saved keys", [back.token === first.token, await hasKey(back)].join(), "true,true");
  expect("the projects are as they were", await projects(), before);

  // Cut off in the middle: the keeper is ended while the kernel is being changed.
  await rename(OLDER);
  comesWith(linuxFile, build);
  await again();
  await step("the kernel runs", 120, () => running(back.kernel));
  await step("another kernel is offered", 30, () => until(() => updating("offered")));
  await keeper("update start");
  await step("it is being changed", 150, () => until(() => updating("changing"), 50));
  await again();
  await step("the kernel runs again", 150, () => running());
  const cut = await step("the owner is told", 30, () => until(async () => (await updating("offered")).failed));
  expect("that it was cut off", cut, "interrupted");
  expect("the old kernel is back", await buildIn(), OLDER);

  // A kernel that speaks another version of the pipe. It never runs, so there is nothing to wait for.
  await asRoot(`sed -i 's/HOST_PIPE_VERSION = 1/HOST_PIPE_VERSION = 2/' /opt/studio/kernel/dist/host/pipe.js; grep -q 'HOST_PIPE_VERSION = 2' /opt/studio/kernel/dist/host/pipe.js`);
  await again();
  await step("the owner is told that the two don't fit", 60, () => until(async () => (await updating("offered")).fits === false));
  await keeper("update start");
  await step("the one that came with Studio runs", 150, () => until(async () => (await updating("none")) && running()));
  expect("it is the right build", await buildIn(), build);
  expect("the projects are as they were", await projects(), before);
}

let status = 0;
try {
  await check();
} catch (err) {
  status = 1;
  console.error(`FAILED: ${err.message}`);
  console.error(whatRuns());
  console.error(`the update: ${JSON.stringify(await keeper("update"))}`);
}
console.log(`the kernel's log:\n${existsSync(LOG) ? readFileSync(LOG, "utf8").slice(-8000) : "none"}`);
await sleep(500);
spawnSync("taskkill.exe", ["/F", "/T", "/IM", "Loomwright Studio.exe"], { stdio: "ignore", timeout: 20_000 });
endAll();
spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
process.exit(status);
