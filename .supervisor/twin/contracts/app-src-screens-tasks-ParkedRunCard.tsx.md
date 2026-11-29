SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/screens/tasks/ParkedRunCard.tsx"
  invariants:
    - "SCOPE NOTE: derived from the 23s-2 diff only (discard_running on the card); Retire, Resume and Reply behaviour beyond that is not re-derived here."
    - "DISCARD_RUNNING_TEXT is declared before BLOCK_WORDS, because BLOCK_WORDS reads it at module load; it is exported and is both the list's blocked: \"discard_running\" words and the 409 discard_running words for Resume and Reply."
    - "DiscardAttempt is mounted in the card foot only when onDiscard is wired, with off = retireOff || blocked === \"discard_running\"."
    - "Resume is off whenever blocked is non-null; Reply is offered only when blocked is null or lock_settling (canReply), so discard_running hides Reply."
    - "Every run-file string and the checkout path passes through printable and is a text child only; the PR URL is text, never an href."
  dependencies:
    - "app/src/screens/tasks/DiscardAttempt.tsx"
    - "app/src/api/contract.ts"
  behavioral_specs:
    - "With blocked: \"discard_running\", Discard attempt and Resume are disabled, Reply is not rendered, and parked-run-blocked reads exactly \"A discard in this workspace is already running\"."
    - "Clicking the disabled Discard attempt or Resume sends no plan read and no resume call."
    - "With nothing blocking, the same run offers Discard attempt, Resume and Reply and shows no block note."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
