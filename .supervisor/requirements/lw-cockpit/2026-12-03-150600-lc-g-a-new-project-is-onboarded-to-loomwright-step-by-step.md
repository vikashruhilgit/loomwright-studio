# lc-g — A new project is onboarded to Loomwright step by step

**As the** owner,
**I want** a project I add to Studio to be checked for everything Loomwright needs, with each missing piece shown as a step I can do myself or let Studio do with my permission,
**so that** a new repo is ready for Loomwright without me remembering its setup commands.

## Why
Setup today is per command (`/setup base-branch`, `/setup memory`, …) and per helper. Nothing tells the owner what a project is missing. The 28a walk was stopped by an install problem that a readiness check would have named up front.

## Acceptance criteria
- [ ] When a workspace is saved (18c's `POST /workspaces`), the kernel starts a readiness check without blocking the save. Each check is a row with state `ok` | `missing` | `partial` | `unknown`, one line of evidence, and its fix (an lc-d action or command, or a plain manual step). The checks are:
  - Loomwright resolves for this cwd (the adapter: enabled install, contract, host switch);
  - the cwd is not D31-protected;
  - a GitHub remote, and whether `gh` can read it;
  - the base branch pinned in `.supervisor/config.json`;
  - the default branch's required checks;
  - every setup module from the contract's `setup` (or 18.3.0's `setup-*.sh status` from the pinned table);
  - the lc-c reports' first run.
- [ ] The Setup tab (lc-b's `SetupTab.tsx`) shows the checklist in order, with a progress count ("5 of 8 ready"). Each missing row's fix is an `actionLink` to its action card, so the project's Manual / Ask / Auto mode applies (lc-d). The checklist re-runs after any of its fixes ends, and on demand.
- [ ] The workspaces list in Settings shows each workspace's readiness count and links to its Setup tab.
- [ ] A check that can't run (a timeout, a missing `gh`) is `unknown` with its reason, never `ok`.
- [ ] Studio changes nothing in the checkout as part of the check itself. Only a fix the owner started (or set to Auto) changes anything.

## Non-goals
- Installing or enabling Loomwright itself: a missing or disabled install is a manual step that says what to run in Claude Code.
- Any GitHub App or connector setup beyond reading what exists (phase 6/8 screens own those).

## Owner decisions
- 2026-12-03: project setup and onboarding, and any pending setup, belong in the cockpit (owner, in chat).
- 2026-12-03: every setup step has a manual way and an automated one with the owner's permission (owner, in chat).

## Priority: MVP
The owner asked for onboarding by name, and it prevents walk failures like 28a.

### Assumptions
- Required checks are read the way `kernel/src/loomwright/required-checks.ts` already reads them.

### Risks
- Many checks shell out at once on save. Mitigation: they run asynchronously with per-check timeouts, at most one checklist run per workspace.

## Validation (must pass before merge)
1. **Static — tests:** `cd kernel && npm ci && npm test` (each check's ok/missing/unknown, the non-blocking save, re-run after a fix) and `cd app && npm test` (the checklist, the progress count, the Settings link).
2. **Running system — a fresh checkout:** saving a new clone of a personal repo with no `.supervisor/config.json` shows "base branch not pinned" as missing. Running its fix in Ask mode pins it, and the row turns `ok`. Evidence in `docs/evidence/lc-g-onboarding.md`.

## Depends on
2026-12-03-150200-lc-c-the-kernel-keeps-each-projects-loomwright-reports-current.md
2026-12-03-150300-lc-d-every-loomwright-action-runs-manual-ask-or-auto.md

## Touches
kernel/src/loomwright/readiness.ts
kernel/src/console/workspaces.ts
kernel/test/loomwright-readiness.test.ts
app/src/screens/loomwright/SetupTab.tsx
app/src/screens/loomwright/SetupTab.test.tsx
app/src/screens/settings/WorkspacesSection.tsx
app/src/screens/settings/WorkspacesSection.test.tsx
docs/architecture/loomwright-cockpit-readiness.md
docs/evidence/lc-g-onboarding.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-2 and lc-3 of the lw-cockpit set)
