// The disk page's Caches and Downloads sections (D133). Caches: a fixed list of well-known folders, each shown only
// when it exists on this machine (invariant 5), sized by one `du` each, each marked regenerable cache, system temp or
// mixed, with the tool's own clean command when the tool is installed. Downloads: the largest top-level entries of
// `~/Downloads`, the owner's own data, each offered only as a per-item Move to Trash. Nothing here deletes or moves:
// a clean runs only after the owner's card (`./clean.ts`), and a Trash target is re-checked by `guardTrashTarget`.
import { basename, dirname, join } from "node:path";
import type { ExecFn } from "../sample.js";
import type { DiskAction, DiskRow, DiskSafety, DiskSection } from "./types.js";
import { SECTION_TITLES, bySize, totalOf } from "./types.js";
import { computer } from "../../host/current.js";
import type { DiskFs } from "./fs.js";
import { bounded, duMb, findTool } from "./fs.js";

/** A section's whole scan stops starting new `du`s after this; a folder not reached reads "not measured". */
export const SECTION_DEADLINE_MS = 90_000;

/** How many Downloads entries the section lists (the largest); the rest are one summary line. */
export const DOWNLOADS_LISTED = 30;

/** How many Downloads entries are read at most: a folder with more says so rather than reading them all. */
export const DOWNLOADS_MAX_ENTRIES = 2_000;

export interface CacheExec {
  readonly kind: "exec";
  /** The tool's name, looked up in `toolDirs`. */
  readonly tool: string;
  readonly args: readonly string[];
}
export interface CacheTrash {
  readonly kind: "trash";
}

export interface CacheDef {
  readonly id: string;
  readonly what: string;
  /** The folder, relative to the home folder; `$TMPDIR` for the temp folder. */
  readonly folder: string;
  readonly kind: "cache" | "system_temp";
  readonly why: string;
  readonly clean: (CacheExec | CacheTrash) | null;
  /** The folder in Linux, where Studio's kernel runs on Windows; null: not there. Left out: the same. */
  readonly linux?: string | null;
  readonly title?: string;
  readonly costs?: string;
  readonly safety?: DiskSafety;
  readonly undo?: string;
  /** D71's "nothing live": programs that use the cache (matched in a process's command line); while one runs, the clean is refused. */
  readonly users?: readonly string[];
  /** D71: why the clean is report only when no check can prove it loses nothing. */
  readonly reportOnly?: string;
}

