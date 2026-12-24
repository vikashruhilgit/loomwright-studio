// System health's Optimise list, storage side (D70): deterministic rows, each a folder Studio knows with its size and
// who may clear it, ranked by size. Never model prose, and nothing here deletes:
//
// - Loomwright's plugin cache versions (`<marketplace>/loomwright/<version>`, beside the active install). The active
//   install is never removable. The others are report rows that the owner may tick for deletion only through
//   Loomwright's janitor guarded helper (ruling 3), once the installed janitor reports a storage group; until then
//   each row says so and offers nothing.
// - Each saved checkout's Claude Code worktrees (`.claude/worktrees`) and Loomwright lanes folder (`<checkout>-lanes`):
//   the first is the host's (report only), the second Loomwright's (cleared through the Cleanup section's janitor rows).
// - Studio's own data dir, split into its named parts and the rest (the database and settings): report only until a
//   check proves a delete loses nothing (D71).
// - Claude Code's scratch roots (`/private/tmp/claude-<uid>`, or `$TMPDIR/claude-<uid>`): the host's, report only.
//
// Sizes come from `du -sk` (no shell, a timeout per folder); a folder that could not be measured reads null, never 0.
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ExecFn } from "./sample.js";

export type StorageAction = "report" | "janitor";

export interface StorageRow {
  readonly id: string;
  readonly what: string;
  readonly path: string;
  readonly size_mb: number | null;
  /** `janitor`: the Cleanup section's guarded janitor rows clear it. `report`: no one in Studio clears it. */
  readonly action: StorageAction;
  readonly why: string;
  /** The saved workspace a checkout row belongs to (the Cleanup section's link), or null. */
  readonly workspace_id: number | null;
}

export interface StorageReading {
  readonly at: string;
  readonly rows: readonly StorageRow[];
  readonly total_mb: number;
}

export interface StorageInput {
  readonly checkouts: readonly string[];
  readonly dataDir: string;
  /** The active Loomwright install folder, or null. */
  readonly activeInstall: string | null;
  /** Versions a live run or lane recorded: never offered. */
  readonly liveVersions: readonly string[];
  /** Whether the installed janitor reports a storage group (the guarded delete of a ticked version). */
  readonly janitorStorage: boolean;
  readonly scratchRoots: readonly string[];
  /** Saved workspace ids by checkout path. */
  readonly workspaceIds?: Readonly<Record<string, number>>;
}

export interface StorageDeps {
  readonly exec: ExecFn;
  readonly isDir: (path: string) => boolean;
  readonly listDir: (path: string) => readonly string[];
  readonly now: () => Date;
}

export const REAL_STORAGE_DEPS: Omit<StorageDeps, "exec" | "now"> = {
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  listDir: (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  },
};

/** D71: no delete row without a check that nothing is lost; until a part has one, it is report only. */
const NO_LOSS_RULE = "Report only: Studio deletes nothing here until a check proves nothing is lost (D71).";

/** The data folder's named parts, each its own report row so the owner sees where the space goes (D70, D71). */
const STUDIO_DATA_PARTS: readonly { readonly folder: string; readonly what: string; readonly why: string }[] = [
  { folder: "app", what: "Studio's installed app", why: "The app Studio runs from: removed by uninstalling Studio, never from here." },
  { folder: "loomwright-meta", what: "Loomwright run history Studio keeps", why: `Run history the cockpit reads. ${NO_LOSS_RULE}` },
  { folder: "loomwright-state", what: "Loomwright state Studio keeps", why: `Run state the cockpit reads. ${NO_LOSS_RULE}` },
  { folder: "loomwright-reports", what: "Loomwright reports Studio read", why: `The latest report of each kind per project. ${NO_LOSS_RULE}` },
  { folder: "memory", what: "Your crew's memory files", why: "Your files (invariant 8): Studio never deletes them." },
  { folder: "logs", what: "Studio's logs", why: NO_LOSS_RULE },
  { folder: "backups", what: "Studio's database backups", why: NO_LOSS_RULE },
];

/** `du -sk <path>`'s size in MB, or null when it could not be read. */
async function sizeMb(exec: ExecFn, path: string): Promise<number | null> {
  const du = await exec("/usr/bin/du", ["-sk", path]);
  const kb = /^\s*(\d+)\s/.exec(du.stdout)?.[1];
  // du exits non-zero when one file inside can't be read, yet prints the total it could: a total is kept.
  return kb === undefined ? null : Math.round(Number(kb) / 1024);
}

/** The scratch roots Claude Code uses on this machine for `uid`. */
export function claudeScratchRoots(tmpdir: string, uid: number): string[] {
  return [`/private/tmp/claude-${uid}`, join(tmpdir, `claude-${uid}`)];
}

