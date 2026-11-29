# E2E fixtures vs the time of day: audit, red run, fix

Recorded 2026-11-29 on macOS (system zone Asia/Kolkata), Playwright e2e against the built app (`cd app && npm run build`).
Every run below sets `TZ=UTC`, the zone CI's ubuntu runner uses, so a pin built with `new Date(2026, 10, 27, h, m)` is
that hour UTC in the test process and in the Electron window. `TZ` reaches the window because `appEnv` in
`app/e2e/fixture-kernel.ts` copies `process.env` into the app's environment. Base commit `14fe2591`.

**The question for each fixture:** does any assertion in a spec that uses it (directly, or through
`app/e2e/fixtures/phase-7-exit.ts`) depend on which local day or hour a clock-made time falls on? A time made from
`Date.now()` or `new Date()` is fine when the screen shows a duration (`5m ago`, `88 days left`, an elapsed time),
because a duration doesn't depend on the hour. It's a problem only when the screen buckets the time by local day
("Today", "today HH:MM", a per-day sum) and the offset can cross midnight.

## Method (the same for every spec, so the evidence is comparable)

1. **Pin plumbing only.** The fixture gets an optional `now` and a `clock()` (`pinned ?? Date.now()`), and every time
   it makes reads that clock, with its offsets unchanged. Every time the spec makes itself reads the same pinned
   instant, also with its offsets unchanged. The spec's `open` helper calls `page.clock.setFixedTime(<that instant>)`
   after `launchApp` and before it opens the screen's route, as `app/e2e/schedules.spec.ts` (#323) does. Everything is
   pinned to the **boundary instant**, so a red run can fail only because an offset falls on the other local day.
   It can't fail because two clocks disagree.
2. **Red run.** Run the spec with `TZ=UTC` and record the command and the failing assertion.
3. **Then the fix.** Add a default pin (a morning instant, so CI never reads the real time of day) and run the
   day-dependent test at 10:00 and at 23:30.
4. **A fixture judged not day-dependent** stays unchanged in the diff. To check that verdict in the running app, a
   **temporary** pin harness (never committed; the files were restored byte for byte afterwards) pinned the fixture
   and the window to one `E2E_PIN_MS` instant, and the whole spec ran at the boundary instants. A control run with
   the fixture pinned and the window left on the real clock went red, which shows the harness was live.

## AC1: the audit (all 17 fixtures under `app/e2e/fixtures/`, plus the spec-local `minutesAgo`)

Line numbers are at base `14fe2591` unless marked "now".

