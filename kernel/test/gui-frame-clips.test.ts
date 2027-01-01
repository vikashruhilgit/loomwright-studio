// D345: playing what Frame made. A temporary home each time, small made-up files in it, and a small script in Frame's place.
import { createHash } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { SHARED_DIR } from "../src/gui/frame-ask.js";
import { BLOCK_BYTES, ClipReader, MAX_CLIP_BYTES, clipTypeOf } from "../src/gui/frame-clips.js";
import type { FrameFilmView } from "../src/gui/frame-film.js";
import { createFrameLibraryRoutes } from "../src/gui/frame-library.js";
import type { FrameLibraryView } from "../src/gui/frame-library.js";
import type { FrameThingView } from "../src/gui/frame-thing.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
let home: string;
let routes: readonly ContributedRoute[];
const STAND_IN = `#!/bin/sh
case "$*" in
  "status --json") cat answer.json ;;
  "show walk --json --type request --quick") cat show.json ;;
  "show rain --json --type film --quick") cat film.json ;;
  *) exit 9 ;;
esac
`;
beforeEach(() => {
  env = loopEnv("2027-01-02T10:00:00.000Z");
  home = mkdtempSync(join(tmpdir(), "frame-clips-"));
  routes = createFrameLibraryRoutes({ home });
  const installPath = join(home, "plugin");
  mkdirSync(join(installPath, "bin"), { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(installPath, "bin", "frame"), STAND_IN);
  chmodSync(join(installPath, "bin", "frame"), 0o755);
  writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "frame@atelier": [{ scope: "user", installPath, version: "0.7.1" }] } }));
  mkdirSync(shared(), { recursive: true });
});
afterEach(() => {
  env.cleanup();
  rmSync(home, { recursive: true, force: true });
});

const shared = (...more: readonly string[]): string => join(home, "Frame", SHARED_DIR, ...more);
const shaOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
/** What an MP4 begins with, and nothing of a film. `n` makes another file. */
function mp4(length = 64, n = 0, brand = "isom"): Buffer {
  const b = Buffer.alloc(length, n);
  b.writeUInt32BE(32, 0);
  b.write(`ftyp${brand}`, 4, "latin1");
  return b;
}
function put(file: string, bytes: Buffer): { file: string; sha: string } {
  mkdirSync(join(shared(file), ".."), { recursive: true });
  writeFileSync(shared(file), bytes);
  return { file, sha: shaOf(bytes) };
}
const says = (file: string, answer: object): void => writeFileSync(shared(file), JSON.stringify({ format: 1, ok: true, ...answer }));

function call(path: string, more: { readonly query?: Record<string, string>; readonly key?: string | null; readonly client?: "app" | "cli" | "session" | null } = {}): Promise<ContributedRouteResponse> {
  const route = routes.find((r) => r.method === "GET" && r.path === path);
  if (route === undefined) throw new Error(`no route ${path}`);
  return route.handler({ params: { key: more.key ?? "none" }, query: more.query ?? {}, store: env.store, now: env.now, ...(more.client === null ? {} : { caller: { client: more.client ?? "app" } }) } as unknown as ContributedRouteRequest);
}
const about = (key: string | null | undefined) => call("/frame/clip/:key", { key: key ?? "none" });
const part = (key: string | null | undefined, from: string) => call("/frame/clip/:key/part", { key: key ?? "none", query: { from } });
const said = (r: ContributedRouteResponse) => [r.status, (r.body as { error?: string }).error];

/** A clip with one still and one version that moves. */
function walk(clip: { file: string; sha: string }, more: object = {}, type = "clip"): void {
  const version = { maker: "grok", rejected: false, why_rejected: null, waiting_for_viewer: false, answers: [], extra: [], measured: [], unchanged: true };
  const still = put("frame-work/walk/versions/v1.png", Buffer.from("a still"));
  says("show.json", { name: "walk", type, words: "a walk", list: [], agreed: { current: true }, stages: [{ name: "still", state: "approved" }, { name: "move", state: "open" }], versions: [{ id: "v1", stage: "still", ...still, ...version }, { id: "v2", stage: "move", ...clip, ...version }], best: "v2", approvals: [], finished: null, ...more });
}
const thing = async (type = "clip"): Promise<FrameThingView> => (await call("/frame/thing", { query: { item: `made:${type}:walk` } })).body as FrameThingView;

