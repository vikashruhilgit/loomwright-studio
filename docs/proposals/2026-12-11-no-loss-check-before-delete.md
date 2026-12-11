# Accepted proposal (D71): no delete without a no-loss check

- **Status:** accepted. The owner approved **D71** in `docs/DECISIONS.md` on 2026-12-11. Nothing here is built yet.
- **Date:** 2026-12-11.
- **Asked by:** the owner, while settling #424's Studio data-folder row: "before delete we need to make sure it's stale or left-out data from already merged work, so by removing we don't lose anything", and "this should be a system-wide check". Asked whether "the work landed" may also mean a deliberately abandoned branch, the owner answered "PR merged only".
- **Read against:**
  - Studio `main` at `3ee3c315`;
  - Loomwright 18.13.1, the active install (`~/.claude/plugins/cache/atelier/loomwright/18.13.1`).

Loomwright paths below are relative to that install. Studio paths are relative to this repo.

This file has two parts:

1. [What exists today](#1-what-exists-today-checked-in-code): what is already checked before a delete.
2. [The Loomwright requirement draft](#2-loomwright-requirement-draft-a-no-loss-check-in-janitors-act): the check in janitor's `act`. It is ready to copy into Loomwright's requirements folder. No Loomwright PR is opened from here.

---

## 1. What exists today (checked in code)

### Loomwright: dirty and unpushed are checked for lanes, merged is not checked anywhere

- `lane-remove` refuses a lane that is dirty, unpushed or live (`janitor-report.sh:598`, the row's reason).
- The plugin-adjacent rows report a checkout's uncommitted and unpushed counts (`janitor-report.sh:857-859`), as evidence only.
- No janitor code asks whether a branch's PR was merged: there is no `merge-base --is-ancestor` and no `gh pr view … state` in `janitor-report.sh`.

### Studio: every delete goes to someone else's guarded helper

- Studio deletes nothing itself today. The System health page's storage rows are `report` or `janitor` (`kernel/src/health/storage.ts`). A `janitor` row is acted on through the Cleanup tab's guarded `janitor-act`.
- Studio's own data folder is split into its named parts and the rest. Each is report only (D71), because measured on the owner's machine on 2026-12-11 nothing in it is both large and safe to delete: `app/` (302 MB) is the installed app, `studio.db` (55 MB) is the live database, `loomwright-meta` (11 MB) is run history, `memory/` is the owner's files (invariant 8), and `logs/` and `backups/` together are 24 KB.

## 2. Loomwright requirement draft: a no-loss check in janitor's `act`

### Status: pending

### Problem

janitor's `act` deletes lanes, worktrees, branches and (with D70's storage group) old plugin versions after a re-check that the row did not change. A re-check that the row is the same does not prove that deleting it loses nothing. A worktree whose branch was pushed but never merged, or whose PR was closed unmerged, is removable today if it is clean and pushed. Its work then survives only as a remote branch that nothing points the owner to.

### The check

Before any row that deletes a folder, a branch or a worktree is acted on, `act` proves all of:

1. **Nothing unsaved:** no uncommitted or untracked files (`git status --porcelain` is empty) and no local-only commits (`@{upstream}..HEAD` is 0; no upstream counts as unsaved).
2. **The work landed:** the branch's PR is **merged** (`gh pr view <branch> --json state` is `MERGED`). Ancestry alone is not enough, because a squash merge rewrites the commits, so `merge-base --is-ancestor` reads a squash-merged branch as unmerged. A branch with commits and no PR, or a closed unmerged PR, does **not** pass: the owner's ruling is "PR merged only". A branch with no commits of its own beyond its base passes as having nothing to lose.
3. **Nothing live uses it:** no live session, lane or run on it, and no open PR on its branch.
4. **Nothing points at it:** for a row that is not a git checkout (a plugin version, a report or state folder), no live run, lane or recorded run state refers to it. This is ruling 3's rule for plugin versions, applied to every kind.

### Behaviour

- **Fail closed.** A check that cannot be answered (no `gh`, no auth, no upstream, an unknown row kind) means the row is not acted on. Its reason says which check could not be answered.
- **Twice.** `janitor-report.sh` puts the check's evidence on the row (`merged: PR #418`, `0 uncommitted`, `0 unpushed`, `no live session`). `act` runs it again right before deleting, as it re-checks a pid today, and refuses with `changed` when anything differs.
- **Every deleting kind declares its check.** A row kind that deletes and has no check is reported as `act=none` with the reason "no no-loss check for this kind yet".
- `worktree-prune` of a folder that is already missing is unchanged: git's metadata is all it removes.

### Acceptance tests

- A clean, pushed worktree whose PR is merged by squash passes; the same worktree with its PR closed unmerged is refused, with the reason naming the PR's state.
- A worktree with one untracked file is refused, whatever its PR's state.
- A branch with no upstream is refused as unsaved.
- With `gh` missing or unauthenticated, every row that needs check 2 is refused, and the reason says so.
- A plugin version that a live lane recorded is refused; an old version nothing recorded passes.
- A row whose PR state changes from `MERGED` to anything else between report and `act` (a re-opened PR) is refused as `changed`.

### Rejected

- **Ancestry as the merged test:** wrong for every squash merge.
- **Accepting a deliberately abandoned branch on the owner's say-so on the card:** the owner chose "PR merged only" (2026-12-11). An abandoned branch is deleted by the owner by hand, outside janitor.
- **The check in Studio only:** a terminal-started janitor would delete without it. Studio shows the evidence; Loomwright enforces it (the owner's direction of 2026-12-08, build it in Loomwright).