| Fixture / time source | Clock-made times | Day-dependent? | Deciding line |
|---|---|---|---|
| `settings-workspaces.spec.ts` `minutesAgo` (spec-local) | `const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();` (`:42`); row 1 is `minutesAgo(5)` (`:47`) | **YES**: from 00:00 to 00:05 local, row 1 is yesterday | `settings-workspaces.spec.ts:114` `await expect(byId(rowOf(page, 1), IDS.used)).toHaveText(/^Today, \d{2}:\d{2}$/);` (the screen's `lastUsedLabel`, `app/src/screens/settings/WorkspacesSection.tsx:93-97`, says "Today" only on the window's local day) |
| `settings.ts` | `providerOf`'s `made` (`:120`, `token_created_at`); the add-workspace stamp `const now = new Date().toISOString();` (`:205`, the added row's `last_used_at`); event `at` (`:237`) | **YES**, through `settings-workspaces.spec.ts`: the added row is stamped by the fixture and read as "Today" by the window, so the two must be on one clock once the spec pins the window | `settings-workspaces.spec.ts:124` `await expect(byId(added, IDS.used)).toHaveText(/^Today, \d{2}:\d{2}$/);`. Not day-dependent for `settings.spec.ts` / `settings-threads.spec.ts` / `phase-7-exit.spec.ts`: `token_created_at` feeds a whole-day count by millisecond difference (`app/src/screens/settings/model.ts:335` `Math.floor((end.getTime() - now.getTime()) / DAY_MS)`), asserted at `settings.spec.ts:233` and `:290-293` |
| `budget.ts` | `dayOf` (`:126-130`), `makeCap`'s `const now = new Date();` (`:178`), `todayAt` (`:205-208`), audit rows `at: new Date(Date.now() - (i * 11 + 2) * MINUTE).toISOString(),` (`:242`), `liveUpdate` (`:337`) | **no** | The usage day keys (`dayOf`) and the screen's "today" both read the real clock, so they agree at any hour: `budget.spec.ts:156` `"Today ·"`, `:159` `122,124`, `:161` / `phase-7-exit.spec.ts:401` `"122,124 tokens today"`. The cap and wake-up texts use regexes that accept both forms: `budget.spec.ts:176` `resets (today 17:00\|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} 17:00)`, `:310` `is due (today )?\d{2}:\d{2}`, `:518`, `:524`. The audit rows' `When` is asserted only as an ISO `datetime` attribute (`:707`); the time-range filter is a duration (`app/src/screens/budget/model.ts:353`). Checked by the pinned runs below |
| `memory.ts` | `const made = Date.now();` (`:120`), saves and live writes (`:186`, `:228-235`), event `at` (`:141`) | **no**: already guarded | The clamp `midnight.setHours(0, 0, 0, 0);` (`:126`) and `modifiedOf` (`:127-128`) keep every file under a day old at or after local midnight, so `memory.spec.ts:245` `toHaveText(/^today \d\d:\d\d$/)` holds at 00:03. `memory.spec.ts:744` accepts both forms. Checked by the pinned runs below; removing the clamp turns `:245` red |
| `tasks.ts` | `stamp` (`:49-53`), event `at` (`:103`) | **no**: already guarded | `midnight.setHours(0, 0, 1, 0);` / `Math.max(Date.now() - minutes * MINUTE, midnight.getTime())` (`:51-52`): every card is today. Column contents are compared sorted (`tasks.spec.ts:268-272`), so the clamp's ties don't change an assertion. The spec-local `YESTERDAY` is 36 h back (`tasks.spec.ts:251`), before today's midnight at any hour |
| `schedules.ts` | `clock()` / `made` (`:232-239`) | was yes; **fixed in #323** | Pinned: `schedules.spec.ts:58` `makeFixture` defaults `now: MORNING`; `:87` `if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);` |
| `phase-8-exit.ts` | its own kernel clock `now: (): Date => new Date(ms)` (`:118-120`) | **no**: already pinned | `phase-8-exit.spec.ts:533-535`: `syncAppClock` sets `setFixedTime(clock.now())` and asserts the window follows it |
| `integrations.ts` | `expires_at` / `verified_at` / `read_at` / `token_expiry` offsets (`:158`, `:286-289`, `:315-318`, `:335`, `:435`, `:599`), event `at` (`:394`) | **no** | Days left and days ago are millisecond differences (`app/src/screens/integrations/model.ts:328` `Math.ceil(ms / DAY_MS)`, `:329` `Math.floor(-ms / DAY_MS)`): `integrations.spec.ts:402` `"88 days left"`, `:481`, `:498`. The two clock texts accept both forms: `integrations.spec.ts:747` `/expires (today\|\d+ \w+) \d\d:\d\d/`, `integrations-phase-8.spec.ts:491` `/read (today\|\d+ \w+) \d\d:\d\d/` |
| `sessions.ts` | `ago()` `new Date(Date.now() - minutes * MINUTE)` (`:78-80`), `ended` (`:238`), event `at` (`:298`) | **no** | Only durations are asserted: `sessions.spec.ts:227` `/^\d+m \d\ds$/`, `:234` `"10m 00s"` |
| `menubar.ts` | kill-switch `since` (`:169`), event `at` (`:187`) | **no** | Ages are durations (`app/src/screens/menubar/MenubarPanel.tsx:94` `` `${minutes}m ago` ``): `menubar.spec.ts:480-482` `"1m ago"`, `"12m ago"`, `"42m ago"` (spec-local source `menubar.spec.ts:181`). `since` is not asserted as text |
| `approvals.ts` | `decided_at` (`:408`), event `at` (`:455`) | **no** | No assertion in `approvals.spec.ts` or `tasks.spec.ts` reads a rendered time made from these; a grep for day and clock patterns finds none |
| `chat.ts` | live rows' `created_at` / `updated_at` and event `at` (`:219`, `:283`, `:301`, `:311`, `:316`, `:327`, `:341`); seeded rows are fixed (`AT`, `:47`) | **no** | No assertion in `chat.spec.ts` or `approvals.spec.ts` reads a rendered time; the chat screens have no Today/Yesterday text (`grep -rn "Today\|Yesterday" app/src/screens/chat` finds none) |
| `chat-threads.ts` | new rows' `created_at` / `updated_at` (`:170`, `:200`); seeded rows fixed (`AT`, `:47`) | **no** | No assertion in `chat-threads.spec.ts` reads a rendered time |
| `team.ts` | event `at` (`:378`); seeded data fixed (`AT`, `:64`) | **no** | No assertion in `team.spec.ts` reads a rendered time; the Inspector's "Today" (`app/src/screens/team/Inspector.tsx:491`) labels a token count from the roster, not a clock-made time |
| `phase-7-exit.ts` | none of its own; composes `budgetFixture(init.budget)`, `memoryFixture(init.memory)`, `settingsFixture({ workspaces: [], ...init.settings })`, `schedulesFixture`, `tasks` (`:168-174`) | **no** | It inherits the verdicts above: `phase-7-exit.spec.ts:401` `"122,124 tokens today"` and `:739` (budget, real clock on both sides), `:801` `expires in 18 days` (the kernel's `days`), `:525` `"Done today"` (a static heading). Its workspaces list is empty, so no "Today, HH:MM" row |
| `phase-6-exit.ts` | none: `const AT = (minute: number): string => \`2026-10-29T10:...\`` (`:23`) | **no** | Fixed instants only |
| `chat-integrations.ts` | none: `AT` fixed (`:18`) | **no** | Fixed instants only |
| `playbooks.ts` | none: `AT` fixed (`:55`) | **no** | Fixed instants only. The "Tokens today" figures are spec-supplied numbers (`playbooks.spec.ts:115-120`), not day keys |

**Day-dependent outside this brief's Touches:** none found. AC3 is met for every day-dependent spec found.

## AC2: the red run (settings-workspaces, before the fix)

The spec is pinned at **00:03**: `minutesAgo(5)` is then 23:58 on the day before. In the plumbing-only state:

- `settings.ts` takes `now?: number` with `const clock = (): number => pinned ?? Date.now();`, and the add-workspace
  stamp, `providerOf` and event `at` read `clock()`. Offsets are unchanged.
- In the spec, `const BOUNDARY = localTime(0, 3); const PIN = BOUNDARY;` and
  `const minutesAgo = (n: number): string => new Date(PIN - n * 60_000).toISOString();`. Offsets are unchanged and
  the assertions are the base ones.
- `open` passes `now: PIN` to the fixture and calls `if (fx.now !== undefined) await page.clock.setFixedTime(fx.now);`
  after the sidebar is visible and before `#/settings` opens.

Command:

```
cd app && TZ=UTC npx playwright test e2e/settings-workspaces.spec.ts --workers=1 --reporter=line
```

Result (verbatim, trimmed to the failure):

```
  1) e2e/settings-workspaces.spec.ts:116:1 › AC1: the saved list shows each repo, path and last used; Add folder… saves the folder the picker answers and lists it with its repo

    Error: expect(locator).toHaveText(expected) failed

    Locator: locator('[data-testid="settings-workspaces-row"][data-id="1"]').getByTestId('settings-workspaces-used')
    Expected pattern: /^Today, \d{2}:\d{2}$/
    Received string:  "26 Nov"
    Timeout: 5000ms

    > 122 |   await expect(byId(rowOf(page, 1), IDS.used)).toHaveText(/^Today, \d{2}:\d{2}$/);

  1 failed
    e2e/settings-workspaces.spec.ts:116:1 › AC1: the saved list shows each repo, path and last used; ...
  5 passed (8.8s)
```

The other five tests passed, and the added row (stamped at the pinned 00:03) did not fail. The only red is the
offset that crossed midnight, the latent failure CI would hit on any run between 00:00 and 00:05 UTC.

## AC3: the fix and the passing runs

- **Fixture** (`app/e2e/fixtures/settings.ts`): the optional `now` and `clock()` above, exposed as
  `SettingsFixture.now`. With no `now` it follows the real clock, so `settings.spec.ts`, `settings-threads.spec.ts`
  and `phase-7-exit.ts` behave as at base. Every time the fixture makes reads `clock()`: the initial `providerOf`, the
  `providerOf` behind `update`, the add-workspace `last_used_at` / `added_at`, and every event `at`.
- **Spec** (`app/e2e/settings-workspaces.spec.ts`): `localTime(h, m)` on 27 Nov 2026, `MORNING = localTime(10, 0)`
  (the default pin: `open(…, now = MORNING)`, `SAVED = savedAt(MORNING)`), `LATE_EVENING = localTime(23, 30)`, and
  `minutesAgo(now, n)`. AC1 runs once per case in `AC1_CASES`, at 10:00 and at 23:30. Because the pin makes the time
  exact, the two "Today" checks expect exact text (`"Today, 09:55"` / `"Today, 10:00"` and `"Today, 23:25"` /
  `"Today, 23:30"`) instead of `/^Today, \d{2}:\d{2}$/`. The offsets are unchanged.

Command (both pins in one run, since AC1 is parameterised):

```
cd app && TZ=UTC npx playwright test e2e/settings-workspaces.spec.ts --workers=1 --reporter=line
```

```
[1/7] e2e/settings-workspaces.spec.ts:136:3 › AC1: … lists it with its repo (at 10:00)
[2/7] e2e/settings-workspaces.spec.ts:136:3 › AC1: … lists it with its repo (at 23:30)
[3/7] … AC4 · [4/7] … AC3 · [5/7] … AC5 · [6/7] … AC6 · [7/7] a cancelled picker …
  7 passed (3.9s)
```

The consumers of the shared `settings.ts` fixture are unchanged with no `now`. They ran on the real clock and the
host zone (Asia/Kolkata, no `TZ`), which also shows that the exact "Today, 09:55" texts don't depend on the zone:

```
cd app && npx playwright test e2e/settings-workspaces.spec.ts e2e/settings.spec.ts e2e/settings-threads.spec.ts e2e/phase-7-exit.spec.ts e2e/keyboard.spec.ts e2e/schedules.spec.ts --workers=1 --reporter=line
  90 passed (1.2m)
```

`npm run typecheck` passes (exit 0). `npm test` reports `Test Files  113 passed (113)` and `Tests  3516 passed (3516)`.

## Pin mutations (applied one at a time to the fixed code, then restored)

| Mutation | Result |
|---|---|
| The spec's default pin moved to the boundary: `const MORNING = localTime(10, 0);` changed to `localTime(0, 3)` (`TZ=UTC npx playwright test e2e/settings-workspaces.spec.ts -g AC1`) | **red**: `AC1 … (at 10:00)` `Expected: "Today, 09:55"` / `Received: "26 Nov"` (row 1). 1 failed, 1 passed |
| The add-workspace stamp in `settings.ts` reads `new Date()` instead of the fixture clock (`const now = new Date().toISOString();`) | **red** at both pins: `Expected: "Today, 10:00"` / `Received: "29 Nov"` and `Expected: "Today, 23:30"` / `Received: "29 Nov"` (the added row, stamped on the real day while the window is pinned to 27 Nov). 2 failed |
| `budget.ts` `dayOf` reads `new Date()` instead of the fixture clock | **not applicable**: the audit marks budget not day-dependent, so `budget.ts` has no fixture clock and is unchanged. The temporary-harness control run below is the equivalent check: the day keys and the pinned window's today disagree, and the per-day sum goes red |

## Guarded / not day-dependent: boundary runs (temporary harness, not committed)

`budget.ts` + `budget.spec.ts`: the harness pinned `dayOf`, `makeCap`, `todayAt`, the audit rows and `liveUpdate` to
`E2E_PIN_MS`, and `open` called `page.clock.setFixedTime(E2E_PIN_MS)`.

| Command (`cd app &&`) | Pin | Result |
|---|---|---|
| `TZ=UTC E2E_PIN_MS=1795737780000 npx playwright test e2e/budget.spec.ts --workers=1 --reporter=line` | 2026-11-27 00:03 UTC (the audit rows, 2 to 211 min back, are all yesterday) | `21 passed (17.7s)` |
| `TZ=UTC E2E_PIN_MS=1795822200000 npx playwright test e2e/budget.spec.ts --workers=1 --reporter=line` | 23:30 UTC (five-hour reset is tomorrow 17:00) | `21 passed (16.1s)` |
| `TZ=UTC E2E_PIN_MS=1795797900000 npx playwright test e2e/budget.spec.ts --workers=1 --reporter=line` | 16:45 UTC (just past the 16:30 reset switch) | `21 passed (15.5s)` |
| control: the same at 00:03 with the window **not** pinned (`E2E_PIN_NOWINDOW=1`, `-g "populated: seven days"`) | fixture 27 Nov, window real (29 Nov) | **red**: `Expected pattern: /^\s*122,124/` / `Received string: "0"` at `budget.spec.ts:159`, which shows the harness changed what the screen saw |

`memory.ts` + `memory.spec.ts`: the harness pinned `made`, saves, live writes and event `at`, and `open` froze the window.

| Command (`cd app &&`) | Pin | Result |
|---|---|---|
| `TZ=UTC E2E_PIN_MS=1795737780000 npx playwright test e2e/memory.spec.ts --workers=1 --reporter=line` | 00:03 UTC (the 70- and 130-minute files would be yesterday without the clamp) | `27 passed (16.9s)` |
| `TZ=UTC E2E_PIN_MS=1795822200000 npx playwright test e2e/memory.spec.ts --workers=1 --reporter=line` | 23:30 UTC | `27 passed (16.9s)` |
| the 00:03 run of `-g "AC6: opening a file"` with the clamp removed (`modifiedOf` returning `made - minutesAgo * MINUTE`) | 00:03 UTC | **red**: `Expected pattern: /^today \d\d:\d\d$/` / `Received string: "Thu 26 Nov"` at `memory.spec.ts:246` in the harness copy (`:245` at base), which shows the clamp is the guard that decides it |

After the harness runs, `git status` showed only `app/e2e/fixtures/settings.ts` and
`app/e2e/settings-workspaces.spec.ts` modified. `budget.ts`, `budget.spec.ts`, `memory.ts` and `memory.spec.ts` are
unchanged (AC4), and nothing under `app/src/` changed.

## Limits (stated, not hidden)

- **The real-clock straddle.** The fixtures left on the real clock (`budget.ts`, `memory.ts`, `tasks.ts` and the
  live-change stamps of the others) make their times when the test starts, and the screen reads "today" a few
  seconds later. A single test that is running at the exact moment of local midnight can still see the two sides
  of it. No time of day starts that failure; only a run straddling 00:00 does, so the audit marks these fixtures
  not day-dependent by this brief's definition. Pinning them the same way would close the gap; that is outside AC4
  as written.
- **The not-day-dependent verdicts rest on the pinned runs above** (budget, memory) and on reading code
  (the others). Only budget and memory were run at boundary pins.
- **The pin is a fixed date (27 Nov 2026).** Row 2's `"2 Oct"` and row 3's 6 Nov stay in the pinned year at any
  real date, but a screen that starts showing the year for an older date would change those texts. That doesn't
  depend on the time of day.