/** The fixed list (`docs/proposals/2026-12-17-disk-detail-page.md` §2). Commands are fixed here; nothing from a scan goes in one. */
export const CACHE_DEFS: readonly CacheDef[] = Object.freeze([
  { id: "npm", what: "npm cache", folder: ".npm/_cacache", kind: "cache", why: "Regenerable: npm downloads packages again as installs need them.", clean: { kind: "exec", tool: "npm", args: ["cache", "clean", "--force"] }, title: "Clear the npm cache", costs: "Slower next installs: packages are downloaded again.", safety: "safe", undo: "Can't be undone, but nothing is lost: npm refills it.", users: ["npm", "npx"] },
  { id: "pnpm", what: "pnpm store", folder: "Library/pnpm/store", linux: ".local/share/pnpm/store", kind: "cache", why: "Regenerable. Its packages are hard-linked into projects' node_modules, so the size here can overlap theirs.", clean: { kind: "exec", tool: "pnpm", args: ["store", "prune"] }, title: "Prune the pnpm store", costs: "Removes only packages no project on this machine references; the rest stay.", safety: "safe", undo: "Can't be undone; pnpm downloads a pruned package again when a project needs it.", users: ["pnpm"] },
  { id: "yarn", what: "Yarn cache", folder: "Library/Caches/Yarn", linux: ".cache/yarn", kind: "cache", why: "Regenerable: Yarn downloads packages again as installs need them.", clean: { kind: "exec", tool: "yarn", args: ["cache", "clean"] }, title: "Clear the Yarn cache", costs: "Slower next installs.", safety: "safe", undo: "Can't be undone, but nothing is lost.", users: ["yarn"] },
  { id: "homebrew", what: "Homebrew downloads", folder: "Library/Caches/Homebrew", linux: null, kind: "cache", why: "Regenerable: downloaded bottles and source archives.", clean: { kind: "exec", tool: "brew", args: ["cleanup", "--prune=all"] }, title: "Run brew cleanup", costs: "Also removes old installed versions of your formulae (Homebrew's own cleanup), not only this cache.", safety: "caution", undo: "Can't be undone: an old version would have to be installed again.", users: ["brew"] },
  { id: "pip", what: "pip cache", folder: "Library/Caches/pip", linux: ".cache/pip", kind: "cache", why: "Regenerable: pip downloads wheels again as installs need them.", clean: { kind: "exec", tool: "pip3", args: ["cache", "purge"] }, title: "Purge the pip cache", costs: "Slower next installs.", safety: "safe", undo: "Can't be undone, but nothing is lost.", users: ["pip", "pip3"] },
  { id: "derived-data", what: "Xcode DerivedData", folder: "Library/Developer/Xcode/DerivedData", linux: null, kind: "cache", why: "Regenerable: Xcode's build products and indexes, rebuilt on the next build. Quit Xcode first.", clean: { kind: "trash" }, title: "Move DerivedData to the Trash", costs: "The next Xcode build of each project is a full one, and indexing runs again.", safety: "safe", undo: "Reversible until you empty the Trash.", users: ["Xcode", "xcodebuild"] },
  { id: "simulators", what: "iOS simulators", folder: "Library/Developer/CoreSimulator/Devices", linux: null, kind: "cache", why: "Mixed: each simulator holds its installed apps and their data. Only simulators whose iOS runtime is gone are removed.", clean: { kind: "exec", tool: "xcrun", args: ["simctl", "delete", "unavailable"] }, title: "Delete unavailable simulators", costs: "Simulators whose runtime is no longer installed, and the app data in them.", safety: "caution", undo: "Can't be undone.", reportOnly: "Report only (D71): a simulator holds its apps' data, and no check here can prove that is saved. Run it yourself once you have checked." },
  { id: "pub-cache", what: "Flutter and Dart pub cache", folder: ".pub-cache", kind: "cache", why: "Regenerable, but report only: there is no clean that is safe without your projects (run `flutter pub cache clean` yourself).", clean: null },
  { id: "gradle", what: "Gradle caches", folder: ".gradle/caches", kind: "cache", why: "Regenerable, but report only: stop the Gradle daemons first, then clear it yourself.", clean: null },
  { id: "tmpdir", what: "Temporary files", folder: "$TMPDIR", kind: "system_temp", why: "The OS's and every app's temp folder (/var/folders/…/T/): macOS clears it itself. Report only.", clean: null },
] satisfies readonly CacheDef[]);

/** The list for this computer. */
export function cacheDefs(): readonly CacheDef[] {
  if (computer() === "mac") return CACHE_DEFS;
  return CACHE_DEFS.flatMap((d): CacheDef[] => {
    if (d.linux === null) return [];
    if (d.id === "tmpdir") return [{ ...d, why: "Linux's temp folder, which every program there uses. Report only." }];
    return [{ ...d, folder: d.linux ?? d.folder }];
  });
}

export interface CacheScanDeps {
  readonly exec: ExecFn;
  readonly fs: DiskFs;
  readonly home: string;
  readonly tmpdir: string;
  readonly toolDirs: readonly string[];
  readonly now: () => Date;
}

export function cacheFolder(def: CacheDef, home: string, tmpdir: string): string {
  return def.folder === "$TMPDIR" ? tmpdir.replace(/\/+$/, "") : join(home, def.folder);
}

/** The cleanup a cache row offers now, or null: its tool must be installed, and its folder a real folder (no link). */
export function cacheAction(def: CacheDef, size_mb: number | null, deps: Pick<CacheScanDeps, "fs" | "home" | "tmpdir" | "toolDirs">): DiskAction | null {
  if (def.clean === null || def.title === undefined || def.costs === undefined || def.safety === undefined || def.undo === undefined) return null;
  const folder = cacheFolder(def, deps.home, deps.tmpdir);
  const entry = deps.fs.lstat(folder);
  if (entry === null || entry.isSymlink || !entry.isDir) return null;
  const users = def.users ?? [];
  const check =
    def.reportOnly ??
    `Nothing unsaved: ${def.clean.kind === "trash" ? "it is moved to the Trash, and what it holds is rebuilt" : "a cache its tool refills"}. Nothing live: refused while ${users.length === 0 ? "its tool" : users.join(" or ")} is running, checked when you ask and again right before it runs.`;
  const d71 = { offered: def.reportOnly === undefined, check };
  if (def.clean.kind === "exec") {
    const tool = findTool(def.clean.tool, deps.toolDirs, deps.fs);
    if (tool === null) return null;
    return { id: `cache.${def.id}`, section: "caches", title: def.title, command: [def.clean.tool, ...def.clean.args].join(" "), frees_mb: size_mb, removes: [folder], costs: def.costs, safety: def.safety, undo: def.undo, ...d71 };
  }
  return { id: `cache.${def.id}`, section: "caches", title: def.title, command: `move to Trash: ${folder}`, frees_mb: size_mb, removes: [folder], costs: def.costs, safety: def.safety, undo: def.undo, ...d71 };
}

