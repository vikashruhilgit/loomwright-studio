# lc-4 — Wright uses Loomwright, and Loomwright updates reach me as proposals

**As the** owner,
**I want** Wright to know what each Loomwright command is for, when to run it, and what state my projects are in, and to start actions within the modes I set; and I want each new Loomwright version to show up by itself, with anything it changes for my projects or playbooks offered to me as a proposal,
**so that** I can just ask Wright to use Loomwright properly, and my setup keeps up with Loomwright without anything changing behind my back.

## Why
The owner, on 2026-12-03:
- "Studio should know how to use LW properly: what to run when."
- "These things will get updated over time, and we should have a way to get that, or update that playbook or this setup."

Today `loomwrightManifestSummary` exists but nothing puts it in Wright's context (item 06). Wright can't read a project's Loomwright state, and the version watcher's note never reaches a project's setup or a playbook.

## Acceptance criteria
**Wright (Part 1)**
- [ ] Wright's Studio guide (`kernel/src/brain/guide.ts`) gains a bounded "Loomwright" section built from the resolved cockpit contract: each command with one line and its effect, the signals as "when you see X, the action is Y", and the modes rule. It stays within `MAX_WRIGHT_GUIDE_CHARS`, pinned against the largest fixture contract.
- [ ] `kernel_loomwright_state(workspace?)` (read-only) returns the cached overview, or one workspace's signals, report summaries and readiness, with every report value wrapped as untrusted data.
- [ ] `kernel_loomwright_action(workspace, action, args)` starts an action as `wright` through lc-2's path: Manual returns the owner's steps and runs nothing, Ask creates the card, Auto starts the run. It returns the run id. It can never set a mode or schedule.
- [ ] Both tools belong to Wright only. No crew charter gains them, and Wright drafts none that does (invariant 3). Asked about a project's Loomwright state, Wright answers from `kernel_loomwright_state` with report ages, and offers a refresh when one is stale.

**Updates (Part 2)**
- [ ] The version note and its diff cover the cockpit fields: reports, actions, setup modules and signals (added, removed, changed).
  - A command's changed `effect` or `exclusive`, and a removed report or action, are Breaking.
  - The first sighting of a section moving from `pinned` to `contract` is noted once.
  - The schema version staying 1 raises no Breaking line.
- [ ] A new action, report or setup module appears in the cockpit with no Studio change. A new action starts as Manual. A new setup module adds a row to every workspace's checklist on its next run.
- [ ] One notification per update lists:
  - the workspaces whose checklist changed, linking each to its Setup tab;
  - the playbooks whose steps name a command or flag the update removed or changed, each with "Ask Wright to update this playbook". That opens a Wright thread that proposes a new playbook version through the existing draft and dry-run flow, which the owner approves or discards.
  Nothing is applied by itself, except a step whose action the owner already set to Auto.
- [ ] An Auto action whose effect became broader (for example `local-write` to `outward`) is set back to Ask, and the notification says so.

## Non-goals
- Crew access to cockpit tools.
- Reading Loomwright's changelog: only the contract is diffed.

## Owner decisions
- 2026-12-03: Studio should know how to use Loomwright properly, and updates must reach the owner with a way to update the playbook or setup (owner, in chat).
- 2026-12-03: nothing in the owner's setup changes without the owner's click. Loomwright and Wright propose (invariant 1).
- 2026-12-03: merge the cockpit set into a few items (owner, in chat).

## Priority: MVP for Part 1; Phase 2 for Part 2
Wright is the owner's main surface. Updates matter from the next Loomwright release.

### Assumptions
- Item 06 (the manifest in Wright's context) is covered by Part 1 and should be closed against it.
- A playbook "uses" a command when its stored version's step text names it. A false match costs only one dismissed suggestion.

### Risks
- The guide crowds out memory. Mitigation: the bound and the pinned test.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`:
   - `brain-guide.test.ts` (bound and content);
   - the tool policy tests (no crew grant; Manual returns steps without a run);
   - `loomwright-version-note.test.ts` (each new section, a breaking effect change, `pinned` to `contract`, the Auto-to-Ask reset, and playbook matching).
2. **Running system — chat and a version change:**
   - Asked "what needs attention in loomwright-studio?", Wright names janitor's actionable count and the follow-up drafts, with their ages.
   - Asked to clean up leftover lanes with janitor-act set to Ask, it creates one card.
   - Moving between two fixture contracts that differ by one setup module and one action's effect gives one notification, and resets that Auto action to Ask.
   Evidence is in `docs/evidence/lc-4-wright-and-updates.md`.

## Depends on
2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks.md

## Touches
kernel/src/brain/guide.ts
kernel/test/brain-guide.test.ts
kernel/src/loomwright/cockpit-tools.ts
kernel/src/loomwright/index.ts
kernel/src/features/catalogue.ts
kernel/test/loomwright-cockpit-tools.test.ts
kernel/src/loomwright/version-note.ts
kernel/src/loomwright/cockpit-updates.ts
kernel/test/loomwright-version-note.test.ts
kernel/test/loomwright-cockpit-updates.test.ts
docs/evidence/lc-4-wright-and-updates.md

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/357

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T04:18:01Z
- **Brief:** .supervisor/jobs/done/2026-12-03-lc-4-wright-loomwright-and-updates.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/357
