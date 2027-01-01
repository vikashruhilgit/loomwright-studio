// D340: showing what Frame made, and approving it. A temporary home each time, real files in it, and a small script in
// Frame's place. The real `~/Frame` is never touched.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VOICE_CARDS } from "../src/approvals/voice.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { SHARED_DIR } from "../src/gui/frame-ask.js";
import { createFrameLibraryRoutes } from "../src/gui/frame-library.js";
import type { FrameLibraryView } from "../src/gui/frame-library.js";
import { MAX_PICTURE_BYTES, PictureShelf, pictureOf, readPicture } from "../src/gui/frame-pictures.js";
import type { FrameThingView } from "../src/gui/frame-thing.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
let home: string;
let routes: readonly ContributedRoute[];
beforeEach(() => {
  env = loopEnv("2027-01-01T10:00:00.000Z");
  home = mkdtempSync(join(tmpdir(), "frame-thing-"));
  routes = createFrameLibraryRoutes({ home });
  mkdirSync(folder("versions"), { recursive: true });
  install();
});
afterEach(() => {
  env.cleanup();
  rmSync(home, { recursive: true, force: true });
});

/** `status` prints answer.json and `show` show.json. `approve` keeps its arguments, and show.json becomes after.json. */
const STAND_IN = `#!/bin/sh
case "$1" in
  status) cat answer.json ;;
  show) [ "$*" = "show $2 --json --type request --quick" ] || exit 9; cat show.json; ! grep -q '"ok":false' show.json ;;
  approve) printf '%s\\n' "$@" > approved.txt; if [ -f refuse.json ]; then cat refuse.json; exit 1; fi; if [ -f lost ]; then cp after.json show.json; exit 1; fi; cp after.json show.json; echo ok ;;
  finish) echo finish >> finish.txt; if [ -f nofinish.json ]; then cat nofinish.json; exit 1; fi; cp finished.json show.json; echo ok ;;
  *) exit 9 ;;
esac
`;
function install(version = "0.5.0"): void {
  const installPath = join(home, "plugin", version);
  mkdirSync(join(installPath, "bin"), { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(installPath, "bin", "frame"), STAND_IN);
  chmodSync(join(installPath, "bin", "frame"), 0o755);
  writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "frame@atelier": [{ scope: "user", installPath, version }] } }));
}
const shared = (...more: readonly string[]): string => join(home, "Frame", SHARED_DIR, ...more);
function folder(...more: readonly string[]): string {
  return shared("frame-work", "mug", ...more);
}
const shaOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
/** A PNG's header, which is all that is read of it. `n` makes another file. */
function png(n = 0, width = 30, height = 20): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[39] = n;
  return b;
}
const PICTURE = png(1);
const SHA = shaOf(PICTURE);
const YES = [["m1", "yes", "a red mug"], ["n1", "yes", "no writing"]].map(([id, answer, saw]) => ({ id, answer, saw }));
const LEFT = [{ id: "m1", answer: "no", saw: "it is blue" }, { id: "n1", answer: "no", saw: "a word" }];
const FAULTS = ["A red mug (it is blue)", "There, but not wanted: Writing (a word)", "Odd: two handles", "Measured: too dark"];
const version = (extra: object = {}) => ({ id: "v1", stage: "still", file: "frame-work/mug/versions/v1.png", sha: SHA, unchanged: true, maker: "grok", rejected: false, why_rejected: null, waiting_for_viewer: false, answers: YES, extra: [], measured: [], ...extra });
const shown = (extra: object = {}) => ({
  format: 1, ok: true, name: "mug", type: "photo", words: "a red mug", list: [{ id: "m1", sort: "must", text: "A red mug" }, { id: "n1", sort: "never", text: "Writing" }],
  agreed: { words: "yes", current: true }, stages: [{ name: "still", state: "open" }], versions: [version()], best: "v1", approvals: [], finished: null, ...extra,
});
function says(answer: unknown, file = "show.json"): void {
  writeFileSync(shared(file), JSON.stringify(answer));
}
/** One version, with its picture on the disk. */
function one(extra: object = {}, more: object = {}): void {
  writeFileSync(folder("versions", "v1.png"), PICTURE);
  says(shown({ versions: [version(extra)], ...more }));
  says(shown({ stages: [{ name: "still", state: "approved" }], approvals: [{ stage: "still", version: "v1", sha: SHA, current: true }] }), "after.json");
  says(shown({ stages: [{ name: "still", state: "approved" }], approvals: [{ stage: "still", version: "v1", sha: SHA, current: true }], finished: { file: "frame-work/mug/result.png", sha: SHA, current: true } }), "finished.json");
}

