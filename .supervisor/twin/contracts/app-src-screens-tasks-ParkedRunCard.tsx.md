SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/screens/tasks/ParkedRunCard.tsx"
  invariants:
    - "SCOPE NOTE: derived from the 23s-2 diff (discard_running on the card) and the runs-1-and-2 follow-up diff (refusedText removed); Retire, Resume and Reply behaviour beyond that is not re-derived here."
    - "DISCARD_RUNNING_TEXT is declared before BLOCK_WORDS, because BLOCK_WORDS reads it at module load; it is exported and is BLOCK_WORDS.discard_running, so it is both the list's blocked: \"discard_running\" words and (via blockText) the 409 discard_running words for Resume and Reply."
    - "BLOCK_WORDS satisfies Record<PausedRunBlock, string>, so every PausedRunBlock word has owner text; blockText shows an unknown word escaped through printable, never guessed."
    - "resumeErrorText and replyErrorText map every 409 through blockText alone; there is no separate refusedText path for discard_running."
    - "replyErrorText checks no_run_session before the 409 branch, so that code gets its own sentence rather than blockText's escaped word."
    - "DiscardAttempt is mounted in the card foot only when onDiscard is wired, with off = retireOff || blocked === \"discard_running\"."
    - "Resume is off whenever blocked is non-null; Reply is offered only when blocked is null or lock_settling (canReply), so discard_running hides Reply."
    - "Every run-file string and the checkout path passes through printable and is a text child only; the PR URL is text, never an href."
  dependencies:
    - "app/src/screens/tasks/DiscardAttempt.tsx"
    - "app/src/api/contract.ts"
  behavioral_specs:
    - "With blocked: \"discard_running\", Discard attempt and Resume are disabled, Reply is not rendered, and parked-run-blocked reads exactly \"A discard in this workspace is already running\"."
    - "A 409 discard_running on Resume reads \"Couldn't resume: A discard in this workspace is already running.\" and on Reply \"Couldn't send: A discard in this workspace is already running.\""
    - "Clicking the disabled Discard attempt or Resume sends no plan read and no resume call."
    - "With nothing blocking, the same run offers Discard attempt, Resume and Reply and shows no block note."
  provenance:
    derived_from: "38229fcf (git diff origin/main...HEAD)"
    written_at: "2026-11-29T05:22:00Z"
    source: "44b2c9e8-850f-4524-8051-dd2f0e448058"
