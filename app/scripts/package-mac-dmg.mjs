#!/usr/bin/env node
// Makes the DMG that installs Studio on a Mac with an Apple chip (docs/architecture/mac-dmg.md):
//
//   node scripts/package-mac-dmg.mjs --node <the Node archive> --version <version> --commit <commit> --out <file.dmg>
//
// `scripts/make-mac-dmg.sh` runs it in a fresh copy of the code, with the same Node that goes into the DMG. It changes
// `kernel/node_modules` beside it, so it refuses to run in a checkout. Claude's tool is inside: the file is for its
// maker's own Macs (D276). Nothing is published.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ABOUT, ARCHIVE, NODE, buildName, sha256 } from "./mac-dmg/inside.mjs";

// One line, so that what the failed step itself said is still in the last lines the owner is shown.
process.on("uncaughtException", (err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

const { values: options } = parseArgs({ options: { node: { type: "string" }, version: { type: "string" }, commit: { type: "string" }, out: { type: "string" } } });
for (const name of ["node", "version", "commit", "out"]) if (options[name] === undefined) throw new Error(`package-mac-dmg: --${name} is missing`);
const { version, commit } = options;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("package-mac-dmg: --version needs three numbers");
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("package-mac-dmg: --commit needs the whole commit");

const app = fileURLToPath(new URL("..", import.meta.url));
const kernel = join(app, "..", "kernel");
if (existsSync(join(app, "..", ".git"))) throw new Error("package-mac-dmg: this is a checkout. Run scripts/make-mac-dmg.sh, which works in a copy");
const require = createRequire(import.meta.url);
const say = (what) => console.log(`\n== ${what}`);
const run = (command, args, more = {}) => execFileSync(command, args, { stdio: ["ignore", "inherit", "inherit"], ...more });
const npm = (cwd, ...args) => run("npm", args, { cwd });

const work = mkdtempSync(join(app, "..", "dmg-"));
const resources = join(work, "resources");
mkdirSync(resources);

say("Studio's window");
npm(app, "ci", "--no-audit", "--no-fund");
run("npx", ["--no-install", "vite", "build"], { cwd: app });
run(process.execPath, ["scripts/build-electron.mjs"], { cwd: app });
// Strict: an installer that quietly lacks a part is worse than none.
for (const part of ["listener", "wallet", "floating-window"]) run(process.execPath, [`scripts/build-${part}.mjs`, "--strict"], { cwd: app });

say("Studio's background part");
// `--ignore-scripts`: better-sqlite3 brings its Mac build with it.
npm(kernel, "ci", "--ignore-scripts", "--no-audit", "--no-fund");
npm(kernel, "run", "build");
rmSync(join(kernel, "node_modules"), { recursive: true });
npm(kernel, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund");
const stage = join(work, "kernel");
mkdirSync(join(stage, "runtime"), { recursive: true });
for (const part of ["dist", "node_modules", "package.json", "package-lock.json"]) renameSync(join(kernel, part), join(stage, part));
// What npm and the compiler leave for themselves.
rmSync(join(stage, "node_modules", ".package-lock.json"), { force: true });
rmSync(join(stage, "node_modules", ".bin"), { recursive: true, force: true });
const sqlite = join(stage, "node_modules", "better-sqlite3");
for (const part of ["src", "deps", "build"]) rmSync(join(sqlite, part), { recursive: true, force: true });
for (const name of readdirSync(join(sqlite, "prebuilds"))) if (name !== "darwin-arm64.node") rmSync(join(sqlite, "prebuilds", name));

if (sha256(readFileSync(options.node)) !== NODE.sha256) throw new Error("package-mac-dmg: that is not the Node this build is made for");
const inNode = `node-v${NODE.version}-darwin-arm64`;
run("/usr/bin/tar", ["-xzf", resolve(options.node), "-C", work, `${inNode}/bin/node`, `${inNode}/LICENSE`]);
renameSync(join(work, inNode, "bin", "node"), join(stage, "runtime", "node"));
renameSync(join(work, inNode, "LICENSE"), join(stage, "runtime", "LICENSE"));
chmodSync(join(stage, "runtime", "node"), 0o755);

// The name goes into the version, so each build has its own folder on the Mac and the one before stays for going back.
const build = buildName(stage);
const about = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
writeFileSync(join(stage, "package.json"), `${JSON.stringify({ ...about, version: `${version}+${build.slice(0, 12)}` }, null, 2)}\n`);
// Without the maker's user name, which tar writes beside each file.
run("/usr/bin/tar", ["-czf", join(resources, ARCHIVE), "--uid", "0", "--gid", "0", "--uname", "", "--gname", "", "-C", stage, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
writeFileSync(join(resources, ABOUT), `${JSON.stringify({ sha256: sha256(readFileSync(join(resources, ARCHIVE))), build, version: `${version}+${build.slice(0, 12)}`, commit })}\n`);

say("The app");
// Electron by the checksums that came with the pinned package, as for Windows.
const { downloadArtifact } = await import("@electron/get");
const electron = require("electron/package.json").version;
const zips = join(work, "electron");
mkdirSync(zips);
copyFileSync(await downloadArtifact({ version: electron, platform: "darwin", arch: "arm64", artifactName: "electron", checksums: require("electron/checksums.json") }), join(zips, `electron-v${electron}-darwin-arm64.zip`));
const own = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).build;
const config = join(work, "builder.json");
writeFileSync(config, JSON.stringify({ ...own, extraMetadata: { version }, electronDist: zips, extraResources: [...own.extraResources, { from: resources, to: "kernel" }] }));
const packed = spawnSync(process.execPath, [join(app, "node_modules", "electron-builder", "cli.js"), "--mac", "dir", "--arm64", "--publish", "never", "--config", config], { cwd: app, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
process.stdout.write(`${packed.stdout}${packed.stderr}`);
if (packed.status !== 0) throw new Error(`electron-builder ended with ${packed.status}`);
if (`${packed.stdout}${packed.stderr}`.includes("without an integrity checksum")) throw new Error("electron-builder downloaded something without a checksum");

say("The DMG");
const disk = join(work, "disk");
mkdirSync(disk);
const name = `${own.productName}.app`;
renameSync(join(app, "release", "mac-arm64", name), join(disk, name));
symlinkSync("/Applications", join(disk, "Applications"));
copyFileSync(join(app, "scripts", "mac-dmg", "Read me first.txt"), join(disk, "Read me first.txt"));
const dmg = join(work, basename(options.out));
for (let tries = 3; ; tries--) {
  // macOS sometimes still holds the disk it has just written.
  const made = spawnSync("/usr/bin/hdiutil", ["create", "-quiet", "-volname", own.productName, "-srcfolder", disk, "-format", "UDZO", "-ov", dmg], { stdio: ["ignore", "inherit", "inherit"] });
  if (made.status === 0) break;
  if (tries === 1) throw new Error(`hdiutil ended with ${made.status}`);
}

say("The check");
run(process.execPath, ["scripts/check-mac-dmg.mjs", dmg, "--built-in", resolve(app, "..")], { cwd: app });
mkdirSync(dirname(resolve(options.out)), { recursive: true });
if (existsSync(options.out)) throw new Error(`package-mac-dmg: ${options.out} is already there`);
// Only a checked DMG gets its name. Through a copy beside it, because the work folder may be on another disk.
copyFileSync(dmg, `${options.out}.part`);
renameSync(`${options.out}.part`, options.out);
console.log(`${Math.round(statSync(options.out).size / 1e6)} MB`);
