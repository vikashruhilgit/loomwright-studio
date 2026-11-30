# Supervisor Job: The workspaces section unit test passes across local midnight

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/test-health/2026-12-01-010000-the-workspaces-section-unit-test-passes-across-midnight.md
- **Base commit:** 767f7a3e6e9547b9bec03ef3818d2b4f39b3af1e

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | vitest 5 + @testing-library/react in jsdom; `vi.useFakeTimers` / `vi.setSystemTime` are built in |
| 2 | Dependency Availability | GO | Nothing new. Prior art in the same app: `app/src/screens/schedules/SchedulesScreen.test.tsx:386` (`vi.useFakeTimers({ toFake: ["Date"] })` + `vi.setSystemTime(new Date(2026, 9, 22, 9, 30, 0))`, with `findBy*`/`waitFor` still on real timers) |
| 3 | Architecture Fit | GO | The component already takes its clock from one place: `const now = new Date();` (`WorkspacesSection.tsx:342`) passed to `lastUsedLabel(iso, now)` (`:93`). A faked `Date` reaches both the fixture (`minutesAgo`, `:27`) and the render, so no product change is needed (AC3) |
| 4 | Scope vs Supervisor Capability | GO | 1 test file modified + 1 evidence file created, est. ~60 changed lines; single worker |
| 5 | Hard Blockers | CAUTION | None in code. The evidence file `docs/evidence/workspaces-section-midnight.md` (AC2's before/after, which must live in the diff, not only the PR body) is outside the requirement's `## Touches`: asked once at Phase 6 (`LP-SCOPE`) |

**Overall Verdict:** CAUTION

## Task
**Goal:** `app/src/screens/settings/WorkspacesSection.test.tsx` reads one pinned instant for both its fixtures and the rendered "Last used" label, so it passes at any time of day, including across local midnight.

**Problem Statement:**
The test's fixture helper `const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();` (`:27`) reads the real wall clock, and so does the component's render (`const now = new Date();`, `WorkspacesSection.tsx:342`). The assertions `expect(cell(1, IDS.used)).toMatch(/^Today, \d{2}:\d{2}$/);` (`:185`) and `expect(cell(100, IDS.used)).toMatch(/^Today, /);` (`:348`) expect "Today". A fixture built just before local midnight and rendered just after (or a `minutesAgo(1)` row built in the first minute of a day) reads `D Mon`, so the test fails depending on the time of day. Found as PR #338's dismissed pre-existing finding (Key eb4893be). Same class as #323 (schedules e2e) and #329 (settings-workspaces e2e), which pinned the clock.

**Success looks like:** the whole file runs with `Date` faked to one pinned instant (only `Date`: the real `setTimeout`/`setInterval` that `waitFor`/`findBy*` use keep running, as `SchedulesScreen.test.tsx` does); the "Today" rows are built at offsets that are today at every pinned instant used; boundary cases prove the list reads "Today" at 23:59:30, 00:00:30 and 12:00 local; and a committed evidence file shows the red reproduction on base and the green runs after.

## Acceptance Criteria
- [ ] AC1. Given `WorkspacesSection.test.tsx`, when any test in it runs, then `Date` is faked (`vi.useFakeTimers({ toFake: ["Date"] })` in a file-level `beforeEach`, `vi.useRealTimers()` in `afterEach`) and set with `vi.setSystemTime` to one pinned LOCAL instant (built with `new Date(y, m, d, h, min, s)`, so it is that hour in any timezone) that both `minutesAgo`/the fake kernel's `new Date()` and the component's render read; and no assertion in the file depends on the real wall clock (`grep -n "Date.now\|new Date()" app/src/screens/settings/WorkspacesSection.test.tsx` shows only reads that go through the faked `Date`).
- [ ] AC2. Given the fix, when the list test's "Today" row is rendered with the system time pinned at 23:59:30, at 00:00:30 and at 12:00:00 local (an `it.each` / `describe.each` over those three instants in the file, each calling `vi.setSystemTime` before the kernel fixture is built), then the row reads `/^Today, \d{2}:\d{2}$/` at each instant — the "Today" row's last-used time is built at an offset that is on the pinned instant's local day at all three (for example `minutesAgo(0)`, not `minutesAgo(1)` at 00:00:30). And a committed evidence file `docs/evidence/workspaces-section-midnight.md` contains (a) the red reproduction on base `767f7a3e`: the command and the failing assertion output of a temporary, never-committed harness that builds the fixture at 23:59:30 and renders at 00:00:30 (`vi.setSystemTime` between `createKernel` and `mountListed`), with the base test reading `D Mon` where `:185` expects `Today`; (b) the command and passing output of `cd app && npx vitest run src/screens/settings/WorkspacesSection.test.tsx` after the fix, naming the three boundary cases; and the PR body links to it.
- [ ] AC3. Given the change, when the diff is read, then the `lastUsedLabel` cases at `:150`–`:154` keep their explicit dates (`const now = new Date(2026, 10, 11, 15, 0);` and the three `expect(lastUsedLabel(...` lines unchanged), and no product file changes (`git diff --name-only 767f7a3e` lists only `app/src/screens/settings/WorkspacesSection.test.tsx` and `docs/evidence/workspaces-section-midnight.md`).
- [ ] AC4. Given the change, when `cd app && npm run typecheck` and `cd app && npm test` run, then both pass (full app unit suite).
- [ ] AC5. Finding 1 (Key eb4893be): given base `767f7a3e`, when the AC2(a) reproduction runs, then it is recorded in `docs/evidence/workspaces-section-midnight.md` whether the finding still reproduces on `main`; if it does, AC1–AC2 fix it; if it does not, the evidence file says "not reproducible" with what was checked (command, pinned instants, output).

## Scope widening
- docs/evidence/workspaces-section-midnight.md

## Touched-file invariants

> Grounded at base `767f7a3e6e9547b9bec03ef3818d2b4f39b3af1e`. The worker re-checks these before hand-back.

- **`app/src/screens/settings/WorkspacesSection.test.tsx`** — keep: the file-level `afterEach(() => {` / `cleanup();` (the new `vi.useRealTimers()` goes beside it, never replacing it); keep the pure-reader case `const now = new Date(2026, 10, 11, 15, 0);` and its three `expect(lastUsedLabel(` lines exactly (AC3); keep the explicit other-day row `new Date(2026, 9, 2, 10, 0).toISOString()` with `expect(cell(2, IDS.used)).toBe("2 Oct");` (the pinned instant must not fall on 2 Oct); fake only `Date` (`toFake: ["Date"]`), never the timers — `mountListed` waits with `await waitFor(() => expect(screen.queryByTestId(IDS.loading)).toBeNull());` and the remove/Undo tests use `findByTestId`/`waitFor`, which need real `setTimeout`/`setInterval` (prior art: `SchedulesScreen.test.tsx` comment "Only `Date` is faked; the real timers that `waitFor` and `sleep` use keep running."); reuse: the fake kernel's `const now = new Date().toISOString();` in `createKernel` (`:59`) — under the faked `Date` it is the pinned instant, so the Undo row (`cell(100, IDS.used)`, `:348`) is "Today" with no edit; mirror: the import line `import { afterEach, describe, expect, it } from "vitest";` gains `beforeEach` and `vi`; pinned by: this file itself (no other file imports from it).

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `WorkspacesSection.test.tsx` — the list reads "Today" at 00:00:30 (boundary case) | change the "Today" row's fixture offset back to `minutesAgo(1)` in the boundary test (fixture lands on the previous day; the case must go red reading `D Mon`) |
| `WorkspacesSection.test.tsx` — fixture and render read one clock (all three boundary cases) | replace `Date.now()` in `minutesAgo` with `performance.timeOrigin + performance.now()` (a real-clock read the fake `Date` does not cover; with a pinned date other than the run date, every boundary case goes red) |
| `WorkspacesSection.test.tsx` — the file-level pin is in force for every test | delete the file-level `vi.setSystemTime(<pinned>)` line in `beforeEach` (the `minutesAgo(id)` rows then read the real date while the boundary cases' explicit expectations still assume the pin; the AC1 list test with its pinned-day expectation must go red — the worker makes the list test assert a pinned-day-specific value, e.g. `"Today, 12:00"` at the midday pin, so this mutation is caught) |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Pin the WorkspacesSection test clock; boundary cases; red/green evidence | all | 1 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| test clock | `app/src/screens/settings/WorkspacesSection.test.tsx` (474 — the only file whose clock is unpinned; the file-level `beforeEach`/`afterEach` and the boundary `it.each` belong in it, under `describe("the list (AC1)"`) | — | HIGH |
| evidence | — | `docs/evidence/workspaces-section-midnight.md` (AC2/AC5 red and green runs; Markdown, never `*.log`) | HIGH |

Module layout: the test file is 474 lines at base and grows by ~30; one home (the file under test's own test file), no new module, no helper copied by siblings.

> **Validator-owned surfaces:** `bash scripts/check-docs.sh` (exit 0 at base) scans relative links in `docs/`; the evidence file must keep any relative links valid.

### Blast-Radius / Impact Prediction

| Touched Subsystem | Depends On (`DEPENDS_ON`) | Depended-on-by — derived dependents (`DEPENDED_ON_BY`) | Source Contract | Incident History |
|-------------------|---------------------------|-------------------------------------------------------|-----------------|------------------|
| `app/src/screens/settings/WorkspacesSection.test.tsx` | `app/src/screens/settings/WorkspacesSection.tsx`, `app/src/store/fake-bridge.ts` | — (test file) | — | #323, #329 (same class, e2e) |

**Predicted ripple beyond directly-touched files:** none. `fake-bridge.ts` stamps `Date.now()` on recorded requests/connection calls (`:113`, `:117`, `:124`); under the faked `Date` they all equal the pinned instant, and no assertion in this file reads `.at`.

## Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "app/src/screens/settings/WorkspacesSection.test.tsx"}
  - {kind: "file", path: "docs/evidence/workspaces-section-midnight.md"}
requires: []
lanes:
  - "app/src/screens/settings/WorkspacesSection.test.tsx"
  - "docs/evidence/workspaces-section-midnight.md"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `app/src/screens/settings/WorkspacesSection.test.tsx:27` | yes | HOLDS | `const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();` | base 767f7a3e |
| `app/src/screens/settings/WorkspacesSection.test.tsx:185` | yes | HOLDS | `expect(cell(1, IDS.used)).toMatch(/^Today, \d{2}:\d{2}$/);` | base 767f7a3e |
| `app/src/screens/settings/WorkspacesSection.test.tsx:348` | yes | HOLDS | `expect(cell(100, IDS.used)).toMatch(/^Today, /);` | base 767f7a3e |
| `app/src/screens/settings/WorkspacesSection.test.tsx:150` | yes | HOLDS | `it("last used reads 'Today, HH:MM' today and 'D Mon' on another day; a time that does not parse as it came", () => {` | base 767f7a3e |

## House Rules

No applicable rules (`read-rules.sh --with-ids` returned none for the two lanes; the one `testing` rule applies to `app/e2e/*` only).

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the evidence file `docs/evidence/workspaces-section-midnight.md` is outside the requirement's `## Touches` | LOW | Asked once at Phase 6 (`LP-SCOPE`); a new file no other item edits, required by the evidence rule for AC2 |
| Faking all timers (the default `vi.useFakeTimers()`) would hang `waitFor`/`findBy*` in `mountListed` and the remove/Undo tests | HIGH | Fake only `Date` (`toFake: ["Date"]`), as `SchedulesScreen.test.tsx:386` does; AC4 runs the full suite |
| A pinned instant at 00:00:30 makes the existing `minutesAgo(1)` row land on the previous day (correctly "30 Nov"), so "passes at 00:00:30" is impossible without moving the "Today" row's offset | MEDIUM | AC2 names it: the boundary cases build the "Today" row at an offset on the pinned day (e.g. `minutesAgo(0)`); the default file-level pin is a midday instant so the other tests' `minutesAgo(id)` rows stay today |
| The pinned instant falls on 2 Oct, making row 2's explicit date "Today" | LOW | Pin a date other than 2 Oct (e.g. 2026-11-30); kept as a touched-file invariant |
| The red reproduction harness leaks into the commit | MEDIUM | AC2(a)/AC3: the harness is temporary and never committed; `git diff --name-only` lists only the two lanes |
| Timezone: CI runs in UTC, the owner's Mac in Asia/Kolkata | LOW | Pins are built with local-time `new Date(y, m, d, h, min, s)`, so the hour is the same in any zone; the evidence file records the zone of each run |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-01-the-workspaces-section-unit-test-passes-across-midnight.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T20:19:42Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/340
- **Branch:** feature/the-workspaces-section-unit-test-passes-across-midnight
- **Files changed:** 2
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** WorkspacesSection.test.tsx now fakes only Date, pinned to 30 Nov 2026 12:00 local for every test, with it.each boundary cases at 23:59:30, 00:00:30 and 12:00:00 local; docs/evidence/workspaces-section-midnight.md records the red reproduction on base 767f7a3e and the green runs. Phase 4.5 review PASS with no findings; rules gate none; required CI green. Reviewer note (not a finding): pin mutation 3 is caught except during the 12:00 local minute of a real-clock run.

## Not verified
- **PR body link to docs/evidence/workspaces-section-midnight.md (AC2 tail)** — the PR is created by FINALIZE (subtask 1)
