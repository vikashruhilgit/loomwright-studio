// The clips and films Frame made, for playing on Studio's page (D345).
//
//   GET /frame/clip/:key              {type, size}: it is there, and is the very file Frame listed. Or why it can't be played
//   GET /frame/clip/:key/part?from=   a piece of it from that byte on, as base64
//
// The second isn't in the app's contract: the window can't ask for it. Only the app's main process does, for the address the
// page plays from (`app/electron/frame-clips.ts`). Both are for the app alone.
//
// The rules are those of a picture (`./frame-pictures.ts`), but for two things. A fingerprint is a must, because Frame gives
// one for everything that plays. And a film is never sent whole, so a fingerprint of the whole says nothing of a piece: the
// file is read once from end to end and compared with Frame's, and the fingerprint of each block in it is kept. A piece
// leaves only if its block still has that one. So every byte that plays is one of the file an approval names, also when the
// file is changed while it plays.
import { createHash } from "node:crypto";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { FrameDesk } from "./frame-ask.js";
import { PictureShelf, bytesAt, readListed } from "./frame-pictures.js";
import type { ListedPicture } from "./frame-pictures.js";

/** Above a 25-minute episode as Frame writes it for YouTube, at about 1.5 GB. */
export const MAX_CLIP_BYTES = 4 * 1024 ** 3;
/** What is checked and sent at a time. */
export const BLOCK_BYTES = 2 * 1024 * 1024;
/** How many files' blocks are kept in mind. One that was forgotten is read again. */
const MAX_KNOWN = 50;

export type ClipType = "video/mp4" | "video/webm";
export interface FrameClip {
  readonly type: ClipType;
  readonly size: number;
}
interface Known extends FrameClip {
  readonly blocks: readonly string[];
}

/** The makers' own names for an MP4 or QuickTime film. A still picture or a song in the same kind of box has another. */
const FILM_BRANDS = /^(iso[m2-9]|mp4[12]|avc1|hvc1|dash|MSNV|M4V[ HP]|qt {2})$/;

/** What the first bytes say it is. */
export function clipTypeOf(head: Buffer): ClipType | undefined {
  if (head.length >= 12 && head.toString("latin1", 4, 8) === "ftyp" && FILM_BRANDS.test(head.toString("latin1", 8, 12))) return "video/mp4";
  // A Matroska file says in its first lines whether it is a WebM.
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3 && head.subarray(0, 64).includes("\x42\x82\x84webm", 0, "latin1")) return "video/webm";
  return undefined;
}

const shaOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export class ClipReader {
  readonly #desk: Pick<FrameDesk, "home" | "rootName">;
  readonly #known = new Map<string, Promise<Known | string>>();

  constructor(desk: Pick<FrameDesk, "home" | "rootName">) {
    this.#desk = desk;
  }

  /** Reads the whole file and compares it with Frame's fingerprint. */
  #read(listed: ListedPicture): Promise<Known | string> {
    return readListed(this.#desk.home, this.#desk.rootName, listed, MAX_CLIP_BYTES, async (handle, size) => {
      const whole = createHash("sha256");
      const blocks: string[] = [];
      let type: ClipType | undefined;
      for (let from = 0; from < size; from += BLOCK_BYTES) {
        const bytes = await bytesAt(handle, from, Math.min(BLOCK_BYTES, size - from));
        if (bytes === null) return "it changed just now";
        if (from === 0) type = clipTypeOf(bytes);
        if (type === undefined) break;
        whole.update(bytes);
        blocks.push(shaOf(bytes));
      }
      if (type === undefined) return "it isn't a clip Studio can play";
      return whole.digest("hex") === listed.sha ? { type, size, blocks } : "it isn't the file Frame listed any more";
    });
  }

  /** The file as it was when it was last read whole. What failed is tried again the next time. */
  async #look(key: string, listed: ListedPicture): Promise<Known | string> {
    const before = this.#known.get(key);
    if (before !== undefined) return before;
    const reading = this.#read(listed);
    this.#known.set(key, reading);
    for (const oldest of this.#known.keys()) {
      if (this.#known.size <= MAX_KNOWN) break;
      this.#known.delete(oldest);
    }
    const got = await reading;
    if (typeof got === "string" && this.#known.get(key) === reading) this.#known.delete(key);
    return got;
  }

  async about(key: string, listed: ListedPicture): Promise<FrameClip | string> {
    const got = await this.#look(key, listed);
    return typeof got === "string" ? got : { type: got.type, size: got.size };
  }

  /** From byte `from` to the end of its block. */
  async part(key: string, listed: ListedPicture, from: number): Promise<(FrameClip & { readonly bytes: Buffer }) | string> {
    const known = await this.#look(key, listed);
    if (typeof known === "string") return known;
    const { type, size, blocks } = known;
    if (from >= size) return "it ends before that";
    const n = Math.floor(from / BLOCK_BYTES);
    const start = n * BLOCK_BYTES;
    const got = await readListed(this.#desk.home, this.#desk.rootName, listed, MAX_CLIP_BYTES, async (handle, now) => {
      const bytes = now === size ? await bytesAt(handle, start, Math.min(BLOCK_BYTES, size - start)) : null;
      return bytes !== null && shaOf(bytes) === blocks[n] ? { type, size, bytes: bytes.subarray(from - start) } : "it isn't the file Frame listed any more";
    });
    if (typeof got === "string") this.#known.delete(key);
    return got;
  }
}

const refused = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });

export function createFrameClipRoutes(desk: Pick<FrameDesk, "home" | "rootName">, shelf: PictureShelf): readonly ContributedRoute[] {
  const reader = new ClipReader(desk);
  const forApp =
    (answer: (req: ContributedRouteRequest, key: string, listed: ListedPicture) => Promise<ContributedRouteResponse>) =>
    async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
      if (req.caller?.client !== "app") return refused(403, "owner_only", "a clip plays only in Studio's own window");
      const key = req.params.key ?? "";
      const listed = shelf.get(key);
      return listed === undefined ? refused(404, "clip_not_listed", "Frame didn't list that clip") : answer(req, key, listed);
    };
  const cant = (why: string): ContributedRouteResponse => refused(404, "clip_not_shown", `that clip can't be played: ${why}`);

  const about = forApp(async (_req, key, listed) => {
    const got = await reader.about(key, listed);
    return typeof got === "string" ? cant(got) : { status: 200, body: got };
  });
  const part = forApp(async (req, key, listed) => {
    const from = req.query.from ?? "";
    if (!/^(0|[1-9]\d{0,14})$/.test(from)) return refused(400, "invalid_query", "say from which byte");
    const got = await reader.part(key, listed, Number(from));
    return typeof got === "string" ? cant(got) : { status: 200, body: { type: got.type, size: got.size, data: got.bytes.toString("base64") } };
  });

  return Object.freeze([
    { method: "GET", path: "/frame/clip/:key", handler: about },
    { method: "GET", path: "/frame/clip/:key/part", handler: part },
  ] satisfies ContributedRoute[]);
}
