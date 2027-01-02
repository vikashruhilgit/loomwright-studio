// The Library of what Frame makes (D339): the owner's folders, and a folder on disk for each film or series.
//
//   GET    /frame/library               {folders, items, made}
//   POST   /frame/library/folders       {name}            a Library folder
//   PUT    /frame/library/folders/:id   {name}
//   DELETE /frame/library/folders/:id                     what was in it is in no folder again; nothing else changes
//   PUT    /frame/library/place         {items, folder}   put things in a folder, or in none (`null`); it says which it couldn't
//   POST   /frame/library/delete        move things to the computer's Trash: `./frame-trash.ts` (D342)
//   POST   /frame/projects              {kind, name}      a film or series, with a folder of its own under `~/Frame`
//   PUT    /frame/projects/:id          {name}            the name on show, never the folder on disk
//   GET    /frame/projects/:id          {…, items, made}  what is in one film or series
//   and one thing, its pictures and Approve: `./frame-thing.ts`, one film: `./frame-film.ts`, and playing: `./frame-clips.ts`
//
// Studio arranges and Frame makes (D338). Folders, names and order are rows in Studio's store. What was made is asked of
// Frame's own `frame status --json`, one folder at a time: only the pictures it lists are read (D340). A Library folder isn't one on
// disk, so putting something in it can't break a project.
//
// Each thing comes with the room it takes on the disk (`./frame-sizes.ts`, D342).
//
// Every change is the owner's: a session is refused. No path comes from a request or is taken from Frame's answer. A
// project's folder is made once, under a name this file builds, and a link is never followed: neither `~/Frame` nor a
// folder in it may be one.
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { SHARED_DIR, answerOf, frameDesk, isObject, isRealDir } from "./frame-ask.js";
import type { FrameAskDeps, FrameMade } from "./frame-ask.js";
import { createFrameClipRoutes } from "./frame-clips.js";
import { createFrameFilmRoutes } from "./frame-film.js";
import { PictureShelf, filmFolders } from "./frame-pictures.js";
import type { ListedPicture } from "./frame-pictures.js";
import { FrameSizes, NO_COUNT } from "./frame-sizes.js";
import type { FrameSize, SizeWanted } from "./frame-sizes.js";
import { MOST_AT_ONCE, approvedItems, createFrameTrash, isApproved } from "./frame-trash.js";
import type { FrameFailed } from "./frame-trash.js";
import { THING_NAME, createFrameThingRoutes } from "./frame-thing.js";

/** What is asked of Frame. A constant: nothing from a request is added. */
export const FRAME_STATUS_ARGS: readonly string[] = Object.freeze(["status", "--json"]);
const AT_ONCE = 4;
const LONGEST_NAME = 60;

export type FrameProjectKind = "film" | "series";
/** `unknown`: Frame can't tell, because the thing is broken. */
export type FrameItemKind = "still" | "moving" | FrameProjectKind | "unknown";
/** Who acts next, as Frame says it: the AI, the owner, nobody, or it can't be read. */
export type FrameWho = "working" | "waiting" | "done" | "broken";
/** `approved`: the owner said yes, and the AI has only the finished file to make. */
export type FrameSays = FrameWho | "approved";

export interface FrameItem {
  /** `project:<id>`, `made:<type>:<name>` for a thing of its own, or `in:<project>:<type>:<name>` for one in a film or series. */
  readonly id: string;
  readonly kind: FrameItemKind;
  readonly name: string;
  readonly folder: number | null;
  /** When it last changed, or when a project with nothing in it yet was named. */
  readonly at: string | null;
  /** Null for a project. */
  readonly who: FrameSays | null;
  /** The key of its picture. A project shows its newest. Null: there is none to show. */
  readonly picture: string | null;
  /** Its finished GIF, by the key of a picture, or its finished clip or film, by the key of a clip (D345). Null: there is none that is still right. */
  readonly moving: { readonly kind: "gif" | "clip"; readonly key: string } | null;
  /** For a project: how many things were made in it, and how many wait for the owner. Null: Frame couldn't be asked. */
  readonly inside: { readonly made: number; readonly waiting: number } | null;
  /** Its folder on disk isn't there any more. */
  readonly gone: boolean;
  /** How many approved things go if it goes: 1 or 0 for a thing of its own. */
  readonly approved: number;
  /** The room its whole folder takes. Null: it isn't counted yet, or a project's folder is missing. */
  readonly size: FrameSize | null;
}

