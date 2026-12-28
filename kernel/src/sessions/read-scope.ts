// D96: what a project Manager's wake session may read, and how its file tools are listed at all.
//
// A Manager wake (`lw-manager-*`, D57, D65) grounds its answer in the run's own files and the PR. Two kernel facts
// decide what it can read, and both are the kernel's, never the charter's (invariant 3):
//
// 1. **The search tools are listed only when the launch names them.** Probed 2026-12-15 on the bundled CLI 2.1.284
//    (SDK 0.3.284): a session started with no `--allowedTools` lists `Bash` and `Read` but no `Glob` or `Grep` (the
//    CLI's embedded search: "Grep is not available in this session — search file contents with `grep` via the Bash
//    tool instead"); naming both in `--allowedTools` lists both, and naming `Read` alone lists neither (probe p21,
//    `docs/evidence/p21-search-tools-allowed-tools.md`). The kernel never passed one, so since
//    session 486 every Grep and Glob call of every kernel session failed "No such tool available", and a Manager (no
//    Bash, D45) could only `Read` a file by its exact name: Manager session 601 hit EISDIR on lane L18's folder and
//    escalated event 122534 "my tools can't list the lane folders". `searchToolOptIn` is what the session manager now
//    passes: exactly the policy's own `Glob` / `Grep`. It adds no tool the policy does not grant, and the kernel's
//    PreToolUse gate still decides every call first.
// 2. **The reads are scoped to the Manager's runs** (`ReadScope`, set only by the brain handler for a Manager wake,
//    `managerReadScope` in `../automate/manager-reads.ts`, and by a question card's check, `projectReadScope`, D199): `Read`, `Glob` and `Grep` must name a path inside a root
//    (each project checkout the agent manages, its `<checkout>-lanes/` folder, Loomwright's state under the data dir,
//    the agent's memory, the session's Loomwright install); the kernel's GitHub read tools must name a repo the agent's
//    projects name. Anything else is denied `read_scope`. Reads only: a wake has no write tool (D45's charter scope),
//    and writes, pushes and merges stay behind the approval gate and Loomwright's merge gate.
//
// Paths are compared after `realpath` of the nearest existing ancestor (`resolvedPath`), so a symlink inside a root
// that points outside it is read as where it points. A Glob pattern with a `..` segment is refused unread, with `\` or `/`
// around it. A path written as Windows writes one, or on a Windows drive (`/mnt/c`), is outside every root (D238).
import { isAbsolute, resolve, sep } from "node:path";
import { resolvedPath } from "../protected-paths.js";
import { isOnWindowsDrive, isWindowsPath } from "./windows-names.js";

/** The kernel's GitHub read tools a Manager wake lists (`../integrations/github/tools.ts`), by tool name. */
export const SCOPED_GITHUB_READ_TOOLS: readonly string[] = Object.freeze([
  "kernel_github_pr_get",
  "kernel_github_pr_files",
  "kernel_github_pr_comments",
  "kernel_github_pr_diff",
]);

/** The SDK's name for a kernel tool. Kept literal: this module may not import the tool server. */
const KERNEL_PREFIX = "mcp__kernel__";

/** D96: where a Manager wake may read. Kernel-built only; a charter or a caller's policy never sets it. */
export interface ReadScope {
  /** Absolute directories: a file tool's path must be one of them or inside one. */
  readonly roots: readonly string[];
  /** `<owner>/<repo>`: the repos the kernel's GitHub read tools may name (case-insensitive). */
  readonly repos: readonly string[];
  /** D199: refuse a Glob that could take a folder for a missing file (`folderBlindGlob`). */
  readonly folderSafeGlob?: true;
}

/** The claude tools whose CLI listing needs an opt-in (item 1 above). */
const SEARCH_TOOLS: readonly string[] = Object.freeze(["Glob", "Grep"]);

/** The `allowedTools` the session manager passes the SDK: the policy's own Glob and Grep, or `[]`. */
export function searchToolOptIn(allowedTools: readonly string[]): string[] {
  return SEARCH_TOOLS.filter((t) => allowedTools.includes(t));
}

/** The GitHub read tools as a session's `allowedTools` lists them. */
export function scopedGithubToolNames(): string[] {
  return SCOPED_GITHUB_READ_TOOLS.map((t) => `${KERNEL_PREFIX}${t}`);
}

