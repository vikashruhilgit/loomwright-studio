// What Studio's Linux is made of, and how each part is fetched: only from the place and with the checksum written here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const PARTS = JSON.parse(readFileSync(new URL("parts.json", import.meta.url), "utf8"));
/** This computer's chip, by Ubuntu's name and by Node's. A build is always for the chip it runs on. */
export const CHIP = { x64: "amd64", arm64: "arm64" }[process.arch];
const NODE_CHIP = process.arch;

export const SNAPSHOT = `https://snapshot.ubuntu.com/ubuntu/${PARTS.ubuntu.day}`;
const at = (from, path) => `${from}/${path.split("/").map((part) => encodeURIComponent(part)).join("/")}`;
/** The address of a file in Ubuntu's archive as it was that day. */
export const archive = (path) => at(SNAPSHOT, path);
/** Ubuntu's archive of today. It has a file only until a newer version replaces it. */
const TODAY = CHIP === "arm64" ? "https://ports.ubuntu.com/ubuntu-ports" : "https://archive.ubuntu.com/ubuntu";
/** Where to get that file: today's archive is for when the other server doesn't answer. */
export const archivePlaces = (path) => [archive(path), at(TODAY, path)];

export function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024, ...options });
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Tries of one file, taking its places in turn. With the waits, that is over five minutes for one place and over two for two. */
const TRIES = 12;
/** Downloads a file into `dir` from the first of `places` that gives it, and answers its path. Any other content than `sum` stops the build. */
export async function download(places, sum, dir, wait = (attempt) => sleep(attempt * 5000)) {
  let bytes;
  const failed = [];
  for (let attempt = 1; bytes === undefined; attempt++) {
    const url = places[(attempt - 1) % places.length];
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      bytes = Buffer.from(await answer.arrayBuffer());
    } catch (err) {
      failed.push(`${url}: ${err.message}`);
      if (attempt === TRIES) throw new Error(failed.slice(-places.length).join("\n"));
      // The next place is asked at once, and only after all of them there is a wait.
      if (attempt % places.length === 0) await wait(attempt);
    }
  }
  if (sha256(bytes) !== sum) throw new Error(`${places.join(" or ")}: not the file expected`);
  const path = join(dir, decodeURIComponent(basename(new URL(places[0]).pathname)));
  writeFileSync(path, bytes);
  return path;
}

export function fetchPart(name, dir) {
  const part = PARTS[name];
  return download([part.from.replace("{chip}", CHIP).replace("{node}", NODE_CHIP)], part[CHIP], dir);
}
