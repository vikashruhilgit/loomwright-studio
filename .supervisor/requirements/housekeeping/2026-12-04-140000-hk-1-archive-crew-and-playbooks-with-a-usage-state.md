# hk-1 — Archive crew members and playbooks, and see which ones are in use

**As the** owner,
**I want** to archive a crew member or a playbook I no longer need, and to see at a glance which ones are in use,
**so that** my sidebar and lists show only what I work with, without losing any history and without deleting anything by hand.

## Why
On 2026-12-04 the owner's Studio held 16 crew members and 22 playbooks, most of them test leftovers from phases 3 to 8. The kernel can only switch them off (`POST /agents/:id/off`, `kernel/src/agents/roster.ts`; `POST /playbooks/:id/off`, `kernel/src/playbooks/drafts.ts`), so every one of them stays in the sidebar, the Team list, the playbook list and Wright's view of the Studio. Deleting rows by hand in `studio.db` is ruled out: a crew member lives in three places (D34), and sessions, approvals, playbook runs and playbook versions reference both kinds. Nothing tells the owner which crew members or playbooks are still used.

## Acceptance criteria
1. **Archive is a flag, never a delete.** A new migration adds a nullable `archived_at` to `agents` and to `playbooks`. Archiving sets it; restoring clears it. No row, version, session, approval, run, event, settings file or memory file is removed or rewritten by either.
2. **Owner routes and verbs.** `POST /agents/:id/archive`, `POST /agents/:id/restore`, `POST /playbooks/:id/archive`, `POST /playbooks/:id/restore`, with `studio agents archive|restore <id>` and `studio playbooks archive|restore <id>`, each calling only its route. Each archive or restore appends one audit event. No agent tool archives or restores.
3. **An archived crew member or playbook never runs.** Archiving a crew member also turns it off, and archiving a playbook also turns it off as the owner's off. While archived, `on`/enable (the held enable card included), run-now, triggers, dry runs, delegation and chat to it are all refused. Restoring brings it back switched off, never on.
4. **Archiving is refused with a reason naming what uses it**, and nothing is written:
   - Wright (`reserved`);
   - a crew member that an enabled playbook belongs to, naming the playbook(s);
   - a crew member or playbook with a live session or run, naming it.
5. **Out of the default lists, history kept.** `GET /agents`, `GET /playbooks` (with or without `all=1`), the CLI lists, the app's sidebar, the Team list, the playbook list and Wright's view of the Studio leave archived ones out. `?archived=1` (CLI `--archived`) includes them. `GET /agents/:id` and `GET /playbooks/:ref` still answer for an archived one, so its sessions, approvals, versions and memory files stay readable.
6. **Usage state.** Every crew member and playbook in the API (`GET /agents`, `GET /playbooks`), the CLI lists and the app carries `usage: {state, last_used_at}`. `state` is one of: `in_use` (on, used within the window), `idle` (on, nothing within the window), `unused` (never used), `stale` (off, nothing within the window), `off` (off, used within the window) or `archived`. "Used" is a session for a crew member and a playbook run that was not skipped for a playbook. Wright is always on.
7. **The window is the owner's setting.** `GET /usage-window` / `PUT /usage-window {days}` and `studio usage-window [set <days>]` store it in `config/usage.json` (an inspectable file under the protected `config/`). Until the owner sets it, the kernel uses 14 days and says so (`set_by: "default"`); once set, `set_by: "owner"`. The state is display only: the kernel never archives, turns off or skips anything because of it.
8. **The app.** The crew inspector and the playbook view have Archive and Restore, with the refusal's reason shown in place. Team and Playbooks have a "Show archived" toggle. Each crew member and playbook shows its usage state and last-used time. It follows `docs/DESIGN.md` and the existing components.

## Non-goals
- Deleting anything. Archive is the only removal from view.
- Archiving Wright, triggers, sessions, tasks or workspaces.
- Automatic archiving, or any behaviour driven by the usage state.

## Owner decisions
- (open, proposed as D55 in the PR) Archive as a reversible owner-only flag on crew members and playbooks, its refusals, and a kernel-shown default window of 14 days until the owner sets one. The default exists because a state needs a window to be computed; it changes only what is shown, never what runs.

## Priority: MVP
The owner's sidebar is mostly leftovers, and the next live walks need a clean roster.

## Validation (must pass before merge)
1. **Static:** `cd kernel && npm ci && npm test` and `cd app && npm test`. Mutation checks: removing the archived refusal on `on`/enable, or the archived filter on the lists, fails a test.
2. **Running system (after merge, with the owner's go-ahead):** reinstall the kernel, list the state, archive the 14 leftover crew members and playbooks #1 to #20, and check the app shows only Wright and `p8-26-1` in the crew list, with usage states.

## Depends on
none

## Touches
kernel/src/store/migrations/
kernel/src/agents/
kernel/src/playbooks/
kernel/src/brain/studio-view.ts
kernel/src/console/
kernel/test/
app/src/api/contract.ts
app/src/screens/team/
app/src/screens/playbooks/
app/src/shell/
docs/architecture/
docs/DECISIONS.md

## Status: pending
