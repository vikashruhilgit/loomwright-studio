# The Schedules e2e timeline test passes at any time of day

## Status: ready

**As** the owner of Loomwright Studio,
**I want** the app's Schedules end-to-end test to pass whatever time of day CI runs,
**so that** a red `app` check means a real problem, not the clock.

## Why

- `app/e2e/schedules.spec.ts:285`, "AC1: the upcoming timeline shows the once, cron and poll triggers and the pending wake-up …", expects the "Later" list to hold only "Weekly changelog draft" (line 310). It expects every other entry under "Upcoming · Today".
- Its fixture builds times relative to the moment it is made (`at(minutes)` in `app/e2e/fixtures/schedules.ts:140`). "Friday wrap-up" fires at `at(300)`, now + 5 h (line 156), and "Rotate the sandbox token" at `at(180)` (line 157). When the run starts after 19:00 in the runner's local time zone (UTC on GitHub's runners), now + 5 h falls on the next day. "Friday wrap-up" then also lands under "Later", the list holds 2 entries, and the test fails. After 21:00, "Rotate the sandbox token" moves too.
- Seen on 2026-11-28 on PR #322 (23s), which changes no schedules or e2e file: the `app` check passed at 18:41 UTC and failed at 19:15, 19:25 and 19:39 UTC on this one test (`Error: expect(locator).toHaveText(expected) failed … locator resolved to 2 elements`). It fails on any branch between 19:00 and 24:00 UTC.
- The fixture's own header says "The fixture's times are relative to the moment it is made, so 'today 17:00' and 'in 4 minutes' hold whenever the spec runs". That holds for the "in N minutes" values but not for which day bucket an entry falls in.

## Owner decisions

- 2026-11-29 (via the coordinator): fix it with a day-aware expectation, or with fire times that stay within the same day, plus a test that pins the 19:00–24:00 UTC window, for example by freezing the clock.

## Acceptance Criteria

- [ ] AC1. Given the spec runs at any local time of day, then `schedules.spec.ts`'s AC1 test passes. Either every entry the test expects under "Upcoming · Today" fires later today (for example clamped to before the end of the local day), or the test derives each entry's bucket from its fire time, the same way the screen does.
- [ ] AC2. A check pins the late-evening case. Run the timeline test (or a focused copy) with the clock frozen at a time between 19:00 and 24:00 in the runner's time zone (for example 23:30), plus one in the morning, and assert the "Upcoming · Today" and "Later" lists hold what the fixture's times imply. Without the fix, the late-evening case fails.
- [ ] AC3. The other specs that use `app/e2e/fixtures/schedules.ts` (and any other fixture that buckets by day with `Date.now()` offsets, if found) are checked for the same day-boundary assumption, and any found are fixed the same way or listed in the PR as checked.
- [ ] AC4. The screen's behaviour is unchanged. This is a test and fixture fix only, and `app/src/screens/schedules/` changes only if a test helper must be exported.

## Non-goals
- Changing how the Schedules screen buckets entries.
- Any kernel change.

## Priority: Medium
**Rationale:** every PR whose CI runs in the evening shows a red `app` check for this unrelated reason, so a real failure there can be missed.

## Validation (must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build && npm run e2e`, with AC2's frozen-clock case included.

## Depends on
none

## Touches
app/e2e/schedules.spec.ts
app/e2e/fixtures/schedules.ts

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-28T20:25:31Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/323
