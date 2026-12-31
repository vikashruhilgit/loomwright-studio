#!/usr/bin/env node
// Reads the built Studio app and fails if a door that D244 shut is open again. `npm run package` ends with it, and CI's
// `macos` job runs it on a build of its own.
//
//   node scripts/check-package.mjs [<path to the .app>] [--start]
//
// - Electron's switches: the three that let another program run code as Studio are off, and the two that make it load
//   only its own unchanged archive are on.
// - The signature is whole, and every program inside has the hardened runtime and exactly the rights listed here.
// - `--start` (CI only, because it opens the app) also starts it: plainly, and with an option it has to refuse.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const given = args.find((arg) => !arg.startsWith("--"));
const asked = given ?? fileURLToPath(new URL("../release/mac-arm64/Loomwright Studio.app", import.meta.url));
if (!existsSync(asked)) {
  console.error(`check-package: there is no app at ${asked}`);
  process.exit(1);
}
const app = realpathSync(asked);
const main = join("Contents", "MacOS", basename(app, ".app"));
const listener = join("Contents", "Resources", "listener", "wright-listener");
const wallet = join("Contents", "Resources", "wallet", "wright-wallet");
const problems = [];

// Electron's fuse wire: this mark, a version byte, a length byte, then one character for each switch.
const MARK = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const OFF = { 0: "RunAsNode", 2: "EnableNodeOptionsEnvironmentVariable", 3: "EnableNodeCliInspectArguments" };
const ON = { 4: "EnableEmbeddedAsarIntegrityValidation", 5: "OnlyLoadAppFromAsar" };
const framework = readFileSync(join(app, "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework"));
const at = framework.indexOf(MARK);
if (at === -1 || framework[at + MARK.length] !== 1) problems.push("Electron's switches can't be read: did its format change?");
else {
  const wire = framework.subarray(at + MARK.length + 2, at + MARK.length + 2 + framework[at + MARK.length + 1]).toString("latin1");
  for (const [index, name] of Object.entries(OFF)) if (wire[index] !== "0") problems.push(`${name} is not off`);
  for (const [index, name] of Object.entries(ON)) if (wire[index] !== "1") problems.push(`${name} is not on`);
}

if (spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" }).status !== 0) problems.push("the signature is not whole");

const JIT = "com.apple.security.cs.allow-jit";
const LIBRARIES = "com.apple.security.cs.disable-library-validation";
const MICROPHONE = "com.apple.security.device.audio-input";
/** What a program inside may have. One in `Contents/Frameworks` that nobody listed gets what Electron's helpers have; anywhere else it doesn't belong. */
const RIGHTS = { [main]: [JIT, LIBRARIES, MICROPHONE], [listener]: [MICROPHONE], [wallet]: [] };

/** A Mach-O program (not a library), for one kind of processor, as Studio is built. */
function isProgram(file) {
  const head = Buffer.alloc(16);
  const fd = openSync(file, "r");
  readSync(fd, head, 0, 16, 0);
  closeSync(fd);
  return head.readUInt32LE(0) === 0xfeedfacf && head.readUInt32LE(12) === 2;
}
// A framework reaches the same file through links too: each counts once.
const files = readdirSync(app, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
const programs = [...new Set(files.map((entry) => realpathSync(join(entry.parentPath, entry.name))))].filter(isProgram);
for (const file of programs) {
  const name = relative(app, file);
  if (RIGHTS[name] === undefined && !name.startsWith(join("Contents", "Frameworks"))) problems.push(`${name} doesn't belong in the app`);
  const about = spawnSync("/usr/bin/codesign", ["-dv", file], { encoding: "utf8" }).stderr;
  if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(about)) problems.push(`${name} has no hardened runtime`);
  const xml = execFileSync("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const has = [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]).sort();
  const wanted = [...(RIGHTS[name] ?? [JIT, LIBRARIES])].sort();
  if (has.join() !== wanted.join()) problems.push(`${name} has the rights [${has}] and should have [${wanted}]`);
}
if (!programs.some((file) => relative(app, file) === main)) problems.push("Studio's own program was not found");
// It is loaded into Studio itself, so it is exactly the file that was built, and signed.
const window = join(app, "Contents", "Resources", "floating-window", "floating-window.node");
if (!existsSync(window)) problems.push("the part for the window above other apps was not found");
else if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(spawnSync("/usr/bin/codesign", ["-dv", window], { encoding: "utf8" }).stderr)) problems.push("the part for the window above other apps has no hardened runtime");
// The tests' stand-in answers the same calls and asks nobody.
const locked = existsSync(join(app, wallet)) ? readFileSync(join(app, wallet)) : undefined;
if (locked === undefined) problems.push("the wallet's helper was not found");
else if (!locked.includes("LocalAuthentication.framework/")) problems.push("the wallet's helper can't ask for a finger: it is not the real one");

/** Starts the app, waits for `line` in what it writes and ends it. Answers whether the line came, and whether a port was open then. */
async function start(options, line, env = {}) {
  const child = spawn(join(app, main), options, { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...env } });
  let said = "";
  const came = await new Promise((done) => {
    const limit = setTimeout(() => done(false), 60_000);
    const end = (answer) => (clearTimeout(limit), done(answer));
    child.stderr.setEncoding("utf8").on("data", (text) => (said += text).includes(line) && end(true));
    child.on("close", () => end(said.includes(line)));
  });
  await new Promise((done) => setTimeout(done, 3000));
  const open = spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(child.pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout !== "";
  child.kill("SIGKILL");
  return { came, open, said };
}
if (args.includes("--start")) {
  if (!process.env.CI) throw new Error("--start opens the app, so it runs in CI only");
  const keys = join(mkdtempSync(join(tmpdir(), "check-package-")), "keys");
  const plain = await start([], "not_installed", { SSLKEYLOGFILE: keys });
  if (!plain.came) problems.push(`the app didn't start: ${plain.said.slice(-500)}`);
  if (plain.open) problems.push("the app has a port open");
  if (existsSync(keys)) problems.push("the app writes the keys of its connections to a file");
  const refused = await start(["--remote-debugging-port=0"], "takes no start options");
  if (!refused.came) problems.push(`a debug start option was not refused: ${refused.said.slice(-500)}`);
  if (refused.open) problems.push("a debug start option opened a port");
}

for (const problem of problems) console.error(`check-package: ${problem}`);
if (problems.length > 0) process.exit(1);
console.log(`check-package: ok (${programs.length} programs${args.includes("--start") ? ", started" : ""})`);
