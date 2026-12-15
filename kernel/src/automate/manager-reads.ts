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

/** Agent `agent`'s Manager read scope, with `memoryDir` (its session cwd), or `undefined` when it manages no project. */
export function managerReadScope(store: Store, agent: string, memoryDir: string): ReadScope | undefined {
  const rows = store
    .prepare<[string], { path: string; repo: string | null }>(
      "SELECT w.path, w.repo FROM loomwright_project_crew c JOIN saved_workspaces w ON w.id = c.workspace_id WHERE c.manager = ? ORDER BY w.id",
    )
    .all(agent);
  if (rows.length === 0) return undefined;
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
