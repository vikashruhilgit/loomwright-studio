// D339: the Library of what Frame makes. A temporary home each time, and a small script in Frame's place that prints what
// its folder holds, so the real runner is what is tried. The real `~/Frame` is never touched.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { SHARED_DIR } from "../src/gui/frame-ask.js";
import type { FrameRunner } from "../src/gui/frame-ask.js";
import { cleanName, createFrameLibraryRoutes, readAnswer } from "../src/gui/frame-library.js";
import type { FrameLibraryView } from "../src/gui/frame-library.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
let home: string;
beforeEach(() => {
  env = loopEnv("2027-01-01T10:00:00.000Z");
  home = mkdtempSync(join(tmpdir(), "frame-library-"));
});
afterEach(() => {
  env.cleanup();
  rmSync(home, { recursive: true, force: true });
});

/** Prints `answer.json` of its folder, and refuses other arguments, a FRAME_PROJECT that isn't that folder, or a key in its environment. */
const STAND_IN = `#!/bin/sh
[ "$*" = "status --json" ] && [ "$FRAME_PROJECT" -ef . ] && [ -z "$ANTHROPIC_API_KEY" ] || exit 9
if [ -f answer.json ]; then cat answer.json; else echo '{"format":1,"ok":true,"projects":[]}'; fi
`;
function install(version = "0.5.0", script = STAND_IN): void {
  const installPath = join(home, "plugin", version);
  mkdirSync(join(installPath, "bin"), { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  const program = join(installPath, "bin", "frame");
  writeFileSync(program, script);
  chmodSync(program, 0o755);
  writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "frame@atelier": [{ scope: "user", installPath, version }] } }));
}
const thing = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: "photo", who: "waiting", step: "still", do: "choose", picture: null, changed: "2027-01-02T00:00:00Z", not_checked: [], ...extra });
/** What the stand-in says was made in one folder under `~/Frame`. */
function made(dir: string, ...projects: readonly unknown[]): void {
  mkdirSync(join(home, "Frame", dir), { recursive: true });
  writeFileSync(join(home, "Frame", dir, "answer.json"), JSON.stringify({ format: 1, ok: true, projects }));
}

