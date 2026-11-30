# Away pause and save-as-skill — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-12-01 (orca task `task_681071e73617`): Tony, on the owner's behalf, picked two of the manual gap-read drafts and set binding product rules for each (recorded as each item's "Owner decision" section, and as D51 / D52 in their PRs). The other two drafts (`domain--export-and-import-a-playbook-as-a-file.md`, `domain--teach-a-task-by-demonstration.md`) stay proposed.

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | domain 2026-12-01-100000 — scheduled work asks, then pauses, when the owner is away | none |
| 2 | domain 2026-12-01-110000 — an agent proposes a skill the owner approves | none (ordered second by Tony) |

## Run
`/loomwright:automate --backlog .supervisor/requirements/domain-2026-12-01/_BACKLOG-2026-12-01-120000-away-pause-and-save-as-skill.md --limit 2`, safe mode: no `--auto-merge`, no `--parallel`. Each PR parks `awaiting_merge`; Tony merges. Both items owe a live check on the owner's install (stamp done_with_escalation at the park).

## Checklist
- [ ] .supervisor/requirements/domain-2026-12-01/2026-12-01-100000-scheduled-work-asks-then-pauses-when-the-owner-is-away.md
- [ ] .supervisor/requirements/domain-2026-12-01/2026-12-01-110000-an-agent-proposes-a-skill-the-owner-approves.md
