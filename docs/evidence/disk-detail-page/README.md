# Disk detail page (D133): live read-only evidence

Run on the owner's Mac on 2026-12-17, against the built kernel (`kernel/dist`) with a throwaway store in a scratch
folder: the saved projects and their latest janitor reports were copied out of Studio's database read-only first, so
nothing under `~/.loomwright-studio/` or `~/studio-work/` was written. The kernel's command runner was wrapped so that
any cleanup-shaped command (`prune`, `purge`, `cleanup`, `delete`, `rm`, `remove`, `cache clean`) would be refused
and recorded instead of run; moves to the Trash happen only when an approved card settles, and no card was approved. **None was attempted: `refused_cleanup_commands` is empty, and nothing was
deleted or moved.**

Redaction (this repository is public): the home folder reads `/Users/owner`, the per-user temp folder
`/var/folders/xx/xxxx/T`, and each Downloads entry is renamed `item-NN` with its extension kept. Sizes are as measured.

## What the scan found (`live-scan.json`)

| Section | State | Rows | Size | Took |
|---|---|---|---|---|
| Docker | unavailable: the CLI (29.4.2) is installed but its daemon is down, and the page says so | 0 | — | 112 ms |
| Loomwright leftovers | ok: the latest janitor report of each saved project | 49 | 10.6 GB | 2 ms |
| Worktrees and clones | ok: report only, each with its in-use / uncommitted / upstream / unpushed facts | 10 | 199 MB | 0.4 s |
| Caches | ok: npm, pnpm, Yarn, Homebrew, pip, DerivedData, simulators, pub cache, Gradle, `$TMPDIR` | 10 | 12.3 GB | 22.9 s |
| Downloads | ok: the 30 largest top-level entries; "720 smaller items (469 MB) are not listed" | 30 | 4.0 GB | — |

The first live run counted Claude's scratch space three times (every project's janitor report lists the host's
`/private/tmp/claude-501`) and showed 31.9 GB over 106 leftover rows. The kernel now shows a machine-wide row once,
with "Also in <project>'s report" facts; the run above is after that fix. Wave worktrees, all named `wt` on disk, now
read `automate-wave-…/wt`.

Read calls made by the scan (65 in all): 48 `du -sk` (one per named folder or Downloads entry, each with its own time
limit), one `lsof -d cwd`, `git worktree list` ×3, `git status` ×4, `git rev-parse` ×4, `git rev-list` ×3, and
`docker system df` ×2. No full-disk crawl.

## The confirm path refuses what it should (`confirm-path.json`)

Each ask went through `POST /health/disk/clean`; the due-work settle was then run with the cards still pending.

| Ask | Answer |
|---|---|
| `docker.builder-prune` | 409 `not_offered`: the daemon is down, so there is no fresh Docker scan to clean from |
| `cache.npm` | 200: approval card #1, pending |
| `cache.derived-data` | 200: card #2, pending (a move to the Trash) |
| largest Downloads item | 200: card #3, pending, naming that one item |
| `downloads.trash:../.loomwright-studio` | 400 `invalid_input`: a name with a path in it is not an action |
| `downloads.trash:does-not-exist` | 409 `refused`: "… is no longer there." |
| `rm.rf` | 409 `not_offered`: "Studio has no cleanup named rm.rf." |
| any action from a kernel session | 403 `session_refused`: a cleanup is the owner's command |

The event log after the settle holds exactly three `disk_clean_requested` events and no `disk_clean_started`: with
the cards unanswered, nothing ran.

## Screenshots (Playwright, `app/e2e/disk-detail.spec.ts`, light and dark)

- `disk-page-*`: the page opened from System health's Disk free link, over the fixture.
- `disk-confirm-risky-*`: `docker volume prune -f` confirmed in place; its Ask stays disabled until the box is ticked.
- `disk-docker-down-*`: the daemon-down note; the `du`-heavy sections wait for Measure.
- `disk-live-*`: the page over `live-scan.json` above.
