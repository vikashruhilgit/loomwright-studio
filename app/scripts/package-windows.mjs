#!/usr/bin/env node
// Makes the one file that installs Studio on Windows, for Intel and ARM (docs/architecture/windows-installer.md):
//
//   node scripts/package-windows.mjs <the folder with studio-linux-amd64.tar.gz, studio-linux-arm64.tar.gz and their .sha256> [--one-chip]
//
// A Linux file built with `--own-use` has the Claude tool inside. An installer made from it is only for its maker, so a CI
// machine, which uploads what it makes, refuses it. `--one-chip` makes the installer for the one chip whose file is there.
//
// It builds nothing else: run `npm run build` first. The file is not signed, and nothing is published.
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadArtifact } from "@electron/get";

const args = process.argv.slice(2);
const linux = args.find((arg) => !arg.startsWith("--"));
if (linux === undefined) {
  console.error("package-windows: say which folder has Studio's Linux");
  process.exit(1);
}
const app = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

// Each chip gets its own Linux. electron-builder only warns when the file is missing, so this fails first.
rmSync(join(app, "dist-linux"), { recursive: true, force: true });
const fileFor = (chip) => join(resolve(linux), `studio-linux-${chip}.tar.gz`);
const both = [["amd64", "x64"], ["arm64", "arm64"]];
const chips = args.includes("--one-chip") ? both.filter(([chip]) => existsSync(fileFor(chip))) : both;
if (args.includes("--one-chip") && chips.length !== 1) throw new Error(`--one-chip needs one Linux file in that folder, not ${chips.length}`);
let ownUse = false;
for (const [chip, arch] of chips) {
  const from = fileFor(chip);
  const wanted = readFileSync(`${from}.sha256`, "utf8").split(/\s/)[0];
  if ((await sha256(from)) !== wanted) throw new Error(`${basename(from)} is not the file its checksum was made for`);
  const inside = execFileSync("tar", ["-tzf", basename(from)], { cwd: resolve(linux), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (!inside.includes("opt/studio/kernel/")) throw new Error(`${basename(from)} is not Studio's Linux`);
  if (/claude-agent-sdk-|usr\/local\/bin\/claude/.test(inside)) ownUse = true;
  const to = join(app, "dist-linux", arch);
  mkdirSync(to, { recursive: true });
  copyFileSync(from, join(to, "studio-linux.tar.gz"));
  // What an update checks before it brings in the kernel (app/electron/update/linux.ts).
  const build = execFileSync("tar", ["-xzOf", basename(from), "./opt/studio/build"], { cwd: resolve(linux), encoding: "utf8" }).trim();
  if (!/^[0-9a-f]{64}$/.test(build)) throw new Error(`${basename(from)} doesn't say which build it is`);
  writeFileSync(join(to, "studio-linux.json"), `${JSON.stringify({ sha256: wanted, build })}\n`);
}

if (ownUse && process.env.CI !== undefined) throw new Error("this Linux has the Claude tool inside, so its installer may not be made where it is uploaded");

// Electron's own files, by the checksums that came with the pinned `electron` package. electron-builder would take them
// by the list beside the download. Its own tools are pinned inside it.
const { version } = require("electron/package.json");
const checksums = require("electron/checksums.json");
const electron = join(app, "dist-linux", "electron");
mkdirSync(electron);
for (const [, arch] of chips) {
  const zip = await downloadArtifact({ version, platform: "win32", arch, artifactName: "electron", checksums });
  copyFileSync(zip, join(electron, `electron-v${version}-win32-${arch}.zip`));
}

const release = join(app, "release");
rmSync(release, { recursive: true, force: true });
const builder = join(app, "node_modules", "electron-builder", "cli.js");
const child = spawn(process.execPath, [builder, "--win", "nsis", ...chips.map(([, arch]) => `--${arch}`), "--publish", "never", `-c.electronDist=${electron}`, ...(ownUse ? ["-c.nsis.artifactName=Loomwright-Studio-Setup-own-use.${ext}"] : [])], { cwd: app, stdio: ["ignore", "pipe", "pipe"] });
let said = "";
for (const stream of [child.stdout, child.stderr]) {
  stream.on("data", (part) => {
    said += part;
    process.stdout.write(part);
  });
}
const status = await new Promise((done) => child.once("close", done));
if (status !== 0) throw new Error(`electron-builder ended with ${status}`);
if (said.includes("without an integrity checksum")) throw new Error("electron-builder downloaded something without a checksum");

const setup = readdirSync(release).filter((name) => name.endsWith(".exe"));
if (setup.length !== 1) throw new Error(`there should be one installer, not ${setup.length}: ${setup.join(", ")}`);
const file = join(release, setup[0]);
const sum = await sha256(file);
writeFileSync(`${file}.sha256`, `${sum}  ${setup[0]}\n`);
console.log(`${file}\n${Math.round(statSync(file).size / 1e6)} MB, sha256 ${sum}, not signed${ownUse ? "\nOWN USE: has the Claude tool inside. Don't pass this file on." : ""}`);
