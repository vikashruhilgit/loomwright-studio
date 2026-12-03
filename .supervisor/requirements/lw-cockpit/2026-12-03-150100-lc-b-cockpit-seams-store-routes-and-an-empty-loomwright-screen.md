# lc-b — Cockpit seams: the store, the console part and an empty Loomwright screen

**As the** owner,
**I want** the cockpit's shared pieces in place in one change: its tables, its console part and route types, and a Loomwright entry in the sidebar,
**so that** the report, action, screen and onboarding stories can each be built in their own files, in parallel, without touching a shared list.

## Why
Every later cockpit story needs a store table, a console route or the screen's directory, and `kernel/src/console/index.ts`, `kernel/src/features/index.ts`, `kernel/src/store/migrations/index.ts` and `app/src/api/contract.ts` are each a single shared list. One foundation item adds them all, so the later waves only fill in.

## Acceptance criteria
- [ ] One migration (the next free version) adds three tables:
  - `loomwright_report_results` (workspace id, report name, source `contract`|`pinned`, plugin version, started/finished times, status `ok`|`failed`|`timeout`|`unreadable`, the clipped error, and the result's file path under the data dir);
  - `loomwright_action_modes` (workspace id, action or command name, mode `manual`|`ask`|`auto`, set_at, set_by `owner`);
  - `loomwright_action_runs` (id, workspace id, action, args JSON, started_by `owner`|`wright`|`signal`, mode at start, the approval id or null, the session id or null, status, outcome line, times).
  It creates no SQL trigger, and is safe to re-run.
- [ ] A `loomwright` console part is registered in `kernel/src/console/index.ts`, with typed route stubs that answer `501 not_built`: `GET /loomwright/overview`, `GET /loomwright/workspaces/:id`, `POST /loomwright/workspaces/:id/reports/refresh`, `GET`/`PUT /loomwright/workspaces/:id/modes`, `POST /loomwright/workspaces/:id/actions`, `GET /loomwright/actions/:runId`. Their request and response types are in `app/src/api/contract.ts`, and the console contract test pins them.
- [ ] `app/src/screens/loomwright/index.tsx` exports a screen with id `loomwright`, title "Loomwright" and a sidebar entry.
- [ ] **The screen's skeleton**, so later stories each fill their own file:
  - `LoomwrightScreen.tsx` routes `#/loomwright` (overview) and `#/loomwright/<workspace id>[/<tab>][?action=<name>]` (a project page, a tab, an action focused).
  - `ProjectTabs.tsx` mounts the tabs Backlog, Runs, Cleanup, Setup and Insights, plus the Actions area. Each tab is its own component file (`Overview.tsx`, `BacklogTab.tsx`, `RunsTab.tsx`, `CleanupTab.tsx`, `SetupTab.tsx`, `InsightsTab.tsx`, `ActionArea.tsx`), and each shows one plain "not built yet" line until its story lands.
  - A `actionLink(workspace, action, args?)` helper builds the action deep link, so any tab can link to an action without importing the action area.
- [ ] An absent row in `loomwright_action_modes` reads as `manual`, so nothing runs by itself until the owner sets a mode.

## Non-goals
- Any route's real behaviour (lc-c, lc-d), or any screen content (lc-e, lc-f).

## Owner decisions
- 2026-12-03: every Loomwright action has Manual, Ask and Auto modes, set per action and per project (owner, in chat).
- 2026-12-03: Auto is allowed for every effect class (PO-ASSUME: "Auto for all classes"), with fixed exceptions (lc-d).

## Priority: MVP
The foundation that lets the rest run in parallel waves.

### Assumptions
- Workspace id is `saved_workspaces.id` (18c). The cockpit's "projects" are the owner's saved workspaces.

### Risks
- Another open branch adds a migration with the same version number. Mitigation: take the next free version at merge time, as earlier phase 8 items did.

## Validation (must pass before merge)
1. **Static — tests:** `cd kernel && npm ci && npm test` (store, console-foundation and console-contract tests) and `cd app && npm test`.
2. **Running system — the app:** the installed app shows a "Loomwright" sidebar entry that opens the placeholder screen, and `GET /loomwright/overview` answers `501 not_built`.

## Depends on
2026-12-03-150000-lc-a-studio-reads-the-loomwright-cockpit-contract.md

## Touches
kernel/src/store/migrations/index.ts
kernel/src/store/migrations/027_loomwright_cockpit.ts
kernel/test/store.test.ts
kernel/src/console/index.ts
kernel/src/console/loomwright.ts
kernel/test/console-foundation.test.ts
app/src/api/contract.ts
kernel/test/console-contract.test.ts
app/src/screens/loomwright/index.tsx
app/src/screens/loomwright/LoomwrightScreen.tsx
app/src/screens/loomwright/ProjectTabs.tsx
app/src/screens/loomwright/Overview.tsx
app/src/screens/loomwright/BacklogTab.tsx
app/src/screens/loomwright/RunsTab.tsx
app/src/screens/loomwright/CleanupTab.tsx
app/src/screens/loomwright/SetupTab.tsx
app/src/screens/loomwright/InsightsTab.tsx
app/src/screens/loomwright/ActionArea.tsx
app/src/screens/loomwright/links.ts
app/src/screens/loomwright/loomwright.css
app/src/screens/loomwright/commands.ts


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-1 of the lw-cockpit set)
