# lc-8 — Search on every Loomwright list

**As the** owner,
**I want** one search box that filters whatever Loomwright list I'm looking at: workspaces, backlog items, runs, automate runs and backlogs, cleanup rows, readiness checks, reports and actions,
**so that** I can find one item, run, PR or action among hundreds without scrolling.

## Why
On 2026-12-04 the owner asked for "a search option in all these, action, backlog and automate and in all". The lists are long:
- loomwright-studio's backlog board holds 640 items;
- its Automate runs tab holds 202 runs and 64 plans;
- Loomwright's workspace holds 158 runs.

The Automate runs tab pages 50 runs at a time, so a search that only filters the page in view would miss most runs.

## Acceptance criteria
1. **A search box on the Loomwright page.**
   - Every workspace page has one search box above its tab panel, labelled "Search this tab". Typing filters the tab on show; switching tabs keeps the text and filters the new tab. Escape in the box clears it.
   - The overview (`#/loomwright`) has its own box that filters the saved workspaces by repo and path.
2. **One match rule everywhere.** Case-insensitive. Every space-separated term must appear somewhere in the row's shown text (its path or id, title, state, reason, PR number, evidence). An empty box filters nothing.
3. **Each tab says when nothing matches.**
   - **Backlog:** only matching items show, with every group that has a match opened (Done and Abandoned included). Each group's count reads "N of M".
   - **Runs:** live runs, lanes, sessions and recent cockpit runs.
   - **Automate runs:** the runs are searched by the kernel over every run in the workspace (checkout and meta branch), not only the page in view. The search covers:
     - each run's id, title, status, pause reason and source;
     - each item's path, reason and branch, and its PR numbers.

     The page reads "N runs match · showing 1 to 50". Backlogs are filtered by plan path, title and item paths, with "Show all" still applying.
   - **Cleanup:** janitor rows.
   - **Setup:** readiness checks.
   - **Insights:** report rows.
   - **Actions:** action cards, by name, description and what each changes.
4. **The route.** `GET /loomwright/workspaces/:id/automate-runs` takes `?q=` (at most 200 characters; longer is `400 invalid_input`). `total` counts only the matching runs. The search text is never run or interpolated: it is matched as plain text.
5. **Typing stays light.** The Automate runs read waits 250 ms after the last keystroke before asking the kernel again. Every other tab filters what it already holds.

## Non-goals
- Search across workspaces from one box. Each workspace page searches its own tab.
- Regular expressions or fuzzy match.
- Searching a report body's free text on Insights beyond its row line.

## Owner decisions
- (decided 2026-12-04) Search on every list, built here.

## Priority: MVP
The lists already run to hundreds of rows.

## Validation (must pass before merge)
1. **Static, kernel and app tests:** `cd kernel && npm test` and `cd app && npm test`. These include:
   - the kernel `q` filter over checkout and meta runs, with `total` counting matches only;
   - each tab's filter and its "no match" line;
   - the debounce.
2. **Running system, the installed app:** on loomwright-studio's Automate runs tab, searching `lc-3` finds `automate-2026-12-03-162227` (beyond the first page's runs is fine, since the kernel searches all), and searching `28l` on Backlogs finds the 28l plan.

## Depends on
lw-cockpit/2026-12-04-160000-lc-7-automate-runs-reads-the-meta-branch-and-lists-every-backlog.md

## Touches
kernel/src/automate/run-history.ts
kernel/src/console/loomwright.ts
kernel/test/automate-run-history.test.ts
app/src/api/contract.ts
app/src/screens/loomwright/ProjectTabs.tsx
app/src/screens/loomwright/Overview.tsx
app/src/screens/loomwright/BacklogTab.tsx
app/src/screens/loomwright/RunsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/CleanupTab.tsx
app/src/screens/loomwright/SetupTab.tsx
app/src/screens/loomwright/InsightsTab.tsx
app/src/screens/loomwright/ActionsArea.tsx
app/src/screens/loomwright/model.ts
app/src/screens/loomwright/cockpit-api.ts
app/src/screens/loomwright/loomwright.css
app/src/screens/loomwright/Search.test.tsx

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T14:09:18Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/370
