SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "kernel/test/automate-discard.test.ts"
  invariants:
    - "SCOPE NOTE: derived from the 23s-2 diff only (the GET /automate/paused-runs while-a-Discard-runs describe block); the AC1-AC6 and 23r-fixture coverage is listed in the file header and not re-derived here."
    - "The discard mark taken with beginDiscard is always released with endDiscard in a finally, so a failing assertion cannot leak the in-memory mark into later tests."
    - "The list route is driven directly through resumeRoutes' GET /automate/paused-runs handler with a fixed now, and asserts unreadable is empty."
  dependencies:
    - "kernel/src/gui/paused-runs.ts"
    - "kernel/src/automate/discard-guard.ts"
    - "kernel/src/gui/discard-attempt.ts"
  behavioral_specs:
    - "Without the mark, two paused runs in a checkout with no kernel run read no_kernel_run and a second checkout's attributed run reads null."
    - "With beginDiscard(co), both runs in co read discard_running (ahead of no_kernel_run, and still discard_running after a kernel run session exists), while the other checkout's run of the same id stays null."
    - "After endDiscard, the next read reports what holds without the mark (null for all three)."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
