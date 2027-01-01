// Deleting in Frame's Library (D342): each thing's own folder is moved to the computer's Trash, and nothing is ever
// deleted for good.
//
//   POST /frame/library/delete   {items: [{item, made, approved, gone}]}   the owner's press in the app, and nobody else's
//
// No path comes from the request. Each item is Studio's own id, looked up in what Frame lists now, and the folder is
// built here: `frame-work/<name>` or `stories/<name>` in its project's folder, or a project's own folder. `~/Frame` and
// "Everything else" can't be named. The page sends what the owner was shown (how many things, how many approved, whether
// the folder was missing), and what is no longer so isn't deleted. The kernel does the move itself, one rename into the
// Trash as on the disk page (D133), so nothing waits for the app and there is no moment when a path leaves the kernel.
//
// Before a folder moves, an event says so, and another says how it ended. If the kernel stopped in between, `settle`
// looks where the folder is now and finishes the record. A film dragged back out of the Trash is listed again.
import { lstatSync, renameSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { guardTrashTarget, trashName } from "../health/disk/caches.js";
import { REAL_FS } from "../health/disk/fs.js";
import { computer } from "../host/current.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { SHARED_DIR, isObject, isRealDir } from "./frame-ask.js";
import type { FrameAskDeps, FrameDesk } from "./frame-ask.js";
import type { Made, ProjectRow } from "./frame-library.js";
import { letGoOf, studioAtWork } from "./frame-make.js";
import { countFolder } from "./frame-sizes.js";
import { THING_NAME } from "./frame-thing.js";

/** How many things one press may name. */
export const MOST_AT_ONCE = 200;
/** A thing the AI has to go on with, whose files changed this lately, is being made now. Left longer, it can be deleted.
 *  What Studio makes itself it knows better (`studioAtWork`): that stays as long as it is at work, and can go right after. */
export const STILL_BEING_MADE_MS = 30 * 60_000;
/**
 * A delete starts on no further thing after this. What it began can still take one answer of Frame's (`TIMEOUT_MS`) and
 * one count (`COUNT_LIMITS.ms`), which together stay well inside the app's limit for this request
 * (`LONG_REQUEST_TIMEOUT_MS` in `app/electron/kernel-connection.ts`), so the app hears what became of each thing.
 */
export const START_UNTIL_MS = 300_000;
/** How many things are looked up at a time. The move itself waits for nothing, so moves never mix. */
const AT_ONCE = 4;

/** One thing that wasn't done, and why, in words for the owner. */
export interface FrameFailed {
  readonly item: string;
  readonly error: string;
  readonly message: string;
}

/** What the owner was shown of one thing before they pressed. */
interface Shown {
  readonly item: string;
  readonly made: number | null;
  readonly approved: number;
  readonly gone: boolean;
}

/** Where one thing is. */
interface Target {
  readonly name: string;
  readonly kind: string;
  /** From the home folder. */
  readonly steps: readonly string[];
  readonly project: ProjectRow | null;
  readonly made: number | null;
  readonly approved: number;
  /** When it last changed, if the AI has to go on with something in it, or nobody can say. Null: nobody is at work on it. */
  readonly working: { readonly changed: number } | null;
}

interface Started {
  readonly item: string;
  readonly name: string;
  readonly kind: string;
  /** Its folder, from the home folder, and its name in the Trash. */
  readonly folder: string;
  readonly to: string;
  readonly ino: number;
  readonly dev: number;
  readonly project: ProjectRow | null;
}

export interface FrameTrashDesk extends FrameDesk {
  /** What Frame says was made in a folder, or why it can't be told. */
  madeIn(program: string, dir: string): Promise<readonly Made[] | string>;
  thingId(made: Made, project?: number): string;
}

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const NOT_THERE = new Refusal("item_not_found", "it isn't there any more");
const CHANGED = new Refusal("changed", "it changed since you were asked. Look at it again first");
const LINKED = new Refusal("linked", "its folder, or one on the way to it, is a link");
const BEING_MADE = new Refusal("being_made", "it's being made right now. Try again when that has finished");
const NO_TIME = new Refusal("no_time", "there was no time left for it. Delete it again");
const STOPPED = new Refusal("kill_switch_engaged", "everything is stopped: nothing is deleted until you resume");

/** The things an approval was given for since they were last deleted. */
export function approvedItems(store: Store): ReadonlySet<string> {
  const last = (kind: string): Map<string, number> =>
    new Map(store.prepare<[string], { item: string; id: number }>("SELECT json_extract(payload_json, '$.item') AS item, MAX(id) AS id FROM events WHERE kind = ? GROUP BY 1").all(kind).map((r) => [r.item, r.id]));
  const gone = last("frame_trashed");
  return new Set([...last("frame_approved")].filter(([item, id]) => id > (gone.get(item) ?? 0)).map(([item]) => item));
}
/** Whether the owner had approved it. */
export const isApproved = (m: Made, id: string, items: ReadonlySet<string>): boolean => m.approved || m.who === "done" || items.has(id);

const look = (path: string): Stats | null => {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
};

/** The name of a thing in the folder that Studio makes things in (D341), from its folder's steps. */
const madeHere = (steps: readonly string[]): string | null => (steps.length === 4 && steps[1] === SHARED_DIR && steps[2] === "frame-work" ? (steps[3] ?? null) : null);

/** Something is there, and it isn't what was named. What can't be looked at isn't said to be another. */
function isOther(path: string, was: Started): boolean {
  try {
    const at = look(path);
    return at !== null && (at.ino !== was.ino || at.dev !== was.dev);
  } catch {
    return false;
  }
}

export function createFrameTrash(deps: FrameAskDeps, desk: FrameTrashDesk) {
  const { home, root } = desk;
  const trash = (): string | null => (deps.trash !== undefined ? deps.trash : computer() === "mac" ? join(home, ".Trash") : null);

  /** Why nothing can go to the Trash now, or null when it can. */
  function noTrash(): string | null {
    const folder = trash();
    if (folder === null) return "Studio can't use this computer's Recycle Bin yet";
    try {
      if (!isRealDir(folder)) return "Studio can't find this computer's Trash";
      const here = look(root);
      return here !== null && here.dev !== lstatSync(folder).dev ? "the Trash is on another disk than your Frame folder" : null;
    } catch {
      return "Studio can't look at this computer's Trash";
    }
  }

  /** The folder itself, when it is a real one and so is every step of the way. Null: there is nothing there. */
  function folderAt(steps: readonly string[]): { readonly path: string; readonly at: Stats } | null {
    let path = home;
    let at: Stats | null = null;
    for (const step of steps) {
      path = join(path, step);
      at = look(path);
      if (at === null) return null;
      if (!at.isDirectory()) throw LINKED;
    }
    return at === null ? null : { path, at };
  }

  const trashed = (store: Store, started: number, { item, name, kind, folder, project }: Started, at: string): void =>
    store.transaction(() => {
      if (project === null) store.prepare("DELETE FROM frame_filed WHERE thing = ?").run(item);
      else store.prepare("DELETE FROM frame_projects WHERE id = ?").run(project.id);
      const own = madeHere(folder.split("/"));
      if (own !== null) letGoOf(store, own);
      appendEvent(store, "frame_trashed", NO_REF, { started, item, name, kind, project }, at);
    });
  const notTrashed = (store: Store, started: number, { item, name, kind }: Started, reason: string, at: string): void => {
    appendEvent(store, "frame_trash_failed", NO_REF, { started, item, name, kind, reason }, at);
  };

  const settled = new WeakSet<Store>();
  /** Finishes the record of every move the kernel didn't live to note. Looks once, and again after a note that failed. */
  function settle(store: Store, now: Date): void {
    if (settled.has(store)) return;
    const open = store
      .prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM events WHERE kind = 'frame_trash_started' AND id NOT IN (SELECT json_extract(payload_json, '$.started') FROM events WHERE kind IN ('frame_trashed', 'frame_trash_failed')) ORDER BY id")
      .all();
    for (const { id, payload_json } of open) {
      const was = JSON.parse(payload_json) as Started;
      const folder = trash();
      const isIt = (path: string): boolean => {
        try {
          const at = look(path);
          return at !== null && at.ino === was.ino && at.dev === was.dev;
        } catch {
          return false;
        }
      };
      if (isIt(join(home, was.folder))) notTrashed(store, id, was, "Studio stopped before it was moved", now.toISOString());
      else if (folder !== null && isIt(join(folder, was.to))) trashed(store, id, was, now.toISOString());
      // It is in neither place. A film stays in the list as missing, where the owner can take it off.
      else notTrashed(store, id, was, "Studio stopped while it was being moved, and can't tell where it is now", now.toISOString());
    }
    settled.add(store);
  }

  /** Lists a film or series again whose folder is back under its old name: the owner took it out of the Trash. */
  function bringBack(store: Store, now: Date): void {
    const rows = store.prepare<[], { project: string }>("SELECT json_extract(payload_json, '$.project') AS project FROM events WHERE kind IN ('frame_trashed', 'frame_project_unlisted') AND json_extract(payload_json, '$.project') IS NOT NULL ORDER BY id DESC").all();
    const seen = new Set<string>();
    for (const row of rows) {
      const p = JSON.parse(row.project) as ProjectRow;
      if (seen.has(p.dir)) continue;
      seen.add(p.dir);
      if (!desk.isThere(p.dir) || store.prepare("SELECT 1 FROM frame_projects WHERE dir = ? OR id = ?").get(p.dir, p.id) !== undefined) continue;
      const taken = (key: string): boolean => store.prepare("SELECT 1 FROM frame_projects WHERE name_key = ?").get(key) !== undefined;
      let n = 1;
      while (taken(n === 1 ? p.name_key : `${p.name_key} (${n})`)) n += 1;
      const more = n === 1 ? "" : ` (${n})`;
      store.transaction(() => {
        store
          .prepare("INSERT INTO frame_projects (id, kind, name, name_key, dir, folder_id, created_at) VALUES (?, ?, ?, ?, ?, (SELECT id FROM frame_folders WHERE id = ?), ?)")
          .run(p.id, p.kind, `${p.name}${more}`, `${p.name_key}${more}`, p.dir, p.folder_id, p.created_at);
        appendEvent(store, "frame_project_returned", NO_REF, { item: `project:${p.id}`, kind: p.kind, name: `${p.name}${more}` }, now.toISOString());
      });
    }
  }

  const FAILED = (why: string): Refusal => new Refusal("frame_unavailable", `Frame can't say what it is now: ${why}`);

  /** Where a thing is and what it holds, by what Frame lists now. */
  async function targetOf(store: Store, item: string, listed: (dir: string) => Promise<readonly Made[] | string | null>, approved: ReadonlySet<string>): Promise<Target> {
    const m = /^(?:project:([1-9]\d{0,14})|(?:made|in:([1-9]\d{0,14})):(photo|gif|clip|film|unknown):(.+))$/s.exec(item);
    if (m === null) throw NOT_THERE;
    const id = m[1] ?? m[2];
    const project = id === undefined ? null : (store.prepare<[number], ProjectRow>("SELECT id, kind, name, name_key, dir, folder_id, created_at FROM frame_projects WHERE id = ?").get(Number(id)) ?? null);
    if (id !== undefined && project === null) throw NOT_THERE;
    const dir = project?.dir ?? SHARED_DIR;
    // As Studio names a project's folder. Anything else in the row isn't one.
    if (project !== null && !THING_NAME.test(dir)) throw NOT_THERE;
    const list = await listed(dir);
    const newest = (things: readonly Made[]): number => Math.max(0, ...things.map((t) => (t.changed === null ? 0 : Date.parse(t.changed))));
    if (m[1] !== undefined && project !== null) {
      const known = typeof list === "object" ? list : null;
      const going = known?.filter((t) => t.who === "working");
      return {
        name: project.name,
        kind: project.kind,
        steps: [desk.rootName, dir],
        project,
        made: known?.length ?? null,
        approved: known?.filter((t) => isApproved(t, desk.thingId(t, project.id), approved)).length ?? 0,
        working: going === undefined ? { changed: 0 } : going.length > 0 ? { changed: newest(going) } : null,
      };
    }
    if (list === null) throw FAILED("it isn't here to ask, or is too old");
    if (typeof list === "string") throw FAILED(list);
    const thing = list.find((t) => desk.thingId(t, project?.id) === item);
    if (thing === undefined) throw NOT_THERE;
    if (!THING_NAME.test(thing.name)) throw new Refusal("odd_name", "its name isn't one Studio can work with");
    const places = (t: Made): readonly string[] => (t.type === null ? ["frame-work", "stories"] : [t.type === "film" ? "stories" : "frame-work"]);
    const here = places(thing).filter((p) => isRealDir(join(root, dir, p, thing.name)));
    const folder = here[0] ?? (thing.type === null ? undefined : places(thing)[0]);
    if (folder === undefined) throw NOT_THERE;
    if (here.length > 1 || list.some((t) => t !== thing && t.name === thing.name && places(t).includes(folder))) throw new Refusal("shared_folder", "something else has the same folder");
    return {
      name: thing.name,
      kind: thing.type ?? "unknown",
      steps: [desk.rootName, dir, folder, thing.name],
      project: null,
      made: null,
      approved: isApproved(thing, item, approved) ? 1 : 0,
      working: thing.who === "working" ? { changed: newest([thing]) } : null,
    };
  }

  /** Moves one thing to the Trash, or takes a project off the list whose folder is missing. Throws why it didn't. */
  async function remove(req: ContributedRouteRequest, shown: Shown, target: Target): Promise<void> {
    const { store } = req;
    const { item } = shown;
    const { project, steps, name, kind } = target;
    if (target.approved !== shown.approved || target.made !== shown.made) throw CHANGED;
    const own = madeHere(steps);
    const busy = (): boolean => own !== null && studioAtWork(store, own).now;
    if (busy()) throw BEING_MADE;
    if (target.working !== null && !shown.gone) {
      const files = await countFolder(home, steps);
      const last = Math.max(target.working.changed, files?.newest ?? 0);
      const ended = own === null ? null : studioAtWork(store, own).ended;
      // Nothing changed since Studio's own work on it ended: Frame only waits for a next step.
      const left = ended !== null && Math.floor(last) <= ended;
      if (!left && req.now().getTime() - last < STILL_BEING_MADE_MS) throw BEING_MADE;
    }
    // From here to the end nothing is waited for, so what is checked is what is moved.
    if (req.killSwitch?.state().engaged !== false) throw STOPPED;
    if (busy()) throw BEING_MADE;
    const found = folderAt(steps);
    if ((found === null) !== shown.gone) throw found === null && project === null ? NOT_THERE : CHANGED;
    const at = req.now().toISOString();
    if (found === null) {
      if (project === null) throw NOT_THERE;
      store.transaction(() => {
        store.prepare("DELETE FROM frame_projects WHERE id = ?").run(project.id);
        appendEvent(store, "frame_project_unlisted", NO_REF, { item, kind, name, project }, at);
      });
      return;
    }
    const folder = trash();
    const why = noTrash();
    if (folder === null || why !== null) throw new Refusal("no_trash", why ?? "Studio can't use the Trash");
    const guard = guardTrashTarget(found.path, dirname(found.path), [store.dataDir], REAL_FS);
    if (!guard.ok) throw LINKED;
    const to = trashName(folder, basename(found.path), at.replace(/[:.]/g, "-"), REAL_FS);
    const was: Started = { item, name, kind, folder: steps.join("/"), to: basename(to), ino: found.at.ino, dev: found.at.dev, project };
    const started = appendEvent(store, "frame_trash_started", NO_REF, { ...was }, at);
    const failed = (reason: string): Refusal => {
      notTrashed(store, started, was, reason, at);
      return new Refusal("not_moved", reason);
    };
    try {
      renameSync(found.path, to);
    } catch {
      throw failed("your computer didn't let Studio move it to the Trash");
    }
    if (isOther(to, was)) {
      // Another program put something else in its place in that instant. It goes back where it was.
      try {
        if (look(found.path) === null) renameSync(to, found.path);
      } catch {
        throw failed("another program changed its folder just now, and what was there instead is in the Trash");
      }
      throw failed("another program changed its folder just now");
    }
    try {
      trashed(store, started, was, at);
    } catch {
      settled.delete(store);
      throw new Refusal("not_noted", "it is in the Trash, but Studio couldn't note that yet. It tries again by itself");
    }
  }

  const handler = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const no = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });
    if (req.caller?.client !== "app") return no(403, "owner_only", "only the owner deletes something, with the button in Studio");
    const items = shownIn(req.body);
    if (items === null) return no(400, "invalid_body", `a delete names up to ${MOST_AT_ONCE} things, each once, with what was shown of them`);
    if (req.killSwitch?.state().engaged !== false) return no(409, STOPPED.code, STOPPED.message);
    settle(req.store, req.now());
    const ask = desk.asker();
    const answers = new Map<string, Promise<readonly Made[] | string>>();
    const listed = async (dir: string): Promise<readonly Made[] | string | null> => {
      if (!("program" in ask)) return null;
      const known = answers.get(dir) ?? desk.madeIn(ask.program, dir);
      answers.set(dir, known);
      return known;
    };
    const approved = approvedItems(req.store);
    const until = performance.now() + START_UNTIL_MS;
    const whyNot = new Map<string, Refusal>();
    const queue = [...items];
    // Each folder is asked about right before its things go, so no answer gets old while it waits for its turn.
    const next = async (): Promise<void> => {
      for (let shown = queue.shift(); shown !== undefined; shown = queue.shift()) {
        try {
          if (performance.now() >= until) throw NO_TIME;
          await remove(req, shown, await targetOf(req.store, shown.item, listed, approved));
        } catch (err) {
          whyNot.set(shown.item, err instanceof Refusal ? err : new Refusal("failed", "something went wrong inside Studio"));
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    const failed = items.flatMap(({ item }): FrameFailed[] => {
      const why = whyNot.get(item);
      return why === undefined ? [] : [{ item, error: why.code, message: why.message }];
    });
    return { status: 200, body: { deleted: items.map((i) => i.item).filter((item) => !whyNot.has(item)), failed } };
  };

  return { noTrash, settle, bringBack, routes: Object.freeze([{ method: "POST", path: "/frame/library/delete", handler }] satisfies ContributedRoute[]) };
}

/** What a press names, if it is in order: no thing twice, and not too many. */
function shownIn(body: unknown): readonly Shown[] | null {
  if (!isObject(body) || Object.keys(body).join() !== "items" || !Array.isArray(body.items)) return null;
  const items = body.items as readonly unknown[];
  const whole = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0;
  const fine = items.every((i) => isObject(i) && Object.keys(i).sort().join() === "approved,gone,item,made" && typeof i.item === "string" && (i.made === null || whole(i.made)) && whole(i.approved) && typeof i.gone === "boolean");
  if (!fine || items.length === 0 || items.length > MOST_AT_ONCE || new Set((items as readonly Shown[]).map((i) => i.item)).size !== items.length) return null;
  return items as readonly Shown[];
}
