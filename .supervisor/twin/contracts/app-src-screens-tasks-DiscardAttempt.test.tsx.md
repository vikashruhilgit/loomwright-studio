SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/screens/tasks/DiscardAttempt.test.tsx"
  invariants:
    - "A focus assertion that follows an async stage change (the plan read resolving, the POST resolving) is wrapped in waitFor, because the card moves focus in a passive effect that React may run in a scheduler task after the commit that waitFor's setTimeout(0) observes."
    - "A focus assertion that follows a synchronous fireEvent (e.g. Keep it, Close) stays a plain synchronous expect, since act flushes effects; it is not wrapped in waitFor."
    - "Focus is never dropped to BODY: each stage change moves focus to the control that replaced the pressed one (open -> discard-attempt-cancel; confirm-yes after 409 -> discard-attempt-cancel; send -> discard-attempt-close; close/Keep it -> discard-attempt-open)."
    - "Keep it and an unconfirmed remote branch never send a discard call; remote: true is sent only after the separate second confirm."
    - "All run-file, janitor, step and unsupported-code text is rendered escaped (no control or bidi character, no element from it)."
    - "Tests are hermetic: calls are vi.fn stubs passed via the calls prop, cleanup runs after each test, no network or real kernel."
    - "The discard_running card test asserts the block note against the exported DISCARD_RUNNING_TEXT, not a copied literal, and includes an unblocked control render of the same run before the blocked rerender."
  dependencies:
    - "app/src/screens/tasks/DiscardAttempt.tsx"
    - "app/src/screens/tasks/ParkedRunCard.tsx"
    - "app/src/api/contract.ts"
    - "app/src/store/fake-bridge.ts"
    - "docs/evidence/discard-attempt-focus-flake.md"
  behavioral_specs:
    - "Pressing Discard attempt reads the plan and lists each local branch, approval id, janitor row, unsupported item and refused branch; nothing is sent."
    - "A blocked plan says why and keeps the confirm off; a failed plan read says so in the card and opens no confirm."
    - "Keep it sends nothing, closes the confirm, and returns focus to Discard attempt."
    - "Off (kernel away, or run live or queued): the button is disabled and reads no plan."
    - "The remote branch delete needs its own second confirm; unchecking after it, or Keep it, clears the remote choice; no remote branch means no remote control."
    - "The result lists each step's outcome escaped, a failure included; a 409 plan_changed re-reads the plan, says nothing was done, and asks for a fresh confirm with the remote choice cleared; a lost connection never claims nothing was done."
    - "The plan read is GET .../discard-plan with the run id a param and query exactly {agent, checkout}; the Discard is POST .../discard with body exactly {agent, checkout, plan_id, remote}."
    - "On the Parked run card, Discard attempt appears only when onDiscard is wired, lives in the card foot, and is off while the run is live or queued or the kernel is away."
    - "On the Parked run card with blocked: discard_running, Discard attempt and Resume are disabled, Reply is absent, the block note reads DISCARD_RUNNING_TEXT, and clicking either sends no plan read and no resume."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
