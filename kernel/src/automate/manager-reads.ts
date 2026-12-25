// D96: what a project Manager's wake session reads (`../sessions/read-scope.ts`): the runs of the projects it manages.
//
// The brain handler sets this on the session policy of every Manager wake (`isManagerWakeRef`), never on any other
// session; a charter or settings file can't set it. The roots, for each saved workspace whose Manager slot names the
// agent: the checkout (its run file and sidecars, `.supervisor/`), the checkout's `-lanes` folder (every lane of its
// runs, `<checkout>-lanes/<run>/L*`: each lane's run file, result files, `salvage/`), and the repo for the kernel's
// GitHub read tools. Then Loomwright's host state under the data dir (D65's citation root) and the agent's own memory.
// Honest limit: the scope is the Manager's projects, not the one run a wake names, so a Manager of two projects reads
// both from either's wake (the same set D65 lets it cite).
import { join, resolve } from "node:path";
import { lanesFolderOf } from "../sessions/read-scope.js";
import type { ReadScope } from "../sessions/read-scope.js";
import type { Store } from "../store/index.js";
import { LOOMWRIGHT_STATE_ROOT } from "./question-routing.js";

/** The scope of a Manager wake whose agent manages no project: no root and no repo, so every read is refused. */
export const NO_READS: ReadScope = Object.freeze({ roots: Object.freeze([]), repos: Object.freeze([]) });

/** Whether agent `agent` manages any saved project now (a wake is dropped at delivery when it does not, D96). */
export function managesAProject(store: Store, agent: string): boolean {
  return store.prepare<[string], number>("SELECT 1 FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id WHERE c.manager = ? LIMIT 1").pluck().get(agent) !== undefined;
}

/**
 * Agent `agent`'s Manager read scope, with `memoryDir` (its session cwd). It fails closed: an agent that manages no
 * project (reassigned or unsaved while its wake was queued) gets `NO_READS`, never the charter's plain reads.
 */
export function managerReadScope(store: Store, agent: string, memoryDir: string): ReadScope {
  const rows = store
    .prepare<[string], { path: string; repo: string | null }>(
      "SELECT w.path, w.repo FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id WHERE c.manager = ? ORDER BY w.id",
    )
    .all(agent);
  if (rows.length === 0) return NO_READS;
  const roots = new Set<string>();
  const repos = new Set<string>();
  for (const r of rows) {
    roots.add(resolve(r.path));
    roots.add(lanesFolderOf(r.path));
    if (r.repo !== null && r.repo !== "") repos.add(r.repo);
  }
  roots.add(join(store.dataDir, LOOMWRIGHT_STATE_ROOT));
  roots.add(resolve(memoryDir));
  return Object.freeze({ roots: Object.freeze([...roots]), repos: Object.freeze([...repos]) });
}

/**
 * D199: what the check of one question card reads: its project's checkout, that checkout's lane folders and its repo.
 * Narrower than a Manager's: no other project, no agent's memory, and no Loomwright host state.
 */
export function projectReadScope(store: Store, workspaceId: number): ReadScope {
  const w = store.prepare<[number], { path: string; repo: string | null }>("SELECT path, repo FROM saved_workspaces WHERE id = ?").get(workspaceId);
  if (w === undefined) return NO_READS;
  return Object.freeze({ roots: Object.freeze([resolve(w.path), lanesFolderOf(w.path)]), repos: Object.freeze(w.repo === null || w.repo === "" ? [] : [w.repo]) });
}
