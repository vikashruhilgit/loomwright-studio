// The address a clip or film of Frame's plays from (D345): `frame-clip://clip/<key>`.
//
// The page can't be given a film as data, as it is given a picture: a film is too large, and the owner jumps about in it. So
// this one address answers with the piece asked for. The key is the kernel's. The kernel decides what it stands for, checks
// each piece and sends it. Nothing here knows where a file is, and on Windows this process couldn't read it: it is in
// Studio's Linux.
//
// It is known only in the session of Studio's own windows, and there only the main page's rules let it play from it
// (`media-src` in `index.html`). It can't be fetched, framed, read by a script or used for a picture.
import type { Protocol } from "electron";
import { CLIP_SCHEME } from "../src/api/contract";
import { CLIP_KEY } from "./kernel-connection";
import type { KernelConnection } from "./kernel-connection";

/** Once, before Electron is ready. `standard` gives it a host and a path, and `stream` lets a player ask for pieces. */
export function allowClipAddress(protocol: Pick<Protocol, "registerSchemesAsPrivileged">): void {
  protocol.registerSchemesAsPrivileged([{ scheme: CLIP_SCHEME, privileges: { standard: true, stream: true } }]);
}

interface Piece {
  readonly type: string;
  readonly size: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

const no = (status: number, headers: Readonly<Record<string, string>> = {}): Response => new Response(null, { status, headers: { ...headers } });

/** `bytes=5-`, `bytes=5-9` or `bytes=-5`, which is all a player asks for. `to` is the last byte. */
function rangeOf(header: string): { readonly from: number; readonly to: number | null } | { readonly last: number } | undefined {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header);
  if (m === null || (m[1] === "" && m[2] === "")) return undefined;
  return m[1] === "" ? { last: Number(m[2]) } : { from: Number(m[1]), to: m[2] === "" ? null : Number(m[2]) };
}

export function serveClips(protocol: Pick<Protocol, "handle">, kernel: Pick<KernelConnection, "clipPart">, log: (line: string) => void): void {
  const ask = async (key: string, from: number): Promise<Piece | number> => {
    const got = await kernel.clipPart(key, from);
    if (!got.ok) return got.status === 0 ? 503 : got.status;
    const { type, size, data } = (got.body ?? {}) as { readonly type?: unknown; readonly size?: unknown; readonly data?: unknown };
    if ((type !== "video/mp4" && type !== "video/webm") || typeof size !== "number" || !Number.isSafeInteger(size) || typeof data !== "string") return 502;
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    return bytes.length === 0 || from + bytes.length > size ? 502 : { type, size, bytes };
  };

  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const key = url.pathname.slice(1);
    if (request.method !== "GET" || url.host !== "clip" || url.search !== "" || !CLIP_KEY.test(key)) return no(404);
    const header = request.headers.get("range");
    const range = header === null ? { from: 0, to: null } : rangeOf(header);
    if (range === undefined) return no(400);
    let from = "from" in range ? range.from : 0;
    let first = await ask(key, from);
    if ("last" in range && typeof first === "object") {
      if (range.last === 0) return no(416, { "Content-Range": `bytes */${first.size}` });
      from = Math.max(0, first.size - range.last);
      if (from > 0) first = await ask(key, from);
    }
    if (typeof first === "number") return no(first);
    const { type, size } = first;
    const to = Math.min(size - 1, ("to" in range ? range.to : null) ?? size - 1);
    if (to < from) return no(416, { "Content-Range": `bytes */${size}` });
    let at = from;
    let next: Piece | undefined = first;
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(stream) {
          const piece: Piece | number = next ?? (await ask(key, at));
          next = undefined;
          // Part of it is out already, so the player has to hear that the rest doesn't come.
          if (typeof piece === "number" || piece.size !== size || piece.type !== type) {
            log("a clip stopped in the middle: its file isn't the one it was");
            return stream.error(new Error("the clip can't be read any further"));
          }
          const bytes = piece.bytes.subarray(0, to + 1 - at);
          at += bytes.length;
          stream.enqueue(bytes);
          if (at > to) stream.close();
        },
      },
      // Nothing is read ahead of what the player takes.
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: header === null ? 200 : 206,
      headers: {
        "Content-Type": type,
        "Content-Length": String(to + 1 - from),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(header === null ? {} : { "Content-Range": `bytes ${from}-${to}/${size}` }),
      },
    });
  };
  protocol.handle(CLIP_SCHEME, (request) => answer(request).catch(() => no(500)));
}