export async function readStorage(input: StorageInput, deps: StorageDeps): Promise<StorageReading> {
  type Pending = Omit<StorageRow, "size_mb">;
  const pending: Pending[] = [];
  if (input.activeInstall !== null) {
    const cache = dirname(input.activeInstall);
    const active = basename(input.activeInstall);
    for (const version of [...deps.listDir(cache)].sort()) {
      const path = join(cache, version);
      if (!deps.isDir(path)) continue;
      const isActive = version === active;
      const live = input.liveVersions.includes(version);
      pending.push({
        id: `plugin-version:${version}`,
        workspace_id: null,
        what: `Loomwright ${version} in Claude Code's plugin cache`,
        path,
        action: isActive || live || !input.janitorStorage ? "report" : "janitor",
        why: isActive
          ? "The active install: never removable."
          : live
            ? "A live run or lane recorded this version: never removable while it runs."
            : input.janitorStorage
              ? "An old version: tick it under Cleanup in the project's Settings and janitor deletes it after a re-check."
              : "An old version. This Loomwright's janitor has no storage group yet, so Studio offers no delete; it appears under Cleanup in the project's Settings once janitor has one.",
      });
    }
  }
  for (const checkout of input.checkouts) {
    const workspace_id = input.workspaceIds?.[checkout] ?? null;
    const worktrees = join(checkout, ".claude", "worktrees");
    if (deps.isDir(worktrees)) pending.push({ id: `worktrees:${checkout}`, what: `Claude Code worktrees of ${basename(checkout)}`, path: worktrees, workspace_id, action: "report", why: "Claude Code's, not Studio's: remove a worktree from its own session or with git worktree remove." });
    const lanes = `${checkout}-lanes`;
    if (deps.isDir(lanes)) pending.push({ id: `lanes:${checkout}`, what: `Loomwright lanes of ${basename(checkout)}`, path: lanes, workspace_id, action: "janitor", why: "Loomwright's lanes: a finished lane's folder is a janitor row under Cleanup in the project's Settings." });
  }
  const dataParts = deps.isDir(input.dataDir) ? STUDIO_DATA_PARTS.filter((part) => deps.isDir(join(input.dataDir, part.folder))) : [];
  for (const part of dataParts) pending.push({ id: `studio-data:${part.folder}`, what: part.what, path: join(input.dataDir, part.folder), workspace_id: null, action: "report", why: part.why });
  for (const root of input.scratchRoots) {
    if (deps.isDir(root) && !pending.some((p) => p.path === root)) pending.push({ id: `scratch:${root}`, what: "Claude Code's scratch space", path: root, workspace_id: null, action: "report", why: "Claude Code's, not Studio's: it clears its own scratch space; quitting idle sessions frees it." });
  }
  const sized = await Promise.all(pending.map(async (p): Promise<StorageRow> => ({ ...p, size_mb: await sizeMb(deps.exec, p.path) })));
  if (deps.isDir(input.dataDir)) {
    // The rest of the data folder (the database, settings and anything unnamed): its total less the parts above, so
    // the rows add up to the folder and nothing is counted twice. Null when the total or a part could not be read.
    const total = await sizeMb(deps.exec, input.dataDir);
    const parts = sized.filter((r) => r.id.startsWith("studio-data:"));
    const rest = total === null || parts.some((r) => r.size_mb === null) ? null : Math.max(0, total - parts.reduce((sum, r) => sum + (r.size_mb ?? 0), 0));
    sized.push({ id: "studio-data", what: "Studio's database and settings", path: input.dataDir, workspace_id: null, action: "report", size_mb: rest, why: `The rest of Studio's data folder: the live database and settings. ${NO_LOSS_RULE}` });
  }
  const rows = sized.sort((a, b) => (b.size_mb ?? -1) - (a.size_mb ?? -1) || a.id.localeCompare(b.id));
  return { at: deps.now().toISOString(), rows, total_mb: rows.reduce((sum, r) => sum + (r.size_mb ?? 0), 0) };
}

/** Whether any saved workspace's latest janitor report has a `storage` group (Loomwright's proposed storage rows). */
export function janitorHasStorage(store: import("../store/store.js").Store, dataDir: string, readText: (path: string) => string | undefined): boolean {
  const paths = store.prepare<[], { result_path: string | null }>("SELECT result_path FROM loomwright_report_results WHERE report = 'janitor' AND status = 'ok'").all();
  for (const { result_path } of paths) {
    if (result_path === null) continue;
    const text = readText(result_path.startsWith("/") ? result_path : join(dataDir, result_path));
    if (text === undefined || text.length > 8 * 1024 * 1024) continue;
    try {
      const body = JSON.parse(text) as { groups?: unknown };
      if (Array.isArray(body.groups) && body.groups.some((g) => typeof g === "object" && g !== null && (g as { group?: unknown }).group === "storage")) return true;
    } catch {
      // An unreadable body says nothing about a storage group.
    }
  }
  return false;
}

/** The Loomwright versions a live Studio session runs on (`sessions.loomwright_path`): never offered for deletion. */
export function liveLoomwrightVersions(store: import("../store/store.js").Store): string[] {
  return store
    .prepare<[], { loomwright_path: string }>("SELECT DISTINCT loomwright_path FROM sessions WHERE loomwright_path IS NOT NULL AND status IN ('starting', 'running')")
    .all()
    .map((r) => basename(r.loomwright_path));
}
