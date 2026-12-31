// Which git folders a workspace works in: the fence lets a session write to them, apart from the parts git would run
// later (hooks, settings). A `.git` file is only believed when the folder it names points back at it, so a session
// can't widen the next one's fence by writing a `.git` file that names some other folder.
import { lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { resolvedPath } from "../protected-paths.js";
import { readPlain } from "./read-plain.js";

export interface GitDirs {
  /** The top of the checkout (it holds `.git`). */
  readonly top: string;
  /** The folder with the history, hooks and settings, shared by every worktree. */
  readonly common: string;
  /** A linked worktree's own part of it, with its branch and index. */
  readonly own?: string;
}

export function gitDirsOf(cwd: string): GitDirs | undefined {
  for (let dir = resolvedPath(cwd); ; dir = dirname(dir)) {
    const dotGit = join(dir, ".git");
    try {
      const st = lstatSync(dotGit);
      if (st.isDirectory()) return { top: dir, common: dotGit };
      if (st.isFile()) return linkedWorktree(dir, dotGit);
      return undefined;
    } catch {
      if (dirname(dir) === dir) return undefined;
    }
  }
}

function linkedWorktree(top: string, dotGit: string): GitDirs | undefined {
  try {
    const named = /^gitdir: (.+)$/m.exec(readPlain(dotGit))?.[1];
    if (named === undefined) return undefined;
    const own = resolvedPath(resolve(top, named.trim()));
    const common = dirname(dirname(own));
    if (basename(dirname(own)) !== "worktrees" || basename(common) !== ".git") return undefined;
    if (resolvedPath(resolve(own, readPlain(join(own, "gitdir")).trim())) !== resolvedPath(dotGit)) return undefined;
    return { top, common, own };
  } catch {
    return undefined;
  }
}
