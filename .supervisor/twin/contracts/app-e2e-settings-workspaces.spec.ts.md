```yaml
SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: app/e2e/settings-workspaces.spec.ts
  invariants:
    - "Every test pins one instant (MORNING = 10:00 local on 2026-11-27 unless the test says otherwise) for the fixture clock, the spec's own relative times (minutesAgo(now, n), savedAt(now)) and the window clock, so results do not depend on when CI runs (docs/evidence/e2e-time-of-day-audit.md)."
    - "The window clock is frozen with page.clock.setFixedTime(fx.now) after the sidebar is visible and BEFORE navigating to #/settings, so the Last used column buckets 'Today' against the fixture's day; timers still run."
    - "Pinned instants are built in local time (new Date(y, m, d, h, min)), the timezone the Last used column buckets by; CI runs in UTC."
    - "LATE_EVENING (23:30) is the latest instant a 'Today, HH:MM' row is checked, so a run cannot itself cross midnight."
    - "AC1 asserts exact Last used text ('Today, 09:55'/'Today, 10:00' and 'Today, 23:25'/'Today, 23:30'), never a time-agnostic regex."
  dependencies:
    - app/e2e/fixtures/settings.ts
    - app/e2e/fixture-kernel.ts
    - app/e2e/electron-harness.ts
    - app/src/api/contract.ts
  behavioral_specs:
    - "AC1 runs once per AC1_CASES entry (at 10:00 and at 23:30): the saved list shows three rows with Repo/Path/Last used/Remove headers, row 1 reads o/r, its path and 'Today, HH:MM' five minutes before now, row 2 reads '2 Oct'; Add folder… saves the picker's folder, lists it first with repo o/r and 'Today, HH:MM' at now, the main process opened the dialog with properties [openDirectory], and the kernel holds the folder with no notice shown."
    - "AC4: a saved folder that has moved reads 'Missing' in words, never as ready."
    - "open(workspaces, notCheckout, now = MORNING) starts the fixture kernel, launches the built app with a temp prefs dir, freezes the window clock, opens Settings and waits for the list."
  provenance:
    derived_from: "588fb89b (git diff origin/main...HEAD)"
    written_at: "2026-11-29T01:37:00Z"
    source: "a01f8795-1885-45de-8aac-9fc318ad3b2b"
```
