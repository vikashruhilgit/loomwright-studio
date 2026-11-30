# The workspaces section unit test vs local midnight: red run, fix, green runs

Recorded 2026-12-01 on macOS (system zone Asia/Kolkata), vitest v5.0.5 in jsdom, base commit `767f7a3e`. The file
under test is [`app/src/screens/settings/WorkspacesSection.test.tsx`](../../app/src/screens/settings/WorkspacesSection.test.tsx).
Finding 1 (Key `eb4893be`, dismissed as pre-existing on PR #338). Same class as #323 (schedules e2e) and #329
(settings-workspaces e2e).

**The mechanism.** At base, the test's fixture helper reads the real wall clock:
`const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();` (`:27`). The screen
reads it again at render: `const now = new Date();` (`app/src/screens/settings/WorkspacesSection.tsx:342`), passed to
`lastUsedLabel(iso, now)` (`:93`), which says `Today, HH:MM` only when the time is on `now`'s local day and `D Mon`
otherwise. The list test expects `expect(cell(1, IDS.used)).toMatch(/^Today, \d{2}:\d{2}$/);` (`:185`) for a
`minutesAgo(1)` row. So the test fails when the row lands on the previous local day: if the fixture is built just
before midnight and the render runs just after, or if the whole test runs in the first minute of a day.

## AC2(a) / AC5: the red reproduction on base `767f7a3e`

**Verdict: the finding still reproduces on `main` (`767f7a3e`).**

**Harness.** This was a temporary copy of the base test file,
`app/src/screens/settings/WorkspacesSection.midnight-repro.test.tsx`. It was never committed and was deleted right
after the runs (`git status --short` was clean afterwards). Only the list test changed. It fakes only `Date`, builds
the fixture at 23:59:30 local, and renders at 00:00:30 local, with `vi.setSystemTime` between `createKernel` and
`mountListed`. The base assertions are unchanged. The complete diff from the base file:

```diff
-import { afterEach, describe, expect, it } from "vitest";
+import { afterEach, describe, expect, it, vi } from "vitest";
@@
 afterEach(() => {
   cleanup();
+  vi.useRealTimers();
 });
@@
   it("shows each saved workspace's repo, path from ~ and last used, most recently used first as the kernel sent them", async () => {
+    vi.useFakeTimers({ toFake: ["Date"] });
+    vi.setSystemTime(new Date(2026, 10, 30, 23, 59, 30)); // HARNESS: the fixture is built at 23:59:30 local
     const kernel = createKernel([ws(1, `${HOME}/code/studio-sandbox`, "o/r", "ready", minutesAgo(1)), ws(2, `${HOME}/src/old`, "o/s", "ready", new Date(2026, 9, 2, 10, 0).toISOString())]);
+    vi.setSystemTime(new Date(2026, 11, 1, 0, 0, 30)); // HARNESS: ...and rendered at 00:00:30 local, one minute later
     await mountListed(kernel);
```

**Command** (run once with `TZ=UTC`, the zone CI uses, and once in the system zone Asia/Kolkata; both exit 1):

```
cd app && TZ=UTC npx vitest run src/screens/settings/WorkspacesSection.midnight-repro.test.tsx
cd app && npx vitest run src/screens/settings/WorkspacesSection.midnight-repro.test.tsx
```

**Output** (`TZ=UTC`; the Asia/Kolkata run fails on the same assertion with the same `'30 Nov'`). Harness line 189 is
base line `:185`; the four inserted harness lines shift it.

```
 ❯ src/screens/settings/WorkspacesSection.midnight-repro.test.tsx (34 tests | 1 failed) 253ms
   ❯ the list (AC1) (4)
     × shows each saved workspace's repo, path from ~ and last used, most recently used first as the kernel sent them 63ms

 FAIL  src/screens/settings/WorkspacesSection.midnight-repro.test.tsx > the list (AC1) > shows each saved workspace's repo, path from ~ and last used, most recently used first as the kernel sent them
AssertionError: expected '30 Nov' to match /^Today, \d{2}:\d{2}$/

- Expected:
/^Today, \d{2}:\d{2}$/

+ Received:
"30 Nov"

 ❯ src/screens/settings/WorkspacesSection.midnight-repro.test.tsx:189:31
    189|     expect(cell(1, IDS.used)).toMatch(/^Today, \d{2}:\d{2}$/);

 Test Files  1 failed (1)
      Tests  1 failed | 33 passed (34)
```

## The fix (test file only, no product change)

- A file-level `beforeEach` fakes **only** `Date` (`vi.useFakeTimers({ toFake: ["Date"] })`) and pins it with
  `vi.setSystemTime(PINNED)`, where `const PINNED = new Date(2026, 10, 30, 12, 0, 0);` is 12:00 local in any zone and
  is not 2 Oct (the explicit other-day row). The file-level `afterEach` keeps `cleanup();` and adds
  `vi.useRealTimers();`. The real `setTimeout`/`setInterval` that `waitFor`/`findBy*` use keep running, as in
  `SchedulesScreen.test.tsx`.
- The fixture (`minutesAgo`), the fake kernel's `const now = new Date().toISOString();`, and the screen's
  `const now = new Date();` all read that one faked `Date`. The Undo row (`cell(100, IDS.used)`) is therefore
  "Today" with no edit.
- The list test asserts a value specific to the pinned day, `expect(cell(1, IDS.used)).toBe("Today, 11:59");`, so a
  run on the real clock is caught.
- A new `it.each` in `describe("the list (AC1)")` calls `vi.setSystemTime` at each of 23:59:30, 00:00:30 and 12:00:00
  local before `createKernel`. It builds the "Today" row at `minutesAgo(0)` (at 00:00:30 a `minutesAgo(1)` row is
  23:59:30 the day before and correctly reads `30 Nov`). It asserts `/^Today, \d{2}:\d{2}$/` and the exact label
  (`Today, 23:59`, `Today, 00:00`, `Today, 12:00`).
- `lastUsedLabel`'s pure-reader case keeps `const now = new Date(2026, 10, 11, 15, 0);` and its three `expect` lines
  unchanged.

## AC2(b): the green runs after the fix

```
cd app && npx vitest run src/screens/settings/WorkspacesSection.test.tsx
```

Each of these runs exits 0 with `Tests  37 passed (37)`: system zone Asia/Kolkata (UTC+05:30), `TZ=UTC`,
`TZ=Pacific/Kiritimati` (UTC+14) and `TZ=America/Los_Angeles` (UTC-08). With `--reporter=verbose`, the `TZ=UTC` run's list
block reads as follows (the Asia/Kolkata run shows the same seven passes, with only the timings different):

```
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > shows each saved workspace's repo, path from ~ and last used, most recently used first as the kernel sent them 59ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > at 23:59:30 local, the row used now reads 'Today' 6ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > at 00:00:30 local, the row used now reads 'Today' 5ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > at 12:00:00 local, the row used now reads 'Today' 5ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > a row with no GitHub remote says so in the repo column 5ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > each remove icon is a named button with its tooltip, and there is no text input 14ms
 ✓ src/screens/settings/WorkspacesSection.test.tsx > the list (AC1) > shows kernel text literally, never as markup 3ms

 Test Files  1 passed (1)
      Tests  37 passed (37)
```

## The pins go red under their mutations

Each mutation was applied to the fixed file in the system zone, the file was run, and then the file was restored
byte for byte (`cmp` against a backup).

| Mutation | Result |
|---|---|
| The boundary row's `minutesAgo(0)` changed back to `minutesAgo(1)` | 3 failed. At 00:00:30: `expected '30 Nov' to match /^Today, \d{2}:\d{2}$/`. At 23:59:30 and 12:00 the exact label is off by a minute (`'Today, 23:58'`, `'Today, 11:59'`) |
| `Date.now()` in `minutesAgo` replaced with `performance.timeOrigin + performance.now()` (a real-clock read the fake `Date` doesn't cover) | 4 failed: the list test (`expected '1 Dec' to be 'Today, 11:59'`) and all three boundary cases (`'1 Dec'` at the 30 Nov pins, `'Today, 01:43'` at the 1 Dec pin) |
| The file-level `vi.setSystemTime(PINNED);` deleted | 1 failed: the list test, `expected 'Today, 01:42' to be 'Today, 11:59'` |

## AC4: the whole app

`cd app && npm run typecheck` exits 0, and `cd app && npm test` reports `Test Files  114 passed (114)` and
`Tests  3578 passed (3578)` (system zone).