describe("what plays", () => {
  it("is a version that moves, and the finished clip", async () => {
    const clip = put("frame-work/walk/versions/v2.mp4", mp4());
    const done = put("frame-work/walk/result.mp4", mp4(70));
    walk(clip, { finished: { ...done, current: true } });
    const view = await thing();
    expect(view.versions.map((v) => [v.moves, v.picture !== null, v.clip !== null])).toEqual([[false, true, false], [true, false, true]]);
    expect((await about(view.versions[1]?.clip)).body).toEqual({ type: "video/mp4", size: 64 });
    expect((await about(view.finished_clip)).body).toEqual({ type: "video/mp4", size: 70 });
    expect(view.finished).toBeNull();
    // A key is for one way of showing: a picture's plays nothing, and a clip's draws nothing.
    expect(said(await about(view.versions[0]?.picture))).toEqual([404, "clip_not_listed"]);
    expect((await call("/frame/picture/:key", { key: view.versions[1]?.clip ?? null })).status).toBe(404);
    walk(clip, { finished: { ...done, current: false } });
    expect((await thing()).finished_clip).toBeNull();
  });

  it("is a picture when it is a GIF, also as a version", async () => {
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([30, 0, 20, 0]), Buffer.alloc(20)]);
    walk(put("frame-work/walk/versions/v2.gif", gif), {}, "gif");
    const v = (await thing("gif")).versions[1];
    expect([v?.moves, v?.clip]).toEqual([true, null]);
    expect((await call("/frame/picture/:key", { key: v?.picture ?? null })).body).toMatchObject({ type: "image/gif" });
  });

  it("is in the Library once it is finished and still right", async () => {
    const clip = put("frame-work/walk/result.mp4", mp4());
    const gif = put("frame-work/wave/result.gif", Buffer.concat([Buffer.from("GIF89a"), Buffer.from([30, 0, 20, 0]), Buffer.alloc(20)]));
    const film = put("out/rain/film.mp4", mp4(80));
    const face = put("assets/rain_shot1.png", Buffer.from("no picture"));
    const row = { who: "done", step: null, do: "done", picture: null, picture_sha: null, changed: null };
    says("answer.json", {
      projects: [
        { ...row, name: "walk", type: "clip", finished: { ...clip, current: true } },
        { ...row, name: "wave", type: "gif", finished: { ...gif, current: true } },
        { ...row, name: "rain", type: "film", finished: { ...film, current: true }, picture: face.file, picture_sha: face.sha },
        { ...row, name: "old", type: "clip", finished: { ...clip, current: false } },
        { ...row, name: "none", type: "clip" },
        { ...row, name: "snow", type: "film", picture: face.file },
      ],
    });
    const { items } = (await call("/frame/library")).body as FrameLibraryView;
    expect(items.map((i) => i.moving?.kind ?? null)).toEqual(["clip", "gif", "clip", null, null, null]);
    expect((await about(items[0]?.moving?.key)).body).toMatchObject({ size: 64 });
    expect((await call("/frame/picture/:key", { key: items[1]?.moving?.key ?? null })).status).toBe(200);
    expect((await about(items[2]?.moving?.key)).body).toMatchObject({ size: 80 });
    // A film's pictures are in a folder that films share, so one without a fingerprint isn't shown.
    expect(items.map((i) => i.picture !== null)).toEqual([false, false, true, false, false, false]);
  });
});

