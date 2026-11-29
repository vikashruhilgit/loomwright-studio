SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/api/contract.ts"
  invariants:
    - "SCOPE NOTE: derived from the wa-c diff (SettingsResponse.wright_tools), the wa-b diff (MemoryFileEntry.old_manual), the 23s-2 diff (PausedRunBlock.discard_running) and the runs-1-and-2 follow-up diff (Resume/Reply 409 doc comments)."
    - "SettingsResponse.wright_tools is optional (absent from an older kernel) and nullable (file absent or unreadable); its shape {status: string|null, missing: {name, job: string|null, purpose: string|null}[]} mirrors kernel/src/gui/settings.ts."
    - "MemoryFileEntry.old_manual is optional and typed as the literal true; it is present only on wright/role.md and mirrors kernel/src/gui/memory.ts FileEntry."
    - "PausedRunBlock is a mirror of the kernel's ResumeBlock (kernel/src/gui/paused-runs.ts) minus null, and includes discard_running; the two unions must list the same words."
    - "The same PausedRunBlock words are the 409 error codes of the Resume route; discard_running is one of them, not a separate code beside the union."
    - "The Reply route's 409 codes are PausedRunBlock bar lock_settling (discard_running included), plus no_run_session and not_kernel_run."
  dependencies:
    - "kernel/src/gui/settings.ts"
    - "kernel/src/gui/memory.ts"
    - "kernel/src/gui/paused-runs.ts"
  behavioral_specs:
    - "The app type documents that the kernel reads wright.json raw and never creates or upgrades it through GET /settings."
    - "The app type documents old_manual as an owner-edited Wright role.md still carrying old manual headings, which the kernel never replaces."
    - "The app type documents that the kernel names the first block that holds, in the order discard_running, no_kernel_run, kill_switch_engaged, agent_not_active, playbook_not_live, run_live, resume_queued, continuation_queued, lock_settling."
    - "PausedRunResumeBody and PausedRunReplyBody doc comments describe discard_running as a PausedRunBlock returned while the owner's Discard of a run in that checkout is clearing it (23s)."
  provenance:
    derived_from: "38229fcf (git diff origin/main...HEAD)"
    written_at: "2026-11-29T05:22:00Z"
    source: "44b2c9e8-850f-4524-8051-dd2f0e448058"
