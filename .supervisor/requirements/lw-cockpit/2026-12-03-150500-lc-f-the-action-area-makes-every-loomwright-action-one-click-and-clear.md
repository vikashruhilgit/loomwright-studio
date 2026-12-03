# lc-f — The action area makes every Loomwright action one click and clear

**As the** owner,
**I want** an action area where each Loomwright action is a card that says in plain words what it does, what it will change, and how it is set to run, and that I can start or switch between Manual, Ask and Auto,
**so that** using Loomwright is easy to reach and easy to understand, and I never need to know its commands or flags.

## Why
2026-12-03, the owner: "there should be an action area that drives the UI. It should be good, easy to access and understandable. There should be a manual setup step and an automated one with user permission, for all."

## Acceptance criteria
- [ ] **Placement:** the Actions area (lc-b's `ActionArea.tsx`) on each project page. Every `actionLink` deep link (`?action=<name>`) opens it with that action focused and its args filled in.
- [ ] **The card:** each action card shows the action's name and plain description (from the contract), its effect class as a labelled badge (Reads only / Changes this checkout / Pushes or opens PRs), what it will change for these args, its mode, its last run (time, outcome line, a link to the session), and why it is unavailable when it is (a fixed exception, or single drain with the live run named).
- [ ] **Modes:** a Manual / Ask / Auto control per card. Switching to Auto for an outward action asks for one confirmation naming what it will be allowed to do on its own. The control writes through the owner's mode route (lc-d) only.
- [ ] **Starting:** a "Run" button starts the action.
  - Manual shows the plain-words steps, and a field for a non-secret value the step needs. A secret value step says where to set it and offers no field.
  - Ask goes to the approval card, and the card links back.
  - Auto starts at once.
  Each start shows its progress, then the outcome, without leaving the screen.
- [ ] **Row actions:** in Cleanup, each janitor row whose action is declared shows a "Run" for that row alone, through the same path. Rows Loomwright marks `none`, and every fixed exception, show the reason instead of a button.
- [ ] **Reach:** palette commands "Run Loomwright action…" (search by name) and "Set Loomwright action mode…". Every control is keyboard reachable, and the area meets the phase 7 polish gate.
- [ ] The cards are built from the resolved catalogue alone: a new action in a newer Loomwright appears with no Studio change, set to Manual.

## Non-goals
- New kernel behaviour: every start and mode change uses lc-d's routes.

## Owner decisions
- 2026-12-03: an action area that drives the UI, easy to access and understand, with a manual setup step and an automated one with the user's permission, for all actions (owner, in chat).
- 2026-12-03: Auto is allowed for every effect class (PO-ASSUME: "Auto for all classes").

## Priority: MVP
This is how the owner uses Loomwright from Studio.

### Assumptions
- "What it will change" is built from the effect class, the args and, for a janitor row, its `what` and `action` fields. No dry run is executed to produce it.

### Risks
- Auto on outward actions is a larger trust step. Mitigation: the one-time confirmation names what becomes automatic, and the mode is shown on every card.

## Validation (must pass before merge)
1. **Static — app tests and polish gate:** `cd app && npm test`, covering each mode's start path, the secret step offering no field, fixed-exception cards without a button, the outward-Auto confirmation, and a contract-only new action appearing as Manual.
2. **Running system — the installed app:** on this repo, the owner runs one janitor row from Cleanup in Ask mode and approves it, and switches `/loomwright:backlog` to Auto and runs it. Both outcomes are shown on their cards. Screenshots are in `docs/evidence/lc-f-action-area.md`.

## Depends on
2026-12-03-150300-lc-d-every-loomwright-action-runs-manual-ask-or-auto.md
2026-12-03-150400-lc-e-the-loomwright-screen-shows-every-project-at-a-glance.md

## Touches
app/src/screens/loomwright/ActionArea.tsx
app/src/screens/loomwright/ActionCard.tsx
app/src/screens/loomwright/ActionArea.test.tsx
app/src/screens/loomwright/CleanupTab.tsx
app/src/screens/loomwright/commands.ts
app/src/screens/loomwright/loomwright.css
docs/evidence/lc-f-action-area.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-3 of the lw-cockpit set)
