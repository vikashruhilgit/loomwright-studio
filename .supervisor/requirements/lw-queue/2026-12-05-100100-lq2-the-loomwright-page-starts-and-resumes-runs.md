# lq2 — Each project gets an LW Manager that Wright drafts; page runs start and resume as the Manager's queued runs

## Status: pending

**As the** owner,
**I want** each Loomwright project to have one crew member I approved, a Manager that owns its runs, drafted and kept up to date by Wright, and to start or resume `/automate` from the page as the Manager's run,
**so that** page runs join the queue with the same continuation, Resume and Reply a playbook run has, and every run has an owner-approved crew member to answer to.

## Why
- The cockpit already starts commands (lc-2, D53): `kernel/src/loomwright/actions.ts` starts a contract-listed command as a kernel-launched session, agent `wright`, honouring the owner's per-action mode. `automate` is listed `effect: "outward", exclusive: true` (`kernel/src/loomwright/cockpit-contract.ts:430`) under `AUTOMATE_RUN_POLICY` (`kernel/src/loomwright/action-policy.ts:183`). But a busy checkout refuses it `run_live`, and its session is a `loomwright_action_runs` row, not an `automate_run` event.
- Read in code, not observed (this item pins it with tests): the run-session helpers find a run only through an `automate-run` step (`runLaunchOf`, `kernel/src/automate/run-sessions.ts`), so a decision on a cockpit run session's held call goes to the agent as a message, not as a D47 continuation (`kernel/src/approvals/store.ts:789`), and Resume lists a run with no `automate_run` event as `no_kernel_run` (`kernel/src/gui/paused-runs.ts:225`). The D44/D47 crew-run path already does all three for a crew member's run.
- Crew members are charters (D22) created and changed through `kernel_agent_create` / `kernel_agent_update` (`kernel/src/agents/charter-tools.ts`); Loomwright updates are planned by `kernel/src/loomwright/cockpit-updates.ts` (lc-4, `reconsent`).
- Owner, 2026-12-05: an "LW manager whose responsibility is to keep tab on all the runs and questions and reply"; "they should name with LW"; Wright "will take care of" updating it. The PR Crew first asked for is dropped (owner, 2026-12-05, "Yes, update it"): merging is a kernel step (lq4).

## Acceptance Criteria
- [ ] Assignment: each saved workspace (project) has one owner-set slot, Manager, naming a registered crew member, stored inspectably, set only through owner routes (no kernel tool or session writes it, invariant 3). The kernel keys every behaviour on the slot, never on a crew member's name. One crew member may fill the slot in many projects; the owner may assign a different one per project.
- [ ] Setup offer: when the owner turns on automation for a project whose slot is empty, the kernel sends Wright one message asking it to draft the Manager's charter (proposed name "LW Manager", which the owner can change), or to propose the existing one when it exists. Nothing is created or assigned until the owner approves; no charter, name or crew member ships preinstalled (invariants 1, 9).
- [ ] Charter scope (what Wright's draft must say, checked by the existing charter review): the Manager's charter grants run reads and the question-answer and "run next" suggestion tools (lq3), and no GitHub write, no merge tool (`kernel_automate_merge_check`, `kernel_merge_approval_request`), no `Skill`, no Loomwright shell prefix (D45) and no charter-editing tool.
- [ ] Maintenance: every later charter change is drafted by Wright and any tool or grant change is held for the owner (invariant 3); the Manager cannot change its own charter. When lc-4's update plan changes what a command or action needs (`reconsent` or a changed script set), the kernel sends Wright one message per change naming the affected projects' Manager, and Wright drafts the matching charter change for the owner.
- [ ] Page start: given a project with a Manager assigned, when the owner starts `/automate` on a listed backlog or plan doc, the start goes through the cockpit's `automate` action (its owner-set mode, Ask card and fixed exceptions: merge args `merge_refused`, `--force-unlock` refused, protected kernel paths, kill switch) and then enqueues one kernel run launch on the D44 crew-run path (lq1's queue): prompt `/loomwright:automate --backlog <path> --inline-phases` (safe mode), cwd the workspace, `agent` the project's Manager, no playbook, the Manager's model and limits. Without a Manager it is refused `no_manager_assigned` and nothing is queued. An unlisted path is refused `invalid_backlog`.
- [ ] A page run is a kernel run session in every sense: `runLaunchOf` finds it, so the owner's decision on its held call continues that session (D47), Reply reaches it, and Resume lists it (never `no_kernel_run`).
- [ ] Resume from the page queues a `resume` launch with every existing Resume check (single drain, D46 lock rule and `lock_settling`, retire / discard marks), attributed to the run's original starter (crew + playbook for a playbook run, the project's Manager for a page run).
- [ ] A page run's launch checks replace "playbook live" with "the Manager still assigned and active, and the workspace still saved"; the rest (frozen run policy, D46, single drain, install resolvable) is unchanged.
- [ ] Each run's tokens and sessions count against the crew member it is attributed to (D24, per crew member); a start over that member's sessions-at-once limit waits in the queue.

