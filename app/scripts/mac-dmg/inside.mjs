// What `package-mac-dmg.mjs` and `check-mac-dmg.mjs` both need to know about the files that go into the DMG.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export const NODE = JSON.parse(readFileSync(new URL("node.json", import.meta.url), "utf8"));
/** In the app's Resources. The first start checks the archive by the checksum beside it (app/electron/setup/mac.ts). */
export const ARCHIVE = "studio-kernel.tar.gz";
export const ABOUT = "studio-kernel.json";

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Every file and link under `dir`, by its path from there with `/`, in a fixed order. A link is one entry and never gone
 * into: the disk has one to the Mac's own Applications folder. `readdirSync`'s `recursive` does go into links.
 */
export function filesIn(dir) {
  const under = (from) =>
    readdirSync(join(dir, from), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? under(`${from}${entry.name}/`) : [`${from}${entry.name}`]));
  return under("").sort();
}

/** One name for all that is in `dir`: paths, rights and contents. The same code gives the same name. */
export function buildName(dir) {
  const hash = createHash("sha256");
  for (const path of filesIn(dir)) {
    const about = lstatSync(join(dir, path));
    hash.update(`${path} ${(about.mode & 0o777).toString(8)} ${about.isSymbolicLink() ? `-> ${readlinkSync(join(dir, path))}` : sha256(readFileSync(join(dir, path)))}\n`);
  }
  return hash.digest("hex");
}

/** The processor a Mach-O file is for: "arm64", "other", or undefined for any other kind of file. */
export function processorOf(bytes) {
  if (bytes.length < 8) return undefined;
  const magic = bytes.readUInt32LE(0);
  if (magic === 0xfeedfacf) return bytes.readUInt32LE(4) === 0x0100000c ? "arm64" : "other";
  // A file for several processors at once, or for an old one. Java's class files begin the same, and have a big number next.
  if (magic === 0xbebafeca || magic === 0xbfbafeca) return bytes.readUInt32BE(4) < 32 ? "other" : undefined;
  return magic === 0xfeedface ? "other" : undefined;
}

/** Whole keys, as the services give them out. Code that only names their beginnings isn't one. */
const KEYS = [
  ["a Claude key", /sk-ant-[a-z]{3}\d\d-[A-Za-z0-9_-]{80,}/],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36}\b/],
  ["a GitHub token", /\bgithub_pat_[A-Za-z0-9_]{60,}/],
  ["a Slack token", /\bxox[abeprs]-\d{8,}-[A-Za-z0-9-]{20,}/],
];
const PIECE = 8 * 1024 * 1024;
const LONGEST_KEY = 1024;
/** Files that hold an owner's data or settings wherever they are. `build-config.json` names the owner's Slack app. */
const NAMES = /(^|\/)(studio\.db(-wal|-shm|-journal)?|studio\.lock(\.pid)?|api\.json|build-config\.json|\.npmrc|\.netrc|\.env(\.[^/]*)?)$/;

/**
 * What of its maker is in a file: one line for each find. `places` are this Mac's own folders (the home folder and where
 * it was built). The find itself is never in the line.
 */
export function privateIn(path, bytes, places) {
  const found = [];
  if (NAMES.test(path)) found.push(`${path} doesn't belong in a build`);
  if (places.some((place) => bytes.includes(place))) found.push(`${path} names a folder of the Mac it was built on`);
  const keys = new Set();
  // In pieces, because some files are bigger than the longest text there can be. Each goes on a little into the next one.
  for (let at = 0; at < bytes.length; at += PIECE) {
    const text = bytes.toString("latin1", at, Math.min(bytes.length, at + PIECE + LONGEST_KEY));
    for (const [what, shape] of KEYS) if (shape.test(text)) keys.add(what);
  }
  return [...found, ...[...keys].map((what) => `${path} has what looks like ${what} in it`)];
}
