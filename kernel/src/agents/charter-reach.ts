// D115: where a crew member actually works, against the workspaces its charter lists.
//
// A member reaches a folder by two paths its charter's `workspaces` never shows:
//
// - a project's Manager slot (`loomwright_project_crew`, D56). The slot is a page run's workspace grant and the
//   Manager's wake read scope (D96); "assigning the Manager does not change its charter" (D56, open question 6).
// - a session the kernel started with that `cwd` (`sessions.cwd`): a page run's coordinator in the checkout, for one.
//
// So a Manager can serve a project for weeks while its charter, the Team inspector and the Chat composer's
// Workspace picker (which lists only the charter's workspaces) say nothing of it (live 2026-12-16: lw-manager's
// charter listed only studio-sandbox while 131 coordinator sessions ran in the loomwright checkout, project 3).
//
// This module only reads. `charterReach` returns the projects the member serves (`serves`) and each folder it
// reaches that no listed workspace holds (`mismatches`), in plain words. The owner adds one to the charter with
// `POST /agents/:id/workspaces/add` (`./roster.ts`), and only a path this read offers: nothing is ever added for
// them (invariant 1, D22). Folders under the data dir (a Manager wake's cwd is the member's own memory dir) are the
// kernel's, never a workspace, so they are never offered. A folder the settings reader would refuse
// (`workspaceProblem`) is still flagged, with `blocked` saying why it can't be added.
import { resolve } from "node:path";
import { isInsidePath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { workspaceProblem } from "./settings.js";

/** A saved project whose Manager slot names the member. */
export interface ServedProject {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  /** Whether a workspace the charter lists holds this project's folder; null when its settings file does not read ok (unknown, never "not listed"). */
  readonly listed: boolean | null;
  /** The project's question routing (`project_question_settings`): auto mode on, or how many kinds it allows the Manager. */
  readonly auto_mode: boolean;
  readonly allowed_kinds: number;
}

/** A folder the member reaches that no workspace in its charter holds. */
export interface WorkspaceMismatch {
  /** The folder to add: the saved project's path when it is one, else the session's own cwd. */
  readonly path: string;
  readonly workspace_id: number | null;
  readonly repo: string | null;
  /** The member is this project's Manager (D56's slot). */
  readonly manager_slot: boolean;
  /** Sessions the kernel started for the member in this folder (or inside it), and the newest one's start. */
  readonly sessions: number;
  readonly last_session_at: string | null;
  /** Why the settings reader would refuse the path as a workspace (`workspaceProblem`), or null when it can be added. */
  readonly blocked: string | null;
  /** The finding in plain words. */
  readonly line: string;
}

export interface CharterReach {
  readonly serves: readonly ServedProject[];
  /** `null` when the charter's workspaces are unknown (its settings file does not read ok): never "no mismatch". */
  readonly mismatches: readonly WorkspaceMismatch[] | null;
}

interface SavedRow {
  readonly id: number;
  readonly path: string;
  readonly repo: string | null;
}

/** The project name the owner knows a folder by: its repo's name, else its last path segment. */
function projectName(path: string, repo: string | null): string {
  if (repo !== null && repo !== "") return repo.split("/").pop() ?? repo;
  return path.split("/").filter((s) => s !== "").pop() ?? path;
}

function mismatchLine(m: Omit<WorkspaceMismatch, "line">, display: string): string {
  const name = projectName(m.path, m.repo);
  const reasons: string[] = [];
  if (m.manager_slot) reasons.push(`is ${name}'s Manager`);
  if (m.sessions > 0) reasons.push(`has run ${m.sessions} session${m.sessions === 1 ? "" : "s"} there${m.last_session_at === null ? "" : ` (latest ${m.last_session_at.slice(0, 16).replace("T", " ")}Z)`}`);
  const tail = m.blocked === null ? "" : ` It can't be added: ${m.blocked}.`;
  return `${display} ${reasons.join(" and ")}, but its charter doesn't list ${m.path}.${tail}`;
}

/**
 * Agent `agent`'s reach against `listed` (its settings file's `workspaces`, or null when that file does not read
 * ok). Read-only SQL and path checks; `display` names the member in each line.
 */
export function charterReach(store: Store, agent: string, display: string, listed: readonly string[] | null, homeDir: string): CharterReach {
  const saved = store.prepare<[], SavedRow>("SELECT id, path, repo FROM saved_workspaces ORDER BY id").all();
  const isListed = (path: string): boolean => listed !== null && listed.some((w) => isInsidePath(path, w));
  const slots = store
    .prepare<[string], SavedRow & { auto_mode: number | null; allowed_kinds: string | null }>(
      `SELECT w.id, w.path, w.repo, q.auto_mode, q.allowed_kinds FROM loomwright_project_crew c
         JOIN saved_workspaces w ON w.id = c.workspace_id
         LEFT JOIN project_question_settings q ON q.workspace_id = w.id
        WHERE c.manager = ? ORDER BY w.id`,
    )
    .all(agent);
  const serves: ServedProject[] = slots.map((s) => ({
    workspace_id: s.id,
    path: s.path,
    repo: s.repo,
    listed: listed === null ? null : isListed(s.path),
    auto_mode: s.auto_mode === 1,
    allowed_kinds: kindsCount(s.allowed_kinds),
  }));
  if (listed === null) return { serves, mismatches: null };

  // Each folder reached, keyed by the path to add: a saved project's path, else the session's resolved cwd.
  const reached = new Map<string, { workspace_id: number | null; repo: string | null; manager_slot: boolean; sessions: number; last: string | null }>();
  const entry = (path: string, ws: SavedRow | undefined) => {
    let e = reached.get(path);
    if (e === undefined) {
      e = { workspace_id: ws?.id ?? null, repo: ws?.repo ?? null, manager_slot: false, sessions: 0, last: null };
      reached.set(path, e);
    }
    return e;
  };
  for (const s of slots) if (!isListed(s.path)) entry(s.path, s).manager_slot = true;

  const cwds = store
    .prepare<[string], { cwd: string; n: number; last: string | null }>(
      "SELECT cwd, COUNT(*) AS n, MAX(COALESCE(started_at, created_at)) AS last FROM sessions WHERE agent = ? AND cwd IS NOT NULL AND cwd <> '' GROUP BY cwd",
    )
    .all(agent);
  const dataDir = store.dataDir;
  for (const c of cwds) {
    // The kernel's own folders (a Manager wake runs in the member's memory dir) are never a workspace.
    if (isInsidePath(c.cwd, dataDir) || isListed(c.cwd)) continue;
    // The innermost saved project holding the cwd (a worktree inside a checkout reads as the checkout).
    const ws = saved.filter((w) => isInsidePath(c.cwd, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
    const e = entry(ws?.path ?? resolve(c.cwd), ws);
    e.sessions += c.n;
    if (c.last !== null && (e.last === null || c.last > e.last)) e.last = c.last;
  }

  const mismatches = [...reached.entries()]
    .map(([path, e]): WorkspaceMismatch => {
      const base = { path, workspace_id: e.workspace_id, repo: e.repo, manager_slot: e.manager_slot, sessions: e.sessions, last_session_at: e.last, blocked: workspaceProblem(path, dataDir, homeDir) ?? null };
      return { ...base, line: mismatchLine(base, display) };
    })
    // A Manager slot first, then the most sessions, then by path: a stable order the owner reads top-down.
    .sort((a, b) => Number(b.manager_slot) - Number(a.manager_slot) || b.sessions - a.sessions || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { serves, mismatches };
}

function kindsCount(json: string | null): number {
  if (json === null) return 0;
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.length : 0;
  } catch {
    return 0;
  }
}

/** D115: whether `method path` is the owner's workspace add, which the API server refuses to a kernel-started session. */
export function isAgentWorkspaceAdd(method: string | undefined, path: string): boolean {
  return method === "POST" && /^\/agents\/[^/]+\/workspaces\/add\/?$/.test(path);
}
