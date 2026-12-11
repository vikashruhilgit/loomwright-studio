# #433 live-case evidence (2026-12-11, read-only)

This branch's kernel routes were read against the owner's real checkout `~/studio-work/loomwright` while `/automate` run
`automate-2026-12-09-005520` was live. That run's `wave-build` (pid 81714) was running `ci-local` in a wave worktree,
under kernel session #461 (pgid 58297). Nothing wrote to the checkout:
- no Pull POST and no install or restart;
- `HEAD` and `refs/heads/main` were byte-identical before and after;
- the `git status` line count was unchanged.

## How it was read

- **Code:** this branch's own `GET /loomwright/workspaces/:id`, `POST`/`GET …/ready-check`, `GET …/manager` and
  `GET /loomwright/plugin-update` handlers, plus the Pull's guard alone (`pullRefusedNow`, never `guardedPull`).
- **Kernel state:** a scratch copy of the real kernel's database (`sqlite3 'file:…?mode=ro' .backup`), and a second run
  on an empty scratch store. The empty store stands for a run driven outside Studio, with no kernel session.
- **Plugin:** the installed Loomwright resolved by the kernel's own resolver, `loomwright@atelier` 18.16.1.
- **Screenshots:** the built app, rendered by the e2e fixture serving only those captured answers.

## What it showed

| Read | Before this change | After |
|---|---|---|
| Guard, real kernel DB | refused `busy`: 1 kernel session running (#461) | same |
| Guard, no kernel session | **null: Pull would have run** (the run lock's recorded pid 59303 had died; the run file reads `running`) | refused `busy`: run `automate-2026-12-09-005520` is live |
| Ready check GitHub row | offered **Pull** (`action: "pull"`); the owner's click could only be refused | `action: null`; the text names why: "Studio offers no Pull while: … 1 kernel session running (#461 lw-manager)" |
| Insights `/dreaming` | resolved from 18.16.1's declaration: effect `outward`, mode Manual, available | same |
| Insights `/pr-postmortem` | resolved: effect `local-write`, mode Manual, available | same |

**Note on `/pr-postmortem`:** 18.16.1 declares no input for it, but it needs a PR. The owner types the URL in the card's
**Args** field. A `https://github.com/<owner>/<repo>/pull/<n>` URL passes the kernel's argument check. The short
`OWNER/REPO#N` form does not, because `#` is outside the closed character set.

## Files

- `live-ready-check-{light,dark}.png`: the page with the GitHub row offering no Pull and saying why.
- `live-insights-{light,dark}.png`: the Insights tab's dreaming and pr-postmortem cards from the installed plugin.
