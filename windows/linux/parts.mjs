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
/** The address of a file in Ubuntu's archive as it was that day. */
export const archive = (path) => `${SNAPSHOT}/${path.split("/").map((part) => encodeURIComponent(part)).join("/")}`;

export function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024, ...options });
}

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Downloads `url` into `dir` and gives its path. Any other content than `sum` stops the build. */
export async function download(url, sum, dir) {
  let bytes;
  for (let attempt = 1; bytes === undefined; attempt++) {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      bytes = Buffer.from(await answer.arrayBuffer());
    } catch (err) {
      if (attempt === 4) throw new Error(`${url}: ${err.message}`);
      await sleep(attempt * 3000);
    }
  }
  if (sha256(bytes) !== sum) throw new Error(`${url}: not the file expected`);
  const path = join(dir, decodeURIComponent(basename(new URL(url).pathname)));
  writeFileSync(path, bytes);
  return path;
}

export function fetchPart(name, dir) {
  const part = PARTS[name];
  return download(part.from.replace("{chip}", CHIP).replace("{node}", NODE_CHIP), part[CHIP], dir);
}