describe("a film", () => {
  const ROUGH = "stories/rain/rough_cut.mp4";
  const steps = [{ name: "roughcut", number: 1, goal: "Watch it", state: "open" }, { name: "edit", number: 2, goal: "Join it", state: "later" }];
  const film = async (): Promise<ContributedRouteResponse> => call("/frame/film", { query: { item: "made:film:rain" } });
  const says_ = (more: object): void => says("film.json", { name: "rain", type: "film", film: { title: "Rain" }, steps, shots: [], approvals: [], asks: null, finished: null, ...more });

  it("lists its rough cut, its shots and the finished film, each with its fingerprint", async () => {
    const [rough, shot, made, done] = [put(ROUGH, mp4(64, 1)), put("assets/rain_shot1.mp4", mp4(64, 2)), put("assets/rain_shot2.mov", mp4(64, 3, "qt  ")), put("out/rain/film.mp4", mp4(64, 4))];
    const shots = [{ shot: "1", clip: { ...shot, approved: true } }, { shot: "2", clip: { ...made, approved: false } }, { shot: "3", clip: null }];
    says_({ shots, asks: { shot: null, ...rough } });
    let view = (await film()).body as FrameFilmView;
    expect(view).toMatchObject({ name: "rain", title: "Rain", project: null, step: { name: "roughcut", number: 1, of: 2, goal: "Watch it" } });
    expect(view.parts.map((p) => [p.what, p.shot, p.approved, p.sha])).toEqual([["roughcut", null, false, rough.sha], ["shot", "1", true, shot.sha], ["shot", "2", false, made.sha]]);
    for (const p of view.parts) expect((await about(p.clip)).body).toEqual({ type: "video/mp4", size: 64 });

    const yes = (thing: string, file: { file: string; sha: string }, current = true) => ({ thing, words: "yes", current, files: { [file.file]: file.sha } });
    says_({ steps: [], finished: { ...done, current: true }, approvals: [yes("roughcut", rough), yes("edit", done)] });
    view = (await film()).body as FrameFilmView;
    expect([view.step, view.parts.map((p) => [p.what, p.approved])]).toEqual([null, [["film", true], ["roughcut", true]]]);
    // A yes to another file isn't one to this.
    says_({ finished: { ...done, current: false }, approvals: [yes("edit", { ...done, sha: rough.sha }), yes("roughcut", rough, false)] });
    expect(((await film()).body as FrameFilmView).parts.map((p) => [p.what, p.approved])).toEqual([["film", false]]);
  });

  it("plays nothing outside its own folders", async () => {
    const shot = (file: string) => says_({ shots: [{ shot: "1", clip: { ...put(file, mp4()), approved: false } }] });
    for (const file of ["frame-work/walk/result.mp4", "stories/snow/rough_cut.mp4", "out/snow/film.mp4", "film.mp4"]) {
      shot(file);
      const r = await about(((await film()).body as FrameFilmView).parts[0]?.clip);
      expect(r.body).toMatchObject({ error: "clip_not_shown", message: "that clip can't be played: it is outside its own folder" });
    }
    shot("assets/rain.txt");
    expect(((await film()).body as FrameFilmView).parts[0]?.clip).toBeNull();
  });

  it("uses no answer it can't read, and takes only Studio's own ids", async () => {
    for (const bad of [{ shots: null }, { shots: [{ clip: null }] }, { film: null }, { name: "snow" }, { type: "clip" }, { format: 2 }]) {
      says_(bad);
      expect(said(await film())).toEqual([409, "frame_unavailable"]);
    }
    for (const item of ["made:clip:rain", "made:film:../rain", "made:film:--help", "in:9:film:rain", "rain", ""]) expect(said(await call("/frame/film", { query: { item } }))).toEqual([404, "item_not_found"]);
  });
});

