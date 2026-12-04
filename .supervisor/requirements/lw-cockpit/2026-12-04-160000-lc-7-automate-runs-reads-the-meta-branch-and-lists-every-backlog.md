# lc-7 — Automate runs reads the meta branch and lists every backlog

**As the** owner,
**I want** the Automate runs tab to show every run of a project that keeps its run history on a meta branch, and every backlog plan, including ones never run,
**so that** I can see what is still waiting as well as what has run, in every project, without checking out a branch.

## Why
On 2026-12-04, after lc-6 (#368), the owner opened the tab and saw only some runs. They named three backlogs:
- `auth-switch/_BACKLOG-2026-11-08-133104-…`
- `wright-aware/_BACKLOG-2026-11-21-230600-…`
- `phase-8-28/_BACKLOG-2026-12-04-090000-28l-generic-claim.md`

Two gaps, both checked:
1. **The loomwright-studio workspace shows no runs.**
   - Its checkout (`~/studio-work/loomwright-studio`) is in Loomwright branch mode: its `.gitignore` holds `# loomwright-meta-branch: loomwright-meta`. Its 808 run files live on that branch, not in `.supervisor/automate/`.
   - Copying them into the folder is not an option. Two old lane files there still read `## Status: running` (`automate-2026-10-20-112616-L2`, `automate-2026-11-01-042119-L9`), and `run-state.ts` would read the workspace as live, so single drain would refuse its exclusive actions.
2. **A backlog that never ran has no row.** 28l's plan doc has one open item and no run file, so lc-6 cannot show it. The board already knows each item's state: 28l `open`, every auth-switch and wright-aware item done or abandoned.

## Acceptance criteria
1. Given a checkout whose `.gitignore` names a meta branch (`# loomwright-meta-branch: <name>`, a valid branch name), the tab also lists the run files on that branch:
   - read through git from `refs/remotes/origin/<name>`, else `refs/heads/<name>`;
   - never the working tree, never a fetch, never a checkout;
   - newest first with the checkout's own, each run once (the checkout's file wins over the meta copy of the same run).
   A meta-sourced row says so, with the branch and the short commit it was read at. Reading it never changes what `run-state.ts` reads, so a stale `running` file on the meta branch can't make the workspace live. Such a row says "Running (read from <branch>, not live here)".
2. An item's job brief is read the same way: the checkout's requirement file first, else the meta branch's.
3. The tab has a **Backlogs** section. It shows every `_BACKLOG*.md` plan doc under `.supervisor/requirements/` (checkout and meta branch, each path once), newest first, with:
   - its title and folder;
   - its checklist items, each with the state the workspace's backlog report gives it (Done, Open, Abandoned, …), or "not on the board" when the report has no row for it;
   - the runs that worked on it: a run whose `## Source` names the plan doc, or whose Queue names one of its items, each linking to that run.
   - A plan doc with an open item and no run reads "Never run · N open". A plan doc's own `## Status: done (index document …)` stamp does not change that. (Amended in the build: Loomwright stamps every plan doc so, including 28l's, so the stamp says nothing about its items.)
4. Read only, fail closed, bounded:
   - Every git call is the existing `run-state-checkout.ts` call shape (`git -C <cwd>` with `safe.bareRepository=explicit` and `--no-replace-objects`). The meta reads are batched (one `ls-tree`, one `cat-file --batch`) and cached by blob id, so repeated reads do not re-read unchanged files.
   - A meta branch that can't be read is one note ("Run history on <branch> can't be read"), and the checkout's own runs still show.
   - Every value read is untrusted data, cut to one line. No path outside the checkout's tree is read.
5. The two sections share the tab. Backlogs come first and show only the plan docs with open items until the owner chooses "Show all". The existing Runs list follows. The words stay "backlog", "run", "item" and "job" (the brief only).

## Non-goals
- Starting a run from a plan doc. The Actions area and `/automate` stay the way to run.
- Fixing Loomwright's merged-unstamped matching (a Loomwright change, prompt given).
- Closing the two stale `running` lane files.

## Owner decisions
- (decided 2026-12-04) Build here, as lc-6 was.
- (default) Backlogs first, open-only by default. Change if the owner prefers.

## Priority: MVP
The owner's question was "what is pending", and the tab can't answer it today.

## Validation (must pass before merge)
1. **Static, kernel and app tests:** `cd kernel && npm test` and `cd app && npm test`. These include:
   - a fixture repo with a meta branch holding run files, a sidecar, a stale `running` file and plan docs;
   - mutation checks that a meta `running` row never makes the workspace live, and that the checkout's copy wins.
2. **Running system, the installed app:**
   - The loomwright-studio workspace's tab lists its meta runs, including `automate-2026-12-03-162227` with lc-1..lc-4's PRs.
   - Backlogs shows 28l's plan as "Never run · 1 open", and auth-switch and wright-aware with no open items.
   - The workspace's Running now still reads "Nothing running".

## Depends on
none

## Touches
kernel/src/automate/run-history.ts
kernel/src/loomwright/run-state-checkout.ts
kernel/src/console/loomwright.ts
kernel/test/automate-run-history.test.ts
kernel/test/automate-launch.test.ts
app/src/api/contract.ts
app/src/screens/loomwright/AutomateRunsTab.tsx
app/src/screens/loomwright/AutomateRunsTab.test.tsx
app/src/screens/loomwright/cockpit-api.ts
app/src/screens/loomwright/model.ts
app/src/screens/loomwright/loomwright.css
docs/architecture/loomwright-cockpit.md
docs/ARCHITECTURE.md
docs/evidence/lc-7-automate-runs-meta-and-backlogs.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T14:09:03Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/369
