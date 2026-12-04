# 28k — Run sessions can read their own Loomwright install again

**As the** owner,
**I want** a run session to keep reading Loomwright's own command and skill files after 28j,
**so that** the inline phases run Launch Pad and Supervisor as written, instead of the session improvising when those reads are denied.

## Why
2026-12-03, during the walk on issue #57 (run `20261203-180000`, session 296), the run session tried `wc -l <install>/commands/launch-pad.md <install>/commands/supervisor.md`. The rail denied it as `agent_boundary: settings_write`. The session then skipped Launch Pad and Supervisor, wrote `gong.sh` by hand on `feat/gong-sh-57` in the primary checkout, and tried to push. Loomwright's publish guard refused the push (`automate_run_unrun`). The owner denied approval 77 and retired the run.
- **Mechanism.** 23f exempts a read-only program's literal paths under the session's install root. `loomwrightInstallRoot` derives that root from the admitted script paths, and it accepted only `<install>/scripts/<name>`. 28j added `adapters/pr-claim.sh` to the backlog, resume, review_pr and merge-parked policies. Its path `<install>/scripts/adapters/pr-claim.sh` matched no shape, so the root was `undefined` and the exemption was gone for every read of the install in every such session. Reproduced against the installed build: root `undefined` with the adapter path, the install without it.
- **Why tests missed it.** The 23f tests used hand-made script lists. No test ran a policy's real list through the root rule, so adding a script of a new shape could not fail one.

## Owner decisions
- 2026-12-03: "file and fix 28k".

## Acceptance criteria
- [ ] `loomwrightInstallRoot` accepts `<install>/scripts/<name>` and `<install>/scripts/adapters/<name>`, and still refuses any other nesting (`scripts/sub/x.sh`, `scripts/adapters/orca/x.sh`).
- [ ] A test runs each run policy's real `loomwrightScripts` (automate, review_pr, merge-parked, trusted merge-parked, both cockpit policies) through the root rule and requires the install root. It fails on the pre-28k rule.
- [ ] `wc -l` on two install command files is exempt with the adapter script admitted.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: the next walk's run session reads the install without an `agent_boundary` denial and runs Launch Pad and Supervisor before the push.

## Touches
kernel/src/sessions/run-confinement.ts
kernel/test/run-confinement.test.ts
docs/evidence/phase-8-28k-install-root-adapters.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T09:32:35Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/355