interface More {
  readonly query?: Record<string, string>;
  readonly params?: Record<string, string>;
  readonly body?: unknown;
  readonly client?: "app" | "cli" | "session" | null;
  readonly stopped?: readonly boolean[];
}
function call(method: string, path: string, more: More = {}): Promise<ContributedRouteResponse> {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${method} ${path}`);
  const stopped = [...(more.stopped ?? [])];
  const req = { params: more.params ?? {}, query: more.query ?? {}, body: more.body, store: env.store, now: env.now, killSwitch: { state: () => ({ engaged: stopped.shift() ?? false }) }, ...(more.client === null ? {} : { caller: { client: more.client ?? "app" } }) };
  return route.handler(req as unknown as ContributedRouteRequest);
}
const ITEM = "made:photo:mug";
const look = async (item = ITEM): Promise<FrameThingView> => (await call("GET", "/frame/thing", { query: { item } })).body as FrameThingView;
const picture = (key: string | null | undefined) => call("GET", "/frame/picture/:key", { params: { key: key ?? "none" } });
const approve = (body: object = {}, more: More = {}) => call("POST", "/frame/approve", { body: { item: ITEM, version: "v1", sha: SHA, accept: [], ...body }, ...more });
const said = (r: ContributedRouteResponse) => [r.status, (r.body as { error?: string }).error];
const asked = (): boolean => existsSync(shared("approved.txt"));

describe("one thing", () => {
  it("shows its versions, what the viewer saw, and every fault in words", async () => {
    one({ answers: LEFT, extra: ["two handles"], measured: ["too dark"] });
    const view = await look();
    expect(view).toMatchObject({ item: ITEM, name: "mug", kind: "still", project: null, words: "a red mug", best: "v1", approved: null, finished: null });
    expect(view.versions).toEqual([
      {
        id: "v1", moves: false, sha: SHA, maker: "grok", rejected: null, blocked: null, faults: FAULTS, picture: expect.stringMatching(/^[0-9a-f]{32}$/), clip: null,
        seen: [{ text: "A red mug", unwanted: false, answer: "no", saw: "it is blue" }, { text: "Writing", unwanted: true, answer: "no", saw: "a word" }],
      },
    ]);
  });

  it("says why a version can't be approved", async () => {
    const why = async (extra: object, more: object = {}) => {
      one(extra, more);
      return (await look()).versions[0]?.blocked;
    };
    expect(await why({ rejected: true, why_rejected: "no" })).toBe("rejected");
    expect(await why({ unchanged: false })).toBe("changed");
    expect(await why({ stage: "move" })).toBe("clip");
    expect(await why({}, { stages: [{ name: "still", state: "approved" }] })).toBe("closed");
    expect(await why({}, { agreed: { words: "yes", current: false } })).toBe("list");
    expect(await why({ waiting_for_viewer: true })).toBe("viewer");
    expect(await why({ answers: null })).toBe("viewer");
  });

  it("says when no viewer this page asks could ever look at one, and only for what was made here", async () => {
    const huge = Buffer.concat([PICTURE, Buffer.alloc(3_800_000)]);
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([30, 0, 20, 0]), Buffer.alloc(20)]);
    const files = [PICTURE, huge, gif];
    files.forEach((f, i) => writeFileSync(folder("versions", `v${i + 1}.png`), f));
    says(shown({ versions: files.map((f, i) => version({ id: `v${i + 1}`, file: `frame-work/mug/versions/v${i + 1}.png`, sha: shaOf(f), answers: null, waiting_for_viewer: true })) }));
    const blocked = async () => (await look()).versions.map((v) => v.blocked);
    // Another AI made it, and may have another way to have it looked at.
    expect(await blocked()).toEqual(["viewer", "viewer", "viewer"]);
    env.store.prepare("INSERT INTO frame_makes (idea, status, name, started_at, changed_at) VALUES ('a mug', 'done', 'mug', '2027-01-01', '2027-01-01')").run();
    expect(await blocked()).toEqual(["viewer", "too_large", "wrong_kind"]);
    // From 0.7.0 on Frame makes a copy that can be looked at.
    install("0.7.0");
    expect(await blocked()).toEqual(["viewer", "viewer", "viewer"]);
  });

  it("uses no answer with a version it can't read, or about something else", async () => {
    for (const bad of [{ versions: [version(), version({ id: "latest" })] }, { versions: [version({ sha: "1" })] }, { versions: [version({ answers: [{ id: "m1", answer: "maybe" }] })] }, { versions: [version({ stage: "end" })] }, { name: "cup" }, { type: "gif" }, { approvals: undefined }, { format: 2 }]) {
      says(shown(bad));
      expect(said(await call("GET", "/frame/thing", { query: { item: ITEM } }))).toEqual([409, "frame_unavailable"]);
    }
    says({ format: 1, ok: false, error: "there is no project called mug here" });
    expect((await call("GET", "/frame/thing", { query: { item: ITEM } })).body).toMatchObject({ message: "Frame can't show it: there is no project called mug here" });
  });

  it("takes only Studio's own ids, never a path or an option", async () => {
    one();
    for (const item of ["", "mug", "made:photo:../mug", "made:photo:--help", "made:photo:-x", "made:film:mug", "made:photo:mug/..", "in:9:photo:mug", "in:0:photo:mug", "made:photo:"]) expect(said(await call("GET", "/frame/thing", { query: { item } }))).toEqual([404, "item_not_found"]);
  });

  it("says plainly that an older Frame can't show it", async () => {
    one();
    install("0.4.0");
    expect((await call("GET", "/frame/thing", { query: { item: ITEM } })).body).toMatchObject({ error: "frame_unavailable", message: expect.stringContaining("0.4.0 is too old") });
  });

  it("is found in its film's own folder", async () => {
    const made = (await call("POST", "/frame/projects", { body: { kind: "film", name: "Red umbrella" } })).body as { id: number };
    mkdirSync(join(home, "Frame", "red-umbrella", "frame-work", "mug", "versions"), { recursive: true });
    writeFileSync(join(home, "Frame", "red-umbrella", "frame-work", "mug", "versions", "v1.png"), PICTURE);
    writeFileSync(join(home, "Frame", "red-umbrella", "show.json"), JSON.stringify(shown()));
    writeFileSync(join(home, "Frame", "red-umbrella", "answer.json"), JSON.stringify({ format: 1, ok: true, projects: [{ name: "mug", type: "photo", who: "working", step: "still", do: "finish", picture: "frame-work/mug/versions/v1.png", changed: "2027-01-02T00:00:00Z", not_checked: [] }] }));
    const view = await look(`in:${made.id}:photo:mug`);
    expect(view.project).toEqual({ id: made.id, name: "Red umbrella" });
    expect((await picture(view.versions[0]?.picture)).status).toBe(200);
    const inside = (await call("GET", "/frame/projects/:id", { params: { id: String(made.id) } })).body as { items: FrameLibraryView["items"] };
    expect(inside).toMatchObject({ name: "Red umbrella", kind: "film", gone: false, made: { state: "ok" }, items: [{ id: `in:${made.id}:photo:mug`, who: "approved" }] });
    // The project shows its newest picture in the Library.
    writeFileSync(shared("answer.json"), JSON.stringify({ format: 1, ok: true, projects: [] }));
    const all = (await call("GET", "/frame/library")).body as FrameLibraryView;
    expect((await picture(all.items[0]?.picture)).status).toBe(200);
    expect(said(await call("GET", "/frame/projects/:id", { params: { id: "99" } }))).toEqual([404, "item_not_found"]);
  });

  it("shows a finished GIF, and no other finished file", async () => {
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([30, 0, 20, 0]), Buffer.alloc(20)]);
    writeFileSync(folder("result.gif"), gif);
    const finished = { file: "frame-work/mug/result.gif", sha: shaOf(gif), current: true };
    one({}, { type: "gif", finished });
    const key = (await look("made:gif:mug")).finished;
    expect((await picture(key)).body).toMatchObject({ type: "image/gif" });
    one({}, { type: "gif", finished: { ...finished, current: false } });
    expect((await look("made:gif:mug")).finished).toBeNull();
    one({}, { type: "clip", finished });
    expect((await look("made:clip:mug")).finished).toBeNull();
  });
});

describe("serving a picture", () => {
  const listed = (file = "frame-work/mug/versions/v1.png", sha: string | null = SHA) => ({ dir: SHARED_DIR, folders: ["frame-work/mug"], file, mark: "", sha });
  const read = (file?: string, sha?: string | null) => readPicture(home, "Frame", listed(file, sha));

  it("gives the bytes Frame listed, and nothing for a key it didn't", async () => {
    one();
    expect((await picture((await look()).versions[0]?.picture)).body).toEqual({ type: "image/png", data: PICTURE.toString("base64") });
    for (const key of ["none", "frame-work/mug/versions/v1.png", "a".repeat(32), ""]) expect(said(await picture(key))).toEqual([404, "picture_not_listed"]);
  });

  it("forgets a picture Frame no longer lists", async () => {
    one();
    const key = (await look()).versions[0]?.picture;
    says(shown({ versions: [] }));
    await look();
    expect(said(await picture(key))).toEqual([404, "picture_not_listed"]);
  });

  it("refuses a file outside the thing's own folder, however it is written", async () => {
    one();
    writeFileSync(shared("secret.png"), PICTURE);
    mkdirSync(shared("frame-work", "cup"));
    writeFileSync(shared("frame-work", "cup", "v1.png"), PICTURE);
    for (const file of ["secret.png", "frame-work/cup/v1.png", "frame-work/mug/../cup/v1.png", "frame-work/mug/./versions/v1.png", "frame-work/mug//versions/v1.png", shared("secret.png"), "frame-work/mug", "frame-work/mug/", "frame-work/mug/versions\\v1.png", "frame-work/mug/v\0.png", "../Everything else/secret.png"]) expect(await read(file)).toBe("it is outside its own folder");
  });

  it("follows no link, at any level", async () => {
    one();
    const away = join(home, "away");
    const LINK = "a folder on the way to it is a link";
    for (const path of [folder("versions"), folder(), shared("frame-work"), shared(), join(home, "Frame")]) {
      renameSync(path, away);
      symlinkSync(away, path);
      expect(await read()).toBe(LINK);
      unlinkSync(path);
      renameSync(away, path);
    }
    expect(await read()).toMatchObject({ type: "image/png" });
    renameSync(folder("versions", "v1.png"), away);
    symlinkSync(away, folder("versions", "v1.png"));
    expect(await read()).toBe("it is a link, or not an ordinary file");
    unlinkSync(folder("versions", "v1.png"));
    // A second name for a file somewhere else.
    linkSync(away, folder("versions", "v1.png"));
    expect(await read()).toBe("it is a link, or not an ordinary file");
    unlinkSync(folder("versions", "v1.png"));
    mkdirSync(folder("versions", "v1.png"));
    expect(await read()).toBe("it is a link, or not an ordinary file");
    expect(await read("frame-work/mug/versions/v2.png")).toBe("it isn't there");
  });

  it("goes by the bytes, not the name, and by the fingerprint", async () => {
    const put = (bytes: Buffer | string): void => writeFileSync(folder("versions", "v1.png"), bytes);
    for (const bad of ["", "hello", "<svg xmlns='http://www.w3.org/2000/svg'/>", "<html><script>1</script></html>", "%PDF-1.7 and more than thirty bytes of it"]) {
      put(bad);
      expect(await read(undefined, null)).toBe("it isn't a picture Studio can show");
    }
    put(png(2));
    expect(await read()).toBe("it isn't the file Frame listed any more");
    expect(await read(undefined, null)).toMatchObject({ type: "image/png" });
    put(png(0, 20_000, 10));
    expect(await read(undefined, null)).toBe("it is too large to show");
    put(png(0, 12_000, 12_000));
    expect(await read(undefined, null)).toBe("it is too large to show");
    truncateSync(folder("versions", "v1.png"), MAX_PICTURE_BYTES + 1);
    expect(await read(undefined, null)).toBe("it is too large to show");
  });

  it("knows a WebP and a GIF by their headers", () => {
    const webp = (kind: string, at: number, bytes: readonly number[]): Buffer => {
      const b = Buffer.alloc(40);
      b.write("RIFF", 0);
      b.write(`WEBP${kind}`, 8);
      Buffer.from(bytes).copy(b, at);
      return b;
    };
    expect(pictureOf(webp("VP8X", 24, [29, 0, 0, 19, 0, 0]))).toEqual({ type: "image/webp", width: 30, height: 20 });
    expect(pictureOf(webp("VP8 ", 23, [0x9d, 0x01, 0x2a, 30, 0, 20, 0]))).toEqual({ type: "image/webp", width: 30, height: 20 });
    expect(pictureOf(webp("VP8L", 20, [0x2f, 29, 0xc0, 4, 0]))).toEqual({ type: "image/webp", width: 30, height: 20 });
    expect(pictureOf(webp("JUNK", 24, [1]))).toBeUndefined();
    expect(pictureOf(Buffer.from("GIF89a"))).toBeUndefined();
    for (const file of ["mug.webp", "cat.webp"]) expect(pictureOf(readFileSync(join(import.meta.dirname, "../../docs/design/mockups/frame", file)))?.type).toBe("image/webp");
  });

  it("keeps only so many things in mind, and the newest answer of each", () => {
    const shelf = new PictureShelf();
    const first = shelf.put("a", [listed()])[0] as string;
    expect(shelf.get(first)).toBeDefined();
    for (let i = 0; i < 300; i += 1) shelf.put(`s${i}`, [{ ...listed(), mark: String(i) }, null]);
    expect(shelf.get(first)).toBeUndefined();
  });
});

describe("approving", () => {
  it("names the version and its fingerprint to Frame, and keeps a record of its own", async () => {
    one();
    const r = await approve();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ approved: { version: "v1", here: true, current: true } });
    expect(readFileSync(shared("approved.txt"), "utf8").trim().split("\n")).toEqual(["approve", "mug", "v1", "--words", "Yes, I approve this picture. Pressed in Studio.", "--sha", SHA, "--json"]);
    expect(events(env.store, "frame_approved")).toMatchObject([{ payload: { item: ITEM, name: "mug", project: null, version: "v1", sha: SHA, faults: [] } }]);
  });

  it("says so when it was approved, but not in Studio", async () => {
    one({}, { approvals: [{ stage: "still", version: "v1", sha: SHA, current: true }] });
    expect((await look()).approved).toEqual({ version: "v1", here: false, current: true });
  });

  it("is refused to a session, to the command line, and to a caller nobody named", async () => {
    one();
    for (const client of ["session", "cli", null] as const) expect(said(await approve({}, { client }))).toEqual([403, "owner_only"]);
    expect(asked()).toBe(false);
  });

  it("has no card, so it can't be said by voice, and no tool", () => {
    expect(Object.keys(VOICE_CARDS).filter((k) => /frame|picture/.test(k))).toEqual([]);
    expect(readFileSync(join(import.meta.dirname, "../src/tools/server.ts"), "utf8")).not.toMatch(/frame\/approve|frame_approve/);
  });

  it("is refused for a picture that isn't the one on show any more", async () => {
    one();
    expect(said(await approve({ sha: "b".repeat(64) }))).toEqual([409, "picture_changed"]);
    one({ unchanged: false });
    expect(said(await approve())).toEqual([409, "picture_changed"]);
    // Frame said nothing yet, but the file is another one by now.
    one();
    writeFileSync(folder("versions", "v1.png"), png(9));
    expect(said(await approve())).toEqual([409, "not_approvable"]);
    unlinkSync(folder("versions", "v1.png"));
    expect(said(await approve())).toEqual([409, "not_approvable"]);
    expect(asked()).toBe(false);
  });

  it("is refused for a version that isn't ready, or isn't there", async () => {
    for (const extra of [{ rejected: true }, { stage: "move" }, { waiting_for_viewer: true }]) {
      one(extra);
      expect(said(await approve())).toEqual([409, "not_approvable"]);
    }
    one();
    expect(said(await approve({ version: "v2" }))).toEqual([404, "item_not_found"]);
    expect(said(await approve({ version: "--even-so" }))).toEqual([404, "item_not_found"]);
    for (const bad of [{ sha: "1" }, { accept: "all" }, { accept: [1] }, { extra: 1 }]) expect(said(await approve(bad))).toEqual([400, "invalid_body"]);
    expect(asked()).toBe(false);
  });

  it("with faults left, needs the very faults that were shown", async () => {
    one({ answers: LEFT, extra: ["two handles"], measured: ["too dark"] });
    for (const accept of [[], FAULTS.slice(1), [...FAULTS, "another"]]) expect(said(await approve({ accept }))).toEqual([409, "faults_left"]);
    expect(asked()).toBe(false);
    expect((await approve({ accept: FAULTS })).status).toBe(200);
    expect(readFileSync(shared("approved.txt"), "utf8")).toContain("--sha\n" + SHA + "\n--json\n--even-so\n");
    expect(events(env.store, "frame_approved")).toMatchObject([{ payload: { faults: FAULTS } }]);
  });

  it("doesn't happen while everything is stopped, also when that was pressed while Frame was asked", async () => {
    one();
    for (const stopped of [[true], [false, true]]) expect(said(await approve({}, { stopped }))).toEqual([409, "kill_switch_engaged"]);
    expect(asked()).toBe(false);
  });

  it("says what Frame said when it refuses, and records nothing", async () => {
    one();
    says({ format: 1, ok: false, error: "v1 isn't the file the person saw" }, "refuse.json");
    const r = await approve();
    expect(said(r)).toEqual([409, "not_approved"]);
    expect(r.body).toMatchObject({ message: "Frame didn't approve it: v1 isn't the file the person saw" });
    expect(events(env.store, "frame_approved")).toEqual([]);
  });

  it("keeps the press when Frame's answer is lost, so the page never says nobody pressed", async () => {
    one();
    writeFileSync(shared("lost"), "");
    expect(said(await approve())).toEqual([502, "approval_unknown"]);
    expect(events(env.store, "frame_approve_pressed")).toMatchObject([{ payload: { item: ITEM, version: "v1", sha: SHA } }]);
    expect(await look()).toMatchObject({ approved: { version: "v1", here: true }, unfinished: true });
    // The finished file can be made from there.
    expect((await call("POST", "/frame/finish", { body: { item: ITEM } })).body).toMatchObject({ unfinished: false, finish_message: null });
  });

  it("doesn't take a press Frame refused for an approval somebody else wrote later", async () => {
    one();
    says({ format: 1, ok: false, error: "no" }, "refuse.json");
    await approve();
    one({}, { approvals: [{ stage: "still", version: "v1", sha: SHA, current: true }] });
    expect((await look()).approved).toMatchObject({ here: false });
    // Nor is such an approval finished.
    expect(said(await call("POST", "/frame/finish", { body: { item: ITEM } }))).toEqual([409, "nothing_to_finish"]);
  });

  it("has Frame make a still's finished file at once, and says so plainly when it can't", async () => {
    one();
    expect((await approve()).body).toMatchObject({ unfinished: false, finish_message: null });
    unlinkSync(shared("finish.txt"));
    one();
    says({ format: 1, ok: false, error: "the disk is full" }, "nofinish.json");
    expect((await approve()).body).toMatchObject({ approved: { here: true }, unfinished: true, finish_message: "the disk is full" });
    unlinkSync(shared("nofinish.json"));
    for (const client of ["session", "cli"] as const) expect(said(await call("POST", "/frame/finish", { body: { item: ITEM }, client }))).toEqual([403, "owner_only"]);
    expect(said(await call("POST", "/frame/finish", { body: { item: ITEM }, stopped: [true] }))).toEqual([409, "kill_switch_engaged"]);
    expect((await call("POST", "/frame/finish", { body: { item: ITEM } })).body).toMatchObject({ unfinished: false });
    expect(events(env.store, "frame_finished").map((e) => e.payload.ok)).toEqual([true, false, true]);
  });
});
