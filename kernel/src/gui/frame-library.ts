// The Library of what Frame makes (D339): the owner's folders, and a folder on disk for each film or series.
//
//   GET    /frame/library               {folders, items, made}
//   POST   /frame/library/folders       {name}            a Library folder
//   PUT    /frame/library/folders/:id   {name}
//   DELETE /frame/library/folders/:id                     what was in it is in no folder again; nothing else changes
//   PUT    /frame/library/place         {item, folder}    put one thing in a folder, or in none (`null`)
//   POST   /frame/projects              {kind, name}      a film or series, with a folder of its own under `~/Frame`
//   PUT    /frame/projects/:id          {name}            the name on show, never the folder on disk
//
// Studio arranges and Frame makes (D338). Folders, names and order are rows in Studio's store. What was made is asked of
// Frame's own `frame status --json`, one folder at a time: its files are never read here. A Library folder isn't one on
// disk, so putting something in it can't break a project.
//
// Every change is the owner's: a session is refused. No path comes from a request or is taken from Frame's answer. A
// project's folder is made once, under a name this file builds, and a link is never followed: neither `~/Frame` nor a
// folder in it may be one.
import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { defaultInstalledPluginsPath } from "../loomwright/active-install.js";
import { updateEnv } from "../loomwright/plugin-update.js";
import { isNewerRelease } from "../loomwright/update-state.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { locateFrame } from "./frame-install.js";
import type { FrameInstall } from "./frame-install.js";

/** Everything Frame makes is under this folder in the owner's home. */
export const FRAME_HOME = "Frame";
/** What belongs to no film or series. A project's folder can't get this name: theirs have no space. */
export const SHARED_DIR = "Everything else";
/** The first Frame that answers `status --json`. */
export const FIRST_LISTING_VERSION = "0.5.0";
/** What is asked of Frame. A constant: nothing from a request is added. */
export const FRAME_STATUS_ARGS: readonly string[] = Object.freeze(["status", "--json"]);
const ANSWER_FORMAT = 1;
const STATUS_TIMEOUT_MS = 15_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
const AT_ONCE = 4;
const LONGEST_NAME = 60;

export type FrameProjectKind = "film" | "series";
/** `unknown`: Frame can't tell, because the thing is broken. */
export type FrameItemKind = "still" | "moving" | FrameProjectKind | "unknown";
/** Who acts next, as Frame says it: the AI, the owner, nobody, or it can't be read. */
export type FrameWho = "working" | "waiting" | "done" | "broken";

export interface FrameItem {
  /** `project:<id>`, or `made:<type>:<name>` for a thing of its own. */
  readonly id: string;
  readonly kind: FrameItemKind;
  readonly name: string;
  readonly folder: number | null;
  /** When it last changed, or when a project with nothing in it yet was named. */
  readonly at: string | null;
  /** Null for a project. */
  readonly who: FrameWho | null;
  /** For a project: how many things were made in it, and how many wait for the owner. Null: Frame couldn't be asked. */
  readonly inside: { readonly made: number; readonly waiting: number } | null;
  /** Its folder on disk isn't there any more. */
  readonly gone: boolean;
}

/** Whether Frame could be asked what it made. `old`: an installed Frame from before it could answer. `failed`: it was asked, and `reason` says what went wrong. */
export interface FrameMade {
  readonly state: "ok" | "old" | "failed" | Exclude<FrameInstall["state"], "installed">;
  readonly version: string | null;
  readonly reason: string | null;
}

export interface FrameLibraryView {
  readonly folders: readonly { readonly id: number; readonly name: string }[];
  readonly items: readonly FrameItem[];
  readonly made: FrameMade;
}

export type StatusRunner = (program: string, cwd: string, env: NodeJS.ProcessEnv) => Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }>;

export interface FrameLibraryDeps {
  readonly home?: string;
  readonly installedPluginsPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: StatusRunner;
}

interface ProjectRow {
  readonly id: number;
  readonly kind: FrameProjectKind;
  readonly name: string;
  readonly dir: string;
  readonly folder_id: number | null;
  readonly created_at: string;
}

interface Made {
  readonly name: string;
  readonly type: "photo" | "gif" | "clip" | "film" | null;
  readonly who: FrameWho;
  readonly changed: string | null;
}

const isObject = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const KIND_OF = { photo: "still", gif: "moving", clip: "moving", film: "film" } as const;
const WHO: readonly unknown[] = ["working", "waiting", "done", "broken"];

