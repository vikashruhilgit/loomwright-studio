# 28l — Studio uses Loomwright's generic PR claim, set per playbook, and names no other tool

## Status: pending

**As the** owner,
**I want** each playbook to say whether its repo's PRs use Loomwright's PR claim, and Studio's own GitHub App to count as a holder when they do,
**so that** a Studio run gets past the take before the drain, and nothing in Studio depends on one outside tool.

## Why
- **Observed, 2026-12-04:** walk run `2026-12-03-230008-studio-tickets` (studio-sandbox PR #59) parked `claim_unreadable` at the take before its drain. Studio writes as `loomwright-studio-b92b3c[bot]` (D39), whose `author_association` is always `CONTRIBUTOR`, and Loomwright 18.x counts only OWNER, MEMBER or COLLABORATOR markers. The claim was on because Loomwright's default scope is every `vikashruhilgit` repo.
- Loomwright's set `generic-claim-budget` (loomwright-meta `.supervisor/requirements/generic-claim-budget/`) makes the claim generic. Scope becomes opt-in through `LOOMWRIGHT_CLAIM_OWNERS`, with no default. `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` lists exact bot logins whose markers count. The park handover becomes the `LOOMWRIGHT_CLAIM_ON_PARK` hook, off by default. The claim helper moves to core `scripts/pr-claim.sh`. Studio follows that release.
- Studio's own references to one tool are all in the kernel: `run-exclusions.ts` rows naming `scripts/adapters/orca/pr-claim.sh`, `kernel-env.ts`'s holder note, and `loomwright-scripts.ts`'s `--parked` note. (The app's "orca" matches are false positives: `ErrorCard`, `creatorCard`.)

- **Reproduced, 2026-12-11 (phase 8 D74 short walk, Studio main `be5d1ffe`, Loomwright 18.16.1):** run `20261211-224749` (studio-sandbox PR #65, from issue #64) parked `claim_unreadable` twice at the take before its drain: "claim comment 7629192968 / 7629213311 … did not read back as a counting marker". The same run's other comment on #65 is by `loomwright-studio-b92b3c[bot]` with `author_association` `CONTRIBUTOR`. Loomwright 18.16.1 still ships `scripts/adapters/pr-claim.sh` → `adapters/orca/pr-claim.sh` with `DEFAULT_OWNERS='vikashruhilgit'` (line 143), so this item's assumption below ("once Loomwright's release is installed … the claim is off for every Studio run") is not met: the generic-claim set is still open in Loomwright's queue (run `automate-2026-12-09-005520`, `generic-claim-budget/…`). The D74 walk stops at step 1 on this item; PR #65 and the run are left parked so a re-walk can `--resume` them.

## Acceptance Criteria
- [ ] A playbook has an owner-set claim setting. When it is on, every kernel session of that playbook's run gets `LOOMWRIGHT_CLAIM_OWNERS` set to the run repo's owner, and `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` set to `<app_slug>[bot]` from the GitHub App connector. This covers the backlog, resume, review_pr and merge-parked sessions, approval continuations, and the retire close runner. When the setting is off or unset, neither is set, and Loomwright skips the claim (`skipped reason=out_of_scope`). The kernel ships no default (invariant 1). Wright may propose a value only in a draft the owner sees.
- [ ] With the claim on and the connector using a token rather than the App, `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` is not set; the token's own account must then be OWNER, MEMBER or COLLABORATOR. The playbook's detail says which identity will hold the claim.
- [ ] The two names join `KERNEL_SESSION_ENV_NAMES`. Any inherited value is dropped and replaced by the kernel's own, as `LOOMWRIGHT_CLAIM_HOLDER` is today. A value that is not a GitHub owner name, or a login that does not end in `[bot]`, refuses the start with `invalid_params`.
- [ ] Run policies admit the claim at Loomwright's core path (`scripts/pr-claim.sh`), with the same allow-only subcommands as today. `--parked` stays refused at any position, because the park is Loomwright's driver's call, never the session's.
- [ ] No Studio source, test fixture or doc names `adapters/orca/` or `LOOMWRIGHT_ORCA_*`, or calls another tool's document the claim's authority. The exclusion rows and comments point at the Loomwright release's spec. A test greps `kernel/src`, `app/src` and `docs/architecture` and fails on a hit.
- [ ] The conformance fixture is refreshed to the Loomwright release that ships the generic claim. The conformance test passes on it and in live mode (`STUDIO_LIVE=1`).

## Non-goals
- Answering Loomwright's usage budget (`LOOMWRIGHT_BUDGET_CMD`) from Studio's own token limits. That is a later item; Studio sets no budget command, so the budget answers `unknown` and runs proceed.
- Setting `LOOMWRIGHT_CLAIM_ON_PARK`. Studio has no merge bot to hand a PR to; a park only labels.
- Changing D39's identity or any approval gate.

## Owner decisions
- 2026-12-04: "Lw is not orca specific plugin". The claim and budget become generic in Loomwright; Studio follows.
- 2026-12-04: "Yes, write them" to the plan: claim scope per playbook, Studio's App trusted as a holder.

## Assumptions
- Defect evidence: observed — studio-sandbox PR #59, run `2026-12-03-230008-studio-tickets` `## Progress` at 2026-12-04T01:59:12Z.
- The connector stores the App's slug (`kernel/src/integrations/github/app-port.ts`), and the bot login is `<slug>[bot]`.
- Once Loomwright's release is installed and before this item lands, Studio passes neither name, so the claim is off for every Studio run and the walk passes the take.

## Risks
- A playbook with the claim off and an outside agent on the same repo could overlap with Studio's drain. The setting's draft text says so.

## Validation (must pass before merge)
1. **Static — kernel suite:** `cd kernel && npm test`, including the env-name, policy, grep and conformance tests; `STUDIO_LIVE=1 npx vitest run test/loomwright-conformance.test.ts`.
2. **Running system — the claim on, held by Studio's App:** a walk with the playbook's claim on takes the claim on its PR as `loomwright-studio-b92b3c[bot]` (`taken …`), and its drain starts.

## Depends on
none

## Touches
kernel/src/sessions/kernel-env.ts
kernel/src/sessions/manager.ts
kernel/src/sessions/types.ts
kernel/src/sessions/loomwright-scripts.ts
kernel/src/automate/launch.ts
kernel/src/automate/run-exclusions.ts
kernel/src/loomwright/run-close.ts
kernel/src/playbooks/types.ts
kernel/src/playbooks/store.ts
kernel/src/playbooks/drafts.ts
kernel/test/sessions-claim-holder.test.ts
kernel/test/sessions-policy.test.ts
kernel/test/automate-retire.test.ts
kernel/test/loomwright-conformance.test.ts
kernel/test/fixtures/loomwright-18.3.0-instructions.json
docs/architecture/automate.md
docs/OPEN_QUESTIONS.md
