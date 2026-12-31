# Approve setup changes: findings and build plan

Status: approved by the owner on 2026-12-26 with all three recommendations ([D225](../../../decisions/D225.md)): the Update press approves files that match the published release, a Claude tool update never stops a run, and a press is enough. Built so far: the first Studio step, the read ([the setup review](../../../architecture/loomwright-cockpit.md#the-setup-review-d225)), and the action runner refusing the new approve. Steps 2 and 3, the approve, the resume, the card and the run's line, are built ([D304](../../../decisions/D304.md)); [their pictures](#the-built-card) are below. Steps 4 and 5, the first approval with the list of past ones and the Update press, are built too ([D317](../../../decisions/D317.md)); [their pictures](#the-built-page). Putting back and the live check are not built. Mockup: `docs/design/mockups/setup-approval.html`. The findings below were read against `vikashruhilgit/loomwright` PR 1332 at `3a07d10` (open). Paths below are in `loomwright/scripts/` there.

## What the code does

1. **Opt-in.** With no `~/.claude/loomwright/approved-config.json`, `check` is `absent` (exit 0) and runs proceed. None exists on this Mac. The CLI floor and hooks-loaded checks are not opt-in; 19.2.0 already has them.
2. **What blocks the kernel from `approve --confirm`.** `ci_owner_terminal` (`config-integrity.sh:821`) refuses when `CLAUDECODE` is set (`:822`) or when stdin is no TTY (`:827`). The launchd service sets only `STUDIO_DATA_DIR`, `STUDIO_AUTH_PROVIDER` and `PATH`, so the first passes. The kernel runs scripts with stdin closed, so the second refuses. A pty would pass it: that is the workaround not to take.
3. **`approve` can't be bound to what was seen.** It collects again and approves everything loaded. It does refuse if a file moves between its own plan and its copy (`ci_instr_store`).
4. **`diff`** prints added lines and only counts removed ones, is text, masks nothing, and covers instruction files only.
5. **`check` without a session id is always `unreadable`** (`:679`), so the kernel can't use it as its own reading.
6. **`capabilities.json` `manual_only: true` is the wrong flag** for the new approve: Studio then only offers a command to run by hand. It needs a new one, such as `owner_tap_only`.

## False changes, seen in throwaway homes with a hand-written approved file (`approve` was never run)

| Case | Result |
|---|---|
| New lane with only the `.claude/settings.local.json` that `automate-lanes.d/create.sh:225` writes | `drift`: `hook … unlisted` and `instruction_new` in the lane's checkout scope |
| `.in_use/<pid>` added in a plugin root | `content_hash` changes |
| A marketplace's `marketplace.json` refreshed, nothing installed | `drift`: `marketplace … changed` |
| Claude CLI version moves | `drift`: `cli:version changed` (`approve` always pins it) |

The installed 19.2.0 equals its recorded `gitCommitSha` tree byte for byte, apart from `.in_use`.

## Loomwright, in order

- **A. False changes** (before any first approval): leave `.in_use` out of the hash; compare a marketplace by `source` only, since each plugin's content is compared anyway; accept the relay file and hook only when they equal what `create.sh` would write for the active install; accept a checkout-scope file whose path and hash are approved in another checkout of the repo; make the CLI pin optional.
- **B. `review --json [--project]`**: read-only, no session id. Per change: kind, scope, name, added and removed lines, `masked` spans, reason it can't be approved; plus one `review_id` over everything `approve` would record. Lines only outside a session.
- **C. `approve --confirm --owner-host studio --expect <review_id>`**: no TTY needed. Refuses when `CLAUDECODE` is set, when any ancestor process is a Claude session, or when the recomputed id differs. Records who approved. It loosens the TTY rule for this one path, so it is the owner's decision in that repo too. Same honest limit as today: a hostile program running as the owner could imitate it, or write the approved file itself.
- **D. `restore --expect`**, later: puts the approved copy back and keeps the changed one.

## Studio

- New kernel-held card source `setup-approval`, following D220's email card: owner only, no Always, no standing answer, text-only on the phone, no Help me decide, other sessions see only that it waits. One pending card per `review_id`, updated in place.
- The payload holds names, counts and `review_id`. Lines are read when the card opens and never stored or logged.
- The route refuses kernel-started sessions (`session_refused`, as the others in `api/server.ts`).
- Approvals run one at a time (two at once can lose a scope). The first step calls it once per project and names any project that failed.
- On success, resume only the runs parked `config_integrity_refused` or `config_integrity_drift`. Map both to plain words, since Loomwright's own message names a terminal command.
- A project added after the first approval needs its own first yes: its tools, hooks and private files are otherwise unlisted.
- Choice 1 would amend D62: record the update's approval before D93's hold lifts. It counts only when the sole changes are Loomwright's own plugin and marketplace, and the installed tree equals the published commit.

Pull requests: (1) read, no screen; (2) approve and resume; (3) card and run line; (4) first step and record; (5) update press; (6) put back; (7) live check on a practice project.

## Pictures

Taken on 2026-12-26 from `docs/design/mockups/setup-approval.html`, before the three choices on that page were reworded from recommendations to decisions; no picture shows that section.

| Picture | Shows |
|---|---|
| [`stopped-wide-light.png`](stopped-wide-light.png) | A run stopped because the owner's instructions for every project changed, with the changed lines and what approving or not approving does |
| [`first-wide-light.png`](first-wide-light.png) | The first approval on the Loomwright page: today's whole setup in groups, with one automatic command marked worth a look |
| [`moved-wide-dark.png`](moved-wide-dark.png) | The file changed again after the card opened, so nothing was approved and the new line is marked |
| [`secret-narrow-light.png`](secret-narrow-light.png) | A project's connected tool changed: its key values are hidden, and a warning says it runs a program from Downloads |
| [`lane-narrow-dark.png`](lane-narrow-dark.png) | One lane stopped over a new private instruction file that Studio recorded the lane writing, with an approval for that lane only |

## The built card

Drawn on 2026-12-30 by a headless browser from the app's own components with made-up data. Each has a light and a dark picture.

| Picture | Shows | Beside |
|---|---|---|
| [`built-stopped-light.png`](built-stopped-light.png), [dark](built-stopped-dark.png) | Three lanes stopped over the owner's instructions | [`stopped-wide-light.png`](stopped-wide-light.png) |
| [`built-moved-light.png`](built-moved-light.png), [dark](built-moved-dark.png) | It changed again before the press: nothing approved, the new line marked | [`moved-wide-dark.png`](moved-wide-dark.png) |
| [`built-secret-light.png`](built-secret-light.png), [dark](built-secret-dark.png) | Hidden values and a program in Downloads | [`secret-narrow-light.png`](secret-narrow-light.png) |
| [`built-lane-light.png`](built-lane-light.png), [dark](built-lane-dark.png) | One lane's own file | [`lane-narrow-dark.png`](lane-narrow-dark.png) |
| [`built-blocked-light.png`](built-blocked-light.png), [dark](built-blocked-dark.png) | Something that can't be approved as it is | none taken |
| [`built-many-light.png`](built-many-light.png), [dark](built-many-dark.png) | Many changes, folded | none taken |
| [`built-approved-light.png`](built-approved-light.png), [dark](built-approved-dark.png) | After the approval, each lane's restart | none taken |
| [`built-run-light.png`](built-run-light.png), [dark](built-run-dark.png) | The line on a stopped run and on a run with stopped lanes | none taken |

**Where it differs from the drawing.** No unchanged lines around a change, no "Likely from" and no time of saving: Loomwright's review doesn't give them. No "Put the old version back" (step 6). A lane's button says "Approve and start lane L3". The buttons stay at the bottom of the card. A web address is pointed out too, as the drawing's text says. A hidden part that may be more than a key has to be shown before Approve (no picture). Settled cards show what became of each run.

## The built page

Drawn on 2026-12-31 the same way, with made-up projects. 

| Picture | Shows |
|---|---|
| [`built-page-row-light.png`](built-page-row-light.png), [dark](built-page-row-dark.png) | The row under "This machine" on the Loomwright page, while the check is off |
| [`built-page-first-light.png`](built-page-first-light.png), [dark](built-page-first-dark.png) | The first approval, beside [`first-wide-light.png`](first-wide-light.png) |
| [`built-page-first-long-light.png`](built-page-first-long-light.png), [narrow](built-page-narrow-light.png) | A setup with thousands of files: a folder is one line |
| [`built-page-left-light.png`](built-page-left-light.png), [dark](built-page-left-dark.png) | One project can't be read and would be left out |
| [`built-page-approved-light.png`](built-page-approved-light.png), [dark](built-page-approved-dark.png) | After the press |
| [`built-page-off-light.png`](built-page-off-light.png), [dark](built-page-off-dark.png) | After Not now |
| [`built-page-new-light.png`](built-page-new-light.png), [dark](built-page-new-dark.png) | A project added later |
| [`built-page-past-light.png`](built-page-past-light.png), [dark](built-page-past-dark.png) | Past approvals |

**Where it differs from the drawing.** It is a page of its own, opened only from a row on the Loomwright page: the owner turns it on later, and reading takes up to half a minute for each project. It says what asks again, and, when these were drawn, that it couldn't be turned off in Studio yet. "Later" is "Not now", since nothing offers it. "Approved setup" stands under "This machine" there, not in Settings. Big folders are folded and tool folders named. The page says that file text isn't shown and that a project not saved in Studio isn't covered, and when a run there stops.

## Turn off (D334)

Drawn on 2026-12-31 the same way, from the built page.

| Picture | Shows |
|---|---|
| [`built-turn-off-on-light.png`](built-turn-off-on-light.png), [dark](built-turn-off-on-dark.png) | The button, while the check is on |
| [`built-turn-off-ask-stopped-light.png`](built-turn-off-ask-stopped-light.png), [dark](built-turn-off-ask-stopped-dark.png) | What it asks first, here with one run that already stopped |
| [`built-turn-off-off-light.png`](built-turn-off-off-light.png), [dark](built-turn-off-off-dark.png) | Turned off |
| [`built-turn-off-refused-light.png`](built-turn-off-refused-light.png), [dark](built-turn-off-refused-dark.png) | Loomwright didn't do it |
| [`built-turn-off-old-light.png`](built-turn-off-old-light.png), [dark](built-turn-off-old-dark.png) | A Loomwright that can't do it yet |

## Not verified

The path on a live run. A parked lane's resume after approval. How often `.claude/agent-memory/` writes would trip the check. Whether masking catches a key in ordinary prose (it can't always). Plugins the desktop app loads and `@path` imports are outside Loomwright's check.
