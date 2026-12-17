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
| Docker | unavailable: the CLI (29.4.2) is installed but its daemon is down, and the page says so | 0 | — | 167 ms |
| Loomwright leftovers | ok: the latest janitor report of each saved project | 49 | 10.6 GB | 3 ms |
| Worktrees and clones | ok: report only, each with its in-use / uncommitted / upstream / unpushed facts | 10 | 199 MB | 0.3 s |
| Caches | ok: npm, pnpm, Yarn, Homebrew, pip, DerivedData, simulators, pub cache, Gradle, `$TMPDIR`; every clean offered with its D71 check except deleting unavailable simulators (report only) | 10 | 12.3 GB | 22.7 s |
| Downloads | ok: the 30 largest top-level entries; "720 smaller items (469 MB) are not listed" | 30 | 4.0 GB | 80 ms |

The first live run counted Claude's scratch space three times (every project's janitor report lists the host's
`/private/tmp/claude-501`) and showed 31.9 GB over 106 leftover rows. The kernel now shows a machine-wide row once,
with "Also in <project>'s report" facts; the run above is after that fix. Wave worktrees, all named `wt` on disk, now
read `automate-wave-…/wt`.

Read calls made by the scan and the asks (67 in all, the two more being the D71 "nothing live" process-table reads): 48 `du -sk` (one per named folder or Downloads entry, each with its own time
limit), one `lsof -d cwd`, `git worktree list` ×3, `git status` ×4, `git rev-parse` ×4, `git rev-list` ×3, and
`docker system df` ×2. No full-disk crawl.

## The confirm path refuses what it should (`confirm-path.json`)

Each ask went through `POST /health/disk/clean`; the due-work settle was then run with the cards still pending.

| Ask | Answer |
|---|---|
| `docker.builder-prune` | 409 `not_offered`: the daemon is down, so there is no fresh Docker scan to clean from |
| `cache.npm` | 200: approval card #1, pending |
| `cache.derived-data` | 409 `refused`: "Xcode DerivedData is in use: xcodebuild is running." D71's "nothing live" check read an `xcodebuild` in the process table at that moment; five re-checks a minute later found none, so it was most likely a build another session ran. No card. |
| largest Downloads item | 200: card #2, pending, naming that one item |
| `downloads.trash:../.loomwright-studio` | 400 `invalid_input`: a name with a path in it is not an action |
| `downloads.trash:does-not-exist` | 409 `refused`: "… is no longer there." |
| `rm.rf` | 409 `not_offered`: "Studio has no cleanup named rm.rf." |
| any action from a kernel session | 403 `session_refused`: a cleanup is the owner's command |

The event log after the settle holds exactly two `disk_clean_requested` events and no `disk_clean_started`: with
the cards unanswered, nothing ran.

## Screenshots (Playwright, `app/e2e/disk-detail.spec.ts`, light and dark)

- `disk-page-*`: the page opened from System health's Disk free link, over the fixture.
- `disk-confirm-*`: `docker builder prune -a -f` confirmed in place, with its D71 no-loss check.
- `disk-report-only-*`: `docker volume prune -f`, report only under D71: its command and why, and no Clean….
- `disk-docker-down-*`: the daemon-down note; the `du`-heavy sections wait for Measure.
- `disk-live-*`: the page over `live-scan.json` above.

## D71: what each cleanup checks before it deletes

Every action carries `offered` and `check`. In this run, the six cache cleans are offered with a "nothing live" check
(the tool's processes must not be running, read at the ask and again before the clean). Deleting unavailable
simulators is report only. Every Downloads item goes to the Trash, not deleted. With Docker's daemon down no Docker
action was listed; the unit tests show which prunes are offered (`docker.builder-prune`,
`docker.image-prune-dangling`) and which are report only and refused if asked (`image prune -a`, `container prune`,
`volume prune`, `system prune -a`).
