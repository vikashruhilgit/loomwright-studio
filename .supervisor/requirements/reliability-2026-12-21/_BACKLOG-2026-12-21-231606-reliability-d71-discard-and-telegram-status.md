# Reliability: D71 discard no-loss check and Telegram channel status — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
A 2026-12-21 audit of the archived Studio backlog against origin/main (#563) left two reliability gaps with code still to write: D71's no-loss check is not built for Discard attempt (OPEN_QUESTIONS line 347), and nothing calls `setChannelStatus`, so a revoked Telegram token may leave the channel `connected` (line 360, KNOWN GAP). The other two reliability items the owner picked, D112 (#494) and D122 (#505), are already merged and wait only on the owner's live checks after install, so they get no story.

## Owner decisions
none recorded

## Order
| Item | Delivers | Depends on | Can run in parallel with |
|---|---|---|---|
| d71a | Discard attempt refuses when uncommitted files or local-only commits would be lost; checked twice, fail closed; D170 recorded | none | none |
| d77b | Probe; if the row stays `connected`, poll state writes `disconnected` / `unreachable`, one notice per episode | none | none |

## Run
/automate --backlog .supervisor/requirements/reliability-2026-12-21/_BACKLOG-2026-12-21-231606-reliability-d71-discard-and-telegram-status.md
`plan-waves --explain`: two waves of one — both edit `docs/OPEN_QUESTIONS.md`. No `--auto-merge`. d71a narrows D71 for Discard attempt and records D170 in DECISIONS.md.

## Considered and not queued
- D112 menu-bar freeze and D122 kernel run-file reads: merged (#494, #505); only the owner's post-install live checks remain (OPEN_QUESTIONS lines 395–402).
- Telegram pairing QR code: cosmetic, needs a renderer dependency and a D9 mockup.
- Janitor rows' no-loss check: belongs to Loomwright's janitor `act` (proposal §2).
- Phase 9, AI providers, triage of proposed/ HIGH findings: not chosen this session.

## Revisit when
d77b's probe shows the row is already kept current, or the owner's D112/D122 live checks fail (then they need stories).

## Checklist
- [ ] .supervisor/requirements/reliability-2026-12-21/2026-12-21-231604-d71a-discard-attempt-refuses-when-it-would-lose-work-the-owner-cannot-see.md
- [ ] .supervisor/requirements/reliability-2026-12-21/2026-12-21-231605-d77b-a-telegram-channel-whose-token-is-revoked-or-unreachable-says-so-and-stops-receiving-sends.md
