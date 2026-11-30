# Domain gap: scheduled work asks, then pauses, when the owner has been away a long time

## Status: proposed

> **Manual gap read, not Loomwright's domain basis.** Written by hand on 2026-12-01 (orca task task_369281ef321e) because `/loomwright:propose --domain` had no product store or fetcher and its fixed catalogue does not fit Studio. Competitor evidence is external/judgment, the weakest input: vendor docs and third-party write-ups overstate, and no Studio user has been observed asking for this. Public pages only; nothing about the owner or the repo was sent anywhere. Propose-only: nothing enqueues this file; promotion is the owner moving it out of `proposed/`.

- **Classification:** TABLE-STAKES for an always-on agent spending real API tokens (judgment)
- **Rough size:** S–M (one owner-set setting, a last-seen clock, one notification, reuse of the existing pause)

## Competitor evidence
- **Grok Bot (xAI docs):** "Grok Bot may ask whether to keep routines running after a long period away and pause them if there is no response." "Review paused routines when you return." — https://docs.grok.com/grok-bot/skills-routines-and-automations

## What Studio does today
- The owner can pause all new work from the menu bar (`POST /pause`, `docs/architecture/pause.md`, phase 5 item 05). Budgets and cap detection bound spend (D24, D28).
- Nothing notices that the owner has been away: schedules keep firing until a budget or the cap stops them. On the API key the owner now runs on, that is real spend (D42, invariant 9).

## Shape (for the owner to decide; not a requirement)
- An owner-set "away after N days" setting, off by default (policy is the owner's, invariant 1). When it is reached, the kernel notifies once, and if there is no answer it uses the existing pause; it never kills a running session.
- "Seen" means an owner action the kernel already records, such as an app request, an approval decision or a chat message.

## Invariant check
- Invariant 1 / D4: a mechanism; the threshold and whether it is on are the owner's.
- Invariant 2 / D11: the kernel decides it; the app being closed is not absence by itself.
- Invariant 3: only the owner unpauses, as today.

## Dismissal token
domain-gap: scheduled-work-pauses-when-the-owner-is-away@TABLE-STAKES

## Depends on
none

## Touches
kernel/src/console/pause.ts
docs/architecture/pause.md

