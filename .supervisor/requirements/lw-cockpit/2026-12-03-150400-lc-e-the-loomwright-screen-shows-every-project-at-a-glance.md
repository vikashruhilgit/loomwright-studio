# lc-e — The Loomwright screen shows every project at a glance

**As the** owner,
**I want** one Loomwright screen with an overview of all my projects and a page per project for its backlog, runs, cleanup, setup and insights,
**so that** I can see what is running, what needs me, and what is unfinished anywhere, without opening a terminal.

## Why
The state is spread over run files, lanes, janitor rows and setup modules in each checkout, and today the owner reads it command by command. lc-c makes it available, and this story shows it.

## Acceptance criteria
- [ ] **Overview:** one row per saved workspace, with name, repo, the Loomwright version its reports came from, and the last refresh time and age. It also shows what is running now (live runs, lanes, kernel sessions for that workspace), and an attention count by severity from the evaluated signals. Sorting puts `blocked` first, then `attention`, then the rest. A workspace whose reports failed shows the failure line, never zeros.
- [ ] **Per project, four tabs from lc-b's skeleton** (Setup is lc-g's):
  - **Backlog**: the board grouped by state, with totals, follow-up and unknown counts, and stale runs.
  - **Runs**: live and recent runs and lanes.
  - **Cleanup**: janitor rows by group, with action and reason.
  - **Insights**: only when the contract declares a project-scope insights report; otherwise the tab says it isn't available in this Loomwright.
  A report Loomwright doesn't provide shows that plainly, not an empty table.
- [ ] **Signals as "what to run when":** each fired signal shows its `explain` line and the action that resolves it. The action is a link built with lc-b's `actionLink`, and nothing runs from this screen.
- [ ] A "Refresh" control per workspace (and one for all) calls the refresh route and shows reports in progress. A stale result is labelled stale, with its age.
- [ ] Every report value is rendered as text, never as markup or a link target, and long values are clipped with the full text on hover or expand.
- [ ] It meets the design system and polish gate of the phase 7 screens (`docs/DESIGN.md`): tokens only, works in light and dark, keyboard reachable, with commands in the palette ("Open Loomwright", "Refresh Loomwright reports").

## Non-goals
- Starting actions or setting modes (lc-f).
- Onboarding a new workspace (lc-g).

## Owner decisions
- 2026-12-03: a dedicated Loomwright dashboard with everything that's running across all projects, project setup, issues, pending setup, backlog, janitor and cleanup (owner, in chat).

## Priority: MVP
The owner's main view of Loomwright.

### Assumptions
- "Running now" combines the kernel's own sessions for the workspace with the runs and lanes in the cached reports. No new Loomwright read is added for it.

### Risks
- A large board (580 items here) makes the Backlog tab heavy. Mitigation: render by state groups, with collapsed groups for done and abandoned.

## Validation (must pass before merge)
1. **Static — app tests and polish gate:** `cd app && npm test`, covering overview sort, failed-report rendering, missing-report tabs and untrusted text rendered as text.
2. **Running system — the installed app:** with this repo and one other saved workspace, the overview shows both. This repo's Backlog tab shows the same totals as `/loomwright:backlog --json`, and Cleanup shows janitor's actionable rows. A screenshot of each is in `docs/evidence/lc-e-loomwright-screen.md`.

## Depends on
2026-12-03-150200-lc-c-the-kernel-keeps-each-projects-loomwright-reports-current.md

## Touches
app/src/screens/loomwright/LoomwrightScreen.tsx
app/src/screens/loomwright/Overview.tsx
app/src/screens/loomwright/BacklogTab.tsx
app/src/screens/loomwright/RunsTab.tsx
app/src/screens/loomwright/CleanupTab.tsx
app/src/screens/loomwright/InsightsTab.tsx
app/src/screens/loomwright/commands.ts
app/src/screens/loomwright/loomwright.css
app/src/screens/loomwright/LoomwrightScreen.test.tsx
docs/evidence/lc-e-loomwright-screen.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-3 of the lw-cockpit set)
