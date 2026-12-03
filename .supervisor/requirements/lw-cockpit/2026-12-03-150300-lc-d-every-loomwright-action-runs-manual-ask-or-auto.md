# lc-d — Every Loomwright action runs Manual, Ask or Auto, as I set it

**As the** owner,
**I want** to set, per action and per project, whether a Loomwright action is manual, asks me each time, or runs on its own with my standing permission, and to start any of them from Studio,
**so that** I can hand routine Loomwright work to Studio as far as I trust it, and nothing runs without a permission I gave.

## Why
Today Studio starts only `/loomwright:automate`, `/loomwright:review-pr` and `--merge-parked` (D44/D45), each from a playbook. The owner wants every Loomwright command and guarded action reachable, with a manual path and an automated one that runs on the owner's permission.

## Acceptance criteria
- [ ] **The catalogue:** every command and declared action in the resolved cockpit contract (lc-a) is a cockpit action with its effect class, `exclusive` and `interactive` flags. Studio adds none of its own. A command the contract no longer lists is gone from the catalogue, and its stored mode is kept but inert.
- [ ] `PUT /loomwright/workspaces/:id/modes` sets `manual` | `ask` | `auto` for one action. It is an owner console route only: no session tool, no charter and no Wright draft can write a mode.
- [ ] `POST /loomwright/workspaces/:id/actions` starts an action with args, as `owner`, `wright` or `signal`, and behaves by the action's mode:
  - **manual:** nothing runs. The answer is the plain-words step, what it changes, and (for a step that needs an owner value) which value is needed and where. Studio never asks the owner to paste a kernel id, tool name or CLI line (the "owner never handles kernel internals" rule).
  - **ask:** one approval card holds the run, naming the action, the project, the args, the effect class and what it changes. It starts only on the owner's `once`.
  - **auto:** it starts with no card. A `signal`-started run is deduped on the signal id plus the report result's fingerprint, so one report state starts it at most once.
  The mode that applied is recorded on the `loomwright_action_runs` row.
- [ ] **How it runs:**
  - A declared guarded action runs its script by exact install path (D53), as `actJanitor` does. Its per-row outcome is read from its output and confirmed by a fresh report read.
  - A command runs as a kernel-launched session (the D44/D45 path) with prompt `/loomwright:<command> <args>` and a frozen run policy by effect class. `bash` is admitted only for the install's declared scripts by exact path, never a prefix. `read`: no Write or Edit outside the Studio data dir. `local-write`: no push and no `gh` write. `outward`: the existing automate/review-pr policies.
  - An `interactive` command's questions are held in Approvals (as D44's `AskUserQuestion`).
- [ ] **Fixed exceptions, whatever the mode:**
  - no merge except through Loomwright's own `--auto-merge` gate (`gh pr merge` stays `merge_blocked`);
  - no `--force-unlock` or janitor `force-unlock`;
  - no write to protected kernel files;
  - an `exclusive` action refused while the workspace's Loomwright run state reads live or unreadable (single drain, invariant 4).
  A refused start is recorded with its reason, and no session starts.
- [ ] Every started run is under the budget, the cap, Stop and Kill, and the kill switch. It is attributed to the agent that started it (Wright for `owner`, `wright` and `signal` starts) and marked `source: cockpit`.
- [ ] `GET /loomwright/actions/:runId` returns the run's status, outcome line, session id and approval id.

## Non-goals
- The screen for it (lc-f).
- Secret-valued setup inputs: a step whose contract says `input_is_secret` is always manual, and Studio says where to set it but never takes the value.

## Owner decisions
- 2026-12-03: a manual path and an automated one that runs with the owner's permission, for all actions (owner, in chat).
- 2026-12-03: Auto is allowed for every effect class, outward included, with the fixed exceptions above (PO-ASSUME: "Auto for all classes").

## Priority: MVP
Without it the cockpit can show work but not do any.

### Assumptions
- Attribution to Wright for owner-started runs is this story's choice. If Launch Pad finds it conflicts with the budget design (D24), it raises that as a plan question and doesn't pick silently.
- `auto` for an outward action uses the same frozen run policies D44/D45 already use. This story adds no new outward permission.

### Risks
- An `auto` signal action loops: for example, it acts, the report still shows the signal, and it acts again. Mitigation: the fingerprint dedupe means a run starts only on a changed report state.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`, covering each mode, each fixed exception refused, single-drain refusal, signal dedupe, a removed command made inert, and that no session tool can write a mode.
2. **Running system — a real workspace:** on this repo, janitor-act on one actionable row in `ask` mode shows a card, runs on `once`, and the row is gone on the next janitor read. One `read` command (for example `/loomwright:backlog`) in `auto` runs as a kernel session and ends `completed`. Evidence in `docs/evidence/lc-d-cockpit-actions.md`.

## Depends on
2026-12-03-150100-lc-b-cockpit-seams-store-routes-and-an-empty-loomwright-screen.md

## Touches
kernel/src/loomwright/actions.ts
kernel/src/loomwright/action-policy.ts
kernel/src/console/loomwright-actions.ts
kernel/test/loomwright-actions.test.ts
docs/architecture/loomwright-cockpit-actions.md
docs/evidence/lc-d-cockpit-actions.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-2 of the lw-cockpit set)