/** Runs `frame status --json` in one folder. Only what it prints on its own output is read. */
export const runFrameStatus: StatusRunner = (program, cwd, env) =>
  new Promise((done) => {
    const child = execFile(program, [...FRAME_STATUS_ARGS], { cwd, env, timeout: STATUS_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_ANSWER_BYTES, encoding: "utf8", shell: false }, (err, stdout) => {
      if (err === null) return done({ ok: true, text: stdout });
      const e = err as { readonly code?: unknown; readonly killed?: boolean };
      done({ ok: false, reason: e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "its answer was too long" : e.killed === true ? "it took too long" : typeof e.code === "number" ? `it stopped with code ${e.code}` : "it could not be started" });
    });
    child.stdin?.end();
  });

/** What one folder's answer lists, or why it can't be used. One entry nobody can read spoils the answer: a short list would look whole. */
export function readAnswer(text: string): readonly Made[] | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "its answer is not JSON";
  }
  if (!isObject(value) || typeof value.format !== "number") return "its answer has no format";
  if (value.format !== ANSWER_FORMAT) return `it answers in format ${value.format}, and this Studio reads format ${ANSWER_FORMAT}`;
  if (value.ok !== true || !Array.isArray(value.projects)) return "its answer has no list";
  const made: Made[] = [];
  for (const p of value.projects as readonly unknown[]) {
    if (!isObject(p) || typeof p.name !== "string" || p.name === "" || p.name.length > 200) return "one thing in its answer has no name";
    const known = p.type === null || (typeof p.type === "string" && Object.hasOwn(KIND_OF, p.type));
    if (!known || !WHO.includes(p.who)) return `its answer says something of ${p.name} that this Studio doesn't know`;
    const at = typeof p.changed === "string" ? Date.parse(p.changed) : Number.NaN;
    made.push({ name: p.name, type: p.type as Made["type"], who: p.who as FrameWho, changed: Number.isNaN(at) ? null : new Date(at).toISOString() });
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

/** A real folder, not a link to one. */
function isRealDir(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

const refused = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });
const INVALID = refused(400, "invalid_body", "that isn't something the Library can do");
const INVALID_NAME = refused(400, "invalid_name", `a name has 1 to ${LONGEST_NAME} letters, on one line`);
const NO_SESSION = refused(403, "session_refused", "the Library is the owner's to arrange: a session can't change it");
const NO_FOLDER = refused(404, "folder_not_found", "that folder isn't there any more");
const NO_ITEM = refused(404, "item_not_found", "that isn't in the Library any more");
const FOLDER_TAKEN = refused(409, "name_taken", "you already have a folder with that name");
const PROJECT_TAKEN = refused(409, "name_taken", "a film or series already has that name");

/** The body, if it has exactly these fields. */
function bodyOf<K extends string>(body: unknown, ...fields: readonly K[]): Readonly<Record<K, unknown>> | null {
  return isObject(body) && Object.keys(body).length === fields.length && fields.every((f) => Object.hasOwn(body, f)) ? (body as Readonly<Record<K, unknown>>) : null;
}
const idOf = (value: string | undefined): number => (value !== undefined && /^[1-9]\d{0,14}$/.test(value) ? Number(value) : 0);

