// D342: deleting in Frame's Library. A temporary home each time with a Trash of its own, and a small script in Frame's
// place. The real `~/Frame` and the real Trash are never touched.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_CARDS } from "../src/approvals/voice.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../src/features/index.js";
import { SHARED_DIR, TIMEOUT_MS } from "../src/gui/frame-ask.js";
import { createFrameLibraryRoutes } from "../src/gui/frame-library.js";
import type { FrameItem, FrameLibraryView } from "../src/gui/frame-library.js";
import { COUNT_LIMITS } from "../src/gui/frame-sizes.js";
import { makingOf } from "../src/gui/frame-make.js";
import { START_UNTIL_MS } from "../src/gui/frame-trash.js";
import { NO_REF, appendEvent } from "../src/loop/internal.js";
import { events, loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

/** What another program does in the instant of the move, or a computer that refuses it. */
const move = vi.hoisted(() => ({ before: undefined as ((from: string) => void) | undefined }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      const now = move.before;
      move.before = undefined;
      now?.(from);
      fs.renameSync(from, to);
    },
  };
});

let env: LoopEnv;
let home: string;
let routes: readonly ContributedRoute[];
const NOW = "2027-01-01T10:00:00.000Z";
beforeEach(() => {
  env = loopEnv(NOW);
  home = mkdtempSync(join(tmpdir(), "frame-trash-"));
  mkdirSync(join(home, ".Trash"));
  const installPath = join(home, "plugin");
  mkdirSync(join(installPath, "bin"), { recursive: true });
  mkdirSync(join(home, ".claude", "plugins"), { recursive: true });
  writeFileSync(join(installPath, "bin", "frame"), `#!/bin/sh\nif [ -f answer.json ]; then cat answer.json; else echo '{"format":1,"ok":true,"projects":[]}'; fi\n`);
  chmodSync(join(installPath, "bin", "frame"), 0o755);
  installed(installPath);
  routes = createFrameLibraryRoutes({ home });
});
afterEach(() => {
  move.before = undefined;
  env.cleanup();
  rmSync(home, { recursive: true, force: true });
});
function installed(installPath = join(home, "plugin"), version = "0.5.0"): void {
  writeFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "frame@atelier": [{ scope: "user", installPath, version }] } }));
}
const at = (...more: readonly string[]): string => join(home, "Frame", ...more);
const thing = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: "photo", who: "waiting", do: "choose", picture: null, changed: "2026-12-31T00:00:00Z", ...extra });
/** What Frame lists in a folder, each with a folder of its own that holds 1000 bytes of an old file. */
function made(dir: string, ...things: readonly ReturnType<typeof thing>[]): void {
  for (const t of things) {
    const folder = at(dir, t.type === "film" ? "stories" : "frame-work", t.name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "v1.png"), Buffer.alloc(1000));
    utimesSync(join(folder, "v1.png"), new Date("2026-12-31"), new Date("2026-12-31"));
  }
  writeFileSync(at(dir, "answer.json"), JSON.stringify({ format: 1, ok: true, projects: things }));
}

interface More {
  readonly id?: number;
  readonly client?: "app" | "cli" | "session" | null;
  readonly stopped?: readonly boolean[];
}
async function call(method: string, path: string, body?: unknown, more: More = {}): Promise<ContributedRouteResponse> {
  const route = routes.find((r) => r.method === method && r.path === path);
  if (route === undefined) throw new Error(`no route ${method} ${path}`);
  const stopped = [...(more.stopped ?? [])];
  const req = { params: more.id === undefined ? {} : { id: String(more.id) }, query: {}, body, store: env.store, now: env.now, killSwitch: { state: () => ({ engaged: stopped.shift() ?? false }) }, ...(more.client === null ? {} : { caller: { client: more.client ?? "app" } }) };
  return route.handler(req as unknown as ContributedRouteRequest);
}
const library = async (more: More = {}): Promise<FrameLibraryView> => (await call("GET", "/frame/library", undefined, more)).body as FrameLibraryView;
const project = async (name: string, kind = "film"): Promise<number> => ((await call("POST", "/frame/projects", { kind, name })).body as { id: number }).id;
const shown = (i: Pick<FrameItem, "id" | "inside" | "approved" | "gone">) => ({ item: i.id, made: i.inside?.made ?? null, approved: i.approved, gone: i.gone });
const THING = (id: string, approved = 0) => shown({ id, inside: null, approved, gone: false });
const remove = (items: readonly unknown[], more: More = {}) => call("POST", "/frame/library/delete", { items }, more);
/** Deletes what the Library shows now, by name. */
async function removeShown(...names: readonly string[]): Promise<ContributedRouteResponse> {
  const { items } = await library();
  return remove(names.map((n) => shown(items.find((i) => i.name === n) as FrameItem)));
}
const why = (r: ContributedRouteResponse) => (r.body as { failed: { item: string; error: string }[] }).failed.map((f) => [f.item, f.error]);
const said = (r: ContributedRouteResponse) => [r.status, (r.body as { error?: string }).error];
const trash = (): readonly string[] => readdirSync(join(home, ".Trash")).sort();
const told = () => events(env.store).filter((e) => /^frame_(trash|project_(unlisted|returned))/.test(e.kind)).map((e) => e.kind);
const MUG = "made:photo:mug";