export interface FrameLibraryView {
  readonly folders: readonly { readonly id: number; readonly name: string }[];
  readonly items: readonly FrameItem[];
  readonly made: FrameMade;
  /** Why nothing can be moved to the Trash on this computer. Null: it can. */
  readonly no_trash: string | null;
}

export interface ProjectRow {
  readonly id: number;
  readonly kind: FrameProjectKind;
  readonly name: string;
  readonly name_key: string;
  readonly dir: string;
  readonly folder_id: number | null;
  readonly created_at: string;
}

export interface Made {
  readonly name: string;
  readonly type: "photo" | "gif" | "clip" | "film" | null;
  readonly who: FrameWho;
  /** The owner said yes, and only the finished file is still to be made. */
  readonly approved: boolean;
  readonly picture: string | null;
  /** That picture's fingerprint, from a Frame that gives one (0.6.0). */
  readonly sha: string | null;
  readonly changed: string | null;
  /** The finished file, if nothing has changed since it was made. */
  readonly finished: { readonly file: string; readonly sha: string } | null;
}

const KIND_OF = { photo: "still", gif: "moving", clip: "moving", film: "film" } as const;
const SHA = /^[0-9a-f]{64}$/;
const WHO: readonly unknown[] = ["working", "waiting", "done", "broken"];

/** What one folder's answer lists, or why it can't be used. One entry nobody can read spoils the answer: a short list would look whole. */
export function readAnswer(text: string): readonly Made[] | string {
  const value = answerOf(text);
  if (typeof value === "string") return value;
  if (value.ok !== true || !Array.isArray(value.projects)) return "its answer has no list";
  const made: Made[] = [];
  for (const p of value.projects as readonly unknown[]) {
    if (!isObject(p) || typeof p.name !== "string" || p.name === "" || p.name.length > 200) return "one thing in its answer has no name";
    const known = p.type === null || (typeof p.type === "string" && Object.hasOwn(KIND_OF, p.type));
    if (!known || !WHO.includes(p.who)) return `its answer says something of ${p.name} that this Studio doesn't know`;
    const at = typeof p.changed === "string" ? Date.parse(p.changed) : Number.NaN;
    const done = isObject(p.finished) && p.finished.current === true && typeof p.finished.file === "string" && typeof p.finished.sha === "string" && SHA.test(p.finished.sha) ? { file: p.finished.file, sha: p.finished.sha } : null;
    made.push({ finished: done, name: p.name, type: p.type as Made["type"], who: p.who as FrameWho, approved: p.do === "finish" && p.who === "working", picture: typeof p.picture === "string" && p.picture !== "" ? p.picture : null, sha: typeof p.picture_sha === "string" && SHA.test(p.picture_sha) ? p.picture_sha : null, changed: Number.isNaN(at) ? null : new Date(at).toISOString() });
  }
  return made;
}

