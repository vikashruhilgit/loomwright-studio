# Disk detail page: what takes space, what is safe to clean, owner-approved cleanup (D133)

Status: first slice built in this PR. Owner request of 2026-12-17: the "Disk free" block on System health (D70) becomes
a way in to a page that shows what is taking space, which items are safe to clean, what each cleanup costs, and lets
the owner act from there. Measured on the owner's machine that day: 65 GB free of 460 GB, with large Docker build
caches and many repo clones and worktrees left behind by automated runs.

## 1. What the page shows

The page is `#/health/disk`, opened from the Disk free block's "What is using the space…" link. It has five sections,
each its own scan, each stamped with when it was measured and how long the measurement took:

| Section | Source (read-only) | Who acts, and how |
|---|---|---|
| **Docker** | `docker system df --format json` (the per-type totals and reclaimable figure) and `docker system df -v --format json` (each image, container, volume and build cache record) | The kernel, after a per-action approval card, runs one fixed Docker prune command (§3) |
| **Loomwright leftovers** | Each saved project's latest stored `/janitor` report (`janitor-report.sh --json`, already read by the cockpit): its lanes, worktrees, stale-state and storage groups, with `size_mb`, action and reason | Loomwright's janitor, through the project's Cleanup tab (its existing guarded `janitor-act`, which re-checks each row). Studio never deletes a Loomwright row itself (invariant 4) |
| **Worktrees and clones** | Each saved checkout's `git worktree list --porcelain`, and per worktree: `du -sk`, `git status --porcelain`, ahead-of-upstream count, and whether a live Studio session or Loomwright lane runs in it | Report only, with the facts that make it safe or not. A worktree is removed by janitor's sweep (when janitor says `would-remove`) or by its own session; Studio does not run `git worktree remove` (D70: Claude Code worktrees are the host's) |
| **Caches** | `du -sk` of a fixed list of well-known folders that exist on this machine (§2) | The tool's own clean command, found on disk, after a card. `$TMPDIR`, Flutter's pub cache and Gradle are report only |
| **Downloads** | The largest entries at the top level of `~/Downloads` (30 listed, the rest summed); unavailable, and said so, when macOS privacy refuses the read | Move to Trash per item, after a card that names the item |

Nothing is measured on page load except what the kernel already holds: each section reads its last measurement (held
in the kernel's memory until it is measured again, and marked stale once a cleanup of its own starts) and shows its age.
On the page's first read the kernel measures only the cheap sections (Docker and Loomwright leftovers); the `du`-heavy
ones wait for the owner's Measure. **Measure** or **Measure again** runs a fresh scan of
that section. A scan never deletes, never writes outside the kernel's own events, and never crawls the disk: it sizes
only the named folders, one `du` each, each with its own time limit, and the section's whole scan has a deadline.

## 2. Categories and their kind

Each row says what kind of data it is, because that is what decides whether a clean loses anything:

- **Regenerable cache:** rebuilt on demand; cleaning costs time on the next build or install, never data.
- **Docker data:** images and build cache are regenerable (pulled or rebuilt); containers and volumes may hold state.
- **Run leftovers:** Loomwright's lanes, worktrees and run state, judged by janitor and D71's no-loss check.
- **Your data:** `~/Downloads`. Never cleaned in bulk; each item is the owner's choice, and it goes to the Trash.
- **System temp:** `$TMPDIR` (`/var/folders/…/T/`), the OS's and every app's. Report only.

The fixed cache list (each shown only when its folder exists; integrations are optional, invariant 5):

| Row | Folder | Kind | Action (when the tool is installed) |
|---|---|---|---|
| npm cache | `~/.npm/_cacache` | cache | `npm cache clean --force` |
| pnpm store | `~/Library/pnpm/store` | cache | `pnpm store prune` (removes only packages no project references) |
| Yarn cache | `~/Library/Caches/Yarn` | cache | `yarn cache clean` |
| Homebrew downloads | `~/Library/Caches/Homebrew` | cache | `brew cleanup --prune=all` (also removes old installed versions; the card says so) |
| pip cache | `~/Library/Caches/pip` | cache | `pip3 cache purge` |
| Xcode DerivedData | `~/Library/Developer/Xcode/DerivedData` | cache | Move to Trash (reversible; Xcode rebuilds it) |
| iOS simulators | `~/Library/Developer/CoreSimulator/Devices` | mixed | `xcrun simctl delete unavailable` (only simulators whose runtime is gone) |
| Flutter / Dart pub cache | `~/.pub-cache` | cache | report only (no clean command that is safe without a project) |
| Gradle caches | `~/.gradle/caches` | cache | report only (`gradle --stop` and a clean need the owner's projects) |
| Temporary files | `$TMPDIR` | system temp | report only |

## 3. The action model

An **action** is a named, fixed cleanup the kernel can run: an id, a title, the exact command (an argument vector,
never a shell string), what it frees (the scan's figure), what it costs, a safety word (`safe`, `caution`, `risky`),
whether it can be undone, and its **D71 no-loss check**: `offered` and `check`. D71 (accepted 2026-12-11) says
nothing is deleted without a check that proves nothing is lost, run on the card and again right before the delete,
failing closed; a kind with no check is report only. So every action declares its check, and one whose loss no check
here can rule out is **shown with its command but not offered** (no Clean…; the kernel refuses an ask for it). The
Docker set:

| Action | Command | Frees | Costs | D71 |
|---|---|---|---|---|
| Build cache | `docker builder prune -a -f` | the build cache's reclaimable size | slower next builds | offered: a cache Docker rebuilds; Docker keeps what a build uses |
| Dangling images | `docker image prune -f` | untagged images' size | nothing (no tag points at them) | offered: no tag or container points at them |
| Unused images | `docker image prune -a -f` | images no container uses | a re-pull or rebuild | **report only**: can remove an image built here and never pushed |
| Stopped containers | `docker container prune -f` | stopped containers' writable layers | anything a stopped container wrote | **report only**: that writable layer can hold work |
| Unused volumes | `docker volume prune -f` | unused volumes' size | **the data in them** | **report only**: a volume's data |
| Everything unused | `docker system prune -a -f` | containers, networks, images and build cache that nothing uses (never volumes) | all of the above but volumes | **report only**: as stopped containers and unused images |

The caches' tool cleans are offered with a "nothing live" check: each names the programs that use it (npm or npx,
pnpm, yarn, brew, pip, Xcode or xcodebuild), and the kernel reads the process table at the ask and again right
before the clean, refusing while one runs and refusing when the table can't be read. Deleting unavailable simulators
is report only (a simulator holds its apps' data). DerivedData and Downloads items are moved to the Trash, not
deleted, so they can be put back until the Trash is emptied.

**Flow (invariant 3), the kill card's pattern (D70):**

1. The page lists actions; **nothing is selected by default**, and a report-only action has no Clean… at all.
2. The owner presses **Clean…** on one action. The app asks `POST /health/disk/clean {action}` (a Downloads item is named in the action id itself, `downloads.trash:<name>`). The kernel
   re-runs that section's scan fresh, refuses an action that is no longer offered (Docker gone, tool missing, item
   gone, target outside its allowed folder), and otherwise holds **one approval card** naming the command, what will
   be removed (the image list, the file path), its size, the cost, whether it can be undone, and its D71 check. The route refuses a
   kernel-started session (as `/health/kill`).
3. Only on the owner's one-time yes does the kernel's due work act: it re-checks again (D71's second run), runs the one command with a
   time limit (`DISK_CLEAN_TIMEOUT_MS`), and records `disk_clean_settled` with the command's own output. A deny, an
   "always", or a failed re-check settles with nothing done. State is in the events log
   (`disk_clean_requested`, `disk_clean_started`, `disk_clean_settled`), so a kernel restart loses at most one step:
   a started action that never settled is settled as `interrupted` and never re-run.
4. Move to Trash renames the item into `~/.Trash` under a unique name (same volume, so it is a rename; Finder's Put
   Back does not know it, but the item is in the Trash, intact, until the owner empties it).

## 4. Safety rules (fixed in the kernel, not settings)

- **Read-only by default.** Scans only read. Every clean is an owner card (invariant 3), one action per card.
- **Never touched:** Studio's data dir (`~/.loomwright-studio/`, its database), `~/studio-work/`, a saved checkout or any
  folder inside one, a path that is a symlink, a path outside the action's own folder, and the active Loomwright
  install. A target is matched by its real path and must sit directly in its allowed folder.
- **The owner's data** (Downloads) only per item, only to the Trash.
- **Live work:** a worktree or lane with a live session, uncommitted or unpushed work is report only, and its row says
  which. Loomwright's rows are acted on only through janitor, whose `act` re-checks each row (D71's no-loss check).
- **Docker:** only when the CLI is installed and the daemon answers; otherwise the section says which is missing. The
  prune commands are Docker's own, which never remove an image a container uses or a volume a container mounts.
- **Bounded:** each `du` has a time limit, each section a deadline, results are cached with their age and the time
  the measurement took, and nothing is measured until the page asks or the owner presses Measure.

## 5. Mechanism, not policy (invariant 1)

No threshold ships: nothing is called "big" or "old", nothing is auto-suggested, and the page ranks rows by size only.
A future owner setting (for example "list Downloads items older than N days", or "suggest a Docker prune above N GB")
is the owner's to set per machine; Wright may only propose one in a visible draft. The first slice has none.

## 6. Honest limits

- `du` sizes count hard-linked and APFS-cloned blocks once per folder, so two rows can share space (pnpm's store and
  its projects' `node_modules`, for example) and the total over-counts.
- Docker's sizes are its own (`docker system df`), and its reclaimable figure is Docker's estimate; a prune can free
  less when layers are shared.
- The "nothing live" check matches program names in the process table's command lines: a tool started under another
  name is missed, and a program that only mentions the name as a word can block a clean (the safe side).
- The kernel runs as a background service: macOS privacy (TCC) may refuse it `~/Downloads`. The section then says so
  rather than reading as empty.
- The Docker verbose JSON shape was checked against Docker CLI 29.4.2's documented output; the daemon was down on the
  build machine, so the live evidence shows the "daemon not answering" path, and the parser accepts both string and
  number fields.

## 7. Build split

1. (this PR) The kernel's disk scan (`kernel/src/health/disk/`), the clean card and its settle, the routes, and the
   page with its confirm flow; Docker, caches, Downloads and worktree facts; Loomwright rows from stored janitor reports.
2. Later: owner settings for suggestion levels (§5), and a Studio action on Loomwright rows once janitor's `act` can be
   called per row from a non-project page without the cockpit's action machinery.
