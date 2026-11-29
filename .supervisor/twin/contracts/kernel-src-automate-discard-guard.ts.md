SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "kernel/src/automate/discard-guard.ts"
  invariants:
    - "A leaf module: no import but path resolution (resolvedPath from ../protected-paths.js), no process; automate-merge-check.test.ts scans this folder."
    - "The mark is in memory only, keyed by the realpath-resolved checkout; a kernel restart ends it, and a launch it deferred runs at its parked not_before."
    - "beginDiscard returns null and marks nothing when the checkout is already marked, so at most one Discard per checkout runs at a time."
    - "endDiscard takes the key beginDiscard returned (not the raw path), so a path that resolves differently later cannot leave the mark behind; it is idempotent."
    - "Every path that could start a session in a marked checkout reads the mark first: Resume/Reply 409 discard_running, a second Discard refused, the automate-run launch deferred (parked discard_running, never consumed, woken at the end)."
  dependencies:
    - "kernel/src/protected-paths.ts"
  behavioral_specs:
    - "discardRunningIn(checkout) is true exactly while a beginDiscard mark for that resolved checkout is held."
    - "GET /automate/paused-runs (kernel/src/gui/paused-runs.ts) reads the mark and reports every run in that checkout as blocked: \"discard_running\", so the board turns them off."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
