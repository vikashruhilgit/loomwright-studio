SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/screens/tasks/DiscardAttempt.tsx"
  invariants:
    - "The off prop disables the button: kernel away, run live or a launch of it queued, or a Discard of its checkout running (the list's blocked: \"discard_running\"); the kernel also refuses a second Discard 409."
    - "Mechanism only: the kernel recomputes and re-checks everything on the POST; when to discard is the owner's click."
    - "Every kernel string (branch names, janitor rows, untracked paths, reasons, step targets) is untrusted and passes through printable as a text child only."
    - "The remote branch delete needs its own unchecked control and a second confirm before remote: true is sent."
  dependencies:
    - "app/src/api/contract.ts"
  behavioral_specs:
    - "The plan read is GET .../discard-plan with query exactly {agent, checkout}; the Discard is POST .../discard with body exactly {agent, checkout, plan_id, remote}."
    - "A 409 plan_changed (the kernel did nothing) reads the plan again and shows the new one for a fresh confirm."
    - "The result lists each step's outcome (done, skipped, failed: <reason>)."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
