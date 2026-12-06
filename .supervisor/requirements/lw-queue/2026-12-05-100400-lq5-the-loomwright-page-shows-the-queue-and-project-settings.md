# lq5 — The Loomwright page sets up the project's LW Manager, starts runs, shows the queue, and edits the project's run settings

## Status: pending

> **Scope change (owner, 2026-12-06): the merge parts are split off.** The owner parked all merge work: lq7, lq4, D58 and D59 are not built, and Loomwright PR #1121 (the automation profile) was closed. lq5 is built without them. Its Run settings tab shows a placeholder where the merge setting would go: "Merging: not set up in Studio yet; merge PRs by hand."
>
> **What was split off and still waits for lq4/lq7:**
> - The merge-setting AC (read Loomwright's profile fresh each time; Solo / Approve in Studio / No merge, plus "Reviews (N)"; save only through the declared action; "Unset: safe mode"; the other profile fields shown read only).
> - The outside-change AC (what changed, "safe mode until you confirm", Confirm).
> - The one-time-copy AC.
> - The Integrations AC (`RepoPolicyCard` reading and saving through lq7's routes; it is unchanged).
> - The page-run-parked-on-merge AC (its plain-words reason, its link to the merge setting, and the link to the owner's merge card under `ask`).
>
> The Depends-on lines for lq4 and lq7 no longer gate lq5. Validation's running-system step "set the merge setting to Approve in Studio … see Loomwright's own reader show `ask`" moves with them.
>
> **Built (branch `claude/lq5-page-controls-c0e5fe`):** the Queue tab (Start picker of listed plan docs, the queue in order with Move up / Move down / Run next / Remove, why each run waits, the Manager's run-next suggestion, the blocking parked run first, Resume / Reply / Retire, Pause all) and the Run settings tab (Manager picker, allowed kinds from the active catalog, answer cap, run limit, the Manager's answers with citations). An opened run on Automate runs lists its Manager answers. The kernel gained one read-only field, `suggestions`, on `GET …/manager/answers`. The owner still has to approve the screen's layout (open question 7, D54) before it counts as done; lq6 is the live walk.

**As the** owner,
**I want** the Loomwright project page to set up and assign this project's LW Manager, start and resume runs, see and reorder the queue, and set this repo's merge setting (in Loomwright's profile), allowed question kinds, answer cap and the run limit,
**so that** I run and steer `/automate` work from one place instead of the Integrations screen and the CLI.

## Why
- The Automate runs tab is read only: "nothing here resumes, archives or merges a run" (`app/src/screens/loomwright/AutomateRunsTab.tsx` header).
- The merge policy is set only on the Integrations screen (`app/src/screens/integrations/RepoPolicyCard.tsx`, routes `/repos/policy…` in `app/src/api/contract.ts:195-197`): gap 2. Its store moves to Loomwright's per-repo automation profile (lq7).
- lq1-lq4 and lq7 add the kernel routes this page needs: the queue read and owner order / limit routes (lq1), the Manager slot, the setup offer, page start and resume (lq2), allowed kinds, the answer cap, the answers list and "run next" suggestions (lq3), the page-run merge state and card (lq4), and the profile read / write, outside-change alert and one-time copy (lq7).

## Acceptance Criteria
- [ ] Manager: the page shows "Manager: …" for the project. With it empty, turning on automation offers "Ask Wright to draft the LW Manager" (lq2's setup offer); the drafted charter arrives as the usual charter approval card, and once approved the owner assigns it here. The slot can be changed to any registered crew member. A Start is disabled with a plain reason while no Manager is assigned.
- [ ] Start: each open backlog / plan doc in the tab's Backlogs section has a Start action that calls lq2's route; the answer (queued at position N, waiting on an Ask card, refused with a reason in plain words) shows on the row. No kernel id or CLI line is shown as an instruction (an owner step that needs one is a product gap).
- [ ] Resume: a paused run in the list has Resume (lq2) and, when its last message is a question, Reply; a run that cannot resume says why in plain words (`lock_settling` with the time it opens, retire running, and so on).
- [ ] Queue view: running runs, queued runs in order with Move up / Move down / Run next / Remove, any Manager "run next" suggestion shown beside its run for the owner to accept or ignore, and, first, any parked run that holds this checkout, marked as blocking the queue with what the owner can do (Resume, Reply, Retire, or the merge it waits on). The view refreshes on the tab's existing poll.
- [ ] Merge setting: the page reads this repo's Loomwright profile fresh each time it shows it (lq7's read route; never a cached copy) and offers "Solo" (`auto`), "Approve in Studio" (`ask`) and "No merge" (`never`), plus "Reviews (N)" only if Loomwright's profile can express it (lq7). It saves only through lq7's owner route (the install's declared action); a refused save (`profile_writer_absent`, `auto_needs_loomwright_700`) is shown in plain words and nothing changes. A missing, unreadable or unknown-schema profile reads "Unset — safe mode: nothing merges", never a guessed value. The profile's other fields (`checks`, `ignore_checks`, `after_merge`, `cleanup`) are shown read-only.
- [ ] Outside change: when lq7 reports an unconfirmed outside change, the page shows what changed and "Runs here are in safe mode until you confirm", with Confirm (lq7's owner route).
- [ ] One-time copy: while lq7's copy of the old `repo_policies` rows is unconfirmed, the page offers it once, listing each repo and the value it would write, with Copy and Copy nothing.
- [ ] Integrations: `RepoPolicyCard` reads and saves through the same lq7 routes, so both places show the same value; detect / propose still work and need the GitHub connector. Without the connector, detection reads "needs GitHub" while the merge setting, kinds, cap and limit still work (invariant 5).
- [ ] Other settings on the page (a Settings area or tab): the allowed question kinds for this project (lq3: picked from the active install's catalog codes with their purpose, human-only codes shown but not selectable, plus "a run stops on a question"), the answer cap per run (unset reads "Manager answers nothing"), and the run limit across repos (lq1) showing "not set: one at a time" until the owner sets it.
- [ ] Each Manager answer to a run's question (lq3) is listed on that run with question, answer, citations and time, and who answered.
- [ ] A page run parked on merge shows its reason in plain words (`no_policy`, safe mode with its reason, waiting on your merge card, `ci_not_green`, …) with a link to the merge setting; under `ask` the run row links to the owner's merge card (lq4).
- [ ] All run-file, profile and model text is shown as text, PR links only through the app's link allowlist (as today). Branding: "Wright" and the crew's own names, never "Claude Code" (invariant 7). Crew names come from their charters, never hard-coded text.
- [ ] Polish gate per D54: light / dark, keyboard, empty / loading / error states for every new control; the screen is not called done until the owner approves its mockup.

## Non-goals
- Any kernel behaviour (lq1-lq4, lq7).
- Editing the profile's `checks`, `ignore_checks`, `after_merge` or `cleanup`.
- Removing the Integrations screen's policy card (it stays; both call the same routes).
- A cross-project queue screen beyond the run limit setting.

## Owner decisions
- 2026-12-05: Gap 2: the merge policy is set only on the Integrations screen; surface it (and the question-routing setting and queue settings) on the Loomwright project page.
- 2026-12-05: lq5 adds picking the Manager per project and the allowed-question-kinds setting.
- 2026-12-05: Setup: the first time the owner turns on automation for a project on the Loomwright page, Wright offers to draft the charter; owner approves. One shared Manager across projects by default, assigned per project on the page.
- 2026-12-05: Show the queue: running, queued (order, editable), and a parked run that holds its checkout (it blocks that repo's queue until the owner acts; make that visible).
- 2026-12-05 ("Yes, update it"): the PR Crew is dropped. The merge setting's one source of truth is Loomwright's per-repo profile; Studio is an editor of it. The page reads it fresh each time it shows it, saves only through the declared action, and shows "unset — safe mode" honestly.

## Assumptions
- New files in Touches: `app/src/screens/loomwright/ProjectSettings.tsx`, `app/src/screens/loomwright/ProjectSettings.test.tsx`, `app/src/screens/loomwright/RunQueue.tsx`, `app/src/screens/loomwright/RunQueue.test.tsx`, `app/src/screens/loomwright/ProjectCrew.tsx`, `app/src/screens/loomwright/ProjectCrew.test.tsx`, `app/e2e/loomwright-queue.spec.ts`.
- A saved workspace's `repo` (`owner/repo`, migration 24) is the slug lq7 keys the profile by.
- Depends on Loomwright (index §"Depends on Loomwright"): a (whether "Reviews (N)" is offered) and c (the merge setting is read-only "unset — safe mode" until the declared reader and writer ship).

## Risks
- D54: the Loomwright screen still owes a hi-fi mockup; these controls widen what it must cover.
- Two places edit one profile; both must read the same fresh route so they never disagree.

## Validation (must pass before merge)
1. **Static — kernel and app suites:** `cd kernel && npm test` (contract parity) and `cd app && npm test`, with component tests for the Manager slot and the setup offer, Start, Resume, Reply, the queue's reorder controls and blocking parked run, the merge setting's set / unset-safe-mode / refused / outside-change states (no cached read), the one-time copy, and each other setting's set / unset / no-GitHub states; `cd app && npm run e2e` for the new spec.
2. **Running system — the page drives a run:** in the running app on studio-sandbox, start a run from the Backlogs section, start a second on the same project and see it queued at position 2, move it, see the first park and block the queue, set the merge setting to Approve in Studio from the page and see the Integrations card and Loomwright's own reader show `ask`, set an allowed kind and the cap from the page. Manager setup through the page is lq6's first walk step.

## Depends on
2026-12-05-100000-lq1-the-kernel-queues-automate-runs.md
2026-12-05-100100-lq2-the-loomwright-page-starts-and-resumes-runs.md
2026-12-05-100200-lq3-the-lw-manager-answers-allowed-run-questions.md
2026-12-05-100300-lq4-the-kernel-merges-page-runs-by-the-loomwright-profile.md
2026-12-05-100700-lq7-studio-reads-and-edits-loomwrights-automation-profile.md

## Touches
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.test.tsx
app/src/screens/loomwright/ProjectTabs.tsx
app/src/screens/loomwright/ProjectSettings.tsx
app/src/screens/loomwright/ProjectSettings.test.tsx
app/src/screens/loomwright/RunQueue.tsx
app/src/screens/loomwright/RunQueue.test.tsx
app/src/screens/loomwright/ProjectCrew.tsx
app/src/screens/loomwright/ProjectCrew.test.tsx
app/src/screens/loomwright/cockpit-api.ts
app/src/screens/loomwright/model.ts
app/src/screens/loomwright/loomwright.css
app/src/screens/integrations/RepoPolicyCard.tsx
app/src/api/contract.ts
app/e2e/loomwright-queue.spec.ts