describe("a delete", () => {
  it("moves only each thing's own folder to the Trash, whole, and takes it out of the Library", async () => {
    made(SHARED_DIR, thing("mug"), thing("cat", { type: "gif" }), thing("short", { type: "film" }), thing("stays"));
    const film = await project("Red umbrella");
    made("red-umbrella", thing("poster"), thing("end"));
    const blog = ((await call("POST", "/frame/library/folders", { name: "Blog" })).body as { id: number }).id;
    await call("PUT", "/frame/library/place", { items: [MUG], folder: blog });
    expect((await removeShown("mug", "cat", "short", "Red umbrella")).body).toEqual({ deleted: [MUG, "made:gif:cat", "made:film:short", `project:${film}`], failed: [] });
    expect(trash()).toEqual(["cat", "mug", "red-umbrella", "short"]);
    expect(readdirSync(join(home, ".Trash", "red-umbrella", "frame-work")).sort()).toEqual(["end", "poster"]);
    expect(readdirSync(at()).sort()).toEqual([SHARED_DIR]);
    expect(readdirSync(at(SHARED_DIR, "frame-work"))).toEqual(["stays"]);
    expect(env.store.prepare("SELECT (SELECT COUNT(*) FROM frame_filed) + (SELECT COUNT(*) FROM frame_projects) AS n").get()).toEqual({ n: 0 });
    expect(told().filter((k) => k === "frame_trash_started")).toHaveLength(4);
    expect(told().filter((k) => k === "frame_trashed")).toHaveLength(4);
  });

  it("takes one thing out of a film and leaves the film", async () => {
    const film = await project("Red umbrella");
    made("red-umbrella", thing("poster"), thing("end"));
    const inside = (await call("GET", "/frame/projects/:id", undefined, { id: film })).body as { items: FrameItem[] };
    expect((await remove([shown(inside.items[0] as FrameItem)])).body).toMatchObject({ deleted: [`in:${film}:photo:poster`], failed: [] });
    expect([trash(), readdirSync(at("red-umbrella", "frame-work"))]).toEqual([["poster"], ["end"]]);
  });

  it("never takes the place of something already in the Trash", async () => {
    mkdirSync(join(home, ".Trash", "mug"));
    made(SHARED_DIR, thing("mug"));
    await removeShown("mug");
    expect(trash()).toEqual(["mug", "mug 2027-01-01T10-00-00-000Z"]);
  });

  it("is refused to a session, the command line and a caller without a name, and nobody can say it", async () => {
    made(SHARED_DIR, thing("mug"));
    for (const client of ["session", "cli", null] as const) expect(said(await remove([THING(MUG)], { client }))).toEqual([403, "owner_only"]);
    expect([trash(), told()]).toEqual([[], []]);
    expect(JSON.stringify(VOICE_CARDS)).not.toMatch(/frame/i);
  });

  it("does nothing while everything is stopped, also when it was stopped in between", async () => {
    made(SHARED_DIR, thing("mug"), thing("cat"));
    expect(said(await remove([THING(MUG)], { stopped: [true] }))).toEqual([409, "kill_switch_engaged"]);
    expect(why(await remove([THING(MUG)], { stopped: [false, true] }))).toEqual([[MUG, "kill_switch_engaged"]]);
    expect(trash()).toEqual([]);
    const half = await remove([THING(MUG), THING("made:photo:cat")], { stopped: [false, false, true] });
    expect(half.body).toMatchObject({ deleted: [MUG], failed: [{ item: "made:photo:cat", error: "kill_switch_engaged" }] });
  });

  it("takes no path, nothing that isn't listed, and not too much", async () => {
    made(SHARED_DIR, thing("mug"), thing("..", { type: null }), thing("a/b", { type: null }));
    mkdirSync(at(SHARED_DIR, "frame-work", "hidden"));
    const ids = ["made:photo:hidden", "made:gif:mug", "made:photo:../mug", "made:photo:", "project:0", "project:99", "project:../x", "in:99:photo:mug", SHARED_DIR, "", "made:photo:mug\n"];
    expect(why(await remove(ids.map((id) => THING(id))))).toEqual(ids.map((id) => [id, "item_not_found"]));
    expect(why(await remove([THING("made:unknown:.."), THING("made:unknown:a/b")])).map(([, e]) => e)).toEqual(["odd_name", "odd_name"]);
    for (const body of [undefined, [], [THING(MUG), THING(MUG)], [{ item: MUG }], [{ ...THING(MUG), path: "/tmp" }], [{ ...THING(MUG), approved: -1 }], Array.from({ length: 201 }, (_, i) => THING(`project:${i + 1}`))]) expect(said(await remove(body as never))).toEqual([400, "invalid_body"]);
    env.store.prepare("INSERT INTO frame_projects (kind, name, name_key, dir, created_at) VALUES ('film', 'x', 'x', ?, ?)").run(SHARED_DIR, NOW);
    expect(why(await remove([shown({ id: "project:1", inside: { made: 3, waiting: 0 }, approved: 0, gone: false })]))).toEqual([["project:1", "item_not_found"]]);
    expect(trash()).toEqual([]);
  });

  it("goes through no link, whatever step of the way it is", async () => {
    made(SHARED_DIR, thing("mug"));
    await project("Red umbrella");
    const other = join(home, "elsewhere");
    for (const [path, name] of [[at(SHARED_DIR, "frame-work", "mug"), "mug"], [at(SHARED_DIR, "frame-work"), "mug"], [at("red-umbrella"), "Red umbrella"]] as const) {
      const before = shown((await library()).items.find((i) => i.name === name) as FrameItem);
      renameSync(path, other);
      symlinkSync(other, path);
      expect(why(await remove([{ ...before, gone: false }])).map(([, e]) => e)).toEqual(["linked"]);
      // A link is not a missing folder either.
      if (name === "Red umbrella") expect(why(await remove([{ ...before, gone: true }])).map(([, e]) => e)).toEqual(["linked"]);
      unlinkSync(path);
      renameSync(other, path);
    }
    expect([trash(), told()]).toEqual([[], []]);
  });

  it("leaves what is being made now, and takes what was left unfinished", async () => {
    made(SHARED_DIR, thing("mug", { who: "working" }), thing("old", { who: "working" }), thing("new", { who: "working", changed: "2027-01-01T09:50:00Z" }));
    const film = await project("Red umbrella");
    made("red-umbrella", thing("poster"), thing("shot", { who: "working" }));
    const now = new Date(NOW);
    utimesSync(at(SHARED_DIR, "frame-work", "mug", "v1.png"), now, now);
    utimesSync(at("red-umbrella", "frame-work", "shot", "v1.png"), now, now);
    expect(why(await removeShown("mug", "old", "new", "Red umbrella"))).toEqual([[MUG, "being_made"], ["made:photo:new", "being_made"], [`project:${film}`, "being_made"]]);
    expect(trash()).toEqual(["old"]);
    // Without Frame nobody can say who is at work in it: what changed just now stays, and an empty one can go.
    installed(undefined, "0.4.0");
    await project("Empty");
    expect(why(await removeShown("Red umbrella", "Empty"))).toEqual([[`project:${film}`, "being_made"]]);
  });

  /** What Studio noted of a still it makes or made itself (D341). */
  const making = (name: string, status: string, changed = NOW): void => void env.store.prepare("INSERT INTO frame_makes (idea, status, name, message, started_at, changed_at) VALUES ('a mug', ?, ?, 'Grok stopped', ?, ?)").run(status, name, changed, changed);
  const justNow = (name: string, when = NOW): void => utimesSync(at(SHARED_DIR, "frame-work", name, "v1.png"), new Date(when), new Date(when));

  it("leaves what Studio itself is working on, whatever Frame says of it and however old its files are", async () => {
    made(SHARED_DIR, thing("mug"), thing("cat", { who: "working" }), thing("dog"), thing("odd", { type: null }));
    making("mug", "looking");
    making("cat", "making");
    making("odd", "making");
    expect((await removeShown("mug", "cat", "dog")).body).toMatchObject({ deleted: ["made:photo:dog"], failed: [MUG, "made:photo:cat"].map((item) => ({ item, error: "being_made", message: "it's being made right now. Try again when that has finished" })) });
    expect(why(await remove([THING("made:unknown:odd")]))).toEqual([["made:unknown:odd", "being_made"]]);
    expect(trash()).toEqual(["dog"]);
    // A film's own still with that name is another thing.
    const film = await project("Red umbrella");
    made("red-umbrella", thing("mug"));
    expect((await remove([THING(`in:${film}:photo:mug`)])).body).toMatchObject({ failed: [] });
    expect(makingOf(env.store, "mug")).toMatchObject({ status: "looking" });
  });

  it("looks again right before the move whether Studio has begun on it", async () => {
    made(SHARED_DIR, thing("mug", { who: "working" }));
    making("mug", "failed");
    let asks = 0;
    const killSwitch = { state: () => {
      if (++asks === 2) env.store.prepare("UPDATE frame_makes SET status = 'making'").run();
      return { engaged: false };
    } };
    const route = routes.find((r) => r.path === "/frame/library/delete") as ContributedRoute;
    const answer = await route.handler({ params: {}, query: {}, body: { items: [THING(MUG)] }, store: env.store, now: env.now, killSwitch, caller: { client: "app" } } as unknown as ContributedRouteRequest);
    expect(asks).toBe(2);
    expect([why(answer), trash()]).toEqual([[[MUG, "being_made"]], []]);
  });

  it("takes a still at once whose making has ended, unless something changed since, or Studio was stopped in the middle", async () => {
    const names = ["failed", "stopped", "done", "lost", "later", "elsewhere"];
    made(SHARED_DIR, ...names.map((n) => thing(n, { who: "working", changed: "2027-01-01T09:58:00Z" })));
    for (const n of names) justNow(n, "2027-01-01T09:58:00Z");
    for (const n of ["failed", "stopped", "done", "lost"]) making(n, n, "2027-01-01T09:59:00.000Z");
    making("later", "failed", "2027-01-01T09:57:00.000Z");
    expect(why(await removeShown(...names)).map(([id]) => id)).toEqual(["made:photo:lost", "made:photo:later", "made:photo:elsewhere"]);
    expect(trash()).toEqual(["done", "failed", "stopped"]);
  });

  it("lets a new still with the same name begin without what was said of the deleted one", async () => {
    made(SHARED_DIR, thing("mug"));
    making("mug", "failed");
    expect(makingOf(env.store, "mug")).toMatchObject({ message: "Grok stopped" });
    await removeShown("mug");
    expect(makingOf(env.store, "mug")).toBeNull();
    // What was made stays on record.
    expect(env.store.prepare("SELECT status, message FROM frame_makes").all()).toEqual([{ status: "failed", message: "Grok stopped" }]);
  });

  it("asks again when what was shown isn't so any more", async () => {
    made(SHARED_DIR, thing("mug", { who: "done" }));
    await project("Red umbrella");
    made("red-umbrella", thing("poster"));
    const film = shown((await library()).items[0] as FrameItem);
    made("red-umbrella", thing("poster"), thing("end"));
    expect(why(await remove([film, THING(MUG, 0)])).map(([, e]) => e)).toEqual(["changed", "changed"]);
    // It was said to be missing, and it isn't.
    expect(why(await remove([{ ...film, made: 2, gone: true }])).map(([, e]) => e)).toEqual(["changed"]);
    expect(trash()).toEqual([]);
  });

  it("counts an approval: Frame's, or one from a press here, until the thing is deleted", async () => {
    made(SHARED_DIR, thing("mug"), thing("cat", { type: "gif", who: "done" }), thing("cup", { who: "working", do: "finish" }));
    await project("Red umbrella");
    made("red-umbrella", thing("poster", { who: "done" }), thing("end"));
    appendEvent(env.store, "frame_approved", NO_REF, { item: MUG }, NOW);
    expect((await library()).items.map((i) => [i.name, i.approved])).toEqual([["Red umbrella", 1], ["mug", 1], ["cat", 1], ["cup", 1]]);
    await removeShown("mug");
    made(SHARED_DIR, thing("mug"));
    expect((await library()).items.map((i) => [i.name, i.approved])).toEqual([["Red umbrella", 1], ["mug", 0]]);
  });

  it("does the others when one can't go, and says why", async () => {
    made(SHARED_DIR, thing("mug"), thing("cat"), thing("boat"));
    move.before = () => {
      throw Object.assign(new Error("no"), { code: "EPERM" });
    };
    const r = await removeShown("mug", "cat", "boat");
    expect(r.body).toEqual({ deleted: ["made:photo:cat", "made:photo:boat"], failed: [{ item: MUG, error: "not_moved", message: "your computer didn't let Studio move it to the Trash" }] });
    expect(existsSync(at(SHARED_DIR, "frame-work", "mug", "v1.png"))).toBe(true);
    expect(told().slice(0, 2)).toEqual(["frame_trash_started", "frame_trash_failed"]);
  });

  it("with many films and a slow Frame, asks a few at a time, stops in time, and says what was left over", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const films: unknown[] = [];
      for (let i = 0; i < 200; i++) films.push(shown({ id: `project:${await project(`Film ${i}`)}`, inside: { made: 0, waiting: 0 }, approved: 0, gone: false }));
      const asked: string[] = [];
      let now = 0;
      let most = 0;
      const answer = { ok: true, text: '{"format":1,"ok":true,"projects":[]}', reason: "" };
      // Each answer comes at the last moment before Studio would give up on it.
      const runner = (_program: string, _args: readonly string[], cwd: string) =>
        new Promise<typeof answer>((done) => {
          asked.push(cwd);
          most = Math.max(most, ++now);
          setTimeout(() => {
            now -= 1;
            done(answer);
          }, TIMEOUT_MS);
        });
      routes = createFrameLibraryRoutes({ home, runner });
      const began = performance.now();
      let over: number | undefined;
      const going = remove(films).then((r) => {
        over = performance.now() - began;
        return r;
      });
      await vi.advanceTimersByTimeAsync(201 * TIMEOUT_MS);
      const { deleted, failed } = (await going).body as { deleted: string[]; failed: { item: string; error: string; message: string }[] };
      expect(over).toBeLessThanOrEqual(START_UNTIL_MS + TIMEOUT_MS + COUNT_LIMITS.ms);
      expect(most).toBe(4);
      expect(new Set(asked).size).toBe(asked.length);
      expect(deleted).toHaveLength((START_UNTIL_MS / TIMEOUT_MS) * 4);
      expect([deleted.length + failed.length, trash().length, asked.length]).toEqual([200, deleted.length, deleted.length]);
      expect(new Set(failed.map((f) => `${f.error}: ${f.message}`))).toEqual(new Set(["no_time: there was no time left for it. Delete it again"]));
      // What was left over is as it was, so the next press goes on with it.
      expect(env.store.prepare("SELECT COUNT(*) AS n FROM frame_projects").get()).toEqual({ n: failed.length });
      expect(told().filter((k) => k === "frame_trash_started")).toHaveLength(deleted.length);
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts back what another program had put in its place in that instant", async () => {
    made(SHARED_DIR, thing("mug"));
    move.before = (from) => {
      renameSync(from, join(home, "mine"));
      mkdirSync(from);
      writeFileSync(join(from, "other.txt"), "other");
    };
    expect(why(await removeShown("mug"))).toEqual([[MUG, "not_moved"]]);
    expect([trash(), readdirSync(at(SHARED_DIR, "frame-work", "mug"))]).toEqual([[], ["other.txt"]]);
  });

  it("deletes nothing where there is no Trash to use, and the Library says so", async () => {
    made(SHARED_DIR, thing("mug"));
    await project("Gone");
    rmSync(at("gone"), { recursive: true });
    const other = join(home, "other-trash");
    mkdirSync(other);
    for (const [folder, words] of [[null, "Recycle Bin"], [join(home, "none"), "can't find"], [join(home, "trash-link"), "can't find"]] as const) {
      if (folder?.endsWith("link")) symlinkSync(other, folder);
      routes = createFrameLibraryRoutes({ home, trash: folder });
      expect((await library()).no_trash).toContain(words);
      expect(why(await removeShown("mug"))).toEqual([[MUG, "no_trash"]]);
    }
    expect(existsSync(at(SHARED_DIR, "frame-work", "mug"))).toBe(true);
    // Taking a missing film off the list needs no Trash.
    expect((await removeShown("Gone")).body).toMatchObject({ deleted: ["project:1"] });
    expect(told()).toEqual(["frame_project_unlisted"]);
  });
});

