// The pictures Frame made, for Studio's page (D340).
//
// A file is served only when all of this holds, checked again at each request:
//   - Frame listed it for that thing. The page names a picture by a key made here, never by a path.
//   - It is inside that thing's own folder under `~/Frame`, and no part of the way there is a link.
//   - It is an ordinary file with no second name on the disk, and not over the limit.
//   - Its first bytes say PNG, JPEG, WebP or GIF, whatever its name says.
//   - Where Frame gave a fingerprint, the bytes have it: what is on show is exactly what an approval names.
// It leaves as data in the answer, so the page's own rules stay as they are.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { pictureSize } from "../browser/page-parts.js";

export const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
/** A small file can hold a picture far too big to draw. */
const MAX_SIDE = 16_384;
const MAX_PIXELS = 80_000_000;
/** How many things' pictures are kept in mind. The oldest go first: opening a thing lists its pictures again. */
const MAX_SOURCES = 300;

export type PictureType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface ListedPicture {
  /** The folder under `~/Frame` it was listed in. */
  readonly dir: string;
  /** The folders in there that are the thing's own, as Frame names them: `frame-work/<name>`, or a film's (`filmFolders`). */
  readonly folders: readonly string[];
  /** The file as Frame gave it, from `dir`. */
  readonly file: string;
  /** What it was when it was listed: its fingerprint, or when its thing last changed. A new one makes a new key. */
  readonly mark: string;
  readonly sha: string | null;
}

/** Where Frame keeps a film's files: its plan, its shots and the finished film (D345). */
export const filmFolders = (name: string): readonly string[] => [`stories/${name}`, `out/${name}`, "assets"];

/** What Frame has listed since the kernel started, by key. */
export class PictureShelf {
  readonly #sources = new Map<string, ReadonlyMap<string, ListedPicture>>();

  /** Takes what one answer listed in place of what the same source listed before. Returns the keys, in order. */
  put(source: string, listed: readonly (ListedPicture | null)[]): readonly (string | null)[] {
    const keys = listed.map((p) => (p === null ? null : createHash("sha256").update(JSON.stringify([p.dir, p.file, p.mark])).digest("hex").slice(0, 32)));
    this.#sources.delete(source);
    this.#sources.set(source, new Map(listed.flatMap((p, i) => (p === null ? [] : [[keys[i] as string, p] as const]))));
    for (const oldest of this.#sources.keys()) {
      if (this.#sources.size <= MAX_SOURCES) break;
      this.#sources.delete(oldest);
    }
    return keys;
  }

  get(key: string): ListedPicture | undefined {
    for (const source of this.#sources.values()) {
      const found = source.get(key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}

/** What the bytes are, and how large the picture is, by its header. */
export function pictureOf(bytes: Buffer): { readonly type: PictureType; readonly width: number; readonly height: number } | undefined {
  for (const type of ["image/png", "image/jpeg"] as const) {
    const size = pictureSize(type, bytes);
    if (size !== undefined) return { type, ...size };
  }
  const text = (from: number, to: number): string => bytes.toString("latin1", from, to);
  if (bytes.length > 13 && (text(0, 6) === "GIF87a" || text(0, 6) === "GIF89a")) return { type: "image/gif", width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  if (bytes.length < 30 || text(0, 4) !== "RIFF" || text(8, 12) !== "WEBP") return undefined;
  const type = "image/webp";
  if (text(12, 16) === "VP8X") return { type, width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (text(12, 16) === "VP8 " && bytes.readUIntBE(23, 3) === 0x9d012a) return { type, width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (text(12, 16) === "VP8L" && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    return { type, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return undefined;
}

/** The way to a file inside the thing's own folder, or null: no step out of it, and nothing but plain names. */
function partsOf({ dir, folders, file }: ListedPicture): readonly string[] | null {
  const parts = file.split("/");
  const plain = parts.every((p) => p !== "" && p !== "." && p !== ".." && !/[\0\\]/.test(p));
  return plain && folders.some((folder) => file.startsWith(`${folder}/`)) ? [dir, ...parts] : null;
}

/** Opens the file Frame listed and hands it to `read`, or says why it isn't served. */
export async function readListed<T>(home: string, root: string, listed: ListedPicture, most: number, read: (handle: FileHandle, size: number) => Promise<T | string>): Promise<T | string> {
  const parts = partsOf(listed);
  if (parts === null) return "it is outside its own folder";
  try {
    let at = join(home, root);
    if (!(await lstat(at)).isDirectory()) return "a folder on the way to it is a link";
    for (const part of parts.slice(0, -1)) {
      at = join(at, part);
      if (!(await lstat(at)).isDirectory()) return "a folder on the way to it is a link";
    }
    const path = join(at, parts.at(-1) as string);
    const before = await lstat(path);
    if (!before.isFile() || before.nlink !== 1) return "it is a link, or not an ordinary file";
    if (before.size > most) return "it is too large to show";
    // Not followed if it became a link just now, and never waited for.
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const now = await handle.stat();
      // What was opened is what was looked at, and the whole way to it is still the plain one.
      if (!now.isFile() || now.ino !== before.ino || now.dev !== before.dev || now.size !== before.size) return "it changed just now";
      if ((await realpath(path)) !== join(await realpath(home), root, ...parts)) return "a folder on the way to it is a link";
      return await read(handle, now.size);
    } finally {
      await handle.close();
    }
  } catch {
    return "it isn't there";
  }
}

/** `length` bytes from `from`, or null when the file ends before that. */
export async function bytesAt(handle: FileHandle, from: number, length: number): Promise<Buffer | null> {
  const bytes = Buffer.alloc(length);
  for (let done = 0; done < length; ) {
    const { bytesRead } = await handle.read(bytes, done, length - done, from + done);
    if (bytesRead === 0) return null;
    done += bytesRead;
  }
  return bytes;
}

/** The picture's bytes, or why it isn't served. */
export function readPicture(home: string, root: string, listed: ListedPicture): Promise<{ readonly type: PictureType; readonly bytes: Buffer } | string> {
  return readListed(home, root, listed, MAX_PICTURE_BYTES, async (handle, size) => {
    const bytes = await bytesAt(handle, 0, size);
    if (bytes === null) return "it changed just now";
    const picture = pictureOf(bytes);
    if (picture === undefined) return "it isn't a picture Studio can show";
    if (picture.width < 1 || picture.height < 1 || Math.max(picture.width, picture.height) > MAX_SIDE || picture.width * picture.height > MAX_PIXELS) return "it is too large to show";
    if (listed.sha !== null && createHash("sha256").update(bytes).digest("hex") !== listed.sha) return "it isn't the file Frame listed any more";
    return { type: picture.type, bytes };
  });
}
