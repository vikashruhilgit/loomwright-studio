SYSTEM_CONTRACT:
  schema_version: 1
  subsystem: "app/src/api/contract.ts"
  invariants:
    - "SCOPE NOTE: derived from the wa-c diff (SettingsResponse.wright_tools), the wa-b diff (MemoryFileEntry.old_manual) and the 23s-2 diff (PausedRunBlock.discard_running)."
    - "SettingsResponse.wright_tools is optional (absent from an older kernel) and nullable (file absent or unreadable); its shape {status: string|null, missing: {name, job: string|null, purpose: string|null}[]} mirrors kernel/src/gui/settings.ts."
    - "MemoryFileEntry.old_manual is optional and typed as the literal true; it is present only on wright/role.md and mirrors kernel/src/gui/memory.ts FileEntry."
    - "PausedRunBlock is a mirror of the kernel's ResumeBlock (kernel/src/gui/paused-runs.ts) minus null, and includes discard_running; the two unions must list the same words."
    - "The same PausedRunBlock words are the 409 error codes of the Resume route."
  dependencies:
    - "kernel/src/gui/settings.ts"
    - "kernel/src/gui/memory.ts"
    - "kernel/src/gui/paused-runs.ts"
  behavioral_specs:
    - "The app type documents that the kernel reads wright.json raw and never creates or upgrades it through GET /settings."
    - "The app type documents old_manual as an owner-edited Wright role.md still carrying old manual headings, which the kernel never replaces."
    - "The app type documents that the kernel names the first block that holds, in the order discard_running, no_kernel_run, kill_switch_engaged, agent_not_active, playbook_not_live, run_live, resume_queued, continuation_queued, lock_settling."
  provenance:
    derived_from: "1526ae02c91c00d9c46f2a6b8f427097e8005f41 (git diff origin/main...HEAD)"
    written_at: "2026-11-29T00:45:00Z"
    source: "4e1d50d9-e55a-4405-a788-8f445e1df944"