/** A name as the owner gave it, tidied, or null if it can't be one. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1000) return null;
  const name = value.normalize("NFC").trim().replace(/ +/g, " ");
  return name === "" || [...name].length > LONGEST_NAME || /[\p{C}\p{Zl}\p{Zp}]/u.test(name) ? null : name;
}
const keyOf = (name: string): string => name.normalize("NFKC").toLowerCase();

const refused = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });
const INVALID = refused(400, "invalid_body", "that isn't something the Library can do");
const INVALID_NAME = refused(400, "invalid_name", `a name has 1 to ${LONGEST_NAME} letters, on one line`);
const NO_SESSION = refused(403, "session_refused", "the Library is the owner's to arrange: a session can't change it");
const NO_CLI = refused(403, "owner_only", "only the owner moves something, in Studio's own window");
const NO_FOLDER = refused(404, "folder_not_found", "that folder isn't there any more");
const NO_ITEM = refused(404, "item_not_found", "that isn't in the Library any more");
const FOLDER_TAKEN = refused(409, "name_taken", "you already have a folder with that name");
const PROJECT_TAKEN = refused(409, "name_taken", "a film or series already has that name");

/** The body, if it has exactly these fields. */
function bodyOf<K extends string>(body: unknown, ...fields: readonly K[]): Readonly<Record<K, unknown>> | null {
  return isObject(body) && Object.keys(body).length === fields.length && fields.every((f) => Object.hasOwn(body, f)) ? (body as Readonly<Record<K, unknown>>) : null;
}
const idOf = (value: string | undefined): number => (value !== undefined && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : 0);

