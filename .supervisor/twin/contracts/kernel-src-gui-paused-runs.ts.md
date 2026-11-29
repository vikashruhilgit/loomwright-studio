SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "kernel/src/gui/paused-runs.ts"
  invariants:
    - "SCOPE NOTE: derived from the 23s-2 diff only (the discard_running block); other paused-runs behaviour (stranded runs, lock_settling, Retire, Reply) is described in docs/architecture/automate.md and is not re-derived here."
    - "blockOf returns exactly one ResumeBlock, the first that holds, in order: discard_running, no_kernel_run, kill_switch_engaged, agent_not_active, playbook_not_live, run_live, resume_queued, continuation_queued, lock_settling; null only when none holds."
    - "discard_running is checked first, so no other block (e.g. no_kernel_run) can hide a running Discard, matching the Resume and Reply routes that test discardRunningIn before view.blocked."
    - "The list's blocked field is a convenience for the board; each POST (Resume, Reply, Discard) keeps its own discardRunningIn check and never relies on blocked."
    - "No Discard path reads blocked: runActivityBlockOf stays free of the discard mark."
    - "The discard mark is per checkout (realpath-resolved): every listed run in the marked checkout reads discard_running, and runs in other checkouts of the same crew member are unaffected."
  dependencies:
    - "kernel/src/automate/discard-guard.ts"
    - "kernel/src/automate/run-state.ts"
    - "kernel/src/automate/run-sessions.ts"
    - "kernel/src/automate/tickets-to-items.ts"
  behavioral_specs:
    - "GET /automate/paused-runs reports every run in a checkout a Discard is clearing as blocked: \"discard_running\", even a run with no kernel run (which would otherwise read no_kernel_run) and one with a kernel run (which would otherwise read null)."
    - "Once the Discard's mark is released, the next GET /automate/paused-runs read reports whatever block holds without it."
    - "While a Discard runs in a checkout, POST resume and reply for a run in it answer 409 discard_running."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
