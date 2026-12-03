# lc-2 — The kernel runs Loomwright reports, actions and readiness checks

**As the** owner,
**I want** the kernel to keep each project's Loomwright reports current, run any Loomwright action in the mode I set for it (Manual, Ask or Auto), and check each project for what Loomwright needs,
**so that** Studio knows the state of every project without spending tokens, and does Loomwright work for me only as far as I've allowed.

## Why
On this repo on 2026-12-03, `backlog --json --offline` took 12 s (580 items: 351 follow-up drafts, 15 unknown, 2 stale runs) and `janitor-report.sh --json` took 73 s (29 rows, 10 actionable). Studio shows neither. Studio starts only `/automate`, `/review-pr` and `--merge-parked` (D44/D45), and nothing tells the owner what a project is missing for Loomwright. The 28a walk stopped on an install problem that a readiness check would have named up front.

## Acceptance criteria
**Reports (Part 1)**
- [ ] **First, a host-mode probe:** each pinned report, and each 18.3.0 `setup-*.sh status`, runs on a real saved workspace with and without the host switch env. The run records the output shape, the time taken, and `git status --porcelain` before and after. A report that writes to the checkout is marked `host_mode_safe: false` and never run, and the evidence page names it for the owner's Loomwright side.
- [ ] The refresh route starts the named reports asynchronously, at most one run per workspace and report; a second refresh joins the running one. Each run executes the resolved script by exact install path (D53), with:
  - cwd the workspace, and the contract's host switch env;
  - a timeout of `typical_seconds` × 3, clamped between 60 s and 10 min;
  - a bounded stdout, written atomically to `<dataDir>/loomwright-reports/<workspace>/<report>.json`.
- [ ] A run that exits non-zero, times out, prints non-JSON or answers a top-level `error` is recorded with a one-line reason. The last good result is kept and shown as stale, never replaced by "nothing".
- [ ] Scheduled refresh is off by default. The owner sets an interval per workspace (whole minutes, at least 5). The kernel ships no default (invariant 1), and skips while the kill switch is engaged or the workspace is missing.
- [ ] The overview route returns, per workspace, each report's status and age and the evaluated signals. The workspace route returns the cached bodies. Every report value is untrusted data: clipped, and never run, followed or rendered as markup.

**Actions (Part 2)**
- [ ] Every command and declared action in the resolved contract is a cockpit action; Studio adds none. A command the contract drops becomes inert, and its stored mode is kept.
- [ ] The modes route is an owner console route only: no session tool, charter or Wright draft can set a mode.
- [ ] Starting an action (as `owner`, `wright` or `signal`) depends on its mode:
  - **manual:** nothing runs. It returns the plain-words step and any non-secret input it needs, never a kernel id or CLI line for the owner to paste.
  - **ask:** one approval card holds the run, naming the project, action, args, effect class and what it changes, and it starts on `once`.
  - **auto:** it starts with no card.
  An action marked `manual_only`, `never_from_host`, or needing a secret input is always manual. A `signal` start is deduped on the signal id plus the report fingerprint.
- [ ] How each kind runs:
  - A guarded action runs its script by exact path, as `actJanitor` does. Each row's outcome is confirmed by a fresh report read.
  - A command runs as a kernel-launched session (`/loomwright:<command> <args>`) under a frozen policy for its effect class, with `bash` admitted only for declared scripts by exact path. `read`: no write outside the data dir. `local-write`: no push or `gh` write. `outward`: the existing D44/D45 policies.
  - An interactive command's questions are held in Approvals.
- [ ] **Fixed exceptions, in every mode:**
  - no merge except through Loomwright's `--auto-merge` gate (`gh pr merge` stays `merge_blocked`);
  - no force-unlock;
  - no protected kernel file;
  - an `exclusive` action is refused while the workspace's run state reads live or unreadable (single drain).
  Every run is under the budget, the cap, Stop/Kill and the kill switch, is attributed to Wright, is marked `source: cockpit`, and is recorded in `loomwright_action_runs`.

**Readiness (Part 3)**
- [ ] Saving a workspace (18c) starts a readiness check without blocking the save. Each check reports `ok` | `missing` | `partial` | `unknown`, one line of evidence, and its fix (an action, or a plain manual step). The checks are:
  - the Loomwright install resolves for this cwd;
  - the cwd is not D31-protected;
  - a GitHub remote exists and `gh` can read it;
  - the base branch is pinned;
  - the default branch has required checks;
  - each setup module (from the contract, or 18.3.0's `setup-*.sh status`);
  - the reports' first run.
  A check that can't run is `unknown`, never `ok`. The check itself changes nothing in the checkout. It re-runs after any of its fixes ends, and on demand.

## Non-goals
- Any screen (lc-3) or Wright tool (lc-4).
- Installing or enabling Loomwright itself (a manual readiness step).
- User-scope reports beyond what the contract marks `scope: project`.

## Owner decisions
- 2026-12-03: D53, so reports run as kernel subprocesses (PO-ASSUME).
- 2026-12-03: every action has a manual way and an automated one with the owner's permission: Manual / Ask / Auto, per action and per project (owner, in chat).
- 2026-12-03: Auto for every effect class, with the fixed exceptions (PO-ASSUME: "Auto for all classes").
- 2026-12-03: project setup and onboarding belong in the cockpit (owner, in chat).
- 2026-12-03: merge the cockpit set into a few items (owner, in chat).

## Priority: MVP
The engine every cockpit view and Wright tool reads.

### Assumptions
- Attributing owner-started runs to Wright is this item's choice. If Launch Pad finds it conflicts with D24, it raises it as a plan question.
- Required checks are read as `kernel/src/loomwright/required-checks.ts` already reads them.

### Risks
- Large: three parts in one PR. Mitigation: the parts are separate modules, and each has its own tests.
- An Auto signal action could loop. Mitigation: a fingerprint dedupe, so a run starts only on a changed report state.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`. Injected runners cover each report outcome, join-on-refresh, stale results kept, schedule off by default, each mode, each fixed exception, single drain, signal dedupe, no tool setting a mode, and each readiness state.
2. **Running system — this repo:** `docs/evidence/lc-2-cockpit-engine.md` records:
   - the host-mode probe;
   - a refresh whose overview shows janitor's actionable count and backlog's follow-up count, with `git status` unchanged;
   - one janitor row run in Ask (a card, `once`, the row gone on the next read);
   - `/loomwright:backlog` in Auto completing as a kernel session;
   - a fresh clone with no pinned base branch showing that check `missing`, then `ok` after its fix runs.

## Depends on
2026-12-03-170000-lc-1-studio-reads-the-loomwright-cockpit-contract-and-has-its-seams.md

## Touches
kernel/src/loomwright/reports.ts
kernel/src/loomwright/actions.ts
kernel/src/loomwright/action-policy.ts
kernel/src/loomwright/readiness.ts
kernel/src/console/loomwright.ts
kernel/src/console/workspaces.ts
kernel/test/loomwright-reports.test.ts
kernel/test/loomwright-actions.test.ts
kernel/test/loomwright-readiness.test.ts
docs/architecture/loomwright-cockpit.md
docs/evidence/lc-2-cockpit-engine.md

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/353

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T17:00:56Z
- **Brief:** .supervisor/jobs/done/2026-12-03-lc-2-loomwright-cockpit-engine.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/353
