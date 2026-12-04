# 28l, Studio on Loomwright's generic PR claim — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
The phase 8 walk parked `claim_unreadable` on studio-sandbox PR #59: Loomwright 18.x never counts a marker from Studio's GitHub App. Loomwright's set `generic-claim-budget` makes the claim generic, and 28l makes Studio use it per playbook and drops its references to one outside tool.

## Owner decisions
none recorded

## Order
| Item | Delivers | Depends on | Can run in parallel with |
|---|---|---|---|
| 28l | A per-playbook claim setting, Studio's App trusted as holder, run policies on the core claim path, no outside-tool names, conformance on the new release | Loomwright's generic-claim release installed | none |

## Run
/automate --backlog .supervisor/requirements/phase-8-28/_BACKLOG-2026-12-04-090000-28l-generic-claim.md
Safe mode. Start only once the Loomwright release with the generic claim is merged and installed: the conformance refresh needs it.

## Considered and not queued
- Answering Loomwright's usage budget from Studio's own token limits: a later item.
- An on-park hook from Studio: not needed; Studio has no merge bot.

## Revisit when
Loomwright's claim spec changes past v1, or Studio gets a merge actor of its own.

## Checklist
- [ ] .supervisor/requirements/phase-8-28/2026-12-04-090000-28l-studio-uses-loomwrights-generic-claim.md