export async function scanCaches(deps: CacheScanDeps): Promise<DiskSection> {
  const startMs = deps.now().getTime();
  const present = cacheDefs().filter((d) => deps.fs.isDir(cacheFolder(d, deps.home, deps.tmpdir)));
  const sizes = await bounded(present, 2, startMs + SECTION_DEADLINE_MS, () => deps.now().getTime(), (d) => duMb(deps.exec, cacheFolder(d, deps.home, deps.tmpdir)));
  const rows: DiskRow[] = [];
  const actions: DiskAction[] = [];
  present.forEach((def, i) => {
    const size = sizes[i] ?? null;
    const action = cacheAction(def, size, deps);
    if (action !== null) actions.push(action);
    const toolMissing = def.clean?.kind === "exec" && action === null ? [`${def.clean.tool} isn't installed where Studio looks, so no clean is offered.`] : [];
    rows.push({ id: def.id, what: def.what, path: cacheFolder(def, deps.home, deps.tmpdir), size_mb: size, kind: def.kind, why: def.why, facts: [...(sizes[i] === undefined ? ["Not measured: the scan's time ran out."] : []), ...toolMissing], action: action?.id ?? null, link: null });
  });
  const end = deps.now();
  return { id: "caches", title: SECTION_TITLES.caches, state: "ok", at: end.toISOString(), took_ms: end.getTime() - startMs, note: present.length === 0 ? "None of the known caches is on this machine." : null, rows: bySize(rows), actions, total_mb: totalOf(rows) };
}

// ---- Downloads ------------------------------------------------------------------------------------------------------

/** The Trash action id for a Downloads entry. The name is the target: `guardTrashTarget` re-checks it. */
export const downloadsActionId = (name: string): string => `downloads.trash:${name}`;

function ageWords(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days < 1) return "changed today";
  if (days === 1) return "changed yesterday";
  return `changed ${days} days ago`;
}

export function downloadsAction(path: string, size_mb: number | null): DiskAction {
  return {
    id: downloadsActionId(basename(path)),
    section: "downloads",
    title: `Move ${basename(path)} to the Trash`,
    command: `move to Trash: ${path}`,
    frees_mb: size_mb,
    removes: [path],
    costs: "Nothing until you empty the Trash: the item is moved, not deleted.",
    safety: "safe",
    undo: "Reversible: drag it back out of the Trash. (Finder's Put Back doesn't know where it came from.)",
    offered: true,
    check: "Moved to the Trash, not deleted, and only the item you chose: you can drag it back until you empty the Trash.",
  };
}

export interface DownloadsScanDeps extends CacheScanDeps {
  /** The Downloads folder (default `~/Downloads`). */
  readonly downloads?: string;
}

