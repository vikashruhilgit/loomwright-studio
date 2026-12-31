// The disk page's Worktrees section (D133): each saved checkout's linked worktrees (`.claude/worktrees/*` and any
// other `git worktree add`), each with its size and the facts that decide whether removing it could lose work: a live
// process in it, uncommitted or untracked files, commits with no upstream or not pushed, a lock. Report only: Claude
// Code's worktrees are the host's (D70), and a removal goes through janitor's sweep, whose act runs D71's no-loss check
// (merged PR, nothing unsaved, nothing live) right before it removes anything. Read-only `git` calls, each with a limit.
import { basename } from "node:path";
import type { ExecFn } from "../sample.js";
import { forProject, workStarter } from "../../sessions/work-user.js";
import { parseLsofCwd } from "../parse.js";
import type { DiskRow, DiskSection } from "./types.js";
import { SECTION_TITLES, bySize, totalOf } from "./types.js";
import { bounded, duMb } from "./fs.js";
import { SECTION_DEADLINE_MS } from "./caches.js";

const GIT_TIMEOUT_MS = 10_000;

export interface WorktreeRecord {
  readonly path: string;
  readonly branch: string | null;
  readonly locked: boolean;
  readonly prunable: boolean;
}

/** `git worktree list --porcelain`'s records, the first (the main checkout) left out. */
export function parseWorktreeList(text: string): WorktreeRecord[] {
  const out: WorktreeRecord[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split("\n").filter((l) => l !== "");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path, branch, locked: lines.some((l) => l === "locked" || l.startsWith("locked ")), prunable: lines.some((l) => l === "prunable" || l.startsWith("prunable ")) });
  }
  return out.slice(1);
}

export interface WorktreeScanDeps {
  readonly exec: ExecFn;
  readonly git: string;
  /** Default: the Mac's. */
  readonly lsof?: string;
  /** Whether another user runs the sessions. Default: as it is here. */
  readonly secondUser?: boolean;
  readonly checkouts: readonly string[];
  /** Saved workspace ids by checkout path: the Cleanup section's link. */
  readonly workspaceIds: Readonly<Record<string, number>>;
  readonly now: () => Date;
}

/** A worktree's name: its folder, or its last two folders when the folder alone says nothing (Loomwright's wave `…/wt`). */
export function shortName(path: string): string {
  const parts = path.split("/").filter((p) => p !== "");
  const last = parts[parts.length - 1] ?? path;
  return last.length <= 3 && parts.length >= 2 ? `${parts[parts.length - 2]}/${last}` : last;
}

const inside = (cwd: string, dir: string): boolean => cwd === dir || cwd.startsWith(`${dir}/`);

