# 28j — Run sessions admit what Loomwright 18.3.0 calls, and the conformance test checks the installed version

**As the** owner,
**I want** Studio's run sessions to allow the scripts Loomwright 18.2.0 and 18.3.0 now call from the session, and refuse the new one that pushes,
**so that** the walk gets past the PR without breaking one step at a time, and the next Loomwright upgrade fails a test instead of a walk.

## Why
2026-12-03, the owner asked to fix everything at once ("cant we just test and fix all at once"). A read-only sweep traced the post-PR steps through 18.3.0 and diffed every kernel touchpoint 18.1.2 → 18.3.0. The conformance test, run live against the active install (`STUDIO_LIVE=1`), failed 21 instructions, all from these sources:
- **A, the drain's fix rounds.** `review-heal-next-step.sh:977-991` puts `bash …/scripts/adapters/pr-claim.sh assert <pr>` in the fix worker's push list. No run policy admits it, so it's denied `bash_prefix_not_allowed`. The worker must not push, and the drain escalates `claim_lost`.
- **B, the `review_pr` run.** The default `/review-pr` loop (`skills/review-heal/SKILL.md:103`) runs `pr-claim.sh scope|holder|session-check|take` from the session. All are denied, so the run ends ESCALATED `claim_unreadable`.
- **C, workers.** 18.3.0's Execute Manager runs `run-root.sh mark …` after each worker worktree (`agents/execute-manager.md:107,120`). A denial reads as a failed worktree creation, so no worker is spawned.
- **D, a gap in the deny list.** The new `automate-helpers.sh meta-publish` (`automate-helpers.d/meta.sh:131-178`) runs `meta-sync.sh push` past that denial.
- **E, possible.** The 18.2.0 guard-backstop latch (#1056) clears only with `guard-backstop.sh restore`, which no policy admits.
- **Root cause:** the conformance test checked only the committed 18.1.2 fixture. Nobody refreshed it, or ran its live mode, when Loomwright moved to 18.2.0 and 18.3.0.

## Owner decisions
- 2026-12-03: "Yes, run the sweep". The owner had asked to test and fix all at once before testing again.

## Acceptance criteria
- [ ] `pr-claim.sh` (`adapters/pr-claim.sh`) is admitted allow-only (`scope`, `holder`, `session-check`, `take`, `renew`, `renew-if-due`, `assert`, `release`) for `backlog`, `resume` and `review_pr` sessions. `--parked` (the Orca merge-bot handoff) is refused at any position.
- [ ] `run-root.sh` is admitted allow-only (`mark`, `resolve`, `repo-main`, `repo-run-roots`) for the inline phases.
- [ ] `automate-helpers.sh meta-publish` is refused.
- [ ] `guard-backstop.sh` is admitted allow-only (`restore`).
- [ ] The committed fixture is Loomwright 18.3.0. The conformance test passes on it and in live mode, with a reasoned exclusion row for every denial kept on purpose.

## Validation (must pass before merge)
1. `cd kernel && npm test`, and `STUDIO_LIVE=1 npx vitest run test/loomwright-conformance.test.ts`.
2. Running system: the next walk's drain fix round (if any) pushes, and a `review_pr` run takes the claim.

## Touches
kernel/src/sessions/loomwright-scripts.ts
kernel/src/automate/launch.ts
kernel/src/automate/run-exclusions.ts
kernel/test/fixtures/loomwright-18.3.0-instructions.json
kernel/test/loomwright-conformance.test.ts

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T09:32:33Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/352