## Non-goals
- The Manager's question answering (lq3) and the merge step (lq4).
- An LW PR Crew or any second project slot (dropped by the owner, 2026-12-05).
- The page UI for the slot, the setup offer and Start/Resume (lq5).
- Loomwright plugin changes: the Manager is Studio crew, not a Loomwright part.
- `--folder`, `--parallel` or a free-form prompt start.

## Owner decisions
- 2026-12-05: An ordinary Studio crew member, charter-defined (D22), not a Loomwright plugin part and not a shipped preset (invariants 1, 9). Proposed name in Wright's draft: "LW Manager" (a draft the owner sees and can change); no name is hard-coded in kernel logic; the kernel keys on the project's assignment.
- 2026-12-05 ("Yes, update it"): the LW PR Crew is dropped; only the LW Manager remains. Merging is a kernel step with no crew (lq4).
- 2026-12-05: Setup: the first time the owner turns on automation for a project on the Loomwright page, Wright offers to draft the charter; owner approves. One shared Manager across projects by default, assigned per project on the page; the owner may assign a different one per project.
- 2026-12-05: Wright builds and maintains the team. Every charter change is drafted by Wright; tool/grant changes are held for owner approval. The Manager never edits its own charter. Loomwright updates (lc-4 proposals) lead Wright to draft the matching charter change.
- 2026-12-05: Page starts are attributed to the project's LW Manager, not Wright, reusing the D44/D47 crew-run paths so continuation works.
- 2026-12-05: Limits are per crew member.
- 2026-12-05: Start `/automate` from the Automate runs tab on a listed backlog/plan doc, and resume a paused run; each start is a kernel-launched session (D44/D53), never the app running Loomwright.
- 2026-12-06 ("Approve, Manager's model"): D56 approved and recorded in `docs/DECISIONS.md`. A page run has no playbook version, so it runs on the Manager's own settings model and counts against the Manager's limits; playbook runs are unchanged (their model stays the playbook version's).
- 2026-12-06 ("Launch reads the slot", index open question 6): a page run's launch reads the project's Manager slot as its workspace grant; assigning the Manager does not change its charter. Playbook runs still need the workspace listed.
- 2026-12-06: lq1 and lq2 ship as two stacked PRs (lq2 on lq1's branch).
- Built 2026-12-06 with three scope notes: "the charter review" that refuses a too-broad Manager is the kernel's own check at assignment and again at launch (`managerScopeGaps`), since a draft is not a Manager until assigned and the kernel keys on the slot; "turns on automation for a project" is setting the `automate` action to Ask or Auto; Wright's guide is not extended (it is at its size budget), so the setup and update messages carry the Manager rules.
- 2026-12-06 (owner, after the first live test of PR #377 on studio-sandbox, Loomwright 18.8.0): fix four gaps on #377 before it merges:
  1. The offer text misled Wright: "no GitHub write" made it put `git_push` and the PR writes on the Manager's never list, which a page run inherits, so the run's push would be denied, not held. The offer now states what a page run needs (`MANAGER_CHARTER_RULES`): no automate tools (they belong to the Hand tickets job, which needs GitHub write); no GitHub connector at all; `git_push`, `gh_pr_create`, `gh_pr_edit` and `gh_pr_comment` left off the never list (each is still held); and no Skill, merge tool, charter editor or shell prefix.
  2. The never list is now checked: assignment and launch refuse a Manager whose list holds one of those four, naming it.
  3. The offer can be sent again: on an owner act (Automate set to Ask or Auto, or the page's "Ask Wright again") whenever the status reads `none`. That holds after a denied draft or a turn with no draft, but never while one is open. No loop.
  4. The page shows a one-line Manager status above the project tabs: none, Wright drafting (chat link), draft waiting ("Approve <name> in Approvals (#id)"), approved but unassigned ("Make <name> the Manager"), assigned.
- Found while fixing (1): a page run has no playbook, so the session manager mints it no GitHub token. With any `github` connector grant, every `gh` call in it is denied `use_kernel_github_tools`. So the Manager must hold no GitHub connector, not even read; its run's `git` and `gh` use the kernel's own environment, as the cockpit's runs always have. Seen live in the re-test (2026-12-06): approval 94 (`git push`) continued session 319 as lw-manager, which pushed `feature/add-kazoo-sh-that-prints-bzz-run2` with the kernel's own sign-in.
- 2026-12-06 (owner, during the re-test): let the owner assign an existing Manager to another project from the page. With an empty slot (before or after an offer, a denied draft included), the Manager line offers "Use <name>" for each crew member the slot write would take now: on, unarchived, not Wright, and no `managerScopeGaps`. Existing Managers are listed first with how many projects they manage, at most 10 in all. I chose every eligible crew member rather than existing Managers only, so a narrow crew member the owner made by hand is also offered; the kernel's slot write re-checks either way. It is the same `PUT …/manager`, with no new charter, offer or approval card. The offer now tells Wright the owner can reuse an existing Manager this way, and to draft a new charter only if the owner asks.

## Proposed decision (approved 2026-12-06 as D56; see Owner decisions)
**D56 (proposed): a page start is a D44 crew run of the project's assigned Manager, with no playbook.** It reuses D44's kernel-launched run (frozen `AUTOMATE_RUN_POLICY`, launch checks less the playbook ones, the Manager's attribution), reached through the cockpit `automate` action and its mode, queued (D55) instead of refused `run_live`; D47's continuation, Resume and Reply cover it. The project's one crew slot (Manager) is owner-set and keyed by slot, never name.

## Assumptions
- New files in Touches: `kernel/src/loomwright/project-crew.ts`, `kernel/test/loomwright-project-crew.test.ts`, `kernel/src/store/migrations/031_project_crew.ts`.
- A crew member must list the workspace to run in it (the launch's "workspace listed" check). Whether assigning the slot adds the workspace to the charter (a charter change, held) or the check reads the slot instead is for the plan; it is an owner question in the index.
- The backlog report (`cockpit-contract.ts:473`) lists the plan docs the page offers.

## Risks
- Two attribution shapes (crew + playbook, crew + none) in one launch path: each check must say which applies.
- A shared Manager across projects means its sessions-at-once limit caps runs in every project it manages.

## Validation (must pass before merge)
1. **Static — kernel suite:** `cd kernel && npm test`, with tests: the slot is owner-only and keyed by slot; the setup offer messages Wright once and creates nothing; lc-4 `reconsent` messages Wright; a page start without a Manager is refused; with one it queues as the Manager's crew run (not refused `run_live`), honours the action's mode and exceptions, is found by `runLaunchOf`, gets a D47 continuation on a decided held call, and is listed resumable; the charter review refuses a Manager draft that grants GitHub write or a merge tool.
2. **Running system — a Manager's page run:** on studio-sandbox, turn automation on, approve Wright's drafted Manager charter, assign it, start `/automate` on a listed plan doc through the kernel route: the session is the Manager's, a held `git push` decided Allow once continues the same session, and a paused page run resumes from the route.

## Depends on
2026-12-05-100000-lq1-the-kernel-queues-automate-runs.md

## Touches
kernel/src/loomwright/project-crew.ts
kernel/src/loomwright/actions.ts
kernel/src/loomwright/cockpit-contract.ts
kernel/src/loomwright/cockpit-updates.ts
kernel/src/automate/launch.ts
kernel/src/automate/run-sessions.ts
kernel/src/gui/paused-runs.ts
kernel/src/approvals/store.ts
kernel/src/console/loomwright.ts
kernel/src/brain/guide.ts
kernel/src/store/migrations/031_project_crew.ts
kernel/src/store/migrations/index.ts
kernel/test/loomwright-project-crew.test.ts
kernel/test/loomwright-actions.test.ts
kernel/test/automate-launch.test.ts
kernel/test/automate-resume.test.ts
app/src/api/contract.ts
docs/architecture/loomwright-cockpit.md
docs/architecture/automate.md
docs/architecture/agents.md