export async function scanWorktrees(deps: WorktreeScanDeps): Promise<DiskSection> {
  const startMs = deps.now().getTime();
  // A worktree's place is what the project's own files say: git looks at it only as a part of that project.
  const inProject = (checkout: string, args: readonly string[]) => forProject(checkout, () => deps.exec(deps.git, args, { timeoutMs: GIT_TIMEOUT_MS }));
  const records: { checkout: string; wt: WorktreeRecord }[] = [];
  const notes: string[] = [];
  for (const checkout of deps.checkouts) {
    const list = await inProject(checkout, ["-C", checkout, "worktree", "list", "--porcelain"]);
    if (!list.ok) {
      notes.push(`${basename(checkout)}: git could not list its worktrees.`);
      continue;
    }
    for (const wt of parseWorktreeList(list.stdout)) records.push({ checkout, wt });
  }
  // One read of every process's working directory: a worktree with a process in it is in use, whoever started it.
  const lsof = records.length === 0 ? { ok: true, stdout: "", message: "" } : await deps.exec(deps.lsof ?? "/usr/sbin/lsof", ["-d", "cwd", "-Fn"], { timeoutMs: 20_000 });
  // In Studio's Linux the kernel sees nothing of the sessions' programs, and says so nowhere: that user looks too.
  const theirs = records.length === 0 || !(deps.secondUser ?? workStarter() !== undefined) ? undefined : await deps.exec(deps.lsof ?? "/usr/sbin/lsof", ["-d", "cwd", "-Fn"], { timeoutMs: 20_000, asSessions: true });
  // Its own look is always among them, so none at all means that the look failed.
  const theirCwds = theirs === undefined ? undefined : parseLsofCwd(theirs.stdout);
  const cwds = theirCwds?.size === 0 ? [] : [...parseLsofCwd(lsof.stdout).entries(), ...(theirCwds?.entries() ?? [])];
  if (records.length > 0 && cwds.length === 0) notes.push("The kernel could not read which processes run where, so every worktree is treated as possibly in use.");
  const facts = await bounded(records, 2, startMs + SECTION_DEADLINE_MS, () => deps.now().getTime(), async ({ checkout, wt }) => {
    if (wt.prunable) return { size: null, dirty: null, ahead: null, upstream: null };
    const [size, status, upstream] = await Promise.all([
      duMb(deps.exec, wt.path),
      inProject(checkout, ["-C", wt.path, "status", "--porcelain"]),
      inProject(checkout, ["-C", wt.path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    ]);
    const hasUpstream = upstream.ok && upstream.stdout.trim() !== "";
    const ahead = hasUpstream ? await inProject(checkout, ["-C", wt.path, "rev-list", "--count", "@{u}..HEAD"]) : undefined;
    return {
      size,
      dirty: status.ok ? status.stdout.split("\n").filter((l) => l.trim() !== "").length : null,
      // git says "no upstream configured" (or the like) when a branch has none: that is a fact, not a failure.
      upstream: upstream.ok ? hasUpstream : /no upstream|does not point to a branch|HEAD does not point/i.test(upstream.message) ? false : null,
      ahead: ahead === undefined ? null : ahead.ok ? Number.parseInt(ahead.stdout.trim(), 10) : null,
    };
  });
  const rows: DiskRow[] = records.map(({ checkout, wt }, i) => {
    const f = facts[i];
    const pids = cwds.filter(([, cwd]) => inside(cwd, wt.path)).map(([pid]) => pid);
    const lines: string[] = [];
    const blockers: string[] = [];
    if (wt.prunable) lines.push("Its folder is gone: only git's record of it is left (janitor's worktree-prune clears it).");
    if (f === undefined) lines.push("Not measured: the scan's time ran out.");
    if (pids.length > 0) blockers.push(`in use: ${pids.length === 1 ? "process" : "processes"} ${pids.slice(0, 5).join(", ")} ${pids.length === 1 ? "runs" : "run"} in it`);
    else if (cwds.length === 0 && records.length > 0) blockers.push("in use: unknown (the process read failed)");
    if (f?.dirty === null) blockers.push("uncommitted files: unknown (git status failed)");
    else if (f !== undefined && f.dirty > 0) blockers.push(`${f.dirty} uncommitted or untracked ${f.dirty === 1 ? "file" : "files"}`);
    if (f?.upstream === false) blockers.push("no upstream: its commits may exist only here");
    else if (f?.ahead !== null && f?.ahead !== undefined && f.ahead > 0) blockers.push(`${f.ahead} ${f.ahead === 1 ? "commit" : "commits"} not pushed`);
    else if (f !== undefined && !wt.prunable && f.ahead === null) blockers.push("pushed: unknown (git could not compare it with its upstream)");
    if (wt.locked) blockers.push("locked by git (`git worktree lock`)");
    const why =
      wt.prunable
        ? "Nothing to lose: the folder is already gone."
        : blockers.length > 0
          ? `Not safe to remove: ${blockers.join("; ")}.`
          : "Clean and pushed, with nothing running in it. Janitor's sweep removes it once its PR is merged (it checks that, D71); else remove it from its own session.";
    const workspace = deps.workspaceIds[checkout];
    return {
      id: wt.path,
      what: `${shortName(wt.path)}${wt.branch === null ? "" : ` (${wt.branch})`}`,
      path: wt.path,
      size_mb: f?.size ?? null,
      kind: "worktree" as const,
      why,
      facts: [`A worktree of ${basename(checkout)}.`, ...lines],
      action: null,
      link: workspace === undefined ? null : { href: `#/loomwright/${workspace}/cleanup`, label: `Open ${basename(checkout)}'s Cleanup` },
    };
  });
  const end = deps.now();
  return {
    id: "worktrees",
    title: SECTION_TITLES.worktrees,
    state: "ok",
    at: end.toISOString(),
    took_ms: end.getTime() - startMs,
    note: deps.checkouts.length === 0 ? "No saved checkout: add a project in Loomwright to see its worktrees." : notes.length === 0 ? null : notes.join(" "),
    rows: bySize(rows),
    actions: [],
    total_mb: totalOf(rows),
  };
}