export function createFrameLibraryRoutes(deps: FrameLibraryDeps = {}): readonly ContributedRoute[] {
  const home = deps.home ?? homedir();
  const plugins = deps.installedPluginsPath ?? defaultInstalledPluginsPath(home);
  const root = join(home, FRAME_HOME);
  const isThere = (dir: string): boolean => isRealDir(root) && isRealDir(join(root, dir));

  const projects = (store: Store): readonly ProjectRow[] => store.prepare<[], ProjectRow>("SELECT id, kind, name, dir, folder_id, created_at FROM frame_projects ORDER BY id").all();
  const hasFolder = (store: Store, id: number): boolean => store.prepare("SELECT 1 FROM frame_folders WHERE id = ?").get(id) !== undefined;
  const taken = (store: Store, table: "frame_folders" | "frame_projects", name: string, but = 0): boolean => store.prepare(`SELECT 1 FROM ${table} WHERE name_key = ? AND id <> ?`).get(keyOf(name), but) !== undefined;

  /** Frame's program, or why it can't be asked. */
  function asker(): { readonly program: string; readonly version: string } | FrameMade {
    const { install, program } = locateFrame(plugins);
    const { state, version, reason } = install;
    if (state !== "installed") return { state, version, reason };
    if (version === null || program === null || (version !== FIRST_LISTING_VERSION && !isNewerRelease(FIRST_LISTING_VERSION, version))) return { state: "old", version, reason: null };
    return { program, version };
  }

  /** What was made in one folder under `~/Frame`. A folder that isn't there has nothing in it. */
  async function madeIn(program: string, dir: string): Promise<readonly Made[] | string> {
    if (!isThere(dir)) return [];
    const path = join(root, dir);
    const r = await (deps.runner ?? runFrameStatus)(program, path, { ...updateEnv(deps.env ?? process.env), FRAME_PROJECT: path });
    return r.ok ? readAnswer(r.text) : r.reason;
  }

  const thingId = (m: Made): string => `made:${m.type ?? "unknown"}:${m.name}`;

  async function view(store: Store): Promise<FrameLibraryView> {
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
    const items: FrameItem[] = projects(store).map((p) => {
      const made = answers.get(p.dir);
      const list = typeof made === "object" ? made : null;
      const at = (list ?? []).reduce((newest, m) => (m.changed !== null && m.changed > newest ? m.changed : newest), p.created_at);
      const inside = list === null ? null : { made: list.length, waiting: list.filter((m) => m.who === "waiting").length };
      return { id: `project:${p.id}`, kind: p.kind, name: p.name, folder: p.folder_id, at, who: null, inside, gone: !isThere(p.dir) };
    });
    const loose = answers.get(SHARED_DIR);
    for (const m of typeof loose === "object" ? loose : []) {
      const id = thingId(m);
      items.push({ id, kind: m.type === null ? "unknown" : KIND_OF[m.type], name: m.name, folder: filed.get(id) ?? null, at: m.changed, who: m.who, inside: null, gone: false });
    }
    const wrong = [...answers.values()].find((a): a is string => typeof a === "string");
    const folders = store.prepare<[], { id: number; name: string }>("SELECT id, name FROM frame_folders ORDER BY name_key").all();
    return { folders, items, made: "program" in ask ? { state: wrong === undefined ? "ok" : "failed", version: ask.version, reason: wrong ?? null } : ask };
  }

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
    const body = bodyOf(req.body, "item", "folder");
    if (body === null || typeof body.item !== "string" || !(body.folder === null || (Number.isSafeInteger(body.folder) && (body.folder as number) > 0))) return INVALID;
    const item = body.item;
    const folder = body.folder as number | null;
    const done: ContributedRouteResponse = { status: 200, body: { item, folder } };
    if (folder !== null && !hasFolder(req.store, folder)) return NO_FOLDER;
    if (item.startsWith("project:")) return req.store.prepare("UPDATE frame_projects SET folder_id = ? WHERE id = ?").run(folder, idOf(item.slice(8))).changes === 1 ? done : NO_ITEM;
    // Only something Frame lists now gets a row, so a made-up id never does.
    const ask = asker();
    const made = "program" in ask ? await madeIn(ask.program, SHARED_DIR) : "it isn't here to ask, or is too old";
    if (typeof made === "string") return refused(409, "frame_unavailable", `Frame can't say what it made: ${made}`);
    if (!made.some((m) => thingId(m) === item)) return NO_ITEM;
    return req.store.transaction(() => {
      if (folder === null) req.store.prepare("DELETE FROM frame_filed WHERE thing = ?").run(item);
      // The folder can have gone while Frame was asked.
      else if (!hasFolder(req.store, folder)) return NO_FOLDER;
      else req.store.prepare("INSERT INTO frame_filed (thing, folder_id) VALUES (?, ?) ON CONFLICT(thing) DO UPDATE SET folder_id = excluded.folder_id").run(item, folder);
      return done;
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
    { method: "GET", path: "/frame/library", handler: async (req) => ({ status: 200, body: await view(req.store) }) },
    { method: "POST", path: "/frame/library/folders", handler: owners(addFolder) },
    { method: "PUT", path: "/frame/library/folders/:id", handler: owners(renameFolder) },
    { method: "DELETE", path: "/frame/library/folders/:id", handler: owners(removeFolder) },
    { method: "PUT", path: "/frame/library/place", handler: owners(place) },
    { method: "POST", path: "/frame/projects", handler: owners(addProject) },
    { method: "PUT", path: "/frame/projects/:id", handler: owners(renameProject) },
  ] satisfies ContributedRoute[]);
}
