// D193: the owner's "keep item states fresh" setting, off by default (invariant 1). While it is on for a project, the
// due work runs Loomwright's `backlog` report again, and only that report: after a run file or requirement file of the
// checkout changed since the last read, at most once an hour, and only while Loomwright's own `machine-load` reading
// says the Mac is not busy. A load that can't be read holds it too: the owner asked for "only when the Mac isn't busy".
// Every other report keeps its own schedule (`runDueReportRefreshes`). Nothing runs while the kill switch is engaged,
// and a kill switch or update hold engaged during the load reading stops the item list's read.
// The kernel refuses the write to a kernel-started session (route and API server), so only the owner turns it on or off.
import { readRunText } from "../fence/read-plain.js";
import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { isReportRunning, machineLoadState, readReportResults, refreshReports } from "./reports.js";
import type { DueReportDeps, ReportWorkspace } from "./reports.js";
import { isUpdateHeld } from "./update-hold.js";

/** The setting's file, under the data dir's protected `config/`. */
export const ITEM_REFRESH_FILE = join("config", "loomwright-item-refresh.json");
/** The least time between two reads of the item list (the owner's "at most once an hour"). */
export const ITEM_REFRESH_MIN_MS = 60 * 60_000;
/** How long an unchanged checkout, a busy Mac or a refused read waits before it is looked at again. */
export const ITEM_REFRESH_WAIT_MS = 10 * 60_000;
/** The report that holds the item list. */
const BOARD = "backlog";
/** The machine-load states that let it run (`unknown` reads as `ok`, as every Loomwright caller treats it). */
const CALM: ReadonlySet<string> = new Set(["ok", "unknown"]);
/** The most files one look for a change stats. */
const MAX_STATS = 5000;

type Raw = Record<string, { readonly path?: unknown; readonly set_at?: unknown }>;

function readRaw(dataDir: string): Raw | undefined {
  try {
    const parsed: unknown = JSON.parse(readRunText(join(dataDir, ITEM_REFRESH_FILE)));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Raw) : undefined;
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? {} : undefined;
  }
}

/** Whether the owner turned it on for `workspace` (an entry for another path is not this project's). */
export function itemRefreshOn(dataDir: string, workspace: ReportWorkspace): boolean {
  const raw = readRaw(dataDir);
  return raw !== undefined && Object.hasOwn(raw, String(workspace.id)) && raw[String(workspace.id)]?.path === workspace.path;
}

/** Turn it on or off for `workspace`; false when the file can't be read (a hand edit is never overwritten). */
export function setItemRefresh(dataDir: string, workspace: ReportWorkspace, on: boolean, at: Date): boolean {
  const raw = readRaw(dataDir);
  if (raw === undefined) return false;
  const rest = Object.entries(raw).filter(([id]) => id !== String(workspace.id));
  const file = join(dataDir, ITEM_REFRESH_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(Object.fromEntries([...rest, ...(on ? [[String(workspace.id), { path: workspace.path, set_at: at.toISOString() }]] : [])]), null, 2)}\n`);
  return true;
}

const WRITE_PATH = /^\/loomwright\/workspaces\/[^/]+\/item-refresh\/?$/;

/** Whether a request is the owner's write of the setting (the API server refuses it to a kernel-started session). */
export function isItemRefreshWrite(method: string | undefined, path: string): boolean {
  return method === "PUT" && WRITE_PATH.test(path);
}

/** Whether a run file, a requirement file or one of their folders changed after `since` (ms). Symlinks are not followed. */
export function itemsChangedSince(checkout: string, since: number): boolean {
  let left = MAX_STATS;
  const walk = (dir: string, depth: number): boolean => {
    try {
      const st = lstatSync(dir);
      if (!st.isDirectory()) return false;
      if (st.mtimeMs > since) return true;
      for (const name of readdirSync(dir)) {
        if (left-- <= 0) return true;
        const abs = join(dir, name);
        const child = lstatSync(abs);
        if (child.isDirectory() ? depth > 0 && walk(abs, depth - 1) : child.isFile() && name.endsWith(".md") && child.mtimeMs > since) return true;
      }
    } catch {
      // A folder that is missing or went away says nothing changed.
    }
    return false;
  };
  return walk(join(checkout, ".supervisor", "automate"), 0) || walk(join(checkout, ".supervisor", "requirements"), 4);
}

/** Per store: each workspace's next look (ms). In memory: a restart looks at once, and the hour still holds. */
const NEXT_LOOK = new WeakMap<Store, Map<number, number>>();

export type ItemRefreshOutcome = "read" | "busy" | "not_started";

/** One due-work tick: the workspaces it is reading again, each with how that ended. Never awaits them. */
export function runDueItemRefreshes(deps: DueReportDeps): readonly { readonly workspace_id: number; readonly done: Promise<ItemRefreshOutcome> }[] {
  const { store } = deps;
  if (isKillSwitchEngaged(store)) return [];
  const now = deps.now().getTime();
  let looks = NEXT_LOOK.get(store);
  if (looks === undefined) NEXT_LOOK.set(store, (looks = new Map()));
  const next = looks;
  const out: { workspace_id: number; done: Promise<ItemRefreshOutcome> }[] = [];
  for (const { id, path, state } of deps.listWorkspaces(store)) {
    if (state !== "ready" || now < (next.get(id) ?? 0) || !itemRefreshOn(store.dataDir, { id, path })) continue;
    if (isReportRunning(store, id, BOARD)) continue;
    const row = readReportResults(store, id).find((r) => r.report === BOARD);
    const last = row === undefined ? Number.NaN : Date.parse(row.started_at ?? "");
    if (Number.isFinite(last) && now - last < ITEM_REFRESH_MIN_MS) continue;
    next.set(id, now + ITEM_REFRESH_WAIT_MS);
    if (Number.isFinite(last) && !itemsChangedSince(path, last)) continue;
    const workspace: ReportWorkspace = { id, path };
    const done = (async (): Promise<ItemRefreshOutcome> => {
      const load = await machineLoadState(deps, workspace, []);
      if (load === null || !CALM.has(load)) return "busy";
      // The load reading takes time: the owner may have engaged the kill switch or the update hold meanwhile.
      if (isKillSwitchEngaged(store) || isUpdateHeld(store.dataDir)) return "not_started";
      const answer = refreshReports(deps, workspace, [BOARD]);
      if (!answer.ok || !answer.started.includes(BOARD)) return "not_started";
      await answer.done;
      return "read";
    })();
    out.push({ workspace_id: id, done });
  }
  return out;
}