function call(method: string, path: string, body?: unknown, more: { id?: string | number; client?: "app" | "cli" | "session"; runner?: FrameRunner } = {}): Promise<ContributedRouteResponse> {
  const routes = createFrameLibraryRoutes({ home, env: { ...process.env, ANTHROPIC_API_KEY: "secret" }, ...(more.runner === undefined ? {} : { runner: more.runner }) });
  const route = routes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${method} ${path}`);
  const req: ContributedRouteRequest = { params: more.id === undefined ? {} : { id: String(more.id) }, query: {}, body, store: env.store, now: env.now, caller: { client: more.client ?? "app" } };
  return route.handler(req);
}
const library = async (): Promise<FrameLibraryView> => (await call("GET", "/frame/library")).body as FrameLibraryView;
const said = (r: ContributedRouteResponse) => [r.status, (r.body as { error?: string }).error];
const folder = async (name: string): Promise<number> => ((await call("POST", "/frame/library/folders", { name })).body as { id: number }).id;
const project = async (name: string, kind = "film"): Promise<number> => ((await call("POST", "/frame/projects", { kind, name })).body as { id: number }).id;
const onDisk = (): readonly string[] => readdirSync(join(home, "Frame")).sort();
const FOLDER = "/frame/library/folders/:id";
const PLACE = "/frame/library/place";

describe("the Library", () => {
  it("is empty at first, makes nothing on disk, and says that Frame isn't here", async () => {
    expect(await library()).toEqual({ folders: [], items: [], made: { state: "missing", version: null, reason: null }, no_trash: "Studio can't find this computer's Trash" });
    expect(existsSync(join(home, "Frame"))).toBe(false);
  });

  it("lists what Frame made, and for a project only how much is in it", async () => {
    install();
    const id = await project("Red umbrella");
    made(SHARED_DIR, thing("mug"), thing("cat", { type: "gif", who: "done" }), thing("boat", { type: "clip", who: "working", changed: null }), thing("odd", { type: null, who: "broken" }), thing("short", { type: "film" }));
    made("red-umbrella", thing("poster"), thing("red-umbrella", { type: "film", who: "working", changed: "2027-01-03T00:00:00Z" }));
    const { items, made: how } = await library();
    expect(how).toEqual({ state: "ok", version: "0.5.0", reason: null });
    expect(items.map((i) => [i.id, i.kind, i.who, i.at])).toEqual([
      [`project:${id}`, "film", null, "2027-01-03T00:00:00.000Z"],
      ["made:photo:mug", "still", "waiting", "2027-01-02T00:00:00.000Z"],
      ["made:gif:cat", "moving", "done", "2027-01-02T00:00:00.000Z"],
      ["made:clip:boat", "moving", "working", null],
      ["made:unknown:odd", "unknown", "broken", "2027-01-02T00:00:00.000Z"],
      ["made:film:short", "film", "waiting", "2027-01-02T00:00:00.000Z"],
    ]);
    expect(items[0]?.inside).toEqual({ made: 2, waiting: 1 });
  });

  it("still shows folders and projects when Frame is too old, switched off or answers nonsense, and says which", async () => {
    const id = await project("Red umbrella");
    const state = async () => {
      const now = await library();
      return [now.made.state, now.items.map((i) => [i.id, i.inside])];
    };
    const shown = [[`project:${id}`, null]];
    for (const old of ["0.4.0", "0.5.0-rc.1"]) {
      install(old);
      expect(await state()).toEqual(["old", shown]);
    }
    for (const script of ["#!/bin/sh\necho no\n", "#!/bin/sh\nexit 3\n", '#!/bin/sh\necho \'{"format":2,"ok":true,"projects":[]}\'\n']) {
      install("0.5.1", script);
      expect(await state()).toEqual(["failed", shown]);
    }
    expect((await library()).made.reason).toBe("it answers in format 2, and this Studio reads format 1");
    writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "frame@atelier": false } }));
    expect(await state()).toEqual(["off", shown]);
  });

  it("uses no answer with an entry it can't read: a short list would look whole", () => {
    const answer = (...projects: readonly unknown[]) => readAnswer(JSON.stringify({ format: 1, ok: true, projects }));
    expect(answer(thing("mug"))).toHaveLength(1);
    for (const bad of [answer(thing("mug"), { type: "photo" }), answer(thing("mug", { type: "toString" })), answer(thing("mug", { who: "me" })), readAnswer("{"), readAnswer("[]"), readAnswer('{"format":1,"ok":false}')]) {
      expect(typeof bad).toBe("string");
    }
  });
});

describe("the owner's folders", () => {
  it("are made, renamed and removed, and removing one only puts its things back in no folder", async () => {
    install();
    made(SHARED_DIR, thing("mug"));
    const film = await project("Red umbrella");
    const blog = await folder("  Blog   pictures ");
    expect((await call("PUT", PLACE, { items: ["made:photo:mug"], folder: blog })).status).toBe(200);
    expect((await call("PUT", PLACE, { items: [`project:${film}`], folder: blog })).status).toBe(200);
    expect((await call("PUT", FOLDER, { name: "BLOG" }, { id: blog })).status).toBe(200);
    let now = await library();
    expect([now.folders, now.items.map((i) => i.folder)]).toEqual([[{ id: blog, name: "BLOG" }], [blog, blog]]);
    expect((await call("DELETE", FOLDER, undefined, { id: blog })).status).toBe(200);
    now = await library();
    expect([now.folders, now.items.map((i) => i.folder)]).toEqual([[], [null, null]]);
    expect(onDisk()).toEqual([SHARED_DIR, "red-umbrella"]);
    expect(events(env.store).filter((e) => e.kind.startsWith("frame_")).map((e) => [e.kind, e.payload])).toEqual([
      ["frame_project_created", { kind: "film", name: "Red umbrella" }],
      ["frame_folder_created", { name: "Blog pictures" }],
      ["frame_moved", { item: "made:photo:mug", name: "mug", folder: "Blog pictures" }],
      ["frame_moved", { item: `project:${film}`, name: "Red umbrella", folder: "Blog pictures" }],
      ["frame_folder_renamed", { before: "Blog pictures", name: "BLOG" }],
      ["frame_folder_removed", { name: "BLOG" }],
    ]);
  });

  it("outlast a restart of the kernel, and a thing can be taken out again", async () => {
    install();
    made(SHARED_DIR, thing("mug"));
    const blog = await folder("Blog");
    await call("PUT", PLACE, { items: ["made:photo:mug"], folder: blog });
    env.restart();
    expect((await library()).items[0]?.folder).toBe(blog);
    await call("PUT", PLACE, { items: ["made:photo:mug"], folder: null });
    expect((await library()).items[0]?.folder).toBeNull();
  });

  it("refuse a taken name in any capitals, a name that isn't one, and what isn't there", async () => {
    install();
    made(SHARED_DIR, thing("mug"));
    const blog = await folder("Blog");
    const other = await folder("Other");
    expect(said(await call("POST", "/frame/library/folders", { name: "bLOG" }))).toEqual([409, "name_taken"]);
    expect(said(await call("PUT", FOLDER, { name: "blog" }, { id: other }))).toEqual([409, "name_taken"]);
    for (const name of ["", "   ", "a\nb", "a\u202eb", "x".repeat(61), 7, null]) expect(said(await call("POST", "/frame/library/folders", { name }))).toEqual([400, "invalid_name"]);
    for (const body of [undefined, {}, { name: "A", path: "/tmp" }, ["A"]]) expect(said(await call("POST", "/frame/library/folders", body))).toEqual([400, "invalid_body"]);
    for (const id of ["99", "0", "-1", "1e1", "x"]) {
      expect(said(await call("PUT", FOLDER, { name: "New" }, { id }))).toEqual([404, "folder_not_found"]);
      expect(said(await call("DELETE", FOLDER, undefined, { id }))).toEqual([404, "folder_not_found"]);
    }
    expect(said(await call("DELETE", FOLDER, { all: true }, { id: blog }))).toEqual([400, "invalid_body"]);
    const put = async (item: unknown, to: unknown) => {
      const r = await call("PUT", PLACE, { items: [item], folder: to });
      return r.status === 200 ? (r.body as { failed: { error: string }[] }).failed.map((f) => f.error) : said(r);
    };
    expect(await put("made:photo:mug", 99)).toEqual([404, "folder_not_found"]);
    for (const item of ["made:photo:other", "made:gif:mug", "project:99", "project:../x", "mug"]) expect(await put(item, blog)).toEqual(["item_not_found"]);
    for (const to of ["1", 0, 1.5, undefined]) expect(await put("made:photo:mug", to)).toEqual([400, "invalid_body"]);
    install("0.4.0");
    expect(await put("made:photo:mug", blog)).toEqual(["frame_unavailable"]);
    expect((await library()).folders.map((f) => f.name)).toEqual(["Blog", "Other"]);
  });

  it("take several at once, and say which couldn't go and why", async () => {
    install();
    made(SHARED_DIR, thing("mug"), thing("cat", { type: "gif" }));
    const film = await project("Red umbrella");
    const blog = await folder("Blog");
    const all = ["made:photo:mug", `project:${film}`, "made:photo:lost", "made:gif:cat"];
    expect((await call("PUT", PLACE, { items: all, folder: blog })).body).toEqual({ moved: [all[0], all[1], all[3]], failed: [{ item: "made:photo:lost", error: "item_not_found", message: "it isn't there any more" }] });
    expect((await library()).items.map((i) => i.folder)).toEqual([blog, blog, blog]);
    await call("PUT", PLACE, { items: all, folder: blog });
    expect(events(env.store).filter((e) => e.kind === "frame_moved")).toHaveLength(3);
    for (const items of [[], ["a", "a"], [7], "made:photo:mug", Array.from({ length: 201 }, (_, i) => `project:${i + 1}`)]) expect(said(await call("PUT", PLACE, { items, folder: blog }))).toEqual([400, "invalid_body"]);
    expect(said(await call("PUT", PLACE, { items: all, folder: null }, { client: "cli" }))).toEqual([403, "owner_only"]);
    // A film still moves when Frame can't be asked about the rest.
    install("0.4.0");
    expect((await call("PUT", PLACE, { items: all.slice(0, 2), folder: null })).body).toMatchObject({ moved: [`project:${film}`], failed: [{ item: "made:photo:mug", error: "frame_unavailable" }] });
  });

  it("a folder removed while Frame is asked takes nothing in", async () => {
    install();
    made(SHARED_DIR, thing("mug"));
    const blog = await folder("Blog");
    const runner: FrameRunner = async () => {
      await call("DELETE", FOLDER, undefined, { id: blog });
      return { ok: true, reason: "", text: JSON.stringify({ format: 1, ok: true, projects: [thing("mug")] }) };
    };
    expect(said(await call("PUT", PLACE, { items: ["made:photo:mug"], folder: blog }, { runner }))).toEqual([404, "folder_not_found"]);
  });
});

describe("a film or series", () => {
  it("gets a folder of its own on disk, which keeps its name when the project is renamed", async () => {
    const film = await project("Été à Paris!");
    const series = await project("夜市", "series");
    expect(onDisk()).toEqual(["ete-a-paris", "series"]);
    expect((await call("PUT", "/frame/projects/:id", { name: "Summer" }, { id: film })).body).toEqual({ id: film, kind: "film", name: "Summer" });
    expect(onDisk()).toEqual(["ete-a-paris", "series"]);
    expect((await library()).items.map((i) => [i.id, i.kind, i.name, i.gone])).toEqual([[`project:${film}`, "film", "Summer", false], [`project:${series}`, "series", "夜市", false]]);
  });

  it("never mixes with another, even when everything in them has the same name", async () => {
    install();
    const one = await project("Old lamp");
    const two = await project("Old, lamp", "series");
    expect(onDisk()).toEqual(["old-lamp", "old-lamp-2"]);
    made("old-lamp", thing("poster"));
    made("old-lamp-2", thing("poster", { who: "done" }), thing("old-lamp", { type: "film", who: "done" }));
    made(SHARED_DIR, thing("poster"));
    const shelf = await folder("Shelf");
    await call("PUT", PLACE, { items: ["made:photo:poster"], folder: shelf });
    expect((await library()).items.map((i) => [i.id, i.inside, i.folder])).toEqual([[`project:${one}`, { made: 1, waiting: 1 }, null], [`project:${two}`, { made: 2, waiting: 0 }, null], ["made:photo:poster", null, shelf]]);
  });

  it("never takes over a folder that was there, and leaves it as it was", async () => {
    mkdirSync(join(home, "Frame", "red-umbrella"), { recursive: true });
    writeFileSync(join(home, "Frame", "red-umbrella", "mine.txt"), "mine");
    await project("Red umbrella");
    expect(onDisk()).toEqual(["red-umbrella", "red-umbrella-2"]);
    expect(readdirSync(join(home, "Frame", "red-umbrella"))).toEqual(["mine.txt"]);
  });

  it("refuses a taken name for either kind, a name that isn't one, another kind, and what isn't there", async () => {
    const film = await project("Red umbrella");
    await project("Blue");
    const add = async (body: unknown) => said(await call("POST", "/frame/projects", body));
    expect(await add({ kind: "series", name: "RED UMBRELLA" })).toEqual([409, "name_taken"]);
    expect(await add({ kind: "film", name: "\u0000" })).toEqual([400, "invalid_name"]);
    for (const body of [{ kind: "reel", name: "A" }, { name: "A" }, { kind: "film", name: "A", dir: "../x" }]) expect(await add(body)).toEqual([400, "invalid_body"]);
    const rename = async (id: string | number, body: unknown) => said(await call("PUT", "/frame/projects/:id", body, { id }));
    expect(await rename(film, { name: "blue" })).toEqual([409, "name_taken"]);
    expect(await rename(film, { name: " " })).toEqual([400, "invalid_name"]);
    expect(await rename(film, { dir: "x" })).toEqual([400, "invalid_body"]);
    expect(await rename("99", { name: "New" })).toEqual([404, "item_not_found"]);
    expect(onDisk()).toEqual(["blue", "red-umbrella"]);
  });

  it("is never made or looked at through a link, and a folder that went away is said to be gone", async () => {
    install();
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, "Frame"));
    expect(said(await call("POST", "/frame/projects", { kind: "film", name: "Red umbrella" }))).toEqual([409, "frame_home_blocked"]);
    expect(readdirSync(elsewhere)).toEqual([]);
    unlinkSync(join(home, "Frame"));
    writeFileSync(join(home, "Frame"), "a file");
    expect(said(await call("POST", "/frame/projects", { kind: "film", name: "Red umbrella" }))).toEqual([409, "frame_home_blocked"]);
    unlinkSync(join(home, "Frame"));

    await project("Red umbrella");
    made("red-umbrella", thing("poster"));
    renameSync(join(home, "Frame", "red-umbrella"), join(elsewhere, "moved"));
    symlinkSync(join(elsewhere, "moved"), join(home, "Frame", "red-umbrella"));
    expect((await library()).items[0]).toMatchObject({ gone: true, inside: { made: 0 } });
  });

  it("leaves no folder behind when it can't be recorded", async () => {
    env.store.prepare("CREATE TRIGGER no_projects BEFORE INSERT ON frame_projects BEGIN SELECT RAISE(ABORT, 'no'); END").run();
    await expect(call("POST", "/frame/projects", { kind: "film", name: "Red umbrella" })).rejects.toThrow();
    expect(onDisk()).toEqual([]);
  });
});

it("a session can read the Library and change nothing in it", async () => {
  const film = await project("Red umbrella");
  const blog = await folder("Blog");
  expect((await call("GET", "/frame/library", undefined, { client: "session" })).status).toBe(200);
  for (const [method, path, body, id] of [
    ["POST", "/frame/library/folders", { name: "New" }, ""],
    ["PUT", FOLDER, { name: "New" }, blog],
    ["DELETE", FOLDER, undefined, blog],
    ["PUT", PLACE, { items: [`project:${film}`], folder: blog }, ""],
    ["POST", "/frame/projects", { kind: "film", name: "New" }, ""],
    ["PUT", "/frame/projects/:id", { name: "New" }, film],
  ] as const) {
    expect(said(await call(method, path, body, { client: "session", id }))).toEqual([403, "session_refused"]);
  }
  const now = await library();
  expect([now.folders.map((f) => f.name), now.items.map((i) => [i.name, i.folder])]).toEqual([["Blog"], [["Red umbrella", null]]]);
});

it("a name keeps its own letters, without spaces around it", () => {
  expect([cleanName("  Blog   one "), cleanName("Cafe\u0301"), cleanName("🎬 Reel")]).toEqual(["Blog one", "Café", "🎬 Reel"]);
});
