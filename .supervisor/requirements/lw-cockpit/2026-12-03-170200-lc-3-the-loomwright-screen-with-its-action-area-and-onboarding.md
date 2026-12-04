# lc-3 — The Loomwright screen, with its action area and onboarding

**As the** owner,
**I want** one Loomwright screen showing all my projects at a glance, a page per project with its backlog, runs, cleanup, setup and insights, and an action area where each Loomwright action is a clear card I can run or set to Manual, Ask or Auto,
**so that** using Loomwright is easy to reach and understand, and I never need to know its commands or flags.

## Why
The owner asked, on 2026-12-03, for:
- a dedicated Loomwright dashboard with everything running across all projects, setup and onboarding, issues, pending setup, backlog, janitor and cleanup;
- an action area that drives the UI, easy to reach and understand, with a manual way and an automated one with the owner's permission, for everything.

lc-2 provides the data and the actions, and this item shows them.

## Acceptance criteria
**Overview and project tabs (Part 1)**
- [ ] **Overview:** one row per saved workspace, with name, repo, the Loomwright version its reports came from, the last refresh and its age, what is running now (live runs, lanes and the kernel's sessions for it), a readiness count ("5 of 8 ready"), and an attention count by severity. Rows are sorted `blocked`, then `attention`, then the rest. Failed reports show their reason, never zeros.
- [ ] **Project tabs:**
  - **Backlog**: grouped by state, with totals, follow-up and unknown counts, and stale runs. Done and abandoned groups start collapsed.
  - **Runs**: live and recent runs and lanes.
  - **Cleanup**: janitor rows by group, with action and reason.
  - **Setup**: the readiness checklist in order, with progress.
  - **Insights**: the contract's project-scope insight reports, or a line saying this Loomwright has none.
  A report Loomwright doesn't provide says so, never an empty table.
- [ ] Each fired signal shows its explain line and a link (`actionLink`) to the action that resolves it. Refresh controls per workspace and for all show reports in progress, and stale results are labelled with their age.

**The action area (Part 2)**
- [ ] Each action card shows:
  - the name and plain description from the contract;
  - its effect as a badge: Reads only / Changes this checkout / Pushes or opens PRs;
  - what it will change for these args;
  - its mode;
  - its last run (time, outcome, a link to the session);
  - why it is unavailable when it is (a fixed exception, or single drain naming the live run).
- [ ] Each card has a Manual / Ask / Auto control, written through the owner's modes route only. Switching an outward action to Auto asks for one confirmation naming what it will do on its own.
- [ ] "Run" behaves by mode:
  - Manual shows the steps, plus a field for any non-secret input. A secret input says where to set it and offers no field.
  - Ask links to its approval card.
  - Auto starts at once.
  Progress and outcome show on the card, without leaving the screen.
- [ ] In Cleanup, each janitor row with a declared action has its own "Run". Rows Loomwright marks `none`, and fixed exceptions, show their reason instead. In Setup, each missing row's fix opens its card.
- [ ] Cards come from the resolved catalogue alone, so a new action in a newer Loomwright appears with no Studio change, as Manual.

**Reach (Part 3)**
- [ ] Settings → Workspaces shows each workspace's readiness count and links to its Setup tab.
- [ ] Palette commands: "Open Loomwright", "Refresh Loomwright reports", "Run Loomwright action…" and "Set Loomwright action mode…". Every control is keyboard reachable. Every report value renders as text, never markup or a link target. The screen meets the phase 7 polish gate (`docs/DESIGN.md`: tokens only, light and dark).

## Non-goals
- New kernel behaviour: everything goes through lc-2's routes.

## Owner decisions
- 2026-12-03: a dedicated Loomwright dashboard and an easy, understandable action area with manual and permission-based automated paths, for all actions (owner, in chat).
- 2026-12-03: Auto for every effect class (PO-ASSUME: "Auto for all classes").
- 2026-12-03: merge the cockpit set into a few items (owner, in chat).

## Priority: MVP
The owner's main way to use Loomwright from Studio.

### Assumptions
- "What it will change" comes from the effect class, the args and, for a janitor row, its `what` and `action` fields. No dry run is executed to produce it.

### Risks
- A large board (580 items here). Mitigation: grouped by state, with collapsed groups.

## Validation (must pass before merge)
1. **Static — app tests and polish gate:** `cd app && npm test`, covering overview sort, failed and missing reports, each mode's run path, a secret step with no field, fixed-exception cards, the outward-Auto confirmation, a contract-only action appearing as Manual, the readiness link in Settings, and untrusted text rendered as text.
2. **Running system — the installed app:** with this repo and one other workspace saved:
   - the overview shows both;
   - Backlog totals match `/loomwright:backlog --json`;
   - one janitor row runs from Cleanup in Ask;
   - `/loomwright:backlog` set to Auto runs;
   - a missing Setup row opens its card.
   Screenshots are in `docs/evidence/lc-3-loomwright-screen.md`.

## Depends on
2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks.md

## Touches
app/src/screens/loomwright
app/src/screens/settings/WorkspacesSection.tsx
app/src/screens/settings/WorkspacesSection.test.tsx
docs/evidence/lc-3-loomwright-screen.md

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/356

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T03:34:16Z
- **Brief:** .supervisor/jobs/done/2026-12-03-lc-3-loomwright-screen.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/356