export function createFrameLibraryRoutes(deps: FrameAskDeps = {}): readonly ContributedRoute[] {
  const desk = frameDesk(deps);
  const { root, isThere, asker } = desk;
  const shelf = new PictureShelf();
  const clips = new PictureShelf();

  const projects = (store: Store): readonly ProjectRow[] => store.prepare<[], ProjectRow>("SELECT id, kind, name, name_key, dir, folder_id, created_at FROM frame_projects ORDER BY id").all();
  const hasFolder = (store: Store, id: number): boolean => store.prepare("SELECT 1 FROM frame_folders WHERE id = ?").get(id) !== undefined;
  const taken = (store: Store, table: "frame_folders" | "frame_projects", name: string, but = 0): boolean => store.prepare(`SELECT 1 FROM ${table} WHERE name_key = ? AND id <> ?`).get(keyOf(name), but) !== undefined;

  /** What was made in one folder under `~/Frame`. A folder that isn't there has nothing in it. */
  async function madeIn(program: string, dir: string): Promise<readonly Made[] | string> {
    if (!isThere(dir)) return [];
    const r = await desk.run(program, dir, FRAME_STATUS_ARGS);
    return r.ok ? readAnswer(r.text) : r.reason;
  }

  const thingId = (m: Made, project?: number): string => `${project === undefined ? "made" : `in:${project}`}:${m.type ?? "unknown"}:${m.name}`;
  const says = (m: Made): FrameSays => (m.approved ? "approved" : m.who);
  const foldersOf = (m: Made): readonly string[] => (m.type === "film" ? filmFolders(m.name) : [`frame-work/${m.name}`]);
  /** The keys of a folder's pictures, in the order of its things. What many things share, as films do `assets`, needs a fingerprint. */
  const picturesOf = (dir: string, list: readonly Made[]): readonly (string | null)[] =>
    shelf.put(`folder:${dir}`, list.map((m): ListedPicture | null => (m.picture === null || m.type === null || !THING_NAME.test(m.name) || (m.type === "film" && m.sha === null) ? null : { dir, folders: foldersOf(m), file: m.picture, mark: m.sha ?? m.changed ?? "", sha: m.sha })));
  /** What of a folder's things moves, in the order of its things. */
  const movingOf = (dir: string, list: readonly Made[]): readonly FrameItem["moving"][] => {
    const listed = (on: PictureShelf, type: (m: Made) => boolean): readonly (string | null)[] =>
      on.put(`moving:${dir}`, list.map((m): ListedPicture | null => (m.finished === null || !type(m) || !THING_NAME.test(m.name) ? null : { dir, folders: foldersOf(m), file: m.finished.file, mark: m.finished.sha, sha: m.finished.sha })));
    const gifs = listed(shelf, (m) => m.type === "gif");
    const films = listed(clips, (m) => m.type === "clip" || m.type === "film");
    return list.map((_, i) => {
      const [gif, clip] = [gifs[i] ?? null, films[i] ?? null];
      return gif !== null ? { kind: "gif", key: gif } : clip !== null ? { kind: "clip", key: clip } : null;
    });
  };
  const bin = createFrameTrash(deps, { ...desk, madeIn, thingId });
  const sizes = new FrameSizes(desk.home);
  const markOf = (list: readonly Made[]): string => JSON.stringify(list.map((m) => [m.type, m.name, m.who, m.changed]));
  const sizeOfProject = (dir: string, list: readonly Made[] | null): SizeWanted => ({ steps: [desk.rootName, dir], mark: list === null ? "" : markOf(list) });
  const sizeOfThing = (dir: string, m: Made): SizeWanted => ({ steps: [desk.rootName, dir, m.type === "film" ? "stories" : "frame-work", m.name], mark: markOf([m]) });
  /** A folder's things. One with a name Studio can't use as a folder's has no size. */
  const itemsOf = async (dir: string, list: readonly Made[], approved: ReadonlySet<string>, folderOf: (id: string) => number | null, project?: number): Promise<readonly FrameItem[]> => {
    const pictures = picturesOf(dir, list);
    const moving = movingOf(dir, list);
    const named = list.filter((m) => THING_NAME.test(m.name));
    const counts = await sizes.of(named.map((m) => sizeOfThing(dir, m)));
    const known = new Map(named.map((m, i) => [m, counts[i] ?? null]));
    return list.map((m, i) => {
      const id = thingId(m, project);
      return { id, kind: m.type === null ? "unknown" : KIND_OF[m.type], name: m.name, folder: folderOf(id), at: m.changed, who: says(m), picture: pictures[i] ?? null, moving: moving[i] ?? null, inside: null, gone: false, approved: isApproved(m, id, approved) ? 1 : 0, size: known.has(m) ? (known.get(m) ?? null) : NO_COUNT };
    });
  };

  async function view({ store, now, caller }: ContributedRouteRequest): Promise<FrameLibraryView> {
    bin.settle(store, now());
    // Only for the owner's own page: a session's look changes nothing.
    if (caller?.client === "app") bin.bringBack(store, now());
    const ask = asker();
    const answers = new Map<string, readonly Made[] | string>();
    if ("program" in ask) {
      const queue = [SHARED_DIR, ...projects(store).map((p) => p.dir)];
      const next = async (): Promise<void> => {
        for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) answers.set(dir, await madeIn(ask.program, dir));
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
    }
    // The rows are read after Frame has answered, so a change made meanwhile shows.
    const filed = new Map(store.prepare<[], { thing: string; folder_id: number }>("SELECT thing, folder_id FROM frame_filed").all().map((r) => [r.thing, r.folder_id]));
    const rows = projects(store);
    const approved = approvedItems(store);
    const listOf = (dir: string): readonly Made[] | null => {
      const made = answers.get(dir);
      return typeof made === "object" ? made : null;
    };
    const [loose, known] = await Promise.all([itemsOf(SHARED_DIR, listOf(SHARED_DIR) ?? [], approved, (id) => filed.get(id) ?? null), sizes.of(rows.map((p) => sizeOfProject(p.dir, listOf(p.dir))))]);
    const items: FrameItem[] = rows.map((p, n) => {
      const list = listOf(p.dir);
      const at = (list ?? []).reduce((newest, m) => (m.changed !== null && m.changed > newest ? m.changed : newest), p.created_at);
      const inside = list === null ? null : { made: list.length, waiting: list.filter((m) => m.who === "waiting").length };
      const pictures = list === null ? [] : picturesOf(p.dir, list);
      const newest = (list ?? []).reduce((best, m, i) => (pictures[i] != null && (best === -1 || (m.changed ?? "") > (list?.[best]?.changed ?? "")) ? i : best), -1);
      const gone = !isThere(p.dir);
      return { id: `project:${p.id}`, kind: p.kind, name: p.name, folder: p.folder_id, at, who: null, picture: pictures[newest] ?? null, moving: null, inside, gone, approved: (list ?? []).filter((m) => isApproved(m, thingId(m, p.id), approved)).length, size: gone ? null : (known[n] ?? null) };
    });
    items.push(...loose);
    const wrong = [...answers.values()].find((a): a is string => typeof a === "string");
    const folders = store.prepare<[], { id: number; name: string }>("SELECT id, name FROM frame_folders ORDER BY name_key").all();
    return { folders, items, made: "program" in ask ? { state: wrong === undefined ? "ok" : "failed", version: ask.version, reason: wrong ?? null } : ask, no_trash: bin.noTrash() };
  }

  /** What is in one film or series. */
  const inProject = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const row = req.store.prepare<[number], ProjectRow>("SELECT id, kind, name, name_key, dir, folder_id, created_at FROM frame_projects WHERE id = ?").get(idOf(req.params.id));
    if (row === undefined) return NO_ITEM;
    const ask = asker();
    const answer = "program" in ask ? await madeIn(ask.program, row.dir) : [];
    const list = typeof answer === "string" ? [] : answer;
    const items = await itemsOf(row.dir, list, approvedItems(req.store), () => null, row.id);
    const made: FrameMade = "program" in ask ? { state: typeof answer === "string" ? "failed" : "ok", version: ask.version, reason: typeof answer === "string" ? answer : null } : ask;
    return { status: 200, body: { id: row.id, kind: row.kind, name: row.name, gone: !isThere(row.dir), items, made, no_trash: bin.noTrash() } };
  };

  /** A change of the owner's: refused to a session before anything is read. */
  const owners =
    (change: (req: ContributedRouteRequest) => ContributedRouteResponse | Promise<ContributedRouteResponse>) =>
    async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> =>
      req.caller?.client === "session" ? NO_SESSION : change(req);
  const folderOf = (req: ContributedRouteRequest) => req.store.prepare<[number], { id: number; name: string }>("SELECT id, name FROM frame_folders WHERE id = ?").get(idOf(req.params.id));

  const addFolder = (req: ContributedRouteRequest): ContributedRouteResponse => {
    const body = bodyOf(req.body, "name");
    if (body === null) return INVALID;
    const name = cleanName(body.name);
    if (name === null) return INVALID_NAME;
    if (taken(req.store, "frame_folders", name)) return FOLDER_TAKEN;
    return req.store.transaction(() => {
      const id = Number(req.store.prepare("INSERT INTO frame_folders (name, name_key, created_at) VALUES (?, ?, ?)").run(name, keyOf(name), req.now().toISOString()).lastInsertRowid);
      appendEvent(req.store, "frame_folder_created", NO_REF, { name }, req.now().toISOString());
      return { status: 201, body: { id, name } };
    });
  };

  const renameFolder = (req: ContributedRouteRequest): ContributedRouteResponse => {
    const body = bodyOf(req.body, "name");
    if (body === null) return INVALID;
    const name = cleanName(body.name);
    if (name === null) return INVALID_NAME;
    const row = folderOf(req);
    if (row === undefined) return NO_FOLDER;
    if (taken(req.store, "frame_folders", name, row.id)) return FOLDER_TAKEN;
    return req.store.transaction(() => {
      req.store.prepare("UPDATE frame_folders SET name = ?, name_key = ? WHERE id = ?").run(name, keyOf(name), row.id);
      if (name !== row.name) appendEvent(req.store, "frame_folder_renamed", NO_REF, { before: row.name, name }, req.now().toISOString());
      return { status: 200, body: { id: row.id, name } };
    });
  };

  const removeFolder = (req: ContributedRouteRequest): ContributedRouteResponse => {
    if (req.body !== undefined && bodyOf(req.body) === null) return INVALID;
    const row = folderOf(req);
    if (row === undefined) return NO_FOLDER;
    return req.store.transaction(() => {
      req.store.prepare("UPDATE frame_projects SET folder_id = NULL WHERE folder_id = ?").run(row.id);
      req.store.prepare("DELETE FROM frame_filed WHERE folder_id = ?").run(row.id);
      req.store.prepare("DELETE FROM frame_folders WHERE id = ?").run(row.id);
      appendEvent(req.store, "frame_folder_removed", NO_REF, { name: row.name }, req.now().toISOString());
      return { status: 200, body: row };
    });
  };

  const place = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    if (req.caller?.client !== "app") return NO_CLI;
    const body = bodyOf(req.body, "items", "folder");
    if (body === null || !Array.isArray(body.items) || !(body.folder === null || (Number.isSafeInteger(body.folder) && (body.folder as number) > 0))) return INVALID;
    const items = body.items as readonly unknown[];
    if (items.length === 0 || items.length > MOST_AT_ONCE || new Set(items).size !== items.length || !items.every((i): i is string => typeof i === "string")) return INVALID;
    const folder = body.folder as number | null;
    if (folder !== null && !hasFolder(req.store, folder)) return NO_FOLDER;
    // Only something Frame lists now gets a row, so a made-up id never does.
    let listed: ReadonlyMap<string, string> | string = new Map();
    if (items.some((i) => !i.startsWith("project:"))) {
      const ask = asker();
      const made = "program" in ask ? await madeIn(ask.program, SHARED_DIR) : "it isn't here to ask, or is too old";
      listed = typeof made === "string" ? made : new Map(made.map((m) => [thingId(m), m.name]));
    }
    return req.store.transaction((): ContributedRouteResponse => {
      const { store } = req;
      // The folder can have gone while Frame was asked.
      const to = folder === null ? null : store.prepare<[number], { name: string }>("SELECT name FROM frame_folders WHERE id = ?").get(folder);
      if (to === undefined) return NO_FOLDER;
      const moved: string[] = [];
      const failed: FrameFailed[] = [];
      for (const item of items) {
        const project = item.startsWith("project:") ? store.prepare<[number], { name: string; folder_id: number | null }>("SELECT name, folder_id FROM frame_projects WHERE id = ?").get(idOf(item.slice(8))) : undefined;
        const name = project?.name ?? (typeof listed === "string" ? undefined : listed.get(item));
        if (name === undefined) {
          const unknown = typeof listed === "string" && !item.startsWith("project:");
          failed.push(unknown ? { item, error: "frame_unavailable", message: `Frame can't say what it made: ${listed as string}` } : { item, error: "item_not_found", message: "it isn't there any more" });
          continue;
        }
        const was = project === undefined ? (store.prepare<[string], { folder_id: number }>("SELECT folder_id FROM frame_filed WHERE thing = ?").get(item)?.folder_id ?? null) : project.folder_id;
        moved.push(item);
        if (was === folder) continue;
        if (project !== undefined) store.prepare("UPDATE frame_projects SET folder_id = ? WHERE id = ?").run(folder, idOf(item.slice(8)));
        else if (folder === null) store.prepare("DELETE FROM frame_filed WHERE thing = ?").run(item);
        else store.prepare("INSERT INTO frame_filed (thing, folder_id) VALUES (?, ?) ON CONFLICT(thing) DO UPDATE SET folder_id = excluded.folder_id").run(item, folder);
        appendEvent(store, "frame_moved", NO_REF, { item, name, folder: to?.name ?? null }, req.now().toISOString());
      }
      return { status: 200, body: { moved, failed } };
    });
  };

  /** Makes a new folder under `~/Frame` for a project and returns its name. Never one that was there already. */
  function makeDir(store: Store, kind: FrameProjectKind, name: string): string {
    const words = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "");
    const base = words === "" ? kind : words;
    const known = new Set(projects(store).map((p) => p.dir));
    for (let n = 1; n < 1000; n++) {
      const dir = n === 1 ? base : `${base}-${n}`;
      if (known.has(dir)) continue;
      try {
        mkdirSync(join(root, dir));
        return dir;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
    throw new Error("too many folders with that name");
  }

  const addProject = (req: ContributedRouteRequest): ContributedRouteResponse => {
    const body = bodyOf(req.body, "kind", "name");
    if (body === null || (body.kind !== "film" && body.kind !== "series")) return INVALID;
    const { kind } = body;
    const name = cleanName(body.name);
    if (name === null) return INVALID_NAME;
    if (taken(req.store, "frame_projects", name)) return PROJECT_TAKEN;
    let dir: string;
    try {
      try {
        mkdirSync(root);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      if (!isRealDir(root)) return refused(409, "frame_home_blocked", "something called Frame is already in your home folder, and it isn't an ordinary folder. Move it away, then try again");
      dir = makeDir(req.store, kind, name);
    } catch {
      return refused(500, "folder_failed", "Studio couldn't make a folder for it in your home folder");
    }
    try {
      return req.store.transaction(() => {
        const id = Number(req.store.prepare("INSERT INTO frame_projects (kind, name, name_key, dir, created_at) VALUES (?, ?, ?, ?, ?)").run(kind, name, keyOf(name), dir, req.now().toISOString()).lastInsertRowid);
        appendEvent(req.store, "frame_project_created", NO_REF, { kind, name }, req.now().toISOString());
        return { status: 201, body: { id, kind, name } };
      });
    } catch (err) {
      // It was made a moment ago and is empty. `rmdir` removes nothing else.
      rmdirSync(join(root, dir));
      throw err;
    }
  };

  const renameProject = (req: ContributedRouteRequest): ContributedRouteResponse => {
    const body = bodyOf(req.body, "name");
    if (body === null) return INVALID;
    const name = cleanName(body.name);
    if (name === null) return INVALID_NAME;
    const row = req.store.prepare<[number], { id: number; name: string; kind: FrameProjectKind }>("SELECT id, name, kind FROM frame_projects WHERE id = ?").get(idOf(req.params.id));
    if (row === undefined) return NO_ITEM;
    if (taken(req.store, "frame_projects", name, row.id)) return PROJECT_TAKEN;
    return req.store.transaction(() => {
      req.store.prepare("UPDATE frame_projects SET name = ?, name_key = ? WHERE id = ?").run(name, keyOf(name), row.id);
      if (name !== row.name) appendEvent(req.store, "frame_project_renamed", NO_REF, { kind: row.kind, before: row.name, name }, req.now().toISOString());
      return { status: 200, body: { id: row.id, kind: row.kind, name } };
    });
  };

  return Object.freeze([
    { method: "GET", path: "/frame/library", handler: async (req) => ({ status: 200, body: await view(req) }) },
    { method: "POST", path: "/frame/library/folders", handler: owners(addFolder) },
    { method: "PUT", path: "/frame/library/folders/:id", handler: owners(renameFolder) },
    { method: "DELETE", path: "/frame/library/folders/:id", handler: owners(removeFolder) },
    { method: "PUT", path: "/frame/library/place", handler: owners(place) },
    { method: "POST", path: "/frame/projects", handler: owners(addProject) },
    { method: "PUT", path: "/frame/projects/:id", handler: owners(renameProject) },
    { method: "GET", path: "/frame/projects/:id", handler: inProject },
    ...bin.routes,
    ...createFrameThingRoutes(desk, shelf, clips),
    ...createFrameFilmRoutes(desk, clips),
    ...createFrameClipRoutes(desk, clips),
  ] satisfies ContributedRoute[]);
}