describe("serving a clip", () => {
  const FILE = "frame-work/walk/versions/v2.mp4";
  const keyFor = async (bytes: Buffer): Promise<string> => {
    walk(put(FILE, bytes));
    return (await thing()).versions[1]?.clip as string;
  };
  const why = async (key: string): Promise<unknown> => (await about(key)).body;
  const no = (reason: string) => ({ error: "clip_not_shown", message: `that clip can't be played: ${reason}` });

  it("gives every byte of it, a block at a time, from wherever it is asked", async () => {
    const bytes = mp4(2 * BLOCK_BYTES + 5, 7);
    bytes.writeUInt32BE(0xabcdef, BLOCK_BYTES + 9);
    const key = await keyFor(bytes);
    expect((await about(key)).body).toEqual({ type: "video/mp4", size: bytes.length });
    for (const [from, to] of [[0, BLOCK_BYTES], [1, BLOCK_BYTES], [BLOCK_BYTES, 2 * BLOCK_BYTES], [2 * BLOCK_BYTES - 1, 2 * BLOCK_BYTES], [2 * BLOCK_BYTES, bytes.length], [bytes.length - 1, bytes.length]] as const) {
      const body = (await part(key, String(from))).body as { data: string; size: number };
      expect([body.size, Buffer.from(body.data, "base64").equals(bytes.subarray(from, to))]).toEqual([bytes.length, true]);
    }
    expect((await part(key, String(bytes.length))).status).toBe(404);
    for (const from of ["", "-1", "1.5", "01", "x", "1e3"]) expect(said(await part(key, from))).toEqual([400, "invalid_query"]);
  });

  it("gives nothing to a session, to the command line, or to a caller nobody named", async () => {
    const key = await keyFor(mp4());
    for (const client of ["session", "cli", null] as const) {
      expect(said(await call("/frame/clip/:key", { key, client }))).toEqual([403, "owner_only"]);
      expect(said(await call("/frame/clip/:key/part", { key, client, query: { from: "0" } }))).toEqual([403, "owner_only"]);
    }
  });

  it("gives nothing for a key Frame didn't list, or doesn't any more", async () => {
    const key = await keyFor(mp4());
    for (const k of ["none", FILE, "a".repeat(32)]) expect(said(await part(k, "0"))).toEqual([404, "clip_not_listed"]);
    expect((await part(key, "0")).status).toBe(200);
    walk(put(FILE, mp4(64, 1)));
    await thing();
    expect(said(await part(key, "0"))).toEqual([404, "clip_not_listed"]);
  });

  it("plays only the very file Frame listed, also when it is changed while it plays", async () => {
    const bytes = mp4(2 * BLOCK_BYTES, 7);
    const key = await keyFor(bytes);
    expect((await part(key, "0")).status).toBe(200);
    const other = Buffer.from(bytes);
    other[BLOCK_BYTES + 3] = 8;
    writeFileSync(shared(FILE), other);
    const gone = no("it isn't the file Frame listed any more");
    // The first block is still the real one. The second isn't.
    expect((await part(key, "0")).status).toBe(200);
    expect((await part(key, String(BLOCK_BYTES))).body).toEqual(gone);
    // From then on the file is another one from its start.
    expect((await part(key, "0")).body).toEqual(gone);
    expect(await why(key)).toEqual(gone);
    writeFileSync(shared(FILE), bytes.subarray(0, BLOCK_BYTES));
    expect((await part(key, "0")).body).toEqual(gone);
    // And plays again when it is the one from before.
    writeFileSync(shared(FILE), bytes);
    expect((await part(key, "0")).status).toBe(200);
    truncateSync(shared(FILE), BLOCK_BYTES);
    expect((await part(key, "0")).body).toEqual(gone);
  });

  it("follows no link, at any level, also when one comes while it plays", async () => {
    const key = await keyFor(mp4());
    expect((await part(key, "0")).status).toBe(200);
    const away = join(home, "away");
    for (const path of [shared("frame-work", "walk", "versions"), shared("frame-work"), shared(), join(home, "Frame")]) {
      renameSync(path, away);
      symlinkSync(away, path);
      expect((await part(key, "0")).body).toEqual(no("a folder on the way to it is a link"));
      unlinkSync(path);
      renameSync(away, path);
      expect((await part(key, "0")).status).toBe(200);
    }
    renameSync(shared(FILE), away);
    for (const link of [symlinkSync, linkSync]) {
      link(away, shared(FILE));
      expect((await part(key, "0")).body).toEqual(no("it is a link, or not an ordinary file"));
      unlinkSync(shared(FILE));
    }
    expect(await why(key)).toEqual(no("it isn't there"));
  });

  it("goes by the bytes, not the name, and has a limit", async () => {
    for (const bad of ["", "hello", "<html><script>1</script></html>", "GIF89a and more than twelve bytes"]) expect(await why(await keyFor(Buffer.from(bad)))).toEqual(no("it isn't a clip Studio can play"));
    const key = await keyFor(mp4());
    truncateSync(shared(FILE), MAX_CLIP_BYTES + 1);
    expect(await why(key)).toEqual(no("it is too large to show"));
  });

  it("knows an MP4, a QuickTime film and a WebM, and takes no picture, song or other box for one", () => {
    for (const brand of ["isom", "iso6", "mp41", "mp42", "avc1", "M4V ", "qt  "]) expect(clipTypeOf(mp4(64, 0, brand))).toBe("video/mp4");
    for (const brand of ["heic", "avif", "mif1", "M4A ", "M4B ", "junk"]) expect(clipTypeOf(mp4(64, 0, brand))).toBeUndefined();
    const ebml = (kind: string): Buffer => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x80 + kind.length]), Buffer.from(kind), Buffer.alloc(40)]);
    expect(clipTypeOf(ebml("webm"))).toBe("video/webm");
    expect(clipTypeOf(ebml("matroska"))).toBeUndefined();
    expect(clipTypeOf(readFileSync(join(import.meta.dirname, "../../app/e2e/fixtures/frame/clip.mp4")))).toBe("video/mp4");
  });

  it("reads a file whole only once, however many pieces are asked for at the same time", async () => {
    const bytes = mp4(3 * BLOCK_BYTES, 7);
    const { file, sha } = put(FILE, bytes);
    const reader = new ClipReader({ home, rootName: "Frame" });
    const listed = { dir: SHARED_DIR, folders: ["frame-work/walk"], file, mark: sha, sha };
    const got = await Promise.all([0, 1, 2].map((n) => reader.part("k", listed, n * BLOCK_BYTES)));
    expect(got.every((g) => typeof g === "object")).toBe(true);
    // Another byte in the last block doesn't matter to the first: it isn't read from the start again.
    bytes[2 * BLOCK_BYTES] = 1;
    writeFileSync(shared(FILE), bytes);
    expect(typeof (await reader.part("k", listed, 0))).toBe("object");
    expect(await new ClipReader({ home, rootName: "Frame" }).part("k", listed, 0)).toBe("it isn't the file Frame listed any more");
  });
});
