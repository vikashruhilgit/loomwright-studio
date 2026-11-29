# Supervisor Job: Every e2e spec that checks the calendar day passes at any time of day

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh — last changed 2026-11-28)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-040100-the-e2e-fixtures-pass-at-any-time-of-day.md
- **Base commit:** 14fe2591ca408da4891f445755243f6bd2bf1c1d

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Playwright e2e under `app/e2e/` already uses `page.clock.setFixedTime` (`app/e2e/schedules.spec.ts`, #323). No new dependency. |
| 2 | Dependency Availability | GO | `@playwright/test` clock API in use today; nothing to add. |
| 3 | Architecture Fit | GO | Test-only change: fixtures under `app/e2e/fixtures/` and their specs. No `app/src/` or kernel change (requirement non-goals). |
| 4 | Scope vs Supervisor Capability | GO | 6 modified files + 1 evidence file, well under the `context-bound` bound; single agent. |
| 5 | Hard Blockers | CAUTION | None in code. The evidence file `docs/evidence/e2e-time-of-day-audit.md` is outside the requirement's `## Touches` (needed so AC1/AC2 evidence lives in the diff, not only the PR body). |

**Overall Verdict:** CAUTION

## Task
**Goal:** Make every e2e spec whose assertions depend on the local calendar day or hour pass at any time of day, by pinning its fixture's `now` and freezing the window clock at the same instant — the #323 way.

**Problem Statement:**
The owner needs no e2e spec to depend on the time of day CI runs at, because an evening (or just-after-midnight) `app` check goes red on unrelated PRs, as the schedules timeline did before #323.
Currently, several fixtures build times from `Date.now()` offsets (`app/e2e/fixtures/budget.ts`, `app/e2e/fixtures/memory.ts`, `app/e2e/fixtures/settings.ts`, plus the spec-local `minutesAgo` in `app/e2e/settings-workspaces.spec.ts`), while their specs assert day-dependent text (`Today, HH:MM`, `today HH:MM`, `Today ·`, a per-day sum). Near a day boundary those times fall on the other side of local midnight. This causes latent red checks. Planning found one certain case (`settings-workspaces.spec.ts`: row 1 is `minutesAgo(5)`, so it reads yesterday from 00:00 to 00:05) and two likely-safe candidates (`memory.ts` already clamps to local midnight; `budget.ts` reads the real clock on both sides and its time texts use tolerant regexes); the audit decides each.
Success looks like: every fixture under `app/e2e/fixtures/` that makes times from the clock is audited in a committed evidence file; each day-dependent spec is shown failing at a boundary-crossing pin and then passing at 23:30 UTC and at 10:00 UTC, and runs pinned by default.

**The #323 pattern to copy (read these first):** `app/e2e/fixtures/schedules.ts` (`readonly now?: number;`, `const clock = (): number => pinned ?? Date.now();`, initial data relative to `made`, live changes to `clock()`) and `app/e2e/schedules.spec.ts` (`const localTime = (hours: number, minutes: number): number => new Date(2026, 10, 27, hours, minutes).getTime();`, `MORNING` / `LATE_EVENING`, `makeFixture` defaulting `now: MORNING`, and `if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);` in `open` before the screen opens). Also `app/e2e/fixtures/tasks.ts` (`stamp` clamps to local midnight) as the alternative already in the repo.

## Acceptance Criteria
- [ ] AC1. Given every fixture under `app/e2e/fixtures/` (all 17 `.ts` files at base), when the worker audits each for times made from `Date.now()`, `new Date()` or relative offsets, then a committed evidence file `docs/evidence/e2e-time-of-day-audit.md` lists every such fixture, marks each **day-dependent** (some assertion in a spec using it — directly or through `app/e2e/fixtures/phase-7-exit.ts` — depends on which local day or hour a time falls on) or **not**, quotes the deciding assertion `file:line` for each, and the PR body links to it. The spec-local time source `minutesAgo` in `app/e2e/settings-workspaces.spec.ts` is audited the same way (it, not `providerOf`'s `made`, feeds the `Today, \d{2}:\d{2}` rows).
- [ ] AC2. Given each day-dependent spec, when it is run with the window clock and the fixture pinned at 23:30 UTC (or the instant that crosses its boundary — e.g. 00:03 for an "N minutes ago" time such as `settings-workspaces.spec.ts`'s `minutesAgo(5)` row), then it fails, and the committed evidence file `docs/evidence/e2e-time-of-day-audit.md` contains the exact command (`TZ=UTC`, the pin used), the method, and the failing assertion output, recorded before the fix; the PR body links to it. **Method (the same for every spec, so evidence is comparable):** at base the fixtures have no `now` option, so first add ONLY the pin plumbing — the fixture's optional `now` / `clock()` (offsets unchanged), every spec-local time source made to read the same pinned instant with its offsets unchanged (e.g. `const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();` in `settings-workspaces.spec.ts` reads the pin instead of `Date.now()`), and the spec's `page.clock.setFixedTime` at the same instant — pin all of them at the boundary instant, so the red run fails only because an offset falls on the previous (or next) local day, never because two clocks disagree, run, and record the red run; only then make the fix (the default pin and any offset/clamp change). The evidence file names this method. A fixture the audit finds **already guarded** (e.g. `app/e2e/fixtures/memory.ts`'s midnight clamp `midnight.setHours(0, 0, 0, 0);`, or `tasks.ts`'s `stamp`) is not day-dependent: AC2 does not apply to it; record its deciding guard line and, optionally, a passing boundary run instead.
- [ ] AC3. Given each day-dependent spec found, when it is fixed the #323 way — the fixture takes an optional pinned `now` (real clock when absent, so other consumers are unchanged), every time the fixture makes (initial data and live changes) derives from that clock, and the spec freezes the window clock at the same instant (`page.clock.setFixedTime`) before the screen reads the time — then the spec passes with `TZ=UTC` pinned at 23:30 and at 10:00, it runs pinned by default (a `makeFixture`-style default, so CI never reads the real time of day), and both passing runs (command + result line) are recorded in `docs/evidence/e2e-time-of-day-audit.md`.
- [ ] AC4. Given a fixture the audit marks not day-dependent, when the PR is diffed, then that fixture is unchanged and is listed as checked in the evidence file; and no file under `app/src/` changes, except to export a test helper.

**Evidence rule:** AC1–AC3's evidence lives in the committed `docs/evidence/e2e-time-of-day-audit.md`, never only in the PR body.

## Scope widening
- docs/evidence/e2e-time-of-day-audit.md
- accepted: LP-SCOPE 2026-11-29

## House Rules
> Advisory house rules — subordinate to CLAUDE.md (on conflict, CLAUDE.md wins)
- E2E specs launch Electron only through app/e2e/electron-harness.ts (launchApp, launchGallery), which keeps every window hidden; never electron.launch or new BrowserWindow in a spec (app/scripts/hidden-windows.test.ts enforces it).
  - id: testing-e2e-specs-launch-electron-only-through-app-e2e-electron-harness-ts-launchapp-launchgallery-which-keeps-every-window-hidden-never-electron-launch-or-new-browserwindow-in-a-spec-app-scripts-hidden-windows-test-ts-enforces-it
  - enforcement: advisory
  - category: testing
  - check (data only, NOT executed by this reader): (none)

## Touched-file invariants

> Grounded at base `14fe2591ca408da4891f445755243f6bd2bf1c1d`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`app/e2e/fixtures/budget.ts`** (modified only if the audit marks it day-dependent; at planning its day assertions read the real clock on both sides or use tolerant regexes) — keep: the exported entry `export function budgetFixture(options: BudgetFixtureOptions = {}): BudgetFixture {` callable with no `now` (consumed unchanged by `app/e2e/fixtures/phase-7-exit.ts` via `const budget = budgetFixture(init.budget);`, whose spec asserts `"122,124 tokens today"`); keep the local-day key helper's contract `/** The host's local day \`daysAgo\` days back, as \`YYYY-MM-DD\` (what the kernel's \`localDay\` gives). */` — `dayOf`, `todayAt`, the `const now = new Date();` cap-window block and the audit rows `at: new Date(Date.now() - (i * 11 + 2) * MINUTE).toISOString(),` must all read the ONE fixture clock, so the usage day keys and the screen's "today" agree at the pin; reuse: the `MINUTE` constant already in the file.
- **`app/e2e/fixtures/memory.ts`** (expected unchanged — already guarded; this entry applies only if the audit finds otherwise) — keep: the existing midnight clamp `midnight.setHours(0, 0, 0, 0);` and `const modifiedOf = (minutesAgo: number): number =>` (it fixed the 00:00–01:10 UTC failure; a rewrite must never drop it, and when pinned it derives from the fixture clock); keep `export function memoryFixture(options: MemoryFixtureOptions = {}): MemoryFixture {` callable with no `now` (consumed by `app/e2e/fixtures/phase-7-exit.ts` via `const memory = memoryFixture(init.memory);`).
- **`app/e2e/fixtures/settings.ts`** — keep: `export function settingsFixture(options: SettingsFixtureOptions = {}): SettingsFixture {` callable with no `now` (consumed by `app/e2e/settings.spec.ts`, `app/e2e/settings-threads.spec.ts` and `app/e2e/fixtures/phase-7-exit.ts`); keep `providerOf`'s comment contract `// A little under a whole number of days ago, so the whole days left are exact however long the spec runs.` (the expiring band `expires in 18 days` must stay exact); the add-workspace path `const now = new Date().toISOString();` is the live `last_used_at` source for the `added` row's `Today, \d{2}:\d{2}` and must read the fixture clock when pinned.
- **`app/e2e/settings-workspaces.spec.ts`, `app/e2e/budget.spec.ts`, `app/e2e/memory.spec.ts`** — keep: Electron launched only through `launchApp` (house rule above; `app/scripts/hidden-windows.test.ts` pins it); keep each spec's `RUN_START = Date.now()` evidence-dir guard on the REAL clock (it measures this run's wall time, not the fixture's day — `const RUN_START = Date.now();` in `budget.spec.ts` / `memory.spec.ts`); mirror: the `open` helper freezes the clock with `page.clock.setFixedTime(<fixture now>)` after `launchApp` and before the screen route is opened, exactly as `app/e2e/schedules.spec.ts` does (`if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);`); keep the existing tolerant regexes that already accept both forms (e.g. `resets (today 17:00|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 17:00)`) unless the pin makes one branch exact.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `app/e2e/settings-workspaces.spec.ts` — `/^Today, \d{2}:\d{2}$/` for row 1 at the default and the 23:30 pin | change the spec's default pin from the morning instant to the boundary instant (00:03) used in AC2: `minutesAgo(5)` lands on the previous day, the row reads a yesterday form, and the pin goes red |
| `app/e2e/settings-workspaces.spec.ts` — `/^Today, \d{2}:\d{2}$/` for the added row | make the add-workspace stamp in `app/e2e/fixtures/settings.ts` read `new Date()` instead of the fixture clock: with the window pinned to 2026-11-27 the real-today stamp renders as a date, not `Today, …`, and the pin goes red |
| `app/e2e/budget.spec.ts` — only if the audit marks budget day-dependent and it is fixed: the per-day assertions (`"Today ·"`, `122,124 tokens today`) at both pins | make `dayOf` in `app/e2e/fixtures/budget.ts` read `new Date()` instead of the fixture clock: the day keys and the pinned window's today disagree and the per-day assertions go red |

These rows are reviewer-applied (D1): the mutations are described, not in the machine-applicable `delete`/`flip` form, because the exact lines do not exist until the fix is written. The worker records in the evidence file that each mutation turns its pin red (or why it cannot). No memory row: `memory.ts` is expected unchanged (already clamped); if the audit changes it, the worker adds a row of the same form.

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Audit e2e fixtures for day-dependence; prove and pin each day-dependent spec | all | 2–6 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| settings (day-dependent at planning: `minutesAgo(5)` crosses midnight 00:00–00:05) | `app/e2e/fixtures/settings.ts` (292), `app/e2e/settings-workspaces.spec.ts` (192) | — | HIGH |
| budget (conditional — modified only if AC1 marks it day-dependent) | `app/e2e/fixtures/budget.ts` (345), `app/e2e/budget.spec.ts` (757 — append: the pin constants and one `setFixedTime` in the existing `open` helper; the spec is the single home of its own launch helper) | — | LOW |
| memory (conditional — expected unchanged: already clamped at `midnight.setHours(0, 0, 0, 0);`) | `app/e2e/fixtures/memory.ts` (249), `app/e2e/memory.spec.ts` (800 — same reason as budget.spec.ts) | — | LOW |
| evidence | — | `docs/evidence/e2e-time-of-day-audit.md` | HIGH |

**Module layout:** the one new responsibility per spec is "freeze the window clock at the fixture's `now`", a 2–4 line addition to each spec's existing `open` helper, the idiom `app/e2e/schedules.spec.ts` uses inline. Only one sibling (`schedules.spec.ts`) defines `localTime`, so no extract row is required; a shared e2e clock helper would be a new module outside Touches and is not created. The one new fixture responsibility (an optional `now` and a `clock()`) lands in each fixture's existing factory (the home of its time data).

**Audited, not expected to change (listed in AC1's table):** `approvals.ts`, `chat-integrations.ts`, `chat-threads.ts`, `chat.ts`, `integrations.ts` (`expires_at` offsets; the screen's `daysLeft` is `Math.ceil` of a millisecond diff, not a local-day bucket — `app/src/screens/integrations/model.ts`), `menubar.ts`, `phase-6-exit.ts`, `phase-7-exit.ts`, `phase-8-exit.ts` (already pinned via `syncAppClock`), `playbooks.ts`, `schedules.ts` (#323), `sessions.ts` (`ago()` relative durations), `tasks.ts` (clamped stamp), `team.ts`. Likely also unchanged after audit: `memory.ts` (midnight clamp `modifiedOf`) and `budget.ts` (usage day keys from `dayOf` and the screen's today both read the real clock; cap and wake-up texts use tolerant regexes such as `resets (today 17:00|…)` and `is due (today )?\d{2}:\d{2}`). They stay in the lanes so the worker can fix them if the audit shows otherwise.

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/e2e-time-of-day-audit.md"}
  - {kind: "symbol", path: "app/e2e/settings-workspaces.spec.ts", name: "setFixedTime"}
requires: []
lanes:
  - "app/e2e/fixtures/budget.ts"
  - "app/e2e/fixtures/memory.ts"
  - "app/e2e/fixtures/settings.ts"
  - "app/e2e/budget.spec.ts"
  - "app/e2e/memory.spec.ts"
  - "app/e2e/settings-workspaces.spec.ts"
  - "docs/evidence/e2e-time-of-day-audit.md"
external_requires:
  - "@playwright/test page.clock API (setFixedTime), already used by app/e2e/schedules.spec.ts"
  - "xvfb-run for headless Electron e2e on Linux CI (ci.yml); macOS runs locally without it"
```

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `e2e/fixtures/settings.ts:120` | yes (`app/e2e/fixtures/settings.ts`) | HOLDS | `const made = (days: number): string => new Date(Date.now() - days * DAY + 3_600_000).toISOString();` (feeds `token_created_at`, not the workspaces rows — see AC1) | tip 9 minutes ago, fetched <1h |
| `settings-workspaces.spec.ts:114` | yes (`app/e2e/settings-workspaces.spec.ts`) | HOLDS | `await expect(byId(rowOf(page, 1), IDS.used)).toHaveText(/^Today, \d{2}:\d{2}$/);` | tip 9 minutes ago, fetched <1h |
| `settings-workspaces.spec.ts:124` | yes | HOLDS | `await expect(byId(added, IDS.used)).toHaveText(/^Today, \d{2}:\d{2}$/);` | tip 9 minutes ago, fetched <1h |
| `e2e/fixtures/budget.ts:242` | yes (`app/e2e/fixtures/budget.ts`) | HOLDS | `at: new Date(Date.now() - (i * 11 + 2) * MINUTE).toISOString(),` | tip 9 minutes ago, fetched <1h |
| `budget.spec.ts:156-176` | yes (`app/e2e/budget.spec.ts`) | HOLDS | `await expect(days.first()).toContainText("Today ·");` | tip 9 minutes ago, fetched <1h |
| `e2e/fixtures/memory.ts:120` | yes (`app/e2e/fixtures/memory.ts`) | HOLDS (but guarded: lines 122–128 clamp under-a-day files to local midnight) | `const made = Date.now();` | tip 9 minutes ago, fetched <1h |
| `memory.ts:186` | yes | HOLDS | `const modified = Date.now();` | tip 9 minutes ago, fetched <1h |
| `memory.ts:228-235` | yes | HOLDS | `files.set(path, { text, modified: Date.now() });` | tip 9 minutes ago, fetched <1h |
| `memory.spec.ts:245` | yes (`app/e2e/memory.spec.ts`) | HOLDS | `await expect(byId(page, IDS.fileModified)).toHaveText(/^today \d\d:\d\d$/);` | tip 9 minutes ago, fetched <1h |
| `sessions.ts:79` | yes (`app/e2e/fixtures/sessions.ts`) | HOLDS | `return new Date(Date.now() - minutes * MINUTE).toISOString();` | tip 9 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the evidence file `docs/evidence/e2e-time-of-day-audit.md` is outside the requirement's Touches | MEDIUM | The owner is asked once at Launch Pad Phase 6 (LP-SCOPE) and the answer is recorded in the brief's `## Scope widening` section; it is the only out-of-Touches path. |
| The audit's classification differs from planning (budget or memory found day-dependent, or settings not) | MEDIUM | All six Touches files are in the lane; `provides` names only what is certain (the evidence file and the settings-workspaces pin). The evidence file records each verdict with its deciding line, so the reviewer can check the classification. |
| The audit finds a day-dependent spec whose fixture or spec is outside Touches (pre-audit at planning found none: integrations uses a ms-diff `Math.ceil`, sessions/menubar use relative "Nm ago", tasks clamps, phase-8-exit is pinned) | MEDIUM | Do not widen scope silently: record it in the evidence file as day-dependent with its deciding line and the failing pin output, and mark it there and in the PR summary explicitly as "requirement AC3 not met for <spec>, outside Touches" so the owner sees the gap; fix only files in this brief's lanes. |
| Pinning a shared fixture changes another consumer (`app/e2e/fixtures/phase-7-exit.ts`, `app/e2e/settings.spec.ts`, `app/e2e/settings-threads.spec.ts`) | MEDIUM | `now` is optional and defaults to the real clock (`pinned ?? Date.now()`), so callers that pass nothing behave exactly as at base; run the full `npm run e2e`, which includes `phase-7-exit.spec.ts`. |
| Fixture clock and window clock disagree (fixture pinned, window not, or vice versa) — the budget `dayOf` keys vs the screen's today | HIGH | One instant per test: the spec passes the same `now` to the fixture and to `page.clock.setFixedTime`, set after `launchApp` and before the route opens, as `schedules.spec.ts` does. |
| `page.clock.setFixedTime` freezes `Date` but timers still run; a screen that polls may look stale | LOW | Same behaviour #323 accepted; live fixture changes use `clock()` at write time. |
| Pinned local times vs UTC: `new Date(2026, 10, 27, 23, 30)` is local; it is 23:30 UTC only under `TZ=UTC` (CI's ubuntu-latest default) | MEDIUM | Run every fixed spec with `TZ=UTC` at both pins (requirement Validation), and record the commands in the evidence file. |
| A `RUN_START = Date.now()` evidence-dir guard accidentally moved onto the fixture clock | LOW | Touched-file invariants: it stays on the real clock. |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Validation (must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build && npm run e2e`, plus each fixed spec run with `TZ=UTC` at both pinned times (23:30 and 10:00), recorded in `docs/evidence/e2e-time-of-day-audit.md`.

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-e2e-fixtures-pass-at-any-time-of-day.md
```


## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T01:37:00Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/329
- **Branch:** feature/e2e-fixtures-pass-at-any-time-of-day
- **Files changed:** 3
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Audited all 17 e2e fixtures plus the spec-local minutesAgo. Only settings-workspaces.spec.ts (through fixtures/settings.ts) depends on the time of day. It went red at a 00:03 UTC boundary pin ("26 Nov"), then was fixed the #323 way: optional fixture now/clock(), setFixedTime in open, MORNING default, and the Today test at 10:00 and 23:30. It passes under TZ=UTC. budget.ts and memory.ts are verified not day-dependent and unchanged. Evidence: docs/evidence/e2e-time-of-day-audit.md. The Phase 4.5 review returned PASS with 0 findings; required CI is green. The drain was not dispatched because .auto_review is false (/automate owns the drain).

## Not verified
- **Linux CI (ubuntu + xvfb) run of settings-workspaces.spec.ts** — run only on macOS with TZ=UTC; no Linux runtime here (subtask 1)
- **budget.spec.ts and memory.spec.ts at boundary pins with the committed code** — those pinned runs used an uncommitted temporary harness; the committed fixtures run on the real clock (subtask 1)