describe("when the kernel stops in between", () => {
  const started = (item: string, folder: string, to: string, path: string, project: unknown = null): void => {
    const { ino, dev } = statSync(path);
    appendEvent(env.store, "frame_trash_started", NO_REF, { item, name: "x", kind: "film", folder, to, ino, dev, project }, NOW);
  };
  const row = () => env.store.prepare("SELECT * FROM frame_projects").get();

  it("finishes the record of a folder that is in the Trash, once", async () => {
    await project("Red umbrella");
    started("project:1", "Frame/red-umbrella", "red-umbrella", at("red-umbrella"), row());
    renameSync(at("red-umbrella"), join(home, ".Trash", "red-umbrella"));
    env.restart();
    expect((await library({ client: "session" })).items).toEqual([]);
    await library();
    expect(told()).toEqual(["frame_trash_started", "frame_trashed"]);
  });

  it("says that nothing was moved when the folder is still there", async () => {
    await project("Red umbrella");
    started("project:1", "Frame/red-umbrella", "red-umbrella", at("red-umbrella"), row());
    env.restart();
    expect((await library()).items).toMatchObject([{ name: "Red umbrella", gone: false }]);
    expect(events(env.store).at(-1)).toMatchObject({ kind: "frame_trash_failed", payload: { reason: "Studio stopped before it was moved" } });
  });

  it("keeps a film as missing when its folder is nowhere, and the owner can take it off the list", async () => {
    await project("Red umbrella");
    started("project:1", "Frame/red-umbrella", "red-umbrella", at("red-umbrella"), row());
    rmSync(at("red-umbrella"), { recursive: true });
    env.restart();
    expect((await library()).items).toMatchObject([{ gone: true, size: null }]);
    expect((await removeShown("Red umbrella")).body).toMatchObject({ deleted: ["project:1"] });
    expect([(await library()).items, trash()]).toEqual([[], []]);
  });

  it("notes a move later that couldn't be noted at once, and says so", async () => {
    await project("Red umbrella");
    env.store.prepare("CREATE TRIGGER no_delete BEFORE DELETE ON frame_projects BEGIN SELECT RAISE(ABORT, 'no'); END").run();
    expect(why(await removeShown("Red umbrella"))).toEqual([["project:1", "not_noted"]]);
    expect(trash()).toEqual(["red-umbrella"]);
    env.store.prepare("DROP TRIGGER no_delete").run();
    expect((await library()).items).toEqual([]);
    expect(told()).toEqual(["frame_trash_started", "frame_trashed"]);
  });
});

