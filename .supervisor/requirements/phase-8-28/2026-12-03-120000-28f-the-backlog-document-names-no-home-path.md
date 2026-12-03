# 28f — The backlog document Studio hands to /automate names no home path

**As the** owner,
**I want** the `_BACKLOG.md` Studio writes for `/automate` to name the backlog relative to the checkout,
**so that** a repo in Loomwright branch mode can push its run history to the meta branch.

## Why
2026-12-03, moving `studio-sandbox` to branch mode (`/setup memory migrate`): `migrate-branch-mode.sh scrub` failed with `meta_sync: scrub-hit .supervisor/requirements/studio/_BACKLOG.md:9: home_path`. The `## Run` line read `/automate --backlog /Users/<owner>/studio-work/studio-sandbox/.supervisor/requirements/studio/_BACKLOG.md --inline-phases`, written by `writeTicketItems` (`kernel/src/automate/tickets-to-items.ts`) from the absolute path. In branch mode every handover's backlog would fail its meta push the same way.

## Owner decisions
- 2026-12-03: "Abandon then resume" and "start migrate". The sandbox moves to branch mode, which this blocks.

## Acceptance criteria
- [ ] The document's `## Run` line names `.supervisor/requirements/studio/_BACKLOG.md`, relative to the checkout, and the document contains no absolute path to the checkout.
- [ ] The kernel's launch still starts the run with the absolute path, and `kernel_automate_prepare`'s `invocation` answer is unchanged.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: after the next handover, `migrate-branch-mode.sh scrub` (or `meta-sync.sh scrub`) is clean on the sandbox's backlog.

## Touches
kernel/src/automate/tickets-to-items.ts
kernel/test/automate-runner.test.ts


<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T10:44:53Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/346
