#!/usr/bin/env node
// Opens a finished DMG and fails if anything in it is not as it should be (docs/architecture/mac-dmg.md):
//
//   node scripts/check-mac-dmg.mjs <file.dmg> [--built-in <folder>]
//
// - On the disk: the app, a link to Applications and "Read me first", and nothing else.
// - The app passes `check-package.mjs`, so D244's locks hold for the one that is handed over.
// - The archive with the background part is the one its checksum was made for. Its Node is the pinned one, signed by its
//   makers, and every program in it is for Apple's chips.
// - Nothing of the Mac it was made on: no key, no data, no name of a folder (`--built-in`, and the home folder).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { ABOUT, ARCHIVE, NODE, filesIn, privateIn, processorOf, sha256 } from "./mac-dmg/inside.mjs";

const [dmg, flag, builtIn] = process.argv.slice(2);
if (dmg === undefined || (flag !== undefined && (flag !== "--built-in" || builtIn === undefined))) {
  console.error("check-mac-dmg: say which DMG");
  process.exit(1);
}
const problems = [];
const work = mkdtempSync(join(tmpdir(), "check-dmg-"));
const disk = join(work, "disk");
const inside = join(work, "kernel");
mkdirSync(disk);
mkdirSync(inside);
// As written and as macOS resolves it: /tmp is a link.
const places = [...new Set([homedir(), ...(builtIn === undefined ? [] : [builtIn])].flatMap((place) => [place, realpathSync(place)]))];

const look = (dir, prefix) => {
  for (const path of filesIn(dir)) {
    const file = join(dir, path);
    const about = lstatSync(file);
    const bytes = about.isSymbolicLink() ? Buffer.from(readlinkSync(file)) : about.isFile() ? readFileSync(file) : Buffer.alloc(0);
    problems.push(...privateIn(`${prefix}${path}`, bytes, places));
    if (about.isFile() && processorOf(bytes) === "other") problems.push(`${prefix}${path} is for another processor`);
  }
};

execFileSync("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-readonly", "-mountpoint", disk, dmg], { stdio: ["ignore", "inherit", "inherit"] });
try {
  const there = readdirSync(disk).filter((name) => !name.startsWith(".")).sort();
  const wanted = ["Applications", "Loomwright Studio.app", "Read me first.txt"];
  if (there.join() !== wanted.join()) problems.push(`on the disk is [${there}] and should be [${wanted}]`);
  const app = join(disk, "Loomwright Studio.app");
  if (spawnSync(process.execPath, [fileURLToPath(new URL("check-package.mjs", import.meta.url)), app], { stdio: "inherit" }).status !== 0) problems.push("the app in the DMG didn't pass check-package");
  look(disk, "");

  const resources = join(app, "Contents", "Resources", "kernel");
  if (readdirSync(resources).sort().join() !== [ABOUT, ARCHIVE].sort().join()) problems.push(`beside the archive is something else: ${readdirSync(resources)}`);
  const about = JSON.parse(readFileSync(join(resources, ABOUT), "utf8"));
  const packed = readFileSync(join(resources, ARCHIVE));
  if (sha256(packed) !== about.sha256) problems.push("the archive is not the one its checksum was made for");
  // The names and owners that tar keeps beside the files, too.
  problems.push(...privateIn(ARCHIVE, gunzipSync(packed), places));
  execFileSync("/usr/bin/tar", ["-xzf", join(resources, ARCHIVE), "-C", inside]);
} finally {
  spawnSync("/usr/bin/hdiutil", ["detach", "-quiet", "-force", disk], { stdio: "inherit" });
}

const writable = execFileSync("/usr/bin/find", [inside, "-type", "f", "-perm", "+022"], { encoding: "utf8" }).split("\n").filter(Boolean);
if (writable.length > 0) problems.push(`${writable.length} files in the archive can be written by others`);
const top = readdirSync(inside).sort();
if (top.join() !== "dist,node_modules,package-lock.json,package.json,runtime") problems.push(`in the archive is [${top}]`);
const node = join(inside, "runtime", "node");
const signed = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=2", node], { encoding: "utf8" }).stderr;
if (spawnSync("/usr/bin/codesign", ["--verify", "--strict", node]).status !== 0 || !signed.includes("TeamIdentifier=HX7739G8FX")) problems.push("Node is not signed by its makers");
if (execFileSync(node, ["--version"], { encoding: "utf8" }).trim() !== `v${NODE.version}`) problems.push(`Node is not ${NODE.version}`);
const claude = join(inside, "node_modules", "@anthropic-ai", "claude-agent-sdk-darwin-arm64", "claude");
if (!existsSync(claude)) problems.push("Claude's tool is not in the archive, so no session could start");
// The part that a Mac without developer tools can't make for itself.
if (spawnSync(node, ["-e", "new (require('better-sqlite3'))(':memory:').close()"], { cwd: inside, stdio: "inherit" }).status !== 0) problems.push("the database part doesn't load");
look(inside, "kernel/");
const said = spawnSync(node, [join(inside, "dist", "daemon.js"), "--version"], { encoding: "utf8" }).stdout.trim();
console.log(`background part ${said}`);
rmSync(work, { recursive: true, force: true });

for (const problem of problems) console.error(`check-mac-dmg: ${problem}`);
if (problems.length > 0) process.exit(1);
console.log("check-mac-dmg: ok");