it("a film dragged back out of the Trash is listed again as it was, and only the owner's page lists it", async () => {
  await project("Red umbrella");
  const blog = ((await call("POST", "/frame/library/folders", { name: "Blog" })).body as { id: number }).id;
  await call("PUT", "/frame/library/place", { items: ["project:1"], folder: blog });
  await removeShown("Red umbrella");
  await call("POST", "/frame/projects", { kind: "series", name: "red umbrella" });
  // The new one has the old folder's name, so the old one can't be told from it.
  expect((await library()).items.map((i) => i.id)).toEqual(["project:2"]);
  await removeShown("red umbrella");
  renameSync(join(home, ".Trash", "red-umbrella"), at("red-umbrella"));
  expect((await library({ client: "session" })).items).toEqual([]);
  expect((await library()).items).toMatchObject([{ id: "project:2", kind: "series", name: "red umbrella" }]);
  await library();
  expect(told().filter((k) => k === "frame_project_returned")).toHaveLength(1);
});

it("says how much room each thing takes, and a film with all that is in it", async () => {
  made(SHARED_DIR, thing("mug"), thing("..", { type: null }));
  await project("Red umbrella");
  made("red-umbrella", thing("poster"), thing("end"));
  writeFileSync(at("red-umbrella", "places.json"), Buffer.alloc(500));
  await vi.waitFor(async () => expect((await library()).items.map((i) => [i.name, i.size?.more])).toEqual([["Red umbrella", false], ["mug", false], ["..", true]]));
  const { items } = await library();
  expect(items[1]?.size?.bytes).toBe(1000);
  expect(items[0]?.size?.bytes).toBe(2500 + statSync(at("red-umbrella", "answer.json")).size);
  const inside = (await call("GET", "/frame/projects/:id", undefined, { id: 1 })).body as { items: FrameItem[] };
  expect(inside.items.map((i) => i.size?.bytes)).toEqual([1000, 1000]);
});
