# lc-h — Loomwright updates reach the cockpit, and my setup as proposals

**As the** owner,
**I want** a new Loomwright version to show up in the cockpit by itself, and anything it changes in what my projects or playbooks should do to come to me as a proposal I can apply,
**so that** my Loomwright setup keeps up as Loomwright evolves, without me tracking its releases and without anything changing behind my back.

## Why
2026-12-03, the owner: "these things will get updated over time, and we should have a way to get that, or update that playbook or this setup." Today the version watcher writes a note on what commands and agents changed (phase 2), but nothing reaches a project's setup or a playbook that uses a changed command.

## Acceptance criteria
- [ ] The version note and diff cover the lc-a fields: reports, actions, setup modules and signals (added, removed, changed). A command's changed `effect` or `exclusive`, and a removed report or action, are listed under Breaking. A move from `pinned` to `contract` is noted once, naming the sections the contract now declares.
- [ ] A new action, report or setup module appears in the cockpit with no Studio change. A new action starts as Manual everywhere. A new setup module adds a `missing`/`unknown` row to every workspace's checklist on its next run.
- [ ] **For each saved workspace whose checklist changes because of the update** (a new module missing, a fix that changed), one notification per update lists the workspaces and the new steps, linking each to its Setup tab. Nothing is applied by itself, unless that step's action is already set to Auto.
- [ ] **For each playbook whose steps name a command or flag the update removed or changed:** the notification names the playbook and offers "Ask Wright to update this playbook". That opens a Wright thread with the change and the playbook, and Wright proposes a new playbook version through the existing draft and dry-run flow (phase 3), which the owner approves or discards. No playbook version changes without that approval.
- [ ] An Auto action whose effect class became broader in the update (for example `local-write` to `outward`) is set back to Ask, and the notification says so.

## Non-goals
- Reading Loomwright's changelog or release notes. Only the contract is diffed (unchanged from phase 2).

## Owner decisions
- 2026-12-03: updates over time must reach the owner, with a way to update the playbook or the setup (owner, in chat).
- 2026-12-03: nothing in the owner's setup changes without the owner's click. Loomwright and Wright propose, and the owner decides (invariant 1, in the reply the owner continued from).

## Priority: Phase 2
The cockpit works without it on one version. It matters at the next Loomwright release.

### Assumptions
- Which playbooks "use" a command is read from the stored playbook version's steps text by command name. Matching on any wider basis is out of scope.

### Risks
- A false match on a command name in prose. Mitigation: the notification is a proposal only, so a false match costs one dismissed suggestion.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test` (`loomwright-version-note.test.ts` cases for each new section, a breaking effect change, `pinned` to `contract`, the Auto-to-Ask reset, and playbook matching).
2. **Running system — a version change:** moving the active install between two fixture contracts that differ by one setup module and one action effect gives one notification. It names the affected workspaces and resets the Auto action to Ask, and the Setup tab shows the new row. Evidence in `docs/evidence/lc-h-cockpit-updates.md`.

## Depends on
2026-12-03-150000-lc-a-studio-reads-the-loomwright-cockpit-contract.md
2026-12-03-150300-lc-d-every-loomwright-action-runs-manual-ask-or-auto.md
2026-12-03-150600-lc-g-a-new-project-is-onboarded-to-loomwright-step-by-step.md

## Touches
kernel/src/loomwright/version-note.ts
kernel/src/loomwright/cockpit-updates.ts
kernel/test/loomwright-version-note.test.ts
kernel/test/loomwright-cockpit-updates.test.ts
docs/architecture/loomwright.md
docs/evidence/lc-h-cockpit-updates.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-4 of the lw-cockpit set)
