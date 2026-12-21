# D77b: A Telegram channel whose token is revoked or that can't be reached says so, and stops receiving sends (probe first)

## Status: pending

**As the** owner who answers Studio's decision cards from Telegram,
**I want** to know whether a revoked bot token or an unreachable Telegram leaves the channel looking `connected`, and if it does, for the channel row to say `disconnected` or `unreachable` and for Studio to tell me once,
**so that** a decision card is never "sent" to a phone that can't receive it while I think it went out.

## Acceptance Criteria

**Probe (first, decides the rest):**
- [ ] Given a kernel test that drives the Telegram adapter's poll to `unauthorized` (revoked token) and, separately, to `unreachable`, when the test reads the channel row from the store and asks `liveChannels` who gets a send, then the PR records what the row says and whether the channel still gets sends — pinned by the test.

**Only if the probe shows the row staying `connected`:**
- [ ] Given the poll reaches `unauthorized`, then the channel row is set `disconnected`, and `liveChannels` no longer sends to it (the existing skip).
- [ ] Given the poll reaches `unreachable`, then the row is set `unreachable` and the poll keeps retrying with capped backoff (gateway proposal §Failure).
- [ ] Given the poll succeeds again after `unreachable`, then the row returns to `connected`.
- [ ] Given a channel becomes `disconnected` or `unreachable`, then Studio records one in-app notification per episode (not one per poll), through the existing notification recorder.
- [ ] Given a card queued while the channel is not `connected`, then it is still answerable in the app (unchanged).

**If the probe shows the row is already kept current:**
- [ ] The PR adds only the regression test and corrects the KNOWN GAP line in OPEN_QUESTIONS.

## Non-goals
- A QR code for pairing (cosmetic; needs a renderer dependency and a D9 mockup — a separate story).
- Slack or other gateway channels.
- Changing the Integrations pane (it already shows the poll state).

## Owner decisions
- 2026-12-21 (/product-owner session): the gap was read from code, not seen — write it as a probe; the status-write ACs apply only to what the probe shows. QR code left out.

## Priority: MVP
**Rationale:** OPEN_QUESTIONS line 360 marks it a KNOWN GAP; the gateway is how cards reach the owner away from the Mac (D51 away-pause relies on it).

## Assumptions
- Defect evidence: read, unverified — on origin/main nothing calls `setChannelStatus` (`kernel/src/gateway/ledger.ts`); the poll state lives only in `TelegramAdapter.state`; the live run `docs/evidence/gateway-telegram-live-2026-12-13.md` never revoked a token.
- The row states and the notify-once rule are already decided in `docs/proposals/2026-12-12-messaging-gateway.md` §Failure (D77), so no new D-number is needed.

## Dependencies
- Depends on: none
- Blocks: none

## Risks
- A transient network blip could flap the row; the notify-once-per-episode rule and capped backoff limit the noise.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm test` passes, including the probe test in `kernel/test/gateway-telegram.test.ts` and send-skip cases in `kernel/test/gateway.test.ts`; `npm run typecheck` passes.
2. **Running system — a real revoke:** on the installed app with a paired bot, revoking the token in BotFather makes Integrations show the channel disconnected, raises one notification, and no new message reaches the phone.

## Depends on
none

## Touches
kernel/src/gateway/telegram/adapter.ts
kernel/src/gateway/ledger.ts
kernel/src/gateway/gateway.ts
kernel/src/gateway/index.ts
kernel/test/gateway-telegram.test.ts
kernel/test/gateway.test.ts
docs/OPEN_QUESTIONS.md
