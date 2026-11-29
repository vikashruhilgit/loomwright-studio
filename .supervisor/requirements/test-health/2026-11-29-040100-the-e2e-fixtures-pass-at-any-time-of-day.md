# Every e2e spec that checks the calendar day passes at any time of day

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/329

**As** the owner of Loomwright Studio,
**I want** no e2e spec to depend on the time of day CI runs at,
**so that** an evening `app` check cannot go red the way the schedules timeline did before #323.

## Why

- #323 fixed `app/e2e/schedules.spec.ts`. Its fixture built times as offsets from the real `Date.now()`, and the screen buckets by the local day, so "now + 5 h" fell on the next day after 19:00 UTC. The fix pins a `now` in the fixture and freezes the window's clock at the same instant (`page.clock.setFixedTime`). `e2e/phase-8-exit.spec.ts` already does this (`syncAppClock`), and `e2e/fixtures/tasks.ts` clamps its `stamp` to local midnight instead.
- Other fixtures build times from `Date.now()` offsets, and their specs assert day-dependent text. None of these is proven to fail yet; each is a candidate.
  - `e2e/fixtures/settings.ts:120`: `made(days)` is `now - days * DAY + 1 h`. `settings-workspaces.spec.ts:114,124` assert `/^Today, \d{2}:\d{2}$/`.
  - `e2e/fixtures/budget.ts:242`: audit rows at `now - (i * 11 + 2) min`. `budget.spec.ts:156-176` assert "Today ·", a per-day sum, and `resets (today 17:00|…)`.
  - `e2e/fixtures/memory.ts:120,186,228-235`: `modified: Date.now()`. `memory.spec.ts:245` asserts `/^today \d\d:\d\d$/`.
  - Fixtures not yet read for this: `integrations.ts` (`expires_at` offsets), `sessions.ts:79`, and `team.ts` / `playbooks.ts` ("tokens today").

## Acceptance Criteria

- [ ] AC1. Every e2e fixture under `app/e2e/fixtures/` that makes times from `Date.now()` or relative offsets is listed in the PR. Each one is marked either day-dependent (some assertion in a spec using it depends on which local day or hour a time falls on) or not, with the assertion line that decides it.
- [ ] AC2. Each day-dependent spec is first shown to fail with the window's clock and the fixture pinned at 23:30 UTC (or the instant that crosses its boundary, for example just after midnight for "N minutes ago"). That failing output goes in the PR before the fix.
- [ ] AC3. Each one found is fixed the #323 way. The fixture takes a pinned `now`, and the spec freezes the window clock at the same instant before the screen reads the time. The spec then passes with the pin at 23:30 UTC and at a morning time (for example 10:00 UTC), and runs pinned by default, so CI never reads the real time of day.
- [ ] AC4. A fixture that is not day-dependent is left unchanged and listed as checked. No screen code under `app/src/` changes, except to export a test helper.

## Non-goals
- Changing how any screen formats or buckets times.
- Any kernel change.

## Priority: Medium
**Rationale:** each unpinned day-dependent spec is a latent evening (or after-midnight) red `app` check on unrelated PRs.

## Validation (must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build && npm run e2e`, plus each fixed spec run with `TZ=UTC` at both pinned times.

## Depends on
none

## Touches
app/e2e/fixtures/settings.ts
app/e2e/fixtures/budget.ts
app/e2e/fixtures/memory.ts
app/e2e/settings-workspaces.spec.ts
app/e2e/budget.spec.ts
app/e2e/memory.spec.ts

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T01:41:53Z
- **Brief:** .supervisor/jobs/done/2026-11-29-e2e-fixtures-pass-at-any-time-of-day.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/329
