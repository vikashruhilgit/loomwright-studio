# 28p — A run started from the Loomwright screen carries the repo's claim holder

**As the** owner,
**I want** an `/automate` (or `/review-pr`) run I start from the Loomwright screen to carry the same Loomwright claim holder a playbook run carries,
**so that** a later session can continue that run, instead of Loomwright refusing it as someone else's.

## Why
2026-12-06, the 28o re-test. Cockpit action run 4, session 310, studio-sandbox, Loomwright 18.8.0, args `--folder .supervisor/requirements/cockpit-test --limit 1 --inline-phases --no-auto-gates`. The owner answered the run's `AUT-RESUME` card with Continue (approval 85, 28o worked). Loomwright's driver then refused: `next-step: claim_holder_not_in_session — claim holder loomwright@MacBook-Pro/20261206-021400 is not this session's: --inline-phases runs every drain in this session, whose PR writes the claim guard refuses; start Claude Code with LOOMWRIGHT_CLAIM_HOLDER=…`. The run stopped before picking an item.
- Cause: 28g gives every kernel-launched `/automate` run session the per-repo holder `studioClaimHolder(repo)` (`automate/launch.ts`), but a cockpit command session (`runCommand`, `kernel/src/loomwright/actions.ts`) is started with no `claimHolder`. With none in its environment, the session that created run `20261206-021400` (session 309) recorded a holder Loomwright made up for that run, and no later session can carry it.
- Defect evidence: observed (session 310's output, seq 39–41; `startSession` in `runCommand` passes no `claimHolder`).

## Owner decisions
- 2026-12-06: "Yes, file and fix".

## Design
- `CockpitTarget.workspace` carries the saved workspace's `repo` (`saved_workspaces.repo`, already read by `targetOf`).
- A cockpit command that runs under a run policy (effect `outward`, or undeclared, so `AUTOMATE_RUN_POLICY` or `REVIEW_PR_RUN_POLICY`) is started with `claimHolder: studioClaimHolder(repo, hostname())`, exactly the holder 28g gives a playbook run in the same repo, so the two kinds of run can continue each other's runs.
- A `read` or `local-write` command gets none (it never drains a PR). A workspace with no GitHub repo (`repo` null) gets none, as before.

## Acceptance criteria
- [ ] A cockpit `automate` run in a workspace with a repo starts with `claimHolder` equal to `studioClaimHolder(repo, hostname())`.
- [ ] A `read` / `local-write` cockpit command, and an outward one in a workspace with no repo, start with no `claimHolder`.

## Validation (must pass before merge)
1. `cd kernel && npm test`, typecheck.
2. Running system: close run `20261206-021400` (it recorded the made-up holder), then re-run the cockpit test; answer its question cards; the run continues past them to Launch Pad on `kazoo.sh`.

## Not covered
- Run `20261206-021400` itself: its recorded holder stays the made-up one; it is closed, not continued.

## Touches
kernel/src/loomwright/actions.ts
kernel/src/console/loomwright.ts
kernel/test/loomwright-actions.test.ts
docs/architecture/loomwright.md

## Status: pending