/** Whether `p` (absolute) is `root` or inside it, both already resolved. */
function within(path: string, base: string): boolean {
  // Case-insensitive, as APFS is by default (`protected-paths.ts` reads it the same way).
  const p = path.toLowerCase();
  const root = base.toLowerCase();
  return p === root || p.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/** A `..` segment of a Glob pattern, between `/` or `\`, or at an edge of a brace alternative. */
const CLIMBS = /(^|[\\/{},])\.\.($|[\\/{},])/;

/** The literal directory a Glob pattern starts from: its segments up to the first one holding a glob character. */
function globBase(pattern: string): string {
  const segs = pattern.split("/");
  const out: string[] = [];
  for (const s of segs) {
    if (/[*?[\]{}]/.test(s)) break;
    out.push(s);
  }
  return out.join("/") || "/";
}

/**
 * The pattern to use instead of `pattern`, when its last segment could name a folder; undefined when it is fine. Glob
 * matches files only, so `**\/samples*` answers "No files found" beside a full `samples/` folder, and a live check
 * reported that folder missing (D199, `docs/evidence/p24-only-listed-tools.md`). A last segment with a dot, or of stars alone, is left as it is.
 */
export function folderBlindGlob(pattern: string): string | undefined {
  const cut = pattern.lastIndexOf("/") + 1;
  const last = pattern.slice(cut);
  if (last === "" || /[.{}]/.test(last) || /^\*+$/.test(last)) return undefined;
  return `${pattern.slice(0, cut)}{${last},${last}/**}`;
}

/** The resolved directories of `scope`'s roots (computed per call: a root may come into being during a run). */
function rootsOf(scope: ReadScope): string[] {
  return scope.roots.map((r) => resolvedPath(r));
}

/** `{ok: true}`, or the denial's text for the model: the path it named and the roots it may read. */
export type ReadScopeVerdict = { readonly ok: true } | { readonly ok: false; readonly detail: string };

/**
 * Whether file or GitHub read tool `tool` with `input`, called from `cwd`, stays inside `scope`. Tools outside the scope's
 * reach (any other tool) answer ok: the policy decided them. A path that is not a non-empty string is refused.
 */
export function readScopeVerdict(scope: ReadScope, tool: string, input: unknown, cwd: string | undefined): ReadScopeVerdict {
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  if (tool.startsWith(KERNEL_PREFIX) && SCOPED_GITHUB_READ_TOOLS.includes(tool.slice(KERNEL_PREFIX.length))) {
    const repo = typeof args.repo === "string" ? args.repo.toLowerCase() : "";
    if (scope.repos.some((r) => r.toLowerCase() === repo)) return { ok: true };
    return { ok: false, detail: `read_scope: ${JSON.stringify(String(args.repo ?? ""))} is not a repo of the projects you manage (${scope.repos.join(", ") || "none"})` };
  }
  if (!["Read", "Glob", "Grep"].includes(tool)) return { ok: true };
  const base = cwd ?? "/";
  const named: string[] = [];
  if (tool === "Read") {
    if (typeof args.file_path !== "string" || args.file_path === "") return { ok: false, detail: "read_scope: Read needs a file_path" };
    named.push(args.file_path);
  } else {
    if (args.path !== undefined && (typeof args.path !== "string" || args.path === "")) return { ok: false, detail: `read_scope: ${tool}'s path must be a directory path` };
    named.push(typeof args.path === "string" ? args.path : base);
    if (tool === "Glob") {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      if (CLIMBS.test(pattern)) return { ok: false, detail: "read_scope: a Glob pattern may not hold a .. segment" };
      const wider = scope.folderSafeGlob === true ? folderBlindGlob(pattern) : undefined;
      if (wider !== undefined) return { ok: false, detail: `read_scope: Glob lists files, never folders, so this pattern would miss a folder of that name. Use ${JSON.stringify(wider)}` };
      if (isAbsolute(pattern)) named.push(globBase(pattern));
    }
  }
  const roots = rootsOf(scope);
  for (const p of named) {
    // The CLI trims a path and opens `~` as the home folder after this check, so neither is read here.
    if (p !== p.trim() || p.startsWith("~")) return { ok: false, detail: `read_scope: write ${JSON.stringify(p)} as a plain path from /, with no ~ and no space at either end` };
    const abs = resolvedPath(isAbsolute(p) ? p : resolve(base, p));
    if (isWindowsPath(p) || isOnWindowsDrive(abs) || !roots.some((r) => within(abs, r))) {
      return { ok: false, detail: `read_scope: ${p} is outside what a Manager reads. Read inside: ${scope.roots.join("; ")}` };
    }
  }
  return { ok: true };
}

/** A scope's roots with `extra` (absolute) added once each. */
export function withRoots(scope: ReadScope, extra: readonly (string | undefined)[]): ReadScope {
  const roots = [...scope.roots];
  for (const e of extra) if (e !== undefined && e !== "" && !roots.includes(e)) roots.push(e);
  return Object.freeze({ ...scope, roots: Object.freeze(roots) });
}

/** `<checkout>-lanes`: every run's lane folders of a project (`../loomwright/lanes.ts` `lanesRootOf` without the run). */
export function lanesFolderOf(checkout: string): string {
  return `${resolve(checkout)}-lanes`;
}
