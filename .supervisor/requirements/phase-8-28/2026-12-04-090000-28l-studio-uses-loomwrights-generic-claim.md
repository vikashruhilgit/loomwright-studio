# 28l — A playbook sets whether its runs use Loomwright's PR claim (narrowed: the off switch)

## Status: pending

**As the** owner,
**I want** each playbook to say whether its repo's PRs use Loomwright's PR claim, and Studio's own GitHub App to count as a holder when they do,
**so that** a Studio run gets past the take before the drain, and nothing in Studio depends on one outside tool.

## Why
- **Observed, 2026-12-04:** walk run `2026-12-03-230008-studio-tickets` (studio-sandbox PR #59) parked `claim_unreadable` at the take before its drain. Studio writes as `loomwright-studio-b92b3c[bot]` (D39), whose `author_association` is always `CONTRIBUTOR`, and Loomwright 18.x counts only OWNER, MEMBER or COLLABORATOR markers. The claim was on because Loomwright's default scope is every `vikashruhilgit` repo.
- Loomwright's set `generic-claim-budget` (loomwright-meta `.supervisor/requirements/generic-claim-budget/`) makes the claim generic. Scope becomes opt-in through `LOOMWRIGHT_CLAIM_OWNERS`, with no default. `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` lists exact bot logins whose markers count. The park handover becomes the `LOOMWRIGHT_CLAIM_ON_PARK` hook, off by default. The claim helper moves to core `scripts/pr-claim.sh`. Studio follows that release.
- Studio's own references to one tool are all in the kernel: `run-exclusions.ts` rows naming `scripts/adapters/orca/pr-claim.sh`, `kernel-env.ts`'s holder note, and `loomwright-scripts.ts`'s `--parked` note. (The app's "orca" matches are false positives: `ErrorCard`, `creatorCard`.)

- **Reproduced, 2026-12-11 (phase 8 D74 short walk, Studio main `be5d1ffe`, Loomwright 18.16.1):** run `20261211-224749` (studio-sandbox PR #65, from issue #64) parked `claim_unreadable` twice at the take before its drain: "claim comment 7629192968 / 7629213311 … did not read back as a counting marker". The same run's other comment on #65 is by `loomwright-studio-b92b3c[bot]` with `author_association` `CONTRIBUTOR`. Loomwright 18.16.1 still ships `scripts/adapters/pr-claim.sh` → `adapters/orca/pr-claim.sh` with `DEFAULT_OWNERS='vikashruhilgit'` (line 143), so this item's assumption below ("once Loomwright's release is installed … the claim is off for every Studio run") is not met: the generic-claim set is still open in Loomwright's queue (run `automate-2026-12-09-005520`, `generic-claim-budget/…`). The D74 walk stops at step 1 on this item; PR #65 and the run are left parked so a re-walk can `--resume` them.

## Scope, narrowed 2026-12-12 (owner: "phase 8 as recommended")
The trusted-bot half waits for Loomwright's queued generic-claim item (`generic-claim-budget/…the-pr-claim-is-loomwrights-own`, wave 11 of run `automate-2026-12-09-005520`, a 19.0 major). Installed Loomwright 18.16.1 has no `LOOMWRIGHT_CLAIM_TRUSTED_BOTS`, so this item ships only the off switch, which 18.16.1 already honours: `pr-claim.sh` treats a repo whose owner is not in a non-blank `LOOMWRIGHT_CLAIM_OWNERS` as `skipped reason=out_of_scope`, before any GitHub call (`scripts/adapters/orca/pr-claim.sh` lines 33-35, 335-346), and both drivers ask that same `scope` (`automate-next-step.sh` `ns_claim_scope`, `review-heal-next-step.sh` line 512).

## Acceptance Criteria
- [ ] A playbook has an owner-set policy field `pr_claim` (`off` | `on`, with `pr_claim_set_by` `wright` or `owner`, like `merge_requirement`). A row from before the migration reads `off`. Wright may propose it in a draft; only the owner's value is policy.
- [ ] `off`: every kernel session of that playbook's run gets `LOOMWRIGHT_CLAIM_OWNERS=studio.claim-off`. That is an explicit value no GitHub owner can have (a login has no `.`), so its meaning does not change when Loomwright 19 makes an unset name mean "skip". This covers the start, the resume attempts, approval continuations, and the retire close runner where it knows the playbook. `on`: the name is not set, so Loomwright's own scope applies.
- [ ] `LOOMWRIGHT_CLAIM_OWNERS` joins `KERNEL_SESSION_ENV_NAMES`. An inherited value is always dropped and replaced by the kernel's own (or left unset), as `LOOMWRIGHT_CLAIM_HOLDER` is today. A run with no playbook (a page run) is unchanged.
- [ ] Each run session started with the claim off appends one event, readable in Tasks: "PR claim skipped: playbook <name> has it off". A skipped claim and a broken one never look the same.
- [ ] The playbook's detail shows the setting. Its text says that with the claim off, another agent draining the same repo could overlap with Studio's drain. With it on and the GitHub App connector, the text says Studio's bot is not yet counted as a holder (it needs Loomwright's trusted bots), so its drains will park `claim_unreadable`.
- [ ] Live case: with the setting off, PR #65's parked run `20261211-224749` resumes and gets past the take before the drain (no `claim_unreadable`).

## Non-goals
- `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` and Studio's App as holder: a later item after Loomwright ships it.
- Moving the claim helper's path out of `adapters/orca/`, or the grep test: Loomwright still ships it there in 18.16.1.
- The usage budget, `LOOMWRIGHT_CLAIM_ON_PARK`, D39's identity, any approval gate.

## Validation (must pass before merge)
1. `cd kernel && npm test` and the app's tests and typecheck.
2. Live probe: `LOOMWRIGHT_CLAIM_OWNERS=studio.claim-off bash <18.16.1>/scripts/adapters/pr-claim.sh scope https://github.com/vikashruhilgit/studio-sandbox/pull/65` prints `skipped reason=out_of_scope`, and with the name unset prints `in_scope`.
3. After install: resume run `20261211-224749`; its `## Progress` shows no `claim_unreadable`, and a drain runs on #65.

## Owner decisions
- 2026-12-04: "Lw is not orca specific plugin". The claim and budget become generic in Loomwright; Studio follows.
- 2026-12-04: "Yes, write them" to the plan: claim scope per playbook, Studio's App trusted as a holder.

## Assumptions
- Defect evidence: observed — studio-sandbox PR #59, run `2026-12-03-230008-studio-tickets` `## Progress` at 2026-12-04T01:59:12Z.
- The connector stores the App's slug (`kernel/src/integrations/github/app-port.ts`), and the bot login is `<slug>[bot]`.
- Once Loomwright's release is installed and before this item lands, Studio passes neither name, so the claim is off for every Studio run and the walk passes the take.

## Risks
- A playbook with the claim off and an outside agent on the same repo could overlap with Studio's drain. The setting's draft text says so.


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