export async function scanDownloads(deps: DownloadsScanDeps): Promise<DiskSection> {
  const startMs = deps.now().getTime();
  const folder = deps.downloads ?? join(deps.home, "Downloads");
  const base = { id: "downloads" as const, title: SECTION_TITLES.downloads };
  if (computer() !== "mac") {
    return { ...base, state: "unavailable", at: deps.now().toISOString(), took_ms: 0, note: "Your downloads are in Windows. Studio's kernel looks only in its own Linux, so it can't measure or move them.", rows: [], actions: [], total_mb: 0 };
  }
  const names = deps.fs.listDir(folder);
  if (names === null) {
    return { ...base, state: "unavailable", at: deps.now().toISOString(), took_ms: deps.now().getTime() - startMs, note: `Studio's kernel can't read ${folder}: it is missing, or macOS privacy settings don't let the kernel's service read it.`, rows: [], actions: [], total_mb: 0 };
  }
  const visible = names.filter((n) => !n.startsWith(".")).sort();
  const read = visible.slice(0, DOWNLOADS_MAX_ENTRIES);
  const entries = read.map((name) => ({ name, path: join(folder, name), entry: deps.fs.lstat(join(folder, name)) }));
  const files = entries.filter((e) => e.entry !== null && !e.entry.isSymlink);
  const sizes = await bounded(files, 2, startMs + SECTION_DEADLINE_MS, () => deps.now().getTime(), async (e) => (e.entry?.isDir === true ? duMb(deps.exec, e.path) : Math.round((e.entry?.size ?? 0) / 1024 ** 2)));
  const nowMs = deps.now().getTime();
  const all: DiskRow[] = files.map((e, i) => ({
    id: e.name,
    what: e.name,
    path: e.path,
    size_mb: sizes[i] ?? null,
    kind: "user_data",
    why: "Your file: only you decide. Move to Trash puts it in the Trash, where it stays until you empty it.",
    facts: [`${e.entry?.isDir === true ? "A folder" : "A file"}, ${ageWords(nowMs - (e.entry?.mtimeMs ?? nowMs))}.`, ...(sizes[i] === undefined ? ["Not measured: the scan's time ran out."] : [])],
    action: downloadsActionId(e.name),
    link: null,
  }));
  const ranked = bySize(all);
  const listed = ranked.slice(0, DOWNLOADS_LISTED);
  const rest = ranked.slice(DOWNLOADS_LISTED);
  const notes: string[] = [];
  if (rest.length > 0) notes.push(`${rest.length} smaller items (${totalOf(rest)} MB) are not listed.`);
  if (visible.length > read.length) notes.push(`The folder has ${visible.length} items; only the first ${read.length} by name were read.`);
  if (entries.length > files.length) notes.push(`${entries.length - files.length} links or unreadable items are left out.`);
  const end = deps.now();
  return { ...base, state: "ok", at: end.toISOString(), took_ms: end.getTime() - startMs, note: notes.length === 0 ? null : notes.join(" "), rows: listed, actions: listed.map((r) => downloadsAction(r.path ?? "", r.size_mb)), total_mb: totalOf(all) };
}

// ---- The Trash target guard ------------------------------------------------------------------------------------------

export type TrashGuard = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly why: string };

/**
 * Whether `path` may be moved to the Trash: it exists, is not a link, sits directly in `allowed` (by real path), and is
 * not, and is not inside, a protected root (Studio's data folder, the work folder, a saved checkout), nor holds one.
 * Fails closed: a path it can't resolve is refused.
 */
export function guardTrashTarget(path: string, allowed: string, protectedRoots: readonly string[], fs: Pick<DiskFs, "lstat" | "realpath">): TrashGuard {
  const name = basename(path);
  if (name === "" || name === "." || name === ".." || path.includes("\0")) return { ok: false, why: "The target has no usable name." };
  const entry = fs.lstat(path);
  if (entry === null) return { ok: false, why: `${path} is no longer there.` };
  if (entry.isSymlink) return { ok: false, why: `${path} is a link: Studio never moves a link's target.` };
  const realAllowed = fs.realpath(allowed);
  const realParent = fs.realpath(dirname(path));
  if (realAllowed === null || realParent === null || realParent !== realAllowed) return { ok: false, why: `${path} is not directly in ${allowed}.` };
  const real = join(realParent, name);
  for (const root of protectedRoots) {
    const r = fs.realpath(root) ?? root;
    if (real === r || real.startsWith(`${r}/`) || r.startsWith(`${real}/`)) return { ok: false, why: `${path} is, holds or sits inside ${root}, which Studio never touches.` };
  }
  return { ok: true, path: real };
}

/** A name in the Trash that isn't taken: `<name>`, else `<name> <stamp>`. */
export function trashName(trash: string, name: string, stamp: string, fs: Pick<DiskFs, "lstat">): string {
  const first = join(trash, name);
  if (fs.lstat(first) === null) return first;
  for (let i = 0; i < 100; i++) {
    const candidate = join(trash, `${name} ${stamp}${i === 0 ? "" : ` ${i}`}`);
    if (fs.lstat(candidate) === null) return candidate;
  }
  throw new Error("no free name in the Trash");
}
