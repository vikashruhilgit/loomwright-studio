SYSTEM_CONTRACT:
schema_version: 1
subsystem: "kernel/src/agents/past-tool-lists.ts"
invariants:
  - "Only Wright's config/agents/wright.json is ever rewritten, and only when tool_policy.status is exactly \"proposed\" AND allowedTools equals, as a set (order and duplicates ignored), one entry of PAST_PROPOSED_TOOL_LISTS and is not already PROPOSED_ALLOWED_TOOLS; any other list, status (absent included) or crew member file is never written."
  - "PAST_PROPOSED_TOOL_LISTS is oldest-first and each list is a subset of the next and of the current PROPOSED_ALLOWED_TOOLS, so an upgrade never removes a tool; when PROPOSED_ALLOWED_TOOLS changes, its prior value must be appended here or installs holding it are never upgraded."
  - "No upgrade is ever unaudited: upgradeProposedTools is a no-op unless a sink is registered for the resolved dataDir (registerProposedToolsAudit); the studio CLI and kernel-less tests leave the file alone."
  - "Upgrade runs only at a top-level read: if sink.inTransaction() is true (or throws, fail closed) the file is left untouched so an outer rollback cannot drop the event while the rename persists."
  - "Write order: backup of old bytes (wx, 0600, <file>.bak-<UTCstamp>-<hex>) -> temp sibling (wx, 0600) -> inside sink.transaction: re-read file, abort with no event if bytes changed (owner edit wins, backup kept), append wright_tool_policy_upgraded, rename last."
  - "Never throws. A failure before the rename leaves the old file byte-for-byte, removes the backup and temp, records wright_tool_policy_upgrade_failed {file, step, code} once; step is one of size|backup|write|rename|record; code is the errno string truncated to 64 chars or \"error\"."
  - "Failures are remembered per registration keyed by sha256 of the old bytes and never retried/re-recorded for the same bytes; a changed file, a new registration or unregister forgets them."
  - "If the rename ran but the transaction/COMMIT threw, the upgraded event is recorded on its own (outside the transaction) and the new list is returned."
  - "The rewrite is built from the raw parsed JSON (not the zod output), so every key, unknown keys included, keeps its value; only tool_policy.allowedTools changes. Rewritten text over MAX_SETTINGS_BYTES fails at step size."
  - "unregister removes the registration only while it is still the one registered (a later registration for the same dir survives)."
  - "Import cycle with ../brain/settings.js -> ./settings.js -> this module is safe only at call time: PROPOSED_ALLOWED_TOOLS and MAX_SETTINGS_BYTES must never be read at module load."
  - "readWrightToolPolicy never creates, upgrades or writes; returns null (never throws) when the file is absent, unreadable, over MAX_SETTINGS_BYTES, not JSON, or lacks a tool_policy with string-or-absent status and string[] allowedTools."
dependencies:
  - "kernel/src/brain/settings.ts"
behavioral_specs:
  - "PROPOSED_TOOLS_AUDIT_KINDS = [wright_tool_policy_upgraded, wright_tool_policy_upgrade_failed]; upgraded payload {file, backup, added}, failed payload {file, step, code}."
  - "isPastProposedList(list) is pure: false for the current proposal, true only for an exact set match with a past list."
  - "proposedToolsMissing(list) is pure and returns PROPOSED_ALLOWED_TOOLS entries absent from list, in PROPOSED_ALLOWED_TOOLS order."
  - "upgradeProposedTools(dataDir, file, base, json) returns the new list when the file was rewritten, else undefined so the caller keeps its parsed list."
  - "registerProposedToolsAudit(dataDir, sink) returns an unregister function; sinks are keyed by path.resolve(dataDir)."
  - "A sink.record that throws inside recordQuietly is swallowed; the read still returns."
incident_history:
  - {date: "2026-11-28T10:56:00Z", kind: self_heal_fix, summary: "self-heal fixed 4 issue(s) in kernel/src/agents/past-tool-lists.ts", source: "1d40aedd-2410-4d25-8d84-4158718a8402"}
provenance:
  derived_from: "72fd31020d633a95c46495b0b7e59749f4ee6e1a (git diff origin/main...72fd3102)"
  written_at: "2026-11-28T10:56:00Z"
  source: "1d40aedd-2410-4d25-8d84-4158718a8402"
